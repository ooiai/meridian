use super::*;
use meridian_domain::compose::{Discovery, Document, project_name, protected};

pub(crate) fn project_key(dir: &str, files: &str) -> String {
    digest(format!("{dir}\0{files}"))
}

struct Stack<'a> {
    host: i64,
    rev: i64,
    name: &'a str,
    key: &'a str,
}

impl Stack<'_> {
    fn context(&self, job: i64) -> String {
        format!("compose:{}:{}:{}:{job}", self.host, self.rev, self.name)
    }
    fn import_context(&self, uid: i64, path: &str, file: &str) -> String {
        format!("{}:import:{uid}:{path}/{file}", self.context(0))
    }
    fn input_key(&self, root: &[u8], base: i64) -> crypto_box::SecretKey {
        let material = mac(
            root,
            "meridian/compose-secret/v1",
            self.context(base).as_bytes(),
        );
        crypto_box::SecretKey::from_bytes(hex::FromHex::from_hex(material).expect("32-byte HMAC"))
    }

    fn secret_changes(
        &self,
        root: &[u8],
        base: i64,
        v: &V,
    ) -> Result<std::collections::BTreeMap<String, Option<String>>> {
        let mut changes = std::collections::BTreeMap::new();
        if let Some(values) = v.get("secrets") {
            let key = self.input_key(root, base);
            for (name, value) in values.as_object().context("invalid")? {
                let replacement = if value.is_null() {
                    None
                } else {
                    let bytes = hex::decode(value.as_str().context("invalid")?)
                        .ok()
                        .context("invalid")?;
                    let data = key.unseal(&bytes).ok().context("invalid")?;
                    let (bound, plain): (String, String) =
                        serde_json::from_slice(&data).ok().context("invalid")?;
                    ensure!(bound == *name, "invalid");
                    Some(plain)
                };
                changes.insert(name.clone(), replacement);
            }
        }
        Ok(changes)
    }

    // Bind the preview to this actor, host revision, project and complete draft.
    fn preview_context(&self, uid: i64, payload: &V) -> Result<String> {
        Ok(format!(
            "{}:first:{uid}:{}",
            self.context(0),
            digest(serde_json::to_vec(payload)?)
        ))
    }

    fn candidate(&self, root: &[u8], base: i64, original: &Document, v: &V) -> Result<Document> {
        let mut next: Document = serde_json::from_value(v["document"].clone())?;
        ensure!(
            next.private_env.is_none() && next.directories.is_empty(),
            "invalid"
        );
        next.directories.clone_from(&original.directories);
        let changes = self.secret_changes(root, base, v)?;
        if let Some(env) = &original.private_env {
            let updated = env.update(&next.env, &changes)?;
            next.env = updated.split()?.0;
            next.private_env = Some(updated);
        } else {
            ensure!(changes.is_empty(), "invalid");
        }
        Ok(next)
    }
    fn read(&self, key: &[u8], row: &PgRow) -> Result<Document> {
        let data: Vec<u8> = row.try_get("document")?;
        Ok(serde_json::from_slice(&open(
            key,
            &self.context(row.get("id")),
            &data,
        )?)?)
    }
    async fn version(
        &self,
        tx: &mut Tx<'_>,
        number: Option<i64>,
        preview: bool,
    ) -> Result<Option<PgRow>> {
        Ok(sqlx::query("SELECT * FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 AND state='ok'
            AND released_at IS NULL AND project_key=$6 AND (action='preview')=$4 AND ($5::bigint IS NULL OR id=$5) ORDER BY id DESC LIMIT 1")
            .bind(self.host)
            .bind(self.rev)
            .bind(self.name)
            .bind(preview)
            .bind(number)
            .bind(self.key)
            .fetch_optional(&mut **tx).await?)
    }
}

// Browser responses are projections, never serialized internal documents.
fn browser_view(doc: &Document, prior: Option<&Document>) -> Result<V> {
    let mut view = json!({"files":doc.files,"env":doc.env,"directories":doc.directories});
    if let Some(env) = &doc.private_env {
        let (visible, hidden) = env.split()?;
        ensure!(visible == doc.env, "invalid");
        view["secrets"] = json!(hidden.keys().collect::<Vec<_>>());
        if let Some(before) = prior.and_then(|d| d.private_env.as_ref()) {
            let (_, previous) = before.split()?;
            view["updated"] = json!(
                hidden
                    .iter()
                    .filter_map(|(k, v)| previous.get(k).is_some_and(|old| old != v).then_some(k))
                    .collect::<Vec<_>>()
            );
        }
    }
    Ok(view)
}

impl Service {
    pub async fn bind_agent(&self, host: i64, token: &str) -> Result<()> {
        ensure!(
            token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid"
        );
        let mut tx = self.db.begin().await?;
        let rev: i64 = sqlx::query_scalar("SELECT revision FROM docker_hosts WHERE deployment=$1 AND id=$2 AND (busy_until IS NULL OR busy_until<now()) FOR UPDATE")
            .bind(&self.deployment)
            .bind(host)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        sqlx::query("UPDATE docker_hosts SET join_digest=NULL,join_until=NULL WHERE id=$1")
            .bind(host)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO compose_agents(host_id,revision,token_digest) VALUES($1,$2,$3)
            ON CONFLICT(host_id) DO UPDATE SET revision=$2,token_digest=$3,projects='[]',seen_at=NULL,directory_request=NULL,directory_reply=NULL")
            .bind(host)
            .bind(rev)
            .bind(digest(token))
            .execute(&mut *tx).await?;
        sqlx::query(
            "INSERT INTO audit_events(actor,action,metadata) VALUES('system','compose.bind',$1)",
        )
        .bind(json!({"deployment":self.deployment,"host":host.to_string()}))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn compose(&self, uid: i64, v: &V, write: bool) -> Result<V> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        if !write && v["scan"] == true {
            let host = id(v, "host")?;
            let revision = id(v, "revision")?;
            sqlx::query("UPDATE compose_agents a SET scan_requested=true FROM docker_hosts h
                WHERE h.id=$1 AND h.revision=$2 AND h.deployment=$3 AND h.id=a.host_id AND a.revision=$2
                AND jsonb_typeof(a.projects)='object' AND a.seen_at>now()-interval '35 seconds' RETURNING h.id")
                .bind(host).bind(revision).bind(&self.deployment).fetch_optional(&mut *tx).await?.context("conflict")?;
            tx.commit().await?;
            self.compose_wake.notify_waiters();
            return tokio::time::timeout(Duration::from_secs(10),async{
                loop {
                    let wake=self.compose_wake.notified();
                    let waiting:bool=sqlx::query_scalar("SELECT scan_requested FROM compose_agents WHERE host_id=$1 AND revision=$2").bind(host).bind(revision).fetch_one(&self.db).await?;
                    if !waiting {return Ok(json!({}))}
                    wake.await;
                }
            }).await.context("busy")?;
        }
        if !write && v.get("host").is_none() {
            let hosts: Vec<V> = sqlx::query_scalar("SELECT jsonb_build_object('id',h.id::text,'name',h.name,'revision',h.revision::text,'agent',h.address IS NULL,'bound',a.host_id IS NOT NULL,
                'online',coalesce(a.seen_at>now()-interval '35 seconds',false),'projects',coalesce(a.projects,'[]'),
                'managed',coalesce((SELECT jsonb_agg(jsonb_build_object('name',m.project,'key',m.project_key,'base',m.id::text)) FROM
                    (SELECT DISTINCT ON(project,project_key) project,project_key,id FROM compose_jobs
                    WHERE host_id=h.id AND revision=h.revision AND state='ok' AND action<>'preview' AND released_at IS NULL
                    AND (project_key<>'' OR (jsonb_typeof(a.projects)='array' AND a.projects ? project))
                    ORDER BY project,project_key,id DESC) m),'[]'))
                FROM docker_hosts h LEFT JOIN compose_agents a ON a.host_id=h.id AND a.revision=h.revision
                WHERE h.deployment=$1 ORDER BY h.name")
            .bind(&self.deployment)
            .fetch_all(&mut *tx).await?;
            let mut hosts = hosts;
            for host in &mut hosts {
                if host["projects"].is_object() {
                    let scope = Stack {
                        host: id(host, "id")?,
                        rev: id(host, "revision")?,
                        name: "",
                        key: "",
                    };
                    host["launch_key"] = json!(hex::encode(
                        scope.input_key(&self.root, 0).public_key().as_bytes()
                    ));
                }
                if let Some(items) = host["projects"].as_object_mut() {
                    for (name, item) in items {
                        item["protected"] = json!(protected(name));
                    }
                }
            }
            return Ok(json!({"hosts":hosts}));
        }
        let op = if write { string(v, "op")? } else { "" };
        let first = matches!(op, "browse" | "inspect" | "launch" | "validate");
        let mut stack = Stack {
            host: id(v, "host")?,
            rev: id(v, "revision")?,
            name: if op == "browse" {
                ""
            } else {
                string(v, "project")?
            },
            key: v["key"].as_str().unwrap_or_default(),
        };
        let host = sqlx::query("SELECT a.projects,h.busy_until>now() AS busy,a.seen_at>now()-interval '35 seconds' AS online
            FROM docker_hosts h JOIN compose_agents a ON a.host_id=h.id AND h.revision=a.revision
            WHERE h.deployment=$1 AND h.id=$2 AND h.revision=$3 FOR UPDATE OF h")
            .bind(&self.deployment)
            .bind(stack.host)
            .bind(stack.rev)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        let inventory: V = host.get("projects");
        if !write && v.get("launch_id").is_some() {
            let result:V=sqlx::query_scalar("SELECT jsonb_build_object('id',id::text,'detail',detail,'state',
                CASE WHEN state IN ('queued','running') AND created_at<now()-interval '3 minutes' THEN 'expired' ELSE state END)
                FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 AND actor=$4 AND id=$5 AND action='deploy' AND base_id IS NULL")
                .bind(stack.host).bind(stack.rev).bind(stack.name).bind(uid).bind(id(v,"launch_id")?)
                .fetch_optional(&mut *tx).await?.context("conflict")?;
            return Ok(result);
        }
        let mut launch = None;
        let key;
        if first {
            ensure!(
                inventory.is_object() && stack.key.is_empty() && v["base"].is_null(),
                "conflict"
            );
            ensure!(
                host.get::<Option<bool>, _>("online") == Some(true)
                    && host.get::<Option<bool>, _>("busy") != Some(true),
                "busy"
            );
            if op == "browse" {
                return self.compose_directory(tx, uid, &stack, v, None).await;
            }
            ensure!(
                project_name(stack.name) && !protected(stack.name),
                "forbidden"
            );
            ensure!(inventory.get(stack.name).is_none(), "conflict");
            let managed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 AND state='ok' AND released_at IS NULL AND action<>'preview')")
                .bind(stack.host).bind(stack.rev).bind(stack.name).fetch_one(&mut *tx).await?;
            ensure!(!managed, "conflict");
            let path = string(&v["request"], "path")?;
            ensure!(
                meridian_domain::compose::directory::mountable(
                    std::path::Path::new(path),
                    std::path::Path::new("/")
                ),
                "invalid"
            );
            if op == "inspect" {
                return self.compose_directory(tx, uid, &stack, v, None).await;
            }
            let doc: Document = serde_json::from_value(v["document"].clone())?;
            doc.validate()?;
            ensure!(
                doc.files.len() == 1 && doc.private_env.is_none() && doc.directories.is_empty(),
                "invalid"
            );
            let file = doc.files[0].name.as_str();
            ensure!(
                meridian_domain::compose::COMPOSE_FILES.contains(&file),
                "invalid"
            );
            let scope = Stack { name: "", ..stack };
            let changes = scope.secret_changes(&self.root, 0, v)?;
            let mut payload = json!({"path":path,"file":file,"document":doc,"changes":changes});
            if let Some(ticket) = v.get("ticket") {
                let ticket = ticket
                    .as_str()
                    .filter(|s| s.len() <= 256)
                    .context("invalid")?;
                let sealed = hex::decode(ticket).ok().context("invalid")?;
                let hash = open(&self.root, &stack.import_context(uid, path, file), &sealed)
                    .ok()
                    .context("conflict")?;
                payload["fingerprint"] = json!(String::from_utf8(hash)?);
            } else {
                ensure!(file == "compose.yml", "invalid");
            }
            if op == "validate" {
                return self
                    .compose_directory(tx, uid, &stack, v, Some(payload))
                    .await;
            }
            let proof = string(v, "approval")?;
            ensure!(proof.len() <= 256, "invalid");
            let approved = open(
                &self.root,
                &stack.preview_context(uid, &payload)?,
                &hex::decode(proof).ok().context("invalid")?,
            )
            .ok()
            .context("conflict")?;
            payload["approved"] = json!(String::from_utf8(approved)?);
            key = project_key(path, &format!("{path}/{file}"));
            stack.key = &key;
            launch = Some(payload);
        }
        let release = op == "release";
        if !release && !first {
            ensure!(!protected(stack.name), "forbidden");
            if inventory.is_object() {
                let info = &inventory[stack.name];
                ensure!(
                    info["key"] == stack.key && info["blocked"] == false,
                    "conflict"
                );
            } else {
                ensure!(
                    stack.key.is_empty()
                        && inventory
                            .as_array()
                            .is_some_and(|a| a.iter().any(|n| n == stack.name)),
                    "conflict"
                );
            }
        }
        let current = stack.version(&mut tx, None, false).await?;
        let base = current.as_ref().map(|r| r.get::<i64, _>("id"));
        if !write {
            let history: Vec<V> = sqlx::query_scalar("SELECT jsonb_build_object('id',id::text,'action',action,'actor',actor::text,'target',target_id::text,
                'state',CASE WHEN state IN ('queued','running') AND created_at<now()-interval '3 minutes' THEN 'expired' ELSE state END,
                'detail',detail,'services',services,'changes',service_changes,'time',created_at) FROM compose_jobs WHERE host_id=$1 AND revision=$2 AND project=$3 AND project_key=$4 AND released_at IS NULL ORDER BY id DESC LIMIT 100")
                .bind(stack.host)
                .bind(stack.rev)
                .bind(stack.name)
                .bind(stack.key)
                .fetch_all(&mut *tx).await?;
            let doc = current
                .as_ref()
                .map(|r| stack.read(&self.root, r))
                .transpose()?;
            let review = if let Some(job) = history.first()
                && job["action"] == "preview"
                && job["state"] == "ok"
                && id(job, "actor")? == uid
            {
                let row = stack
                    .version(&mut tx, Some(id(job, "id")?), true)
                    .await?
                    .context("conflict")?;
                Some(browser_view(&stack.read(&self.root, &row)?, doc.as_ref())?)
            } else {
                None
            };
            let input_key = base
                .filter(|_| doc.as_ref().is_some_and(|d| d.private_env.is_some()))
                .map(|id| hex::encode(stack.input_key(&self.root, id).public_key().as_bytes()));
            let document = doc.as_ref().map(|d| browser_view(d, None)).transpose()?;
            return Ok(
                json!({"base":base.map(|b|b.to_string()),"document":document,"history":history,"review":review,"input_key":input_key}),
            );
        }
        ensure!(
            (release || host.get::<Option<bool>, _>("online") == Some(true))
                && host.get::<Option<bool>, _>("busy") != Some(true),
            "busy"
        );
        ensure!(v["base"] == json!(base.map(|b| b.to_string())), "conflict");
        if v["op"] == "directory" {
            ensure!(base.is_some() && !stack.key.is_empty(), "conflict");
            return self.compose_directory(tx, uid, &stack, v, None).await;
        }
        if release {
            ensure!(base.is_some(), "conflict");
            sqlx::query("UPDATE compose_jobs SET released_at=now() WHERE host_id=$1 AND revision=$2 AND project=$3 AND project_key=$4 AND released_at IS NULL")
                .bind(stack.host).bind(stack.rev).bind(stack.name).bind(stack.key).execute(&mut *tx).await?;
            audit(&mut tx,None,None,uid,"compose.release",json!({
                "deployment":self.deployment,"host":stack.host.to_string(),"project":stack.name,"base":base
            })).await?;
            tx.commit().await?;
            return Ok(json!({"released":true}));
        }

        let target = if v["target"].is_null() {
            None
        } else {
            Some(id(v, "target")?)
        };
        let mut services = json!([]);
        let mut changes: Option<V> = None;
        let (action, doc, target) = match op {
            "launch" => ("deploy", None, None),
            "import" => ("import", None, None),
            "preview" => {
                let original = stack.read(&self.root, current.as_ref().context("conflict")?)?;
                let next = if target.is_some() {
                    stack.read(
                        &self.root,
                        &stack
                            .version(&mut tx, target, false)
                            .await?
                            .context("conflict")?,
                    )?
                } else {
                    stack.candidate(&self.root, base.context("conflict")?, &original, v)?
                };
                ensure!(
                    next.private_env.is_some() == original.private_env.is_some(),
                    "conflict"
                );
                next.validate()?;
                ensure!(next.same_files(&original) && next != original, "invalid");
                ("preview", Some(next), target)
            }
            "deploy" => {
                let preview = stack
                    .version(&mut tx, Some(id(v, "preview")?), true)
                    .await?
                    .context("conflict")?;
                ensure!(
                    preview.get::<Option<i64>, _>("base_id") == base
                        && preview.get::<i64, _>("actor") == uid,
                    "conflict"
                );
                services = preview.get("services");
                changes = preview.get("service_changes");
                let target = preview.get::<Option<i64>, _>("target_id");
                (
                    if target.is_some() {
                        "rollback"
                    } else {
                        "deploy"
                    },
                    Some(stack.read(&self.root, &preview)?),
                    target,
                )
            }
            _ => anyhow::bail!("invalid"),
        };
        sqlx::query("UPDATE compose_jobs SET state='expired',finished_at=now() WHERE host_id=$1 AND state IN ('queued','running') AND created_at<=now()-interval '3 minutes'")
            .bind(stack.host)
            .execute(&mut *tx).await?;
        let job: i64 = sqlx::query_scalar(
            "INSERT INTO compose_jobs(host_id,revision,project,actor,action,base_id,target_id,services,project_key,service_changes)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        )
        .bind(stack.host)
        .bind(stack.rev)
        .bind(stack.name)
        .bind(uid)
        .bind(action)
        .bind(base)
        .bind(target)
        .bind(services)
        .bind(stack.key).bind(changes)
        .fetch_one(&mut *tx)
        .await?;
        if let Some(doc) = launch.or_else(|| doc.map(|d| json!(d))) {
            sqlx::query("UPDATE compose_jobs SET document=$2 WHERE id=$1")
                .bind(job)
                .bind(seal(
                    &self.root,
                    &stack.context(job),
                    &serde_json::to_vec(&doc)?,
                )?)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE docker_hosts SET operation=$2,busy_until=now()+interval '3 minutes' WHERE id=$1")
            .bind(stack.host)
            .bind(format!("compose-{job}"))
            .execute(&mut *tx).await?;
        let meta = json!({
            "deployment":self.deployment,"host":stack.host.to_string(),"project":stack.name,
            "action":if first {op} else {action},"job":job.to_string(),"target":target
        });
        audit(&mut tx, None, None, uid, "compose.request", meta).await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        // A slow deployment survives an HTTP disconnect. Never replay a command.
        let _ = tokio::time::timeout(Duration::from_secs(6), async {
            loop {
                let wake = self.compose_wake.notified();
                let done = sqlx::query_scalar::<_, bool>(
                    "SELECT state NOT IN ('queued','running') FROM compose_jobs WHERE id=$1",
                )
                .bind(job)
                .fetch_one(&self.db)
                .await;
                if !matches!(done, Ok(false)) {
                    break;
                }
                wake.await;
            }
        })
        .await;
        if !first {
            return Ok(json!({"id":job.to_string()}));
        }
        let state:V=sqlx::query_scalar("SELECT jsonb_build_object('id',id::text,'state',state,'detail',detail) FROM compose_jobs WHERE id=$1").bind(job).fetch_one(&self.db).await?;
        Ok(state)
    }

    // A short host lease keeps release, rebinding and deployment out of the
    // request window. Directory exchanges never enter Compose version history.
    async fn compose_directory(
        &self,
        mut tx: Tx<'_>,
        uid: i64,
        stack: &Stack<'_>,
        v: &V,
        payload: Option<V>,
    ) -> Result<V> {
        let request: meridian_domain::compose::directory::Request =
            serde_json::from_value(v["request"].clone())?;
        request.validate()?;
        let op = format!("dir-{}", token());
        let host = stack.host;
        ensure!(
            request.create.is_none() || matches!(v["op"].as_str(), Some("browse" | "directory")),
            "invalid"
        );
        let job = json!({"action":v["op"],"launch":payload,"project":stack.name,"key":stack.key,"request":request,"id":op});
        if let Some(leaf) = &request.create {
            audit(
                &mut tx,
                None,
                None,
                uid,
                "compose.mkdir.request",
                json!({"host":host.to_string(),"project":stack.name,
                "operation":op,"path_digest":digest(format!("{}/{leaf}",request.path))}),
            )
            .await?;
        }
        let (mut tx, mut data) = self.agent_exchange(tx, host, &op, &job).await?;
        if data["detail"] == "validated" {
            ensure!(v["op"] == "validate", "invalid");
            let doc: Document = serde_json::from_value(data["document"].take())?;
            doc.validate()?;
            let context = stack.preview_context(uid, &job["launch"])?;
            let proof = seal(&self.root, &context, string(&data, "candidate")?.as_bytes())?;
            data = json!({"detail":"validated","approval":hex::encode(proof),"document":browser_view(&doc,None)?,"services":data["services"]});
        }
        if data["detail"] == "inspected" {
            let doc: Document = serde_json::from_value(data["document"].take())?;
            doc.validate()?;
            let context = stack.import_context(uid, &request.path, &doc.files[0].name);
            let ticket = hex::encode(seal(
                &self.root,
                &context,
                string(&data, "fingerprint")?.as_bytes(),
            )?);
            data =
                json!({"detail":"inspected","document":browser_view(&doc,None)?,"ticket":ticket});
        }
        if v["op"] == "inspect" {
            audit(&mut tx,None,None,uid,"compose.inspect",json!({"host":host.to_string(),"project":stack.name,"path_digest":digest(&request.path),"ok":data["detail"]=="inspected"})).await?;
        }
        if request.create.is_some() {
            audit(
                &mut tx,
                None,
                None,
                uid,
                "compose.mkdir.result",
                json!({"host":host.to_string(),"project":stack.name,
                        "operation":op,"ok":data["detail"]=="created"}),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(data)
    }

    pub(super) async fn agent_exchange<'a>(
        &'a self,
        mut tx: Tx<'_>,
        host: i64,
        op: &str,
        job: &V,
    ) -> Result<(Tx<'a>, V)> {
        let payload = seal(&self.root, op, &serde_json::to_vec(job)?)?;
        sqlx::query("UPDATE docker_hosts SET operation=$2,busy_until=now()+interval '25 seconds' WHERE id=$1")
            .bind(host).bind(op).execute(&mut *tx).await?;
        sqlx::query(
            "UPDATE compose_agents SET directory_request=$2,directory_reply=NULL WHERE host_id=$1",
        )
        .bind(host)
        .bind(payload)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(21);
        loop {
            let wake = self.compose_wake.notified();
            let row=sqlx::query("SELECT a.directory_reply FROM compose_agents a JOIN docker_hosts h ON h.id=a.host_id
                WHERE h.id=$1 AND h.operation=$2 AND a.revision=h.revision")
                .bind(host).bind(op).fetch_optional(&self.db).await?.context("conflict")?;
            if let Some(reply) = row.get::<Option<Vec<u8>>, _>("directory_reply") {
                let data: V =
                    serde_json::from_slice(&open(&self.root, &format!("{op}:reply"), &reply)?)?;
                let mut tx = self.db.begin().await?;
                sqlx::query("UPDATE docker_hosts SET busy_until=NULL,operation=NULL WHERE id=$1 AND operation=$2 RETURNING id")
                    .bind(host).bind(op).fetch_optional(&mut *tx).await?.context("conflict")?;
                sqlx::query("UPDATE compose_agents SET directory_reply=NULL WHERE host_id=$1")
                    .bind(host)
                    .execute(&mut *tx)
                    .await?;
                return Ok((tx, data));
            }
            ensure!(tokio::time::Instant::now() < deadline, "busy");
            let _ = tokio::time::timeout_at(deadline, wake).await;
        }
    }

    pub async fn compose_agent(&self, token: &str, op: &str, v: &V) -> Result<V> {
        ensure!(token.len() == 64, "unauthorized");
        if op == "register" {
            return self.register_agent(token, v).await;
        }
        let wake = self.compose_wake.notified();
        let mut tx = self.db.begin().await?;
        let (host, rev, scan,directory): (i64, i64,bool,Option<String>) = sqlx::query_as("SELECT h.id,h.revision,a.scan_requested,
        CASE WHEN (h.operation LIKE 'dir-%' OR h.operation LIKE 'engine-%') AND h.busy_until>now() AND a.directory_request IS NOT NULL THEN h.operation END FROM docker_hosts h JOIN compose_agents a ON a.host_id=h.id AND h.revision=a.revision
            WHERE h.deployment=$1 AND a.token_digest=$2 FOR UPDATE OF h,a")
            .bind(&self.deployment)
            .bind(digest(token))
            .fetch_optional(&mut *tx).await?.context("unauthorized")?;
        if op == "next" {
            if scan && v.get("projects").is_none() {
                tx.commit().await?;
                return Ok(json!({"discover":true}));
            }
            if let Some(projects) = v.get("projects") {
                if let Some(names) = projects.as_array() {
                    ensure!(
                        names.len() <= 100
                            && names.iter().all(|n| n.as_str().is_some_and(project_name)),
                        "invalid"
                    );
                } else {
                    let entries: std::collections::BTreeMap<String, Discovery> =
                        serde_json::from_value(projects.clone())?;
                    ensure!(
                        entries.len() <= 1000
                            && entries
                                .iter()
                                .all(|(name, entry)| project_name(name) && entry.valid()),
                        "invalid"
                    );
                }
            }
            sqlx::query("UPDATE compose_agents SET projects=coalesce($2,projects),seen_at=now(),scan_requested=false,agent_version=$3
                WHERE host_id=$1 AND (scan_requested OR projects<>$2 OR seen_at IS NULL OR seen_at<now()-interval '12 seconds')")
                .bind(host).bind(v.get("projects")).bind(v["version"].as_str().filter(|v|v.len()<=32)).execute(&mut *tx).await?;
            if let Some(op) = directory.as_deref()
                && v["directory_support"] == true
            {
                let payload: Vec<u8> = sqlx::query_scalar(
                    "SELECT directory_request FROM compose_agents WHERE host_id=$1",
                )
                .bind(host)
                .fetch_one(&mut *tx)
                .await?;
                let job: V = serde_json::from_slice(&open(&self.root, op, &payload)?)?;
                sqlx::query("UPDATE compose_agents SET directory_request=NULL WHERE host_id=$1")
                    .bind(host)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
                if scan {
                    self.compose_wake.notify_waiters();
                }
                return Ok(job);
            }
            let row = sqlx::query("UPDATE compose_jobs SET state='running' WHERE host_id=$1 AND revision=$2 AND state='queued' AND released_at IS NULL AND created_at>now()-interval '25 seconds' RETURNING *")
                .bind(host)
                .bind(rev)
                .fetch_optional(&mut *tx).await?;
            if let Some(row) = row {
                let stack = Stack {
                    host,
                    rev,
                    name: row.get("project"),
                    key: row.get("project_key"),
                };
                let action: &str = row.get("action");
                let mut out = json!({"id":row.get::<i64,_>("id").to_string(),"project":stack.name,"action":action});
                out["key"] = json!(stack.key);
                if action == "deploy" && row.get::<Option<i64>, _>("base_id").is_none() {
                    out["action"] = json!("launch");
                    out["launch"] = serde_json::from_slice(&open(
                        &self.root,
                        &stack.context(row.get("id")),
                        &row.get::<Vec<u8>, _>("document"),
                    )?)?;
                } else if action != "import" {
                    out["services"] = row.get("services");
                    out["changes"] = row
                        .get::<Option<V>, _>("service_changes")
                        .unwrap_or_default();
                    out["restoring"] = json!(row.get::<Option<i64>, _>("target_id").is_some());
                    out["document"] = json!(stack.read(&self.root, &row)?);
                    let base = stack
                        .version(&mut tx, row.get("base_id"), false)
                        .await?
                        .context("conflict")?;
                    out["fingerprint"] = json!(base.get::<String, _>("fingerprint"));
                }
                tx.commit().await?;
                if scan {
                    self.compose_wake.notify_waiters();
                }
                return Ok(out);
            }
            tx.commit().await?;
            if scan {
                self.compose_wake.notify_waiters();
                return Ok(json!({}));
            }
            let _ = tokio::time::timeout(Duration::from_secs(6), wake).await;
            return Ok(json!({}));
        }
        ensure!(op == "finish", "invalid");
        if let Some(id) = v["id"]
            .as_str()
            .filter(|s| s.starts_with("dir-") || s.starts_with("engine-"))
        {
            if id.starts_with("engine-") {
                ensure!(
                    matches!(
                        v["detail"].as_str(),
                        Some("engine" | "invalid" | "unavailable" | "drift")
                    ),
                    "invalid"
                );
            } else {
                ensure!(
                    matches!(
                        v["detail"].as_str(),
                        Some(
                            "listed"
                                | "inspected"
                                | "validated"
                                | "unsupported"
                                | "secret"
                                | "occupied"
                                | "missing"
                                | "port"
                                | "created"
                                | "mount"
                                | "invalid"
                                | "unavailable"
                                | "exists"
                                | "drift"
                        )
                    ),
                    "invalid"
                );
            }
            let bytes = serde_json::to_vec(v)?;
            ensure!(bytes.len() <= 500_000, "invalid");
            let payload = seal(&self.root, &format!("{id}:reply"), &bytes)?;
            sqlx::query("UPDATE compose_agents a SET directory_reply=$3 FROM docker_hosts h
                WHERE h.id=$1 AND h.operation=$2 AND h.busy_until>now() AND h.id=a.host_id AND h.revision=a.revision
                AND a.directory_request IS NULL AND a.directory_reply IS NULL RETURNING a.host_id")
                .bind(host).bind(id).bind(payload).fetch_optional(&mut *tx).await?.context("conflict")?;
            tx.commit().await?;
            self.compose_wake.notify_waiters();
            return Ok(json!({}));
        }
        let job = id(v, "id")?;
        let row = sqlx::query("SELECT project,actor,action,project_key,base_id FROM compose_jobs WHERE id=$1 AND host_id=$2 AND revision=$3 AND state='running' AND created_at>now()-interval '3 minutes' FOR UPDATE")
            .bind(job)
            .bind(host)
            .bind(rev)
            .fetch_optional(&mut *tx).await?.context("conflict")?;
        let stack = Stack {
            host,
            rev,
            name: row.get("project"),
            key: row.get("project_key"),
        };
        let detail = string(v, "detail")?;
        ensure!(
            matches!(
                detail,
                "mount"
                    | "exists"
                    | "occupied"
                    | "missing"
                    | "port"
                    | "pull"
                    | "launch_failed"
                    | "secret"
                    | "stopped"
                    | "unsupported"
                    | "imported"
                    | "validated"
                    | "applied"
                    | "unchanged"
                    | "drift"
                    | "invalid"
                    | "unavailable"
                    | "restored"
                    | "recovery_required"
            ),
            "invalid"
        );
        let successful = matches!(
            (row.get::<&str, _>("action"), detail),
            ("import", "imported")
                | ("preview", "validated" | "unchanged")
                | ("deploy" | "rollback", "applied")
        );
        let mut data = None;
        let mut fingerprint = None;
        if successful && matches!(detail, "imported" | "applied") {
            let hash = string(v, "fingerprint")?;
            ensure!(
                hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
                "invalid"
            );
            fingerprint = Some(hash);
            let doc: Document = serde_json::from_value(v["document"].clone())?;
            doc.validate()?;
            browser_view(&doc, None)?;
            if detail == "applied" && row.get::<Option<i64>, _>("base_id").is_none() {
                let info: Discovery = serde_json::from_value(v["info"].clone())?;
                ensure!(
                    info.valid()
                        && !info.blocked
                        && info.key == stack.key
                        && info.total == info.running,
                    "invalid"
                );
                sqlx::query("UPDATE compose_agents SET projects=jsonb_set(projects,ARRAY[$2::text],$3) WHERE host_id=$1")
                    .bind(host).bind(stack.name).bind(&v["info"]).execute(&mut *tx).await?;
            }
            data = Some(seal(
                &self.root,
                &stack.context(job),
                &serde_json::to_vec(&doc)?,
            )?);
        }
        if successful && matches!(detail, "validated" | "unchanged") {
            let names = v["services"].as_array().context("invalid")?;
            ensure!(
                names.len() <= 256
                    && names
                        .iter()
                        .all(|n| n.as_str().is_some_and(|s| s.len() <= 128
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))),
                "invalid"
            );
            if let Some(value) = v.get("changes") {
                let delta: meridian_domain::compose::services::Changes =
                    serde_json::from_value(value.clone())?;
                ensure!(json!(delta.names()?) == v["services"], "invalid");
            }
            sqlx::query("UPDATE compose_jobs SET services=$2,service_changes=$3 WHERE id=$1")
                .bind(job)
                .bind(&v["services"])
                .bind(v.get("changes"))
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE compose_jobs SET state=$2,detail=$3,fingerprint=$4,document=coalesce($5,document),finished_at=now() WHERE id=$1")
            .bind(job)
            .bind(if successful{"ok"}else{"failed"})
            .bind(detail)
            .bind(fingerprint)
            .bind(data)
            .execute(&mut *tx).await?;
        sqlx::query(
            "UPDATE docker_hosts SET operation=NULL,busy_until=NULL WHERE id=$1 AND operation=$2",
        )
        .bind(host)
        .bind(format!("compose-{job}"))
        .execute(&mut *tx)
        .await?;
        if successful && detail == "applied" && row.get::<Option<i64>, _>("base_id").is_some() {
            sqlx::query("UPDATE compose_agents SET scan_requested=true WHERE host_id=$1 AND jsonb_typeof(projects)='object'").bind(host).execute(&mut *tx).await?;
        }
        let meta = json!({
            "deployment":self.deployment,"host":host.to_string(),"project":stack.name,
            "job":job.to_string(),"detail":detail,"ok":successful
        });
        audit(
            &mut tx,
            None,
            None,
            row.get("actor"),
            "compose.result",
            meta,
        )
        .await?;
        tx.commit().await?;
        self.compose_wake.notify_waiters();
        Ok(json!({}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_domain::compose::env::Environment;

    #[test]
    fn sealed_inputs_are_bound_to_project_version_and_name() {
        let root = random();
        let stack = Stack {
            host: 2,
            rev: 1,
            name: "demo",
            key: "key",
        };
        let value = token();
        let old = token();
        let source = format!("# local\nMODE=dev\nAPI_TOKEN={old}\n");
        let request =
            json!({"files":[{"name":"compose.yml","text":"services: {}"}],"env":"MODE=dev\n"});
        let mut original: Document = serde_json::from_value(request.clone()).unwrap();
        original.private_env = Some(Environment {
            source: Some(source),
        });
        let bytes = serde_json::to_vec(&("API_TOKEN", &value)).unwrap();
        let cipher = hex::encode(
            stack
                .input_key(&root, 9)
                .public_key()
                .seal(&mut crypto_box::aead::OsRng, &bytes)
                .unwrap(),
        );
        let mut input = json!({"document":request,"secrets":{"API_TOKEN":cipher}});
        let next = stack.candidate(&root, 9, &original, &input).unwrap();
        let view = browser_view(&next, Some(&original)).unwrap();
        assert_eq!(view["updated"], json!(["API_TOKEN"]));
        assert!(!view.to_string().contains(&value) && !view.to_string().contains(&old));
        assert!(view.get("private_env").is_none());
        let payload = serde_json::to_vec(&next).unwrap();
        let sealed = seal(&root, &stack.context(10), &payload).unwrap();
        assert!(
            !sealed
                .windows(value.len())
                .any(|chunk| chunk == value.as_bytes())
        );
        assert!(open(&root, &stack.context(10), &sealed).unwrap() == payload);
        assert!(stack.candidate(&root, 8, &original, &input).is_err());
        assert!(
            Stack { host: 3, ..stack }
                .candidate(&root, 9, &original, &input)
                .is_err()
        );
        input["secrets"] = json!({"OTHER":cipher});
        assert!(stack.candidate(&root, 9, &original, &input).is_err());
    }
}

use super::*;
use russh::{Channel, ChannelMsg, client};

/// A grant can only name an already pinned server. Never accept connection
/// coordinates, usernames or a different saved credential from a WS frame.
pub struct TerminalTarget {
    uid: i64,
    host: i64,
    revision: i64,
    ssh_revision: i64,
    credential_revision: Option<i64>,
    user: String,
    sealed: Option<String>,
    trace: String,
}

pub struct Terminal {
    channel: Channel<client::Msg>,
    session: Session,
}

async fn wait_for_accept(channel: &mut Channel<client::Msg>, request: &'static str) -> Result<()> {
    loop {
        match channel.wait().await {
            // OpenSSH can adjust the send window before the request reply.
            Some(ChannelMsg::WindowAdjusted { .. }) => continue,
            Some(ChannelMsg::Success) => return Ok(()),
            _ => anyhow::bail!(request),
        }
    }
}

impl Service {
    pub async fn terminal_target(&self, uid: i64, v: &V) -> Result<TerminalTarget> {
        ensure!(v["deployment"] == self.deployment, "forbidden");
        let mut tx = self.db.begin().await?;
        admin::require_admin(&mut tx, uid).await?;
        let host = id(v, "host")?;
        let revision = id(v, "revision")?;
        let ssh_revision = id(v, "ssh_revision")?;
        let row=sqlx::query("SELECT coalesce(c.username,h.ssh_username) AS username,c.revision FROM docker_hosts h
            LEFT JOIN ssh_credentials c ON c.id=h.ssh_credential AND c.deployment=h.deployment
            WHERE h.deployment=$1 AND h.id=$2 AND h.revision=$3 AND h.ssh_revision=$4 AND h.ssh_pin IS NOT NULL")
          .bind(&self.deployment).bind(host).bind(revision).bind(ssh_revision).fetch_optional(&mut *tx).await?.context("conflict")?;
        let credential_revision: Option<i64> = row.get("revision");
        let user: String = row.try_get("username")?;
        let sealed = if let Some(version) = credential_revision {
            ensure!(
                version == id(v, "credential_revision")? && v["sealed"].is_null(),
                "conflict"
            );
            None
        } else {
            ensure!(self.temporary(uid, v)?.username == user, "forbidden");
            Some(string(v, "sealed")?.to_owned())
        };
        let target = TerminalTarget {
            uid,
            host,
            revision,
            ssh_revision,
            credential_revision,
            user,
            sealed,
            trace: token(),
        };
        tx.commit().await?;
        target
            .record(self, "terminal.request", "requested", 0)
            .await?;
        Ok(target)
    }
}

impl TerminalTarget {
    pub async fn record(
        &self,
        s: &Service,
        action: &str,
        reason: &str,
        seconds: u64,
    ) -> Result<()> {
        let mut tx = s.db.begin().await?;
        audit(
            &mut tx,
            None,
            None,
            self.uid,
            action,
            json!({"deployment":s.deployment,"host":self.host,
            "username":self.user,"connection":self.trace,"reason":reason,"seconds":seconds}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    async fn check(&self, s: &Service, cookie: &str) -> Result<PgRow> {
        sqlx::query("SELECT h.ssh_ip,h.ssh_port,h.ssh_pin,h.ssh_credential FROM docker_hosts h
            JOIN operator_sessions os ON os.digest=$1 AND os.operator_id=$2 AND os.revoked_at IS NULL AND os.expires_at>now()
            JOIN operators o ON o.id=os.operator_id AND o.epoch=os.epoch AND o.enabled AND o.admin
            LEFT JOIN ssh_credentials c ON c.deployment=h.deployment AND c.id=h.ssh_credential
            WHERE h.deployment=$3 AND h.id=$4 AND h.revision=$5 AND h.ssh_revision=$6
            AND c.revision IS NOT DISTINCT FROM $7 AND h.ssh_pin IS NOT NULL")
        .bind(digest(cookie)).bind(self.uid).bind(&s.deployment).bind(self.host).bind(self.revision)
        .bind(self.ssh_revision).bind(self.credential_revision).fetch_optional(&s.db).await?.context("forbidden")
    }

    pub async fn allowed(&self, s: &Service, cookie: &str) -> bool {
        self.check(s, cookie).await.is_ok()
    }

    pub async fn connect(
        &mut self,
        s: &Service,
        cookie: &str,
        cols: u32,
        rows: u32,
    ) -> Result<Terminal> {
        let host = self.check(s, cookie).await?;
        let login = if let Some(revision) = self.credential_revision {
            let mut tx = s.db.begin().await?;
            let login = s
                .saved_login(&mut tx, host.try_get("ssh_credential")?, revision)
                .await?;
            tx.commit().await?;
            login
        } else {
            s.temporary(self.uid, &json!({"sealed":self.sealed.take()}))?
        };
        ensure!(login.username == self.user, "forbidden");
        let addr = rules::target(
            host.try_get("ssh_ip")?,
            host.try_get::<i32, _>("ssh_port")?.try_into()?,
        )?;
        let session = Session::connect(addr, host.try_get("ssh_pin")?, login).await?;
        ensure!(self.allowed(s, cookie).await, "forbidden");
        Terminal::open(session, cols, rows).await
    }
}

impl Terminal {
    pub(super) async fn open(session: Session, cols: u32, rows: u32) -> Result<Self> {
        let mut channel = session.0.channel_open_session().await.context("ssh_pty")?;
        channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await
            .context("ssh_pty")?;
        wait_for_accept(&mut channel, "ssh_pty").await?;
        channel.request_shell(true).await.context("ssh_shell")?;
        wait_for_accept(&mut channel, "ssh_shell").await?;
        Ok(Terminal { session, channel })
    }

    pub async fn read(&mut self) -> Option<Vec<u8>> {
        loop {
            match self.channel.wait().await? {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    return Some(data.to_vec());
                }
                ChannelMsg::Eof | ChannelMsg::Close => return None,
                _ => {}
            }
        }
    }
    pub async fn write(&self, data: &[u8]) -> Result<()> {
        Ok(self.channel.data(data).await?)
    }
    pub async fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        Ok(self.channel.window_change(cols, rows, 0, 0).await?)
    }
    pub async fn close(&self) {
        let _ = self.channel.close().await;
        let _ = self
            .session
            .0
            .disconnect(russh::Disconnect::ByApplication, "", "")
            .await;
    }
}

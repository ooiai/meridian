use super::project::{Project, docker, output};
use anyhow::{Result, ensure};
use meridian_domain::compose::{Discovery, project_name};

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub struct Entry {
    pub info: Discovery,
    pub project: Option<Project>,
}

fn project_path(dir: &str, files: &str) -> Option<Project> {
    let dir = PathBuf::from(dir);
    if !dir.is_absolute()
        || dir.parent().is_none()
        || dir
            .components()
            .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return None;
    }
    let files = files
        .split(',')
        .map(|file| {
            let path = Path::new(file);
            if path.parent() != Some(&dir) {
                return None;
            }
            let name = path.file_name()?.to_str()?;
            (name.ends_with(".yml") || name.ends_with(".yaml")).then(|| name.to_owned())
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Project {
        dir,
        files,
        public_env: None,
    })
}

// Request only Compose metadata. Never inspect container environment or
// read the project files during discovery. Conflicting labels fail closed.
fn parse(rows: &str) -> Result<BTreeMap<String, Entry>> {
    let mut projects = BTreeMap::new();
    for row in rows.lines() {
        let [name, dir, files, state, service]: [String; 5] = serde_json::from_str(row)?;
        if !project_name(&name) {
            continue;
        }
        let key = crate::compose::project_key(&dir, &files);
        let entry = projects.entry(name).or_insert_with(|| {
            let project = project_path(&dir, &files);
            Entry {
                info: Discovery {
                    key: key.clone(),
                    total: 0,
                    running: 0,
                    blocked: project.is_none(),
                },
                project,
            }
        });
        entry.info.total += 1;
        entry.info.running += usize::from(state == "running");
        entry.info.blocked |= entry.info.key != key || service.is_empty();
    }
    ensure!(projects.len() <= 1000, "invalid");
    Ok(projects)
}

pub async fn discover() -> Result<BTreeMap<String, Entry>> {
    let fields = r#"[{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.project.working_dir")}},{{json (.Label "com.docker.compose.project.config_files")}},{{json .State}},{{json (.Label "com.docker.compose.service")}}]"#;
    let text = output(
        docker().args([
            "ps",
            "-a",
            "--no-trunc",
            "--filter",
            "label=com.docker.compose.project",
            "--format",
            fields,
        ]),
        8,
    )
    .await?;
    parse(&text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn groups_stopped_containers_preserves_order_and_blocks_ambiguous_paths() {
        let rows = r#"["app","/srv/app","/srv/app/compose.yml,/srv/app/override.yaml","running","web"]
["app","/srv/app","/srv/app/compose.yml,/srv/app/override.yaml","exited","db"]
["bad","/srv/app","/other/compose.yml","running","db"]
["dup","/srv/app","/srv/app/compose.yml","running","web"]
["dup","/srv/test","/srv/test/compose.yml","running","web"]"#;
        let items = parse(rows).unwrap();
        assert_eq!(items["app"].info.total, 2);
        assert_eq!(items["app"].info.running, 1);
        assert_eq!(
            items["app"].project.as_ref().unwrap().files,
            ["compose.yml", "override.yaml"]
        );
        assert!(items["bad"].info.blocked && items["dup"].info.blocked);
        assert!(
            !serde_json::to_string(&items["app"].info)
                .unwrap()
                .contains("srv")
        );
    }
}

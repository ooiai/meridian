use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub path: String,
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub after: String,
    pub create: Option<String>,
}

fn component(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && name.trim() == name
        && !name.contains(['/', '\\', ':', '$', ','])
        && !name.chars().any(char::is_control)
}

pub fn allowed(path: &Path) -> bool {
    let Some(s) = path.to_str() else { return false };
    if s == "/" {
        return true;
    }
    path.is_absolute()
        && s.len() <= 4096
        && s[1..].split('/').all(component)
        && ![
            "/etc",
            "/proc",
            "/sys",
            "/dev",
            "/root",
            "/run",
            "/boot",
            "/usr",
            "/bin",
            "/sbin",
            "/lib",
            "/lib64",
            "/snap",
            "/lost+found",
            "/var/run",
            "/var/lib/docker",
            "/var/lib/containerd",
            "/var/lib/kubelet",
            "/var/lib/meridian",
            "/var/lib/containers",
            "/var/log",
            "/var/spool",
            "/var/lock",
        ]
        .iter()
        .any(|blocked| path.starts_with(blocked))
}

// Browsable parents need not be mountable (e.g. /var contains /var/lib/docker).
pub fn mountable(path: &Path, project: &Path) -> bool {
    allowed(path)
        && !project.starts_with(path)
        && ![
            "/", "/home", "/tmp", "/var", "/var/lib", "/var/tmp", "/opt", "/srv", "/mnt", "/media",
        ]
        .iter()
        .any(|p| path == Path::new(p))
        && path.parent() != Some(Path::new("/home"))
}

impl Request {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.path == "." || allowed(Path::new(&self.path)),
            "invalid"
        );
        ensure!(
            self.search.len() <= 255
                && !self.search.chars().any(char::is_control)
                && (self.after.is_empty() || component(&self.after)),
            "invalid"
        );
        if let Some(leaf) = &self.create {
            ensure!(
                component(leaf)
                    && self.path != "/"
                    && self.search.is_empty()
                    && self.after.is_empty(),
                "invalid"
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_protects_system_paths_and_ancestors_but_accepts_external_data() {
        let project = Path::new("/srv/demo");
        for path in [
            "/data/postgres",
            "/mnt/磁盘/文件 1",
            "/srv/db",
            "/opt/app/data",
            "/srv/demo/data",
        ] {
            assert!(mountable(Path::new(path), project), "{path}");
        }
        for path in [
            "/",
            "/home",
            "/home/user",
            "/tmp",
            "/var/lib",
            "/srv",
            "/srv/demo",
            "/etc",
            "/proc/1",
            "/run/docker.sock",
            "/var/lib/docker/volumes",
            "/data/.ssh",
            "/data/../etc",
            "//etc",
            "/data/$DIR",
            "relative",
            "/data//vol",
        ] {
            assert!(!mountable(Path::new(path), project), "{path}");
        }
    }
}

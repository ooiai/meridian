use anyhow::{Context, Result, ensure};
use meridian_domain::compose::directory::{Request, allowed, mountable};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    sync::OnceLock,
};

pub(super) static TOKEN_PATH: OnceLock<PathBuf> = OnceLock::new();

fn selectable(path: &Path, project: &Path) -> bool {
    mountable(path, project)
        && TOKEN_PATH
            .get()
            .is_none_or(|token| !token.starts_with(path))
}

fn fd_path(file: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

// Anchor each lookup in the preceding open directory. A renamed path or
// symlink replacement cannot redirect mkdir or read_dir to another tree.
fn open_dir(path: &Path) -> Result<File> {
    ensure!(allowed(path), "mount");
    let mut parent = File::open("/")?;
    for part in path.iter().skip(1) {
        let mut options = File::options();
        options
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW);
        #[cfg(target_os = "linux")]
        options.custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_PATH);
        parent = options.open(fd_path(&parent).join(part))?;
    }
    Ok(parent)
}

fn confidential(dir: &File) -> bool {
    [
        ".ssh",
        ".gnupg",
        ".aws",
        ".kube",
        ".docker",
        ".lab",
        "agent.token",
        "docker.sock",
    ]
    .iter()
    .any(|n| fd_path(dir).join(n).symlink_metadata().is_ok())
}

pub(super) fn validate_bind(path: &Path, project: &Path, create: bool) -> Result<()> {
    ensure!(selectable(path, project), "mount");
    if let Ok(dir) = open_dir(path) {
        ensure!(!confidential(&dir), "mount");
    } else {
        ensure!(create, "mount");
        let parent = open_dir(path.parent().context("mount")?).context("mount")?;
        let leaf = fd_path(&parent).join(path.file_name().context("mount")?);
        ensure!(
            leaf.symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
            "mount"
        );
    }
    Ok(())
}

fn info(meta: &fs::Metadata) -> Value {
    json!({"uid":meta.uid(),"gid":meta.gid(),"mode":format!("{:04o}",meta.mode()&0o7777)})
}

pub(super) fn execute(project: &Path, req: Request) -> Result<Value> {
    req.validate()?;
    let path = if req.path == "." {
        project
    } else {
        Path::new(&req.path)
    };
    let dir = open_dir(path).context("mount")?;
    let anchor = fd_path(&dir);
    if let Some(leaf) = req.create {
        let child = path.join(&leaf);
        ensure!(selectable(&child, project), "mount");
        let created = fs::DirBuilder::new().mode(0o750).create(anchor.join(&leaf));
        if let Err(e) = created {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                anyhow::bail!("exists")
            }
            anyhow::bail!("mount")
        }
        return Ok(json!({"detail":"created","path":child}));
    }
    const PAGE: usize = 100;
    let mut entries = BTreeMap::new();
    let query = req.search.to_lowercase();
    for entry in fs::read_dir(&anchor).context("mount")?.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name <= req.after || !name.to_lowercase().contains(&query) || !allowed(&path.join(&name))
        {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            entries.insert(name, info(&meta));
            if entries.len() > PAGE + 1 {
                entries.pop_last();
            }
        }
    }
    let more = entries.len() > PAGE;
    let items: Vec<_> = entries
        .into_iter()
        .take(PAGE)
        .map(|(name, mut meta)| {
            meta["name"] = json!(name);
            meta
        })
        .collect();
    Ok(
        json!({"detail":"listed","path":path,"info":info(&dir.metadata()?),"selectable":selectable(path,project)&&!confidential(&dir),"items":items,"more":more}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(path: &Path) -> Request {
        Request {
            path: path.to_string_lossy().into_owned(),
            search: String::new(),
            after: String::new(),
            create: None,
        }
    }
    #[test]
    fn browse_and_create_external_dirs_without_following_links_or_returning_files() {
        let dir = std::env::temp_dir().join(format!("meridian-{:032x}", rand::random::<u128>()));
        let project = dir.join("project");
        let data = dir.join("data");
        fs::create_dir(&dir).unwrap();
        fs::create_dir(&project).unwrap();
        fs::create_dir(&data).unwrap();
        File::create(data.join("private-file")).unwrap();
        fs::create_dir(data.join(".hidden")).unwrap();
        std::os::unix::fs::symlink(&project, data.join("link")).unwrap();
        let mut create = request(&data);
        create.create = Some("Database 1".into());
        assert_eq!(execute(&project, create).unwrap()["detail"], "created");
        let page = execute(&project, request(&data)).unwrap();
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        assert_eq!(page["items"][0]["name"], "Database 1");
        assert!(validate_bind(&data, &project, false).is_ok());
        for name in [
            "link",
            "link/child",
            "private-file",
            ".hidden",
            "../project",
        ] {
            let path = data.join(name);
            assert!(validate_bind(&path, &project, true).is_err());
            assert!(execute(&project, request(&path)).is_err());
        }
        for name in ["link/child", "Database 1", "..", "/etc", "../project/child"] {
            let mut r = request(&data);
            r.create = Some(name.into());
            assert!(execute(&project, r).is_err());
        }
        assert!(!project.join("child").exists());
        for i in 0..104 {
            fs::create_dir(data.join(format!("entry{i:03}"))).unwrap();
        }
        let mut r = request(&data);
        r.search = "ENTRY".into();
        let page = execute(&project, r).unwrap();
        assert_eq!(page["more"], true);
        assert_eq!(page["items"][99]["name"], "entry099");
        let mut r = request(&data);
        r.after = "entry099".into();
        assert_eq!(
            execute(&project, r).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        fs::remove_dir_all(dir).unwrap();
    }
}

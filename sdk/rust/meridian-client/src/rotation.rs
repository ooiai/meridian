use super::*;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

impl MeridianClient {
    /// Opt in only for a private, writable credential directory owned by this instance.
    pub fn with_automatic_rotation(mut self) -> Self {
        self.automatic = writable(&self.config.credential_file);
        self
    }

    pub(super) async fn heartbeat(&self) -> Result<()> {
        if !self.automatic {
            self.call("report").await?;
            return Ok(());
        }
        let old = self.credential()?;
        let response = self.send("report", &old, "v1").await?;
        let path = &self.config.credential_file;
        if let Some(current) = response["key"].as_str() {
            update_slot_id(path, current)?;
        }
        let Some(id) = response["rotation"].as_str() else {
            return Ok(());
        };
        ensure!(
            id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid rotation"
        );
        let pending = path.with_added_extension(format!("{id}.secret"));
        // Persist before registration. A lost response or restart reuses the same digest.
        if !pending.try_exists()? {
            write_private(&pending, &hex::encode(rand::random::<[u8; 32]>()))?;
        }
        ensure!(writable(&pending), "invalid pending credential");
        let next = fs::read_to_string(&pending)?;
        ensure!(
            next.len() == 64 && next.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid pending credential"
        );
        let proposal = format!("{id}:{}", hex::encode(Sha256::digest(next.as_bytes())));
        let registered = self.send("rotate", &old, &proposal).await?;
        ensure!(registered["public_id"] == id, "rotation changed");
        self.validate(self.send("get", &next, "").await?)?;
        ensure!(
            self.credential()? == old && fs::read_to_string(&pending)? == next,
            "credential changed"
        );
        fs::rename(&pending, path)?;
        sync_parent(path)?;
        update_slot_id(path, id)?;
        // Only a report authenticated with the installed key retires its predecessor.
        let installed = self.credential()?;
        ensure!(installed == next, "credential changed");
        self.send("report", &installed, "v1").await?;
        Ok(())
    }
}

// bind.py slots have an adjacent public ID used by retire.py. Repair it after a crash.
fn update_slot_id(path: &Path, id: &str) -> Result<()> {
    let sidecar = path.with_extension("id");
    if path.extension().is_some_and(|ext| ext == "secret") && sidecar.try_exists()? {
        ensure!(
            sidecar.symlink_metadata()?.is_file()
                && id.len() == 16
                && id.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid slot"
        );
        if fs::read_to_string(&sidecar)?.trim() != id {
            write_private(&sidecar, id)?;
        }
    }
    Ok(())
}

fn writable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o077 == 0)
            && fs::OpenOptions::new().write(true).open(path).is_ok()
            && path.parent().is_some_and(|p| {
                p.metadata().is_ok_and(|m| {
                    m.is_dir() && m.permissions().mode() & 0o022 == 0 && !m.permissions().readonly()
                })
            })
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

fn sync_parent(path: &Path) -> Result<()> {
    fs::File::open(path.parent().context("credential directory")?)?.sync_all()?;
    Ok(())
}

fn write_private(path: &Path, value: &str) -> Result<()> {
    let tmp = path.with_added_extension(format!(
        "{}.tmp.secret",
        hex::encode(rand::random::<[u8; 8]>())
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut f = options.open(&tmp)?;
    let result = (|| -> Result<()> {
        f.write_all(value.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)?;
        sync_parent(path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

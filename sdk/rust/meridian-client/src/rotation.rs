use super::{MeridianClient, SyncError};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

type Result<T> = std::result::Result<T, SyncError>;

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
        if !(id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err(SyncError::Rotation);
        }
        self.health.rotation("prepare");
        let pending = path.with_added_extension(format!("{id}.secret"));
        // Persist before registration. A lost response or restart reuses the same digest.
        if !pending.try_exists()? {
            // A staged digest cannot be replaced. Never invent a different secret
            // after a crash or a lost disk.
            if response["rotation_staged"] == true {
                return Err(SyncError::MissingPendingCredential);
            }
            write_private(&pending, &hex::encode(rand::random::<[u8; 32]>()))?;
        }
        if !writable(&pending) {
            return Err(SyncError::Credential);
        }
        let next = fs::read_to_string(&pending)?;
        if !(next.len() == 64 && next.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err(SyncError::Credential);
        }
        let proposal = format!("{id}:{}", hex::encode(Sha256::digest(next.as_bytes())));
        self.health.rotation("register");
        let registered = self.send("rotate", &old, &proposal).await?;
        if registered["public_id"] != id {
            return Err(SyncError::Rotation);
        }
        self.health.rotation("verify");
        self.validate(self.send("get", &next, "").await?)?;
        if !(self.credential()? == old && fs::read_to_string(&pending)? == next) {
            return Err(SyncError::Credential);
        }
        self.health.rotation("install");
        fs::rename(&pending, path)?;
        sync_parent(path)?;
        // The public ID is advisory. A failed sidecar write must not delay
        // confirmation of a key already installed and verified on disk.
        let sidecar = update_slot_id(path, id);
        // Only a report authenticated with the installed key retires its predecessor.
        let installed = self.credential()?;
        if installed != next {
            return Err(SyncError::Credential);
        }
        self.health.rotation("confirm");
        self.send("report", &installed, "v1").await?;
        self.health.rotation("sidecar");
        sidecar
    }
}

// bind.py slots have an adjacent public ID used by retire.py. Repair it after a crash.
fn update_slot_id(path: &Path, id: &str) -> Result<()> {
    let sidecar = path.with_extension("id");
    if path.extension().is_some_and(|ext| ext == "secret") && sidecar.try_exists()? {
        if !(sidecar.symlink_metadata()?.is_file()
            && id.len() == 16
            && id.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(SyncError::Credential);
        }
        if fs::read_to_string(&sidecar)?.trim() != id {
            write_private(&sidecar, id)?;
        }
    }
    Ok(())
}

pub(super) fn writable(path: &Path) -> bool {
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

pub(super) fn sync_parent(path: &Path) -> Result<()> {
    fs::File::open(path.parent().ok_or(SyncError::Credential)?)?.sync_all()?;
    Ok(())
}

pub(super) fn write_private(path: &Path, value: &str) -> Result<()> {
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

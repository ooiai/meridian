use super::*;
use russh::{
    ChannelMsg, client,
    keys::PublicKeyOrCertificate,
    keys::{HashAlg, PrivateKeyWithHashAlg},
};
use std::{net::SocketAddr, sync::OnceLock};

pub(super) struct Peer {
    expected: Option<String>,
    observed: Arc<OnceLock<String>>,
}

impl client::Handler for Peer {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        server: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server else {
            return Ok(false);
        };
        let pin = key.fingerprint(HashAlg::Sha256).to_string();
        let _ = self.observed.set(pin.clone());
        Ok(self.expected.as_ref() == Some(&pin))
    }
}

async fn handshake(
    addr: SocketAddr,
    pin: Option<&str>,
) -> Result<(String, Option<client::Handle<Peer>>)> {
    let observed = Arc::new(OnceLock::new());
    let peer = Peer {
        expected: pin.map(str::to_owned),
        observed: observed.clone(),
    };
    let mut config = client::Config::default();
    config.inactivity_timeout = Some(Duration::from_secs(45));
    config.keepalive_interval = Some(Duration::from_secs(20));
    let ssh = client::connect(Arc::new(config), addr, peer).await;
    let actual = observed.get().context("ssh_unreachable")?;
    if let Some(expected) = pin {
        ensure!(actual == expected, "ssh_changed");
        Ok((actual.clone(), Some(ssh.context("ssh_unreachable")?)))
    } else {
        // Probe closes before user authentication. Only a confirmed pin can open a session.
        Ok((actual.clone(), None))
    }
}

pub(super) async fn fingerprint(addr: SocketAddr) -> Result<String> {
    Ok(handshake(addr, None).await?.0)
}

// Authentication and host verification are independent of the installer.
// No management endpoint accepts arbitrary shell input.
pub(super) struct Session(pub(super) client::Handle<Peer>);
impl Session {
    pub(super) async fn connect(addr: SocketAddr, pin: &str, auth: Login) -> Result<Self> {
        let mut ssh = handshake(addr, Some(pin)).await?.1.context("ssh_changed")?;
        let result = if auth.kind == "password" {
            ssh.authenticate_password(auth.username, auth.secret).await
        } else {
            let key = tokio::task::spawn_blocking(move || {
                russh::keys::decode_secret_key(
                    &auth.secret,
                    auth.passphrase.as_deref().filter(|p| !p.is_empty()),
                )
            })
            .await?
            .context("ssh_key")?;
            let algorithm = ssh.best_supported_rsa_hash().await?.flatten();
            ssh.authenticate_publickey(
                auth.username,
                PrivateKeyWithHashAlg::new(Arc::new(key), algorithm),
            )
            .await
        }
        .context("ssh_auth")?;
        ensure!(result.success(), "ssh_auth");
        Ok(Self(ssh))
    }

    async fn run(&self, script: &'static str, header: &str, binary: Option<&[u8]>) -> Result<u32> {
        let mut ch = self.0.channel_open_session().await?;
        ch.exec(
            true,
            format!("bash -c '{}'", script.replace('\'', "'\"'\"'")),
        )
        .await?;
        ch.data(header.as_bytes()).await?;
        if let Some(bytes) = binary {
            ch.data(bytes).await?;
        }
        ch.eof().await?;
        while let Some(msg) = ch.wait().await {
            if let ChannelMsg::ExitStatus { exit_status } = msg {
                return Ok(exit_status);
            }
        }
        anyhow::bail!("ssh_unreachable")
    }

    pub(super) async fn platform(&self) -> Result<&'static str> {
        match self.run(include_str!("check.sh"), "", None).await? {
            10 => Ok("x86_64"),
            11 => Ok("aarch64"),
            12 => anyhow::bail!("docker"),
            13 => anyhow::bail!("systemd"),
            _ => anyhow::bail!("platform"),
        }
    }

    pub(super) async fn apply(&self, header: &str, binary: Option<&[u8]>) -> Result<()> {
        match self.run(include_str!("manage.sh"), header, binary).await? {
            0 => Ok(()),
            20 => anyhow::bail!("exists"),
            21 => anyhow::bail!("callback"),
            22 => anyhow::bail!("register"),
            23 => anyhow::bail!("binary"),
            24 => anyhow::bail!("linger"),
            _ => anyhow::bail!("service"),
        }
    }
}

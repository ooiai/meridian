use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DockerAction {
    Start,
    Stop,
    Restart,
    Remove,
}

impl DockerAction {
    pub fn allowed(self, state: &str) -> bool {
        match self {
            Self::Start => matches!(state, "created" | "exited"),
            Self::Stop | Self::Restart => state == "running",
            Self::Remove => state == "exited",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DockerHost {
    pub name: String,
    pub address: std::net::SocketAddrV4,
    pub profile: String,
}

impl DockerHost {
    pub fn validate_name(name: &str) -> anyhow::Result<()> {
        anyhow::ensure!(
            !name.trim().is_empty()
                && name.trim() == name
                && name.chars().count() <= 64
                && !name.chars().any(char::is_control),
            "invalid"
        );
        Ok(())
    }
    pub fn validate(&self, deployment: &str) -> anyhow::Result<()> {
        Self::validate_name(&self.name)?;
        let ip = self.address.ip();
        anyhow::ensure!(
            crate::code(&self.profile)
                && (ip.is_private() || (deployment == "local-test" && ip.is_loopback()))
                && self.address.port() != 0,
            "invalid"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{DockerAction::*, DockerHost};

    #[test]
    fn docker_hosts_are_private_endpoints_with_safe_profile_names() {
        let mut host = DockerHost {
            name: "应用服务器".into(),
            address: "10.0.1.11:2376".parse().unwrap(),
            profile: "default".into(),
        };
        host.validate("production").unwrap();
        for addr in [
            "8.8.8.8:2376",
            "169.254.169.254:80",
            "192.168.0.1:0",
            "127.0.0.1:2376",
        ] {
            host.address = addr.parse().unwrap();
            assert!(host.validate("production").is_err());
        }
        host.validate("local-test").unwrap();
        host.profile = "../foo".into();
        assert!(host.validate("local-test").is_err());
    }

    #[test]
    fn only_exited_containers_can_be_removed() {
        assert!(Remove.allowed("exited"));
        assert!(Start.allowed("created") && Start.allowed("exited"));
        assert!(Stop.allowed("running") && Restart.allowed("running"));
        for state in ["created", "running", "paused", "restarting", "dead", ""] {
            assert!(!Remove.allowed(state));
        }
        assert!(
            !Start.allowed("running") && !Restart.allowed("exited") && !Stop.allowed("created")
        );
    }
}

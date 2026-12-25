use anyhow::{Result, ensure};
use std::net::{IpAddr, SocketAddr};

pub fn target(ip: &str, port: u16) -> Result<SocketAddr> {
    let addr: IpAddr = ip.parse::<IpAddr>()?.to_canonical();
    let allowed = match addr {
        IpAddr::V4(v) => {
            !v.is_link_local()
                && !v.is_broadcast()
                && v.octets()[0] != 0
                && v.octets()[0] < 224
                && v.octets() != [100, 100, 100, 200]
        }
        IpAddr::V6(v) => !v.is_unicast_link_local(),
    };
    ensure!(
        allowed
            && port > 0
            && !addr.is_loopback()
            && !addr.is_multicast()
            && !addr.is_unspecified(),
        "invalid"
    );
    Ok(SocketAddr::new(addr, port))
}

pub fn username(user: &str) -> Result<()> {
    ensure!(
        (1..=64).contains(&user.len())
            && !user.starts_with('-')
            && user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)),
        "invalid"
    );
    Ok(())
}

pub fn origin(value: &str) -> Result<()> {
    let url = url::Url::parse(value)?;
    ensure!(
        url.scheme() == "https"
            && url.host().is_some()
            && url.origin().ascii_serialization() == value.trim_end_matches('/')
            && url.port() != Some(0),
        "invalid"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_and_public_ips_only() {
        for ip in ["10.0.0.8", "203.0.113.20", "fd00::3"] {
            assert!(target(ip, 2222).is_ok());
        }
        for ip in [
            "127.0.0.1",
            "::ffff:127.0.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "fe80::1",
            "example.org",
            "10.0.0.1;id",
        ] {
            assert!(target(ip, 22).is_err());
        }
        assert!(target("10.0.0.1", 0).is_err());
        for value in [
            "http://host",
            "https://host/path",
            "https://user@host",
            "https://host?key=x",
            "https://host\n",
        ] {
            assert!(origin(value).is_err());
        }
        assert!(origin("https://192.168.50.1:6623").is_ok());
        assert!(origin("https://agent.example.org").is_ok());
        assert!(username("-bad").is_err());
    }
}

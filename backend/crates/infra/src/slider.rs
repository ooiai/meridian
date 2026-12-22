use super::*;
use redis::AsyncCommands;

impl Service {
    fn slider_key(&self, stage: &str, login: &str, nonce: &V) -> Result<String> {
        let nonce = nonce
            .as_str()
            .filter(|s| s.len() == 64)
            .context("slider_invalid")?;
        Ok(format!(
            "meridian:{}:slider:{stage}:{}:{}",
            self.deployment,
            digest(login),
            digest(nonce)
        ))
    }

    // An empty login is reserved for SSO. Each drag and each login attempt is single use.
    pub async fn slider(&self, v: &V) -> Result<V> {
        let login = v["login"].as_str().context("invalid")?;
        ensure!(login.is_empty() || code(login), "invalid");
        let mut conn = self.commands().await?;
        let nonce = json!(token());
        if v.get("challenge").is_none() {
            let key = self.slider_key("drag", login, &nonce)?;
            conn.set_ex::<_, _, ()>(key, 1, 60).await?;
            return Ok(json!({"challenge":nonce}));
        }
        let key = self.slider_key("drag", login, &v["challenge"])?;
        let issued: Option<u8> = conn.get_del(key).await?;
        ensure!(
            issued == Some(1) && valid_slide(&v["positions"]),
            "slider_invalid"
        );
        let key = self.slider_key("proof", login, &nonce)?;
        conn.set_ex::<_, _, ()>(key, 1, 90).await?;
        Ok(json!({"proof":nonce}))
    }

    pub async fn consume_slider(&self, login: &str, proof: &V) -> Result<()> {
        let key = self.slider_key("proof", login, proof)?;
        let used: Option<u8> = self.commands().await?.get_del(key).await?;
        ensure!(used == Some(1), "slider_invalid");
        Ok(())
    }
}

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use anyhow::{Result, anyhow, ensure};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use hmac::{Hmac, Mac};
use rand::{RngCore, rngs::OsRng};
use sha2::{Digest, Sha256};

pub fn random() -> [u8; 32] {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes
}
pub fn token() -> String {
    hex::encode(random())
}
pub fn digest(input: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(input))
}
pub fn mac(key: &[u8], context: &str, data: &[u8]) -> String {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).unwrap();
    m.update(context.as_bytes());
    m.update(&[0]);
    m.update(data);
    hex::encode(m.finalize().into_bytes())
}
pub fn seal(key: &[u8], context: &str, data: &[u8]) -> Result<Vec<u8>> {
    let mut out = random()[..12].to_vec();
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("invalid key"))?;
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(&out),
            Payload {
                msg: data,
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("seal"))?;
    out.extend(sealed);
    Ok(out)
}
pub fn open(key: &[u8], context: &str, data: &[u8]) -> Result<Vec<u8>> {
    ensure!(data.len() >= 28, "ciphertext");
    Aes256Gcm::new_from_slice(key)
        .map_err(|_| anyhow!("invalid key"))?
        .decrypt(
            Nonce::from_slice(&data[..12]),
            Payload {
                msg: &data[12..],
                aad: context.as_bytes(),
            },
        )
        .map_err(|_| anyhow!("decrypt"))
}
// The wire format is explicit. A raw CLI password can itself be 32 hex digits.
#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Password {
    Raw(String),
    StackLoom {
        stackloom: String,
        sealed: Option<String>,
    },
}

impl Password {
    pub fn read(value: &serde_json::Value) -> Result<Self> {
        let input: Self = serde_json::from_value(value.clone())?;
        match &input {
            Self::StackLoom { stackloom, sealed } => ensure!(
                sealed.as_ref().is_none_or(|value| value.len() <= 608)
                    && stackloom.len() == 32
                    && stackloom
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                "invalid"
            ),
            Self::Raw(raw) => ensure!(raw.len() <= 256, "invalid"),
        }
        Ok(input)
    }

    fn prehash(&self) -> String {
        match self {
            Self::Raw(raw) => {
                let first = hex::encode(md5::Md5::digest(raw.as_bytes()));
                hex::encode(md5::Md5::digest(first))
            }
            Self::StackLoom { stackloom, .. } => stackloom.clone(),
        }
    }

    // Only old Argon2 records need the original input. Never trust a second
    // client-supplied value as the digest to persist after verification.
    pub(super) fn for_record(
        self,
        stored: &str,
        key: impl FnOnce() -> crypto_box::SecretKey,
    ) -> Result<Self> {
        if stored.starts_with("$argon2")
            && let Self::StackLoom {
                sealed: Some(value),
                ..
            } = &self
        {
            let raw = hex::decode(value)
                .ok()
                .and_then(|bytes| key().unseal(&bytes).ok())
                .and_then(|bytes| String::from_utf8(bytes).ok())
                .ok_or_else(|| anyhow!("unauthorized"))?;
            let password = Self::Raw(raw);
            ensure!(password.same_as(&self), "unauthorized");
            return Ok(password);
        }
        Ok(self)
    }

    pub fn same_as(&self, other: &Self) -> bool {
        self.prehash() == other.prehash()
    }

    pub fn hash(&self) -> Result<String> {
        if let Self::Raw(raw) = self {
            ensure!(
                (8..=72).contains(&raw.encode_utf16().count()) && !raw.trim().is_empty(),
                "invalid"
            );
        }
        self.hash_for_storage()
    }

    pub(super) fn hash_for_storage(&self) -> Result<String> {
        let salt = SaltString::generate(&mut OsRng);
        let phc = Argon2::default()
            .hash_password(self.prehash().as_bytes(), &salt)
            .map_err(|_| anyhow!("hash"))?;
        Ok(format!("stackloom:{phc}"))
    }

    pub fn verify(&self, stored: &str) -> bool {
        let (input, phc) = if let Some(hash) = stored.strip_prefix("stackloom:") {
            (self.prehash(), hash)
        } else if let Self::Raw(raw) = self {
            (raw.clone(), stored)
        } else {
            return false;
        };
        PasswordHash::new(phc).is_ok_and(|v| {
            Argon2::default()
                .verify_password(input.as_bytes(), &v)
                .is_ok()
        })
    }
}

#[test]
fn stackloom_password_protocol_and_legacy_hashes() {
    // Public interoperability vector from stackloom-auth/password.test.ts.
    let input = Password::Raw("password123".into());
    let wire = Password::read(&serde_json::json!({"stackloom":"9df7a7314e3884b26222e2ccd834aa24"}))
        .unwrap();
    assert!(input.same_as(&wire));
    let stored = input.hash().unwrap();
    assert!(stored.starts_with("stackloom:$argon2id$"));
    assert!(wire.verify(&stored));
    assert!(!Password::Raw(wire.prehash()).verify(&stored));
    let old = Argon2::default()
        .hash_password(b"password123", &SaltString::generate(&mut OsRng))
        .unwrap()
        .to_string();
    assert!(input.verify(&old));
    assert!(!wire.verify(&old));
    assert!(Password::read(&serde_json::json!({"stackloom":"invalid"})).is_err());
    for invalid in ["x".repeat(7), " ".repeat(8), "x".repeat(73)] {
        assert!(Password::Raw(invalid).hash().is_err());
    }
}

#[test]
fn migration_requires_matching_sealed_password_and_digest() {
    let key = crypto_box::SecretKey::generate(&mut OsRng);
    let raw = token();
    let old = Argon2::default()
        .hash_password(raw.as_bytes(), &SaltString::generate(&mut OsRng))
        .unwrap()
        .to_string();
    let sealed = hex::encode(key.public_key().seal(&mut OsRng, raw.as_bytes()).unwrap());
    let password = Password::Raw(raw);
    let wire = |value: &str| Password::StackLoom {
        stackloom: password.prehash(),
        sealed: Some(value.to_string()),
    };
    let decoded = wire(&sealed).for_record(&old, || key.clone()).unwrap();
    assert!(decoded.verify(&old));
    assert!(wire(&sealed).verify(&decoded.hash_for_storage().unwrap()));
    assert!(wire("bad").for_record(&old, || key.clone()).is_err());
    let wrong = hex::encode(
        key.public_key()
            .seal(&mut OsRng, token().as_bytes())
            .unwrap(),
    );
    assert!(wire(&wrong).for_record(&old, || key).is_err());
}

#[test]
fn binding() {
    let key = random();
    let data = seal(&key, "A", b"x").unwrap();
    assert!(open(&key, "B", &data).is_err());
    assert_eq!(open(&key, "A", &data).unwrap(), b"x");
}

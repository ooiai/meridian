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
pub fn password(raw: &str) -> Result<String> {
    ensure!((14..=256).contains(&raw.len()), "password length");
    Argon2::default()
        .hash_password(raw.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|x| x.to_string())
        .map_err(|_| anyhow!("hash"))
}
pub fn verify(raw: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|v| {
        Argon2::default()
            .verify_password(raw.as_bytes(), &v)
            .is_ok()
    })
}

#[test]
fn binding() {
    let key = random();
    let data = seal(&key, "A", b"x").unwrap();
    assert!(open(&key, "B", &data).is_err());
    assert_eq!(open(&key, "A", &data).unwrap(), b"x");
}

//! Both endpoints use snow's NK state machine. The first message travels in
//! the authenticated POST. Only the second (forward-secret) message carries a grant.
pub use snow::{Keypair, TransportState};

fn builder(host: &[u8]) -> snow::Builder<'_> {
    snow::Builder::new("Noise_NK_25519_ChaChaPoly_SHA256".parse().unwrap())
        .prologue(host)
        .unwrap()
}

pub fn identity() -> Result<Keypair, snow::Error> {
    builder(&[]).generate_keypair()
}

pub fn accept(
    server: &Keypair,
    host: &[u8],
    request: &[u8],
    grant: &[u8],
) -> Result<(Vec<u8>, TransportState), snow::Error> {
    let mut hs = builder(host)
        .local_private_key(&server.private)?
        .build_responder()?;
    hs.read_message(request, &mut [])?;
    let mut reply = vec![0; grant.len() + 48];
    let n = hs.write_message(grant, &mut reply)?;
    reply.truncate(n);
    Ok((reply, hs.into_transport_mode()?))
}

#[cfg(any(test, target_os = "wasi"))]
fn initiate(
    server: &[u8],
    host: &[u8],
    request: &mut [u8],
) -> Result<snow::HandshakeState, snow::Error> {
    let mut hs = builder(host).remote_public_key(server)?.build_initiator()?;
    hs.write_message(&[], request)?;
    Ok(hs)
}

// One instance per worker. JS only exchanges bounded slices of the two buffers.
// No allocator, pointers or session handles are accepted from the network.
#[cfg(target_os = "wasi")]
mod wasm {
    use super::*;
    use std::cell::RefCell;

    struct Client {
        input: Vec<u8>,
        output: Vec<u8>,
        handshake: Option<snow::HandshakeState>,
        transport: Option<TransportState>,
    }

    thread_local! {
        static CLIENT: RefCell<Client> = RefCell::new(Client {
            input: vec![0;65535], output: vec![0;65535], handshake: None, transport: None,
        });
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn input() -> *mut u8 {
        CLIENT.with_borrow_mut(|c| c.input.as_mut_ptr())
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn output() -> *const u8 {
        CLIENT.with_borrow(|c| c.output.as_ptr())
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn start(len: usize) -> usize {
        CLIENT.with_borrow_mut(|c| {
            c.handshake = Some(initiate(&c.input[..32], &c.input[32..len], &mut c.output).unwrap());
            48
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn finish(len: usize) -> usize {
        CLIENT.with_borrow_mut(|c| {
            let mut hs = c.handshake.take().unwrap();
            let n = hs.read_message(&c.input[..len], &mut c.output).unwrap();
            c.transport = Some(hs.into_transport_mode().unwrap());
            n
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn encrypt(len: usize) -> usize {
        CLIENT.with_borrow_mut(|c| {
            c.transport
                .as_mut()
                .unwrap()
                .write_message(&c.input[..len], &mut c.output)
                .unwrap()
        })
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn decrypt(len: usize) -> usize {
        CLIENT.with_borrow_mut(|c| {
            c.transport
                .as_mut()
                .unwrap()
                .read_message(&c.input[..len], &mut c.output)
                .unwrap()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticate_host_grant_and_each_direction() {
        let key = identity().unwrap();
        let mut first = [0; 48];
        let mut client = initiate(&key.public, b"42", &mut first).unwrap();
        assert!(accept(&identity().unwrap(), b"42", &first, b"wrong key").is_err());
        assert!(accept(&key, b"43", &first, b"wrong host").is_err());
        let (reply, mut server) = accept(&key, b"42", &first, b"private grant").unwrap();
        assert!(!reply.windows(13).any(|w| w == b"private grant"));
        let mut buf = [0; 100];
        let n = client.read_message(&reply, &mut buf).unwrap();
        assert_eq!(&buf[..n], b"private grant");
        let mut client = client.into_transport_mode().unwrap();
        let mut packet = [0; 100];
        let n = client.write_message(b"command", &mut packet).unwrap();
        assert!(client.read_message(&packet[..n], &mut buf).is_err());
        assert_eq!(server.read_message(&packet[..n], &mut buf).unwrap(), 7);
        assert!(server.read_message(&packet[..n], &mut buf).is_err());
        let n = server.write_message(b"result", &mut packet).unwrap();
        packet[0] ^= 1;
        assert!(client.read_message(&packet[..n], &mut buf).is_err());
    }
}

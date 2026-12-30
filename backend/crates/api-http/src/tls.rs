//! Dedicated TLS-only listeners. Untrusted handshakes cannot block the
//! accept loop, consume terminal slots, or fall through to plain HTTP.
use anyhow::{Result, ensure};
use axum::serve::Listener;
use std::{
    io,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::timeout,
};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{
        self, RootCertStore, ServerConfig,
        pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
        server::WebPkiClientVerifier,
    },
    server::TlsStream,
};

type Peer = (TlsStream<TcpStream>, SocketAddr);

pub struct Mutual {
    listener: TcpListener,
    pending: JoinSet<Option<Peer>>,
    role: &'static str,
    dir: PathBuf,
    generation: PathBuf,
    acceptor: TlsAcceptor,
}

fn load(dir: &Path, role: &str) -> Result<TlsAcceptor> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let client = match role {
        "admin" => "console",
        "agent" => "edge",
        _ => anyhow::bail!("unknown listener"),
    };
    let mut roots = RootCertStore::empty();
    for ca in CertificateDer::pem_file_iter(dir.join(format!("{client}-ca.pem")))? {
        roots.add(ca?)?;
    }
    let verifier =
        WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone()).build()?;
    let cert = CertificateDer::from_pem_file(dir.join(format!("{role}.pem")))?;
    let key = PrivateKeyDer::from_pem_file(dir.join(format!("{role}.key")))?;
    let config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_client_cert_verifier(verifier)
        .with_single_cert(vec![cert], key)?;
    Ok(Arc::new(config).into())
}

impl Mutual {
    pub async fn bind(dir: &Path, role: &'static str, addr: &str) -> Result<Self> {
        let dir = dir.join("current");
        let generation = dir.canonicalize()?;
        ensure!(generation.is_dir(), "invalid TLS directory");
        Ok(Self {
            listener: TcpListener::bind(addr).await?,
            pending: JoinSet::new(),
            role,
            acceptor: load(&generation, role)?,
            dir,
            generation,
        })
    }
    fn refresh(&mut self) -> Result<()> {
        let next = self.dir.canonicalize()?;
        if next != self.generation {
            self.acceptor = load(&next, self.role)?;
            self.generation = next;
        }
        Ok(())
    }
}

impl Listener for Mutual {
    type Io = TlsStream<TcpStream>;
    type Addr = SocketAddr;
    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.listener.local_addr()
    }
    async fn accept(&mut self) -> Peer {
        loop {
            tokio::select! {
                result=self.pending.join_next(), if !self.pending.is_empty()=>{
                    if let Some(Ok(Some(peer)))=result {return peer}
                }
                result=self.listener.accept(), if self.pending.len()<64=>{
                    let Ok((stream,addr))=result else {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    };
                    if self.refresh().is_err(){eprintln!("TLS certificate reload failed");continue;}
                    let tls=self.acceptor.clone();
                    self.pending.spawn(async move {
                        stream.set_nodelay(true).ok()?;
                        let stream=timeout(Duration::from_secs(5),tls.accept(stream)).await.ok()?.ok()?;
                        Some((stream,addr))
                    });
                }
            }
        }
    }
}

use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh_sftp::{
    client::{SftpSession, error::Error as SftpError},
    protocol::{OpenFlags, StatusCode},
};
use serde::Deserialize;
use shared::env::Env;
use std::{future::Future, net::SocketAddr, sync::Arc, time::Duration};
use suppaftp::{
    Status as FtpStatus,
    list::File as ListedFile,
    tokio::{AsyncRustlsConnector, AsyncRustlsFtpStream},
    types::{FileType, FtpError, Mode},
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio_rustls::{
    TlsConnector,
    rustls::{
        ClientConfig, DigitallySignedStruct, Error as TlsError, RootCertStore, SignatureScheme,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        crypto::{CryptoProvider, aws_lc_rs, verify_tls12_signature, verify_tls13_signature},
        pki_types::{CertificateDer, ServerName, UnixTime},
    },
};
use utoipa::ToSchema;

use super::{
    budget::{Budget, Budgeted},
    pump::{Meter, pump},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_LISTING_BYTES: u64 = 16 * 1024 * 1024;
const MAX_FIELD_LENGTH: usize = 1024;
const MAX_KEY_LENGTH: usize = 16 * 1024;

#[derive(ToSchema, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Protocol {
    Sftp,
    Ftp,
    Ftps,
}

#[derive(ToSchema, Deserialize, Clone)]
pub struct Endpoint {
    #[schema(inline)]
    pub protocol: Protocol,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub private_key: String,
    #[serde(default)]
    pub passphrase: String,
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub allow_self_signed: bool,
}

impl Endpoint {
    pub fn problem(&self) -> Option<&'static str> {
        let fields = [&self.host, &self.username, &self.password, &self.passphrase];
        if fields
            .iter()
            .any(|field| field.len() > MAX_FIELD_LENGTH || field.chars().any(char::is_control))
            || self.private_key.len() > MAX_KEY_LENGTH
        {
            return Some("the login contains characters that are not allowed");
        }
        if self.host.trim().is_empty() || self.username.is_empty() || self.port == 0 {
            return Some("enter a host, a port and a username");
        }

        None
    }

    pub fn label(&self) -> String {
        format!("{}@{}:{}", self.username, self.host.trim(), self.port)
    }
}

pub struct Entry {
    pub name: String,
    pub size: u64,
    pub directory: bool,
    pub special: bool,
}

struct HostKey {
    expected: Option<String>,
    seen: Arc<parking_lot::Mutex<Option<String>>>,
}

impl russh::client::Handler for HostKey {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server_public_key else {
            return Ok(false);
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let accepted = self
            .expected
            .as_ref()
            .is_none_or(|expected| *expected == fingerprint);
        *self.seen.lock() = Some(fingerprint);

        Ok(accepted)
    }
}

#[derive(Debug)]
struct AnyCertificate(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls12_signature(
            message,
            certificate,
            signature,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(
            message,
            certificate,
            signature,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

pub struct SftpRemote {
    files: SftpSession,
    budget: Budget,
    fingerprint: Option<String>,
    _session: russh::client::Handle<HostKey>,
}

pub enum Remote {
    Sftp(Box<SftpRemote>),
    Ftp(Box<AsyncRustlsFtpStream>),
}

async fn answer<T, E: Into<anyhow::Error>>(
    limit: Duration,
    work: impl Future<Output = Result<T, E>>,
) -> Result<T, anyhow::Error> {
    match tokio::time::timeout(limit, work).await {
        Ok(result) => result.map_err(Into::into),
        Err(_) => Err(anyhow::anyhow!("the other server did not answer in time")),
    }
}

async fn connect_sftp(
    addresses: &[SocketAddr],
    endpoint: &Endpoint,
) -> Result<SftpRemote, anyhow::Error> {
    let seen = Arc::new(parking_lot::Mutex::new(None));
    let handler = HostKey {
        expected: endpoint.fingerprint.clone(),
        seen: Arc::clone(&seen),
    };
    let config = russh::client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        ..Default::default()
    };
    let mut session = match answer(
        CONNECT_TIMEOUT,
        russh::client::connect(Arc::new(config), addresses, handler),
    )
    .await
    {
        Ok(session) => session,
        Err(error) if matches!(error.downcast_ref(), Some(russh::Error::UnknownKey)) => {
            return Err(anyhow::anyhow!(
                "the identity of the other server changed since you connected, connect again"
            ));
        }
        Err(error) => return Err(error),
    };

    let accepted = if endpoint.private_key.trim().is_empty() {
        answer(
            ANSWER_TIMEOUT,
            session.authenticate_password(&endpoint.username, &endpoint.password),
        )
        .await?
    } else {
        let passphrase = (!endpoint.passphrase.is_empty()).then_some(endpoint.passphrase.as_str());
        let key = shared::git::parse_private_key(endpoint.private_key.trim(), passphrase)
            .map_err(|_| anyhow::anyhow!("the private key or its passphrase is not valid"))?;
        let hash = answer(ANSWER_TIMEOUT, session.best_supported_rsa_hash())
            .await?
            .flatten();
        answer(
            ANSWER_TIMEOUT,
            session.authenticate_publickey(
                &endpoint.username,
                PrivateKeyWithHashAlg::new(Arc::new(key), hash),
            ),
        )
        .await?
    };
    if !accepted.success() {
        return Err(anyhow::anyhow!("the username or password is wrong"));
    }

    let channel = answer(ANSWER_TIMEOUT, session.channel_open_session()).await?;
    answer(ANSWER_TIMEOUT, channel.request_subsystem(true, "sftp")).await?;
    let budget = Budget::default();
    let stream = Budgeted::new(channel.into_stream(), budget.clone());
    let files = answer(ANSWER_TIMEOUT, SftpSession::new(stream)).await?;
    let fingerprint = seen.lock().clone();

    Ok(SftpRemote {
        files,
        budget,
        fingerprint,
        _session: session,
    })
}

fn tls_config(allow_self_signed: bool) -> Result<ClientConfig, TlsError> {
    let provider = Arc::new(aws_lc_rs::default_provider());
    let builder = ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_safe_default_protocol_versions()?;

    Ok(if allow_self_signed {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCertificate(provider)))
            .with_no_client_auth()
    } else {
        builder
            .with_root_certificates(RootCertStore {
                roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
            })
            .with_no_client_auth()
    })
}

async fn connect_ftp(
    addresses: &[SocketAddr],
    endpoint: &Endpoint,
) -> Result<AsyncRustlsFtpStream, anyhow::Error> {
    let mut connected = Err(anyhow::anyhow!("the host was not found"));
    for address in addresses {
        connected = answer(
            CONNECT_TIMEOUT,
            AsyncRustlsFtpStream::connect_timeout(*address, CONNECT_TIMEOUT),
        )
        .await
        .map(|stream| (stream, address.is_ipv6()));
        if connected.is_ok() {
            break;
        }
    }
    let (mut stream, is_ipv6) = connected?;
    stream.set_passive_nat_workaround(true);
    if is_ipv6 {
        stream.set_mode(Mode::ExtendedPassive);
    }
    if endpoint.protocol == Protocol::Ftps {
        let connector = AsyncRustlsConnector::from(TlsConnector::from(Arc::new(tls_config(
            endpoint.allow_self_signed,
        )?)));
        stream = answer(
            ANSWER_TIMEOUT,
            stream.into_secure(connector, endpoint.host.trim()),
        )
        .await?;
    }
    answer(
        ANSWER_TIMEOUT,
        stream.login(endpoint.username.as_str(), endpoint.password.as_str()),
    )
    .await
    .map_err(|_| anyhow::anyhow!("the username or password is wrong"))?;
    answer(ANSWER_TIMEOUT, stream.transfer_type(FileType::Binary)).await?;

    Ok(stream)
}

fn too_many_files() -> anyhow::Error {
    anyhow::anyhow!("this folder has too many files")
}

pub fn is_missing(error: &anyhow::Error) -> bool {
    match error.downcast_ref() {
        Some(SftpError::Status(status)) => status.status_code == StatusCode::NoSuchFile,
        _ => match error.downcast_ref() {
            Some(FtpError::UnexpectedResponse(response)) => match response.status {
                FtpStatus::FileUnavailable => true,
                FtpStatus::RequestFileActionIgnored => String::from_utf8_lossy(&response.body)
                    .to_ascii_lowercase()
                    .contains("no files"),
                _ => false,
            },
            _ => false,
        },
    }
}

async fn list_ftp(
    stream: &mut AsyncRustlsFtpStream,
    command: &str,
    path: &str,
) -> Result<Vec<String>, anyhow::Error> {
    let (_, mut data) = stream
        .custom_data_command(
            format!("{command} {path}"),
            &[FtpStatus::AboutToSend, FtpStatus::AlreadyOpen],
        )
        .await?;
    let mut limited = BufReader::new((&mut data).take(MAX_LISTING_BYTES));
    let lines = AsyncRustlsFtpStream::get_lines_from_stream(&mut limited).await?;
    if limited.get_ref().limit() == 0 {
        return Err(too_many_files());
    }
    data.finish().await?;

    Ok(lines)
}

fn parse_listing(lines: &[String]) -> Vec<Entry> {
    lines
        .iter()
        .filter(|line| {
            let line = line.to_ascii_lowercase();
            !line.contains("type=cdir")
                && !line.contains("type=pdir")
                && !line.starts_with("total ")
        })
        .filter_map(|line| ListedFile::try_from(line.as_str()).ok())
        .filter(|file| !matches!(file.name(), "." | ".."))
        .map(|file| Entry {
            name: file.name().to_owned(),
            size: file.size() as u64,
            directory: file.is_directory(),
            special: file.is_symlink(),
        })
        .collect()
}

impl Remote {
    pub async fn connect(env: &Arc<Env>, endpoint: &Endpoint) -> Result<Self, anyhow::Error> {
        let addresses = shared::net::resolve_allowed_addresses(
            env,
            endpoint.host.trim(),
            endpoint.port,
            "file transfer",
        )
        .await
        .map_err(|_| anyhow::anyhow!("the host was not found or is not allowed"))?;
        if addresses.is_empty() {
            return Err(anyhow::anyhow!("the host was not found or is not allowed"));
        }

        match endpoint.protocol {
            Protocol::Sftp => Ok(Self::Sftp(Box::new(
                connect_sftp(&addresses, endpoint).await?,
            ))),
            Protocol::Ftp | Protocol::Ftps => Ok(Self::Ftp(Box::new(
                connect_ftp(&addresses, endpoint).await?,
            ))),
        }
    }

    pub fn fingerprint(&self) -> Option<&str> {
        match self {
            Self::Sftp(remote) => remote.fingerprint.as_deref(),
            Self::Ftp(_) => None,
        }
    }

    pub async fn home(&mut self) -> Result<String, anyhow::Error> {
        let home = match self {
            Self::Sftp(remote) => answer(ANSWER_TIMEOUT, remote.files.canonicalize("."))
                .await?
                .to_string(),
            Self::Ftp(stream) => answer(ANSWER_TIMEOUT, stream.pwd()).await?,
        };

        Ok(if home.starts_with('/') {
            home
        } else {
            "/".to_owned()
        })
    }

    pub async fn list(&mut self, path: &str) -> Result<Vec<Entry>, anyhow::Error> {
        match self {
            Self::Sftp(remote) => {
                remote.budget.limit(MAX_LISTING_BYTES);
                let listing = answer(ANSWER_TIMEOUT, remote.files.read_dir(path)).await;
                if remote.budget.is_spent() {
                    return Err(too_many_files());
                }
                remote.budget.lift();

                Ok(listing?
                    .map(|entry| {
                        let metadata = entry.metadata();
                        let kind = entry.file_type();
                        Entry {
                            name: entry.file_name().to_string(),
                            size: metadata.len(),
                            directory: kind.is_dir(),
                            special: kind.is_symlink() || kind.is_other(),
                        }
                    })
                    .filter(|entry| !matches!(entry.name.as_str(), "." | ".."))
                    .collect())
            }
            Self::Ftp(stream) => {
                let lines = match answer(ANSWER_TIMEOUT, list_ftp(stream, "MLSD", path)).await {
                    Ok(lines) => lines,
                    Err(_) => answer(ANSWER_TIMEOUT, list_ftp(stream, "LIST", path)).await?,
                };

                Ok(parse_listing(&lines))
            }
        }
    }

    pub async fn make_directory(&mut self, path: &str) -> Result<(), anyhow::Error> {
        match self {
            Self::Sftp(remote) => answer(ANSWER_TIMEOUT, remote.files.create_dir(path)).await,
            Self::Ftp(stream) => answer(ANSWER_TIMEOUT, stream.mkdir(path)).await,
        }
    }

    pub async fn download(
        &mut self,
        path: &str,
        output: &mut (impl AsyncWrite + Unpin + Send),
        meter: &Meter,
    ) -> Result<(), anyhow::Error> {
        match self {
            Self::Sftp(remote) => {
                let mut file = answer(ANSWER_TIMEOUT, remote.files.open(path)).await?;
                pump(&mut file, output, meter).await?;
                answer(ANSWER_TIMEOUT, file.close()).await
            }
            Self::Ftp(stream) => {
                let mut data = answer(ANSWER_TIMEOUT, stream.retr_as_stream(path)).await?;
                pump(&mut data, output, meter).await?;
                answer(ANSWER_TIMEOUT, data.finish()).await
            }
        }
    }

    pub async fn upload(
        &mut self,
        path: &str,
        input: &mut (impl AsyncRead + Unpin + Send),
        meter: &Meter,
    ) -> Result<(), anyhow::Error> {
        match self {
            Self::Sftp(remote) => {
                let flags = OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE;
                let mut file =
                    answer(ANSWER_TIMEOUT, remote.files.open_with_flags(path, flags)).await?;
                pump(input, &mut file, meter).await?;
                answer(ANSWER_TIMEOUT, file.flush()).await?;
                answer(ANSWER_TIMEOUT, file.close()).await
            }
            Self::Ftp(stream) => {
                let mut data = answer(ANSWER_TIMEOUT, stream.put_with_stream(path)).await?;
                pump(input, &mut data, meter).await?;
                answer(ANSWER_TIMEOUT, data.finish()).await
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Endpoint, Entry, Protocol, Remote, connect_ftp, is_missing, parse_listing};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };

    fn endpoint() -> Endpoint {
        Endpoint {
            protocol: Protocol::Ftp,
            host: "example.com".into(),
            port: 21,
            username: "steve".into(),
            password: "secret".into(),
            private_key: String::new(),
            passphrase: String::new(),
            fingerprint: None,
            allow_self_signed: false,
        }
    }

    #[test]
    fn line_breaks_in_a_login_are_refused() {
        assert!(endpoint().problem().is_none());
        for (username, password) in [("a\r\nDELE x", "b"), ("a", "b\nQUIT"), ("", "b")] {
            let endpoint = Endpoint {
                username: username.into(),
                password: password.into(),
                ..endpoint()
            };
            assert!(endpoint.problem().is_some());
        }
    }

    #[test]
    fn listings_of_different_servers_are_read() {
        let lines = [
            "type=cdir;modify=20260101000000; /",
            "type=dir;modify=20260101000000; world",
            "type=file;size=12;modify=20260101000000; server.properties",
            "total 8",
            "drwxr-xr-x 2 mc mc 4096 Jan 01 10:00 plugins",
            "-rw-r--r-- 1 mc mc 77 Jan 01 10:00 my notes.txt",
            "drwxr-xr-x 2 mc mc 4096 Jan 01 10:00 ..",
        ]
        .map(str::to_owned);
        let entries = parse_listing(&lines);
        let summary: Vec<_> = entries
            .iter()
            .map(|entry| (entry.name.as_str(), entry.directory))
            .collect();
        assert_eq!(
            summary,
            [
                ("world", true),
                ("server.properties", false),
                ("plugins", true),
                ("my notes.txt", false),
            ]
        );
        assert_eq!(entries[1].size, 12);
    }

    async fn list_from_server(path: &str) -> Result<Vec<Entry>, anyhow::Error> {
        let control = TcpListener::bind("127.0.0.1:0").await?;
        let address = control.local_addr()?;
        tokio::spawn(async move {
            let (stream, _) = control.accept().await.unwrap();
            let (reader, mut writer) = stream.into_split();
            let mut commands = BufReader::new(reader).lines();
            let data = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = data.local_addr().unwrap().port();
            writer.write_all(b"220 ready\r\n").await.unwrap();
            while let Ok(Some(command)) = commands.next_line().await {
                let answer = match command.as_str() {
                    "USER steve" => "331 password".to_owned(),
                    "PASS secret" => "230 welcome".to_owned(),
                    "PASV" => format!("227 ok (127,0,0,1,{},{})", port >> 8, port & 0xff),
                    "MLSD /missing" | "LIST /missing" => "550 not found".to_owned(),
                    "MLSD /my files" | "MLSD /endless" | "LIST /endless" => {
                        let (mut listing, _) = data.accept().await.unwrap();
                        writer.write_all(b"150 listing\r\n").await.unwrap();
                        let line = b"type=file;size=12; notes.txt\r\n";
                        if command.ends_with("/endless") {
                            while listing.write_all(&line.repeat(1000)).await.is_ok() {}
                        } else {
                            listing.write_all(line).await.unwrap();
                        }
                        drop(listing);
                        "226 done".to_owned()
                    }
                    _ => "200 ok".to_owned(),
                };
                if writer
                    .write_all(format!("{answer}\r\n").as_bytes())
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        let stream = connect_ftp(&[address], &endpoint()).await?;

        Remote::Ftp(Box::new(stream)).list(path).await
    }

    #[tokio::test]
    async fn folders_are_listed_over_ftp() {
        let entries = list_from_server("/my files").await.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(
            (entries[0].name.as_str(), entries[0].size),
            ("notes.txt", 12)
        );

        let error = list_from_server("/missing").await.err().unwrap();
        assert!(is_missing(&error));
    }

    #[tokio::test]
    async fn endless_listings_are_refused() {
        let error = list_from_server("/endless").await.err().unwrap();
        assert_eq!(error.to_string(), "this folder has too many files");
        assert!(!is_missing(&error));
    }
}

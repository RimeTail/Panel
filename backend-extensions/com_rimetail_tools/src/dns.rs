use anyhow::Context;
use serde::{Deserialize, Serialize};
use shared::{
    State,
    models::{ByUuid, server::Server},
};
use std::{net::IpAddr, sync::LazyLock};

pub const DOMAIN: &str = "rimetail.com";

const API_URL: &str = "https://api.cloudflare.com/client/v4/zones";
const SERVICE_PREFIX: &str = "_minecraft._tcp.";
const OWNER_PREFIX: &str = "panel-server:";
const LOCK: &str = "rimetail::subdomains";
const RECORD_LIMIT: usize = 190;
const RESERVED_NAMES: &[&str] = &[
    "abuse",
    "account",
    "admin",
    "api",
    "app",
    "assets",
    "autoconfig",
    "autodiscover",
    "backup",
    "beta",
    "billing",
    "blog",
    "bot",
    "cdn",
    "dashboard",
    "demo",
    "dev",
    "discord",
    "docs",
    "ftp",
    "help",
    "host",
    "hosting",
    "imap",
    "invoice",
    "localhost",
    "login",
    "mail",
    "moderator",
    "news",
    "official",
    "panel",
    "pay",
    "paypal",
    "pop",
    "rimetail",
    "root",
    "security",
    "sftp",
    "shop",
    "smtp",
    "speed",
    "staff",
    "staging",
    "static",
    "status",
    "store",
    "support",
    "team",
    "test",
    "vpn",
    "webmail",
    "wiki",
    "www",
];

static ZONE: LazyLock<Option<Zone>> = LazyLock::new(|| {
    let read = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };

    Some(Zone {
        id: read("RIMETAIL_DNS_ZONE")?,
        token: read("RIMETAIL_DNS_TOKEN")?,
    })
});

pub struct Zone {
    id: String,
    token: String,
}

#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    #[serde(default)]
    errors: Vec<serde_json::Value>,
    result: Option<T>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Target {
    priority: u16,
    weight: u16,
    port: u16,
    target: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Record {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    comment: Option<String>,
    data: Option<serde_json::Value>,
}

impl Record {
    fn owner(&self) -> Option<uuid::Uuid> {
        if self.kind != "SRV" || !self.name.starts_with(SERVICE_PREFIX) {
            return None;
        }

        self.comment
            .as_deref()?
            .strip_prefix(OWNER_PREFIX)?
            .parse()
            .ok()
    }

    fn label(&self) -> Option<&str> {
        self.name
            .strip_prefix(SERVICE_PREFIX)
            .unwrap_or(&self.name)
            .strip_suffix(DOMAIN)?
            .strip_suffix('.')
    }

    fn target(&self) -> Option<Target> {
        serde_json::from_value(self.data.clone()?).ok()
    }
}

pub enum ClaimError {
    Taken,
    Full,
    NoAddress,
    Failed(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for ClaimError {
    fn from(error: E) -> Self {
        Self::Failed(error.into())
    }
}

impl Zone {
    pub fn configured() -> Option<&'static Self> {
        ZONE.as_ref()
    }

    async fn send<T: serde::de::DeserializeOwned>(
        &self,
        state: &State,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<T, anyhow::Error> {
        let mut request = state
            .client
            .request(method, format!("{API_URL}/{}/dns_records{path}", self.id))
            .bearer_auth(&self.token)
            .timeout(std::time::Duration::from_secs(15));
        if let Some(body) = body {
            request = request.json(&body);
        }

        let response: Envelope<T> = request.send().await?.json().await?;
        if !response.success {
            anyhow::bail!("dns request was refused: {:?}", response.errors);
        }

        response.result.context("dns response has no result")
    }

    async fn records(&self, state: &State) -> Result<Vec<Record>, anyhow::Error> {
        self.send(state, reqwest::Method::GET, "?per_page=1000", None)
            .await
    }

    async fn save(
        &self,
        state: &State,
        existing: Option<&Record>,
        name: &str,
        server: uuid::Uuid,
        target: &Target,
    ) -> Result<(), anyhow::Error> {
        let (method, path) = match existing {
            Some(record) => (reqwest::Method::PUT, format!("/{}", record.id)),
            None => (reqwest::Method::POST, String::new()),
        };

        self.send::<serde_json::Value>(
            state,
            method,
            &path,
            Some(serde_json::json!({
                "type": "SRV",
                "name": format!("{SERVICE_PREFIX}{name}.{DOMAIN}"),
                "ttl": 60,
                "comment": format!("{OWNER_PREFIX}{server}"),
                "data": target,
            })),
        )
        .await?;

        Ok(())
    }

    async fn delete(&self, state: &State, record: &Record) -> Result<(), anyhow::Error> {
        self.send::<serde_json::Value>(
            state,
            reqwest::Method::DELETE,
            &format!("/{}", record.id),
            None,
        )
        .await?;

        Ok(())
    }
}

pub fn is_valid_name(name: &str) -> bool {
    (3..=30).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
}

fn is_reserved(name: &str) -> bool {
    let without_number = name.trim_end_matches(|character: char| character.is_ascii_digit());

    RESERVED_NAMES.contains(&name)
        || without_number == "node"
        || without_number == "ns"
        || without_number == "mx"
        || name.contains("rimetail")
}

async fn target_of(state: &State, server: &Server) -> Result<Option<Target>, anyhow::Error> {
    let Some(allocation) = server.allocation.as_ref().map(|own| &own.allocation) else {
        return Ok(None);
    };

    let alias = allocation
        .ip_alias
        .as_deref()
        .filter(|alias| alias.contains('.') && alias.parse::<IpAddr>().is_err())
        .map(str::to_string);
    let host = match alias {
        Some(alias) => Some(alias),
        None => {
            let node = server.node.fetch_cached(&state.database).await?;
            node.public_url
                .as_ref()
                .unwrap_or(&node.url)
                .domain()
                .map(str::to_string)
        }
    };

    Ok(host.map(|target| Target {
        priority: 0,
        weight: 0,
        port: allocation.port as u16,
        target,
    }))
}

pub async fn current(
    zone: &Zone,
    state: &State,
    server: uuid::Uuid,
) -> Result<Option<String>, anyhow::Error> {
    let records = zone.records(state).await?;

    Ok(records
        .iter()
        .find(|record| record.owner() == Some(server))
        .and_then(Record::label)
        .map(str::to_string))
}

pub async fn claim(
    zone: &Zone,
    state: &State,
    server: &Server,
    name: &str,
) -> Result<(), ClaimError> {
    if is_reserved(name) {
        return Err(ClaimError::Taken);
    }

    let target = target_of(state, server)
        .await?
        .ok_or(ClaimError::NoAddress)?;
    let _lock = state.cache.lock(LOCK, Some(60), Some(10_000)).await?;
    let records = zone.records(state).await?;
    let own = records
        .iter()
        .find(|record| record.owner() == Some(server.uuid));

    let taken = records.iter().any(|record| {
        record.owner() != Some(server.uuid)
            && record
                .label()
                .is_some_and(|label| label == name || label.ends_with(&format!(".{name}")))
    });
    if taken {
        return Err(ClaimError::Taken);
    }
    if own.is_none() && records.len() >= RECORD_LIMIT {
        return Err(ClaimError::Full);
    }

    zone.save(state, own, name, server.uuid, &target).await?;

    Ok(())
}

pub async fn release(zone: &Zone, state: &State, server: uuid::Uuid) -> Result<(), anyhow::Error> {
    let _lock = state.cache.lock(LOCK, Some(60), Some(10_000)).await?;

    for record in zone.records(state).await? {
        if record.owner() == Some(server) {
            zone.delete(state, &record).await?;
        }
    }

    Ok(())
}

pub async fn synchronize(state: &State) -> Result<(), anyhow::Error> {
    let Some(zone) = Zone::configured() else {
        return Ok(());
    };
    let _lock = state.cache.lock(LOCK, Some(120), Some(10_000)).await?;

    for record in zone.records(state).await? {
        let Some(owner) = record.owner() else {
            continue;
        };
        let Some(server) = Server::by_uuid_optional(&state.database, owner).await? else {
            tracing::info!(name = record.name, "removing address of a deleted server");
            zone.delete(state, &record).await?;
            continue;
        };

        if let Some(name) = record.label()
            && let Some(target) = target_of(state, &server).await?
            && record.target().as_ref() != Some(&target)
        {
            zone.save(state, Some(&record), name, owner, &target)
                .await?;
        }
    }

    Ok(())
}

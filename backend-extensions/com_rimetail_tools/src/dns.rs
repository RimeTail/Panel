use anyhow::Context;
use serde::{Deserialize, Serialize};
use shared::{
    State,
    models::{ByUuid, server::Server},
};
use std::{collections::HashMap, net::IpAddr, sync::LazyLock};

pub const DOMAIN: &str = "rimetail.com";

const API_URL: &str = "https://api.cloudflare.com/client/v4/zones";
const SERVICE_PREFIX: &str = "_minecraft._tcp.";
const OWNER_PREFIX: &str = "panel-server:";
const PAGE_PREFIX: &str = "panel-page:";
const LOCK: &str = "rimetail::subdomains";
const RECORD_LIMIT: usize = 190;
const PAGE_RECORD_LIMIT: usize = 150;
const SYNCHRONIZE_LOCK_SECONDS: u64 = 120;
const RESERVED_NAMES: &[&str] = &[
    "abuse",
    "account",
    "accounts",
    "admin",
    "api",
    "app",
    "assets",
    "auth",
    "autoconfig",
    "autodiscover",
    "backup",
    "beta",
    "billing",
    "blog",
    "bot",
    "cdn",
    "checkout",
    "console",
    "contact",
    "dashboard",
    "demo",
    "dev",
    "discord",
    "dns",
    "docs",
    "ftp",
    "grafana",
    "help",
    "host",
    "hosting",
    "hostmaster",
    "imap",
    "info",
    "invoice",
    "invoices",
    "legal",
    "localhost",
    "login",
    "mail",
    "moderator",
    "mx",
    "news",
    "node",
    "noreply",
    "ns",
    "oauth",
    "official",
    "order",
    "orders",
    "panel",
    "password",
    "pay",
    "payment",
    "payments",
    "paypal",
    "pop",
    "postmaster",
    "refund",
    "refunds",
    "register",
    "root",
    "secure",
    "security",
    "sftp",
    "shop",
    "signin",
    "signup",
    "smtp",
    "speed",
    "sso",
    "staff",
    "staging",
    "static",
    "status",
    "store",
    "support",
    "team",
    "test",
    "verify",
    "vpn",
    "webhook",
    "webmail",
    "wiki",
    "www",
];

const MISLEADING_WORDS: &[&str] = &[
    "account", "admin", "billing", "checkout", "invoice", "login", "official", "panel", "password",
    "payment", "paypal", "refund", "security", "signin", "staff", "support", "verify",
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
pub struct Target {
    priority: u16,
    weight: u16,
    pub port: u16,
    pub target: String,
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

    fn page_owner(&self) -> Option<uuid::Uuid> {
        if self.kind != "CNAME" {
            return None;
        }

        self.comment
            .as_deref()?
            .strip_prefix(PAGE_PREFIX)?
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
        let mut target: Target = serde_json::from_value(self.data.clone()?).ok()?;
        target
            .target
            .truncate(target.target.trim_end_matches('.').len());

        Some(target)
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

    async fn add_page(
        &self,
        state: &State,
        name: &str,
        server: uuid::Uuid,
    ) -> Result<(), anyhow::Error> {
        self.send::<serde_json::Value>(
            state,
            reqwest::Method::POST,
            "",
            Some(serde_json::json!({
                "type": "CNAME",
                "name": format!("{name}.{DOMAIN}"),
                "content": DOMAIN,
                "ttl": 1,
                "proxied": true,
                "comment": format!("{PAGE_PREFIX}{server}"),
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
    let without_number = |word: &str| {
        word.trim_end_matches(|character: char| character.is_ascii_digit())
            .to_string()
    };
    let joined = name.replace('-', "");

    joined.contains("rimetail")
        || RESERVED_NAMES.contains(&without_number(&joined).as_str())
        || name
            .split('-')
            .any(|word| MISLEADING_WORDS.contains(&without_number(word).as_str()))
}

pub async fn target_of(state: &State, server: &Server) -> Result<Option<Target>, anyhow::Error> {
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
            && record.page_owner() != Some(server.uuid)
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
        if record.owner() == Some(server) || record.page_owner() == Some(server) {
            zone.delete(state, &record).await?;
        }
    }

    Ok(())
}

pub async fn names(
    zone: &Zone,
    state: &State,
) -> Result<HashMap<uuid::Uuid, String>, anyhow::Error> {
    Ok(names_of(&zone.records(state).await?))
}

fn names_of(records: &[Record]) -> HashMap<uuid::Uuid, String> {
    records
        .iter()
        .filter_map(|record| Some((record.owner()?, record.label()?.to_string())))
        .collect()
}

pub async fn align_pages(state: &State) -> Result<(), anyhow::Error> {
    let Some(zone) = Zone::configured() else {
        return Ok(());
    };
    let _lock = state.cache.lock(LOCK, Some(60), Some(10_000)).await?;

    align_page_records(zone, state).await
}

async fn align_page_records(zone: &Zone, state: &State) -> Result<(), anyhow::Error> {
    let records = zone.records(state).await?;
    let listed = crate::listing::public_listings(state).await?;
    let mut wanted: HashMap<uuid::Uuid, String> = names_of(&records)
        .into_iter()
        .filter(|(server, _)| listed.contains_key(server))
        .collect();
    let mut count = records.len();

    for record in &records {
        let Some(owner) = record.page_owner() else {
            continue;
        };
        if wanted.get(&owner).map(String::as_str) == record.label() {
            wanted.remove(&owner);
        } else {
            zone.delete(state, record).await?;
            count -= 1;
        }
    }
    for (server, name) in wanted {
        if count >= PAGE_RECORD_LIMIT {
            tracing::warn!("no room for more server pages in the dns zone");
            break;
        }
        zone.add_page(state, &name, server).await?;
        count += 1;
    }

    Ok(())
}

pub async fn synchronize(state: &State) -> Result<(), anyhow::Error> {
    let Some(zone) = Zone::configured() else {
        return Ok(());
    };
    let _lock = state
        .cache
        .lock(LOCK, Some(SYNCHRONIZE_LOCK_SECONDS), Some(10_000))
        .await?;

    tokio::time::timeout(
        std::time::Duration::from_secs(SYNCHRONIZE_LOCK_SECONDS - 10),
        synchronize_records(zone, state),
    )
    .await
    .context("address cleanup took too long")?
}

async fn synchronize_records(zone: &Zone, state: &State) -> Result<(), anyhow::Error> {
    for record in zone.records(state).await? {
        if let Err(error) = synchronize_record(zone, state, &record).await {
            tracing::warn!(name = record.name, "could not update an address: {error:?}");
        }
    }

    align_page_records(zone, state).await
}

async fn synchronize_record(
    zone: &Zone,
    state: &State,
    record: &Record,
) -> Result<(), anyhow::Error> {
    let Some(owner) = record.owner() else {
        return Ok(());
    };
    let Some(server) = Server::by_uuid_optional(&state.database, owner).await? else {
        tracing::info!(name = record.name, "removing address of a deleted server");
        return zone.delete(state, record).await;
    };

    if let Some(name) = record.label()
        && let Some(target) = target_of(state, &server).await?
        && record.target().as_ref() != Some(&target)
    {
        zone.save(state, Some(record), name, owner, &target).await?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(kind: &str, name: &str, comment: Option<&str>) -> Record {
        Record {
            id: "id".into(),
            name: name.into(),
            kind: kind.into(),
            comment: comment.map(str::to_string),
            data: Some(serde_json::json!({
                "priority": 0, "weight": 0, "port": 25565, "target": "node1.rimetail.com."
            })),
        }
    }

    #[test]
    fn refuses_names_of_services_and_lookalikes() {
        for name in [
            "billing",
            "billing-support",
            "mail2",
            "node-1",
            "node1",
            "ns1",
            "panel-eu",
            "pay-pal",
            "rime-tail",
            "rimetail-shop",
            "www1",
            "web-mail",
        ] {
            assert!(is_reserved(name), "{name}");
        }
        for name in [
            "foxtest",
            "skyblock",
            "my-server",
            "nodens",
            "2b2t",
            "testament",
            "team-fox",
            "test-smp",
            "123",
        ] {
            assert!(!is_reserved(name), "{name}");
        }
    }

    #[test]
    fn validates_names() {
        for name in ["abc", "my-server-2", "123"] {
            assert!(is_valid_name(name), "{name}");
        }
        for name in [
            "ab",
            "-abc",
            "abc-",
            "a--b",
            "a.b",
            "Abc",
            "a_b",
            "é12",
            &"a".repeat(31),
        ] {
            assert!(!is_valid_name(name), "{name}");
        }
    }

    #[test]
    fn only_owns_marked_minecraft_records() {
        let server = uuid::Uuid::from_u128(7);
        let comment = format!("{OWNER_PREFIX}{server}");
        let name = "_minecraft._tcp.fox.rimetail.com";

        let own = record("SRV", name, Some(&comment));
        assert_eq!(own.owner(), Some(server));
        assert_eq!(own.label(), Some("fox"));
        assert_eq!(
            own.target().map(|target| target.target),
            Some("node1.rimetail.com".to_string())
        );
        let page_comment = format!("{PAGE_PREFIX}{server}");
        let page = record("CNAME", "fox.rimetail.com", Some(&page_comment));
        assert_eq!(page.page_owner(), Some(server));
        assert_eq!(page.owner(), None);
        assert_eq!(page.label(), Some("fox"));
        assert_eq!(own.page_owner(), None);
        assert_eq!(
            names_of(&[page, own]),
            HashMap::from([(server, "fox".to_string())])
        );
        for other in [
            record("A", name, Some(&comment)),
            record("SRV", "_sip._tcp.fox.rimetail.com", Some(&comment)),
            record("SRV", name, None),
            record("SRV", name, Some("panel-server:broken")),
        ] {
            assert_eq!(other.owner(), None);
        }
    }
}

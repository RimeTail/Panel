use crate::dns;
use base64::Engine;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        server::GetServer,
        user::{GetPermissionManager, GetUser},
    },
    response::{ApiResponse, ApiResponseResult},
};
use std::time::{Duration, Instant};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

const PING_TIMEOUT: Duration = Duration::from_secs(4);
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_STATUS_BYTES: usize = 512 * 1024;
const MAX_ICON_LENGTH: usize = 64 * 1024;
const MAX_VERSION_LENGTH: usize = 40;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_NAME_LENGTH: usize = 16;
const FOUND_SECONDS: u64 = 12 * 60 * 60;
const MISSING_SECONDS: u64 = 60 * 60;
const TEXTURE_PREFIX: &str = "textures.minecraft.net/texture/";

#[derive(ToSchema, Serialize)]
struct OnlinePlayer {
    uuid: String,
    name: String,
}

#[derive(ToSchema, Serialize)]
struct LiveStatus {
    online: u32,
    max: u32,
    latency: u64,
    #[schema(inline)]
    players: Vec<OnlinePlayer>,
}

#[derive(ToSchema, Serialize)]
struct Overview {
    #[schema(inline)]
    status: Option<LiveStatus>,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
struct Profile {
    uuid: uuid::Uuid,
    name: String,
    skin: Option<String>,
    slim: bool,
}

#[derive(ToSchema, Serialize)]
struct FoundProfile {
    #[schema(inline)]
    profile: Option<Profile>,
}

#[derive(Deserialize)]
struct RawStatus {
    players: Option<RawPlayers>,
    #[serde(default)]
    version: Option<RawVersion>,
    #[serde(default)]
    favicon: Option<String>,
}

#[derive(Deserialize)]
struct RawVersion {
    name: String,
}

pub struct PublicStatus {
    pub online: u32,
    pub max: u32,
    pub version: Option<String>,
    pub icon: Option<Vec<u8>>,
}

#[derive(Deserialize)]
struct RawPlayers {
    online: i64,
    max: i64,
    #[serde(default)]
    sample: Option<Vec<RawPlayer>>,
}

#[derive(Deserialize)]
struct RawPlayer {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct MojangProfile {
    id: uuid::Uuid,
    name: String,
    #[serde(default)]
    properties: Vec<MojangProperty>,
}

#[derive(Deserialize)]
struct MojangProperty {
    name: String,
    value: String,
}

fn write_number(output: &mut Vec<u8>, value: u32) {
    let mut rest = value;
    while rest >= 0x80 {
        output.push(rest as u8 | 0x80);
        rest >>= 7;
    }
    output.push(rest as u8);
}

fn write_text(output: &mut Vec<u8>, text: &str) {
    write_number(output, text.len() as u32);
    output.extend_from_slice(text.as_bytes());
}

fn packet(content: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(content.len() + 5);
    write_number(&mut output, content.len() as u32);
    output.extend_from_slice(content);

    output
}

async fn read_number(input: &mut (impl AsyncRead + Unpin)) -> Result<usize, anyhow::Error> {
    let mut value = 0u32;
    for shift in (0..35).step_by(7) {
        let byte = input.read_u8().await?;
        value |= u32::from(byte & 0x7f)
            .checked_shl(shift)
            .unwrap_or_default();
        if byte & 0x80 == 0 {
            return Ok(value as usize);
        }
    }

    Err(anyhow::anyhow!("a number in the answer is too long"))
}

async fn read_status(input: &mut (impl AsyncRead + Unpin)) -> Result<RawStatus, anyhow::Error> {
    let length = read_number(input).await?;
    if length == 0 || length > MAX_STATUS_BYTES {
        return Err(anyhow::anyhow!("the answer has an unexpected size"));
    }
    let mut content = vec![0; length];
    input.read_exact(&mut content).await?;
    let mut rest = content.as_slice();
    if read_number(&mut rest).await? != 0 {
        return Err(anyhow::anyhow!("the answer is not a status"));
    }
    let length = read_number(&mut rest).await?;
    let json = rest
        .get(..length)
        .ok_or_else(|| anyhow::anyhow!("the answer is cut off"))?;

    Ok(serde_json::from_slice(json)?)
}

async fn ask_status(
    stream: &mut TcpStream,
    host: &str,
    port: u16,
) -> Result<RawStatus, anyhow::Error> {
    let mut handshake = vec![0];
    write_number(&mut handshake, u32::MAX);
    write_text(&mut handshake, host);
    handshake.extend_from_slice(&port.to_be_bytes());
    handshake.push(1);
    let mut request = packet(&handshake);
    request.extend_from_slice(&packet(&[0]));
    stream.write_all(&request).await?;

    read_status(stream).await
}

fn read_icon(favicon: &str) -> Option<Vec<u8>> {
    let encoded = favicon
        .strip_prefix("data:image/png;base64,")
        .filter(|encoded| encoded.len() <= MAX_ICON_LENGTH)?;
    let icon = base64::engine::general_purpose::STANDARD
        .decode(encoded.replace('\n', ""))
        .ok()?;

    icon.starts_with(PNG_SIGNATURE).then_some(icon)
}

pub async fn public_status(
    state: &State,
    host: &str,
    port: u16,
) -> Result<PublicStatus, anyhow::Error> {
    let addresses =
        shared::net::resolve_allowed_addresses(&state.env, host, port, "server list").await?;
    let mut stream = TcpStream::connect(addresses.as_slice()).await?;
    let status = ask_status(&mut stream, host, port).await?;
    let (online, max) = status
        .players
        .map_or((0, 0), |players| (players.online, players.max));

    Ok(PublicStatus {
        online: online.clamp(0, i64::from(u32::MAX)) as u32,
        max: max.clamp(0, i64::from(u32::MAX)) as u32,
        version: status.version.map(|version| {
            version
                .name
                .chars()
                .filter(|character| !character.is_control())
                .take(MAX_VERSION_LENGTH)
                .collect()
        }),
        icon: status.favicon.as_deref().and_then(read_icon),
    })
}

async fn ping(state: &State, host: &str, port: u16) -> Result<LiveStatus, anyhow::Error> {
    let addresses =
        shared::net::resolve_allowed_addresses(&state.env, host, port, "player status").await?;
    let started = Instant::now();
    let mut stream = TcpStream::connect(addresses.as_slice()).await?;
    let latency = started.elapsed().as_millis() as u64;

    let players = ask_status(&mut stream, host, port)
        .await?
        .players
        .ok_or_else(|| anyhow::anyhow!("the answer names no players"))?;

    Ok(LiveStatus {
        online: players.online.clamp(0, i64::from(u32::MAX)) as u32,
        max: players.max.clamp(0, i64::from(u32::MAX)) as u32,
        latency,
        players: players
            .sample
            .unwrap_or_default()
            .into_iter()
            .filter(|player| is_player(&player.name))
            .filter_map(|player| {
                Some(OnlinePlayer {
                    uuid: uuid::Uuid::try_parse(&player.id).ok()?.to_string(),
                    name: player.name,
                })
            })
            .collect(),
    })
}

fn is_player(name: &str) -> bool {
    let name = name.strip_prefix(['.', '*']).unwrap_or(name);
    !name.is_empty() && name.len() <= MAX_NAME_LENGTH && is_account_name(name)
}

fn is_account_name(name: &str) -> bool {
    (1..=MAX_NAME_LENGTH).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn read_skin(profile: &MojangProfile) -> Option<(String, bool)> {
    let property = profile
        .properties
        .iter()
        .find(|property| property.name == "textures")?;
    let content = base64::engine::general_purpose::STANDARD
        .decode(&property.value)
        .ok()?;
    let textures: serde_json::Value = serde_json::from_slice(&content).ok()?;
    let skin = textures.pointer("/textures/SKIN")?;
    let (_, hash) = skin.get("url")?.as_str()?.split_once(TEXTURE_PREFIX)?;
    if hash.is_empty() || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let slim = skin
        .pointer("/metadata/model")
        .is_some_and(|model| model == "slim");

    Some((format!("https://{TEXTURE_PREFIX}{hash}"), slim))
}

async fn ask_mojang(state: &State, url: String) -> Result<Option<MojangProfile>, anyhow::Error> {
    let response = state.client.get(url).timeout(LOOKUP_TIMEOUT).send().await?;
    if matches!(response.status().as_u16(), 204 | 400 | 404) {
        return Ok(None);
    }

    Ok(Some(response.error_for_status()?.json().await?))
}

async fn find_profile(state: &State, player: &str) -> Result<Option<Profile>, anyhow::Error> {
    let id = match uuid::Uuid::try_parse(player) {
        Ok(id) => id,
        Err(_) => {
            let url =
                format!("https://api.minecraftservices.com/minecraft/profile/lookup/name/{player}");
            match ask_mojang(state, url).await? {
                Some(account) => account.id,
                None => return Ok(None),
            }
        }
    };
    let url = format!(
        "https://sessionserver.mojang.com/session/minecraft/profile/{}",
        id.simple()
    );

    Ok(ask_mojang(state, url).await?.map(|account| {
        let (skin, slim) = read_skin(&account).unzip();
        Profile {
            uuid: account.id,
            name: account.name,
            skin,
            slim: slim.unwrap_or_default(),
        }
    }))
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Overview)),
    (status = UNAUTHORIZED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn show(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
) -> ApiResponseResult {
    permissions.has_server_permission("files.read")?;
    state
        .cache
        .ratelimit(
            "client/servers/rimetail-players/status",
            120,
            300,
            user.uuid.to_string(),
        )
        .await?;

    let status = match dns::target_of(&state, &server).await? {
        Some(target) => {
            match tokio::time::timeout(PING_TIMEOUT, ping(&state, &target.target, target.port))
                .await
            {
                Ok(Ok(status)) => Some(status),
                Ok(Err(error)) => {
                    tracing::debug!(server = %server.uuid, "a server did not answer a ping: {error:?}");
                    None
                }
                Err(_) => None,
            }
        }
        None => None,
    };

    ApiResponse::new_serialized(Overview { status }).ok()
}

#[utoipa::path(get, path = "/{player}", responses(
    (status = OK, body = inline(FoundProfile)),
    (status = BAD_REQUEST, body = ApiError),
), params(
    ("server" = uuid::Uuid, description = "The server ID"),
    ("player" = String, description = "The name or UUID of a Minecraft account"),
))]
async fn profile(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    axum::extract::Path((_server, player)): axum::extract::Path<(String, String)>,
) -> ApiResponseResult {
    permissions.has_server_permission("files.read")?;
    let player = player.to_ascii_lowercase();
    if uuid::Uuid::try_parse(&player).is_err() && !is_account_name(&player) {
        return ApiResponse::error("this is not a player name")
            .with_status(axum::http::StatusCode::BAD_REQUEST)
            .ok();
    }

    let key = format!("rimetail::players::{player}");
    if let Ok(Some(profile)) = state.cache.get::<Option<Profile>>(&key).await {
        return ApiResponse::new_serialized(FoundProfile { profile }).ok();
    }
    state
        .cache
        .ratelimit(
            "client/servers/rimetail-players/profile",
            300,
            300,
            user.uuid.to_string(),
        )
        .await?;

    let profile = match find_profile(&state, &player).await {
        Ok(profile) => profile,
        Err(error) => {
            tracing::warn!("could not look up a minecraft account: {error:?}");
            return ApiResponse::error("Mojang does not answer right now, try again later")
                .with_status(axum::http::StatusCode::EXPECTATION_FAILED)
                .ok();
        }
    };
    let seconds = if profile.is_some() {
        FOUND_SECONDS
    } else {
        MISSING_SECONDS
    };
    if let Err(error) = state.cache.set(&key, seconds, &profile).await {
        tracing::warn!("could not remember a minecraft account: {error:?}");
    }

    ApiResponse::new_serialized(FoundProfile { profile }).ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show))
        .routes(routes!(profile))
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn status_answers_are_read() {
        let json = r#"{"players":{"online":2,"max":20,"sample":[{"id":"069a79f4-44e9-4726-a5be-fca90e38aaf5","name":"Notch"}]}}"#;
        let mut content = vec![0];
        write_text(&mut content, json);
        let answer = packet(&content);
        let players = read_status(&mut answer.as_slice())
            .await
            .unwrap()
            .players
            .unwrap();
        assert_eq!((players.online, players.max), (2, 20));
        assert_eq!(players.sample.unwrap()[0].name, "Notch");
        assert!(read_status(&mut &answer[..20]).await.is_err());
        assert!(read_status(&mut [0xff_u8; 9].as_slice()).await.is_err());
    }

    #[test]
    fn only_player_names_pass() {
        for name in ["Notch", "a_1", ".Bedrock"] {
            assert!(is_player(name), "{name}");
        }
        for name in ["", ".", "a b", "a/../b", "seventeen_letters", "§aVote"] {
            assert!(!is_player(name), "{name}");
        }
    }

    #[test]
    fn skins_come_from_mojang_only() {
        let profile = |url: &str| MojangProfile {
            id: uuid::Uuid::nil(),
            name: "Notch".into(),
            properties: vec![MojangProperty {
                name: "textures".into(),
                value: base64::engine::general_purpose::STANDARD.encode(format!(
                    r#"{{"textures":{{"SKIN":{{"url":"{url}","metadata":{{"model":"slim"}}}}}}}}"#
                )),
            }],
        };
        assert_eq!(
            read_skin(&profile("http://textures.minecraft.net/texture/29ab")),
            Some(("https://textures.minecraft.net/texture/29ab".into(), true))
        );
        assert_eq!(read_skin(&profile("https://example.com/a.png")), None);
        assert_eq!(
            read_skin(&profile("http://textures.minecraft.net/texture/a?b")),
            None
        );
    }
}

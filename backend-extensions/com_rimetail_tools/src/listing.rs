use crate::{
    dns::{self, Zone},
    players,
};
use axum::{
    extract::Path,
    http::{HeaderName, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        ByUuid,
        server::{GetServer, GetServerActivityLogger, Server},
        user::{GetPermissionManager, GetUser},
    },
    response::{ApiResponse, ApiResponseResult},
};
use sqlx::types::Json;
use std::{collections::HashMap, time::Duration};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

const WEBSITE: &str = "https://rimetail.com";
const LIST_KEY: &str = "rimetail::listings";
const LIST_SECONDS: u64 = 600;
const PING_TIMEOUT: Duration = Duration::from_secs(3);
const PINGS_AT_ONCE: usize = 8;
const MAX_TAGS: usize = 4;
const TAGS: &[&str] = &[
    "survival",
    "smp",
    "creative",
    "skyblock",
    "minigames",
    "pvp",
    "roleplay",
    "modded",
    "economy",
    "community",
];

#[derive(ToSchema, Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Listing {
    title: String,
    description: String,
    tags: Vec<String>,
    discord: Option<String>,
}

#[derive(ToSchema, Serialize)]
struct Overview {
    #[schema(inline)]
    listing: Option<Listing>,
    hidden: bool,
    name: Option<String>,
    domain: &'static str,
    tags: &'static [&'static str],
    can_hide: bool,
}

#[derive(ToSchema, Deserialize)]
struct HiddenPayload {
    hidden: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct PublicServer {
    name: String,
    address: String,
    title: String,
    description: String,
    tags: Vec<String>,
    discord: Option<String>,
    is_online: bool,
    players: u32,
    max_players: u32,
    version: Option<String>,
    has_icon: bool,
}

fn clean(text: &str, keep_lines: bool) -> String {
    let text: String = text
        .chars()
        .filter(|character| !character.is_control() || (keep_lines && *character == '\n'))
        .collect();

    text.trim().to_string()
}

fn read_invite(invite: &str) -> Option<String> {
    let code = invite
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("www.")
        .strip_prefix("discord.gg/")
        .or_else(|| {
            invite
                .trim()
                .trim_start_matches("https://")
                .strip_prefix("discord.com/invite/")
        })?
        .trim_end_matches('/');

    ((2..=32).contains(&code.len())
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
    .then(|| format!("https://discord.gg/{code}"))
}

fn check(listing: Listing) -> Result<Listing, &'static str> {
    let title = clean(&listing.title, false);
    let description = clean(&listing.description, true);
    if !(3..=40).contains(&title.chars().count()) {
        return Err("use 3 to 40 characters for the title");
    }
    if !(20..=600).contains(&description.chars().count()) {
        return Err("use 20 to 600 characters for the description");
    }
    let mut tags = listing.tags;
    tags.sort();
    tags.dedup();
    if tags.len() > MAX_TAGS || tags.iter().any(|tag| !TAGS.contains(&tag.as_str())) {
        return Err("choose up to 4 tags from the list");
    }
    let discord = match listing.discord.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(invite) => Some(read_invite(invite).ok_or("use a discord.gg invite link")?),
    };

    Ok(Listing {
        title,
        description,
        tags,
        discord,
    })
}

async fn read(state: &State, server: uuid::Uuid) -> Result<(Option<Listing>, bool), sqlx::Error> {
    let row: Option<(Option<Json<Listing>>, bool)> = sqlx::query_as(
        "SELECT listing, listing_hidden FROM rimetail_servers WHERE server_uuid = $1",
    )
    .bind(server)
    .fetch_optional(state.database.write())
    .await?;

    Ok(row.map_or((None, false), |(listing, hidden)| {
        (listing.map(|listing| listing.0), hidden)
    }))
}

async fn write(
    state: &State,
    server: uuid::Uuid,
    listing: Option<&Listing>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO rimetail_servers (server_uuid, setup_done, listing) VALUES ($1, true, $2)
        ON CONFLICT (server_uuid) DO UPDATE SET listing = $2
        "#,
    )
    .bind(server)
    .bind(listing.map(Json))
    .execute(state.database.write())
    .await?;

    Ok(())
}

pub async fn public_listings(state: &State) -> Result<HashMap<uuid::Uuid, Listing>, anyhow::Error> {
    let rows: Vec<(uuid::Uuid, Json<Listing>)> = sqlx::query_as(
        r#"
        SELECT rimetail_servers.server_uuid, rimetail_servers.listing
        FROM rimetail_servers
        JOIN servers ON servers.uuid = rimetail_servers.server_uuid
        WHERE rimetail_servers.listing IS NOT NULL
            AND NOT rimetail_servers.listing_hidden
            AND NOT servers.suspended
        "#,
    )
    .fetch_all(state.database.write())
    .await?;

    Ok(rows
        .into_iter()
        .map(|(server, listing)| (server, listing.0))
        .collect())
}

async fn overview(
    state: &State,
    server: &Server,
    user: &shared::models::user::User,
) -> ApiResponseResult {
    let (listing, hidden) = read(state, server.uuid).await?;
    let name = match Zone::configured() {
        Some(zone) => dns::current(zone, state, server.uuid).await?,
        None => None,
    };

    ApiResponse::new_serialized(Overview {
        listing,
        hidden,
        name,
        domain: dns::DOMAIN,
        tags: TAGS,
        can_hide: user.admin,
    })
    .ok()
}

pub fn follow(state: &GetState) {
    let state = state.0.clone();
    tokio::spawn(async move {
        if let Err(error) = dns::align_pages(&state).await {
            tracing::error!("could not update the server pages: {error:?}");
        }
        if let Err(error) = refresh(&state).await {
            tracing::error!("could not refresh the server list: {error:?}");
        }
    });
}

async fn limit(state: &GetState, action: &str, server: &GetServer) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            format!("client/servers/rimetail-listing/{action}"),
            20,
            300,
            server.uuid.to_string(),
        )
        .await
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
    permissions.has_server_permission("allocations.read")?;
    limit(&state, "read", &server).await?;

    overview(&state, &server, &user).await
}

#[utoipa::path(put, path = "/", request_body = inline(Listing), responses(
    (status = OK, body = inline(Overview)),
    (status = BAD_REQUEST, body = ApiError),
    (status = CONFLICT, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn update(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<Listing>,
) -> ApiResponseResult {
    permissions.has_server_permission("allocations.update")?;
    limit(&state, "write", &server).await?;
    let listing = match check(data) {
        Ok(listing) => listing,
        Err(message) => {
            return ApiResponse::error(message)
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }
    };
    let name = match Zone::configured() {
        Some(zone) => dns::current(zone, &state, server.uuid).await?,
        None => None,
    };
    if name.is_none() {
        return ApiResponse::error("choose a free address first")
            .with_status(StatusCode::CONFLICT)
            .ok();
    }

    write(&state, server.uuid, Some(&listing)).await?;
    follow(&state);
    activity_logger
        .log(
            "server:listing.update",
            serde_json::json!({ "title": listing.title }),
        )
        .await;

    overview(&state, &server, &user).await
}

#[utoipa::path(delete, path = "/", responses(
    (status = OK, body = inline(Overview)),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn remove(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
) -> ApiResponseResult {
    permissions.has_server_permission("allocations.update")?;
    limit(&state, "write", &server).await?;

    write(&state, server.uuid, None).await?;
    follow(&state);
    activity_logger
        .log("server:listing.delete", serde_json::json!({}))
        .await;

    overview(&state, &server, &user).await
}

#[utoipa::path(put, path = "/hidden", request_body = inline(HiddenPayload), responses(
    (status = OK, body = inline(Overview)),
    (status = FORBIDDEN, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn hide(
    state: GetState,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<HiddenPayload>,
) -> ApiResponseResult {
    if !user.admin {
        return ApiResponse::error("only staff can do this")
            .with_status(StatusCode::FORBIDDEN)
            .ok();
    }

    sqlx::query("UPDATE rimetail_servers SET listing_hidden = $2 WHERE server_uuid = $1")
        .bind(server.uuid)
        .bind(data.hidden)
        .execute(state.database.write())
        .await?;
    follow(&state);
    activity_logger
        .log(
            "server:listing.hide",
            serde_json::json!({ "hidden": data.hidden }),
        )
        .await;

    overview(&state, &server, &user).await
}

fn icon_key(name: &str) -> String {
    format!("rimetail::listing-icons::{name}")
}

async fn describe(
    state: &State,
    server: uuid::Uuid,
    name: String,
    listing: Listing,
) -> Result<Option<PublicServer>, anyhow::Error> {
    let Some(server) = Server::by_uuid_optional(&state.database, server).await? else {
        return Ok(None);
    };
    let status = match dns::target_of(state, &server).await? {
        Some(target) => tokio::time::timeout(
            PING_TIMEOUT,
            players::public_status(state, &target.target, target.port),
        )
        .await
        .ok()
        .and_then(Result::ok),
        None => None,
    };
    let icon = status.as_ref().and_then(|status| status.icon.clone());
    if let Some(icon) = &icon {
        state
            .cache
            .set(&icon_key(&name), LIST_SECONDS, icon)
            .await?;
    }

    Ok(Some(PublicServer {
        address: format!("{name}.{}", dns::DOMAIN),
        name,
        title: listing.title,
        description: listing.description,
        tags: listing.tags,
        discord: listing.discord,
        is_online: status.is_some(),
        players: status.as_ref().map_or(0, |status| status.online),
        max_players: status.as_ref().map_or(0, |status| status.max),
        version: status.and_then(|status| status.version),
        has_icon: icon.is_some(),
    }))
}

pub async fn refresh(state: &State) -> Result<(), anyhow::Error> {
    let Some(zone) = Zone::configured() else {
        return Ok(());
    };
    let listings = public_listings(state).await?;
    let names = if listings.is_empty() {
        HashMap::new()
    } else {
        dns::names(zone, state).await?
    };
    let known: Vec<_> = listings
        .into_iter()
        .filter_map(|(server, listing)| Some((server, names.get(&server)?.clone(), listing)))
        .collect();

    let mut servers: Vec<PublicServer> = futures_util::stream::iter(known)
        .map(|(server, name, listing)| describe(state, server, name, listing))
        .buffer_unordered(PINGS_AT_ONCE)
        .filter_map(async |found| {
            found.unwrap_or_else(|error| {
                tracing::warn!("could not describe a listed server: {error:?}");
                None
            })
        })
        .collect()
        .await;
    servers.sort_by(|left, right| {
        (right.is_online, right.players)
            .cmp(&(left.is_online, left.players))
            .then_with(|| left.name.cmp(&right.name))
    });

    state.cache.set(LIST_KEY, LIST_SECONDS, &servers).await
}

async fn list(state: GetState) -> Response {
    let servers = state
        .cache
        .get::<Vec<PublicServer>>(LIST_KEY)
        .await
        .ok()
        .flatten();
    let status = if servers.is_some() {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        [
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, WEBSITE),
            (header::CACHE_CONTROL, "public, max-age=30"),
        ],
        axum::Json(serde_json::json!({ "servers": servers.unwrap_or_default() })),
    )
        .into_response()
}

async fn icon(state: GetState, Path(name): Path<String>) -> Response {
    let icon = if dns::is_valid_name(&name) {
        state
            .cache
            .get::<Vec<u8>>(&icon_key(&name))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let Some(icon) = icon else {
        return StatusCode::NOT_FOUND.into_response();
    };

    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "public, max-age=300"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                HeaderName::from_static("cross-origin-resource-policy"),
                "cross-origin",
            ),
        ],
        icon,
    )
        .into_response()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, update, remove))
        .routes(routes!(hide))
        .with_state(state.clone())
}

pub fn public_router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .route("/", axum::routing::get(list))
        .route("/{name}/icon", axum::routing::get(icon))
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listing(title: &str, description: &str, tags: &[&str], discord: Option<&str>) -> Listing {
        Listing {
            title: title.into(),
            description: description.into(),
            tags: tags.iter().map(|tag| tag.to_string()).collect(),
            discord: discord.map(str::to_string),
        }
    }

    const TEXT: &str = "A calm survival server for everyone.";

    #[test]
    fn accepts_and_cleans_listings() {
        let checked = check(listing(
            " Fox\u{7} SMP ",
            TEXT,
            &["smp", "pvp", "smp"],
            Some("discord.gg/abc-1/"),
        ))
        .unwrap();
        assert_eq!(checked.title, "Fox SMP");
        assert_eq!(checked.tags, ["pvp", "smp"]);
        assert_eq!(checked.discord.as_deref(), Some("https://discord.gg/abc-1"));
        assert_eq!(
            check(listing("Fox", TEXT, &[], Some(" "))).unwrap().discord,
            None
        );
    }

    #[test]
    fn refuses_bad_listings() {
        for bad in [
            listing("ab", TEXT, &[], None),
            listing("Fox", "too short", &[], None),
            listing("Fox", &"a".repeat(601), &[], None),
            listing("Fox", TEXT, &["other"], None),
            listing(
                "Fox",
                TEXT,
                &["smp", "pvp", "economy", "modded", "survival"],
                None,
            ),
            listing("Fox", TEXT, &[], Some("https://example.com/abc")),
            listing("Fox", TEXT, &[], Some("javascript:discord.gg/abc")),
            listing("Fox", TEXT, &[], Some("https://discord.gg/abc?x=1")),
        ] {
            assert!(check(bad.clone()).is_err(), "{bad:?}");
        }
    }
}

use axum::http::StatusCode;
use chrono::{DateTime, Local};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        ByUuid, EventEmittingModel,
        node::Node,
        server::{GetServer, GetServerActivityLogger, Server},
        server_backup::ServerBackup,
        user::{GetPermissionManager, GetUser},
    },
    response::{ApiResponse, ApiResponseResult},
};
use sqlx::types::Json;
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use wings_api::{Crash, ResourceUsage, ServerState};

type BackupEvent = <ServerBackup as EventEmittingModel>::Event;

const DISCORD_HOSTS: &[&str] = &[
    "discord.com",
    "discordapp.com",
    "canary.discord.com",
    "ptb.discord.com",
];
const MAX_WEBHOOK_LENGTH: usize = 300;
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const CRASH_REPORT_DELAY: Duration = Duration::from_secs(3);
const CRASH_LOOP_WINDOW: chrono::TimeDelta = chrono::TimeDelta::seconds(60);
const SERVERS_AT_ONCE: usize = 8;
const MESSAGES_PER_WINDOW: u64 = 20;
const WINDOW_SECONDS: u64 = 600;
const RED: u32 = 0xE5484D;
const GREEN: u32 = 0x30A46C;
const GRAY: u32 = 0x8B8D98;
const BLUE: u32 = 0x3E93DD;

static SEEN: LazyLock<parking_lot::Mutex<HashMap<uuid::Uuid, Seen>>> =
    LazyLock::new(Default::default);

#[derive(ToSchema, Serialize, Deserialize, Clone, Copy, Debug)]
struct Events {
    crash: bool,
    start: bool,
    stop: bool,
    backup: bool,
}

impl Default for Events {
    fn default() -> Self {
        Self {
            crash: true,
            start: false,
            stop: false,
            backup: true,
        }
    }
}

#[derive(ToSchema, Serialize)]
struct Overview {
    connected: bool,
    broken: bool,
    #[schema(inline)]
    events: Events,
}

#[derive(ToSchema, Deserialize)]
struct Payload {
    webhook: Option<String>,
    #[schema(inline)]
    events: Events,
}

#[derive(sqlx::FromRow, Clone)]
struct Alert {
    server_uuid: uuid::Uuid,
    server_name: String,
    node_uuid: uuid::Uuid,
    webhook: String,
    events: Json<Events>,
    broken: bool,
}

#[derive(Clone, Copy)]
struct Seen {
    state: ServerState,
    uptime: u64,
    last_crash: Option<DateTime<Local>>,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Change {
    stopped: bool,
    started: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum SendError {
    Gone,
    Failed(String),
}

struct Message {
    title: String,
    text: String,
    color: u32,
}

fn read_webhook(link: &str) -> Option<String> {
    let link = link.trim();
    if link.len() > MAX_WEBHOOK_LENGTH {
        return None;
    }
    let url = reqwest::Url::parse(link).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !DISCORD_HOSTS.contains(&url.host_str()?)
    {
        return None;
    }
    let parts: Vec<&str> = url.path_segments()?.collect();
    let ["api", "webhooks", id, token] = parts.as_slice() else {
        return None;
    };
    let is_valid = !id.is_empty()
        && id.bytes().all(|byte| byte.is_ascii_digit())
        && !token.is_empty()
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');

    is_valid.then(|| format!("https://discord.com/api/webhooks/{id}/{token}"))
}

fn compare(before: &Seen, state: ServerState, uptime: u64) -> Change {
    let was_offline = matches!(before.state, ServerState::Offline);
    let is_running = matches!(state, ServerState::Running);
    let restarted = !was_offline
        && !matches!(state, ServerState::Offline)
        && (uptime < before.uptime
            || (matches!(state, ServerState::Starting)
                && !matches!(before.state, ServerState::Starting)));

    Change {
        stopped: restarted || (!was_offline && matches!(state, ServerState::Offline)),
        started: is_running && (restarted || !matches!(before.state, ServerState::Running)),
    }
}

async fn find(state: &State, server: uuid::Uuid) -> Result<Option<Alert>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT rimetail_alerts.*, servers.name::text AS server_name, servers.node_uuid
        FROM rimetail_alerts
        JOIN servers ON servers.uuid = rimetail_alerts.server_uuid
        WHERE rimetail_alerts.server_uuid = $1
        "#,
    )
    .bind(server)
    .fetch_optional(state.database.write())
    .await
}

async fn post(state: &State, webhook: &str, body: &serde_json::Value) -> Result<(), SendError> {
    let response = state
        .client
        .post(webhook)
        .timeout(SEND_TIMEOUT)
        .json(body)
        .send()
        .await
        .map_err(|error| SendError::Failed(error.without_url().to_string()))?;

    match response.status() {
        status if status.is_success() => Ok(()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Err(SendError::Gone)
        }
        status => Err(SendError::Failed(format!("Discord answered {status}"))),
    }
}

async fn send(state: &State, alert: &Alert, message: Message) -> Result<(), SendError> {
    let is_allowed = state
        .cache
        .ratelimit(
            "rimetail-alerts/send",
            MESSAGES_PER_WINDOW,
            WINDOW_SECONDS,
            alert.server_uuid.to_string(),
        )
        .await
        .is_ok();
    if !is_allowed {
        return Err(SendError::Failed("too many messages, wait a while".into()));
    }
    let webhook = state
        .database
        .decrypt_base64(&alert.webhook)
        .await
        .map_err(|_| SendError::Failed("the saved webhook could not be read".into()))?;
    let panel = state
        .settings
        .get_as(|settings| settings.app.url.clone())
        .await
        .map_err(|_| SendError::Failed("the panel settings could not be read".into()))?;
    let body = serde_json::json!({
        "username": "RimeTail",
        "allowed_mentions": { "parse": [] },
        "embeds": [{
            "title": message.title,
            "description": message.text,
            "url": format!("{}/server/{}", panel.trim_end_matches('/'), alert.server_uuid),
            "color": message.color,
            "footer": { "text": alert.server_name },
            "timestamp": chrono::Utc::now().to_rfc3339(),
        }],
    });

    let result = post(state, &webhook, &body).await;
    if result == Err(SendError::Gone)
        && let Err(error) = sqlx::query(
            "UPDATE rimetail_alerts SET broken = true WHERE server_uuid = $1 AND webhook = $2",
        )
        .bind(alert.server_uuid)
        .bind(&alert.webhook)
        .execute(state.database.write())
        .await
    {
        tracing::error!(server = %alert.server_uuid, "could not switch off a webhook: {error:?}");
    }

    result
}

async fn announce(state: &State, alert: &Alert, message: Message) {
    if let Err(error) = send(state, alert, message).await {
        tracing::warn!(server = %alert.server_uuid, "could not send a server alert: {error:?}");
    }
}

async fn newest_crash(state: &State, alert: &Alert) -> Result<Option<Crash>, anyhow::Error> {
    let crashes = Node::by_uuid_cached(&state.database, alert.node_uuid)
        .await?
        .api_client(&state.database)
        .await?
        .get_servers_server_logs_crashes(alert.server_uuid)
        .await?
        .crashes;

    Ok(crashes.into_iter().max_by_key(|crash| crash.timestamp))
}

fn describe_crash(crash: &Crash) -> Message {
    Message {
        title: "Server crashed".into(),
        text: if crash.oom_killed {
            "It ran out of memory. Open the console page to see the crash report.".into()
        } else {
            format!(
                "It stopped with exit code {}. Open the console page to see the crash report.",
                crash.exit_code
            )
        },
        color: RED,
    }
}

fn is_recent(last_crash: Option<DateTime<Local>>, now: DateTime<Local>) -> bool {
    last_crash.is_some_and(|crash| now - crash < CRASH_LOOP_WINDOW)
}

async fn inspect(state: &State, alert: &Alert, usage: &ResourceUsage) {
    let before = SEEN.lock().get(&alert.server_uuid).copied();
    let Some(before) = before else {
        let last_crash = newest_crash(state, alert)
            .await
            .map(|crash| crash.map(|crash| crash.timestamp))
            .unwrap_or_else(|_| Some(Local::now()));
        SEEN.lock().insert(
            alert.server_uuid,
            Seen {
                state: usage.state,
                uptime: usage.uptime,
                last_crash,
            },
        );
        return;
    };

    let change = compare(&before, usage.state, usage.uptime);
    let mut last_crash = before.last_crash;
    if change.stopped {
        tokio::time::sleep(CRASH_REPORT_DELAY).await;
        let crash = newest_crash(state, alert)
            .await
            .unwrap_or_else(|error| {
                tracing::debug!(server = %alert.server_uuid, "could not read crashes: {error:?}");
                None
            })
            .filter(|crash| last_crash.is_none_or(|last| crash.timestamp > last));
        match crash {
            Some(crash) => {
                last_crash = Some(crash.timestamp);
                if alert.events.crash {
                    announce(state, alert, describe_crash(&crash)).await;
                }
            }
            None if is_recent(last_crash, Local::now()) => {
                if alert.events.crash || alert.events.stop {
                    announce(
                        state,
                        alert,
                        Message {
                            title: "Server is offline after a crash".into(),
                            text: "It does not start again by itself. Open the console page to see the crash report.".into(),
                            color: RED,
                        },
                    )
                    .await;
                }
            }
            None if alert.events.stop => {
                announce(
                    state,
                    alert,
                    Message {
                        title: "Server stopped".into(),
                        text: "It was stopped normally.".into(),
                        color: GRAY,
                    },
                )
                .await;
            }
            None => {}
        }
    }
    if change.started && alert.events.start {
        announce(
            state,
            alert,
            Message {
                title: "Server started".into(),
                text: "It is online.".into(),
                color: GREEN,
            },
        )
        .await;
    }

    SEEN.lock().insert(
        alert.server_uuid,
        Seen {
            state: usage.state,
            uptime: usage.uptime,
            last_crash,
        },
    );
}

pub async fn watch(state: &State) -> Result<(), anyhow::Error> {
    let alerts: Vec<Alert> = sqlx::query_as(
        r#"
        SELECT rimetail_alerts.*, servers.name::text AS server_name, servers.node_uuid
        FROM rimetail_alerts
        JOIN servers ON servers.uuid = rimetail_alerts.server_uuid
        WHERE NOT rimetail_alerts.broken
        "#,
    )
    .fetch_all(state.database.write())
    .await?;
    let watched: HashSet<uuid::Uuid> = alerts.iter().map(|alert| alert.server_uuid).collect();
    SEEN.lock().retain(|server, _| watched.contains(server));

    let mut by_node: HashMap<uuid::Uuid, Vec<Alert>> = HashMap::new();
    for alert in alerts {
        by_node.entry(alert.node_uuid).or_default().push(alert);
    }
    let mut found = Vec::new();
    for (node, alerts) in by_node {
        let resources = async {
            Node::by_uuid_cached(&state.database, node)
                .await?
                .fetch_server_resources(&state.database)
                .await
        };
        match resources.await {
            Ok(resources) => found.extend(alerts.into_iter().filter_map(|alert| {
                let usage = resources.get(&alert.server_uuid)?.clone();

                Some((alert, usage))
            })),
            Err(error) => tracing::warn!(%node, "could not read server states: {error:?}"),
        }
    }

    futures_util::stream::iter(found)
        .for_each_concurrent(SERVERS_AT_ONCE, async |(alert, usage)| {
            inspect(state, &alert, &usage).await;
        })
        .await;

    Ok(())
}

pub fn register_handlers() {
    ServerBackup::get_event_emitter().register_event_handler(async |state, event| {
        let BackupEvent::CreationCompleted {
            backup,
            successful: false,
        } = event.as_ref()
        else {
            return Ok(());
        };
        let Some(server) = &backup.server else {
            return Ok(());
        };
        let Some(alert) = find(&state, server.uuid).await? else {
            return Ok(());
        };
        if alert.broken || !alert.events.backup {
            return Ok(());
        }
        announce(
            &state,
            &alert,
            Message {
                title: "Backup failed".into(),
                text: format!(
                    "\"{}\" could not be made. Older backups are still there.",
                    backup.name
                ),
                color: RED,
            },
        )
        .await;

        Ok(())
    });
}

pub fn authorize(
    permissions: &GetPermissionManager,
    user: &GetUser,
    server: &Server,
    permission: &str,
) -> Result<(), ApiResponse> {
    permissions.has_server_permission(permission)?;
    if server.owner.uuid != user.uuid && !user.admin {
        return Err(
            ApiResponse::error("only the owner can do this").with_status(StatusCode::FORBIDDEN)
        );
    }

    Ok(())
}

async fn limit(state: &GetState, server: &GetServer) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            "client/servers/rimetail-alerts",
            20,
            300,
            server.uuid.to_string(),
        )
        .await
}

fn overview(alert: Option<Alert>) -> ApiResponseResult {
    ApiResponse::new_serialized(Overview {
        connected: alert.is_some(),
        broken: alert.as_ref().is_some_and(|alert| alert.broken),
        events: alert.map_or_else(Events::default, |alert| alert.events.0),
    })
    .ok()
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Overview)),
    (status = FORBIDDEN, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn show(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
) -> ApiResponseResult {
    authorize(&permissions, &user, &server, "activity.read")?;

    overview(find(&state, server.uuid).await?)
}

#[utoipa::path(put, path = "/", request_body = inline(Payload), responses(
    (status = OK, body = inline(Overview)),
    (status = BAD_REQUEST, body = ApiError),
    (status = FORBIDDEN, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn update(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<Payload>,
) -> ApiResponseResult {
    authorize(&permissions, &user, &server, "startup.update")?;
    limit(&state, &server).await?;

    match data
        .webhook
        .as_deref()
        .map(str::trim)
        .filter(|link| !link.is_empty())
    {
        Some(link) => {
            let Some(webhook) = read_webhook(link) else {
                return ApiResponse::error("paste a Discord webhook link")
                    .with_status(StatusCode::BAD_REQUEST)
                    .ok();
            };
            let webhook = state.database.encrypt_base64(webhook).await?;
            sqlx::query(
                r#"
                INSERT INTO rimetail_alerts (server_uuid, webhook, events) VALUES ($1, $2, $3)
                ON CONFLICT (server_uuid) DO UPDATE SET webhook = $2, events = $3, broken = false
                "#,
            )
            .bind(server.uuid)
            .bind(webhook.as_str())
            .bind(Json(data.events))
            .execute(state.database.write())
            .await?;
        }
        None => {
            let updated =
                sqlx::query("UPDATE rimetail_alerts SET events = $2 WHERE server_uuid = $1")
                    .bind(server.uuid)
                    .bind(Json(data.events))
                    .execute(state.database.write())
                    .await?;
            if updated.rows_affected() == 0 {
                return ApiResponse::error("paste a Discord webhook link")
                    .with_status(StatusCode::BAD_REQUEST)
                    .ok();
            }
        }
    }
    activity_logger
        .log("server:alerts.update", serde_json::json!(data.events))
        .await;

    overview(find(&state, server.uuid).await?)
}

#[utoipa::path(delete, path = "/", responses(
    (status = OK, body = inline(Overview)),
    (status = FORBIDDEN, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn remove(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
) -> ApiResponseResult {
    authorize(&permissions, &user, &server, "startup.update")?;

    sqlx::query("DELETE FROM rimetail_alerts WHERE server_uuid = $1")
        .bind(server.uuid)
        .execute(state.database.write())
        .await?;
    activity_logger
        .log("server:alerts.delete", serde_json::json!({}))
        .await;

    overview(None)
}

#[utoipa::path(post, path = "/test", responses(
    (status = OK, body = inline(Overview)),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn test(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
) -> ApiResponseResult {
    authorize(&permissions, &user, &server, "startup.update")?;
    limit(&state, &server).await?;
    let Some(alert) = find(&state, server.uuid).await? else {
        return ApiResponse::error("connect a Discord webhook first")
            .with_status(StatusCode::EXPECTATION_FAILED)
            .ok();
    };

    let message = Message {
        title: "Test message".into(),
        text: "Alerts for this server arrive here.".into(),
        color: BLUE,
    };
    match send(&state, &alert, message).await {
        Ok(()) => overview(Some(alert)),
        Err(error) => ApiResponse::error(match error {
            SendError::Gone => "Discord no longer knows this webhook, make a new one".into(),
            SendError::Failed(reason) => reason,
        })
        .with_status(StatusCode::EXPECTATION_FAILED)
        .ok(),
    }
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, update, remove))
        .routes(routes!(test))
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_right_after_a_crash_is_not_a_normal_stop() {
        let now = chrono::Local::now();
        assert!(super::is_recent(
            Some(now - chrono::TimeDelta::seconds(20)),
            now
        ));
        assert!(!super::is_recent(
            Some(now - chrono::TimeDelta::seconds(90)),
            now
        ));
        assert!(!super::is_recent(None, now));
    }

    #[test]
    fn only_discord_webhooks_are_accepted() {
        let clean = "https://discord.com/api/webhooks/123/abc-D_e";
        for good in [
            clean,
            " https://discordapp.com/api/webhooks/123/abc-D_e ",
            "https://ptb.discord.com/api/webhooks/123/abc-D_e?wait=true",
        ] {
            assert_eq!(read_webhook(good).as_deref(), Some(clean), "{good}");
        }
        for bad in [
            "",
            "http://discord.com/api/webhooks/123/abc",
            "https://discord.com.example.com/api/webhooks/123/abc",
            "https://user@discord.com/api/webhooks/123/abc",
            "https://discord.com:8443/api/webhooks/123/abc",
            "https://discord.com/api/webhooks/abc/abc",
            "https://discord.com/api/webhooks/123",
            "https://discord.com/api/webhooks/123/abc/slack",
            "https://discord.com/api/webhooks/123/a%2Fb",
            "https://127.0.0.1/api/webhooks/123/abc",
        ] {
            assert_eq!(read_webhook(bad), None, "{bad}");
        }
    }

    #[test]
    fn state_changes_become_starts_and_stops() {
        use ServerState::{Offline, Running, Starting, Stopping};
        for (before, uptime_before, now, uptime, stopped, started) in [
            (Offline, 0, Offline, 0, false, false),
            (Offline, 0, Starting, 5, false, false),
            (Offline, 0, Running, 9, false, true),
            (Starting, 5, Running, 9, false, true),
            (Starting, 5, Offline, 0, true, false),
            (Running, 50, Running, 65, false, false),
            (Running, 50, Running, 9, true, true),
            (Running, 50, Starting, 60, true, false),
            (Running, 50, Stopping, 60, false, false),
            (Stopping, 60, Offline, 0, true, false),
            (Stopping, 60, Starting, 2, true, false),
            (Running, 50, Offline, 0, true, false),
        ] {
            let seen = Seen {
                state: before,
                uptime: uptime_before,
                last_crash: None,
            };
            assert_eq!(
                compare(&seen, now, uptime),
                Change { stopped, started },
                "{before:?} {uptime_before} to {now:?} {uptime}"
            );
        }
    }
}

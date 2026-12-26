use self::{
    job::{Direction, Plan, Snapshot},
    paths::{Filters, is_name, normalize},
    remote::{Endpoint, Remote},
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        server::{GetServer, GetServerActivityLogger},
        user::{GetPermissionManager, GetUser},
    },
    response::{ApiResponse, ApiResponseResult},
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

mod budget;
mod job;
pub mod local;
mod paths;
mod pump;
mod remote;

const MAX_SHOWN_ENTRIES: usize = 1000;
const MAX_SELECTION: usize = 1000;
const BROWSE_LOCK_SECONDS: u64 = 240;
const BROWSE_WAIT_MILLISECONDS: u64 = 30_000;

#[derive(ToSchema, Serialize)]
struct Overview {
    #[schema(inline)]
    current: Option<Snapshot>,
    #[schema(inline)]
    history: Vec<Snapshot>,
}

#[derive(ToSchema, Deserialize)]
struct BrowsePayload {
    #[schema(inline)]
    endpoint: Endpoint,
    path: Option<String>,
}

#[derive(ToSchema, Serialize)]
struct ListedEntry {
    name: String,
    size: u64,
    directory: bool,
}

#[derive(ToSchema, Serialize)]
struct Listing {
    path: String,
    fingerprint: Option<String>,
    #[schema(inline)]
    entries: Vec<ListedEntry>,
    complete: bool,
}

#[derive(ToSchema, Deserialize)]
struct StartPayload {
    #[schema(inline)]
    direction: Direction,
    #[schema(inline)]
    endpoint: Endpoint,
    source: String,
    target: String,
    #[serde(default)]
    selection: Vec<String>,
    #[serde(default)]
    overwrite: bool,
    #[serde(default)]
    include: Vec<String>,
    #[serde(default)]
    exclude: Vec<String>,
}

#[derive(ToSchema, Serialize)]
struct Done {}

fn refuse(message: impl AsRef<str>) -> ApiResponseResult {
    ApiResponse::error(message)
        .with_status(StatusCode::EXPECTATION_FAILED)
        .ok()
}

async fn limit(state: &GetState, action: &str, user: &GetUser) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            format!("client/servers/rimetail-transfer/{action}"),
            if action == "browse" { 60 } else { 15 },
            300,
            user.uuid.to_string(),
        )
        .await
}

fn authorize(permissions: &GetPermissionManager, direction: Direction) -> Result<(), ApiResponse> {
    match direction {
        Direction::Import => {
            permissions.has_server_permission("files.create")?;
            permissions.has_server_permission("files.update")
        }
        Direction::Export => {
            permissions.has_server_permission("files.read")?;
            permissions.has_server_permission("files.read-content")
        }
    }
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Overview)),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn show(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
) -> ApiResponseResult {
    permissions.has_server_permission("files.read")?;

    ApiResponse::new_serialized(Overview {
        current: job::current(server.uuid),
        history: job::history(&state, server.uuid).await,
    })
    .ok()
}

#[utoipa::path(post, path = "/browse", request_body = inline(BrowsePayload), responses(
    (status = OK, body = inline(Listing)),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn browse(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    _server: GetServer,
    shared::Payload(data): shared::Payload<BrowsePayload>,
) -> ApiResponseResult {
    authorize(&permissions, Direction::Import)
        .or_else(|_| authorize(&permissions, Direction::Export))?;
    if let Some(problem) = data.endpoint.problem() {
        return refuse(problem);
    }
    limit(&state, "browse", &user).await?;
    let _lock = state
        .cache
        .lock(
            format!("rimetail::transfer::browse::{}", user.uuid),
            Some(BROWSE_LOCK_SECONDS),
            Some(BROWSE_WAIT_MILLISECONDS),
        )
        .await?;

    let listing = async {
        let mut remote = Remote::connect(&state.env, &data.endpoint).await?;
        let path = match &data.path {
            Some(path) => path.clone(),
            None => remote.home().await?,
        };
        let path = normalize(&path).ok_or_else(|| anyhow::anyhow!("this folder is not allowed"))?;
        let mut entries = remote.list(&path).await?;
        entries.retain(|entry| !entry.special && is_name(&entry.name));
        entries.sort_by(|left, right| {
            right
                .directory
                .cmp(&left.directory)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });

        Ok::<_, anyhow::Error>(Listing {
            path,
            fingerprint: remote.fingerprint().map(str::to_owned),
            complete: entries.len() <= MAX_SHOWN_ENTRIES,
            entries: entries
                .into_iter()
                .take(MAX_SHOWN_ENTRIES)
                .map(|entry| ListedEntry {
                    name: entry.name,
                    size: entry.size,
                    directory: entry.directory,
                })
                .collect(),
        })
    };

    match listing.await {
        Ok(listing) => ApiResponse::new_serialized(listing).ok(),
        Err(error) => refuse(error.to_string()),
    }
}

#[utoipa::path(post, path = "/", request_body = inline(StartPayload), responses(
    (status = OK, body = inline(Snapshot)),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn start(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    mut server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<StartPayload>,
) -> ApiResponseResult {
    authorize(&permissions, data.direction)?;
    if let Some(problem) = data.endpoint.problem() {
        return refuse(problem);
    }
    if let Some(reason) = server.unavailable_reason() {
        return refuse(reason);
    }
    let (Some(source), Some(target)) = (normalize(&data.source), normalize(&data.target)) else {
        return refuse("this folder is not allowed");
    };
    if data.selection.len() > MAX_SELECTION || !data.selection.iter().all(|name| is_name(name)) {
        return refuse("the selected files are not valid");
    }
    let local = match data.direction {
        Direction::Import => &target,
        Direction::Export => &source,
    };
    if server.is_ignored_subtree(local) {
        return refuse("this folder is not allowed");
    }
    let filters = match Filters::new(&data.include, &data.exclude) {
        Ok(filters) => filters,
        Err(problem) => return refuse(problem),
    };
    limit(&state, "start", &user).await?;

    let remote = data.endpoint.label();
    let plan = Plan {
        direction: data.direction,
        endpoint: data.endpoint,
        source: source.clone(),
        target: target.clone(),
        selection: data.selection,
        overwrite: data.overwrite,
        filters,
    };
    let snapshot = match job::start(&state, &server, plan).await {
        Ok(snapshot) => snapshot,
        Err(error) => return refuse(error.to_string()),
    };

    activity_logger
        .log(
            match data.direction {
                Direction::Import => "server:transfer.import",
                Direction::Export => "server:transfer.export",
            },
            serde_json::json!({ "remote": remote, "source": source, "target": target }),
        )
        .await;

    ApiResponse::new_serialized(snapshot).ok()
}

#[utoipa::path(delete, path = "/", responses(
    (status = OK, body = inline(Done)),
    (status = NOT_FOUND, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn cancel(permissions: GetPermissionManager, server: GetServer) -> ApiResponseResult {
    permissions.has_server_permission("files.update")?;
    if !job::cancel(server.uuid) {
        return ApiResponse::error("no transfer is running")
            .with_status(StatusCode::NOT_FOUND)
            .ok();
    }

    ApiResponse::new_serialized(Done {}).ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, start, cancel))
        .routes(routes!(browse))
        .with_state(state.clone())
}

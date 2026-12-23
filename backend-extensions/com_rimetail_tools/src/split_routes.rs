use crate::split::{self, Share};
use axum::{extract::Path, http::StatusCode};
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
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

const MAX_NAME_LENGTH: usize = 40;

#[derive(ToSchema, Serialize)]
struct Part {
    uuid: uuid::Uuid,
    short: String,
    name: String,
    egg: String,
    installing: bool,
    #[schema(inline)]
    share: Share,
}

impl From<&Server> for Part {
    fn from(server: &Server) -> Self {
        Self {
            uuid: server.uuid,
            short: format!("{:08x}", server.uuid_short),
            name: server.name.to_string(),
            egg: server.egg.name.to_string(),
            installing: server.status.is_some(),
            share: Share::of(server),
        }
    }
}

#[derive(ToSchema, Serialize)]
struct Kind {
    uuid: uuid::Uuid,
    name: String,
}

#[derive(ToSchema, Serialize)]
struct Overview {
    #[schema(inline)]
    main: Part,
    is_part: bool,
    #[schema(inline)]
    parts: Vec<Part>,
    #[schema(inline)]
    kinds: Vec<Kind>,
    max_parts: usize,
    #[schema(inline)]
    minimum: Share,
}

#[derive(ToSchema, Deserialize)]
struct CreatePayload {
    name: String,
    egg_uuid: uuid::Uuid,
    #[schema(inline)]
    share: Share,
}

#[derive(ToSchema, Deserialize)]
struct ResizePayload {
    #[schema(inline)]
    share: Share,
}

#[derive(ToSchema, Serialize)]
struct Created {
    uuid: uuid::Uuid,
}

#[derive(ToSchema, Serialize)]
struct Done {}

fn authorize(
    permissions: &GetPermissionManager,
    server: &GetServer,
    user: &GetUser,
    permission: &str,
) -> Result<(), ApiResponse> {
    permissions.has_server_permission(permission)?;
    if server.owner.uuid != user.uuid && !user.admin {
        return Err(
            ApiResponse::error("only the owner of this server can split it")
                .with_status(StatusCode::FORBIDDEN),
        );
    }

    Ok(())
}

async fn limit(state: &GetState, server: &GetServer) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            "client/servers/rimetail-split/write",
            20,
            300,
            server.uuid.to_string(),
        )
        .await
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
    authorize(&permissions, &server, &user, "startup.read")?;

    let parent = match split::parent_uuid(&server) {
        Some(parent) => Server::by_uuid_optional(&state.database, parent).await?,
        None => None,
    };
    let is_part = parent.is_some();
    let main = parent.as_ref().unwrap_or(&server.0);
    let (parts, kinds) = if is_part {
        (Vec::new(), Vec::new())
    } else {
        (
            split::parts(&state, main.uuid).await?,
            split::available_eggs(&state, main).await?,
        )
    };

    ApiResponse::new_serialized(Overview {
        main: main.into(),
        is_part,
        parts: parts.iter().map(Part::from).collect(),
        kinds: kinds
            .into_iter()
            .map(|egg| Kind {
                uuid: egg.uuid,
                name: egg.name.to_string(),
            })
            .collect(),
        max_parts: split::MAX_PARTS,
        minimum: Share {
            memory: split::minimum_memory(main),
            disk: split::MINIMUM_DISK,
            cpu: split::MINIMUM_CPU,
            databases: 0,
            backups: 0,
        },
    })
    .ok()
}

#[utoipa::path(post, path = "/", request_body = inline(CreatePayload), responses(
    (status = OK, body = inline(Created)),
    (status = BAD_REQUEST, body = ApiError),
    (status = FORBIDDEN, body = ApiError),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn create(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<CreatePayload>,
) -> ApiResponseResult {
    authorize(&permissions, &server, &user, "settings.install")?;

    let name = data.name.trim();
    if name.is_empty()
        || name.chars().count() > MAX_NAME_LENGTH
        || name.chars().any(char::is_control)
    {
        return ApiResponse::error("use a name of 1 to 40 characters")
            .with_status(StatusCode::BAD_REQUEST)
            .ok();
    }
    limit(&state, &server).await?;

    let created = tokio::spawn(split::create(
        state.0.clone(),
        server.uuid,
        name.into(),
        data.egg_uuid,
        data.share,
    ))
    .await??;

    activity_logger
        .log(
            "server:split.create",
            serde_json::json!({ "uuid": created.uuid, "name": created.name, "share": data.share }),
        )
        .await;

    ApiResponse::new_serialized(Created { uuid: created.uuid }).ok()
}

#[utoipa::path(patch, path = "/{part}", request_body = inline(ResizePayload), responses(
    (status = OK, body = inline(Done)),
    (status = NOT_FOUND, body = ApiError),
    (status = FORBIDDEN, body = ApiError),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(
    ("server" = uuid::Uuid, description = "The server ID"),
    ("part" = uuid::Uuid, description = "The extra server ID"),
))]
async fn resize(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    Path((_server, part)): Path<(String, uuid::Uuid)>,
    shared::Payload(data): shared::Payload<ResizePayload>,
) -> ApiResponseResult {
    authorize(&permissions, &server, &user, "settings.install")?;
    limit(&state, &server).await?;

    tokio::spawn(split::resize(
        state.0.clone(),
        server.uuid,
        part,
        data.share,
    ))
    .await??;

    activity_logger
        .log(
            "server:split.update",
            serde_json::json!({ "uuid": part, "share": data.share }),
        )
        .await;

    ApiResponse::new_serialized(Done {}).ok()
}

#[utoipa::path(delete, path = "/{part}", responses(
    (status = OK, body = inline(Done)),
    (status = NOT_FOUND, body = ApiError),
    (status = FORBIDDEN, body = ApiError),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(
    ("server" = uuid::Uuid, description = "The server ID"),
    ("part" = uuid::Uuid, description = "The extra server ID"),
))]
async fn remove(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    Path((_server, part)): Path<(String, uuid::Uuid)>,
) -> ApiResponseResult {
    authorize(&permissions, &server, &user, "settings.install")?;
    limit(&state, &server).await?;

    let name = tokio::spawn(split::remove(state.0.clone(), server.uuid, part)).await??;

    activity_logger
        .log(
            "server:split.delete",
            serde_json::json!({ "uuid": part, "name": name }),
        )
        .await;

    ApiResponse::new_serialized(Done {}).ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, create))
        .routes(routes!(resize, remove))
        .with_state(state.clone())
}

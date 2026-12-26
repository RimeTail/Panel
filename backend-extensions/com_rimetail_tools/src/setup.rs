use crate::split;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        UpdatableModel,
        nest_egg::NestEgg,
        server::{
            GetServer, GetServerActivityLogger, Server, ServerInstallOptions, UpdateServerOptions,
        },
        user::GetUser,
    },
    response::{ApiResponse, ApiResponseResult},
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(ToSchema, Serialize)]
struct Setup {
    needed: bool,
}

#[derive(ToSchema, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Keep,
    Paper,
    Fabric,
    Vanilla,
    Modpack,
    Node,
    Python,
    Rust,
}

#[derive(ToSchema, Deserialize)]
struct Payload {
    #[schema(inline)]
    kind: Kind,
}

impl Kind {
    fn egg_name(self) -> Option<&'static str> {
        match self {
            Self::Keep => None,
            Self::Paper => Some("Paper"),
            Self::Fabric => Some("Fabric"),
            Self::Vanilla => Some("Vanilla Minecraft"),
            Self::Modpack => Some("Modrinth Generic"),
            Self::Node => Some("Node.js"),
            Self::Python => Some("Python"),
            Self::Rust => Some("Rust"),
        }
    }

    fn is_installed_right_away(self) -> bool {
        matches!(self, Self::Paper | Self::Fabric | Self::Vanilla)
    }
}

fn refuse(message: &str, status: StatusCode) -> ApiResponseResult {
    ApiResponse::error(message).with_status(status).ok()
}

async fn is_needed(state: &State, server: &Server) -> Result<bool, sqlx::Error> {
    let done: Option<bool> =
        sqlx::query_scalar("SELECT setup_done FROM rimetail_servers WHERE server_uuid = $1")
            .bind(server.uuid)
            .fetch_optional(state.database.write())
            .await?;

    Ok(!done.unwrap_or(false))
}

async fn claim(state: &State, server: &Server) -> Result<bool, sqlx::Error> {
    let claimed = sqlx::query(
        r#"
        INSERT INTO rimetail_servers (server_uuid, setup_done) VALUES ($1, true)
        ON CONFLICT (server_uuid) DO UPDATE SET setup_done = true
        WHERE NOT rimetail_servers.setup_done
        "#,
    )
    .bind(server.uuid)
    .execute(state.database.write())
    .await?;

    Ok(claimed.rows_affected() == 1)
}

async fn reopen(state: &State, server: uuid::Uuid) {
    if let Err(error) =
        sqlx::query("UPDATE rimetail_servers SET setup_done = false WHERE server_uuid = $1")
            .bind(server)
            .execute(state.database.write())
            .await
    {
        tracing::error!(%server, "could not reopen the setup: {error:?}");
    }
}

async fn change_type(
    state: &State,
    server: &mut Server,
    egg: NestEgg,
    kind: Kind,
) -> Result<(), anyhow::Error> {
    let (Some(image), Some(startup)) = (
        egg.docker_images.values().next().cloned(),
        egg.startup_commands.values().next().cloned(),
    ) else {
        anyhow::bail!("the server type has no image or start command");
    };
    server
        .update(
            state,
            UpdateServerOptions {
                egg_uuid: Some(egg.uuid),
                image: Some(image),
                startup: Some(startup),
                ..Default::default()
            },
        )
        .await?;
    server.clone().sync(state).await?;

    if kind.is_installed_right_away() {
        server
            .install_with_options(
                state,
                ServerInstallOptions {
                    truncate_directory: true,
                    ..Default::default()
                },
            )
            .await?;
    }

    Ok(())
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Setup)),
    (status = UNAUTHORIZED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn show(state: GetState, user: GetUser, server: GetServer) -> ApiResponseResult {
    let needed = server.owner.uuid == user.uuid
        && !split::is_part(&server)
        && is_needed(&state, &server).await?;

    ApiResponse::new_serialized(Setup { needed }).ok()
}

#[utoipa::path(post, path = "/", request_body = inline(Payload), responses(
    (status = OK, body = inline(Setup)),
    (status = FORBIDDEN, body = ApiError),
    (status = CONFLICT, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn choose(
    state: GetState,
    user: GetUser,
    mut server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<Payload>,
) -> ApiResponseResult {
    if server.owner.uuid != user.uuid || split::is_part(&server) {
        return refuse(
            "only the owner can set up this server",
            StatusCode::FORBIDDEN,
        );
    }
    if server.suspended || server.status.is_some() {
        return refuse("wait until this server is ready", StatusCode::CONFLICT);
    }
    let egg = match data.kind.egg_name() {
        Some(name) if name != server.egg.name.as_str() => {
            match NestEgg::by_nest_uuid_name(&state.database, server.egg.nest.uuid, name).await? {
                Some(egg) => Some(egg),
                None => {
                    return refuse("this server type is not available", StatusCode::BAD_REQUEST);
                }
            }
        }
        _ => None,
    };
    if !claim(&state, &server).await? {
        return refuse("this server is already set up", StatusCode::CONFLICT);
    }

    tokio::spawn(async move {
        if let Some(egg) = egg {
            let name = egg.name.to_string();
            if let Err(error) = change_type(&state, &mut server.0, egg, data.kind).await {
                tracing::error!(server = %server.uuid, "could not set up a server: {error:?}");
                reopen(&state, server.uuid).await;
                return refuse(
                    "the server could not be set up, try again",
                    StatusCode::EXPECTATION_FAILED,
                );
            }
            activity_logger
                .log("server:setup", serde_json::json!({ "type": name }))
                .await;
        }

        ApiResponse::new_serialized(Setup { needed: false }).ok()
    })
    .await?
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, choose))
        .with_state(state.clone())
}

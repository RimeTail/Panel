use crate::dns::{self, ClaimError, Zone};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use shared::{
    ApiError, GetState, State,
    models::{
        server::{GetServer, GetServerActivityLogger},
        user::GetPermissionManager,
    },
    response::{ApiResponse, ApiResponseResult},
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(ToSchema, Serialize)]
struct Subdomain {
    available: bool,
    domain: &'static str,
    name: Option<String>,
}

#[derive(ToSchema, Deserialize)]
struct Payload {
    name: String,
}

fn unavailable() -> ApiResponseResult {
    ApiResponse::error("addresses are not available right now")
        .with_status(StatusCode::EXPECTATION_FAILED)
        .ok()
}

async fn limit(state: &GetState, action: &str, server: &GetServer) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            format!("client/servers/rimetail-subdomain/{action}"),
            20,
            300,
            server.uuid.to_string(),
        )
        .await
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Subdomain)),
    (status = UNAUTHORIZED, body = ApiError),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn show(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
) -> ApiResponseResult {
    permissions.has_server_permission("allocations.read")?;

    let name = match Zone::configured() {
        Some(zone) => {
            limit(&state, "read", &server).await?;
            match dns::current(zone, &state, server.uuid).await {
                Ok(name) => name,
                Err(error) => {
                    tracing::error!("could not read a server address: {error:?}");
                    return unavailable();
                }
            }
        }
        None => None,
    };

    ApiResponse::new_serialized(Subdomain {
        available: Zone::configured().is_some(),
        domain: dns::DOMAIN,
        name,
    })
    .ok()
}

#[utoipa::path(put, path = "/", request_body = inline(Payload), responses(
    (status = OK, body = inline(Subdomain)),
    (status = BAD_REQUEST, body = ApiError),
    (status = CONFLICT, body = ApiError),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn update(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
    shared::Payload(data): shared::Payload<Payload>,
) -> ApiResponseResult {
    permissions.has_server_permission("allocations.update")?;

    let Some(zone) = Zone::configured() else {
        return unavailable();
    };
    let name = data.name.trim().to_ascii_lowercase();
    if !dns::is_valid_name(&name) {
        return ApiResponse::error("use 3 to 30 letters, numbers and single dashes")
            .with_status(StatusCode::BAD_REQUEST)
            .ok();
    }
    limit(&state, "write", &server).await?;

    match dns::claim(zone, &state, &server, &name).await {
        Ok(()) => crate::listing::follow(&state),
        Err(ClaimError::Taken) => {
            return ApiResponse::error("this name is taken")
                .with_status(StatusCode::CONFLICT)
                .ok();
        }
        Err(ClaimError::NoAddress) => {
            return ApiResponse::error("this server has no port yet")
                .with_status(StatusCode::EXPECTATION_FAILED)
                .ok();
        }
        Err(ClaimError::Full) => {
            tracing::warn!("no room for more server addresses in the dns zone");
            return unavailable();
        }
        Err(ClaimError::Failed(error)) => {
            tracing::error!("could not save a server address: {error:?}");
            return unavailable();
        }
    }

    activity_logger
        .log(
            "server:subdomain.update",
            serde_json::json!({ "name": name }),
        )
        .await;

    ApiResponse::new_serialized(Subdomain {
        available: true,
        domain: dns::DOMAIN,
        name: Some(name),
    })
    .ok()
}

#[utoipa::path(delete, path = "/", responses(
    (status = OK, body = inline(Subdomain)),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn remove(
    state: GetState,
    permissions: GetPermissionManager,
    server: GetServer,
    activity_logger: GetServerActivityLogger,
) -> ApiResponseResult {
    permissions.has_server_permission("allocations.update")?;

    let Some(zone) = Zone::configured() else {
        return unavailable();
    };
    limit(&state, "write", &server).await?;
    if let Err(error) = dns::release(zone, &state, server.uuid).await {
        tracing::error!("could not remove a server address: {error:?}");
        return unavailable();
    }

    activity_logger
        .log("server:subdomain.delete", serde_json::json!({}))
        .await;

    ApiResponse::new_serialized(Subdomain {
        available: true,
        domain: dns::DOMAIN,
        name: None,
    })
    .ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, update, remove))
        .with_state(state.clone())
}

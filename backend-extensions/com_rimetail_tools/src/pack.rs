use axum::{
    extract::Path,
    http::{StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use compact_str::ToCompactString;
use serde::Serialize;
use shared::{GetState, State, jwt::BasePayload, models::server::Server, response::ApiResponse};
use std::path::PathBuf;
use utoipa_axum::router::OpenApiRouter;

const PACK_DIRECTORY: &str = "/.rimetail-packs";
const PACK_EXTENSION: &str = ".zip";
const SHA1_HEX_LENGTH: usize = 40;
const SHORT_ID_LENGTH: usize = 8;
const LINK_SECONDS: i64 = 900;

#[derive(Serialize)]
struct PackDownload<'a> {
    #[serde(flatten)]
    base: BasePayload,
    file_path: PathBuf,
    ignored_files: &'a [compact_str::CompactString],
    server_uuid: uuid::Uuid,
    unique_id: uuid::Uuid,
    credential: Option<uuid::Uuid>,
}

fn is_pack_file(name: &str) -> bool {
    name.strip_suffix(PACK_EXTENSION).is_some_and(|hash| {
        hash.len() == SHA1_HEX_LENGTH
            && hash
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

fn is_short_id(id: &str) -> bool {
    id.len() == SHORT_ID_LENGTH && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn not_found() -> ApiResponse {
    ApiResponse::error("resource pack not found").with_status(StatusCode::NOT_FOUND)
}

async fn download(
    state: GetState,
    Path((server, file)): Path<(String, String)>,
) -> Result<Response, ApiResponse> {
    if !is_short_id(&server) || !is_pack_file(&file) {
        return Err(not_found());
    }
    let server = Server::by_identifier(&state.database, &server)
        .await?
        .filter(|server| !server.suspended)
        .ok_or_else(not_found)?;

    let node = server.node.fetch_cached(&state.database).await?;
    let now = chrono::Utc::now().timestamp();
    let token = node
        .create_jwt(
            &state.database,
            &state.jwt,
            &PackDownload {
                base: BasePayload {
                    scope: "file-download".into(),
                    issuer: "panel".into(),
                    subject: Some(server.owner.uuid.to_compact_string()),
                    audience: Vec::new(),
                    expiration_time: Some(now + LINK_SECONDS),
                    not_before: None,
                    issued_at: Some(now),
                    jwt_id: uuid::Uuid::new_v4().to_compact_string(),
                },
                file_path: PathBuf::from(PACK_DIRECTORY).join(&file),
                ignored_files: &[],
                server_uuid: server.uuid,
                unique_id: uuid::Uuid::new_v4(),
                credential: None,
            },
        )
        .await?;
    let mut url = node.public_url(&state, None, "/download/file").await?;
    url.query_pairs_mut().append_pair("token", &token);

    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Redirect::temporary(url.as_str()),
    )
        .into_response())
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .route("/{server}/{file}", axum::routing::get(download))
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::{is_pack_file, is_short_id};

    #[test]
    fn only_hashed_zip_files_are_served() {
        assert!(is_pack_file("da39a3ee5e6b4b0d3255bfef95601890afd80709.zip"));
        for name in [
            "",
            ".zip",
            "../server.properties",
            "da39a3ee5e6b4b0d3255bfef95601890afd80709",
            "DA39A3EE5E6B4B0D3255BFEF95601890AFD80709.zip",
            "da39a3ee5e6b4b0d3255bfef95601890afd8070/.zip",
        ] {
            assert!(!is_pack_file(name), "{name}");
        }
    }

    #[test]
    fn full_server_ids_are_not_accepted() {
        assert!(is_short_id("c76cc4d8"));
        assert!(!is_short_id("c76cc4d8-9864-4e34-a6e6-e3017efd2f34"));
        assert!(!is_short_id("zzzzzzzz"));
    }
}

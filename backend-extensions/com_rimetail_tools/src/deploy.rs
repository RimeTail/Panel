use crate::{alerts::authorize, transfer::local::Local};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path},
    http::{HeaderMap, StatusCode, header},
};
use flate2::read::GzDecoder;
use futures_util::{StreamExt, TryStreamExt};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use shared::{
    ApiError, GetState, State,
    models::{
        ByUuid, CreatableModel,
        server::{GetServer, GetServerActivityLogger, Server, ServerInstallOptions},
        server_activity::{CreateServerActivityOptions, ServerActivity},
        user::{GetPermissionManager, GetUser},
    },
    response::{ApiResponse, ApiResponseResult},
};
use sqlx::types::Json;
use std::{
    collections::{BTreeSet, HashMap},
    io::Read,
    path::Component,
    sync::LazyLock,
    time::Duration,
};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use wings_api::{ServerPowerAction, ServerState};

const MAX_ARCHIVE_BYTES: usize = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 100 * 1024 * 1024;
const MAX_FILES: usize = 5_000;
const MAX_WEBHOOK_BYTES: usize = 5 * 1024 * 1024;
const MAX_TOKEN_LENGTH: usize = 255;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const FILES_AT_ONCE: usize = 8;
const DEPLOYS_AT_ONCE: usize = 2;
const COMMIT_LENGTH: usize = 40;
const BUILT_EGG: &str = "Rust";

static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(DEPLOYS_AT_ONCE);
static RUNNING: LazyLock<parking_lot::Mutex<HashMap<uuid::Uuid, Option<Request>>>> =
    LazyLock::new(Default::default);

#[derive(Clone)]
struct Request {
    commit: Option<String>,
    user: Option<uuid::Uuid>,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
struct Outcome {
    successful: bool,
    commit: Option<String>,
    files: usize,
    removed: usize,
    error: Option<String>,
    finished: i64,
}

#[derive(ToSchema, Serialize)]
struct Connection {
    repository: String,
    branch: String,
    has_token: bool,
    automatic: bool,
    webhook: String,
    secret: String,
    running: bool,
    #[schema(inline)]
    last: Option<Outcome>,
}

#[derive(ToSchema, Serialize)]
struct Overview {
    #[schema(inline)]
    connection: Option<Connection>,
}

#[derive(ToSchema, Deserialize)]
struct Payload {
    repository: String,
    branch: String,
    token: Option<String>,
    automatic: bool,
}

#[derive(ToSchema, Serialize)]
struct Received {
    started: bool,
}

#[derive(sqlx::FromRow)]
struct Deploy {
    repository: String,
    branch: String,
    token: Option<String>,
    secret: String,
    automatic: bool,
    files: Json<Vec<String>>,
    last: Option<Json<Outcome>>,
}

#[derive(Deserialize)]
struct Push {
    #[serde(rename = "ref")]
    reference: String,
    after: String,
    #[serde(default)]
    deleted: bool,
    repository: PushRepository,
}

#[derive(Deserialize)]
struct PushRepository {
    full_name: String,
}

#[derive(Debug, Default)]
struct Unpacked {
    commit: Option<String>,
    files: Vec<(String, Vec<u8>)>,
}

fn refuse(message: impl AsRef<str>, status: StatusCode) -> ApiResponseResult {
    ApiResponse::error(message).with_status(status).ok()
}

fn read_repository(text: &str) -> Option<String> {
    let path = text
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("www.")
        .trim_start_matches("github.com/")
        .trim_end_matches('/')
        .trim_end_matches(".git");
    let (owner, name) = path.split_once('/')?;
    let is_valid = |part: &str| {
        (1..=100).contains(&part.len())
            && part.bytes().any(|byte| byte != b'.')
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };

    (is_valid(owner) && is_valid(name)).then(|| format!("{owner}/{name}"))
}

fn is_branch(branch: &str) -> bool {
    (1..=200).contains(&branch.len())
        && branch
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with(['.', '-']))
        && !branch.contains("..")
        && branch
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'/'))
}

fn is_commit(commit: &str) -> bool {
    commit.len() == COMMIT_LENGTH && commit.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_signed(secret: &str, body: &[u8], signature: &str) -> bool {
    let Some(signature) = signature
        .strip_prefix("sha256=")
        .and_then(|signature| hex::decode(signature).ok())
    else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(body);

    mac.verify_slice(&signature).is_ok()
}

fn read_commit(header: &str) -> Option<String> {
    let commit = header.split("comment=").nth(1)?.lines().next()?.trim();

    is_commit(commit).then(|| commit.to_owned())
}

fn target_path(path: &std::path::Path) -> Option<String> {
    let mut parts = Vec::new();
    for component in path.components().skip(1) {
        let Component::Normal(part) = component else {
            return None;
        };
        parts.push(part.to_str()?);
    }

    (!parts.is_empty() && parts[0] != ".git").then(|| parts.join("/"))
}

fn unpack(archive: &[u8]) -> Result<Unpacked, anyhow::Error> {
    let mut archive = tar::Archive::new(GzDecoder::new(archive).take(MAX_UNPACKED_BYTES * 2));
    let mut unpacked = Unpacked::default();
    let mut total = 0;
    for entry in archive.entries()? {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        if kind.is_pax_global_extensions() {
            let mut header = String::new();
            entry.by_ref().take(4096).read_to_string(&mut header)?;
            unpacked.commit = read_commit(&header);
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let Some(path) = target_path(&entry.path()?) else {
            continue;
        };
        total += entry.size();
        if total > MAX_UNPACKED_BYTES || unpacked.files.len() >= MAX_FILES {
            anyhow::bail!(
                "the repository is too big, at most {MAX_FILES} files and {} MB",
                MAX_UNPACKED_BYTES / 1024 / 1024
            );
        }
        let mut content = Vec::with_capacity(entry.size() as usize);
        entry.read_to_end(&mut content)?;
        unpacked.files.push((path, content));
    }

    Ok(unpacked)
}

fn folders_of(files: &[(String, Vec<u8>)]) -> Vec<String> {
    let mut folders = BTreeSet::new();
    for (path, _) in files {
        for (index, _) in path.match_indices('/') {
            folders.insert(&path[..index]);
        }
    }

    folders
        .into_iter()
        .map(|folder| format!("/{folder}"))
        .collect()
}

async fn find(state: &State, server: uuid::Uuid) -> Result<Option<Deploy>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT repository, branch, token, secret, automatic, files, last
        FROM rimetail_deploys
        WHERE server_uuid = $1
        "#,
    )
    .bind(server)
    .fetch_optional(state.database.write())
    .await
}

async fn download(
    state: &State,
    deploy: &Deploy,
    commit: Option<&str>,
) -> Result<Vec<u8>, anyhow::Error> {
    let token = match &deploy.token {
        Some(token) => Some(state.database.decrypt_base64(token).await?),
        None => None,
    };
    let repository = &deploy.repository;
    let request = match &token {
        Some(token) => state
            .client
            .get(format!(
                "https://api.github.com/repos/{repository}/tarball/{}",
                commit.unwrap_or(&deploy.branch)
            ))
            .bearer_auth(token)
            .header(header::ACCEPT, "application/vnd.github+json"),
        None => state.client.get(match commit {
            Some(commit) => format!("https://codeload.github.com/{repository}/tar.gz/{commit}"),
            None => format!(
                "https://codeload.github.com/{repository}/tar.gz/refs/heads/{}",
                deploy.branch
            ),
        }),
    };
    let response = request
        .timeout(DOWNLOAD_TIMEOUT)
        .send()
        .await
        .map_err(reqwest::Error::without_url)?;
    match response.status() {
        status if status.is_success() => {}
        StatusCode::NOT_FOUND => anyhow::bail!(
            "GitHub does not know this repository or branch. A private repository needs a token"
        ),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            anyhow::bail!("GitHub refused the token. It may be expired or miss read access")
        }
        status => anyhow::bail!("GitHub answered {status}, try again later"),
    }

    let mut archive = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream
        .try_next()
        .await
        .map_err(reqwest::Error::without_url)?
    {
        if archive.len() + chunk.len() > MAX_ARCHIVE_BYTES {
            anyhow::bail!(
                "the repository is too big, at most {} MB packed",
                MAX_ARCHIVE_BYTES / 1024 / 1024
            );
        }
        archive.extend_from_slice(&chunk);
    }

    Ok(archive)
}

async fn reload(state: &State, server: &Server) -> Result<(), anyhow::Error> {
    let client = server.node.api_client(&state.database).await?;
    let is_running = !matches!(
        client.get_servers_server(server.uuid).await?.state,
        ServerState::Offline
    );
    if server.egg.name == BUILT_EGG {
        return server
            .install_with_options(
                state,
                ServerInstallOptions {
                    start_on_completion: is_running,
                    ..Default::default()
                },
            )
            .await;
    }
    if is_running {
        client
            .post_servers_server_power(
                server.uuid,
                &wings_api::servers_server_power::post::RequestBody {
                    action: ServerPowerAction::Restart,
                    wait_seconds: None,
                },
            )
            .await?;
    }

    Ok(())
}

async fn deploy(
    state: &State,
    server: uuid::Uuid,
    commit: Option<&str>,
) -> Result<Outcome, anyhow::Error> {
    let Some(deploy) = find(state, server).await? else {
        anyhow::bail!("the repository is no longer connected");
    };
    let server = Server::by_uuid(&state.database, server).await?;
    if let Some(reason) = server.unavailable_reason() {
        anyhow::bail!("{reason}");
    }
    let local = Local::new(state, &server).await?;
    if local
        .list("/")
        .await?
        .iter()
        .any(|entry| entry.name == ".git")
    {
        anyhow::bail!(
            "this server has its own .git folder. Delete that folder under Files, then deploy again"
        );
    }

    let archive = download(state, &deploy, commit).await?;
    let unpacked = tokio::task::spawn_blocking(move || unpack(&archive)).await??;
    if unpacked.files.is_empty() {
        anyhow::bail!("the repository has no files");
    }

    for folder in folders_of(&unpacked.files) {
        if let Err(error) = local.make_directory(&folder).await {
            tracing::debug!("could not create a folder: {error:?}");
        }
    }
    let paths: BTreeSet<String> = unpacked
        .files
        .iter()
        .map(|(path, _)| path.clone())
        .collect();
    futures_util::stream::iter(unpacked.files)
        .map(|(path, content)| {
            let local = &local;
            async move {
                local
                    .write(&format!("/{path}"), std::io::Cursor::new(content))
                    .await
                    .map_err(|error| {
                        tracing::warn!(server = %server.uuid, "could not deploy a file: {error:?}");
                        anyhow::anyhow!("{path} could not be written. Is the disk full?")
                    })
            }
        })
        .buffer_unordered(FILES_AT_ONCE)
        .try_collect::<Vec<()>>()
        .await?;

    let mut removed = 0;
    for path in deploy.files.iter().filter(|path| !paths.contains(*path)) {
        match local.delete(&format!("/{path}")).await {
            Ok(()) => removed += 1,
            Err(error) => tracing::debug!("could not delete an old file: {error:?}"),
        }
    }
    let files = paths.len();
    sqlx::query("UPDATE rimetail_deploys SET files = $2 WHERE server_uuid = $1")
        .bind(server.uuid)
        .bind(Json(paths))
        .execute(state.database.write())
        .await?;

    let restart = reload(state, &server).await;
    if let Err(error) = &restart {
        tracing::warn!(server = %server.uuid, "could not restart after a deploy: {error:?}");
    }

    Ok(Outcome {
        successful: restart.is_ok(),
        commit: unpacked.commit.or_else(|| commit.map(str::to_owned)),
        files,
        removed,
        error: restart
            .is_err()
            .then(|| "the files are updated, but the server could not restart".into()),
        finished: chrono::Utc::now().timestamp(),
    })
}

async fn run(state: &State, server: uuid::Uuid, request: Request) -> Result<(), anyhow::Error> {
    let _slot = SLOTS.acquire().await?;
    let outcome = deploy(state, server, request.commit.as_deref())
        .await
        .unwrap_or_else(|error| {
            tracing::info!(%server, "a deploy failed: {error:?}");
            Outcome {
                successful: false,
                commit: request.commit.clone(),
                files: 0,
                removed: 0,
                error: Some(error.to_string()),
                finished: chrono::Utc::now().timestamp(),
            }
        });
    sqlx::query("UPDATE rimetail_deploys SET last = $2 WHERE server_uuid = $1")
        .bind(server)
        .bind(Json(&outcome))
        .execute(state.database.write())
        .await?;
    ServerActivity::create(
        state,
        CreateServerActivityOptions {
            server_uuid: server,
            user_uuid: request.user,
            impersonator_uuid: None,
            api_key_uuid: None,
            schedule_uuid: None,
            event: "server:deploy.run".into(),
            ip: None,
            data: serde_json::json!({
                "commit": outcome.commit,
                "successful": outcome.successful,
                "files": outcome.files,
            }),
            created: None,
        },
    )
    .await?;

    Ok(())
}

fn begin(state: &State, server: uuid::Uuid, request: Request) {
    {
        let mut running = RUNNING.lock();
        if let Some(waiting) = running.get_mut(&server) {
            *waiting = Some(request);
            return;
        }
        running.insert(server, None);
    }

    let state = state.clone();
    tokio::spawn(async move {
        let mut next = Some(request);
        while let Some(request) = next {
            if let Err(error) = run(&state, server, request).await {
                tracing::error!(%server, "could not finish a deploy: {error:?}");
            }
            let mut running = RUNNING.lock();
            next = running.get_mut(&server).and_then(Option::take);
            if next.is_none() {
                running.remove(&server);
            }
        }
    });
}

async fn overview(state: &State, server: uuid::Uuid) -> ApiResponseResult {
    let Some(deploy) = find(state, server).await? else {
        return ApiResponse::new_serialized(Overview { connection: None }).ok();
    };
    let panel = state
        .settings
        .get_as(|settings| settings.app.url.clone())
        .await?;

    ApiResponse::new_serialized(Overview {
        connection: Some(Connection {
            webhook: format!(
                "{}/api/rimetail-deploy/{server}",
                panel.trim_end_matches('/')
            ),
            secret: state.database.decrypt_base64(&deploy.secret).await?.into(),
            repository: deploy.repository,
            branch: deploy.branch,
            has_token: deploy.token.is_some(),
            automatic: deploy.automatic,
            running: RUNNING.lock().contains_key(&server),
            last: deploy.last.map(|last| last.0),
        }),
    })
    .ok()
}

async fn limit(state: &GetState, action: &str, server: uuid::Uuid) -> Result<(), ApiResponse> {
    state
        .cache
        .ratelimit(
            format!("client/servers/rimetail-deploy/{action}"),
            20,
            600,
            server.to_string(),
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
    authorize(&permissions, &user, &server, "startup.update")?;

    overview(&state, server.uuid).await
}

#[utoipa::path(put, path = "/", request_body = inline(Payload), responses(
    (status = OK, body = inline(Overview)),
    (status = BAD_REQUEST, body = ApiError),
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
    permissions.has_server_permission("files.update")?;
    limit(&state, "write", server.uuid).await?;
    let Some(repository) = read_repository(&data.repository) else {
        return refuse(
            "use a GitHub repository such as owner/name",
            StatusCode::BAD_REQUEST,
        );
    };
    let branch = data.branch.trim();
    if !is_branch(branch) {
        return refuse("this branch name is not valid", StatusCode::BAD_REQUEST);
    }
    let token = data.token.as_deref().map(str::trim);
    if token.is_some_and(|token| {
        token.len() > MAX_TOKEN_LENGTH || !token.bytes().all(|byte| byte.is_ascii_graphic())
    }) {
        return refuse("this token is not valid", StatusCode::BAD_REQUEST);
    }

    let new_token = match token {
        Some(token) if !token.is_empty() => {
            Some(state.database.encrypt_base64(token.to_owned()).await?)
        }
        _ => None,
    };
    let secret = state
        .database
        .encrypt_base64(hex::encode(rand::random::<[u8; 32]>()))
        .await?;
    sqlx::query(
        r#"
        INSERT INTO rimetail_deploys (server_uuid, repository, branch, token, secret, automatic)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (server_uuid) DO UPDATE SET
            repository = $2,
            branch = $3,
            token = CASE WHEN $7 THEN rimetail_deploys.token ELSE $4 END,
            automatic = $6
        "#,
    )
    .bind(server.uuid)
    .bind(&repository)
    .bind(branch)
    .bind(new_token.as_deref())
    .bind(secret.as_str())
    .bind(data.automatic)
    .bind(token.is_none())
    .execute(state.database.write())
    .await?;
    activity_logger
        .log(
            "server:deploy.update",
            serde_json::json!({ "repository": repository, "branch": branch }),
        )
        .await;

    overview(&state, server.uuid).await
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
    authorize(&permissions, &user, &server, "startup.update")?;

    sqlx::query("DELETE FROM rimetail_deploys WHERE server_uuid = $1")
        .bind(server.uuid)
        .execute(state.database.write())
        .await?;
    activity_logger
        .log("server:deploy.delete", serde_json::json!({}))
        .await;

    overview(&state, server.uuid).await
}

#[utoipa::path(post, path = "/run", responses(
    (status = OK, body = inline(Overview)),
    (status = EXPECTATION_FAILED, body = ApiError),
), params(("server" = uuid::Uuid, description = "The server ID")))]
async fn run_now(
    state: GetState,
    permissions: GetPermissionManager,
    user: GetUser,
    server: GetServer,
) -> ApiResponseResult {
    authorize(&permissions, &user, &server, "files.update")?;
    permissions.has_server_permission("control.restart")?;
    limit(&state, "run", server.uuid).await?;
    if find(&state, server.uuid).await?.is_none() {
        return refuse("connect a repository first", StatusCode::EXPECTATION_FAILED);
    }
    begin(
        &state,
        server.uuid,
        Request {
            commit: None,
            user: Some(user.uuid),
        },
    );

    overview(&state, server.uuid).await
}

async fn receive(
    state: GetState,
    Path(server): Path<uuid::Uuid>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResponseResult {
    let read = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
    };
    let unknown = || refuse("unknown webhook or wrong secret", StatusCode::UNAUTHORIZED);
    let Some(deploy) = find(&state, server).await? else {
        return unknown();
    };
    let secret = state.database.decrypt_base64(&deploy.secret).await?;
    if !is_signed(&secret, &body, read("x-hub-signature-256")) {
        return unknown();
    }
    if read("x-github-event") != "push" || !deploy.automatic {
        return ApiResponse::new_serialized(Received { started: false }).ok();
    }
    let Ok(push) = serde_json::from_slice::<Push>(&body) else {
        return refuse(
            "set the content type of the webhook to application/json",
            StatusCode::BAD_REQUEST,
        );
    };
    let is_wanted = !push.deleted
        && push.reference.strip_prefix("refs/heads/") == Some(deploy.branch.as_str())
        && push
            .repository
            .full_name
            .eq_ignore_ascii_case(&deploy.repository)
        && is_commit(&push.after);
    if is_wanted {
        limit(&state, "push", server).await?;
        begin(
            &state,
            server,
            Request {
                commit: Some(push.after),
                user: None,
            },
        );
    }

    ApiResponse::new_serialized(Received { started: is_wanted }).ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show, update, remove))
        .routes(routes!(run_now))
        .with_state(state.clone())
}

pub fn public_router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .route(
            "/{server}",
            axum::routing::post(receive).layer(DefaultBodyLimit::max(MAX_WEBHOOK_BYTES)),
        )
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    fn pack(entries: &[(&str, tar::EntryType, &str)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (path, kind, content) in entries {
            let mut header = tar::Header::new_ustar();
            header.as_mut_bytes()[..path.len()].copy_from_slice(path.as_bytes());
            header.set_entry_type(*kind);
            header.set_size(content.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append(&header, content.as_bytes()).unwrap();
        }

        builder.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn nodes_without_crash_settings_are_understood() {
        let egg = serde_json::json!({ "id": uuid::Uuid::nil(), "file_denylist": [] });
        let egg: wings_api::ServerConfigurationEgg = serde_json::from_value(egg).unwrap();
        assert_eq!(egg.crash_detection.enabled, None);
    }

    #[test]
    fn repositories_are_unpacked_without_their_top_folder() {
        let comment = format!("52 comment={COMMIT}\n");
        let archive = pack(&[
            ("pax_global_header", tar::EntryType::XGlobalHeader, &comment),
            ("bot-main/", tar::EntryType::Directory, ""),
            ("bot-main/index.js", tar::EntryType::Regular, "start()"),
            ("bot-main/src/a/b.js", tar::EntryType::Regular, "b"),
            ("bot-main/.git/config", tar::EntryType::Regular, "bad"),
            ("bot-main/../../evil", tar::EntryType::Regular, "bad"),
            ("bot-main/link", tar::EntryType::Symlink, ""),
        ]);
        let unpacked = unpack(&archive).unwrap();

        assert_eq!(unpacked.commit.as_deref(), Some(COMMIT));
        assert_eq!(
            unpacked.files,
            [
                ("index.js".into(), b"start()".to_vec()),
                ("src/a/b.js".into(), b"b".to_vec()),
            ]
        );
        assert_eq!(folders_of(&unpacked.files), ["/src", "/src/a"]);
    }

    #[test]
    fn only_correct_signatures_are_accepted() {
        let signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
        let secret = "It's a Secret to Everybody";
        assert!(is_signed(secret, b"Hello, World!", signature));
        assert!(!is_signed(secret, b"Hello, World?", signature));
        assert!(!is_signed("other", b"Hello, World!", signature));
        assert!(!is_signed(secret, b"Hello, World!", ""));
        assert!(!is_signed(secret, b"Hello, World!", "sha256="));
    }

    #[test]
    fn repositories_and_branches_are_checked() {
        for good in [
            "fox/bot",
            "https://github.com/fox/bot",
            " https://www.github.com/fox/bot.git ",
            "github.com/fox/bot/",
        ] {
            assert_eq!(read_repository(good).as_deref(), Some("fox/bot"), "{good}");
        }
        for bad in [
            "",
            "fox",
            "fox/..",
            "fox/bot/tree/main",
            "https://gitlab.com/fox/bot",
            "fox/bot?x=1",
        ] {
            assert_eq!(read_repository(bad), None, "{bad}");
        }
        assert!(is_branch("main") && is_branch("feature/new-1.0"));
        for bad in ["", "/main", "a//b", "../main", "a..b", "-x", "a b", "a?b"] {
            assert!(!is_branch(bad), "{bad}");
        }
    }
}

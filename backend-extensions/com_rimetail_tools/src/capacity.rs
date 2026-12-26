use futures_util::StreamExt;
use serde::Serialize;
use shared::{
    ApiError, GetState, State,
    models::{ByUuid, node::Node, user::GetPermissionManager},
    response::{ApiResponse, ApiResponseResult},
};
use std::time::Duration;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

const BYTES_PER_MIB: u64 = 1024 * 1024;
const NODE_TIMEOUT: Duration = Duration::from_secs(8);
const NODES_AT_ONCE: usize = 8;

#[derive(ToSchema, Serialize)]
struct Usage {
    servers_memory: u64,
    servers_disk: u64,
    machine_memory: u64,
    machine_memory_total: u64,
    machine_disk: u64,
    machine_disk_total: u64,
}

#[derive(ToSchema, Serialize)]
struct NodeCapacity {
    uuid: uuid::Uuid,
    name: String,
    for_sale: bool,
    servers: i64,
    memory: i64,
    disk: i64,
    memory_sold: i64,
    disk_sold: i64,
    #[schema(inline)]
    usage: Option<Usage>,
}

#[derive(ToSchema, Serialize)]
struct Capacity {
    #[schema(inline)]
    nodes: Vec<NodeCapacity>,
}

#[derive(sqlx::FromRow)]
struct Sold {
    uuid: uuid::Uuid,
    name: String,
    for_sale: bool,
    servers: i64,
    memory: i64,
    disk: i64,
    memory_sold: i64,
    disk_sold: i64,
}

async fn measure(state: &State, node: uuid::Uuid) -> Result<Usage, anyhow::Error> {
    let node = Node::by_uuid_cached(&state.database, node).await?;
    let client = node.api_client(&state.database).await?;
    let (servers, system) =
        tokio::try_join!(node.fetch_server_resources(&state.database), async {
            Ok(client.get_system_stats().await?)
        })?;

    Ok(Usage {
        servers_memory: servers
            .values()
            .map(|server| server.memory_bytes)
            .sum::<u64>()
            / BYTES_PER_MIB,
        servers_disk: servers
            .values()
            .map(|server| server.disk_bytes)
            .sum::<u64>()
            / BYTES_PER_MIB,
        machine_memory: system.stats.memory.used / BYTES_PER_MIB,
        machine_memory_total: system.stats.memory.total / BYTES_PER_MIB,
        machine_disk: system.stats.disk.used / BYTES_PER_MIB,
        machine_disk_total: system.stats.disk.total / BYTES_PER_MIB,
    })
}

async fn describe(state: &State, sold: Sold) -> NodeCapacity {
    let usage = match tokio::time::timeout(NODE_TIMEOUT, measure(state, sold.uuid)).await {
        Ok(Ok(usage)) => Some(usage),
        Ok(Err(error)) => {
            tracing::warn!(node = %sold.uuid, "could not measure a node: {error:?}");
            None
        }
        Err(_) => None,
    };

    NodeCapacity {
        uuid: sold.uuid,
        name: sold.name,
        for_sale: sold.for_sale,
        servers: sold.servers,
        memory: sold.memory,
        disk: sold.disk,
        memory_sold: sold.memory_sold,
        disk_sold: sold.disk_sold,
        usage,
    }
}

#[utoipa::path(get, path = "/", responses(
    (status = OK, body = inline(Capacity)),
    (status = UNAUTHORIZED, body = ApiError),
))]
async fn show(state: GetState, permissions: GetPermissionManager) -> ApiResponseResult {
    permissions.has_admin_permission("nodes.read")?;

    let sold: Vec<Sold> = sqlx::query_as(
        r#"
        SELECT
            nodes.uuid,
            nodes.name::text AS name,
            nodes.deployment_enabled AND NOT nodes.maintenance_enabled AS for_sale,
            COUNT(servers.uuid) AS servers,
            nodes.memory,
            nodes.disk,
            COALESCE(SUM(servers.memory + servers.memory_overhead), 0)::int8 AS memory_sold,
            COALESCE(SUM(servers.disk), 0)::int8 AS disk_sold
        FROM nodes
        LEFT JOIN servers ON servers.node_uuid = nodes.uuid
        GROUP BY nodes.uuid
        ORDER BY nodes.name
        "#,
    )
    .fetch_all(state.database.read())
    .await?;
    let nodes = futures_util::stream::iter(sold)
        .map(|sold| describe(&state, sold))
        .buffered(NODES_AT_ONCE)
        .collect()
        .await;

    ApiResponse::new_serialized(Capacity { nodes }).ok()
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(show))
        .with_state(state.clone())
}

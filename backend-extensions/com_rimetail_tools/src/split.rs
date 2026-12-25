use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use shared::{
    State,
    models::{
        ByUuid, CreatableModel, DeletableModel, ListenerPriority, UpdatableModel,
        nest_egg::NestEgg,
        nest_egg_variable::NestEggVariable,
        node_allocation::NodeAllocation,
        server::{
            AdminApiServerLimits, ApiServerBandwidth, CreateServerOptions, DeleteServerOptions,
            Server, UpdateServerOptions,
        },
        server_backup::ServerBackup,
        server_database::ServerDatabase,
        server_database_instance::ServerDatabaseInstance,
    },
    response::DisplayError,
};
use std::{collections::HashMap, time::Duration};
use utoipa::ToSchema;

pub const MAX_PARTS: usize = 5;
pub const MINIMUM_DISK: i64 = 1024;
pub const MINIMUM_CPU: i32 = 25;

const PARENT_LABEL: &str = "rimetail.split.parent";
const PAUSED_LABEL: &str = "rimetail.split.paused";
const MINECRAFT_NEST: &str = "Minecraft";
const EXCLUDED_EGGS: &[&str] = &["FTB Server"];
const FIRST_PORT: u16 = 1024;
const BYTES_PER_MIB: u64 = 1024 * 1024;
const LOCK_SECONDS: u64 = 120;
const LOCK_TIMEOUT_MILLISECONDS: u64 = 5000;
const SYNC_AFTER_DELETE: Duration = Duration::from_secs(15);

#[derive(ToSchema, Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Share {
    pub memory: i64,
    pub disk: i64,
    pub cpu: i32,
    pub databases: i32,
    pub backups: i32,
}

impl Share {
    pub fn of(server: &Server) -> Self {
        Self {
            memory: server.memory,
            disk: server.disk,
            cpu: server.cpu,
            databases: server.database_limit,
            backups: server.backup_limit,
        }
    }

    fn checked_sub(self, other: Self) -> Option<Self> {
        Some(Self {
            memory: self.memory.checked_sub(other.memory)?,
            disk: self.disk.checked_sub(other.disk)?,
            cpu: self.cpu.checked_sub(other.cpu)?,
            databases: self.databases.checked_sub(other.databases)?,
            backups: self.backups.checked_sub(other.backups)?,
        })
    }

    fn is_usable(self, minimum_memory: i64) -> bool {
        self.memory >= minimum_memory
            && self.disk >= MINIMUM_DISK
            && self.cpu >= MINIMUM_CPU
            && self.databases >= 0
            && self.backups >= 0
    }

    fn shrinks_from(self, current: Self) -> bool {
        self.memory < current.memory || self.disk < current.disk || self.cpu < current.cpu
    }
}

fn refuse(message: impl Into<String>) -> anyhow::Error {
    DisplayError::new(message.into())
        .with_status(StatusCode::EXPECTATION_FAILED)
        .into()
}

pub fn minimum_memory(server: &Server) -> i64 {
    if server.nest.name == MINECRAFT_NEST {
        512
    } else {
        128
    }
}

pub fn parent_uuid(server: &Server) -> Option<uuid::Uuid> {
    server.labels.get(PARENT_LABEL)?.parse().ok()
}

async fn part_uuids(state: &State, parent: uuid::Uuid) -> Result<Vec<uuid::Uuid>, anyhow::Error> {
    Ok(
        sqlx::query_scalar(
            "SELECT uuid FROM servers WHERE labels->>$1 = $2 ORDER BY created, uuid",
        )
        .bind(PARENT_LABEL)
        .bind(parent.to_string())
        .fetch_all(state.database.write())
        .await?,
    )
}

pub async fn parts(state: &State, parent: uuid::Uuid) -> Result<Vec<Server>, anyhow::Error> {
    let mut servers = Vec::new();
    for uuid in part_uuids(state, parent).await? {
        servers.extend(Server::by_uuid_optional(&state.database, uuid).await?);
    }

    Ok(servers)
}

fn default_variables(
    variables: &[NestEggVariable],
) -> Option<HashMap<uuid::Uuid, compact_str::CompactString>> {
    let values = variables
        .iter()
        .map(|variable| {
            (
                variable.env_variable.as_str(),
                (
                    variable.rules.as_slice(),
                    variable.default_value.as_deref().unwrap_or_default(),
                ),
            )
        })
        .collect();
    let validator = rule_validator::Validator::new(values).ok()?;
    validator.validate().ok()?;

    Some(
        variables
            .iter()
            .filter(|variable| !validator.is_excluded(&variable.env_variable))
            .map(|variable| {
                (
                    variable.uuid,
                    variable.default_value.clone().unwrap_or_default().into(),
                )
            })
            .collect(),
    )
}

pub fn is_part(server: &Server) -> bool {
    parent_uuid(server).is_some()
}

pub async fn available_eggs(state: &State, server: &Server) -> Result<Vec<NestEgg>, anyhow::Error> {
    let mut eggs = Vec::new();
    for egg in NestEgg::all_by_nest_uuid(&state.database, server.nest.uuid).await? {
        if EXCLUDED_EGGS.contains(&egg.name.as_str())
            || egg.docker_images.is_empty()
            || egg.startup_commands.is_empty()
        {
            continue;
        }
        let variables = NestEggVariable::all_by_egg_uuid(&state.database, egg.uuid).await?;
        if default_variables(&variables).is_some() {
            eggs.push(egg);
        }
    }
    eggs.sort_by(|left, right| left.name.cmp(&right.name));

    Ok(eggs)
}

async fn ensure_fits(state: &State, server: &Server, target: Share) -> Result<(), anyhow::Error> {
    let current = Share::of(server);

    if target.databases < current.databases {
        let used = ServerDatabase::count_by_server_uuid(&state.database, server.uuid).await?
            + ServerDatabaseInstance::count_by_server_uuid(&state.database, server.uuid).await?;
        if used > i64::from(target.databases) {
            return Err(refuse(format!(
                "{} already uses {used} databases",
                server.name
            )));
        }
    }
    if target.backups < current.backups {
        let used = ServerBackup::count_by_server_uuid(&state.database, server.uuid).await?;
        if used > i64::from(target.backups) {
            return Err(refuse(format!(
                "{} already has {used} backups",
                server.name
            )));
        }
    }
    if !target.shrinks_from(current) {
        return Ok(());
    }

    let live = server
        .node
        .fetch_cached(&state.database)
        .await?
        .api_client(&state.database)
        .await?
        .get_servers_server(server.uuid)
        .await
        .map_err(|error| {
            tracing::error!(server = %server.uuid, "could not read a server before splitting: {error:?}");
            refuse("the node does not answer right now, try again later")
        })?;
    if !matches!(live.state, wings_api::ServerState::Offline) {
        return Err(refuse(format!("stop {} first", server.name)));
    }
    if live.utilization.disk_bytes > target.disk.unsigned_abs() * BYTES_PER_MIB {
        return Err(refuse(format!(
            "{} uses more storage than you want to leave it",
            server.name
        )));
    }

    Ok(())
}

async fn write_share(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    server: uuid::Uuid,
    expected: Share,
    target: Share,
) -> Result<(), anyhow::Error> {
    let changed = sqlx::query(
        r#"
        UPDATE servers
        SET memory = $2, disk = $3, cpu = $4, database_limit = $5, backup_limit = $6
        WHERE uuid = $1
            AND memory = $7 AND disk = $8 AND cpu = $9
            AND database_limit = $10 AND backup_limit = $11
        "#,
    )
    .bind(server)
    .bind(target.memory)
    .bind(target.disk)
    .bind(target.cpu)
    .bind(target.databases)
    .bind(target.backups)
    .bind(expected.memory)
    .bind(expected.disk)
    .bind(expected.cpu)
    .bind(expected.databases)
    .bind(expected.backups)
    .execute(&mut **transaction)
    .await?
    .rows_affected();
    if changed != 1 {
        return Err(refuse("the plan changed in the meantime, try again"));
    }

    Ok(())
}

async fn give_back<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    parent: uuid::Uuid,
    share: Share,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        UPDATE servers
        SET memory = CASE WHEN memory = 0 THEN 0 ELSE memory + $2 END,
            disk = CASE WHEN disk = 0 THEN 0 ELSE disk + $3 END,
            cpu = CASE WHEN cpu = 0 THEN 0 ELSE cpu + $4 END,
            database_limit = database_limit + $5,
            backup_limit = backup_limit + $6
        WHERE uuid = $1
        "#,
    )
    .bind(parent)
    .bind(share.memory)
    .bind(share.disk)
    .bind(share.cpu)
    .bind(share.databases)
    .bind(share.backups)
    .execute(executor)
    .await?;

    Ok(())
}

async fn refresh(state: &State, server: uuid::Uuid) {
    Server::invalidate_cached(&state.database, server).await;
    let result = match Server::by_uuid_optional(&state.database, server).await {
        Ok(Some(server)) => server.sync(state).await,
        Ok(None) => return,
        Err(error) => Err(error.into()),
    };
    if let Err(error) = result {
        tracing::error!(%server, "could not send new limits to the node: {error:?}");
    }
}

async fn lock(
    state: &State,
    parent: uuid::Uuid,
) -> Result<shared::cache::CacheLock, anyhow::Error> {
    state
        .cache
        .lock(
            format!("rimetail::split::{parent}"),
            Some(LOCK_SECONDS),
            Some(LOCK_TIMEOUT_MILLISECONDS),
        )
        .await
}

async fn load_part(
    state: &State,
    parent: uuid::Uuid,
    part: uuid::Uuid,
) -> Result<Server, anyhow::Error> {
    Server::by_uuid_optional(&state.database, part)
        .await?
        .filter(|server| parent_uuid(server) == Some(parent))
        .ok_or_else(|| {
            DisplayError::new("this server is not part of your split")
                .with_status(StatusCode::NOT_FOUND)
                .into()
        })
}

pub async fn create(
    state: State,
    parent: uuid::Uuid,
    name: compact_str::CompactString,
    egg: uuid::Uuid,
    share: Share,
) -> Result<Server, anyhow::Error> {
    let _lock = lock(&state, parent).await?;
    let parent = Server::by_uuid(&state.database, parent).await?;

    if parent_uuid(&parent).is_some() {
        return Err(refuse("this server is already part of a split"));
    }
    if part_uuids(&state, parent.uuid).await?.len() >= MAX_PARTS {
        return Err(refuse(format!(
            "a plan can have up to {MAX_PARTS} extra servers"
        )));
    }

    let current = Share::of(&parent);
    let minimum = minimum_memory(&parent);
    let remaining = current
        .checked_sub(share)
        .filter(|remaining| remaining.is_usable(minimum) && share.is_usable(minimum))
        .ok_or_else(|| refuse("your plan does not have enough resources left for this"))?;

    let egg = NestEgg::by_uuid_optional(&state.database, egg)
        .await?
        .filter(|egg| {
            egg.nest.uuid == parent.nest.uuid && !EXCLUDED_EGGS.contains(&egg.name.as_str())
        })
        .ok_or_else(|| refuse("this server type is not available"))?;
    let variables = NestEggVariable::all_by_egg_uuid(&state.database, egg.uuid).await?;
    let (Some(variables), Some(image), Some(startup)) = (
        default_variables(&variables),
        egg.docker_images.values().next().cloned(),
        egg.startup_commands.values().next().cloned(),
    ) else {
        return Err(refuse("this server type is not available"));
    };

    ensure_fits(&state, &parent, remaining).await?;

    let node = parent.node.fetch_cached(&state.database).await?;
    let used = NodeAllocation::used_by_node_any_ip(&state, &node)
        .await
        .map_err(|error| {
            tracing::error!(node = %node.uuid, "could not read used ports: {error:?}");
            refuse("the node does not answer right now, try again later")
        })?;
    let allocation = NodeAllocation::get_random(
        &state.database,
        node.uuid,
        FIRST_PORT,
        u16::MAX,
        1,
        &used,
        None,
    )
    .await
    .ok()
    .and_then(|allocations| allocations.into_iter().next())
    .ok_or_else(|| refuse("there is no free port right now, open a ticket"))?;

    let options = CreateServerOptions {
        node_uuid: node.uuid,
        owner_uuid: parent.owner.uuid,
        egg_uuid: egg.uuid,
        backup_configuration_uuid: parent
            .backup_configuration
            .as_ref()
            .map(|configuration| configuration.uuid),
        allocation_uuid: Some(allocation),
        allocation_uuids: Vec::new(),
        start_on_completion: false,
        skip_installer: false,
        external_id: None,
        name,
        description: None,
        limits: AdminApiServerLimits {
            cpu: share.cpu,
            memory: share.memory,
            memory_overhead: parent.memory_overhead,
            swap: 0,
            disk: share.disk,
            io_weight: parent.io_weight,
            bandwidth: Some(ApiServerBandwidth {
                upload: parent.bandwidth_upload.unsigned_abs(),
                download: parent.bandwidth_download.unsigned_abs(),
            }),
        },
        pinned_cpus: parent.pinned_cpus.clone(),
        startup,
        image,
        labels: [(PARENT_LABEL.into(), parent.uuid.to_string().into())]
            .into_iter()
            .collect(),
        timezone: parent
            .timezone
            .as_ref()
            .and_then(|timezone| timezone.parse().ok()),
        trash: parent.trash,
        hugepages_passthrough_enabled: parent.hugepages_passthrough_enabled,
        kvm_passthrough_enabled: parent.kvm_passthrough_enabled,
        feature_limits: serde_json::from_value(serde_json::json!({
            "allocations": 1,
            "databases": share.databases,
            "backups": share.backups,
            "schedules": parent.schedule_limit,
        }))?,
        variables,
    };

    let mut transaction = state.database.write().begin().await?;
    write_share(&mut transaction, parent.uuid, current, remaining).await?;
    transaction.commit().await?;

    let created = Server::create(&state, options).await;
    if created.is_err() {
        give_back(state.database.write(), parent.uuid, share).await?;
    }
    refresh(&state, parent.uuid).await;

    Ok(created?)
}

pub async fn resize(
    state: State,
    parent: uuid::Uuid,
    part: uuid::Uuid,
    share: Share,
) -> Result<(), anyhow::Error> {
    let _lock = lock(&state, parent).await?;
    let parent = Server::by_uuid(&state.database, parent).await?;
    let part = load_part(&state, parent.uuid, part).await?;

    let parent_share = Share::of(&parent);
    let part_share = Share::of(&part);
    let minimum = minimum_memory(&parent);
    let remaining = share
        .checked_sub(part_share)
        .and_then(|difference| parent_share.checked_sub(difference))
        .filter(|remaining| remaining.is_usable(minimum) && share.is_usable(minimum))
        .ok_or_else(|| refuse("your plan does not have enough resources left for this"))?;

    ensure_fits(&state, &parent, remaining).await?;
    ensure_fits(&state, &part, share).await?;

    let mut transaction = state.database.write().begin().await?;
    write_share(&mut transaction, parent.uuid, parent_share, remaining).await?;
    write_share(&mut transaction, part.uuid, part_share, share).await?;
    transaction.commit().await?;

    refresh(&state, parent.uuid).await;
    refresh(&state, part.uuid).await;

    Ok(())
}

async fn delete_part(state: &State, part: &Server, force: bool) -> Result<(), anyhow::Error> {
    let backups = ServerBackup::all_by_server_uuid(&state.database, part.uuid).await?;
    part.delete(state, DeleteServerOptions { force }).await?;

    for backup in backups {
        let backup_uuid = backup.uuid;
        if let Err(error) = backup.delete(state, Default::default()).await {
            tracing::error!(server = %part.uuid, backup = %backup_uuid, "could not delete a backup of a split server: {error:?}");
        }
    }

    Ok(())
}

fn share_of_new_plan(total: Share, parts: Share, minimum_memory: i64) -> Option<Share> {
    let remaining = total.checked_sub(parts)?;
    let share = Share {
        memory: if total.memory == 0 {
            0
        } else {
            remaining.memory
        },
        disk: if total.disk == 0 { 0 } else { remaining.disk },
        cpu: if total.cpu == 0 { 0 } else { remaining.cpu },
        ..remaining
    };
    let usable = (total.memory == 0 || share.memory >= minimum_memory)
        && (total.disk == 0 || share.disk >= MINIMUM_DISK)
        && (total.cpu == 0 || share.cpu >= MINIMUM_CPU)
        && share.databases >= 0
        && share.backups >= 0;

    usable.then_some(share)
}

async fn keep_parts_inside_new_plan(
    server: &Server,
    options: &mut UpdateServerOptions,
    state: &State,
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
) -> Result<(), anyhow::Error> {
    let is_plan_change = options.name.is_none()
        && (options.limits.is_some() || options.feature_limits.is_some())
        && parent_uuid(server).is_none();
    if !is_plan_change {
        return Ok(());
    }

    let _lock = lock(state, server.uuid).await?;
    let (memory, disk, cpu, databases, backups): (i64, i64, i32, i32, i32) =
        sqlx::query_as("SELECT memory, disk, cpu, database_limit, backup_limit FROM servers WHERE uuid = $1 FOR UPDATE")
            .bind(server.uuid)
            .fetch_one(&mut **transaction)
            .await?;
    let current = Share {
        memory,
        disk,
        cpu,
        databases,
        backups,
    };
    let (count, memory, disk, cpu, databases, backups): (i64, i64, i64, i32, i32, i32) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                COALESCE(SUM(memory), 0)::bigint,
                COALESCE(SUM(disk), 0)::bigint,
                COALESCE(SUM(cpu), 0)::int,
                COALESCE(SUM(database_limit), 0)::int,
                COALESCE(SUM(backup_limit), 0)::int
            FROM servers
            WHERE labels->>$1 = $2
            "#,
        )
        .bind(PARENT_LABEL)
        .bind(server.uuid.to_string())
        .fetch_one(&mut **transaction)
        .await?;
    if count == 0 {
        return Ok(());
    }

    let parts = Share {
        memory,
        disk,
        cpu,
        databases,
        backups,
    };
    let mut total = Share {
        memory: current.memory + parts.memory,
        disk: current.disk + parts.disk,
        cpu: current.cpu + parts.cpu,
        databases: current.databases + parts.databases,
        backups: current.backups + parts.backups,
    };
    if let Some(limits) = &options.limits {
        total.memory = limits.memory;
        total.disk = limits.disk;
        total.cpu = limits.cpu;
    }
    if let Some(limits) = &options.feature_limits {
        total.databases = limits.databases;
        total.backups = limits.backups;
    }

    let share = share_of_new_plan(total, parts, minimum_memory(server)).ok_or_else(|| {
        refuse(
            "the extra servers of this split do not fit in the new plan, make them smaller first",
        )
    })?;
    if let Some(limits) = &mut options.limits {
        limits.memory = share.memory;
        limits.disk = share.disk;
        limits.cpu = share.cpu;
    }
    if let Some(limits) = &mut options.feature_limits {
        limits.databases = share.databases;
        limits.backups = share.backups;
    }

    Ok(())
}

pub async fn remove(
    state: State,
    parent: uuid::Uuid,
    part: uuid::Uuid,
) -> Result<compact_str::CompactString, anyhow::Error> {
    let _lock = lock(&state, parent).await?;
    let part = load_part(&state, parent, part).await?;
    if part.suspended {
        return Err(refuse("this server is suspended"));
    }

    delete_part(&state, &part, false).await?;
    refresh(&state, parent).await;

    Ok(part.name)
}

pub fn register_handlers() {
    Server::register_update_handler(
        ListenerPriority::Normal,
        |server, options, _query_builder, state, transaction| {
            Box::pin(async move {
                keep_parts_inside_new_plan(server, options, state, transaction).await?;

                Ok(())
            })
        },
    );
    Server::register_delete_handler(
        ListenerPriority::Normal,
        |server, options, state, transaction| {
            Box::pin(async move {
                if parent_uuid(server).is_none() {
                    let _lock = lock(state, server.uuid).await?;
                    for part in parts(state, server.uuid).await? {
                        delete_part(state, &part, options.force).await?;
                    }
                }

                let Some(parent) = parent_uuid(server) else {
                    return Ok(());
                };
                let row: Option<(i64, i64, i32, i32, i32)> = sqlx::query_as(
                    r#"
                    SELECT memory, disk, cpu, database_limit, backup_limit
                    FROM servers
                    WHERE uuid = $1
                    FOR UPDATE
                    "#,
                )
                .bind(server.uuid)
                .fetch_optional(&mut **transaction)
                .await?;
                let Some((memory, disk, cpu, databases, backups)) = row else {
                    return Ok(());
                };
                let share = Share {
                    memory,
                    disk,
                    cpu,
                    databases,
                    backups,
                };
                give_back(&mut **transaction, parent, share).await?;

                let state = state.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(SYNC_AFTER_DELETE).await;
                    refresh(&state, parent).await;
                });

                Ok(())
            })
        },
    );
}

pub async fn follow_parents(state: &State) -> Result<(), anyhow::Error> {
    let outdated: Vec<(uuid::Uuid, bool, uuid::Uuid)> = sqlx::query_as(
        r#"
        SELECT part.uuid, parent.suspended, parent.owner_uuid
        FROM servers part
        JOIN servers parent ON parent.uuid::text = part.labels->>$1
        WHERE part.owner_uuid <> parent.owner_uuid
            OR (parent.suspended AND NOT part.suspended)
            OR (NOT parent.suspended AND part.suspended AND part.labels->>$2 IS NOT NULL)
        "#,
    )
    .bind(PARENT_LABEL)
    .bind(PAUSED_LABEL)
    .fetch_all(state.database.write())
    .await?;

    for (uuid, parent_suspended, owner) in outdated {
        let Some(mut part) = Server::by_uuid_optional(&state.database, uuid).await? else {
            continue;
        };
        let mut labels = part.labels.clone();
        let suspended = if parent_suspended && !part.suspended {
            labels.insert(PAUSED_LABEL.into(), "true".into());
            Some(true)
        } else if !parent_suspended && labels.shift_remove(PAUSED_LABEL).is_some() {
            Some(false)
        } else {
            None
        };
        let options = UpdateServerOptions {
            owner_uuid: (part.owner.uuid != owner).then_some(owner),
            suspended,
            labels: Some(labels),
            ..Default::default()
        };
        if let Err(error) = part.update(state, options).await {
            tracing::error!(server = %uuid, "could not update a split server: {error:?}");
            continue;
        }
        refresh(state, uuid).await;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Share, share_of_new_plan};

    const PLAN: Share = Share {
        memory: 4096,
        disk: 20480,
        cpu: 200,
        databases: 2,
        backups: 3,
    };

    #[test]
    fn a_part_leaves_the_rest_to_the_plan() {
        let part = Share {
            memory: 1024,
            disk: 5120,
            cpu: 50,
            databases: 1,
            backups: 1,
        };
        let remaining = PLAN.checked_sub(part).unwrap();

        assert!(remaining.is_usable(512));
        assert!(remaining.shrinks_from(PLAN));
        assert_eq!(remaining.memory + part.memory, PLAN.memory);
    }

    #[test]
    fn a_new_plan_keeps_what_the_parts_already_use() {
        let half = Share {
            memory: 2048,
            disk: 10240,
            cpu: 100,
            databases: 1,
            backups: 1,
        };
        let bigger = Share {
            memory: 8192,
            ..PLAN
        };

        assert_eq!(
            share_of_new_plan(bigger, half, 512).unwrap().memory,
            8192 - 2048
        );
        assert!(share_of_new_plan(half, half, 512).is_none());
        assert_eq!(
            share_of_new_plan(Share { memory: 0, ..PLAN }, half, 512)
                .unwrap()
                .memory,
            0
        );
    }

    #[test]
    fn zero_negative_and_oversized_shares_are_refused() {
        for memory in [0, -1024, i64::MIN, 511] {
            assert!(!Share { memory, ..PLAN }.is_usable(512));
        }
        assert!(!Share { cpu: 0, ..PLAN }.is_usable(512));
        assert!(!Share { disk: 0, ..PLAN }.is_usable(512));
        assert!(
            !Share {
                backups: -1,
                ..PLAN
            }
            .is_usable(512)
        );
        assert!(!PLAN.checked_sub(PLAN).unwrap().is_usable(512));
        assert!(
            PLAN.checked_sub(Share {
                memory: i64::MIN,
                ..PLAN
            })
            .is_none()
        );
    }
}

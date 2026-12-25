use super::{
    local::Local,
    paths::{Filters, is_name, join},
    pump::Meter,
    remote::{Endpoint, Entry, Remote, is_missing},
};
use serde::{Deserialize, Serialize};
use shared::{State, models::server::Server};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, LazyLock, atomic::Ordering},
};
use tokio::{
    io::AsyncWriteExt,
    sync::{OwnedSemaphorePermit, Semaphore},
};
use utoipa::ToSchema;

const MAX_JOBS: usize = 4;
const MAX_JOBS_PER_OWNER: usize = 2;
const CONNECTIONS: usize = 4;
const MAX_FILES: usize = 100_000;
const MAX_PATH_BYTES: usize = 4096;
const MAX_FAILURES: u64 = 500;
const KEPT_PROBLEMS: usize = 100;
const KEPT_HISTORY: usize = 10;
const HISTORY_SECONDS: u64 = 30 * 24 * 60 * 60;
const PIPE_BYTES: usize = 256 * 1024;
const BYTES_PER_MIB: u64 = 1024 * 1024;
const PART_SUFFIX: &str = ".rimetail-part";

static JOBS: LazyLock<parking_lot::Mutex<HashMap<uuid::Uuid, Arc<Job>>>> =
    LazyLock::new(Default::default);
static SLOTS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(MAX_JOBS)));

#[derive(ToSchema, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Import,
    Export,
}

#[derive(ToSchema, Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Scanning,
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct Problem {
    path: String,
    reason: String,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct Snapshot {
    id: uuid::Uuid,
    #[schema(inline)]
    direction: Direction,
    #[schema(inline)]
    status: Status,
    remote: String,
    source: String,
    target: String,
    files_total: u64,
    files_done: u64,
    files_failed: u64,
    files_skipped: u64,
    bytes_total: u64,
    bytes_done: u64,
    current: Option<String>,
    error: Option<String>,
    #[schema(inline)]
    problems: Vec<Problem>,
    started: i64,
    finished: Option<i64>,
}

pub struct Plan {
    pub direction: Direction,
    pub endpoint: Endpoint,
    pub source: String,
    pub target: String,
    pub selection: Vec<String>,
    pub overwrite: bool,
    pub filters: Filters,
}

pub struct Job {
    owner: uuid::Uuid,
    snapshot: parking_lot::Mutex<Snapshot>,
    meter: Meter,
}

struct Item {
    path: String,
    size: u64,
    replaces: bool,
}

struct Folder {
    path: String,
    exists: bool,
    included: bool,
}

struct Work {
    state: State,
    plan: Plan,
    local: Local,
    job: Arc<Job>,
    queue: parking_lot::Mutex<VecDeque<Item>>,
}

impl Job {
    fn new(plan: &Plan, owner: uuid::Uuid) -> Self {
        Self {
            owner,
            snapshot: parking_lot::Mutex::new(Snapshot {
                id: uuid::Uuid::new_v4(),
                direction: plan.direction,
                status: Status::Scanning,
                remote: plan.endpoint.label(),
                source: plan.source.clone(),
                target: plan.target.clone(),
                files_total: 0,
                files_done: 0,
                files_failed: 0,
                files_skipped: 0,
                bytes_total: 0,
                bytes_done: 0,
                current: None,
                error: None,
                problems: Vec::new(),
                started: chrono::Utc::now().timestamp(),
                finished: None,
            }),
            meter: Meter::default(),
        }
    }

    fn snapshot(&self) -> Snapshot {
        let mut snapshot = self.snapshot.lock().clone();
        snapshot.bytes_done = self
            .meter
            .bytes
            .load(Ordering::Relaxed)
            .min(snapshot.bytes_total);

        snapshot
    }

    fn is_cancelled(&self) -> bool {
        self.meter.cancelled.is_cancelled()
    }

    fn skip(&self, path: String, reason: &str) {
        let mut snapshot = self.snapshot.lock();
        snapshot.files_total += 1;
        snapshot.files_skipped += 1;
        snapshot.note(path, reason.to_owned());
    }

    fn fail(&self, path: String, error: &anyhow::Error) {
        let mut snapshot = self.snapshot.lock();
        snapshot.files_failed += 1;
        snapshot.note(path, readable(error));
    }
}

impl Snapshot {
    fn note(&mut self, path: String, reason: String) {
        if self.problems.len() < KEPT_PROBLEMS {
            self.problems.push(Problem { path, reason });
        }
    }
}

fn readable(error: &anyhow::Error) -> String {
    error.to_string().chars().take(200).collect()
}

fn history_key(server: uuid::Uuid) -> String {
    format!("rimetail::transfers::{server}")
}

pub fn current(server: uuid::Uuid) -> Option<Snapshot> {
    JOBS.lock().get(&server).map(|job| job.snapshot())
}

pub async fn history(state: &State, server: uuid::Uuid) -> Vec<Snapshot> {
    match state.cache.get(&history_key(server)).await {
        Ok(history) => history.unwrap_or_default(),
        Err(error) => {
            tracing::warn!("could not read the transfer history: {error:?}");
            Vec::new()
        }
    }
}

pub fn cancel(server: uuid::Uuid) -> bool {
    JOBS.lock()
        .get(&server)
        .inspect(|job| job.meter.cancelled.cancel())
        .is_some()
}

pub async fn start(state: &State, server: &Server, plan: Plan) -> Result<Snapshot, anyhow::Error> {
    let slot = Arc::clone(&SLOTS)
        .try_acquire_owned()
        .map_err(|_| anyhow::anyhow!("many transfers are running right now, try again later"))?;
    let local = Local::new(state, server).await?;
    let job = Arc::new(Job::new(&plan, server.owner.uuid));
    {
        let mut jobs = JOBS.lock();
        if jobs.contains_key(&server.uuid) {
            return Err(anyhow::anyhow!(
                "this server already has a transfer running"
            ));
        }
        let running = jobs
            .values()
            .filter(|running| running.owner == job.owner)
            .count();
        if running >= MAX_JOBS_PER_OWNER {
            return Err(anyhow::anyhow!(
                "{MAX_JOBS_PER_OWNER} of your servers already have a transfer running"
            ));
        }
        jobs.insert(server.uuid, Arc::clone(&job));
    }
    let snapshot = job.snapshot();
    let work = Arc::new(Work {
        state: state.clone(),
        plan,
        local,
        job,
        queue: parking_lot::Mutex::default(),
    });
    tokio::spawn(supervise(work, server.uuid, server.disk, slot));

    Ok(snapshot)
}

async fn supervise(work: Arc<Work>, server: uuid::Uuid, disk: i64, _slot: OwnedSemaphorePermit) {
    let running = tokio::spawn(run(Arc::clone(&work), disk));
    let result = running
        .await
        .unwrap_or_else(|_| Err(anyhow::anyhow!("the transfer stopped unexpectedly")));

    let finished = {
        let mut snapshot = work.job.snapshot.lock();
        snapshot.current = None;
        snapshot.finished = Some(chrono::Utc::now().timestamp());
        snapshot.status = match &result {
            _ if work.job.is_cancelled() => Status::Cancelled,
            Ok(()) => Status::Done,
            Err(error) => {
                snapshot.error = Some(readable(error));
                Status::Failed
            }
        };
        drop(snapshot);
        work.job.snapshot()
    };

    let mut entries = history(&work.state, server).await;
    entries.insert(0, finished);
    entries.truncate(KEPT_HISTORY);
    if let Err(error) = work
        .state
        .cache
        .set(&history_key(server), HISTORY_SECONDS, &entries)
        .await
    {
        tracing::warn!("could not save the transfer history: {error:?}");
    }
    JOBS.lock().remove(&server);
}

async fn run(work: Arc<Work>, disk: i64) -> Result<(), anyhow::Error> {
    let mut remote = Remote::connect(&work.state.env, &work.plan.endpoint).await?;
    let folders = scan(&work, &mut remote).await?;
    if work.job.is_cancelled() {
        return Ok(());
    }

    let (total, bytes) = {
        let mut snapshot = work.job.snapshot.lock();
        snapshot.status = Status::Running;
        (snapshot.files_total, snapshot.bytes_total)
    };
    if work.plan.direction == Direction::Import && disk > 0 && bytes > disk as u64 * BYTES_PER_MIB {
        return Err(anyhow::anyhow!(
            "the files need {} MiB, but this server has {disk} MiB of storage",
            bytes / BYTES_PER_MIB
        ));
    }
    if total == 0 && folders.is_empty() {
        return Err(anyhow::anyhow!("there is nothing to copy in this folder"));
    }

    for folder in &folders {
        if work.job.is_cancelled() {
            return Ok(());
        }
        let path = join(&work.plan.target, folder);
        let created = match work.plan.direction {
            Direction::Import => work.local.make_directory(&path).await,
            Direction::Export => remote.make_directory(&path).await,
        };
        if let Err(error) = created {
            tracing::debug!("could not create a folder during a transfer: {error:?}");
        }
    }

    let mut workers = tokio::task::JoinSet::new();
    workers.spawn(move_files(Arc::clone(&work), Some(remote)));
    for _ in 1..CONNECTIONS.min(work.queue.lock().len()) {
        workers.spawn(move_files(Arc::clone(&work), None));
    }
    let mut lost = None;
    while let Some(result) = workers.join_next().await {
        if let Err(error) = result? {
            lost = Some(error);
        }
    }
    let is_unfinished = !work.queue.lock().is_empty();
    match lost {
        Some(error) if is_unfinished && !work.job.is_cancelled() => Err(error),
        _ => Ok(()),
    }
}

async fn list_target(
    work: &Work,
    remote: &mut Remote,
    path: &str,
) -> Result<HashMap<String, bool>, anyhow::Error> {
    let entries = match work.plan.direction {
        Direction::Import => work.local.list_if_exists(path).await?,
        Direction::Export => match remote.list(path).await {
            Err(error) if is_missing(&error) => Vec::new(),
            result => result?,
        },
    };

    Ok(entries
        .into_iter()
        .map(|entry| (entry.name, entry.directory))
        .collect())
}

async fn list_source(
    work: &Work,
    remote: &mut Remote,
    path: &str,
) -> Result<Vec<Entry>, anyhow::Error> {
    match work.plan.direction {
        Direction::Import => remote.list(path).await,
        Direction::Export => work.local.list(path).await,
    }
}

async fn scan(work: &Work, remote: &mut Remote) -> Result<Vec<String>, anyhow::Error> {
    let plan = &work.plan;
    let job = &work.job;
    let mut missing: HashSet<&str> = plan.selection.iter().map(String::as_str).collect();
    let mut created = Vec::new();
    if plan.direction == Direction::Export && plan.target != "/" {
        let mut parents: Vec<&str> = plan
            .target
            .match_indices('/')
            .skip(1)
            .map(|(index, _)| &plan.target[..index])
            .collect();
        parents.push(&plan.target);
        for parent in parents {
            if let Err(error) = remote.make_directory(parent).await {
                tracing::debug!("could not create a target folder: {error:?}");
            }
        }
    }
    let mut waiting = VecDeque::from([Folder {
        path: String::new(),
        exists: true,
        included: false,
    }]);

    let mut scanned = 0;

    while let Some(folder) = waiting.pop_front() {
        if job.is_cancelled() {
            return Ok(created);
        }
        let is_root = folder.path.is_empty();
        scanned += 1;
        let listings = async {
            let entries = list_source(work, remote, &join(&plan.source, &folder.path)).await?;
            let existing = if folder.exists {
                list_target(work, remote, &join(&plan.target, &folder.path)).await?
            } else {
                HashMap::new()
            };

            Ok::<_, anyhow::Error>((entries, existing))
        }
        .await;
        let (entries, existing) = match listings {
            Ok(listings) => listings,
            Err(error) if is_root => return Err(error),
            Err(error) => {
                job.skip(folder.path, &readable(&error));
                *remote = Remote::connect(&work.state.env, &plan.endpoint).await?;
                continue;
            }
        };

        for entry in entries {
            if is_root && !plan.selection.is_empty() && !missing.remove(entry.name.as_str()) {
                continue;
            }
            let path = join(&folder.path, &entry.name)
                .trim_start_matches('/')
                .to_owned();
            if !is_name(&entry.name) {
                job.skip(path, "the name is not supported");
                continue;
            }
            if path.len() > MAX_PATH_BYTES {
                job.skip(path, "the path is too long");
                continue;
            }
            if plan.filters.excludes(&path, entry.directory) {
                continue;
            }
            let is_included = folder.included || plan.filters.includes(&path, entry.directory);
            if entry.special {
                if is_included {
                    job.skip(path, "links are not copied");
                }
            } else if entry.directory {
                let exists = existing.get(&entry.name) == Some(&true);
                if is_included && !exists {
                    created.push(path.clone());
                }
                waiting.push_back(Folder {
                    path,
                    exists,
                    included: is_included,
                });
            } else if is_included {
                let replaces = existing.contains_key(&entry.name);
                if existing.get(&entry.name) == Some(&true) {
                    job.skip(path, "a folder with this name exists");
                } else if replaces && !plan.overwrite {
                    job.skip(path, "it exists already");
                } else {
                    let mut snapshot = job.snapshot.lock();
                    snapshot.files_total += 1;
                    snapshot.bytes_total += entry.size;
                    drop(snapshot);
                    work.queue.lock().push_back(Item {
                        path,
                        size: entry.size,
                        replaces,
                    });
                }
            }
        }
        if work.queue.lock().len() + waiting.len() + scanned > MAX_FILES {
            return Err(anyhow::anyhow!(
                "there are more than {MAX_FILES} files, pick fewer folders"
            ));
        }
    }
    for name in missing {
        job.skip(name.to_owned(), "it does not exist");
    }

    Ok(created)
}

async fn move_files(work: Arc<Work>, remote: Option<Remote>) -> Result<(), anyhow::Error> {
    let connect = || Remote::connect(&work.state.env, &work.plan.endpoint);
    let mut remote = match remote {
        Some(remote) => remote,
        None => match connect().await {
            Ok(remote) => remote,
            Err(_) => return Ok(()),
        },
    };

    while !work.job.is_cancelled() {
        let Some(item) = work.queue.lock().pop_front() else {
            break;
        };
        work.job.snapshot.lock().current = Some(item.path.clone());

        let mut result = move_file(&work, &mut remote, &item).await;
        if result.is_err() && !work.job.is_cancelled() {
            remote = match connect().await {
                Ok(remote) => remote,
                Err(error) => {
                    work.queue.lock().push_front(item);
                    return Err(error);
                }
            };
            result = move_file(&work, &mut remote, &item).await;
            if result.is_err() {
                remote = connect().await?;
            }
        }
        if work.job.is_cancelled() {
            break;
        }

        match result {
            Ok(()) => work.job.snapshot.lock().files_done += 1,
            Err(error) => {
                work.job.fail(item.path, &error);
                work.job.meter.bytes.fetch_add(item.size, Ordering::Relaxed);
                if work.job.snapshot.lock().files_failed >= MAX_FAILURES {
                    return Err(anyhow::anyhow!("too many files could not be copied"));
                }
            }
        }
    }

    Ok(())
}

async fn move_file(work: &Work, remote: &mut Remote, item: &Item) -> Result<(), anyhow::Error> {
    let source = join(&work.plan.source, &item.path);
    let target = join(&work.plan.target, &item.path);
    let meter = &work.job.meter;

    if work.plan.direction == Direction::Export {
        let mut content = work.local.read(&source).await?;
        return remote.upload(&target, &mut content, meter).await;
    }

    let destination = if item.replaces {
        format!("{target}{PART_SUFFIX}")
    } else {
        target.clone()
    };
    let (reader, mut writer) = tokio::io::duplex(PIPE_BYTES);
    let download = async move {
        let result = remote.download(&source, &mut writer, meter).await;
        writer.shutdown().await?;
        result
    };
    let (uploaded, downloaded) = tokio::join!(work.local.write(&destination, reader), download);
    let result = match uploaded.and(downloaded) {
        Ok(()) if item.replaces => return work.local.replace(&destination, &target).await,
        result => result,
    };
    if result.is_err()
        && let Err(error) = work.local.delete(&destination).await
    {
        tracing::debug!("could not remove an unfinished file: {error:?}");
    }

    result
}

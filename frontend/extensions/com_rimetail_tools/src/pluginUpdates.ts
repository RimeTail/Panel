import type { z as zod } from 'zod';
import { isAxiosError } from 'axios';
import { z } from 'zod';
import type { serverDirectoryEntrySchema } from '@/lib/schemas/server/files.ts';
import { axiosInstance, getHttpStatus, httpErrorToHuman } from '@/api/axios.ts';
import createDirectory from '@/api/server/files/createDirectory.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getDirectorySizes from '@/api/server/files/getDirectorySizes.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import getFileFingerprint from '@/api/server/files/getFileFingerprint.ts';
import getFileLines from '@/api/server/files/getFileLines.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import { listEntries } from './files.ts';
import { fetchNewestReleases, fetchVersionsByHash, type ModrinthVersion, primaryFile } from './modrinth.ts';
import { keepStopped, type ServerStoreApi, startAndWatch, stopServer } from './serverPower.ts';
import { type AddonKind, isProxy, pullAndWait } from './software.ts';
import { staticText, type TextKey } from './text.ts';

type AddonFile = Pick<zod.infer<typeof serverDirectoryEntrySchema>, 'name' | 'size' | 'modified'>;

export interface OutdatedPlugin {
  fileName: string;
  installed: ModrinthVersion;
  newest: ModrinthVersion;
}

export type PluginStatus =
  | { state: 'latest'; installed: ModrinthVersion }
  | { state: 'unknown'; reason: TextKey; installed?: ModrinthVersion }
  | ({ state: 'outdated' } & OutdatedPlugin);

export interface UpdateContext {
  uuid: string;
  store: ServerStoreApi;
  onStep: (message: string) => void;
}

export interface UpdateOutcome {
  message: string;
  color: 'green' | 'yellow' | 'red';
}

export const DISABLED_SUFFIX = '.disabled';
const PARENT_DIRECTORY = '.rimetail';
const COPIES_DIRECTORY = 'plugin-updates';
const COPIES_ROOT = `/${PARENT_DIRECTORY}/${COPIES_DIRECTORY}`;
const MANIFEST_FILE = 'manifest.json';
const ARCHIVE_SUFFIX = '.zip';
const KEPT_COPIES = 3;
const MAX_SETTINGS_BYTES = 200 * 1024 * 1024;
const HASHES_AT_ONCE = 6;
const DOWNLOAD_ATTEMPTS = 15;
const DEFAULT_RETRY_SECONDS = 15;
const LOG_LINES = 5_000;

const copyIdPattern = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/;
const fileName = z.string().regex(/^(?!\.{1,2}$)[^/\\]+$/);

const manifestSchema = z.object({
  phase: z.enum(['downloading', 'changing', 'checking', 'done', 'undoing', 'undone']),
  directory: z.enum(['plugins', 'mods']),
  wasRunning: z.boolean(),
  settingsCopied: z.boolean(),
  plugins: z.array(
    z.object({
      oldFile: fileName,
      newFile: fileName,
      oldVersion: z.string(),
      newVersion: z.string(),
      name: fileName.nullable(),
      hasSettings: z.boolean(),
    }),
  ),
});

type Manifest = zod.infer<typeof manifestSchema>;
export type SafetyCopy = Manifest & { id: string };

export interface SafetyCopies {
  copies: SafetyCopy[];
  damaged: string[];
}

export const isUnfinished = ({ phase }: SafetyCopy): boolean => ['changing', 'checking', 'undoing'].includes(phase);

export const copyDate = (id: string): Date => new Date(id.replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, 'T$1:$2:$3Z'));

const withoutDisabled = (name: string): string =>
  name.endsWith(DISABLED_SUFFIX) ? name.slice(0, -DISABLED_SUFFIX.length) : name;

const updatedName = (current: string, next: string): string =>
  current.endsWith(DISABLED_SUFFIX) ? next + DISABLED_SUFFIX : next;

const archiveName = (newFile: string): string => newFile + ARCHIVE_SUFFIX;

const usableLoaders = (installed: ModrinthVersion, kind: AddonKind): string[] => {
  const shared = kind.loaders.filter((loader) => installed.loaders.includes(loader));

  return shared.length > 0 ? shared : kind.loaders;
};

export function compareVersion(
  hash: string,
  name: string,
  installed: ModrinthVersion | undefined,
  newest: ModrinthVersion | undefined,
  isGameVersionKnown: boolean,
): PluginStatus {
  if (!installed) return { state: 'unknown', reason: 'updateNotFound' };
  if (primaryFile(installed)?.hashes.sha512 !== hash) {
    return { state: 'unknown', reason: 'updateOtherFile', installed };
  }
  if (!isGameVersionKnown) return { state: 'unknown', reason: 'updateNoGameVersion', installed };
  if (!newest || newest.version_type !== 'release' || !primaryFile(newest)) {
    return { state: 'unknown', reason: 'updateNoRelease', installed };
  }
  if (
    newest.id === installed.id ||
    newest.version_number === installed.version_number ||
    Date.parse(newest.date_published) <= Date.parse(installed.date_published)
  ) {
    return { state: 'latest', installed };
  }

  return { state: 'outdated', fileName: name, installed, newest };
}

export function markDuplicates(statuses: Map<string, PluginStatus>): Map<string, PluginStatus> {
  const projects = [...statuses.values()].flatMap(({ installed }) => installed?.project_id ?? []);

  return new Map(
    [...statuses].map(([name, status]): [string, PluginStatus] => {
      if (status.state !== 'outdated') return [name, status];
      const target = primaryFile(status.newest)?.filename;
      const isTaken = [...statuses.keys()].some((other) => other !== name && withoutDisabled(other) === target);
      const isRepeated = projects.filter((project) => project === status.installed.project_id).length > 1;

      return [
        name,
        isTaken || isRepeated ? { state: 'unknown', reason: 'updateDuplicate', installed: status.installed } : status,
      ];
    }),
  );
}

export async function findUpdates(
  uuid: string,
  kind: AddonKind,
  gameVersion: string | null,
  files: AddonFile[],
): Promise<Map<string, PluginStatus>> {
  const hashes = new Map<string, string>();
  for (let index = 0; index < files.length; index += HASHES_AT_ONCE) {
    await Promise.all(
      files.slice(index, index + HASHES_AT_ONCE).map(async ({ name }) => {
        hashes.set(name, await getFileFingerprint(uuid, `/${kind.directory}/${name}`, 'sha512'));
      }),
    );
  }
  if (hashes.size === 0) return new Map();

  const installed = await fetchVersionsByHash([...new Set(hashes.values())]);
  const isGameVersionKnown = isProxy(kind) || gameVersion !== null;
  const groups = new Map<string, { loaders: string[]; hashes: string[] }>();
  for (const [hash, version] of Object.entries(installed)) {
    const loaders = usableLoaders(version, kind);
    const group = groups.get(loaders.join()) ?? { loaders, hashes: [] };
    group.hashes.push(hash);
    groups.set(loaders.join(), group);
  }
  const answers = isGameVersionKnown
    ? await Promise.all(
        [...groups.values()].map((group) =>
          fetchNewestReleases(group.hashes, group.loaders, isProxy(kind) ? null : gameVersion),
        ),
      )
    : [];
  const newest: Record<string, ModrinthVersion> = Object.assign({}, ...answers);

  return markDuplicates(
    new Map(
      [...hashes].map(([name, hash]) => [
        name,
        compareVersion(hash, name, installed[hash], newest[hash], isGameVersionKnown),
      ]),
    ),
  );
}

export async function readSafetyCopies(uuid: string): Promise<SafetyCopies> {
  const [parent] = await statFiles(uuid, '/', [PARENT_DIRECTORY]);
  const [root] = parent?.directory ? await statFiles(uuid, `/${PARENT_DIRECTORY}`, [COPIES_DIRECTORY]) : [];
  if (!root?.directory) return { copies: [], damaged: [] };

  const ids = (await listEntries(uuid, COPIES_ROOT))
    .filter((entry) => entry.directory && copyIdPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const results = await Promise.all(
    ids.map(async (id) => {
      try {
        const content = await (await getFileContent(uuid, `${COPIES_ROOT}/${id}/${MANIFEST_FILE}`)).text();
        return { id, manifest: manifestSchema.parse(JSON.parse(content)) };
      } catch (error) {
        if (isAxiosError(error) && getHttpStatus(error) !== 404) throw error;
        return { id, manifest: null };
      }
    }),
  );

  return {
    copies: results.flatMap(({ id, manifest }) => (manifest ? [{ id, ...manifest }] : [])),
    damaged: results.filter(({ manifest }) => !manifest).map(({ id }) => `${COPIES_ROOT}/${id}`),
  };
}

async function saveCopy(uuid: string, copy: SafetyCopy, changes: Partial<Manifest>): Promise<SafetyCopy> {
  const { id, ...manifest } = { ...copy, ...changes };
  await saveFileContent(uuid, `${COPIES_ROOT}/${id}/${MANIFEST_FILE}`, JSON.stringify(manifest));

  return { id, ...manifest };
}

const removeCopies = (uuid: string, ids: string[]): Promise<unknown> =>
  ids.length > 0 ? deleteFiles(uuid, COPIES_ROOT, ids, true).catch(() => undefined) : Promise.resolve();

async function removeOldCopies(uuid: string): Promise<void> {
  const { copies } = await readSafetyCopies(uuid).catch(() => ({ copies: [] }));
  const removable = copies.slice(KEPT_COPIES).filter((copy) => !isUnfinished(copy));

  await removeCopies(
    uuid,
    removable.map((copy) => copy.id),
  );
}

async function pullPatiently(uuid: string, root: string, url: string, name: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pullAndWait(uuid, root, url, name);
    } catch (error) {
      if (!isAxiosError(error) || error.response?.status !== 429 || attempt === DOWNLOAD_ATTEMPTS) throw error;
      const seconds = Number(error.response.headers['retry-after']) || DEFAULT_RETRY_SECONDS;
      await new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000));
    }
  }
}

export const parsePluginName = (description: string): string | null =>
  /^name:[ \t]*["']?(\w[\w .-]*?)["']?[ \t]*(?:#.*)?\r?$/m.exec(description)?.[1] ?? null;

async function readPluginName(uuid: string, archive: string): Promise<string | null> {
  for (const file of ['paper-plugin.yml', 'plugin.yml']) {
    const description = await getFileContent(uuid, `${archive}/${file}`)
      .then((content) => content.text())
      .catch(() => '');
    const name = parsePluginName(description);
    if (name) return name;
  }

  return null;
}

interface Location {
  installed: Set<string>;
  old: Set<string>;
  fresh: Set<string>;
}

type Move = { from: string; to: string };

export function planInstall({ id, directory, plugins }: SafetyCopy, { installed, old, fresh }: Location): Move[] {
  const base = `${COPIES_ROOT}/${id}`.slice(1);
  const leaving = plugins.filter(({ oldFile }) => !old.has(oldFile));
  const arriving = plugins.filter(({ newFile }) => fresh.has(archiveName(newFile)));
  const remaining = new Set([...installed].filter((name) => !leaving.some(({ oldFile }) => oldFile === name)));

  const missing = leaving.find(({ oldFile }) => !installed.has(oldFile));
  if (missing) throw new Error(staticText('updateFileGone', { name: missing.oldFile }));
  const taken = arriving.find(({ newFile }) => remaining.has(newFile));
  if (taken) throw new Error(staticText('replaceNotice', { name: taken.newFile }));

  return [
    ...leaving.map(({ oldFile }) => ({ from: `${directory}/${oldFile}`, to: `${base}/old/${oldFile}` })),
    ...arriving.map(({ newFile }) => ({
      from: `${base}/new/${archiveName(newFile)}`,
      to: `${directory}/${newFile}`,
    })),
  ];
}

export function planRestore({ id, directory, plugins }: SafetyCopy, { installed, old, fresh }: Location): Move[] {
  const base = `${COPIES_ROOT}/${id}`.slice(1);
  const returning = plugins.filter(({ oldFile }) => old.has(oldFile));
  const leaving = returning.flatMap(({ newFile }) => {
    if (fresh.has(archiveName(newFile))) return [];
    const plain = withoutDisabled(newFile);
    const current = [newFile, plain, plain + DISABLED_SUFFIX].find((name) => installed.has(name));

    return current ? [{ current, newFile }] : [];
  });
  const remaining = new Set([...installed].filter((name) => !leaving.some(({ current }) => current === name)));

  const taken = returning.find(({ oldFile }) => remaining.has(oldFile));
  if (taken) throw new Error(staticText('replaceNotice', { name: taken.oldFile }));

  return [
    ...leaving.map(({ current, newFile }) => ({
      from: `${directory}/${current}`,
      to: `${base}/new/${archiveName(newFile)}`,
    })),
    ...returning.map(({ oldFile }) => ({ from: `${base}/old/${oldFile}`, to: `${directory}/${oldFile}` })),
  ];
}

const listNames = async (uuid: string, directory: string): Promise<Set<string>> =>
  new Set((await listEntries(uuid, directory)).map((entry) => entry.name));

async function moveAll(uuid: string, files: Move[]): Promise<void> {
  if (files.length === 0) return;

  const { renamed } = await renameFiles({ uuid, root: '/', files });
  if (renamed !== files.length) throw new Error(staticText('updateMoveFailed'));
}

async function movePlugins(uuid: string, copy: SafetyCopy, plan: typeof planInstall): Promise<void> {
  const base = `${COPIES_ROOT}/${copy.id}`;
  const [installed, old, fresh] = await Promise.all([
    listNames(uuid, `/${copy.directory}`),
    listNames(uuid, `${base}/old`),
    listNames(uuid, `${base}/new`),
  ]);

  await moveAll(uuid, plan(copy, { installed, old, fresh }));
}

const settingsFolders = ({ plugins }: SafetyCopy): string[] => [
  ...new Set(plugins.flatMap(({ name, hasSettings }) => (name && hasSettings ? [name] : []))),
];

async function copySettings(uuid: string, copy: SafetyCopy): Promise<void> {
  const folders = settingsFolders(copy);
  if (folders.length === 0) return;

  const { data } = await axiosInstance.post(`/api/client/servers/${uuid}/files/copy-many`, {
    root: '/',
    files: folders.map((name) => ({
      from: `${copy.directory}/${name}`,
      to: `${COPIES_ROOT}/${copy.id}/settings/${name}`.slice(1),
    })),
    overwrite: true,
    foreground: true,
  });
  if (data.copied !== folders.length) throw new Error(staticText('updateCopyFailed'));
}

async function restoreSettings(uuid: string, copy: SafetyCopy): Promise<void> {
  const base = `${COPIES_ROOT}/${copy.id}`;
  const [current, saved, replaced] = await Promise.all([
    listNames(uuid, `/${copy.directory}`),
    listNames(uuid, `${base}/settings`),
    listNames(uuid, `${base}/replaced`),
  ]);
  const moves = settingsFolders(copy)
    .filter((name) => saved.has(name))
    .flatMap((name) => [
      ...(current.has(name) && !replaced.has(name)
        ? [{ from: `${copy.directory}/${name}`, to: `${base}/replaced/${name}`.slice(1) }]
        : []),
      { from: `${base}/settings/${name}`.slice(1), to: `${copy.directory}/${name}` },
    ]);

  await moveAll(uuid, moves);
}

const isRunning = (store: ServerStoreApi): boolean => store.getState().state !== 'offline';

async function ensureStopped({ uuid, store, onStep }: UpdateContext): Promise<void> {
  if (isRunning(store)) {
    onStep(staticText('updateStepStop'));
    await stopServer(store, uuid);
  }

  const { server, socketConnected } = store.getState();
  if (server.uuid !== uuid || !socketConnected || isRunning(store)) {
    throw new Error(staticText('updateNotConnected'));
  }
}

const readLog = (uuid: string): Promise<string> =>
  getFileLines(uuid, '/logs/latest.log', 1, LOG_LINES).then(
    ({ content }) => content,
    () => '',
  );

export function findPluginProblems(log: string, plugins: SafetyCopy['plugins']): string[] {
  const problems = log.split('\n').filter((line) => /Could not load|Error occurred while enabling/.test(line));

  return plugins
    .filter(({ name, newFile }) =>
      problems.some((line) => line.includes(newFile) || (name !== null && line.includes(`enabling ${name} `))),
    )
    .map(({ newFile }) => newFile);
}

export async function undoUpdate(
  context: UpdateContext,
  copy: SafetyCopy,
  withSettings: boolean,
): Promise<UpdateOutcome> {
  const { uuid, store, onStep } = context;
  const wasRunning = isRunning(store) || (isUnfinished(copy) && copy.wasRunning);
  const undoing = await saveCopy(uuid, copy, { phase: 'undoing', wasRunning });

  await ensureStopped(context);
  onStep(staticText('updateStepRestore'));
  await movePlugins(uuid, undoing, planRestore);
  if (withSettings && copy.settingsCopied) await restoreSettings(uuid, undoing);
  await saveCopy(uuid, undoing, { phase: 'undone' });

  if (wasRunning) {
    onStep(staticText('updateStepStart'));
    if ((await startAndWatch(store, uuid)) === 'crashed') {
      return { message: staticText('updateStillBroken'), color: 'red' };
    }
  }

  return { message: staticText('updateUndone'), color: 'green' };
}

async function checkStart(context: UpdateContext, copy: SafetyCopy, withSettings: boolean): Promise<UpdateOutcome> {
  const { uuid, store, onStep } = context;
  onStep(staticText('updateStepStart'));
  const hasStarted = (await startAndWatch(store, uuid)) === 'started';
  if (!hasStarted) await keepStopped(store, uuid);

  const log = await readLog(uuid);
  const needsEula = !hasStarted && log.includes('You need to agree to the EULA');
  if (!hasStarted && !needsEula) {
    const restored = await undoUpdate(context, copy, withSettings);
    return restored.color === 'red' ? restored : { message: staticText('updateFailedRestored'), color: 'yellow' };
  }

  await saveCopy(uuid, copy, { phase: 'done' });
  await removeOldCopies(uuid);
  if (needsEula) return { message: staticText('updateEula'), color: 'yellow' };

  const problems = findPluginProblems(log, copy.plugins);
  if (problems.length > 0) {
    return { message: staticText('updateDoneProblem', { names: problems.join(', ') }), color: 'yellow' };
  }

  return { message: staticText('updateDone'), color: 'green' };
}

async function applyUpdate(
  context: UpdateContext,
  prepared: SafetyCopy,
  withSettings: boolean,
): Promise<UpdateOutcome> {
  const { uuid, store, onStep } = context;
  const wasRunning = prepared.wasRunning || isRunning(store);
  let copy = await saveCopy(uuid, prepared, { phase: 'changing', wasRunning });

  await ensureStopped(context);
  onStep(staticText('updateStepReplace'));
  try {
    if (!copy.settingsCopied) {
      await copySettings(uuid, copy);
      copy = await saveCopy(uuid, copy, { settingsCopied: true });
    }
    await movePlugins(uuid, copy, planInstall);
    copy = await saveCopy(uuid, copy, { phase: 'checking' });
  } catch (error) {
    await movePlugins(uuid, copy, planRestore);
    await saveCopy(uuid, copy, { phase: 'undone' });
    if (wasRunning) await sendPowerAction(uuid, 'start');
    throw new Error(staticText('updateNothingChanged', { error: httpErrorToHuman(error) }), { cause: error });
  }

  return checkStart(context, copy, withSettings);
}

export const finishUpdate = (context: UpdateContext, copy: SafetyCopy): Promise<UpdateOutcome> =>
  copy.phase === 'checking' ? checkStart(context, copy, false) : applyUpdate(context, copy, false);

async function prepareUpdate(
  { uuid, onStep }: UpdateContext,
  kind: AddonKind,
  updates: OutdatedPlugin[],
): Promise<SafetyCopy> {
  const id = `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
  const base = `${COPIES_ROOT}/${id}`;
  const targets = updates.map((update) => {
    const file = primaryFile(update.newest);
    if (!file) throw new Error(staticText('noCompatible'));

    return { ...update, file, newFile: updatedName(update.fileName, file.filename) };
  });

  try {
    for (const folder of ['old', 'new', 'settings', 'replaced']) await createDirectory(uuid, base, folder);
    const copy = await saveCopy(
      uuid,
      {
        id,
        phase: 'downloading',
        directory: kind.directory,
        wasRunning: false,
        settingsCopied: false,
        plugins: targets.map(({ fileName: oldFile, newFile, installed, newest }) => ({
          oldFile,
          newFile,
          oldVersion: installed.version_number,
          newVersion: newest.version_number,
          name: null,
          hasSettings: false,
        })),
      },
      {},
    );

    for (const [index, { file, newFile }] of targets.entries()) {
      onStep(staticText('updateStepDownload', { current: index + 1, total: targets.length }));
      await pullPatiently(uuid, `${base}/new`, file.url, archiveName(newFile));
      const hash = await getFileFingerprint(uuid, `${base}/new/${archiveName(newFile)}`, 'sha512');
      if (hash !== file.hashes.sha512) throw new Error(staticText('updateDamagedDownload', { name: file.filename }));
    }
    if (kind.directory !== 'plugins') return copy;

    const { children } = await getDirectorySizes(uuid, `/${kind.directory}`, 1);
    const plugins = await Promise.all(
      copy.plugins.map(async (plugin) => {
        const name = await readPluginName(uuid, `${base}/new/${archiveName(plugin.newFile)}`);
        const folder = children.find((child) => child.name === name);

        return { ...plugin, name, hasSettings: folder !== undefined && folder.size <= MAX_SETTINGS_BYTES };
      }),
    );

    return { ...copy, plugins };
  } catch (error) {
    await removeCopies(uuid, [id]);
    throw new Error(staticText('updateNothingChanged', { error: httpErrorToHuman(error) }), { cause: error });
  }
}

export const updatePlugins = async (
  context: UpdateContext,
  kind: AddonKind,
  updates: OutdatedPlugin[],
): Promise<UpdateOutcome> => applyUpdate(context, await prepareUpdate(context, kind, updates), true);

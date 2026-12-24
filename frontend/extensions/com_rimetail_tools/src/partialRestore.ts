import type { z } from 'zod';
import getBackups from '@/api/server/backups/getBackups.ts';
import getSystemBackups from '@/api/server/backups/getSystemBackups.ts';
import copyFile from '@/api/server/files/copyFile.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { serverBackupSchema } from '@/lib/schemas/server/backups.ts';
import type { TextKey } from './text.ts';
import type { Listing } from './transfer.ts';
import { listEntries } from './files.ts';
import { layouts, type Player, type PlayerLayout, readKnownPlayers, readPlayers } from './players.ts';
import { finishOperation, type Socket } from './worlds.ts';

export type Backup = z.infer<typeof serverBackupSchema>;

export interface RestorePart {
  from: string;
  to: string;
}

export interface BackupPlayers {
  world: string;
  layout: PlayerLayout | null;
  players: Player[];
}

export class RestoreError extends Error {
  constructor(
    readonly key: TextKey,
    readonly values: Record<string, string> = {},
  ) {
    super(key);
  }
}

const BACKUPS_PER_PAGE = 100;
const SHOWN_ENTRIES = 1_000;
const playerFilePattern = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.dat$/i;

export const backupRoot = (backup: Backup): string => `/.backups/${backup.uuid}`;
export const newKeepFolder = (): string =>
  `before-restore-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;

export async function listBackups(uuid: string): Promise<Backup[]> {
  const readAll = async (read: (page: number) => Promise<Pagination<Backup>>): Promise<Backup[]> => {
    const found: Backup[] = [];
    for (let page = 1; ; page++) {
      const { data, total } = await read(page);
      found.push(...data);
      if (data.length === 0 || found.length >= total) return found;
    }
  };
  const lists = await Promise.all([
    readAll((page) => getBackups(uuid, page, undefined, undefined, { kind: 'server' }, BACKUPS_PER_PAGE)),
    readAll((page) => getSystemBackups(uuid, page, undefined, BACKUPS_PER_PAGE)),
  ]);

  return lists
    .flat()
    .filter(
      (backup) => backup.kind === 'server' && backup.isSuccessful && backup.completed && backup.deletionStatus === null,
    )
    .sort((left, right) => right.created.getTime() - left.created.getTime());
}

export async function listBackupFolder(uuid: string, backup: Backup, path: string): Promise<Listing> {
  const entries = await listEntries(uuid, `${backupRoot(backup)}${path}`, SHOWN_ENTRIES);

  return { path, fingerprint: null, entries, complete: entries.length < SHOWN_ENTRIES };
}

async function findLayout(uuid: string, worldDirectory: string): Promise<PlayerLayout | null> {
  const folders = await statFiles(
    uuid,
    worldDirectory,
    layouts.map((layout) => layout.data),
  );

  return layouts.find((layout) => folders.some((folder) => folder.directory && folder.name === layout.data)) ?? null;
}

export async function listBackupPlayers(uuid: string, backup: Backup): Promise<BackupPlayers> {
  const root = backupRoot(backup);
  const { world, known, operators, whitelisted, banned } = await readPlayers(uuid);
  const layout = await findLayout(uuid, `${root}/${world}`);
  if (!layout) return { world, layout, players: [] };

  const [files, knownThen] = await Promise.all([
    listEntries(uuid, `${root}/${world}/${layout.data}`),
    readKnownPlayers(uuid, root).catch(() => []),
  ]);
  const names = new Map(
    [...knownThen, ...banned, ...whitelisted, ...operators, ...known].map((player) => [player.uuid, player.name]),
  );
  const players = files
    .flatMap((file) => playerFilePattern.exec(file.name)?.[1].toLowerCase() ?? [])
    .map((id) => ({ uuid: id, name: names.get(id) ?? id }))
    .sort(
      (left, right) =>
        Number(names.has(right.uuid)) - Number(names.has(left.uuid)) || left.name.localeCompare(right.name),
    );

  return { world, layout, players };
}

export async function playerParts(
  uuid: string,
  backup: Backup,
  { world, layout }: BackupPlayers,
  player: Player,
): Promise<RestorePart[]> {
  if (!layout) throw new RestoreError('partialNoPlayers', { name: world });

  const target = (await findLayout(uuid, `/${world}`)) ?? layout;
  if (layouts.indexOf(layout) < layouts.indexOf(target)) throw new RestoreError('partialNewerBackup');

  const parts = (['data', 'stats', 'advancements'] as const).map((kind) => {
    const file = `${player.uuid}.${kind === 'data' ? 'dat' : 'json'}`;
    return { from: `${world}/${layout[kind]}/${file}`, to: `${world}/${target[kind]}/${file}` };
  });
  const saved = await statFiles(
    uuid,
    backupRoot(backup),
    parts.map(({ from }) => from),
  );

  return parts.filter(({ from }) => saved.some((entry) => entry.file && entry.name === from));
}

async function checkCopies(uuid: string, source: string, staging: string, parts: RestorePart[]): Promise<void> {
  const checked = parts.flatMap(({ from, to }) => [
    { from, to, required: true },
    { from: `${from}/level.dat`, to: `${to}/level.dat`, required: false },
  ]);
  const [originals, copies] = await Promise.all([
    statFiles(
      uuid,
      source,
      checked.map(({ from }) => from),
    ),
    statFiles(
      uuid,
      staging,
      checked.map(({ to }) => to),
    ),
  ]);

  for (const { from, to, required } of checked) {
    const original = originals.find((entry) => entry.name === from);
    if (!original && !required) continue;

    const copy = copies.find((entry) => entry.name === to);
    if (!original || copy?.file !== original.file || (original.file && copy.size !== original.size)) {
      throw new RestoreError('partialCopyFailed');
    }
  }
}

async function move(uuid: string, { from, to }: RestorePart): Promise<void> {
  const { renamed } = await renameFiles({ uuid, root: '/', files: [{ from, to }] });
  if (renamed !== 1) throw new RestoreError('partialMoveFailed');
}

async function swap(uuid: string, staging: string, keepFolder: string, parts: RestorePart[]): Promise<boolean> {
  const targets = parts.map(({ to }) => to);
  const existing = (await statFiles(uuid, '/', targets)).map((entry) => entry.name);
  const moves = [
    ...existing.map((name) => ({ from: name, to: `${keepFolder}/${name}` })),
    ...targets.map((name) => ({ from: `${staging}/${name}`, to: name })),
  ];
  const attempted: RestorePart[] = [];

  try {
    for (const step of moves) {
      attempted.unshift(step);
      await move(uuid, step);
    }
  } catch {
    for (const { from, to } of attempted) await move(uuid, { from: to, to: from }).catch(() => undefined);

    const undone =
      existing.length === 0 ||
      (await statFiles(uuid, `/${keepFolder}`, existing).then(
        (left) => left.length === 0,
        () => false,
      ));
    throw new RestoreError(undone ? 'partialMoveFailed' : 'partialUndoFailed', { folder: keepFolder });
  }

  return existing.length > 0;
}

export async function restoreParts(
  uuid: string,
  socket: Socket,
  backup: Backup,
  parts: RestorePart[],
  keepFolder: string,
  whileStopped: (work: () => Promise<void>) => Promise<void>,
): Promise<{ kept: boolean; started: boolean }> {
  const source = backupRoot(backup);
  const staging = `.rimetail-${keepFolder}`;
  let kept: boolean | null = null;

  try {
    for (const { from, to } of parts) {
      await finishOperation(socket, () => copyFile(uuid, `${source}/${from}`, `/${staging}/${to}`)).catch(() => {
        throw new RestoreError('partialCopyFailed');
      });
    }
    await checkCopies(uuid, source, `/${staging}`, parts);
    await whileStopped(async () => {
      kept = await swap(uuid, staging, keepFolder, parts);
    });

    return { kept: kept === true, started: true };
  } catch (error) {
    if (kept === null) throw error;
    return { kept, started: false };
  } finally {
    await deleteFiles(uuid, '/', [staging], true).catch(() => undefined);
  }
}

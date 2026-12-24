import { axiosInstance } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { describePlayer, type PlayerStats, readNbt, unpack } from './playerData.ts';
import { PROPERTIES_FILE, readProperties, readProperty, writeProperty } from './worlds.ts';

export interface Player {
  uuid: string;
  name: string;
}

export interface LiveStatus {
  online: number;
  max: number;
  latency: number;
  players: Player[];
}

export interface Profile extends Player {
  skin: string | null;
  slim: boolean;
}

export interface PlayerLists {
  operators: Player[];
  whitelisted: Player[];
  banned: Player[];
  bannedAddresses: string[];
  known: Player[];
  whitelistOn: boolean;
  onlineMode: boolean;
  world: string;
}

export type ListName = 'operators' | 'whitelisted' | 'banned';

type FileEntry = Record<string, unknown>;

const listFiles: Record<ListName, string> = {
  operators: 'ops.json',
  whitelisted: 'whitelist.json',
  banned: 'banned-players.json',
};
const ADDRESS_FILE = 'banned-ips.json';
const KNOWN_FILE = 'usercache.json';
const NEW_LAYOUT = { data: 'players/data', stats: 'players/stats', advancements: 'players/advancements' };
const OLD_LAYOUT = { data: 'playerdata', stats: 'stats', advancements: 'advancements' };

export const layouts = [NEW_LAYOUT, OLD_LAYOUT];
export type PlayerLayout = (typeof layouts)[number];

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const namePattern = /^[.*]?\w{1,16}$/;
const addressPattern = /^[0-9a-f.:]{3,45}$/i;

export const isPlayerName = (name: string): boolean => namePattern.test(name);
export const samePlayer = (left: Player, right: Player): boolean =>
  left.uuid === right.uuid || left.name.toLowerCase() === right.name.toLowerCase();

const isPlayer = (entry: FileEntry): boolean =>
  typeof entry.uuid === 'string' &&
  uuidPattern.test(entry.uuid) &&
  typeof entry.name === 'string' &&
  isPlayerName(entry.name);

const toPlayers = (entries: FileEntry[]): Player[] =>
  entries
    .filter(isPlayer)
    .map((entry) => ({ uuid: String(entry.uuid).toLowerCase(), name: String(entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name));

async function readEntries(uuid: string, file: string, directory = ''): Promise<FileEntry[]> {
  const [found] = await statFiles(uuid, directory || '/', [file]);
  if (!found?.file) return [];

  const content = (await (await getFileContent(uuid, `${directory}/${file}`)).text()).trim();
  const entries: unknown = content ? JSON.parse(content) : [];
  if (!Array.isArray(entries)) throw new Error(`${file} is damaged.`);

  return entries.filter((entry): entry is FileEntry => typeof entry === 'object' && entry !== null);
}

export const readKnownPlayers = async (uuid: string, directory: string): Promise<Player[]> =>
  toPlayers(await readEntries(uuid, KNOWN_FILE, directory));

export async function readPlayers(uuid: string): Promise<PlayerLists> {
  const [properties, operators, whitelisted, banned, addresses, known] = await Promise.all([
    readProperties(uuid),
    ...[...Object.values(listFiles), ADDRESS_FILE, KNOWN_FILE].map((file) => readEntries(uuid, file)),
  ]);

  return {
    operators: toPlayers(operators),
    whitelisted: toPlayers(whitelisted),
    banned: toPlayers(banned),
    bannedAddresses: addresses
      .map((entry) => String(entry.ip ?? ''))
      .filter((address) => addressPattern.test(address))
      .sort(),
    known: toPlayers(known),
    whitelistOn: readProperty(properties, 'white-list') === 'true',
    onlineMode: readProperty(properties, 'online-mode') !== 'false',
    world: readProperty(properties, 'level-name') || 'world',
  };
}

export async function fetchStatus(uuid: string): Promise<LiveStatus | null> {
  const { data } = await axiosInstance.get<{ status: LiveStatus | null }>(
    `/api/client/servers/${uuid}/rimetail-players`,
  );
  return data.status;
}

export async function fetchProfile(uuid: string, player: string): Promise<Profile | null> {
  const { data } = await axiosInstance.get<{ profile: Profile | null }>(
    `/api/client/servers/${uuid}/rimetail-players/${encodeURIComponent(player)}`,
  );
  return data.profile;
}

function newEntry(list: ListName, player: Player): FileEntry {
  const base = { uuid: player.uuid, name: player.name };
  if (list === 'operators') return { ...base, level: 4, bypassesPlayerLimit: false };
  if (list === 'whitelisted') return base;

  return {
    ...base,
    created: `${new Date().toISOString().slice(0, 19).replace('T', ' ')} +0000`,
    source: 'Panel',
    expires: 'forever',
    reason: 'Banned by an operator.',
  };
}

export async function changeList(uuid: string, list: ListName, player: Player, add: boolean): Promise<void> {
  const file = listFiles[list];
  const others = (await readEntries(uuid, file)).filter(
    (entry) => !isPlayer(entry) || !samePlayer({ uuid: String(entry.uuid), name: String(entry.name) }, player),
  );
  const entries = add ? [...others, newEntry(list, player)] : others;
  await saveFileContent(uuid, `/${file}`, `${JSON.stringify(entries, null, 2)}\n`);
}

export async function unbanAddress(uuid: string, address: string): Promise<void> {
  const entries = (await readEntries(uuid, ADDRESS_FILE)).filter((entry) => entry.ip !== address);
  await saveFileContent(uuid, `/${ADDRESS_FILE}`, `${JSON.stringify(entries, null, 2)}\n`);
}

export async function setWhitelist(uuid: string, on: boolean): Promise<void> {
  await saveFileContent(uuid, PROPERTIES_FILE, writeProperty(await readProperties(uuid), 'white-list', String(on)));
}

async function findFile(uuid: string, directory: string, name: string): Promise<boolean> {
  const [file] = await statFiles(uuid, directory, [name]).catch(() => []);

  return file?.file === true;
}

export async function readPlayerStats(uuid: string, world: string, player: Player): Promise<PlayerStats | null> {
  for (const layout of layouts) {
    const [hasData, hasStats] = await Promise.all([
      findFile(uuid, `/${world}/${layout.data}`, `${player.uuid}.dat`),
      findFile(uuid, `/${world}/${layout.stats}`, `${player.uuid}.json`),
    ]);
    if (!hasData && !hasStats) continue;

    const [data, statistics] = await Promise.all([
      hasData
        ? getFileContent(uuid, `/${world}/${layout.data}/${player.uuid}.dat`).then(async (file) =>
            readNbt(await unpack(file)),
          )
        : null,
      hasStats
        ? getFileContent(uuid, `/${world}/${layout.stats}/${player.uuid}.json`).then(async (file) =>
            JSON.parse(await file.text()),
          )
        : null,
    ]);
    return describePlayer(data, statistics);
  }

  return null;
}

export async function wipePlayer(uuid: string, world: string, player: Player): Promise<number> {
  let removed = 0;
  for (const layout of layouts) {
    for (const [folder, names] of [
      [layout.data, [`${player.uuid}.dat`, `${player.uuid}.dat_old`]],
      [layout.stats, [`${player.uuid}.json`]],
      [layout.advancements, [`${player.uuid}.json`]],
    ] as const) {
      const directory = `/${world}/${folder}`;
      const found = (await statFiles(uuid, directory, [...names]).catch(() => [])).filter((entry) => entry.file);
      if (found.length === 0) continue;
      await deleteFiles(
        uuid,
        directory,
        found.map((entry) => entry.name),
      );
      removed += found.length;
    }
  }

  return removed;
}

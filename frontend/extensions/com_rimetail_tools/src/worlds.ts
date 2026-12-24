import type { ServerStore } from '@/stores/server.ts';
import createDirectory from '@/api/server/files/createDirectory.ts';
import decompressFile from '@/api/server/files/decompressFile.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getDirectorySizes from '@/api/server/files/getDirectorySizes.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import getFileUploadUrl from '@/api/server/files/getFileUploadUrl.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import { patchUploadChunk, withFileParam } from '@/api/server/files/resumableUpload.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { SocketEvent } from '@/plugins/websocket/useWebsocketEvent.ts';
import { listEntries } from './files.ts';

export interface World {
  name: string;
  folders: string[];
  active: boolean;
}

export type Socket = NonNullable<ServerStore['socketInstance']>;

export const PROPERTIES_FILE = '/server.properties';
const UPLOAD_DIRECTORY = '.rimetail-world-upload';
const DIMENSION_SUFFIXES = ['_nether', '_the_end'];
const CHUNK_BYTES = 8 * 1024 * 1024;
const OPERATION_TIMEOUT_MS = 30 * 60 * 1000;

const worldNamePattern = /^[A-Za-z0-9_-]{1,64}$/;
const archivePattern = /\.(?:zip|tar\.gz|tgz)$/i;

export const isWorldName = (name: string): boolean => worldNamePattern.test(name);
export const isWorldArchive = (fileName: string): boolean => archivePattern.test(fileName);
export const suggestWorldName = (fileName: string): string =>
  fileName
    .replace(archivePattern, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'world';

const propertyEscapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', f: '\f' };

const decodeProperty = (value: string): string =>
  value.replace(/\\(?:u([0-9a-fA-F]{4})|(.))/g, (_match, code: string | undefined, character: string) =>
    code ? String.fromCharCode(Number.parseInt(code, 16)) : (propertyEscapes[character] ?? character),
  );

const encodeProperty = (value: string): string =>
  value
    .replaceAll('\\', '\\\\')
    .replace(/\r?\n|\r/g, '\\n')
    .replace(/^ /, '\\ ')
    .replace(/[^\x20-\x7e]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

export function readProperty(content: string, key: string): string | null {
  const line = content.split(/\r?\n/).find((candidate) => candidate.startsWith(`${key}=`));

  return line ? decodeProperty(line.slice(key.length + 1).trimStart()) : null;
}

export function writeProperty(content: string, key: string, value: string): string {
  const entry = `${key}=${encodeProperty(value)}`;
  const lines = content.split(/\r?\n/);
  const index = lines.findIndex((candidate) => candidate.startsWith(`${key}=`));
  if (index !== -1) {
    lines[index] = entry;
    return lines.join('\n');
  }

  return `${content.replace(/\n*$/, '')}\n${entry}\n`.replace(/^\n/, '');
}

export function groupWorlds(names: string[], activeName: string): World[] {
  const available = new Set(names);
  const isDimension = (name: string) =>
    DIMENSION_SUFFIXES.some((suffix) => name.endsWith(suffix) && available.has(name.slice(0, -suffix.length)));

  return names
    .filter((name) => !isDimension(name))
    .map((name) => ({
      name,
      folders: [name, ...DIMENSION_SUFFIXES.map((suffix) => name + suffix).filter((folder) => available.has(folder))],
      active: name === activeName,
    }))
    .sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name));
}

export async function readProperties(uuid: string): Promise<string> {
  const [file] = await statFiles(uuid, '/', [PROPERTIES_FILE.slice(1)]);

  return file?.file ? (await getFileContent(uuid, PROPERTIES_FILE)).text() : '';
}

const listFolders = async (uuid: string, directory: string): Promise<string[]> =>
  (await listEntries(uuid, directory)).filter((entry) => entry.directory).map((entry) => entry.name);

async function keepWorldFolders(uuid: string, root: string, folders: string[]): Promise<string[]> {
  const checks = await Promise.all(
    folders.map(async (folder) => {
      const [level] = await statFiles(uuid, `${root}/${folder}`.replace('//', '/'), ['level.dat']).catch(() => []);
      return level?.file ? folder : null;
    }),
  );

  return checks.filter((folder) => folder !== null);
}

export async function listWorlds(uuid: string, root = '/'): Promise<World[]> {
  const [properties, folders] = await Promise.all([readProperties(uuid), listFolders(uuid, root)]);
  const candidates = folders.filter((folder) => !folder.startsWith('.'));
  const worlds = await keepWorldFolders(uuid, root, candidates);
  const dimensions = candidates.filter((folder) =>
    DIMENSION_SUFFIXES.some((suffix) => folder.endsWith(suffix) && worlds.includes(folder.slice(0, -suffix.length))),
  );

  return groupWorlds([...new Set([...worlds, ...dimensions])], readProperty(properties, 'level-name') || 'world');
}

export async function readFolderSizes(uuid: string): Promise<Record<string, number>> {
  const { children } = await getDirectorySizes(uuid, '/', 1);

  return Object.fromEntries(children.map((folder) => [folder.name, folder.size]));
}

export async function activateWorld(uuid: string, name: string): Promise<void> {
  await saveFileContent(uuid, PROPERTIES_FILE, writeProperty(await readProperties(uuid), 'level-name', name));
}

export async function resetWorld(uuid: string, world: World, seed: string): Promise<void> {
  await saveFileContent(uuid, PROPERTIES_FILE, writeProperty(await readProperties(uuid), 'level-seed', seed.trim()));
  await deleteFiles(uuid, '/', world.folders);
}

export const deleteWorld = (uuid: string, world: World) => deleteFiles(uuid, '/', world.folders);

export async function finishOperation(socket: Socket, begin: () => Promise<string>): Promise<void> {
  const finished = new Map<string, string | null>();
  let settle: (() => void) | null = null;
  const onCompleted = (id: string) => {
    finished.set(id, null);
    settle?.();
  };
  const onFailed = (id: string, error?: string) => {
    finished.set(id, error || 'The files could not be written.');
    settle?.();
  };

  socket.addListener(SocketEvent.OPERATION_COMPLETED, onCompleted);
  socket.addListener(SocketEvent.OPERATION_ERROR, onFailed);
  socket.addListener(SocketEvent.OPERATION_ABORTED, onFailed);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const identifier = await begin();
    if (!identifier) return;

    await new Promise<void>((resolve, reject) => {
      settle = () => {
        const error = finished.get(identifier);
        if (error === undefined) return;
        if (error === null) resolve();
        else reject(new Error(error));
      };
      timer = setTimeout(() => reject(new Error('The file operation took too long.')), OPERATION_TIMEOUT_MS);
      settle();
    });
  } finally {
    clearTimeout(timer);
    socket.removeListener(SocketEvent.OPERATION_COMPLETED, onCompleted);
    socket.removeListener(SocketEvent.OPERATION_ERROR, onFailed);
    socket.removeListener(SocketEvent.OPERATION_ABORTED, onFailed);
  }
}

export async function uploadInChunks(
  uuid: string,
  directory: string,
  name: string,
  file: Blob,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const { url } = await getFileUploadUrl(uuid, directory);
  const target = withFileParam(url, name);
  for (let offset = 0; offset < file.size;) {
    const chunk = file.slice(offset, offset + CHUNK_BYTES);
    const isLast = offset + chunk.size >= file.size;
    const received = await patchUploadChunk(target, chunk, offset, file.size, isLast, signal);
    if (received <= offset) throw new Error('The upload stopped. Try again.');
    offset = received;
    onProgress(Math.round((offset / file.size) * 100));
  }
}

export async function uploadWorld(
  uuid: string,
  socket: Socket,
  file: File,
  name: string,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const [existing] = await statFiles(uuid, '/', [name]);
  if (existing) throw new Error(`${name} already exists.`);

  const [leftover] = await statFiles(uuid, '/', [UPLOAD_DIRECTORY]);
  if (leftover) await deleteFiles(uuid, '/', [UPLOAD_DIRECTORY], true);
  await createDirectory(uuid, '/', UPLOAD_DIRECTORY);

  const root = `/${UPLOAD_DIRECTORY}`;
  const archive = `upload${archivePattern.exec(file.name)?.[0].toLowerCase() ?? '.zip'}`;
  try {
    await uploadInChunks(uuid, root, archive, file, onProgress, signal);

    await finishOperation(socket, () => decompressFile(uuid, root, archive));

    const [rootLevel] = await statFiles(uuid, root, ['level.dat']).catch(() => []);
    if (rootLevel?.file) {
      await deleteFiles(uuid, root, [archive], true);
      await renameFiles({ uuid, root: '/', files: [{ from: UPLOAD_DIRECTORY, to: name }] });
      return;
    }

    const folders = await listFolders(uuid, root);
    const [world, ...others] = groupWorlds(await keepWorldFolders(uuid, root, folders), '');
    if (!world) throw new Error('No level.dat found. The archive must contain a world folder.');
    if (others.length > 0) throw new Error('The archive contains more than one world. Upload them one at a time.');

    const moves = [world.name, ...DIMENSION_SUFFIXES.map((suffix) => world.name + suffix)]
      .filter((folder) => folders.includes(folder))
      .map((folder) => ({ from: `${UPLOAD_DIRECTORY}/${folder}`, to: name + folder.slice(world.name.length) }));
    await renameFiles({ uuid, root: '/', files: moves });
  } finally {
    const [remaining] = await statFiles(uuid, '/', [UPLOAD_DIRECTORY]).catch(() => []);
    if (remaining) await deleteFiles(uuid, '/', [UPLOAD_DIRECTORY], true).catch(() => undefined);
  }
}

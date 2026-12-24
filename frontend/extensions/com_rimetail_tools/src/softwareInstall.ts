import createDirectory from '@/api/server/files/createDirectory.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { pullAndWait } from './software.ts';

export interface DownloadFile {
  url: string;
  name: string;
  size?: number;
}

export type Unpack = (root: string, file: string) => Promise<void>;

const STAGING_DIRECTORY = '.rimetail-install';
const PREVIOUS_DIRECTORY = '.rimetail-previous';
const STAGED_JAR = 'server.jar';
const PACKAGE_ENTRIES = ['libraries', 'quilt-server-launcher.properties'];
const ARGUMENTS_FILE = 'unix_args.txt';

export const isSafeFileName = (name: string): boolean => /^\w[\w.-]*\.(?:jar|zip)$/.test(name);

async function clearDirectory(uuid: string, name: string, permanent: boolean): Promise<void> {
  const [existing] = await statFiles(uuid, '/', [name]);
  if (existing) await deleteFiles(uuid, '/', [name], permanent);
}

async function move(uuid: string, files: { from: string; to: string }[]): Promise<void> {
  for (const file of files) {
    const { renamed } = await renameFiles({ uuid, root: '/', files: [file] });
    if (renamed !== 1) throw new Error(`${file.from} could not be moved.`);
  }
}

async function swapIn(uuid: string, staged: { name: string; target: string }[]): Promise<void> {
  const targets = [...staged.map(({ target }) => target), ARGUMENTS_FILE];
  const existing = (await statFiles(uuid, '/', targets)).map((entry) => entry.name);
  const undo: { from: string; to: string }[] = [];
  await clearDirectory(uuid, PREVIOUS_DIRECTORY, false);
  await createDirectory(uuid, '/', PREVIOUS_DIRECTORY);

  try {
    for (const name of existing) {
      await move(uuid, [{ from: name, to: `${PREVIOUS_DIRECTORY}/${name}` }]);
      undo.unshift({ from: `${PREVIOUS_DIRECTORY}/${name}`, to: name });
    }
    for (const { name, target } of staged) {
      await move(uuid, [{ from: `${STAGING_DIRECTORY}/${name}`, to: target }]);
      undo.unshift({ from: target, to: `${STAGING_DIRECTORY}/${name}` });
    }
  } catch (error) {
    await move(uuid, undo);
    throw error;
  }
}

export async function installFiles(
  uuid: string,
  jarFile: string,
  downloads: DownloadFile[],
  unpack: Unpack,
): Promise<number> {
  const root = `/${STAGING_DIRECTORY}`;
  await clearDirectory(uuid, STAGING_DIRECTORY, true);
  await createDirectory(uuid, '/', STAGING_DIRECTORY);

  try {
    for (const { url, name, size } of downloads) {
      await pullAndWait(uuid, root, url, name);
      const [file] = await statFiles(uuid, root, [name]);
      if (!file?.file || file.size === 0 || (size !== undefined && file.size !== size)) {
        throw new Error('The download is not complete. The old server file is untouched.');
      }
    }
    for (const { name } of downloads.filter((download) => download.name.endsWith('.zip'))) await unpack(root, name);

    const loose = downloads.map(({ name }) => name).filter((name) => name.endsWith('.jar') && name !== STAGED_JAR);
    const files = await statFiles(uuid, root, [STAGED_JAR, ...PACKAGE_ENTRIES, ...loose]);
    const jar = files.find((entry) => entry.name === STAGED_JAR && entry.file);
    if (!jar) throw new Error('The download has no server file. The old server file is untouched.');

    await swapIn(
      uuid,
      files.map(({ name }) => ({ name, target: name === STAGED_JAR ? jarFile : name })),
    );
    await deleteFiles(uuid, '/', [PREVIOUS_DIRECTORY]).catch(() => undefined);

    return jar.size;
  } finally {
    await clearDirectory(uuid, STAGING_DIRECTORY, true).catch(() => undefined);
  }
}

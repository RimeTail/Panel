import createDirectory from '@/api/server/files/createDirectory.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import loadDirectory from '@/api/server/files/loadDirectory.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { DEFAULT_MOTD } from './motd.ts';
import { PROPERTIES_FILE, readProperties, readProperty, uploadInChunks, writeProperty } from './worlds.ts';

export const ICON_SIZE = 64;
export const MAX_PACK_BYTES = 250 * 1024 * 1024;
export const PACK_DIRECTORY = '.rimetail-packs';

const ICON_FILE = 'server-icon.png';
const END_RECORD_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const END_RECORD_BYTES = 22;
const ENTRY_BYTES = 46;
const MAX_COMMENT_BYTES = 65_535;

const packLink = /\/api\/rimetail-pack\/[0-9a-f]{8}\/([0-9a-f]{40}\.zip)$/;

export interface ResourcePack {
  url: string;
  fileName: string | null;
  size: number | null;
  modified: Date | null;
}

export interface TextSettings {
  motd: string;
  required: boolean;
  prompt: string;
}

export interface Customization extends TextSettings {
  pack: ResourcePack | null;
}

function readPrompt(value: string | null): string {
  if (!value) return '';
  try {
    const content: unknown = JSON.parse(value);
    if (typeof content === 'string') return content;
    if (content && typeof content === 'object' && Object.keys(content).join() === 'text') {
      return String((content as { text: unknown }).text);
    }
  } catch {
    return value;
  }

  return value;
}

function writePrompt(prompt: string): string {
  const text = prompt.trim();
  if (!text) return '';
  if (/^[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return text;
    } catch {
      return JSON.stringify({ text });
    }
  }

  return JSON.stringify({ text });
}

async function readPack(uuid: string, url: string | null): Promise<ResourcePack | null> {
  if (!url) return null;
  const fileName = packLink.exec(url)?.[1] ?? null;
  if (!fileName) return { url, fileName, size: null, modified: null };

  const [file] = await statFiles(uuid, `/${PACK_DIRECTORY}`, [fileName]).catch(() => []);

  return { url, fileName, size: file?.size ?? null, modified: file?.modified ?? null };
}

export async function readCustomization(uuid: string): Promise<Customization> {
  const properties = await readProperties(uuid);

  return {
    motd: readProperty(properties, 'motd') ?? DEFAULT_MOTD,
    required: readProperty(properties, 'require-resource-pack') === 'true',
    prompt: readPrompt(readProperty(properties, 'resource-pack-prompt')),
    pack: await readPack(uuid, readProperty(properties, 'resource-pack')),
  };
}

async function updateProperties(uuid: string, values: Record<string, string>): Promise<void> {
  const properties = Object.entries(values).reduce(
    (content, [key, value]) => writeProperty(content, key, value),
    await readProperties(uuid),
  );
  await saveFileContent(uuid, PROPERTIES_FILE, properties);
}

export async function saveTextSettings(uuid: string, before: TextSettings, after: TextSettings): Promise<void> {
  const values: Record<string, string> = {};
  if (after.motd !== before.motd) values.motd = after.motd;
  if (after.required !== before.required) values['require-resource-pack'] = String(after.required);
  if (after.prompt !== before.prompt) values['resource-pack-prompt'] = writePrompt(after.prompt);

  await updateProperties(uuid, values);
}

export async function readIcon(uuid: string): Promise<Blob | null> {
  const [icon] = await statFiles(uuid, '/', [ICON_FILE]);
  if (!icon?.file) return null;

  return new Blob([await getFileContent(uuid, `/${ICON_FILE}`)], { type: 'image/png' });
}

export const saveIcon = (uuid: string, icon: Blob) => saveFileContent(uuid, `/${ICON_FILE}`, icon);
export const deleteIcon = (uuid: string) => deleteFiles(uuid, '/', [ICON_FILE]);

export async function isResourcePack(file: Blob): Promise<boolean> {
  const tailStart = Math.max(0, file.size - END_RECORD_BYTES - MAX_COMMENT_BYTES);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - END_RECORD_BYTES;
  while (end >= 0 && tail.getUint32(end, true) !== END_RECORD_SIGNATURE) end--;
  if (end < 0) return false;

  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  const directory = new DataView(await file.slice(start, start + size).arrayBuffer());
  const decoder = new TextDecoder();
  for (let position = 0; position + ENTRY_BYTES <= directory.byteLength;) {
    if (directory.getUint32(position, true) !== ENTRY_SIGNATURE) return false;
    const nameLength = directory.getUint16(position + 28, true);
    const nameStart = position + ENTRY_BYTES;
    if (nameStart + nameLength > directory.byteLength) return false;
    if (decoder.decode(new Uint8Array(directory.buffer, nameStart, nameLength)) === 'pack.mcmeta') return true;
    position =
      nameStart + nameLength + directory.getUint16(position + 30, true) + directory.getUint16(position + 32, true);
  }

  return false;
}

async function sha1(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', await file.arrayBuffer());

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function uploadPack(
  uuid: string,
  shortId: string,
  file: File,
  previous: ResourcePack | null,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const hash = await sha1(file);
  const fileName = `${hash}.zip`;
  const root = `/${PACK_DIRECTORY}`;

  const [directory] = await statFiles(uuid, '/', [PACK_DIRECTORY]);
  if (!directory) await createDirectory(uuid, '/', PACK_DIRECTORY);

  const [existing] = await statFiles(uuid, root, [fileName]).catch(() => []);
  if (existing?.size !== file.size) await uploadInChunks(uuid, root, fileName, file, onProgress, signal);

  await updateProperties(uuid, {
    'resource-pack': `${window.location.origin}/api/rimetail-pack/${shortId}/${fileName}`,
    'resource-pack-sha1': hash,
  });

  const { entries } = await loadDirectory(uuid, root, 1, 'name_asc');
  const outdated = entries.data
    .map(({ name }) => name)
    .filter((name) => name !== fileName && name !== previous?.fileName);
  if (outdated.length > 0) await deleteFiles(uuid, root, outdated, true).catch(() => undefined);
}

export async function deletePack(uuid: string): Promise<void> {
  await updateProperties(uuid, { 'resource-pack': '', 'resource-pack-sha1': '', 'require-resource-pack': 'false' });
  const [directory] = await statFiles(uuid, '/', [PACK_DIRECTORY]);
  if (directory) await deleteFiles(uuid, '/', [PACK_DIRECTORY], true);
}

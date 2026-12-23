import { axiosInstance } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';

export const softwareIds = ['paper', 'purpur', 'folia', 'fabric', 'vanilla'] as const;
export type SoftwareId = (typeof softwareIds)[number];

export interface AddonKind {
  directory: 'plugins' | 'mods';
  loaders: string[];
}

export interface InstalledSoftware {
  software: SoftwareId;
  version: string;
}

interface Download {
  url: string;
  java: number;
}

const MARKER_FILE = '.rimetail-software.json';
const INCOMING_FILE = '.rimetail-server.jar.download';
const PREVIOUS_FILE = '.rimetail-server.jar.old';

const paperAddons: AddonKind = { directory: 'plugins', loaders: ['paper', 'spigot', 'bukkit'] };
const purpurAddons: AddonKind = { directory: 'plugins', loaders: ['purpur', 'paper', 'spigot', 'bukkit'] };
const foliaAddons: AddonKind = { directory: 'plugins', loaders: ['folia'] };
const spigotAddons: AddonKind = { directory: 'plugins', loaders: ['spigot', 'bukkit'] };
const bungeeAddons: AddonKind = { directory: 'plugins', loaders: ['bungeecord'] };

export const softwareNames: Record<SoftwareId, string> = {
  paper: 'Paper',
  purpur: 'Purpur',
  folia: 'Folia',
  fabric: 'Fabric',
  vanilla: 'Vanilla',
};

const softwareAddons: Record<SoftwareId, AddonKind | null> = {
  paper: paperAddons,
  purpur: purpurAddons,
  folia: foliaAddons,
  fabric: { directory: 'mods', loaders: ['fabric'] },
  vanilla: null,
};

export type SoftwareGroup = 'plugins' | 'mods' | 'plain';

export const softwareGroup = (software: SoftwareId): SoftwareGroup => softwareAddons[software]?.directory ?? 'plain';

const eggSoftware: Record<string, SoftwareId | null> = {
  Paper: 'paper',
  Purpur: 'purpur',
  'Purpur-Geyser-Floodgate': 'purpur',
  Folia: 'folia',
  Fabric: 'fabric',
  'Vanilla Minecraft': 'vanilla',
};

const fixedEggAddons: Record<string, AddonKind> = {
  Leaf: purpurAddons,
  CanvasMC: foliaAddons,
  Spigot: spigotAddons,
  Arclight: spigotAddons,
  MohistMC: spigotAddons,
  Velocity: { directory: 'plugins', loaders: ['velocity'] },
  Bungeecord: bungeeAddons,
  Waterfall: { directory: 'plugins', loaders: ['waterfall', 'bungeecord'] },
  Quilt: { directory: 'mods', loaders: ['quilt', 'fabric'] },
  'Forge Enhanced': { directory: 'mods', loaders: ['forge'] },
  NeoForge: { directory: 'mods', loaders: ['neoforge'] },
};

export const hasSpigotPlugins = (kind: AddonKind): boolean => kind.loaders.includes('spigot');

const pluginSoftware: SoftwareId[] = ['paper', 'purpur', 'folia'];

export const changesWorldFormat = (from: SoftwareId | null, to: SoftwareId): boolean =>
  from !== null && pluginSoftware.includes(from) !== pluginSoftware.includes(to);

export const canSwitchSoftware = (eggName: string): boolean => eggName in eggSoftware;

export const isSupportedEgg = (eggName: string): boolean => canSwitchSoftware(eggName) || eggName in fixedEggAddons;

export const isModpackEgg = (eggName: string): boolean => eggName === 'Modrinth Generic';

const packEggs = ['Modrinth Generic', 'CurseForge Generic', 'FTB Server'];
const proxyEggs = ['Velocity', 'Bungeecord', 'Waterfall'];

export const hasWorlds = (eggName: string): boolean =>
  (isSupportedEgg(eggName) && !proxyEggs.includes(eggName)) ||
  packEggs.includes(eggName) ||
  eggName === 'SpongeVanilla';

export const canHaveAddress = (eggName: string): boolean => hasWorlds(eggName) || proxyEggs.includes(eggName);

export const softwareOfEgg = (eggName: string): SoftwareId | null => eggSoftware[eggName] ?? null;

export function addonsFor(eggName: string, installed: InstalledSoftware | null): AddonKind | null {
  const software = installed?.software ?? softwareOfEgg(eggName);

  return software ? softwareAddons[software] : (fixedEggAddons[eggName] ?? null);
}

export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`${new URL(url).hostname}: ${response.status}`);

  return response.json();
}

const isRelease = (version: string): boolean => /^\d+(?:\.\d+)+$/.test(version);

export async function fetchVersions(software: SoftwareId): Promise<string[]> {
  switch (software) {
    case 'paper':
    case 'folia': {
      const project = await fetchJson<{ versions: Record<string, string[]> }>(
        `https://fill.papermc.io/v3/projects/${software}`,
      );
      return Object.values(project.versions).flat().filter(isRelease);
    }
    case 'purpur': {
      const project = await fetchJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur');
      return project.versions.filter(isRelease).reverse();
    }
    case 'fabric': {
      const versions = await fetchJson<{ version: string; stable: boolean }[]>(
        'https://meta.fabricmc.net/v2/versions/game',
      );
      return versions.filter((entry) => entry.stable).map((entry) => entry.version);
    }
    case 'vanilla': {
      const manifest = await fetchJson<{ versions: { id: string; type: string }[] }>(
        'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      );
      const releases = manifest.versions.filter((entry) => entry.type === 'release').map((entry) => entry.id);
      const oldest = releases.indexOf('1.8');
      return oldest === -1 ? releases : releases.slice(0, oldest + 1);
    }
  }
}

export function javaFor(version: string): number {
  const [major, minor = 0, patch = 0] = version.split('.').map(Number);
  if (major >= 26) return 25;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 17) return 17;

  return 8;
}

async function findDownload(software: SoftwareId, version: string): Promise<Download> {
  const java = javaFor(version);

  switch (software) {
    case 'paper':
    case 'folia': {
      const build = await fetchJson<{ downloads: Record<string, { url: string }> }>(
        `https://fill.papermc.io/v3/projects/${software}/versions/${version}/builds/latest`,
      );
      return { url: build.downloads['server:default'].url, java };
    }
    case 'purpur':
      return { url: `https://api.purpurmc.org/v2/purpur/${version}/latest/download`, java };
    case 'fabric': {
      const [loaders, installers] = await Promise.all([
        fetchJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/loader'),
        fetchJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/installer'),
      ]);
      const loader = loaders.find((entry) => entry.stable) ?? loaders[0];
      const installer = installers.find((entry) => entry.stable) ?? installers[0];
      return {
        url: `https://meta.fabricmc.net/v2/versions/loader/${version}/${loader.version}/${installer.version}/server/jar`,
        java,
      };
    }
    case 'vanilla': {
      const manifest = await fetchJson<{ versions: { id: string; url: string }[] }>(
        'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      );
      const entry = manifest.versions.find((candidate) => candidate.id === version);
      if (!entry) throw new Error(`Minecraft ${version} was not found`);
      const details = await fetchJson<{
        downloads: { server?: { url: string } };
        javaVersion?: { majorVersion: number };
      }>(entry.url);
      if (!details.downloads.server) throw new Error(`Minecraft ${version} has no server download`);
      return { url: details.downloads.server.url, java: Math.max(java, details.javaVersion?.majorVersion ?? java) };
    }
  }
}

export function pickJavaImage(images: Record<string, string>, java: number): string | null {
  const candidates = Object.values(images)
    .map((image) => ({ image, version: Number(/java_(\d+)$/.exec(image)?.[1]) }))
    .filter((candidate) => candidate.version >= java)
    .sort((left, right) => left.version - right.version);

  return candidates[0]?.image ?? null;
}

export async function pullAndWait(uuid: string, root: string, url: string, name: string): Promise<void> {
  await axiosInstance.post(`/api/client/servers/${uuid}/files/pull`, { root, url, name, foreground: true });
}

export async function readInstalledSoftware(uuid: string): Promise<InstalledSoftware | null> {
  const [marker] = await statFiles(uuid, '/', [MARKER_FILE]).catch(() => []);
  if (!marker?.file) return null;

  try {
    const content = JSON.parse(await (await getFileContent(uuid, `/${MARKER_FILE}`)).text());
    return softwareIds.includes(content.software) && typeof content.version === 'string' ? content : null;
  } catch {
    return null;
  }
}

async function renameFile(uuid: string, from: string, to: string): Promise<void> {
  const { renamed } = await renameFiles({ uuid, root: '/', files: [{ from, to }] });
  if (renamed !== 1) throw new Error(`${from} could not be renamed to ${to}.`);
}

async function replaceServerFile(uuid: string, jarFile: string): Promise<void> {
  const existing = await statFiles(uuid, '/', [jarFile, PREVIOUS_FILE]);
  const hasCurrent = existing.some((entry) => entry.name === jarFile && entry.file);
  if (hasCurrent) {
    if (existing.some((entry) => entry.name === PREVIOUS_FILE)) await deleteFiles(uuid, '/', [PREVIOUS_FILE]);
    await renameFile(uuid, jarFile, PREVIOUS_FILE);
  }

  try {
    await renameFile(uuid, INCOMING_FILE, jarFile);
  } catch (error) {
    if (hasCurrent) await renameFile(uuid, PREVIOUS_FILE, jarFile);
    throw error;
  }

  if (hasCurrent) await deleteFiles(uuid, '/', [PREVIOUS_FILE]).catch(() => undefined);
}

export async function installSoftware(
  uuid: string,
  jarFile: string,
  software: SoftwareId,
  version: string,
): Promise<{ java: number }> {
  const download = await findDownload(software, version);

  await pullAndWait(uuid, '/', download.url, INCOMING_FILE);
  const [incoming] = await statFiles(uuid, '/', [INCOMING_FILE]);
  if (!incoming?.file || incoming.size === 0)
    throw new Error('The download is empty. The old server file is untouched.');

  await replaceServerFile(uuid, jarFile);
  await saveFileContent(uuid, `/${MARKER_FILE}`, JSON.stringify({ software, version } satisfies InstalledSoftware));

  return { java: download.java };
}

import { axiosInstance } from '@/api/axios.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import getFileLines from '@/api/server/files/getFileLines.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import getVariables from '@/api/server/startup/getVariables.ts';
import { type AddonKind, type SoftwareId, softwareCatalog, softwareIds, softwareOfEgg } from './softwareCatalog.ts';
import { type DownloadFile, installFiles, isSafeFileName, type Unpack } from './softwareInstall.ts';

export type { AddonKind, SoftwareId };

export interface InstalledSoftware {
  software: SoftwareId | null;
  version: string | null;
}

interface Marker {
  software: SoftwareId;
  version: string;
  size?: number;
}

export interface VersionChoices {
  recommended: string | null;
  common: string[];
  all: string[];
}

interface Download {
  files: DownloadFile[];
  java: number;
}

interface CatalogueBuild {
  type: string;
  java: number;
  latest: {
    experimental: boolean;
    installation: { type: string; url?: string; file?: string; size?: number }[][];
  };
}

const MARKER_FILE = '.rimetail-software.json';
const DEFAULT_JAR = 'server.jar';
const LOG_DIRECTORY = '/logs';
const LOG_FILE = 'latest.log';
const LOG_LINES = 200;
const COMMON_LINES = 5;
const PURPUR_CHECKED = 8;
const STABLE_CHANNELS = 'channel=STABLE&channel=RECOMMENDED';

const fixedEggAddons: Record<string, AddonKind> = {
  NeoForge: { directory: 'mods', loaders: ['neoforge'] },
};

export const isProxy = (kind: AddonKind): boolean =>
  kind.loaders.some((loader) => loader === 'velocity' || loader === 'bungeecord');

export const hasSpigotPlugins = (kind: AddonKind): boolean => kind.loaders.includes('spigot');

export const canSwitchSoftware = (eggName: string): boolean => softwareOfEgg(eggName) !== null;

export const isSupportedEgg = (eggName: string): boolean => canSwitchSoftware(eggName) || eggName in fixedEggAddons;

export const isModpackEgg = (eggName: string): boolean => eggName === 'Modrinth Generic';

const botEggs = ['Node.js', 'Python', 'Rust'];

export const isBotEgg = (eggName: string): boolean => botEggs.includes(eggName);

const packEggs = ['Modrinth Generic', 'CurseForge Generic', 'FTB Server'];
const proxyEggs = ['Velocity', 'Bungeecord', 'Waterfall'];

export const hasWorlds = (eggName: string): boolean =>
  (isSupportedEgg(eggName) && !proxyEggs.includes(eggName)) || packEggs.includes(eggName);

export const canHaveAddress = (eggName: string): boolean => hasWorlds(eggName) || proxyEggs.includes(eggName);

export function addonsFor(eggName: string, installed: InstalledSoftware | null): AddonKind | null {
  const software = installed?.software ?? softwareOfEgg(eggName);

  return software ? softwareCatalog[software].addons : (fixedEggAddons[eggName] ?? null);
}

export async function fetchJson<T>(url: string, signal?: AbortSignal, request?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, { ...request, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`${new URL(url).hostname}: ${response.status}`);

  return response.json();
}

const isRelease = (version: string): boolean => /^\d+(?:\.\d+)+$/.test(version);

const compareVersions = (left: string, right: string): number => {
  const [leftParts, rightParts] = [left, right].map((version) => version.split('.').map(Number));
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const difference = (rightParts[index] ?? 0) - (leftParts[index] ?? 0);
    if (difference !== 0) return difference;
  }

  return 0;
};

const releaseLine = (version: string): string => version.split('.').slice(0, 2).join('.');

export function chooseVersions(stable: string[]): VersionChoices {
  const all = [...new Set(stable.filter(isRelease))].sort(compareVersions);
  const newestOfLine = all.filter(
    (version, index) => index === 0 || releaseLine(version) !== releaseLine(all[index - 1]),
  );

  return { recommended: all[0] ?? null, common: newestOfLine.slice(0, COMMON_LINES), all };
}

async function fetchPaperVersions(project: string): Promise<string[]> {
  const response = await fetch('https://fill.papermc.io/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query:
        'query ($project: String!) { project(key: $project) { versions(first: 100) { nodes { key builds(filterBy: { channels: [STABLE, RECOMMENDED] }, last: 1) { nodes { number } } } } } }',
      variables: { project },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`fill.papermc.io: ${response.status}`);
  const { data } = (await response.json()) as {
    data?: { project?: { versions: { nodes: { key: string; builds: { nodes: unknown[] } }[] } } };
  };
  if (!data?.project) throw new Error('fill.papermc.io did not return any versions.');

  return data.project.versions.nodes.filter((version) => version.builds.nodes.length > 0).map((version) => version.key);
}

async function fetchPurpurVersions(): Promise<string[]> {
  const project = await fetchJson<{ versions: string[]; metadata?: { current?: string } }>(
    'https://api.purpurmc.org/v2/purpur',
  );
  const newest = project.metadata?.current;
  const released = project.versions
    .filter(isRelease)
    .filter((version) => !newest || compareVersions(version, newest) >= 0)
    .sort(compareVersions);
  const checks = await Promise.all(
    released.slice(0, PURPUR_CHECKED).map(async (version) => {
      const build = await fetchJson<{ metadata?: { type?: string } }>(
        `https://api.purpurmc.org/v2/purpur/${version}/latest`,
      );
      return build.metadata?.type === 'experimental' ? null : version;
    }),
  );

  return [...checks.filter((version) => version !== null), ...released.slice(PURPUR_CHECKED)];
}

const OLDEST_VERSION = '1.7.10';

async function fetchCatalogue(software: SoftwareId): Promise<Record<string, CatalogueBuild>> {
  const { catalogue } = softwareCatalog[software];
  const { builds } = await fetchJson<{ builds: Record<string, CatalogueBuild> }>(
    `https://mcjars.app/api/v2/builds/${catalogue}`,
  );

  return builds;
}

async function fetchCatalogueVersions(software: SoftwareId): Promise<string[]> {
  const { family, status } = softwareCatalog[software];

  return Object.entries(await fetchCatalogue(software))
    .filter(([, build]) => build.type === 'RELEASE' && (status === 'experimental' || !build.latest.experimental))
    .map(([version]) => version)
    .filter((version) => isRelease(version) && (family === 'proxy' || compareVersions(version, OLDEST_VERSION) <= 0));
}

export async function fetchVersions(software: SoftwareId): Promise<VersionChoices> {
  switch (software) {
    case 'paper':
    case 'folia':
      return chooseVersions(await fetchPaperVersions(software));
    case 'purpur':
      return chooseVersions(await fetchPurpurVersions());
    case 'fabric': {
      const versions = await fetchJson<{ version: string; stable: boolean }[]>(
        'https://meta.fabricmc.net/v2/versions/game',
      );
      return chooseVersions(versions.filter((entry) => entry.stable).map((entry) => entry.version));
    }
    case 'vanilla': {
      const manifest = await fetchJson<{ versions: { id: string; type: string }[] }>(
        'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      );
      const releases = manifest.versions.filter((entry) => entry.type === 'release').map((entry) => entry.id);
      return chooseVersions(releases.filter((version) => compareVersions(version, '1.8') <= 0));
    }
    default:
      return chooseVersions(await fetchCatalogueVersions(software));
  }
}

export function javaFor(version: string): number {
  const [major, minor = 0, patch = 0] = version.split('.').map(Number);
  if (major >= 26) return 25;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 17) return 17;

  return 8;
}

const serverJar = (url: string): DownloadFile[] => [{ url, name: DEFAULT_JAR }];

async function findCatalogueDownload(software: SoftwareId, version: string): Promise<Download> {
  const build = (await fetchCatalogue(software))[version];
  const files = (build?.latest.installation ?? [])
    .flat()
    .filter((step) => step.type === 'download')
    .map(({ url = '', file = '', size }) => ({ url, name: file, size }))
    .filter(({ name }) => !name.startsWith('cache/'));
  if (files.length === 0 || files.some(({ url, name }) => !url.startsWith('https://') || !isSafeFileName(name))) {
    throw new Error(`${softwareCatalog[software].name} ${version} cannot be installed.`);
  }

  return { files, java: build.java };
}

export async function findDownload(software: SoftwareId, version: string): Promise<Download> {
  const java = javaFor(version);

  switch (software) {
    case 'paper':
    case 'folia': {
      const builds = await fetchJson<{ id: number; downloads: Record<string, { url: string }> }[]>(
        `https://fill.papermc.io/v3/projects/${software}/versions/${version}/builds?${STABLE_CHANNELS}`,
      );
      const newest = builds.reduce<(typeof builds)[number] | null>(
        (best, build) => (best && best.id > build.id ? best : build),
        null,
      );
      if (!newest) throw new Error(`${softwareCatalog[software].name} ${version} has no stable build.`);
      return { files: serverJar(newest.downloads['server:default'].url), java };
    }
    case 'purpur':
      return { files: serverJar(`https://api.purpurmc.org/v2/purpur/${version}/latest/download`), java };
    case 'fabric': {
      const [loaders, installers] = await Promise.all([
        fetchJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/loader'),
        fetchJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/installer'),
      ]);
      const loader = loaders.find((entry) => entry.stable) ?? loaders[0];
      const installer = installers.find((entry) => entry.stable) ?? installers[0];
      return {
        files: serverJar(
          `https://meta.fabricmc.net/v2/versions/loader/${version}/${loader.version}/${installer.version}/server/jar`,
        ),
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
      return {
        files: serverJar(details.downloads.server.url),
        java: Math.max(java, details.javaVersion?.majorVersion ?? java),
      };
    }
    default:
      return findCatalogueDownload(software, version);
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

async function readJarFile(uuid: string): Promise<string> {
  const variables = await getVariables(uuid).catch(() => []);

  return variables.find((variable) => variable.envVariable === 'SERVER_JARFILE')?.value || DEFAULT_JAR;
}

async function readMarker(uuid: string): Promise<Marker | null> {
  try {
    const content = JSON.parse(await (await getFileContent(uuid, `/${MARKER_FILE}`)).text());
    return softwareIds.includes(content.software) && typeof content.version === 'string' ? content : null;
  } catch {
    return null;
  }
}

async function readStartedVersion(uuid: string, installedAt: Date | undefined): Promise<string | null> {
  const [log] = await statFiles(uuid, LOG_DIRECTORY, [LOG_FILE]).catch(() => []);
  if (!log?.file || (installedAt && log.modified < installedAt)) return null;

  const { content } = await getFileLines(uuid, `${LOG_DIRECTORY}/${LOG_FILE}`, 1, LOG_LINES).catch(() => ({
    content: '',
  }));

  return /(?:Starting minecraft server version|for Minecraft) (\d+(?:\.\d+)+)/i.exec(content)?.[1] ?? null;
}

export async function readInstalledSoftware(uuid: string, eggName: string): Promise<InstalledSoftware> {
  const jarFile = await readJarFile(uuid);
  const files = await statFiles(uuid, '/', [MARKER_FILE, jarFile]).catch(() => []);
  const jar = files.find((entry) => entry.name === jarFile && entry.file);

  if (canSwitchSoftware(eggName) && files.some((entry) => entry.name === MARKER_FILE && entry.file)) {
    const marker = await readMarker(uuid);
    if (marker && (marker.size === undefined || marker.size === jar?.size)) {
      return { software: marker.software, version: marker.version };
    }
  }

  return { software: softwareOfEgg(eggName), version: await readStartedVersion(uuid, jar?.modified) };
}

export async function installSoftware(
  uuid: string,
  images: Record<string, string>,
  software: SoftwareId,
  version: string,
  unpack: Unpack,
): Promise<{ image: string; java: number }> {
  const [{ files, java }, jarFile] = await Promise.all([findDownload(software, version), readJarFile(uuid)]);
  const image = pickJavaImage(images, java);
  if (!image) {
    throw new Error(
      `${softwareCatalog[software].name} ${version} needs Java ${java}, which this server type does not have.`,
    );
  }
  const size = await installFiles(uuid, jarFile, files, unpack);
  await saveFileContent(uuid, `/${MARKER_FILE}`, JSON.stringify({ software, version, size } satisfies Marker));

  return { image, java };
}

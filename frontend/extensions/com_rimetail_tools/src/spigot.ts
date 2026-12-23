import type { AddonKind } from './software.ts';
import { type ModrinthProject, PAGE_SIZE, type SearchResult, searchProjects } from './modrinth.ts';

const API = 'https://api.spiget.org/v2';
const FIELDS = 'id,name,tag,external,premium,file,icon,testedVersions,downloads';

interface SpigotResource {
  id: number;
  name: string;
  tag: string;
  external?: boolean;
  premium?: boolean;
  file?: { type?: string };
  icon?: { data?: string };
  testedVersions?: string[];
  downloads: number;
}

export interface SpigotProject extends ModrinthProject {
  testedVersions: string[];
}

interface SpigotResult extends SearchResult {
  hits: SpigotProject[];
}

function toProject(resource: SpigotResource): SpigotProject {
  return {
    project_id: String(resource.id),
    slug: String(resource.id),
    title: resource.name,
    description: resource.tag,
    author: '',
    downloads: resource.downloads,
    icon_url: resource.icon?.data ? `data:image/png;base64,${resource.icon.data}` : null,
    page_url: `https://www.spigotmc.org/resources/${resource.id}/`,
    installable: !resource.external && !resource.premium && resource.file?.type === '.jar',
    testedVersions: resource.testedVersions ?? [],
  };
}

export async function searchSpigot(query: string, page: number, signal: AbortSignal): Promise<SpigotResult> {
  const parameters = new URLSearchParams({
    size: String(PAGE_SIZE),
    page: String(page),
    sort: '-downloads',
    fields: FIELDS,
  });
  const path = query ? `search/resources/${encodeURIComponent(query)}` : 'resources/free';
  const response = await fetch(`${API}/${path}?${parameters}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (response.status === 404) return { hits: [], total_hits: 0 };
  if (!response.ok) throw new Error(`api.spiget.org: ${response.status}`);

  const resources: SpigotResource[] = await response.json();
  const pages = Number(response.headers.get('X-Page-Count')) || page;

  return {
    hits: resources.map(toProject),
    total_hits: resources.length < PAGE_SIZE ? (page - 1) * PAGE_SIZE + resources.length : pages * PAGE_SIZE,
  };
}

export const spigotDownload = (projectId: string): string =>
  `${API}/resources/${encodeURIComponent(projectId)}/download`;

export function spigotFileName(title: string): string {
  const name = title
    .normalize('NFKD')
    .split(/[|[(\u2013\u2014]/)[0]
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60);

  return `${name || 'plugin'}.jar`;
}

export const isTestedWith = (testedVersions: string[], gameVersion: string): boolean =>
  testedVersions.some((version) => gameVersion === version || gameVersion.startsWith(`${version}.`));

const comparableTitle = (title: string): string =>
  spigotFileName(title)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export function mergeProjects(modrinth: ModrinthProject[], spigot: SpigotProject[], byDownloads: boolean) {
  const known = new Set(modrinth.map((project) => comparableTitle(project.title)));
  const lists = [
    modrinth.map((project) => ({ ...project, source: 'Modrinth' })),
    spigot
      .filter((project) => !known.has(comparableTitle(project.title)))
      .map((project) => ({ ...project, source: 'SpigotMC' })),
  ];
  if (byDownloads) return lists.flat().sort((left, right) => right.downloads - left.downloads);

  const longest = Math.max(...lists.map((list) => list.length));

  return Array.from({ length: longest }, (_, index) => lists.flatMap((list) => list.slice(index, index + 1))).flat();
}

export async function searchEverywhere(
  query: string,
  kind: AddonKind,
  gameVersion: string | null,
  page: number,
  signal: AbortSignal,
): Promise<SearchResult> {
  const [modrinth, spigot] = await Promise.allSettled([
    searchProjects(query, kind, gameVersion, page, signal),
    searchSpigot(query, page, signal),
  ]);
  signal.throwIfAborted();
  if (modrinth.status === 'rejected' && spigot.status === 'rejected') throw modrinth.reason;

  const spigotHits = spigot.status === 'fulfilled' ? spigot.value.hits : [];

  return {
    hits: mergeProjects(
      modrinth.status === 'fulfilled' ? modrinth.value.hits : [],
      gameVersion ? spigotHits.filter((project) => isTestedWith(project.testedVersions, gameVersion)) : spigotHits,
      !query,
    ),
    total_hits: Math.max(
      modrinth.status === 'fulfilled' ? modrinth.value.total_hits : 0,
      spigot.status === 'fulfilled' ? spigot.value.total_hits : 0,
    ),
    unavailable: modrinth.status === 'rejected' ? 'Modrinth' : spigot.status === 'rejected' ? 'SpigotMC' : undefined,
  };
}

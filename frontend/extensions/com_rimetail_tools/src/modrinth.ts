import { type AddonKind, fetchJson } from './software.ts';

const API = 'https://api.modrinth.com/v2';
export const PAGE_SIZE = 20;

export interface ModrinthProject {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  icon_url: string | null;
  page_url?: string;
  installable?: boolean;
  source?: string;
}

export interface ModrinthFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha512: string };
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: 'release' | 'beta' | 'alpha';
  game_versions: string[];
  loaders: string[];
  date_published: string;
  files: ModrinthFile[];
  dependencies: { project_id: string | null; dependency_type: string }[];
}

export interface SearchResult {
  hits: ModrinthProject[];
  total_hits: number;
  unavailable?: string;
}

async function search(
  query: string,
  facets: string[][],
  gameVersion: string | null,
  page: number,
  signal: AbortSignal,
): Promise<SearchResult> {
  const parameters = new URLSearchParams({
    query,
    facets: JSON.stringify([
      ...facets,
      ['server_side:required', 'server_side:optional'],
      ...(gameVersion ? [[`versions:${gameVersion}`]] : []),
    ]),
    index: query ? 'relevance' : 'downloads',
    limit: String(PAGE_SIZE),
    offset: String((page - 1) * PAGE_SIZE),
  });

  return fetchJson(`${API}/search?${parameters}`, signal);
}

export const searchProjects = (
  query: string,
  kind: AddonKind,
  gameVersion: string | null,
  page: number,
  signal: AbortSignal,
): Promise<SearchResult> =>
  search(
    query,
    [kind.loaders.map((loader) => `categories:${loader}`), [`project_type:${kind.directory.slice(0, -1)}`]],
    gameVersion,
    page,
    signal,
  );

export const searchModpacks = (
  query: string,
  gameVersion: string | null,
  page: number,
  signal: AbortSignal,
): Promise<SearchResult> => search(query, [['project_type:modpack']], gameVersion, page, signal);

export async function fetchPackVersions(projectId: string, gameVersion: string | null): Promise<ModrinthVersion[]> {
  const parameters = new URLSearchParams({ include_changelog: 'false' });
  if (gameVersion) parameters.set('game_versions', JSON.stringify([gameVersion]));

  return fetchJson(`${API}/project/${encodeURIComponent(projectId)}/version?${parameters}`);
}

export async function fetchProjectVersions(
  projectId: string,
  kind: AddonKind,
  gameVersion: string | null,
): Promise<ModrinthVersion[]> {
  const parameters = new URLSearchParams({ loaders: JSON.stringify(kind.loaders), include_changelog: 'false' });
  if (gameVersion) parameters.set('game_versions', JSON.stringify([gameVersion]));

  return fetchJson(`${API}/project/${encodeURIComponent(projectId)}/version?${parameters}`);
}

const postHashes = (path: string, body: object): Promise<Record<string, ModrinthVersion>> =>
  fetchJson(`${API}/${path}`, undefined, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, algorithm: 'sha512' }),
  });

export const fetchVersionsByHash = (hashes: string[]): Promise<Record<string, ModrinthVersion>> =>
  postHashes('version_files', { hashes });

export const fetchNewestReleases = (
  hashes: string[],
  loaders: string[],
  gameVersion: string | null,
): Promise<Record<string, ModrinthVersion>> =>
  postHashes('version_files/update', {
    hashes,
    loaders,
    version_types: ['release'],
    ...(gameVersion ? { game_versions: [gameVersion] } : {}),
  });

export async function fetchProjectTitles(projectIds: string[]): Promise<string[]> {
  if (projectIds.length === 0) return [];

  const projects = await fetchJson<{ title: string }[]>(
    `${API}/projects?${new URLSearchParams({ ids: JSON.stringify(projectIds) })}`,
  );
  return projects.map((project) => project.title);
}

export function primaryFile(version: ModrinthVersion): ModrinthFile | null {
  const jars = version.files.filter((file) => file.filename.endsWith('.jar') && !file.filename.includes('/'));

  return jars.find((file) => file.primary) ?? jars[0] ?? null;
}

export function preferReleases(versions: ModrinthVersion[]): ModrinthVersion[] {
  const releases = versions.filter((version) => version.version_type === 'release');

  return releases.length > 0 ? releases : versions;
}

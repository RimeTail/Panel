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
}

export interface ModrinthFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
}

export interface ModrinthVersion {
  id: string;
  name: string;
  version_number: string;
  version_type: 'release' | 'beta' | 'alpha';
  game_versions: string[];
  date_published: string;
  files: ModrinthFile[];
  dependencies: { project_id: string | null; dependency_type: string }[];
}

export async function searchProjects(
  query: string,
  kind: AddonKind,
  gameVersion: string | null,
  page: number,
  signal: AbortSignal,
): Promise<{ hits: ModrinthProject[]; total_hits: number }> {
  const facets = [
    kind.loaders.map((loader) => `categories:${loader}`),
    ['server_side:required', 'server_side:optional'],
  ];
  if (gameVersion) facets.push([`versions:${gameVersion}`]);

  const parameters = new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    index: query ? 'relevance' : 'downloads',
    limit: String(PAGE_SIZE),
    offset: String((page - 1) * PAGE_SIZE),
  });

  return fetchJson(`${API}/search?${parameters}`, signal);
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

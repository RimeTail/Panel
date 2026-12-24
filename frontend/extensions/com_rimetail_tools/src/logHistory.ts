import type { QueryClient } from '@tanstack/react-query';
import getFileContent from '@/api/server/files/getFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { listEntries } from './files.ts';
import { unpack } from './playerData.ts';
import {
  buildSessions,
  DAY_MS,
  type HistorySummary,
  type LogPart,
  offsetAt,
  parseLog,
  placeCurrentLog,
  shiftPart,
  summarize,
} from './playerSessions.ts';

export interface PlayerHistory extends HistorySummary {
  since: number | null;
  limited: boolean;
  unreadable: number;
}

interface LogFile {
  name: string;
  size: number;
  day: number;
  index: number;
}

const LOG_DIRECTORY = '/logs';
const CURRENT_LOG = 'latest.log';
const MAX_FILES = 120;
const MAX_BYTES = 40 * 1024 * 1024;
const PARALLEL_READS = 6;
const ARCHIVE_CACHE_MS = 30 * 60 * 1000;

const archivePattern = /^(\d{4}-\d{2}-\d{2})-(\d+)\.log\.gz$/;

async function readLog(uuid: string, name: string): Promise<LogPart | null> {
  const bytes = await unpack(await getFileContent(uuid, `${LOG_DIRECTORY}/${name}`));
  const endsMidLine = bytes.length > 0 && bytes[bytes.length - 1] !== 10;

  return parseLog(new TextDecoder().decode(bytes), name !== CURRENT_LOG && endsMidLine);
}

export async function readHistory(
  queryClient: QueryClient,
  uuid: string,
  days: number,
  timeZone: string | null,
  running: boolean,
): Promise<PlayerHistory | null> {
  const [directory] = await statFiles(uuid, '/', [LOG_DIRECTORY.slice(1)]);
  if (!directory?.directory) return null;

  const entries = (await listEntries(uuid, LOG_DIRECTORY)).filter((entry) => entry.file);
  const archives = entries
    .flatMap(({ name, size }): LogFile[] => {
      const match = archivePattern.exec(name);
      const day = match ? Date.parse(`${match[1]}T00:00:00Z`) : Number.NaN;

      return match && Number.isFinite(day) ? [{ name, size, day, index: Number(match[2]) }] : [];
    })
    .sort((left, right) => right.day - left.day || right.index - left.index);
  const current = entries.find((entry) => entry.name === CURRENT_LOG);
  if (!current && archives.length === 0) return null;

  const currentPart = current ? await readLog(uuid, CURRENT_LOG).catch(() => undefined) : null;
  const placed = current && currentPart ? placeCurrentLog(currentPart, current.modified, timeZone) : null;
  const now = Date.now() + (placed?.offset ?? offsetAt(new Date(), timeZone ?? undefined));
  const from = Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;

  const wanted = archives.filter(({ day }) => day >= from - DAY_MS);
  let bytes = 0;
  const cutAt = wanted.findIndex(({ size }, index) => index >= MAX_FILES || (bytes += size) > MAX_BYTES);
  const chosen = cutAt === -1 ? wanted : wanted.slice(0, cutAt);
  const parts: LogPart[] = [];
  for (let start = 0; start < chosen.length; start += PARALLEL_READS) {
    const group = await Promise.all(
      chosen.slice(start, start + PARALLEL_READS).map(async ({ name, size, day }) => {
        const part = await queryClient
          .fetchQuery({
            queryKey: ['rimetail', 'player-log', uuid, name, size],
            queryFn: () => readLog(uuid, name),
            staleTime: ARCHIVE_CACHE_MS,
            gcTime: ARCHIVE_CACHE_MS,
          })
          .catch((): LogPart => ({ from: 0, until: 0, events: [], cut: true }));

        return part ? shiftPart(part, day) : null;
      }),
    );
    parts.push(...group.filter((part) => part !== null));
  }
  parts.reverse();
  if (placed) parts.push(placed.part);

  return {
    ...summarize(buildSessions(parts, running && placed ? now : null), from, now),
    since: parts.length > 0 && parts[0].from > from ? parts[0].from : null,
    limited: cutAt !== -1,
    unreadable: Number(currentPart === undefined) + parts.filter((part) => part.cut).length,
  };
}

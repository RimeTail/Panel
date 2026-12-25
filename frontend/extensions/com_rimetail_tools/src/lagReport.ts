import type { ServerStore } from '@/stores/server.ts';
import { SocketEvent, SocketRequest } from '@/plugins/websocket/useWebsocketEvent.ts';
import type { TextKey } from './text.ts';
import { fetchJson } from './software.ts';

export const MEASURE_SECONDS = 30;

const SPARK_URL = 'https://spark.lucko.me';
const UPLOAD_SECONDS = 45;
const TICK_BUDGET_MS = 50;
const SHOWN_SOURCES = 8;
const SHOWN_CHUNKS = 5;
const SHOWN_KINDS = 3;
const CHUNK_SIZE = 16;
const MIN_SHARE = 0.005;

interface RawNode {
  className?: string;
  methodName?: string;
  methodDesc?: string;
  times?: number[];
  childrenRefs?: number[];
}

interface RawChunk {
  x?: number;
  z?: number;
  totalEntities?: number;
  entityCounts?: Record<string, number>;
}

interface RawTimes {
  median?: number;
  percentile95?: number;
}

export interface RawReport {
  threads?: { children?: RawNode[]; childrenRefs?: number[] }[];
  classSources?: Record<string, string>;
  methodSources?: Record<string, string>;
  metadata?: {
    numberOfTicks?: number;
    endTime?: number;
    platformStatistics?: {
      tps?: { last1m?: number };
      mspt?: { last1m?: RawTimes };
      playerCount?: number;
      world?: {
        worlds?: { name?: string; totalEntities?: number; regions?: { chunks?: RawChunk[] }[] }[];
      };
    };
  };
}

export interface LagSource {
  name: string | null;
  area: TextKey | null;
  milliseconds: number;
  share: number;
}

export interface WorldLoad {
  name: string;
  entities: number;
  kinds: { name: string; count: number }[];
}

export interface BusyChunk {
  world: string;
  x: number;
  z: number;
  entities: number;
}

export type Verdict = 'good' | 'tight' | 'bad';

export interface LagReport {
  url: string;
  measuredAt: Date | null;
  verdict: Verdict;
  tps: number | null;
  mspt: number | null;
  msptWorst: number | null;
  players: number | null;
  sources: LagSource[];
  worlds: WorldLoad[];
  chunks: BusyChunk[];
}

export type MeasureResult = { code: string } | { problem: TextKey };

const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const linkPattern = /spark\.lucko\.me\/([A-Za-z0-9]{6,32})(?![A-Za-z0-9])/;
const unknownCommandPattern = /Unknown (?:or incomplete )?command|spark<--\[HERE\]/i;
const busyPattern = /profiler is already running/i;
const waitPattern = /^(?:waitUntilNextTick|recordTaskExecutionTimeWhileWaiting|waitForTasks)$/;
const sleepPattern = /^(?:park|parkNanos|parkUntil|sleep|wait|yield|onSpinWait)$/;
const platformPattern = /^(?:minecraft|java|paper|purpur|folia|craftbukkit|spark|fabricloader|forge|neoforge)$/i;

const areas: { key: TextKey; matches: (className: string, methodName: string) => boolean }[] = [
  {
    key: 'lagEntities',
    matches: (_, method) => /^(?:tickEntities|guardEntityTick|tickNonPassenger|tickPassenger)$/.test(method),
  },
  { key: 'lagBlockEntities', matches: (_, method) => method === 'tickBlockEntities' },
  {
    key: 'lagRedstone',
    matches: (name, method) => (name.endsWith('.LevelTicks') && method === 'tick') || method === 'runBlockEvents',
  },
  {
    key: 'lagSaving',
    matches: (_, method) => /^(?:saveEverything|autoSave|saveAllChunks|saveIncrementally)$/.test(method),
  },
  {
    key: 'lagChunks',
    matches: (name) => /\.(?:ServerChunkCache|ChunkMap|ChunkHolderManager|ChunkTaskScheduler)$/.test(name),
  },
  {
    key: 'lagPlayers',
    matches: (name) => /\.(?:ServerGamePacketListenerImpl|ServerConnectionListener|PacketProcessor)$/.test(name),
  },
];

const sum = (values: number[] = []): number => values.reduce((total, value) => total + value, 0);
const outerClass = (name: string): string => name.split('$$Lambda')[0];
const readable = (name: string): string => name.replace(/^minecraft:/, '').replaceAll('_', ' ');

const toNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function measureSources(report: RawReport): LagSource[] {
  const { threads = [], classSources = {}, methodSources = {} } = report;
  const ticks = Math.max(report.metadata?.numberOfTicks ?? 0, 1);
  const knowsWaiting = threads.some(({ children = [] }) =>
    children.some(({ methodName = '' }) => waitPattern.test(methodName)),
  );
  const totals = new Map<string, { name: string | null; area: TextKey | null; time: number }>();

  const add = (name: string | null, area: TextKey | null, time: number) => {
    const key = name === null ? `area:${area}` : `source:${name}`;
    const entry = totals.get(key) ?? { name, area, time: 0 };
    entry.time += time;
    totals.set(key, entry);
  };

  const pluginOf = ({ className = '', methodName = '', methodDesc = '' }: RawNode): string | null => {
    const owner = methodSources[`${className};${methodName};${methodDesc}`] ?? classSources[outerClass(className)];

    return owner && !platformPattern.test(owner) ? owner : null;
  };

  for (const { children: nodes = [], childrenRefs: roots = [] } of threads) {
    const visit = (index: number, plugin: string | null, area: TextKey | null, isWaiting: boolean) => {
      const node = nodes[index];
      if (!node) return;
      const { className = '', methodName = '', childrenRefs = [] } = node;
      const waiting = isWaiting || waitPattern.test(methodName);
      if (waiting && sleepPattern.test(methodName)) return;

      const owner = plugin ?? pluginOf(node);
      const place = area ?? areas.find(({ matches }) => matches(className, methodName))?.key ?? null;
      const inside = sum(childrenRefs.map((child) => sum(nodes[child]?.times)));
      const own = Math.max(sum(node.times) - inside, 0);
      const isNative = className === 'native' && !owner && !place;
      if (own > 0 && !isNative) add(owner, owner ? null : (place ?? 'lagOther'), own);
      for (const child of childrenRefs) visit(child, owner, place, waiting);
    };
    for (const root of roots) visit(root, null, null, !knowsWaiting);
  }

  const busy = sum([...totals.values()].map(({ time }) => time));

  return [...totals.values()]
    .map(({ name, area, time }) => ({ name, area, milliseconds: time / ticks, share: busy > 0 ? time / busy : 0 }))
    .filter(({ share }) => share >= MIN_SHARE)
    .sort((left, right) => right.milliseconds - left.milliseconds)
    .slice(0, SHOWN_SOURCES);
}

function judge(tps: number | null, mspt: number | null, worst: number | null): Verdict {
  if ((tps !== null && tps < 18) || (mspt !== null && mspt >= TICK_BUDGET_MS)) return 'bad';
  if ((tps !== null && tps < 19.5) || (mspt !== null && mspt >= 35) || (worst !== null && worst >= TICK_BUDGET_MS)) {
    return 'tight';
  }

  return 'good';
}

export function buildReport(code: string, raw: RawReport): LagReport {
  const platform = raw.metadata?.platformStatistics;
  const tps = toNumber(platform?.tps?.last1m);
  const mspt = toNumber(platform?.mspt?.last1m?.median);
  const msptWorst = toNumber(platform?.mspt?.last1m?.percentile95);
  const worlds: WorldLoad[] = [];
  const chunks: BusyChunk[] = [];

  for (const { name = '', totalEntities = 0, regions = [] } of platform?.world?.worlds ?? []) {
    const kinds = new Map<string, number>();
    for (const chunk of regions.flatMap((region) => region.chunks ?? [])) {
      for (const [kind, count] of Object.entries(chunk.entityCounts ?? {})) {
        kinds.set(kind, (kinds.get(kind) ?? 0) + count);
      }
      chunks.push({
        world: name,
        x: (chunk.x ?? 0) * CHUNK_SIZE + CHUNK_SIZE / 2,
        z: (chunk.z ?? 0) * CHUNK_SIZE + CHUNK_SIZE / 2,
        entities: chunk.totalEntities ?? 0,
      });
    }
    worlds.push({
      name,
      entities: totalEntities,
      kinds: [...kinds]
        .sort(([, left], [, right]) => right - left)
        .slice(0, SHOWN_KINDS)
        .map(([kind, count]) => ({ name: readable(kind), count })),
    });
  }

  return {
    url: `${SPARK_URL}/${code}`,
    measuredAt: raw.metadata?.endTime ? new Date(raw.metadata.endTime) : null,
    verdict: judge(tps, mspt, msptWorst),
    tps: tps === null ? null : Math.min(tps, 20),
    mspt,
    msptWorst,
    players: toNumber(platform?.playerCount),
    sources: measureSources(raw),
    worlds: worlds.sort((left, right) => right.entities - left.entities),
    chunks: chunks
      .filter(({ entities }) => entities > 0)
      .sort((left, right) => right.entities - left.entities)
      .slice(0, SHOWN_CHUNKS),
  };
}

export const readReport = async (code: string): Promise<LagReport> =>
  buildReport(code, await fetchJson<RawReport>(`${SPARK_URL}/${encodeURIComponent(code)}?raw=1&full=true`));

export function measureLag(
  socket: NonNullable<ServerStore['socketInstance']>,
  signal: AbortSignal,
): Promise<MeasureResult> {
  return new Promise((resolve) => {
    const finish = (result: MeasureResult) => {
      clearTimeout(timer);
      socket.removeListener(SocketEvent.CONSOLE_OUTPUT, onOutput);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onOutput = (output: string) => {
      const line = output.replace(ansiPattern, '');
      const code = linkPattern.exec(line)?.[1];
      if (code) finish({ code });
      else if (unknownCommandPattern.test(line)) finish({ problem: 'lagNoSpark' });
      else if (busyPattern.test(line)) finish({ problem: 'lagBusy' });
    };
    const onAbort = () => finish({ problem: 'lagNoAnswer' });
    const timer = setTimeout(onAbort, (MEASURE_SECONDS + UPLOAD_SECONDS) * 1000);

    signal.addEventListener('abort', onAbort);
    socket.addListener(SocketEvent.CONSOLE_OUTPUT, onOutput);
    socket.send(SocketRequest.SEND_COMMAND, `spark profiler start --timeout ${MEASURE_SECONDS}`);
  });
}

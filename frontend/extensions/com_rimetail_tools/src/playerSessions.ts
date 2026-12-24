export type LogEventKind = 'start' | 'stop' | 'join' | 'leave' | 'disconnect';

export interface LogEvent {
  kind: LogEventKind;
  name: string;
  at: number;
}

export interface LogPart {
  from: number;
  until: number;
  events: LogEvent[];
  cut: boolean;
}

export interface PlayerSession {
  name: string;
  from: number;
  until: number;
  joined: boolean;
}

export interface PlayerTotal {
  name: string;
  playtime: number;
  joins: number;
  lastSeen: number;
}

export interface HistorySummary {
  players: PlayerTotal[];
  days: { at: number; joins: number }[];
  hours: number[];
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const QUARTER_MS = HOUR_MS / 4;
const CLOCK_TOLERANCE_MS = 2 * 60 * 1000;

export const linePattern =
  /^\[(?:\S+ )?(\d{2}):(\d{2}):(\d{2})(?:[.,]\d+)?(?: [A-Z]+)?\]((?: \[[^\]]*\])*)(?: \([^)]*\):?|:) (.*)$/;
const playerPattern =
  /^([.*]?\w{1,16})(?: \(formerly known as [^)]{1,20}\))?(?:( joined the game)|( left the game)|(\[.{0,60}?\] logged in with entity id \d.*)|( lost connection: .*))$/;
const startPattern = /^Starting minecraft server version /;
const stopPattern = /^Stopping server$/;
export const chatThread = 'Chat Thread';

export function readEvent(message: string): { kind: LogEventKind; name: string } | null {
  if (startPattern.test(message)) return { kind: 'start', name: '' };
  if (stopPattern.test(message)) return { kind: 'stop', name: '' };

  const match = playerPattern.exec(message);
  if (!match) return null;
  if (match[3]) return { kind: 'leave', name: match[1] };

  return { kind: match[5] ? 'disconnect' : 'join', name: match[1] };
}

export function parseLog(content: string, cut: boolean): LogPart | null {
  const events: LogEvent[] = [];
  let from: number | null = null;
  let until = 0;
  let day = 0;

  for (const line of content.split(/\r?\n/)) {
    const match = linePattern.exec(line);
    if (!match) continue;

    const time = (Number(match[1]) * 3_600 + Number(match[2]) * 60 + Number(match[3])) * 1_000;
    if (from !== null && until - (day + time) > DAY_MS / 2) day += DAY_MS;
    const at = Math.max(until, day + time);
    from ??= at;
    until = at;

    const event = match[4].includes(chatThread) ? null : readEvent(match[5]);
    if (event) events.push({ ...event, at });
  }

  return from === null ? null : { from, until, events, cut };
}

export const shiftPart = (part: LogPart, offset: number): LogPart => ({
  ...part,
  from: part.from + offset,
  until: part.until + offset,
  events: part.events.map((event) => ({ ...event, at: event.at + offset })),
});

export const offsetAt = (date: Date, timeZone: string | undefined): number => {
  const seconds = Math.floor(date.getTime() / 1_000) * 1_000;

  return Date.parse(`${date.toLocaleString('sv-SE', { timeZone }).replace(' ', 'T')}Z`) - seconds;
};

export function placeCurrentLog(part: LogPart, modified: Date, timeZone: string | null) {
  const align = (wallTime: number) => shiftPart(part, Math.round((wallTime - part.until) / DAY_MS) * DAY_MS);
  if (timeZone) {
    const offset = offsetAt(modified, timeZone);
    return { part: align(modified.getTime() + offset), offset };
  }

  const guess = align(modified.getTime());
  const difference = guess.until - modified.getTime();
  const offset = Math.round(difference / QUARTER_MS) * QUARTER_MS;
  if (Math.abs(difference - offset) <= CLOCK_TOLERANCE_MS) return { part: guess, offset };

  const browserOffset = offsetAt(modified, undefined);
  return { part: align(modified.getTime() + browserOffset), offset: browserOffset };
}

export function buildSessions(parts: LogPart[], onlineUntil: number | null): PlayerSession[] {
  const sessions: PlayerSession[] = [];
  const open = new Map<string, number>();
  const seen = new Set<string>();
  const first = parts[0]?.from ?? 0;
  let last = first;
  let canBeEarlier = true;

  const close = (name: string, until: number) => {
    const from = open.get(name);
    if (from === undefined) return;
    open.delete(name);
    sessions.push({ name, from, until: Math.max(from, until), joined: true });
  };
  const closeAll = (until: number) => {
    for (const name of open.keys()) close(name, until);
  };

  for (const part of parts) {
    if (part.events[0]?.kind === 'start') closeAll(last);
    for (const { kind, name, at } of part.events) {
      if (kind === 'start' || kind === 'stop') {
        closeAll(at);
        canBeEarlier &&= kind !== 'start';
      } else if (kind === 'join') {
        if (!open.has(name)) open.set(name, at);
      } else if (open.has(name)) {
        close(name, at);
      } else if (kind === 'leave' && canBeEarlier && !seen.has(name)) {
        sessions.push({ name, from: first, until: at, joined: false });
      }
      if (name) seen.add(name);
    }
    last = Math.max(last, part.until);
    if (part.cut) {
      closeAll(last);
      canBeEarlier = false;
    }
  }
  closeAll(Math.max(last, onlineUntil ?? last));

  return sessions;
}

export function summarize(sessions: PlayerSession[], from: number, until: number): HistorySummary {
  const players = new Map<string, PlayerTotal>();
  const days = Array.from({ length: Math.max(Math.ceil((until - from) / DAY_MS), 1) }, (_, index) => ({
    at: from + index * DAY_MS,
    joins: 0,
  }));
  const hours = Array.from({ length: 24 }, () => 0);

  for (const session of sessions) {
    const start = Math.max(session.from, from);
    const end = Math.min(session.until, until);
    if (end < start) continue;

    const total = players.get(session.name) ?? { name: session.name, playtime: 0, joins: 0, lastSeen: end };
    total.playtime += end - start;
    total.lastSeen = Math.max(total.lastSeen, end);
    if (session.joined && session.from >= from) {
      total.joins++;
      const day = days[Math.floor((session.from - from) / DAY_MS)];
      if (day) day.joins++;
    }
    players.set(session.name, total);

    for (let time = start; time < end;) {
      const next = Math.min((Math.floor(time / HOUR_MS) + 1) * HOUR_MS, end);
      hours[Math.floor(time / HOUR_MS) % 24] += next - time;
      time = next;
    }
  }

  return {
    players: [...players.values()].sort(
      (left, right) => right.playtime - left.playtime || left.name.localeCompare(right.name),
    ),
    days,
    hours,
  };
}

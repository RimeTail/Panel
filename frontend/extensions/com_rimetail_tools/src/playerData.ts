export type NbtValue = number | bigint | string | NbtValue[] | NbtCompound;
export interface NbtCompound {
  [key: string]: NbtValue;
}

export interface PlayerStats {
  dimension: string | null;
  position: [number, number, number] | null;
  gamemode: string | null;
  level: number | null;
  experience: number | null;
  health: number | null;
  playtime: number | null;
  playerKills: number;
  mobKills: number;
  deaths: number;
  sinceDeath: number | null;
}

const MAX_DEPTH = 64;
const GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'];
const OLD_DIMENSIONS: Record<string, string> = { '-1': 'the_nether', '0': 'overworld', '1': 'the_end' };

export function readNbt(bytes: Uint8Array): NbtCompound {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let offset = 0;

  const advance = (length: number): number => {
    const start = offset;
    if (length < 0 || start + length > bytes.length) throw new Error('The player file is damaged.');
    offset += length;
    return start;
  };
  const readString = (): string => {
    const length = view.getUint16(advance(2));
    const start = advance(length);
    return decoder.decode(bytes.subarray(start, start + length));
  };
  const readMany = <T>(size: number, read: () => T): T[] => {
    const length = Math.max(view.getInt32(advance(4)), 0);
    if (length * size > bytes.length - offset) throw new Error('The player file is damaged.');
    return Array.from({ length }, read);
  };
  const readValue = (type: number, depth: number): NbtValue => {
    if (depth > MAX_DEPTH) throw new Error('The player file is damaged.');
    switch (type) {
      case 1:
        return view.getInt8(advance(1));
      case 2:
        return view.getInt16(advance(2));
      case 3:
        return view.getInt32(advance(4));
      case 4:
        return view.getBigInt64(advance(8));
      case 5:
        return view.getFloat32(advance(4));
      case 6:
        return view.getFloat64(advance(8));
      case 7:
        return readMany(1, () => view.getInt8(advance(1)));
      case 8:
        return readString();
      case 9: {
        const itemType = view.getUint8(advance(1));
        return readMany(itemType === 0 ? 0 : 1, () => (itemType === 0 ? 0 : readValue(itemType, depth + 1)));
      }
      case 10: {
        const compound: NbtCompound = {};
        for (let entryType = view.getUint8(advance(1)); entryType !== 0; entryType = view.getUint8(advance(1))) {
          const name = readString();
          compound[name] = readValue(entryType, depth + 1);
        }
        return compound;
      }
      case 11:
        return readMany(4, () => view.getInt32(advance(4)));
      case 12:
        return readMany(8, () => view.getBigInt64(advance(8)));
      default:
        throw new Error('The player file is damaged.');
    }
  };

  if (view.getUint8(advance(1)) !== 10) throw new Error('The player file is damaged.');
  readString();

  return readValue(10, 0) as NbtCompound;
}

export async function unpack(file: Blob): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const toNumber = (value: NbtValue | undefined): number | null =>
  typeof value === 'number' || typeof value === 'bigint' ? Number(value) : null;

export function describePlayer(player: NbtCompound | null, statistics: unknown): PlayerStats {
  const custom = (statistics as { stats?: Record<string, Record<string, number>> } | null)?.stats?.['minecraft:custom'];
  const position = Array.isArray(player?.Pos) ? player.Pos.map((value) => Math.floor(Number(value))) : [];
  const dimension = player?.Dimension;
  const gamemode = toNumber(player?.playerGameType);

  return {
    dimension:
      typeof dimension === 'string'
        ? dimension.replace(/^minecraft:/, '')
        : (OLD_DIMENSIONS[String(dimension ?? '')] ?? null),
    position: position.length === 3 && position.every(Number.isFinite) ? [position[0], position[1], position[2]] : null,
    gamemode: gamemode === null ? null : (GAMEMODES[gamemode] ?? null),
    level: toNumber(player?.XpLevel),
    experience: toNumber(player?.XpTotal),
    health: toNumber(player?.Health),
    playtime: custom?.['minecraft:play_time'] ?? custom?.['minecraft:play_one_minute'] ?? null,
    playerKills: custom?.['minecraft:player_kills'] ?? 0,
    mobKills: custom?.['minecraft:mob_kills'] ?? 0,
    deaths: custom?.['minecraft:deaths'] ?? 0,
    sinceDeath: custom?.['minecraft:deaths'] ? (custom['minecraft:time_since_death'] ?? null) : null,
  };
}

export function formatTicks(ticks: number): string {
  const seconds = Math.floor(ticks / 20);
  const parts = [
    [Math.floor(seconds / 86_400), 'd'],
    [Math.floor((seconds % 86_400) / 3_600), 'h'],
    [Math.floor((seconds % 3_600) / 60), 'm'],
    [seconds % 60, 's'],
  ] as const;
  const first = parts.findIndex(([amount]) => amount > 0);

  return first === -1
    ? '0s'
    : parts
        .slice(first, first + 3)
        .map(([amount, unit]) => `${amount}${unit}`)
        .join(' ');
}

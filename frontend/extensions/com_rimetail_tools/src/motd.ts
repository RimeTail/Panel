export type MotdFormat = 'l' | 'o' | 'n' | 'm' | 'k';

export interface MotdStyle {
  color: string | null;
  formats: string;
}

export interface MotdCharacter extends MotdStyle {
  character: string;
}

export interface MotdEdit {
  value: string;
  start: number;
  end: number;
}

interface ParsedCharacter extends MotdCharacter {
  index: number;
}

export const DEFAULT_MOTD = 'A Minecraft Server';
export const DEFAULT_COLOR = '#808080';
export const MAX_MOTD_LINES = 2;

export const motdColors = [
  { code: '0', name: 'Black', hex: '#000000' },
  { code: '1', name: 'Dark blue', hex: '#0000aa' },
  { code: '2', name: 'Dark green', hex: '#00aa00' },
  { code: '3', name: 'Dark aqua', hex: '#00aaaa' },
  { code: '4', name: 'Dark red', hex: '#aa0000' },
  { code: '5', name: 'Dark purple', hex: '#aa00aa' },
  { code: '6', name: 'Gold', hex: '#ffaa00' },
  { code: '7', name: 'Gray', hex: '#aaaaaa' },
  { code: '8', name: 'Dark gray', hex: '#555555' },
  { code: '9', name: 'Blue', hex: '#5555ff' },
  { code: 'a', name: 'Green', hex: '#55ff55' },
  { code: 'b', name: 'Aqua', hex: '#55ffff' },
  { code: 'c', name: 'Red', hex: '#ff5555' },
  { code: 'd', name: 'Light purple', hex: '#ff55ff' },
  { code: 'e', name: 'Yellow', hex: '#ffff55' },
  { code: 'f', name: 'White', hex: '#ffffff' },
] as const;

export const motdSymbols = [...'★☆❤♥♦♣♠✔✘»«•►◄▲▼⚡☀☁☂❄☃☠⚔➶✦✧✪✿❀♪♫⚠✉✎⚑⚒⚓☯☮☺☻♛♚♜♞■□▪▫░▒▓→←↑↓∞═║'];

const colorCodes = new Map<string, string>(motdColors.map(({ code, hex }) => [code, hex]));
const plain: MotdStyle = { color: null, formats: '' };

export const colorOf = (style: MotdStyle): string => colorCodes.get(style.color ?? '') ?? DEFAULT_COLOR;

export const normalizeMotd = (value: string): string =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/&([0-9a-fk-or])/gi, '§$1')
    .split('\n')
    .slice(0, MAX_MOTD_LINES)
    .join('\n');

function applyCode(style: MotdStyle, code: string): MotdStyle {
  if (code === 'r') return plain;
  if (colorCodes.has(code)) return { color: code, formats: '' };
  if (!'lonmk'.includes(code)) return style;

  return style.formats.includes(code) ? style : { ...style, formats: style.formats + code };
}

export function parseMotd(value: string): ParsedCharacter[] {
  const characters: ParsedCharacter[] = [];
  let style = plain;
  for (let index = 0; index < value.length;) {
    if (value[index] === '§' && index + 1 < value.length && value[index + 1] !== '\n') {
      style = applyCode(style, value[index + 1].toLowerCase());
      index += 2;
      continue;
    }
    const character = String.fromCodePoint(value.codePointAt(index) ?? 0);
    characters.push({ ...style, character, index });
    index += character.length;
  }

  return characters;
}

function codesBetween(from: MotdStyle, to: MotdStyle): string {
  const loses = [...from.formats].some((format) => !to.formats.includes(format));
  const needsReset = (from.color !== null && to.color === null) || (loses && to.color === null);
  if (needsReset) return ['r', ...to.formats].map((code) => `§${code}`).join('');
  if (from.color !== to.color || loses) return [to.color, ...to.formats].map((code) => `§${code}`).join('');

  return [...to.formats]
    .filter((format) => !from.formats.includes(format))
    .map((code) => `§${code}`)
    .join('');
}

function restyle(value: string, start: number, end: number, change: (style: MotdStyle) => MotdStyle): MotdEdit {
  let style = plain;
  let output = '';
  let newStart = -1;
  let newEnd = -1;
  for (const { character, index, color, formats } of parseMotd(value)) {
    const selected = index >= start && index < end;
    const next = selected ? change({ color, formats }) : { color, formats };
    const isLineBreak = character === '\n';
    if (!isLineBreak) {
      output += codesBetween(style, next);
      style = next;
    }
    if (selected && newStart === -1) newStart = output.length;
    output += character;
    if (selected) newEnd = output.length;
  }

  return { value: output, start: newStart, end: newEnd };
}

const selectedCharacters = (value: string, start: number, end: number): ParsedCharacter[] =>
  parseMotd(value).filter(({ character, index }) => index >= start && index < end && character !== '\n');

export function insertText(value: string, start: number, end: number, text: string): MotdEdit {
  const caret = start + text.length;

  return { value: value.slice(0, start) + text + value.slice(end), start: caret, end: caret };
}

export function setColor(value: string, start: number, end: number, code: string): MotdEdit {
  if (selectedCharacters(value, start, end).length === 0) return insertText(value, start, end, `§${code}`);

  return restyle(value, start, end, ({ formats }) => ({ color: code, formats }));
}

export function toggleFormat(value: string, start: number, end: number, format: MotdFormat): MotdEdit {
  const selected = selectedCharacters(value, start, end);
  if (selected.length === 0) return insertText(value, start, end, `§${format}`);

  const active = selected.every(({ formats }) => formats.includes(format));

  return restyle(value, start, end, ({ color, formats }) => ({
    color,
    formats: active ? formats.replace(format, '') : formats.includes(format) ? formats : formats + format,
  }));
}

export function clearStyle(value: string, start: number, end: number): MotdEdit {
  if (selectedCharacters(value, start, end).length === 0) return insertText(value, start, end, '§r');

  return restyle(value, start, end, () => plain);
}

export function motdLines(value: string): MotdCharacter[][] {
  const lines: MotdCharacter[][] = [[]];
  for (const entry of parseMotd(value)) {
    if (entry.character === '\n') lines.push([]);
    else lines[lines.length - 1].push(entry);
  }

  return lines.slice(0, MAX_MOTD_LINES);
}

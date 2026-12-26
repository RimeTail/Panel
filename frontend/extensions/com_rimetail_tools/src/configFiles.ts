import getFileContent from '@/api/server/files/getFileContent.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import { type ConfigFileId, type ConfigOption, configFiles } from './configOptions.ts';
import { staticText } from './text.ts';
import { readProperty, writeProperty } from './worlds.ts';

export type ConfigValues = Record<string, string>;

export interface ConfigFile {
  id: ConfigFileId;
  values: ConfigValues;
}

interface YamlLine {
  index: number;
  prefix: string;
  value: string;
  comment: string;
}

const yamlEntry = /^( *)(.+?):(?:( +)(.*))?$/;

const unquote = (text: string): string => /^(['"])(.*)\1$/.exec(text)?.[2] ?? text;

function findYamlLine(lines: string[], key: string): YamlLine | null {
  const path = key.split('.');
  let level = 0;
  let parentIndent = -1;
  let ownIndent: number | null = null;
  for (const [index, line] of lines.entries()) {
    const entry = line.trimStart().startsWith('#') ? null : yamlEntry.exec(line);
    if (!entry) continue;
    const indent = entry[1].length;
    if (indent <= parentIndent) return null;
    ownIndent ??= indent;
    if (indent !== ownIndent || unquote(entry[2]) !== path[level]) continue;
    if (level < path.length - 1) {
      level += 1;
      parentIndent = indent;
      ownIndent = null;
      continue;
    }

    const [, value, comment = ''] = /^(.*?)(\s+#.*)?$/.exec((entry[4] ?? '').trimEnd()) ?? [];

    return value ? { index, prefix: `${entry[1]}${entry[2]}:${entry[3]}`, value, comment } : null;
  }

  return null;
}

export function readYamlValue(content: string, key: string): string | null {
  const line = findYamlLine(content.split(/\r?\n/), key);

  return line && unquote(line.value);
}

export function writeYamlValue(content: string, key: string, value: string): string {
  const lines = content.split(/\r?\n/);
  const line = findYamlLine(lines, key);
  if (!line) throw new Error(staticText('configMissing', { name: key }));
  lines[line.index] = `${line.prefix}${value}${line.comment}`;

  return lines.join('\n');
}

export function isUsable(option: ConfigOption, value: string): boolean {
  if (option.kind === 'switch') return value === 'true' || value === 'false';
  if (option.kind === 'select') return option.choices.includes(value);
  const number = Number(value);

  return value.trim() !== '' && Number.isFinite(number) && number >= option.min && number <= option.max;
}

const isYaml = (path: string): boolean => path.endsWith('.yml');

async function readContent(uuid: string, path: string): Promise<string | null> {
  const separator = path.lastIndexOf('/');
  const [file] = await statFiles(uuid, path.slice(0, separator) || '/', [path.slice(separator + 1)]).catch(() => []);

  return file?.file ? (await getFileContent(uuid, path)).text() : null;
}

export async function readConfig(uuid: string): Promise<ConfigFile[]> {
  const found = await Promise.all(
    configFiles.map(async ({ id, path, options }) => {
      const content = await readContent(uuid, path);
      if (content === null) return null;
      const values: ConfigValues = {};
      for (const option of options) {
        const value = isYaml(path) ? readYamlValue(content, option.key) : readProperty(content, option.key);
        if (value !== null && isUsable(option, value)) values[option.key] = value;
      }

      return Object.keys(values).length > 0 ? { id, values } : null;
    }),
  );

  return found.filter((file) => file !== null);
}

export async function saveConfig(uuid: string, id: ConfigFileId, changes: ConfigValues): Promise<void> {
  const file = configFiles.find((candidate) => candidate.id === id);
  if (!file) return;
  const content = await readContent(uuid, file.path);
  if (content === null) throw new Error(staticText('configMissing', { name: file.path }));

  const write = isYaml(file.path) ? writeYamlValue : writeProperty;
  await saveFileContent(
    uuid,
    file.path,
    Object.entries(changes).reduce((current, [key, value]) => write(current, key, value), content),
  );
}

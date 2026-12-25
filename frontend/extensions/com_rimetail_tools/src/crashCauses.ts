import type { TextKey } from './text.ts';

export interface CrashCause {
  key: TextKey;
  values: Record<string, string>;
}

interface Rule {
  key: TextKey;
  pattern: RegExp;
  values?: (match: RegExpExecArray, log: string) => Record<string, string>;
}

const CLASS_FILE_OFFSET = 44;
const SHOWN_CAUSES = 3;
const MAX_LOG_LENGTH = 2_000_000;

const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const jarFile = String.raw`([^'"\\/\n]+?)\.jar`;
const jarName = String.raw`(?:(?:plugins|mods)[\\/](?:\.paper-remapped[\\/])?|Could not load (?:plugin )?')${jarFile}`;
const wrongJavaPattern =
  /has been compiled by a more recent version of the Java Runtime \(class file version (\d+)|class file major version (\d+)/;

const javaFromClassFile = (match: RegExpExecArray): string => String(Number(match[1] ?? match[2]) - CLASS_FILE_OFFSET);

const rules: Rule[] = [
  {
    key: 'causePluginJava',
    pattern: new RegExp(
      `${jarName}[^\\n]*\\n(?!\\[?\\d\\d:\\d\\d)(?:(?!\\n\\[?\\d\\d:\\d\\d)[\\s\\S]){0,4000}?(?:${wrongJavaPattern.source})`,
    ),
    values: (match) => ({ name: match[1], java: String(Number(match[2] ?? match[3]) - CLASS_FILE_OFFSET) }),
  },
  {
    key: 'causeJava',
    pattern: /requires running the server with Java (\d+)|requires (?:at least )?Java (\d+)|needs? Java (\d+) or/i,
    values: (match) => ({ java: match[1] ?? match[2] ?? match[3] }),
  },
  { key: 'causeJava', pattern: wrongJavaPattern, values: (match) => ({ java: javaFromClassFile(match) }) },
  {
    key: 'causeDependency',
    pattern: new RegExp(
      `${jarName}[^\\n]*\\n?[^\\n]*(?:Unknown/missing dependency plugins: \\[([^\\]]+)\\]|UnknownDependencyException: ([\\w, -]+))`,
    ),
    values: (match) => ({ name: match[1], needed: (match[2] ?? match[3]).trim() }),
  },
  {
    key: 'causeDependency',
    pattern: /Mod '([^'\n]+)' \([^)\n]+\)[^\n]* requires [^\n]*? of (?:mod )?'?([\w-]+)'?[^\n]*, which is missing/,
    values: (match) => ({ name: match[1], needed: match[2] }),
  },
  {
    key: 'causeDependency',
    pattern: /Mod ID: '([^'\n]+)', Requested by: '([^'\n]+)'[^\n]*Actual version: '\[MISSING\]'/,
    values: (match) => ({ name: match[2], needed: match[1] }),
  },
  {
    key: 'causeMemory',
    pattern:
      /java\.lang\.OutOfMemoryError|insufficient memory for the Java Runtime|JavaScript heap out of memory|^MemoryError\b/m,
  },
  { key: 'causeDisk', pattern: /No space left on device|Disk quota exceeded|ENOSPC/ },
  { key: 'causePort', pattern: /FAILED TO BIND TO PORT|Address already in use|EADDRINUSE/ },
  { key: 'causeEula', pattern: /You need to agree to the EULA/ },
  {
    key: 'causeNewerWorld',
    pattern:
      /saved with newer version of minecraft|This world was saved with a newer version|Loading a newer world version/i,
  },
  {
    key: 'causeWorldMissing',
    pattern: /Overworld settings missing|Failed to load (?:world|level) data|Exception reading .{0,200}level\.dat/,
  },
  { key: 'causeWorldLocked', pattern: /session\.lock: already locked|already locked \(possibly by other Minecraft/ },
  {
    key: 'causeFrozen',
    pattern: /The server has stopped responding!|Considering it to be crashed, server will forcibly shutdown/,
  },
  {
    key: 'causeJar',
    pattern: /Unable to access jarfile (\S+)|Invalid or corrupt jarfile (\S+)/,
    values: (match) => ({ name: match[1] ?? match[2] }),
  },
  {
    key: 'causeConfig',
    pattern: /Cannot load [^\n]*?plugins[\\/]([^\\/\n]+[\\/][^\n:]+?\.ya?ml)/,
    values: (match) => ({ name: match[1] }),
  },
  {
    key: 'causePluginFailed',
    pattern: /Error occurred while enabling (\S+) v\S*/,
    values: (match) => ({ name: match[1] }),
  },
  {
    key: 'causePluginFailed',
    pattern: new RegExp(`Could not load (?:plugin )?'(?:plugins[\\\\/])?${jarFile}'`),
    values: (match) => ({ name: match[1] }),
  },
  { key: 'causeBotToken', pattern: /An invalid token was provided|TokenInvalid|Improper token has been passed/ },
  { key: 'causeBotIntents', pattern: /Used disallowed intents|PrivilegedIntentsRequired/ },
  {
    key: 'causeModule',
    pattern: /Cannot find (?:module|package) '([^'\n]+)'|ModuleNotFoundError: No module named '([^'\n]+)'/,
    values: (match) => ({ name: match[1] ?? match[2] }),
  },
  {
    key: 'causeSyntax',
    pattern: /^\s*(?:SyntaxError|IndentationError): ([^\n]{1,160})/m,
    values: (match) => ({ error: match[1] }),
  },
];

export function explainCrash(content: string, oomKilled = false): CrashCause[] {
  const log = content.slice(-MAX_LOG_LENGTH).replace(ansiPattern, '').replace(/\r/g, '');
  const causes: CrashCause[] = oomKilled ? [{ key: 'causeMemory', values: {} }] : [];

  for (const { key, pattern, values } of rules) {
    const match = pattern.exec(log);
    if (!match) continue;

    const cause = { key, values: values?.(match, log) ?? {} };
    const isKnown = causes.some(
      (known) =>
        known.key === key ||
        (known.key === 'causePluginJava' && key === 'causeJava') ||
        (key === 'causePluginFailed' && known.values.name === cause.values.name),
    );
    if (!isKnown) causes.push(cause);
  }

  return causes.slice(0, SHOWN_CAUSES);
}

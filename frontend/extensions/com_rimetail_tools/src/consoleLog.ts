import type { Terminal } from '@xterm/xterm';

export type LogLevel = 'error' | 'warning' | 'message';

export interface LogLine {
  level: LogLevel;
  text: string;
}

const UPLOAD_URL = 'https://api.mclo.gs/1/log';
const ANALYSE_URL = 'https://api.mclo.gs/1/analyse';
const MAX_UPLOAD_LINES = 25_000;

const timestampPattern = /^\s*(?:>\s*)?\[?(?:\d{4}-\d\d-\d\d[ T])?\d\d:\d\d:\d\d/;
const errorPattern = /[[/ ](?:ERROR|SEVERE|FATAL)\b[^[\]]*\]|^(?:Error|Exception in thread)\b/;
const warningPattern = /[[/ ](?:WARN|WARNING)\b[^[\]]*\]|^(?:WARNING|WARN)\b/;
const stackTracePattern =
  /^\s+at \S|^\s*\.\.\. \d+ more|^Caused by: |^\s*Suppressed: |^[\w$.]+(?:Exception|Error)(?::|$)/;

let activeTerminal: Terminal | null = null;

export function trackTerminal(terminal: Terminal): void {
  activeTerminal = terminal;
}

export function releaseTerminal(terminal: Terminal): void {
  if (activeTerminal === terminal) activeTerminal = null;
}

export function readTerminal(): string[] {
  if (!activeTerminal) return [];

  const buffer = activeTerminal.buffer.active;
  const lines: string[] = [];

  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;

    const continues = buffer.getLine(row + 1)?.isWrapped ?? false;
    const text = line.translateToString(!continues);
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }

  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();

  return lines;
}

export function classifyLines(lines: string[]): LogLine[] {
  let previous: LogLevel = 'message';

  return lines.map((text) => {
    let level: LogLevel = 'message';
    if (errorPattern.test(text)) level = 'error';
    else if (warningPattern.test(text)) level = 'warning';
    else if (!timestampPattern.test(text) && stackTracePattern.test(text)) {
      level = previous === 'message' ? 'error' : previous;
    }

    previous = level;
    return { level, text };
  });
}

export interface LogProblem {
  message: string;
  solutions: string[];
}

async function sendLog<T>(url: string, lines: string[]): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    body: new URLSearchParams({ content: lines.slice(-MAX_UPLOAD_LINES).join('\n') }),
    signal: AbortSignal.timeout(20_000),
  });
  const result: T & { success?: boolean; error?: string } = await response.json();
  if (result.success === false || !response.ok) throw new Error(result.error || `mclo.gs: ${response.status}`);

  return result;
}

export async function uploadLog(lines: string[]): Promise<string> {
  const { url } = await sendLog<{ url?: string }>(UPLOAD_URL, lines);
  if (!url?.startsWith('https://mclo.gs/')) throw new Error('mclo.gs sent no link.');

  return url;
}

export async function analyseLog(lines: string[]): Promise<LogProblem[]> {
  const { analysis } = await sendLog<{
    analysis?: { problems?: { message: string; solutions?: { message: string }[] }[] };
  }>(ANALYSE_URL, lines);
  const problems = new Map<string, LogProblem>();
  for (const { message, solutions = [] } of analysis?.problems ?? []) {
    problems.set(message, { message, solutions: [...new Set(solutions.map((solution) => solution.message))] });
  }

  return [...problems.values()];
}

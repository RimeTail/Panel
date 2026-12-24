import type { Terminal } from '@xterm/xterm';
import { chatThread, linePattern, readEvent } from './playerSessions.ts';

export type LogCategory = 'chat' | 'command' | 'join' | 'server' | 'warning' | 'error';

export interface LogLine {
  category: LogCategory;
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
const promptPattern = /^\s*>\s*/;
const commandPattern = /^([.*]?\w{1,16}) issued server command: /;
const chatPattern = /^(?:\[Not Secure\] )?<[^>]{1,64}> /;
const formattedChatPattern = /^(?:[[(<][^\])>]{1,32}[\])>]\s*)*([.*]?\w{1,16})(?:\s*\[[^\]]{1,32}\])?\s*[:»›>→]\s*\S/;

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

function readPlayerCategory(text: string, players: Set<string>): LogCategory | null {
  const match = linePattern.exec(text.replace(promptPattern, '').trimEnd());
  if (!match) return null;

  const message = match[5];
  const header = match[0].slice(0, match[0].length - message.length);
  if (errorPattern.test(header) || warningPattern.test(header)) return null;

  const command = commandPattern.exec(message);
  if (command) {
    players.add(command[1]);
    return 'command';
  }
  if (match[4].includes(chatThread) || chatPattern.test(message)) return 'chat';

  const event = readEvent(message);
  if (event?.name) {
    players.add(event.name);
    return 'join';
  }

  const sender = formattedChatPattern.exec(message)?.[1];
  return sender && players.has(sender) ? 'chat' : null;
}

export function classifyLines(lines: string[]): LogLine[] {
  const players = new Set<string>();
  let previous: LogCategory = 'server';

  return lines.map((text) => {
    let category = readPlayerCategory(text, players);
    if (!category) {
      if (errorPattern.test(text)) category = 'error';
      else if (warningPattern.test(text)) category = 'warning';
      else if (!timestampPattern.test(text) && stackTracePattern.test(text)) {
        category = previous === 'warning' ? 'warning' : 'error';
      } else category = 'server';
    }

    previous = category;
    return { category, text };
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

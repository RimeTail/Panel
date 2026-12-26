import { fetchJson } from './software.ts';

const LOOKUP_URL = 'https://cloudflare-dns.com/dns-query';
const SRV_TYPE = 33;
const SERVICE = '_minecraft._tcp';
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export interface JoinTarget {
  host: string;
  port: number;
}

export type DomainCheck = { state: 'correct' | 'missing' } | { state: 'different'; found: string };

interface LookupAnswer {
  Status: number;
  Answer?: { type: number; data: string }[];
}

const isIpAddress = (host: string): boolean => host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host);

export function parseDomain(input: string): string | null {
  const trimmed = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\.$/, '');
  if (!trimmed || !URL.canParse(`http://${trimmed}`)) return null;

  const { hostname } = new URL(`http://${trimmed}`);
  const labels = hostname.split('.');

  return labels.length > 1 && !isIpAddress(hostname) && labels.every((label) => LABEL.test(label)) ? hostname : null;
}

export function parsePrefix(input: string): string | null {
  const prefix = input.trim().toLowerCase();

  return prefix === '' || prefix.split('.').every((label) => LABEL.test(label)) ? prefix : null;
}

export const joinTarget = (host: string, port: number): JoinTarget | null =>
  isIpAddress(host) ? null : { host: host.toLowerCase(), port };

export const recordName = (prefix: string): string => (prefix ? `${SERVICE}.${prefix}` : SERVICE);

export const joinName = (prefix: string, domain: string): string => (prefix ? `${prefix}.${domain}` : domain);

export async function checkDomain(address: string, target: JoinTarget): Promise<DomainCheck> {
  const { Status, Answer } = await fetchJson<LookupAnswer>(
    `${LOOKUP_URL}?${new URLSearchParams({ name: `${SERVICE}.${address}`, type: 'SRV' })}`,
    undefined,
    { headers: { Accept: 'application/dns-json' } },
  );
  if (Status !== 0 && Status !== 3) throw new Error(`DNS: ${Status}`);

  const found = (Answer ?? [])
    .filter(({ type }) => type === SRV_TYPE)
    .map(({ data }) => {
      const [, , port, host] = data.split(/\s+/);

      return `${host.replace(/\.$/, '').toLowerCase()}:${port}`;
    });
  if (found.length === 0) return { state: 'missing' };

  return found.every((entry) => entry === `${target.host}:${target.port}`)
    ? { state: 'correct' }
    : { state: 'different', found: found.join(', ') };
}

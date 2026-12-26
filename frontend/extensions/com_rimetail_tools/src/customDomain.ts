import { fetchJson } from './software.ts';

const LOOKUP_URL = 'https://cloudflare-dns.com/dns-query';
const SRV_TYPE = 33;
const NOT_FOUND = 3;
const SERVICE = '_minecraft._tcp';
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export interface JoinTarget {
  host: string;
  port: number;
}

export interface DomainTest {
  hasDomain: boolean;
  isDoubled: boolean;
  records: JoinTarget[];
}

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

async function lookUp(name: string, type: 'NS' | 'SRV'): Promise<LookupAnswer> {
  const answer = await fetchJson<LookupAnswer>(`${LOOKUP_URL}?${new URLSearchParams({ name, type })}`, undefined, {
    headers: { Accept: 'application/dns-json' },
    cache: 'no-store',
  });
  if (answer.Status !== 0 && answer.Status !== NOT_FOUND) throw new Error(`DNS: ${answer.Status}`);

  return answer;
}

const findRecords = async (address: string): Promise<JoinTarget[]> =>
  ((await lookUp(`${SERVICE}.${address}`, 'SRV')).Answer ?? [])
    .filter(({ type }) => type === SRV_TYPE)
    .map(({ data }) => {
      const [, , port, host] = data.split(/\s+/);

      return { host: host.replace(/\.$/, '').toLowerCase(), port: Number(port) };
    });

export async function testDomain(prefix: string, domain: string): Promise<DomainTest> {
  const address = joinName(prefix, domain);
  const [{ Status }, records] = await Promise.all([lookUp(domain, 'NS'), findRecords(address)]);
  const isMissing = Status === 0 && records.length === 0;

  return {
    hasDomain: Status === 0,
    isDoubled: isMissing && (await findRecords(`${address}.${domain}`)).length > 0,
    records,
  };
}

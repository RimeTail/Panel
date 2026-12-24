import { axiosInstance } from '@/api/axios.ts';

export type Protocol = 'sftp' | 'ftp' | 'ftps';
export type Direction = 'import' | 'export';
export type TransferStatus = 'scanning' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Endpoint {
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  password: string;
  private_key: string;
  passphrase: string;
  fingerprint: string | null;
  allow_self_signed: boolean;
}

export interface Entry {
  name: string;
  size: number;
  directory: boolean;
}

export interface Listing {
  path: string;
  fingerprint: string | null;
  entries: Entry[];
  complete: boolean;
}

export interface Transfer {
  id: string;
  direction: Direction;
  status: TransferStatus;
  remote: string;
  source: string;
  target: string;
  files_total: number;
  files_done: number;
  files_failed: number;
  files_skipped: number;
  bytes_total: number;
  bytes_done: number;
  current: string | null;
  error: string | null;
  problems: { path: string; reason: string }[];
  started: number;
  finished: number | null;
}

export interface TransferOverview {
  current: Transfer | null;
  history: Transfer[];
}

export interface TransferRequest {
  direction: Direction;
  endpoint: Endpoint;
  source: string;
  target: string;
  selection: string[];
  overwrite: boolean;
  include: string[];
  exclude: string[];
}

export const defaultPorts: Record<Protocol, number> = { sftp: 22, ftp: 21, ftps: 21 };

export const emptyEndpoint: Endpoint = {
  protocol: 'sftp',
  host: '',
  port: defaultPorts.sftp,
  username: '',
  password: '',
  private_key: '',
  passphrase: '',
  fingerprint: null,
  allow_self_signed: false,
};

const addressPattern = /^(?:(sftp|ftps?):\/\/)?(?:([^@/\s]+)@)?([^:/@\s]+)(?::(\d{1,5}))?\/?$/i;

export function readAddress(input: string, endpoint: Endpoint): Endpoint {
  const match = addressPattern.exec(input.trim());
  if (!match) return { ...endpoint, host: input.trim() };

  const [, scheme, username, host, port] = match;
  const protocol = (scheme?.toLowerCase() as Protocol | undefined) ?? endpoint.protocol;
  const number = Number(port);

  return {
    ...endpoint,
    protocol,
    host,
    port: number > 0 && number < 65_536 ? number : scheme ? defaultPorts[protocol] : endpoint.port,
    username: username ? decodeURIComponent(username) : endpoint.username,
  };
}

const transferUrl = (uuid: string) => `/api/client/servers/${uuid}/rimetail-transfer`;

export const fetchTransfers = async (uuid: string): Promise<TransferOverview> =>
  (await axiosInstance.get<TransferOverview>(transferUrl(uuid))).data;

export const browseRemote = async (uuid: string, endpoint: Endpoint, path: string | null): Promise<Listing> =>
  (await axiosInstance.post<Listing>(`${transferUrl(uuid)}/browse`, { endpoint, path }, { timeout: 60_000 })).data;

export const startTransfer = async (uuid: string, request: TransferRequest): Promise<Transfer> =>
  (await axiosInstance.post<Transfer>(transferUrl(uuid), request)).data;

export const cancelTransfer = async (uuid: string): Promise<void> => {
  await axiosInstance.delete(transferUrl(uuid));
};

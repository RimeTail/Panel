import type { useServerStoreApi } from '@/stores/server.ts';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import { staticText } from './text.ts';

export type ServerStoreApi = ReturnType<typeof useServerStoreApi>;
type PowerState = ReturnType<ServerStoreApi['getState']>['state'];

const STOP_TIMEOUT_MS = 90_000;
const KILL_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 10 * 60_000;
const SETTLE_MS = 10_000;

const isOffline = (state: PowerState): boolean => state === 'offline';

function waitForState(
  store: ServerStoreApi,
  uuid: string,
  isReached: (state: PowerState) => boolean,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      unsubscribe();
      if (error) reject(error);
      else resolve();
    };
    const check = ({ state, server }: ReturnType<ServerStoreApi['getState']>) => {
      if (server.uuid !== uuid) finish(new Error(staticText('updatePageClosed')));
      else if (isReached(state)) finish();
    };
    const timer = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
    const unsubscribe = store.subscribe(check);
    check(store.getState());
  });
}

export async function stopServer(store: ServerStoreApi, uuid: string): Promise<void> {
  const stopped = waitForState(store, uuid, isOffline, STOP_TIMEOUT_MS, staticText('updateStopTimeout'));
  await Promise.all([stopped, sendPowerAction(uuid, 'stop')]);
}

export async function startAndWatch(store: ServerStoreApi, uuid: string): Promise<'started' | 'crashed'> {
  const wasOffline = isOffline(store.getState().state);
  let hasLeftOffline = !wasOffline;
  let hasCrashed = false;
  let stoppedByHand = false;
  const sawCrash = (state: PowerState): boolean => {
    if (state === 'stopping') stoppedByHand = true;
    if (!isOffline(state)) hasLeftOffline = true;
    else if (hasLeftOffline) hasCrashed = true;

    return hasCrashed;
  };

  await Promise.all([
    waitForState(
      store,
      uuid,
      (state) => sawCrash(state) || state === 'running',
      START_TIMEOUT_MS,
      staticText('updateStartTimeout'),
    ),
    wasOffline ? sendPowerAction(uuid, 'start') : undefined,
  ]);
  if (!hasCrashed) await waitForState(store, uuid, sawCrash, SETTLE_MS, '').catch(() => undefined);
  if (stoppedByHand) throw new Error(staticText('updateStoppedByHand'));

  return hasCrashed ? 'crashed' : 'started';
}

export async function keepStopped(store: ServerStoreApi, uuid: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  if (isOffline(store.getState().state)) return;

  try {
    await stopServer(store, uuid);
  } catch {
    const killed = waitForState(store, uuid, isOffline, KILL_TIMEOUT_MS, staticText('updateStopTimeout'));
    await Promise.all([killed, sendPowerAction(uuid, 'kill')]);
  }
}

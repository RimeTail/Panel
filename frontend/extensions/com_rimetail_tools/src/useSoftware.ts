import { useQuery } from '@tanstack/react-query';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import { useServerStoreApi } from '@/stores/server.ts';
import { logoOfEgg, softwareLogos } from './logos.ts';
import { type InstalledSoftware, readInstalledSoftware } from './software.ts';
import { softwareCatalog } from './softwareCatalog.ts';

const REFRESH_MS = 20_000;
const STOP_TIMEOUT_MS = 90_000;

export const installedSoftwareKey = (uuid: string) => ['rimetail', 'software', uuid];

export const useInstalledSoftware = (uuid: string, eggName: string, phase = '') =>
  useQuery({
    queryKey: [...installedSoftwareKey(uuid), eggName, phase],
    queryFn: () => readInstalledSoftware(uuid, eggName),
    placeholderData: (previous, query) => (query?.queryKey[2] === uuid ? previous : undefined),
    refetchInterval: REFRESH_MS,
  });

export function describeSoftware(eggName: string, installed: InstalledSoftware | undefined) {
  const software = installed?.software;

  return {
    name: `${software ? softwareCatalog[software].name : eggName} ${installed?.version ?? ''}`.trim(),
    logo: software ? softwareLogos[software] : logoOfEgg(eggName),
  };
}

export function useStoppedServer() {
  const store = useServerStoreApi();

  const stop = (uuid: string) =>
    new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        unsubscribe();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error('The server did not stop in time. Stop it on the console page and try again.')),
        STOP_TIMEOUT_MS,
      );
      const unsubscribe = store.subscribe((state) => {
        if (state.state === 'offline') finish();
      });
      sendPowerAction(uuid, 'stop').catch(finish);
    });

  return async (work: () => Promise<void>): Promise<void> => {
    const { state, server } = store.getState();
    if (state === 'offline') return work();

    await stop(server.uuid);
    try {
      await work();
    } finally {
      await sendPowerAction(server.uuid, 'start');
    }
  };
}

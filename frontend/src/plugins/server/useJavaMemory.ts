import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

const NODE_URL = 'https://speed.rimetail.com';
const REFRESH_MS = 5_000;
const TIMEOUT_MS = 6_000;
const javaMemorySchema = z.object({ used: z.number().nullable() });

async function getJavaMemory(uuid: string): Promise<number | null> {
  const response = await fetch(`${NODE_URL}/heap/${uuid}`, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return null;

  return javaMemorySchema.parse(await response.json()).used;
}

export function useJavaMemory(uuid: string, online: boolean) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['rimetail', 'java-memory', uuid],
    queryFn: () => getJavaMemory(uuid),
    enabled: online,
    refetchInterval: REFRESH_MS,
    retry: false,
  });

  return { javaMemory: isError ? null : (data ?? null), javaMemoryPending: isLoading };
}

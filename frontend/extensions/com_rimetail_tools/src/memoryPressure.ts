import { useEffect, useState } from 'react';
import { useJavaMemory } from '@/plugins/server/useJavaMemory.ts';
import { useServerStore } from '@/stores/server.ts';
import { canHaveAddress } from './software.ts';

interface Sample {
  at: number;
  share: number;
}

const WINDOW_MS = 10 * 60 * 1000;
const SAMPLE_MS = 5_000;
const MAX_GAP_MS = 60_000;
const JAVA_FULL_SHARE = 0.8;
const BOT_FULL_SHARE = 0.88;

const plans = {
  minecraft: [
    { name: 'Starter', mebibytes: 2048 },
    { name: 'Standard', mebibytes: 4096 },
    { name: 'Pro', mebibytes: 6144 },
    { name: 'Elite', mebibytes: 8192 },
  ],
  bot: [
    { name: 'Small', mebibytes: 256 },
    { name: 'Medium', mebibytes: 512 },
    { name: 'Large', mebibytes: 1024 },
  ],
};

const heapShare = (mebibytes: number): number => (mebibytes < 2048 ? 0.58 : mebibytes < 3072 ? 0.8 : 0.9);

const history = new Map<string, Sample[]>();

export function isUnderPressure(samples: Sample[], fullShare: number, now: number): boolean {
  const recent = samples.filter(({ at }) => at > now - WINDOW_MS - MAX_GAP_MS);

  return (
    recent.length > 1 &&
    recent[0].at <= now - WINDOW_MS &&
    recent.every(({ at }, index) => index === 0 || at - recent[index - 1].at <= MAX_GAP_MS) &&
    recent.every(({ share }) => share >= fullShare)
  );
}

export function nextPlan(isMinecraft: boolean, mebibytes: number): { name: string; size: string } | null {
  const plan = plans[isMinecraft ? 'minecraft' : 'bot'].find((candidate) => candidate.mebibytes > mebibytes);
  if (!plan) return null;

  return {
    name: plan.name,
    size: plan.mebibytes >= 1024 ? `${plan.mebibytes / 1024} GB` : `${plan.mebibytes} MB`,
  };
}

export function useMemoryPressure(): boolean {
  const { uuid, egg, limits } = useServerStore((state) => state.server);
  const stats = useServerStore((state) => state.stats);
  const isRunning = useServerStore((state) => state.state) === 'running';
  const isMinecraft = canHaveAddress(egg.name);
  const { javaMemory } = useJavaMemory(uuid, isRunning && isMinecraft);
  const used = isMinecraft ? javaMemory : (stats?.memoryBytes ?? null);
  const limit = limits.memory * 1024 * 1024 * (isMinecraft ? heapShare(limits.memory) : 1);
  const [isHigh, setIsHigh] = useState(false);

  useEffect(() => {
    if (!isRunning) {
      history.delete(uuid);
      setIsHigh(false);
      return;
    }
    if (used === null || limit <= 0) return;

    const now = Date.now();
    const samples = history.get(uuid) ?? [];
    const last = samples[samples.length - 1];
    if (last && now - last.at < SAMPLE_MS - 1_000) return;

    const kept = [...samples.filter(({ at }) => at > now - WINDOW_MS - MAX_GAP_MS), { at: now, share: used / limit }];
    history.set(uuid, kept);
    setIsHigh(isUnderPressure(kept, isMinecraft ? JAVA_FULL_SHARE : BOT_FULL_SHARE, now));
  }, [uuid, isRunning, isMinecraft, used, limit, stats]);

  return isHigh;
}

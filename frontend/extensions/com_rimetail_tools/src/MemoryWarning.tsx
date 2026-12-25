import { faMemory } from '@fortawesome/free-solid-svg-icons';
import { useQuery } from '@tanstack/react-query';
import getCrashes from '@/api/server/logs/getCrashes.ts';
import getCrashLog from '@/api/server/logs/getCrashLog.ts';
import Alert from '@/elements/feedback/Alert.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerStore } from '@/stores/server.ts';
import { nextPlan, useMemoryPressure } from './memoryPressure.ts';
import { canHaveAddress } from './software.ts';
import { useText } from './text.ts';

const DAYS = 7;
const CRASHES_BEFORE_WARNING = 2;
const CHECKED_CRASHES = 5;
const UPGRADE_URL = 'https://billing.rimetail.com/services';
const memoryErrorPattern =
  /java\.lang\.OutOfMemoryError|insufficient memory for the Java Runtime|JavaScript heap out of memory/;

async function countMemoryCrashes(uuid: string): Promise<number> {
  const since = Date.now() - DAYS * 24 * 60 * 60 * 1000;
  const recent = (await getCrashes(uuid))
    .filter((crash) => crash.timestamp.getTime() > since)
    .sort((first, second) => second.timestamp.getTime() - first.timestamp.getTime())
    .slice(0, CHECKED_CRASHES);
  const causes = await Promise.all(
    recent.map(async (crash) => crash.oomKilled || memoryErrorPattern.test(await getCrashLog(uuid, crash.id))),
  );

  return causes.filter(Boolean).length;
}

export default function MemoryWarning() {
  const text = useText();
  const { uuid, egg, limits, isOwner } = useServerStore((state) => state.server);
  const starting = useServerStore((state) => state.state) === 'starting';
  const isUnderPressure = useMemoryPressure();
  const { data: crashes = 0 } = useQuery({
    queryKey: ['rimetail', 'memory-crashes', uuid, starting],
    queryFn: () => countMemoryCrashes(uuid),
    retry: false,
    staleTime: 60_000,
  });
  const hasCrashed = crashes >= CRASHES_BEFORE_WARNING;

  if (!hasCrashed && !isUnderPressure) return null;

  const plan = nextPlan(canHaveAddress(egg.name), limits.memory);

  return (
    <Alert color='yellow' icon={faMemory} title={text(hasCrashed ? 'memoryTitle' : 'memoryHighTitle')} mb='md'>
      <Text size='sm'>{hasCrashed ? text('memoryHint', { count: crashes, days: DAYS }) : text('memoryHighHint')}</Text>
      {isOwner && (
        <Anchor size='sm' href={UPGRADE_URL} target='_blank' rel='noopener'>
          {plan ? text('memoryUpgradeTo', plan) : text('memoryUpgrade')}
        </Anchor>
      )}
    </Alert>
  );
}

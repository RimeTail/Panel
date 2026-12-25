import { faSkull } from '@fortawesome/free-solid-svg-icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import getCrashes from '@/api/server/logs/getCrashes.ts';
import getCrashLog from '@/api/server/logs/getCrashLog.ts';
import Button from '@/elements/buttons/Button.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import { explainCrash } from './crashCauses.ts';
import CrashCauses from './CrashCauses.tsx';
import { useText } from './text.ts';

const RECENT_MS = 60 * 60 * 1000;

async function explainLatest(uuid: string) {
  const [latest] = (await getCrashes(uuid)).sort(
    (first, second) => second.timestamp.getTime() - first.timestamp.getTime(),
  );
  if (!latest || Date.now() - latest.timestamp.getTime() > RECENT_MS) return null;

  return { id: latest.id, causes: explainCrash(await getCrashLog(uuid, latest.id), latest.oomKilled) };
}

export default function CrashNotice() {
  const text = useText();
  const navigate = useNavigate();
  const { uuid, uuidShort } = useServerStore((state) => state.server);
  const isOffline = useServerStore((state) => state.state) === 'offline';
  const canRead = useServerCan('control.read-console');
  const { data } = useQuery({
    queryKey: ['rimetail', 'latest-crash', uuid],
    queryFn: () => explainLatest(uuid),
    enabled: isOffline && canRead,
    retry: false,
    staleTime: 0,
  });

  if (!isOffline || !data) return null;

  return (
    <Alert color='red' icon={faSkull} title={text('crashTitle')} mb='md'>
      <div className='flex flex-col items-start gap-3'>
        {data.causes.length > 0 ? <CrashCauses causes={data.causes} /> : <Text size='sm'>{text('crashNoCause')}</Text>}
        <Button
          size='xs'
          variant='default'
          onClick={() => navigate(`/server/${uuidShort}/console/crashes?crash=${data.id}`)}
        >
          {text('crashOpen')}
        </Button>
      </div>
    </Alert>
  );
}

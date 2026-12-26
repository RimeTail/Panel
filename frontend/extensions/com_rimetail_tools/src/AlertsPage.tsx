import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import PasswordInput from '@/elements/input/PasswordInput.tsx';
import Switch from '@/elements/input/Switch.tsx';
import Group from '@/elements/layout/Group.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { type TextKey, useText } from './text.ts';

type AlertEvent = 'crash' | 'backup' | 'start' | 'stop';
type Events = Record<AlertEvent, boolean>;

interface Overview {
  connected: boolean;
  broken: boolean;
  events: Events;
}

const choices: { event: AlertEvent; label: TextKey; hint: TextKey }[] = [
  { event: 'crash', label: 'alertsCrash', hint: 'alertsCrashHint' },
  { event: 'backup', label: 'alertsBackup', hint: 'alertsBackupHint' },
  { event: 'start', label: 'alertsStart', hint: 'alertsStartHint' },
  { event: 'stop', label: 'alertsStop', hint: 'alertsStopHint' },
];

export default function AlertsPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const canEdit = useServerCan('startup.update');
  const [webhook, setWebhook] = useState('');
  const [events, setEvents] = useState<Events | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const queryKey = ['rimetail', 'alerts', uuid];
  const url = `/api/client/servers/${uuid}/rimetail-alerts`;
  const overview = useQuery({
    queryKey,
    queryFn: async () => (await axiosInstance.get<Overview>(url)).data,
    refetchOnWindowFocus: false,
  });
  const saved = overview.data?.events;

  useEffect(() => {
    if (saved) setEvents(saved);
  }, [saved]);

  const send = async (request: () => Promise<{ data: Overview }>, message: string) => {
    setIsBusy(true);
    try {
      const { data } = await request();
      queryClient.setQueryData(queryKey, data);
      setWebhook('');
      addToast(message, 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
      await overview.refetch();
    } finally {
      setIsBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(() => axiosInstance.put<Overview>(url, { webhook: webhook.trim() || null, events }), text('alertsSaved'));
  };

  return (
    <ServerContentContainer title={text('alerts')}>
      {overview.isError ? (
        <ErrorState error={httpErrorToHuman(overview.error)} onRetry={() => void overview.refetch()} />
      ) : overview.isPending || !events ? (
        <Spinner.Centered />
      ) : (
        <Card p='lg'>
          <form onSubmit={save} className='flex max-w-2xl flex-col gap-4'>
            <div>
              <Text>{text('alertsIntro')}</Text>
              <Text size='sm' c='dimmed'>
                {text('alertsHow')}
              </Text>
            </div>
            {overview.data.broken && <Alert color='red'>{text('alertsBroken')}</Alert>}
            <PasswordInput
              label={text('alertsWebhook')}
              description={overview.data.connected ? text('alertsConnected') : undefined}
              placeholder='https://discord.com/api/webhooks/...'
              autoComplete='off'
              value={webhook}
              maxLength={300}
              disabled={!canEdit || isBusy}
              onChange={(event) => setWebhook(event.currentTarget.value)}
            />
            {choices.map(({ event: name, label, hint }) => (
              <Switch
                key={name}
                label={text(label)}
                description={text(hint)}
                checked={events[name]}
                disabled={!canEdit || isBusy}
                onChange={(event) => setEvents({ ...events, [name]: event.currentTarget.checked })}
              />
            ))}
            <Text size='sm' c='dimmed'>
              {text('alertsDelay')}
            </Text>
            <Group gap='xs'>
              <Button
                type='submit'
                loading={isBusy}
                disabled={!canEdit || (!overview.data.connected && !webhook.trim())}
              >
                {text('save')}
              </Button>
              {overview.data.connected && (
                <>
                  <Button
                    variant='default'
                    disabled={!canEdit || isBusy}
                    onClick={() => void send(() => axiosInstance.post<Overview>(`${url}/test`), text('alertsTested'))}
                  >
                    {text('alertsTest')}
                  </Button>
                  <Button
                    variant='default'
                    disabled={!canEdit || isBusy}
                    onClick={() => void send(() => axiosInstance.delete<Overview>(url), text('alertsRemoved'))}
                  >
                    {text('alertsRemove')}
                  </Button>
                </>
              )}
            </Group>
          </form>
        </Card>
      )}
    </ServerContentContainer>
  );
}

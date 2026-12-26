import { faArrowsRotate, faCodeBranch } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import CopyOnClick from '@/elements/CopyOnClick.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import PasswordInput from '@/elements/input/PasswordInput.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { isBotEgg } from './software.ts';
import { useText } from './text.ts';

interface Outcome {
  successful: boolean;
  commit: string | null;
  files: number;
  removed: number;
  error: string | null;
  finished: number;
}

interface Connection {
  repository: string;
  branch: string;
  has_token: boolean;
  automatic: boolean;
  webhook: string;
  secret: string;
  running: boolean;
  last: Outcome | null;
}

interface Overview {
  connection: Connection | null;
}

const RUNNING_REFRESH_MS = 3_000;
const IDLE_REFRESH_MS = 30_000;
const SHORT_COMMIT = 7;
const emptyDraft = { repository: '', branch: 'main', token: '', removeToken: false, automatic: true };

function LastUpdate({ connection }: { connection: Connection }) {
  const text = useText();
  const { last, repository, running } = connection;
  if (running) {
    return (
      <Group gap='sm'>
        <Spinner size={20} />
        <Text>{text('deployRunning')}</Text>
      </Group>
    );
  }
  if (!last) return <Text c='dimmed'>{text('deployNever')}</Text>;

  return (
    <div>
      <Text fw={600}>
        {text('deployLast')}, <FormattedTimestamp timestamp={new Date(last.finished * 1000)} />
      </Text>
      <Text size='sm' c={last.successful ? undefined : 'red'}>
        {last.error ?? text('deployDone', { files: last.files, removed: last.removed })}
      </Text>
      {last.commit && (
        <Anchor
          size='sm'
          href={`https://github.com/${repository}/commit/${last.commit}`}
          target='_blank'
          rel='noopener noreferrer'
        >
          {last.commit.slice(0, SHORT_COMMIT)}
        </Anchor>
      )}
    </div>
  );
}

function HookSteps({ connection }: { connection: Connection }) {
  const text = useText();
  const values = [
    { label: text('deployHookUrl'), value: connection.webhook, isSecret: false },
    { label: text('deployHookType'), value: 'application/json', isSecret: false },
    { label: text('deployHookSecret'), value: connection.secret, isSecret: true },
  ];

  return (
    <Card p='lg'>
      <div className='flex flex-col items-start gap-3'>
        <div>
          <Text fw={600}>{text('deployHook')}</Text>
          <Text size='sm' c='dimmed'>
            {text('deployHookHint')}
          </Text>
        </div>
        {values.map(({ label, value, isSecret }) => (
          <div key={label} className='min-w-0'>
            <Text size='xs' c='dimmed'>
              {label}
            </Text>
            <Group gap='sm'>
              <Text size='sm' className='break-all'>
                {isSecret ? '••••••••••••' : value}
              </Text>
              <CopyOnClick content={value}>
                <Text size='sm' component='span' c='blue'>
                  {text('copy')}
                </Text>
              </CopyOnClick>
            </Group>
          </div>
        ))}
        <Anchor
          size='sm'
          href={`https://github.com/${connection.repository}/settings/hooks/new`}
          target='_blank'
          rel='noopener noreferrer'
        >
          {text('deployHookOpen')}
        </Anchor>
      </div>
    </Card>
  );
}

function DeployCards() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const { uuid, egg } = useServerStore((state) => state.server);
  const canEdit = useServerCan(['startup.update', 'files.update'], false);
  const canRun = useServerCan(['files.update', 'control.restart'], false);
  const [draft, setDraft] = useState(emptyDraft);
  const [isBusy, setIsBusy] = useState(false);

  const queryKey = ['rimetail', 'deploy', uuid];
  const url = `/api/client/servers/${uuid}/rimetail-deploy`;
  const overview = useQuery({
    queryKey,
    queryFn: async () => (await axiosInstance.get<Overview>(url)).data,
    refetchInterval: ({ state }) => (state.data?.connection?.running ? RUNNING_REFRESH_MS : IDLE_REFRESH_MS),
  });
  const connection = overview.data?.connection;
  const { repository, branch, automatic } = connection ?? {};

  useEffect(() => {
    if (repository !== undefined && branch !== undefined && automatic !== undefined) {
      setDraft({ ...emptyDraft, repository, branch, automatic });
    }
  }, [repository, branch, automatic]);

  if (overview.isPending) return <Spinner.Centered />;
  if (overview.isError) {
    return <ErrorState error={httpErrorToHuman(overview.error)} onRetry={() => void overview.refetch()} />;
  }

  const send = async (request: () => Promise<{ data: Overview }>, message: string): Promise<void> => {
    setIsBusy(true);
    try {
      const { data } = await request();
      queryClient.setQueryData(queryKey, data);
      setDraft((previous) => (data.connection ? { ...previous, token: '', removeToken: false } : emptyDraft));
      addToast(message, 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const token = draft.removeToken ? '' : draft.token.trim() || null;
    void send(
      () =>
        axiosInstance.put<Overview>(url, {
          repository: draft.repository,
          branch: draft.branch,
          automatic: draft.automatic,
          token,
        }),
      text('deploySaved'),
    );
  };

  return (
    <div className='flex flex-col gap-4'>
      {connection && (
        <Card p='lg'>
          <Group justify='space-between'>
            <LastUpdate connection={connection} />
            <Button
              disabled={!canRun || isBusy || connection.running}
              leftSection={<FontAwesomeIcon icon={faArrowsRotate} />}
              onClick={() => void send(() => axiosInstance.post<Overview>(`${url}/run`), text('deployRunning'))}
            >
              {text('deployRun')}
            </Button>
          </Group>
        </Card>
      )}

      <Card p='lg'>
        <form onSubmit={save} className='flex max-w-2xl flex-col gap-4'>
          <div>
            <Text>{text('deployIntro')}</Text>
            <Text size='sm' c='yellow'>
              {text('deployOverwrite')}
            </Text>
            <Text size='sm' c='dimmed'>
              {text('deployRestart')} {egg.name === 'Rust' && text('deployRust')}
            </Text>
          </div>
          <TextInput
            label={text('deployRepository')}
            placeholder='https://github.com/name/bot'
            value={draft.repository}
            maxLength={250}
            disabled={!canEdit || isBusy}
            onChange={(event) => setDraft({ ...draft, repository: event.currentTarget.value })}
          />
          <TextInput
            label={text('deployBranch')}
            value={draft.branch}
            maxLength={200}
            disabled={!canEdit || isBusy}
            onChange={(event) => setDraft({ ...draft, branch: event.currentTarget.value })}
          />
          <PasswordInput
            label={text('deployToken')}
            description={text(connection?.has_token ? 'deployTokenSaved' : 'deployTokenHint')}
            autoComplete='off'
            value={draft.token}
            maxLength={255}
            disabled={!canEdit || isBusy || draft.removeToken}
            onChange={(event) => setDraft({ ...draft, token: event.currentTarget.value })}
          />
          {connection?.has_token && (
            <Checkbox
              label={text('deployTokenRemove')}
              checked={draft.removeToken}
              disabled={!canEdit || isBusy}
              onChange={(event) => setDraft({ ...draft, removeToken: event.currentTarget.checked })}
            />
          )}
          <Switch
            label={text('deployAutomatic')}
            checked={draft.automatic}
            disabled={!canEdit || isBusy}
            onChange={(event) => setDraft({ ...draft, automatic: event.currentTarget.checked })}
          />
          <Group gap='xs'>
            <Button
              type='submit'
              loading={isBusy}
              disabled={!canEdit || !draft.repository.trim() || !draft.branch.trim()}
            >
              {text(connection ? 'save' : 'deployConnect')}
            </Button>
            {connection && (
              <Button
                variant='default'
                disabled={!canEdit || isBusy}
                onClick={() => void send(() => axiosInstance.delete<Overview>(url), text('deployRemoved'))}
              >
                {text('deployRemove')}
              </Button>
            )}
          </Group>
        </form>
      </Card>

      {connection?.automatic && <HookSteps connection={connection} />}
    </div>
  );
}

export default function DeployPage() {
  const text = useText();
  const eggName = useServerStore((state) => state.server.egg.name);

  return (
    <ServerContentContainer title={text('deployTitle')}>
      {isBotEgg(eggName) ? (
        <DeployCards />
      ) : (
        <EmptyState icon={faCodeBranch} title={text('unsupported')} description={text('unsupportedPageHint')} />
      )}
    </ServerContentContainer>
  );
}

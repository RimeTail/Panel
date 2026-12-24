import { faArrowRightArrowLeft, faDownload, faServer, faUpload } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import copyFilesRemoteMany from '@/api/server/files/copyFilesRemoteMany.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Progress from '@/elements/feedback/Progress.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import NumberInput from '@/elements/input/NumberInput.tsx';
import PasswordInput from '@/elements/input/PasswordInput.tsx';
import Select from '@/elements/input/Select.tsx';
import ServerSelect from '@/elements/input/ServerSelect.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TagsInput from '@/elements/input/TagsInput.tsx';
import TextArea from '@/elements/input/TextArea.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { listEntries } from './files.ts';
import FolderPicker from './FolderPicker.tsx';
import { type TextKey, useText } from './text.ts';
import {
  browseRemote,
  cancelTransfer,
  defaultPorts,
  type Direction,
  emptyEndpoint,
  type Endpoint,
  fetchTransfers,
  type Listing,
  type Protocol,
  readAddress,
  startTransfer,
  type Transfer,
  type TransferOverview,
  type TransferStatus,
} from './transfer.ts';

type Mode = Direction | 'copy';

const REFRESH_MS = 1_500;

const transfersKey = (uuid: string) => ['rimetail', 'transfers', uuid];

const modeHints: Record<Mode, TextKey> = { import: 'importHint', export: 'exportHint', copy: 'copyHint' };

const statusLabels: Record<TransferStatus, { label: TextKey; color: string }> = {
  scanning: { label: 'transferScanning', color: 'blue' },
  running: { label: 'transferRunning', color: 'blue' },
  done: { label: 'transferDone', color: 'green' },
  failed: { label: 'transferFailed', color: 'red' },
  cancelled: { label: 'transferCancelled', color: 'gray' },
};

function TransferCard({ transfer, onCancel }: { transfer: Transfer; onCancel?: () => Promise<void> }) {
  const text = useText();
  const [cancelling, setCancelling] = useState(false);
  const { label, color } = statusLabels[transfer.status];
  const percent = transfer.bytes_total > 0 ? Math.floor((transfer.bytes_done / transfer.bytes_total) * 100) : 0;

  return (
    <Card p='md'>
      <Group justify='space-between'>
        <Group gap='md' wrap='nowrap' className='min-w-0'>
          <FontAwesomeIcon icon={transfer.direction === 'import' ? faDownload : faUpload} />
          <div className='min-w-0'>
            <Group gap='xs'>
              <Text fw={600} className='break-all'>
                {text(transfer.direction === 'import' ? 'transferFrom' : 'transferTo', { name: transfer.remote })}
              </Text>
              <Badge variant='light' color={color}>
                {text(label)}
              </Badge>
            </Group>
            <Text size='sm' c='dimmed' className='break-all'>
              {transfer.source} → {transfer.target} · {new Date(transfer.started * 1000).toLocaleString()}
            </Text>
          </div>
        </Group>
        {onCancel && (
          <Button
            size='xs'
            color='red'
            variant='light'
            loading={cancelling}
            onClick={() => {
              setCancelling(true);
              void onCancel().catch(() => setCancelling(false));
            }}
          >
            {text('cancel')}
          </Button>
        )}
      </Group>
      {onCancel && <Progress mt='md' value={percent} indeterminate={transfer.status === 'scanning'} />}
      <Text size='sm' mt='sm'>
        {text('transferCounts', {
          done: transfer.files_done,
          total: transfer.files_total,
          size: bytesToString(transfer.bytes_done),
          totalSize: bytesToString(transfer.bytes_total),
        })}
      </Text>
      {transfer.current && (
        <Text size='xs' c='dimmed' className='break-all'>
          {transfer.current}
        </Text>
      )}
      {transfer.error && (
        <Text size='sm' c='red' className='break-all'>
          {transfer.error}
        </Text>
      )}
      {transfer.problems.length > 0 && (
        <details className='mt-2'>
          <summary className='cursor-pointer text-sm'>
            {text('transferProblems', { failed: transfer.files_failed, skipped: transfer.files_skipped })}
          </summary>
          <ul className='mt-2 max-h-56 overflow-y-auto text-xs'>
            {transfer.problems.map((problem) => (
              <li key={problem.path} className='break-all'>
                {problem.path}: {problem.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

function LoginForm({
  endpoint,
  connected,
  connecting,
  onChange,
  onConnect,
}: {
  endpoint: Endpoint;
  connected: boolean;
  connecting: boolean;
  onChange: (endpoint: Endpoint) => void;
  onConnect: () => void;
}) {
  const text = useText();
  const [usesKey, setUsesKey] = useState(false);
  const change = (values: Partial<Endpoint>) => onChange({ ...endpoint, ...values, fingerprint: null });

  const connect = (event: FormEvent) => {
    event.preventDefault();
    onConnect();
  };

  return (
    <form onSubmit={connect} className='flex flex-col gap-3' autoComplete='off'>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-[9rem_1fr_8rem]'>
        <Select
          label={text('loginProtocol')}
          value={endpoint.protocol}
          allowDeselect={false}
          data={[
            { value: 'sftp', label: 'SFTP' },
            { value: 'ftps', label: 'FTPS' },
            { value: 'ftp', label: 'FTP' },
          ]}
          onChange={(value) => {
            const protocol = value as Protocol;
            change({ protocol, port: defaultPorts[protocol] });
          }}
        />
        <TextInput
          label={text('loginHost')}
          placeholder='sftp://node.example.com:2022'
          value={endpoint.host}
          required
          spellCheck={false}
          onChange={(event) => change({ host: event.currentTarget.value })}
          onBlur={() => {
            const read = readAddress(endpoint.host, endpoint);
            if (read.host !== endpoint.host) onChange({ ...read, fingerprint: null });
          }}
        />
        <NumberInput
          label={text('loginPort')}
          value={endpoint.port}
          min={1}
          max={65_535}
          allowDecimal={false}
          hideControls
          required
          onChange={(value) => change({ port: Number(value) || 0 })}
        />
      </div>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
        <TextInput
          label={text('loginUser')}
          value={endpoint.username}
          required
          spellCheck={false}
          autoComplete='off'
          onChange={(event) => change({ username: event.currentTarget.value })}
        />
        <PasswordInput
          label={text(usesKey ? 'loginPassphrase' : 'loginPassword')}
          value={usesKey ? endpoint.passphrase : endpoint.password}
          autoComplete='new-password'
          onChange={(event) =>
            change({ [usesKey ? 'passphrase' : 'password']: event.currentTarget.value } as Partial<Endpoint>)
          }
        />
      </div>
      {endpoint.protocol === 'sftp' && (
        <Switch
          label={text('loginUseKey')}
          checked={usesKey}
          onChange={(event) => {
            setUsesKey(event.currentTarget.checked);
            change({ password: '', private_key: '', passphrase: '' });
          }}
        />
      )}
      {endpoint.protocol === 'sftp' && usesKey && (
        <TextArea
          label={text('loginKey')}
          value={endpoint.private_key}
          rows={5}
          spellCheck={false}
          onChange={(event) => change({ private_key: event.currentTarget.value })}
        />
      )}
      {endpoint.protocol === 'ftps' && (
        <Switch
          label={text('loginSelfSigned')}
          checked={endpoint.allow_self_signed}
          onChange={(event) => change({ allow_self_signed: event.currentTarget.checked })}
        />
      )}
      {endpoint.protocol === 'ftp' && (
        <Text size='sm' c='yellow'>
          {text('loginPlain')}
        </Text>
      )}
      <Group gap='md'>
        <Button type='submit' variant={connected ? 'default' : 'filled'} loading={connecting}>
          {text(connected ? 'loginAgain' : 'loginConnect')}
        </Button>
        <Text size='xs' c='dimmed'>
          {text('loginPrivacy')}
        </Text>
      </Group>
      {connected && endpoint.fingerprint && (
        <Text size='xs' c='dimmed' className='break-all'>
          {text('loginFingerprint', { fingerprint: endpoint.fingerprint })}
        </Text>
      )}
    </form>
  );
}

function TransferForm({ mode, busy }: { mode: Mode; busy: boolean }) {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canDelete = useServerCan('files.delete');
  const canStart = useServerCan(
    mode === 'import' ? ['files.create', 'files.update'] : ['files.read', 'files.read-content'],
    false,
  );
  const [endpoint, setEndpoint] = useState(emptyEndpoint);
  const [remote, setRemote] = useState<Listing | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [localPath, setLocalPath] = useState('/');
  const [selection, setSelection] = useState<string[]>([]);
  const [target, setTarget] = useState('/');
  const [destination, setDestination] = useState<{ uuid: string; name: string } | null>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [wipe, setWipe] = useState(false);
  const [include, setInclude] = useState<string[]>([]);
  const [exclude, setExclude] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);

  const local = useQuery({
    queryKey: ['rimetail', 'transfer-files', uuid, localPath],
    queryFn: async (): Promise<Listing> => ({
      path: localPath,
      fingerprint: null,
      complete: true,
      entries: (await listEntries(uuid, localPath))
        .map(({ name, size, directory }) => ({ name, size, directory }))
        .sort((left, right) => Number(right.directory) - Number(left.directory)),
    }),
    enabled: mode !== 'import',
  });

  const browse = async (path: string | null) => {
    const login = readAddress(endpoint.host, endpoint);
    setConnecting(true);
    try {
      const listing = await browseRemote(uuid, login, path);
      setEndpoint({ ...login, fingerprint: listing.fingerprint });
      setRemote(listing);
      if (mode === 'import') setSelection([]);
      else setTarget(listing.path);
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setConnecting(false);
    }
  };

  const copyToServer = async (source: Listing, server: { uuid: string; name: string }) => {
    const names = selection.length > 0 ? selection : source.entries.map((entry) => entry.name);
    const [result] = await copyFilesRemoteMany(uuid, {
      destination: target.replace(/^\/+/, ''),
      destinationServers: [server.uuid],
      root: source.path,
      files: names.map((name) => ({ from: name, to: name })),
      overwrite,
    });
    if (result?.error) throw new Error(result.error);
    addToast(text('copyStarted', { name: server.name }), 'success');
    if (result && result.skipped.length > 0) {
      addToast(text('copySkipped', { count: result.skipped.length }), 'warning');
    }
  };

  const startRemote = async (direction: Direction, source: string) => {
    if (direction === 'import' && wipe) {
      const folder = target.startsWith('/') ? target : `/${target}`;
      const names = (await listEntries(uuid, folder)).map((entry) => entry.name);
      if (names.length > 0) await deleteFiles(uuid, folder, names);
    }
    const current = await startTransfer(uuid, {
      direction,
      endpoint,
      source,
      target,
      selection,
      overwrite,
      include,
      exclude,
    });
    queryClient.setQueryData<TransferOverview>(transfersKey(uuid), (previous) => ({
      history: previous?.history ?? [],
      current,
    }));
  };

  const start = async () => {
    setConfirming(false);
    setStarting(true);
    try {
      if (mode === 'copy') {
        if (local.data && destination) await copyToServer(local.data, destination);
      } else if (mode === 'export') {
        await startRemote('export', localPath);
      } else if (remote) {
        await startRemote('import', remote.path);
      }
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setStarting(false);
    }
  };

  const isReady = mode === 'copy' ? destination !== null : remote !== null;
  const source = mode === 'import' ? remote : local.data;

  return (
    <div className='flex flex-col gap-4'>
      <Card p='md'>
        {mode === 'copy' ? (
          <ServerSelect
            label={text('copyServer')}
            value={destination?.uuid ?? null}
            exclude={[uuid]}
            onChange={(_value, server) => setDestination(server && { uuid: server.uuid, name: server.name })}
          />
        ) : (
          <LoginForm
            endpoint={endpoint}
            connected={remote !== null}
            connecting={connecting}
            onChange={(changed) => {
              setEndpoint(changed);
              setRemote(null);
            }}
            onConnect={() => void browse(null)}
          />
        )}
      </Card>

      {isReady && (
        <>
          <Card p='md'>
            <Text fw={600} mb='sm'>
              {text('transferPick')}
            </Text>
            {source ? (
              <FolderPicker
                listing={source}
                loading={connecting || local.isFetching}
                selection={selection}
                onSelect={setSelection}
                onOpen={(path) => {
                  if (mode === 'import') {
                    void browse(path);
                    return;
                  }
                  setSelection([]);
                  setLocalPath(path);
                }}
              />
            ) : local.isError ? (
              <ErrorState error={httpErrorToHuman(local.error)} onRetry={() => void local.refetch()} />
            ) : (
              <Spinner.Centered />
            )}
          </Card>

          <Card p='md'>
            <div className='flex flex-col gap-4'>
              <TextInput
                label={text('transferTarget')}
                description={text(mode === 'import' ? 'transferTargetHere' : 'transferTargetThere')}
                value={target}
                spellCheck={false}
                onChange={(event) => setTarget(event.currentTarget.value)}
              />
              <Switch
                label={text('transferOverwrite')}
                description={text('transferOverwriteHint')}
                checked={overwrite}
                onChange={(event) => setOverwrite(event.currentTarget.checked)}
              />
              {mode === 'import' && (
                <Switch
                  color='red'
                  label={text('transferWipe')}
                  description={text(stopped ? 'transferWipeHint' : 'transferWipeStop')}
                  checked={wipe}
                  disabled={!canDelete || (!stopped && !wipe)}
                  onChange={(event) => setWipe(event.currentTarget.checked)}
                />
              )}
              {mode !== 'copy' && (
                <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
                  <TagsInput
                    label={text('transferInclude')}
                    description={text('transferIncludeHint')}
                    placeholder='*.jar'
                    value={include}
                    onChange={setInclude}
                  />
                  <TagsInput
                    label={text('transferExclude')}
                    description={text('transferExcludeHint')}
                    placeholder='logs/'
                    value={exclude}
                    onChange={setExclude}
                  />
                </div>
              )}
              {mode === 'import' && !stopped && (
                <Text size='sm' c='yellow'>
                  {text('transferRunningServer')}
                </Text>
              )}
              <Group>
                <Button
                  loading={starting}
                  disabled={!canStart || !target.trim() || !source || (mode !== 'copy' && busy) || (wipe && !stopped)}
                  onClick={() => (wipe && mode === 'import' ? setConfirming(true) : void start())}
                >
                  {text('transferStart')}
                </Button>
                {mode !== 'copy' && busy && (
                  <Text size='sm' c='dimmed'>
                    {text('transferBusy')}
                  </Text>
                )}
              </Group>
            </div>
          </Card>
        </>
      )}

      <ConfirmationModal
        title={text('transferWipeTitle')}
        opened={confirming}
        onClose={() => setConfirming(false)}
        confirm={text('transferStart')}
        onConfirmed={() => void start()}
      >
        <Text size='sm'>{text('transferWipeWarning', { name: target })}</Text>
      </ConfirmationModal>
    </div>
  );
}

export default function TransferPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const [mode, setMode] = useState<Mode>('import');

  const transfers = useQuery({
    queryKey: transfersKey(uuid),
    queryFn: () => fetchTransfers(uuid),
    refetchInterval: (query) => (query.state.data?.current ? REFRESH_MS : false),
  });
  const current = transfers.data?.current ?? null;
  const history = transfers.data?.history ?? [];

  const cancel = async () => {
    try {
      await cancelTransfer(uuid);
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
      throw error;
    } finally {
      await queryClient.invalidateQueries({ queryKey: transfersKey(uuid) });
    }
  };

  return (
    <ServerContentContainer
      title={text('transferTitle')}
      contentRight={
        <SegmentedControl
          value={mode}
          onChange={(value) => setMode(value as Mode)}
          data={[
            { value: 'import', label: text('modeImport') },
            { value: 'export', label: text('modeExport') },
            { value: 'copy', label: text('modeCopy') },
          ]}
        />
      }
    >
      {transfers.isPending ? (
        <Spinner.Centered />
      ) : transfers.isError ? (
        <ErrorState error={httpErrorToHuman(transfers.error)} onRetry={() => void transfers.refetch()} />
      ) : (
        <div className='flex flex-col gap-4'>
          {current && <TransferCard transfer={current} onCancel={cancel} />}
          <Text size='sm' c='dimmed'>
            <FontAwesomeIcon icon={mode === 'copy' ? faServer : faArrowRightArrowLeft} className='mr-2' />
            {text(modeHints[mode])}
          </Text>
          <TransferForm key={mode} mode={mode} busy={current !== null} />
          {history.length > 0 && (
            <section className='flex flex-col gap-3'>
              <Text fw={600}>{text('transferHistory')}</Text>
              {history.map((transfer) => (
                <TransferCard key={transfer.id} transfer={transfer} />
              ))}
            </section>
          )}
        </div>
      )}
    </ServerContentContainer>
  );
}

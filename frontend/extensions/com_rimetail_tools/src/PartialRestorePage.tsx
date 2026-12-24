import { faBoxArchive, faFolderOpen, faLock } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { createSearchParams, useNavigate } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import BackupsSubNavigation from '@/pages/server/backups/BackupsSubNavigation.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import FolderPicker from './FolderPicker.tsx';
import {
  type Backup,
  backupRoot,
  listBackupFolder,
  listBackupPlayers,
  listBackups,
  newKeepFolder,
  playerParts,
  RestoreError,
  type RestorePart,
  restoreParts,
} from './partialRestore.ts';
import { hasWorlds } from './software.ts';
import { type TextKey, useText } from './text.ts';
import { useStoppedServer } from './useSoftware.ts';
import { listWorlds } from './worlds.ts';

type Kind = 'world' | 'player' | 'files';
type Choose = (parts: RestorePart[]) => void;

const SHOWN_TARGETS = 8;
const kinds: { id: Kind; label: TextKey }[] = [
  { id: 'world', label: 'partialWorld' },
  { id: 'player', label: 'partialPlayer' },
  { id: 'files', label: 'partialFiles' },
];

const samePath = (path: string): RestorePart => ({ from: path, to: path });

function useErrorText() {
  const text = useText();

  return (error: unknown): string =>
    error instanceof RestoreError ? text(error.key, error.values) : httpErrorToHuman(error);
}

function Choice({
  label,
  hint,
  options,
  onChoose,
}: {
  label: string;
  hint: string;
  options: { value: string; label: string }[];
  onChoose: (value: string) => Promise<void> | void;
}) {
  const text = useText();
  const errorText = useErrorText();
  const { addToast } = useToast();
  const [picked, setPicked] = useState<string | null>(options.length === 1 ? options[0].value : null);
  const [loading, setLoading] = useState(false);

  const choose = async () => {
    if (!picked) return;
    setLoading(true);
    try {
      await onChoose(picked);
    } catch (error) {
      addToast(errorText(error), 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className='flex flex-col gap-3'>
      <Text size='sm'>{hint}</Text>
      <Select
        className='w-full sm:w-96'
        label={label}
        placeholder={label}
        value={picked}
        onChange={setPicked}
        data={options}
        searchable
      />
      <Button className='self-start' loading={loading} disabled={!picked} onClick={choose}>
        {text('partialRestore')}
      </Button>
    </div>
  );
}

function WorldChoice({ backup, onChoose }: { backup: Backup; onChoose: Choose }) {
  const text = useText();
  const uuid = useServerStore((state) => state.server.uuid);
  const worlds = useQuery({
    queryKey: ['rimetail', 'backup-worlds', uuid, backup.uuid],
    queryFn: () => listWorlds(uuid, backupRoot(backup)),
  });

  if (worlds.isPending) return <Spinner.Centered />;
  if (worlds.isError) {
    return <ErrorState error={httpErrorToHuman(worlds.error)} onRetry={() => void worlds.refetch()} />;
  }
  if (worlds.data.length === 0) return <Text size='sm'>{text('partialNoWorlds')}</Text>;

  return (
    <Choice
      label={text('partialWorld')}
      hint={text('partialWorldHint')}
      options={worlds.data.map(({ name, active }) => ({
        value: name,
        label: active ? `${name} (${text('activeWorld')})` : name,
      }))}
      onChoose={(name) => onChoose((worlds.data.find((world) => world.name === name)?.folders ?? []).map(samePath))}
    />
  );
}

function PlayerChoice({ backup, onChoose }: { backup: Backup; onChoose: Choose }) {
  const text = useText();
  const uuid = useServerStore((state) => state.server.uuid);
  const saved = useQuery({
    queryKey: ['rimetail', 'backup-players', uuid, backup.uuid],
    queryFn: () => listBackupPlayers(uuid, backup),
  });

  if (saved.isPending) return <Spinner.Centered />;
  if (saved.isError) {
    return <ErrorState error={httpErrorToHuman(saved.error)} onRetry={() => void saved.refetch()} />;
  }

  const { players, world } = saved.data;
  if (players.length === 0) return <Text size='sm'>{text('partialNoPlayers', { name: world })}</Text>;

  return (
    <Choice
      label={text('partialPickPlayer')}
      hint={text('partialPlayerHint', { name: world })}
      options={players.map((player) => ({ value: player.uuid, label: player.name }))}
      onChoose={async (id) => {
        const player = players.find((entry) => entry.uuid === id);
        if (player) onChoose(await playerParts(uuid, backup, saved.data, player));
      }}
    />
  );
}

function FileChoice({ backup, onChoose }: { backup: Backup; onChoose: Choose }) {
  const text = useText();
  const uuid = useServerStore((state) => state.server.uuid);
  const [path, setPath] = useState('/');
  const [selection, setSelection] = useState<string[]>([]);
  const folder = useQuery({
    queryKey: ['rimetail', 'backup-folder', uuid, backup.uuid, path],
    queryFn: () => listBackupFolder(uuid, backup, path),
    placeholderData: (previous) => previous,
  });

  if (folder.isPending) return <Spinner.Centered />;
  if (folder.isError) {
    return <ErrorState error={httpErrorToHuman(folder.error)} onRetry={() => void folder.refetch()} />;
  }

  return (
    <div className='flex flex-col gap-3'>
      <FolderPicker
        listing={folder.data}
        loading={folder.isPlaceholderData}
        selection={selection}
        nothingPicked='partialPickFiles'
        onSelect={setSelection}
        onOpen={(next) => {
          setPath(next);
          setSelection([]);
        }}
      />
      <Button
        className='self-start'
        disabled={selection.length === 0 || folder.isPlaceholderData}
        onClick={() => onChoose(selection.map((name) => samePath(`${path}/${name}`.replace(/^\/+/, ''))))}
      >
        {text('partialRestore')}
      </Button>
    </div>
  );
}

export default function PartialRestorePage() {
  const text = useText();
  const errorText = useErrorText();
  const { language } = useTranslations();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const whileStopped = useStoppedServer();
  const { uuid, uuidShort, egg } = useServerStore((state) => state.server);
  const socket = useServerStore((state) => state.socketInstance);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canPower = useServerCan(['control.stop', 'control.start'], false);
  const canRestore = useServerCan(
    ['backups.restore', 'files.read', 'files.read-content', 'files.create', 'files.update', 'files.delete'],
    false,
  );
  const minecraft = hasWorlds(egg.name);
  const [backupId, setBackupId] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>(minecraft ? 'world' : 'files');
  const [pending, setPending] = useState<{ parts: RestorePart[]; keepFolder: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<{ message: string; keepFolder: string | null } | null>(null);
  const [restoring, setRestoring] = useState(false);

  const backups = useQuery({
    queryKey: ['rimetail', 'partial-backups', uuid],
    queryFn: () => listBackups(uuid),
    enabled: canRestore,
  });
  const backup = backups.data?.find((entry) => entry.uuid === backupId);
  const root = useQuery({
    queryKey: ['rimetail', 'backup-folder', uuid, backupId, '/'],
    queryFn: () => (backup ? listBackupFolder(uuid, backup, '/') : null),
    enabled: backup?.isBrowsable === true,
    retry: false,
  });

  const choose: Choose = (parts) => {
    setOutcome(null);
    setPending({ parts, keepFolder: newKeepFolder() });
    setConfirming(true);
  };

  const restore = async () => {
    if (!backup || !pending) return;
    if (!socket) throw new Error(text('playersNoConsole'));

    const { parts, keepFolder } = pending;
    setRestoring(true);
    try {
      const { kept, started } = await restoreParts(uuid, socket, backup, parts, keepFolder, whileStopped);
      const message = [
        text('partialDone'),
        kept && text('partialKept', { folder: `/${keepFolder}` }),
        !started && text('partialNotStarted'),
      ]
        .filter(Boolean)
        .join(' ');
      setOutcome({ message, keepFolder: kept ? keepFolder : null });
      addToast(text('partialDone'), 'success');
    } catch (error) {
      const unfinished = error instanceof RestoreError && error.key === 'partialUndoFailed';
      setOutcome({ message: errorText(error), keepFolder: unfinished ? keepFolder : null });
      addToast(errorText(error), 'error');
    } finally {
      setConfirming(false);
      setRestoring(false);
      await queryClient.invalidateQueries({ queryKey: ['rimetail'] });
    }
  };

  const page = (children: ReactNode) => (
    <ServerContentContainer title={text('partialTitle')} subtitle={text('partialHint')}>
      <BackupsSubNavigation />
      {children}
    </ServerContentContainer>
  );

  if (!canRestore || (!stopped && !canPower)) {
    return page(<EmptyState icon={faLock} title={text('partialTitle')} description={text('partialNoAccess')} />);
  }
  if (backups.isPending) return page(<Spinner.Centered />);
  if (backups.isError) {
    return page(<ErrorState error={httpErrorToHuman(backups.error)} onRetry={() => void backups.refetch()} />);
  }
  if (backups.data.length === 0) {
    return page(
      <EmptyState icon={faBoxArchive} title={text('partialNoBackups')} description={text('partialNoBackupsHint')} />,
    );
  }

  const describe = (entry: Backup) =>
    [
      entry.name,
      entry.created.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' }),
      ...(entry.isBrowsable ? [] : [text('partialClosed')]),
    ].join(' · ');

  return page(
    <div className='mt-4 flex flex-col gap-4'>
      {outcome && (
        <Card p='md' role='status'>
          <Text size='sm' className='break-words'>
            {outcome.message}
          </Text>
          {outcome.keepFolder && (
            <Button
              className='mt-3 self-start'
              size='xs'
              variant='default'
              onClick={() =>
                navigate(`/server/${uuidShort}/files?${createSearchParams({ directory: `/${outcome.keepFolder}` })}`)
              }
              leftSection={<FontAwesomeIcon icon={faFolderOpen} />}
            >
              {text('partialOpenFolder')}
            </Button>
          )}
        </Card>
      )}
      <Card p='md'>
        <div className='flex flex-col gap-4'>
          <Select
            className='w-full sm:w-[32rem]'
            label={text('partialBackup')}
            placeholder={text('partialPickBackup')}
            value={backupId}
            onChange={setBackupId}
            data={backups.data.map((entry) => ({ value: entry.uuid, label: describe(entry) }))}
            searchable
          />
          {backup && !backup.isBrowsable && <Text size='sm'>{text('partialClosedHint')}</Text>}
          {backup?.isBrowsable &&
            (root.isPending ? (
              <Spinner.Centered />
            ) : root.isError ? (
              <ErrorState
                error={`${text('partialUnreadable')} ${httpErrorToHuman(root.error)}`}
                onRetry={() => void root.refetch()}
              />
            ) : (
              <>
                {minecraft && (
                  <SegmentedControl
                    aria-label={text('partialKind')}
                    className='self-start'
                    value={kind}
                    onChange={(value) => setKind(value as Kind)}
                    data={kinds.map(({ id, label }) => ({ value: id, label: text(label) }))}
                  />
                )}
                {kind === 'world' && <WorldChoice key={backup.uuid} backup={backup} onChoose={choose} />}
                {kind === 'player' && <PlayerChoice key={backup.uuid} backup={backup} onChoose={choose} />}
                {kind === 'files' && <FileChoice key={backup.uuid} backup={backup} onChoose={choose} />}
              </>
            ))}
        </div>
      </Card>

      <ConfirmationModal
        title={text('partialConfirm', { name: backup?.name ?? '' })}
        opened={confirming}
        onClose={() => {
          if (!restoring) setConfirming(false);
        }}
        confirm={text('partialRestore')}
        onConfirmed={restore}
      >
        <Text size='sm'>{text('partialReplaces')}</Text>
        <ul className='my-2 list-disc pl-5 text-sm break-all'>
          {pending?.parts.slice(0, SHOWN_TARGETS).map(({ to }) => (
            <li key={to}>/{to}</li>
          ))}
          {pending && pending.parts.length > SHOWN_TARGETS && (
            <li>{text('partialMore', { count: pending.parts.length - SHOWN_TARGETS })}</li>
          )}
        </ul>
        <Text size='sm'>{text('partialSafe', { folder: `/${pending?.keepFolder ?? ''}` })}</Text>
        <Text size='sm' mt='sm'>
          {text('partialSpace')}
          {!stopped && ` ${text('stopsServer')}`}
        </Text>
      </ConfirmationModal>
    </div>,
  );
}

import { faArrowsRotate, faRotateLeft } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore, useServerStoreApi } from '@/stores/server.ts';
import type { AddonKind } from './software.ts';
import { fetchProjectTitles } from './modrinth.ts';
import {
  copyDate,
  finishUpdate,
  isUnfinished,
  type OutdatedPlugin,
  type PluginStatus,
  readSafetyCopies,
  type SafetyCopy,
  undoUpdate,
  type UpdateContext,
  type UpdateOutcome,
  updatePlugins,
} from './pluginUpdates.ts';
import { useText } from './text.ts';

const PERMISSIONS = [
  'files.create',
  'files.read',
  'files.read-content',
  'files.update',
  'control.start',
  'control.stop',
];

type Progress = { isRunning: true; message: string } | ({ isRunning: false } & UpdateOutcome);
type UpdateJob = (context: UpdateContext) => Promise<UpdateOutcome>;

const progressKey = (uuid: string) => ['rimetail', 'plugin-update-progress', uuid];
const copiesKey = (uuid: string) => ['rimetail', 'plugin-update-copies', uuid];

export function usePluginUpdater(kind: AddonKind, addonFilesKey: string[]) {
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const store = useServerStoreApi();
  const uuid = useServerStore((state) => state.server.uuid);
  const isConnected = useServerStore((state) => state.socketConnected);
  const isPermitted = useServerCan(PERMISSIONS, false);
  const canReadCopies = useServerCan(['files.read', 'files.read-content'], false);
  const mutationKey = ['rimetail', 'plugin-update', uuid];
  const isBusy = useIsMutating({ mutationKey }) > 0;

  const show = (progress: Progress | null) => queryClient.setQueryData(progressKey(uuid), progress);
  const progress = useQuery<Progress | null>({
    queryKey: progressKey(uuid),
    queryFn: () => null,
    enabled: false,
    initialData: null,
  });
  const copies = useQuery({
    queryKey: copiesKey(uuid),
    queryFn: () => readSafetyCopies(uuid),
    enabled: canReadCopies && !isBusy,
  });
  const unfinished = copies.data?.copies.find(isUnfinished);

  const { mutate: run } = useMutation({
    mutationKey,
    mutationFn: (job: UpdateJob) => job({ uuid, store, onStep: (message) => show({ isRunning: true, message }) }),
    onMutate: () => show(null),
    onSuccess: (outcome) => {
      show({ isRunning: false, ...outcome });
      addToast(outcome.message, outcome.color === 'green' ? 'success' : 'warning');
    },
    onError: (error) => {
      show({ isRunning: false, message: httpErrorToHuman(error), color: 'red' });
      addToast(httpErrorToHuman(error), 'error');
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: copiesKey(uuid) }),
        queryClient.invalidateQueries({ queryKey: addonFilesKey }),
      ]),
  });

  return {
    isBusy,
    isPermitted,
    canUpdate: isPermitted && isConnected && !isBusy && copies.isSuccess && !unfinished,
    canRecover: isPermitted && isConnected && !isBusy,
    progress: progress.data,
    dismiss: () => show(null),
    copies,
    unfinished,
    undoable: copies.data?.copies.find(({ phase }) => phase === 'done'),
    update: (plugins: OutdatedPlugin[]) => run((context) => updatePlugins(context, kind, plugins)),
    finish: (copy: SafetyCopy) => run((context) => finishUpdate(context, copy)),
    undo: (copy: SafetyCopy, withSettings: boolean) => run((context) => undoUpdate(context, copy, withSettings)),
  };
}

type PluginUpdater = ReturnType<typeof usePluginUpdater>;

export function PluginStatusBadge({ status }: { status: PluginStatus }) {
  const text = useText();
  if (status.state === 'latest') return <Badge color='green'>{text('updateLatest')}</Badge>;
  if (status.state === 'outdated') return <Badge color='yellow'>{text('updateOutdated')}</Badge>;

  return <Badge color='gray'>{text('updateUnknown')}</Badge>;
}

export function PluginStatusDetails({ status }: { status: PluginStatus }) {
  const text = useText();
  const installed = status.installed?.version_number;
  const details =
    status.state === 'outdated'
      ? `${installed} → ${status.newest.version_number}`
      : status.state === 'unknown'
        ? [installed, text(status.reason)].filter(Boolean).join('. ')
        : installed;

  return (
    <Text size='xs' c='dimmed' className='break-words'>
      {details}
    </Text>
  );
}

function VersionChanges({ copy }: { copy: SafetyCopy }) {
  return copy.plugins.map(({ oldFile, oldVersion, newVersion }) => (
    <Text key={oldFile} size='sm' className='break-all'>
      {oldFile}: {oldVersion} → {newVersion}
    </Text>
  ));
}

export function UpdateModal({
  plugins,
  statuses,
  updater,
  onClose,
}: {
  plugins: OutdatedPlugin[];
  statuses: Map<string, PluginStatus>;
  updater: PluginUpdater;
  onClose: () => void;
}) {
  const text = useText();
  const isRunning = useServerStore((state) => state.state !== 'offline');
  const known = new Set([...statuses.values()].flatMap(({ installed }) => installed?.project_id ?? []));
  const missingIds = [
    ...new Set(
      plugins.flatMap(({ newest }) =>
        newest.dependencies.flatMap(({ project_id, dependency_type }) =>
          project_id && dependency_type === 'required' && !known.has(project_id) ? [project_id] : [],
        ),
      ),
    ),
  ];
  const missing = useQuery({
    queryKey: ['rimetail', 'project-titles', missingIds],
    queryFn: () => fetchProjectTitles(missingIds),
    enabled: missingIds.length > 0,
  });

  return (
    <ConfirmationModal
      title={text('updateTitle')}
      opened
      onClose={onClose}
      confirm={text('updateOne')}
      confirmColor='blue'
      onConfirmed={() => {
        updater.update(plugins);
        onClose();
      }}
    >
      <div className='flex flex-col gap-3'>
        <div>
          {plugins.map(({ fileName, installed, newest }) => (
            <Text key={fileName} size='sm' className='break-all'>
              {fileName}: {installed.version_number} → {newest.version_number}
            </Text>
          ))}
        </div>
        {!!missing.data?.length && (
          <Text size='sm' c='yellow'>
            {text('requires', { names: missing.data.join(', ') })}
          </Text>
        )}
        <Text size='sm' c={isRunning ? 'yellow' : undefined}>
          {text(isRunning ? 'updateRestartWarning' : 'updateStartNotice')}
        </Text>
        <Text size='sm' c='dimmed'>
          {text('updateSafetyNotice')}
        </Text>
      </div>
    </ConfirmationModal>
  );
}

function UndoModal({ copy, updater, onClose }: { copy: SafetyCopy; updater: PluginUpdater; onClose: () => void }) {
  const text = useText();
  const isRunning = useServerStore((state) => state.state !== 'offline');
  const [withSettings, setWithSettings] = useState(false);

  return (
    <ConfirmationModal
      title={text('updateUndoTitle')}
      opened
      onClose={onClose}
      confirm={text('updateUndo')}
      onConfirmed={() => {
        updater.undo(copy, withSettings);
        onClose();
      }}
    >
      <div className='flex flex-col gap-3'>
        <div>
          <VersionChanges copy={copy} />
        </div>
        {isRunning && (
          <Text size='sm' c='yellow'>
            {text('updateRestartWarning')}
          </Text>
        )}
        {copy.settingsCopied && copy.plugins.some(({ hasSettings }) => hasSettings) && (
          <Checkbox
            label={text('updateUndoSettings')}
            checked={withSettings}
            onChange={(event) => setWithSettings(event.currentTarget.checked)}
          />
        )}
      </div>
    </ConfirmationModal>
  );
}

export function UpdatePanel({
  updater,
  statuses,
  error,
  hasPlugins,
  onUpdateAll,
}: {
  updater: PluginUpdater;
  statuses: Map<string, PluginStatus> | undefined;
  error: unknown;
  hasPlugins: boolean;
  onUpdateAll: (plugins: OutdatedPlugin[]) => void;
}) {
  const text = useText();
  const [undoing, setUndoing] = useState<SafetyCopy | null>(null);
  const { progress, copies, unfinished, undoable } = updater;
  const found = [...(statuses?.values() ?? [])];
  const outdated = found.filter((status) => status.state === 'outdated');
  const unknown = found.filter((status) => status.state === 'unknown').length;

  return (
    <div className='flex flex-col gap-2 mb-4'>
      {updater.isBusy ? (
        <Card p='md'>
          <Group gap='md' wrap='nowrap'>
            <Spinner size={24} />
            <div>
              <Text fw={600}>{progress?.message ?? text('updateTitle')}</Text>
              <Text size='sm' c='dimmed'>
                {text('updateKeepOpen')}
              </Text>
            </div>
          </Group>
        </Card>
      ) : (
        progress?.isRunning === false && (
          <Alert color={progress.color} withCloseButton onClose={updater.dismiss}>
            <Text size='sm'>{progress.message}</Text>
          </Alert>
        )
      )}

      {unfinished && !updater.isBusy && (
        <Alert color='yellow' title={text('updateUnfinishedTitle')}>
          <VersionChanges copy={unfinished} />
          <Text size='sm' my='sm'>
            {text('updateUnfinished')}
          </Text>
          <Group gap='xs'>
            {unfinished.phase !== 'undoing' && (
              <Button size='xs' disabled={!updater.canRecover} onClick={() => updater.finish(unfinished)}>
                {text('updateFinish')}
              </Button>
            )}
            <Button size='xs' variant='default' disabled={!updater.canRecover} onClick={() => setUndoing(unfinished)}>
              {text('updateUndo')}
            </Button>
          </Group>
        </Alert>
      )}

      {copies.isError && (
        <Text size='sm' c='red'>
          {httpErrorToHuman(copies.error)}
        </Text>
      )}
      {!!copies.data?.damaged.length && (
        <Text size='sm' c='yellow' className='break-all'>
          {text('updateDamagedCopy', { names: copies.data.damaged.join(', ') })}
        </Text>
      )}

      {hasPlugins && (
        <Card p='sm'>
          <Group justify='space-between'>
            <div>
              <Text fw={600}>
                {error
                  ? text('updateCheckFailed', { error: httpErrorToHuman(error) })
                  : !statuses
                    ? text(updater.isPermitted ? 'updateChecking' : 'updateNoPermission')
                    : outdated.length > 0
                      ? text('updateCount', { count: outdated.length })
                      : text('updateNone')}
              </Text>
              {statuses && unknown > 0 && (
                <Text size='xs' c='dimmed'>
                  {text('updateUnknownCount', { count: unknown })}
                </Text>
              )}
              {statuses && !updater.isPermitted && (
                <Text size='xs' c='dimmed'>
                  {text('updateNoPermission')}
                </Text>
              )}
            </div>
            {outdated.length > 0 && (
              <Button
                size='xs'
                disabled={!updater.canUpdate}
                leftSection={<FontAwesomeIcon icon={faArrowsRotate} />}
                onClick={() => onUpdateAll(outdated)}
              >
                {text('updateAll')}
              </Button>
            )}
          </Group>
        </Card>
      )}

      {undoable && !unfinished && (
        <Card p='sm'>
          <Group justify='space-between'>
            <div className='min-w-0'>
              <Text size='sm' c='dimmed'>
                {text('updateLast')}, <FormattedTimestamp timestamp={copyDate(undoable.id)} />
              </Text>
              <VersionChanges copy={undoable} />
            </div>
            <Button
              size='xs'
              variant='default'
              disabled={!updater.canUpdate}
              leftSection={<FontAwesomeIcon icon={faRotateLeft} />}
              onClick={() => setUndoing(undoable)}
            >
              {text('updateUndo')}
            </Button>
          </Group>
        </Card>
      )}

      {undoing && <UndoModal copy={undoing} updater={updater} onClose={() => setUndoing(null)} />}
    </div>
  );
}

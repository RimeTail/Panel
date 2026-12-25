import { faDownload, faEarthEurope, faRotateLeft, faTrash, faUpload } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import downloadFiles from '@/api/server/files/downloadFiles.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Icon from '@/elements/data-display/Icon.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Progress from '@/elements/feedback/Progress.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import FileInput from '@/elements/input/FileInput.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { downloadUrl } from '@/lib/network/url.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { SafetyBackupChoice, useSafetyBackup } from './SafetyBackup.tsx';
import { hasWorlds } from './software.ts';
import { type TextKey, useText } from './text.ts';
import { useStoppedServer } from './useSoftware.ts';
import {
  activateWorld,
  deleteWorld,
  isWorldArchive,
  isWorldName,
  listWorlds,
  readFolderSizes,
  resetWorld,
  suggestWorldName,
  uploadWorld,
  type World,
} from './worlds.ts';

const worldsKey = (uuid: string) => ['rimetail', 'worlds', uuid];

function UploadModal({ onClose }: { onClose: () => void }) {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const socket = useServerStore((state) => state.socketInstance);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const busy = progress !== null;

  const upload = async () => {
    if (!file || !socket) return;

    abort.current = new AbortController();
    setProgress(0);
    try {
      await uploadWorld(uuid, socket, file, name, setProgress, abort.current.signal);
      addToast(text('worldUploaded', { name }), 'success');
      onClose();
    } catch (error) {
      if (!abort.current.signal.aborted) addToast(httpErrorToHuman(error), 'error');
    } finally {
      setProgress(null);
      await queryClient.invalidateQueries({ queryKey: worldsKey(uuid) });
    }
  };

  return (
    <Modal title={text('uploadWorld')} opened onClose={onClose} closeOnClickOutside={!busy}>
      <FileInput
        label={text('worldArchive')}
        description={text('worldArchiveHint')}
        accept='.zip,.tar.gz,.tgz'
        value={file}
        disabled={busy}
        error={file && !isWorldArchive(file.name) ? text('worldArchiveHint') : undefined}
        onChange={(selected: File | null) => {
          setFile(selected);
          if (selected) setName(suggestWorldName(selected.name));
        }}
      />
      <TextInput
        mt='sm'
        label={text('worldName')}
        description={text('worldNameHint')}
        value={name}
        disabled={busy}
        error={name && !isWorldName(name) ? text('worldNameHint') : undefined}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {busy && (
        <div className='mt-4'>
          <Text size='sm' mb='xs'>
            {text(progress < 100 ? 'uploading' : 'unpacking')}
          </Text>
          <Progress value={progress} indeterminate={progress === 100} />
        </div>
      )}
      <ModalFooter>
        <Button
          loading={busy}
          disabled={!file || file.size === 0 || !socket || !isWorldArchive(file.name) || !isWorldName(name)}
          onClick={upload}
        >
          {text('upload')}
        </Button>
        <Button variant='default' onClick={onClose}>
          {text('cancel')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

const dimensionLabels: { suffix: string; label: TextKey }[] = [
  { suffix: '_nether', label: 'dimensionNether' },
  { suffix: '_the_end', label: 'dimensionEnd' },
];

function WorldCard({ world, size, actions }: { world: World; size: number | null; actions: ReactNode }) {
  const text = useText();
  const dimensions = world.folders
    .filter((folder) => folder !== world.name)
    .flatMap((folder) => dimensionLabels.find(({ suffix }) => folder === world.name + suffix) ?? []);

  return (
    <Card p='md'>
      <Group justify='space-between'>
        <Group gap='md' wrap='nowrap' className='min-w-0'>
          <Icon icon={faEarthEurope} size='2x' className='shrink-0 opacity-70' />
          <div className='min-w-0'>
            <Group gap='xs'>
              <Text fw={600} size='lg' className='break-all'>
                {world.name}
              </Text>
              {world.active && <Badge variant='light'>{text('activeWorld')}</Badge>}
            </Group>
            <Text size='sm' c='dimmed'>
              {[
                [text('dimensionOverworld'), ...dimensions.map(({ label }) => text(label))].join(', '),
                ...(size === null ? [] : [bytesToString(size)]),
              ].join(' · ')}
            </Text>
          </div>
        </Group>
        <Group gap='xs'>{actions}</Group>
      </Group>
    </Card>
  );
}

export default function WorldsPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canPower = useServerCan(['control.stop', 'control.start'], false);
  const whileStopped = useStoppedServer();
  const canDownload = useServerCan('files.read-content');
  const canEdit = useServerCan(['files.read-content', 'files.update'], false);
  const canDelete = useServerCan('files.delete');
  const canUpload = useServerCan(['files.create', 'files.archive', 'files.update', 'files.delete'], false);
  const [uploading, setUploading] = useState(false);
  const [resetting, setResetting] = useState<World | null>(null);
  const [deleting, setDeleting] = useState<World | null>(null);
  const [activating, setActivating] = useState<World | null>(null);
  const [seed, setSeed] = useState('');
  const safetyBackup = useSafetyBackup(resetting !== null);

  const supported = useServerStore((state) => hasWorlds(state.server.egg.name));
  const worlds = useQuery({ queryKey: worldsKey(uuid), queryFn: () => listWorlds(uuid), enabled: supported });

  const sizes = useQuery({
    queryKey: [...worldsKey(uuid), 'sizes'],
    queryFn: () => readFolderSizes(uuid),
    enabled: supported,
  });

  const finish = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: worldsKey(uuid) });
    addToast(message, 'success');
  };

  const download = async (world: World) => {
    try {
      const { url } = await downloadFiles(uuid, '/', world.folders, true, 'zip');
      downloadUrl(url, () => addToast(text('downloadFailed'), 'error'));
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

  const active = worlds.data?.find((world) => world.active);
  const others = worlds.data?.filter((world) => !world.active) ?? [];
  const canStop = stopped || canPower;
  const sizeOf = (world: World) =>
    sizes.data ? world.folders.reduce((total, folder) => total + (sizes.data[folder] ?? 0), 0) : null;
  const restartNote = !stopped && (
    <Text size='sm' mt='sm'>
      {text('stopsServer')}
    </Text>
  );
  const downloadButton = (world: World) => (
    <Button
      size='xs'
      variant='default'
      disabled={!canDownload}
      leftSection={<FontAwesomeIcon icon={faDownload} />}
      onClick={() => download(world)}
    >
      {text('download')}
    </Button>
  );

  if (!supported) {
    return (
      <ServerContentContainer title={text('worlds')}>
        <EmptyState icon={faEarthEurope} title={text('unsupported')} description={text('unsupportedPageHint')} />
      </ServerContentContainer>
    );
  }

  return (
    <ServerContentContainer
      title={text('worlds')}
      contentRight={
        <Button
          disabled={!canUpload}
          leftSection={<FontAwesomeIcon icon={faUpload} />}
          onClick={() => setUploading(true)}
        >
          {text('uploadWorld')}
        </Button>
      }
    >
      {worlds.isPending ? (
        <Spinner.Centered />
      ) : worlds.isError ? (
        <ErrorState error={httpErrorToHuman(worlds.error)} onRetry={() => void worlds.refetch()} />
      ) : worlds.data.length === 0 ? (
        <EmptyState icon={faEarthEurope} title={text('noWorlds')} description={text('noWorldsHint')} />
      ) : (
        <div className='flex flex-col gap-6'>
          {active ? (
            <section>
              <Text fw={600} mb='sm'>
                {text('activeWorldTitle')}
              </Text>
              <WorldCard
                world={active}
                size={sizeOf(active)}
                actions={
                  <>
                    {downloadButton(active)}
                    <Button
                      size='xs'
                      color='red'
                      variant='light'
                      disabled={!canStop || !canEdit || !canDelete}
                      leftSection={<FontAwesomeIcon icon={faRotateLeft} />}
                      onClick={() => {
                        setSeed('');
                        setResetting(active);
                      }}
                    >
                      {text('resetWorld')}
                    </Button>
                  </>
                }
              />
            </section>
          ) : (
            <Text size='sm' c='dimmed'>
              {text('activeWorldMissing')}
            </Text>
          )}

          <section>
            <Text fw={600} mb='sm'>
              {text('otherWorlds')}
            </Text>
            {others.length === 0 ? (
              <Text size='sm' c='dimmed'>
                {text('otherWorldsNone')}
              </Text>
            ) : (
              <div className='flex flex-col gap-3'>
                {others.map((world) => (
                  <WorldCard
                    key={world.name}
                    world={world}
                    size={sizeOf(world)}
                    actions={
                      <>
                        <Button
                          size='xs'
                          disabled={!canStop || !canEdit || !isWorldName(world.name)}
                          onClick={() => setActivating(world)}
                        >
                          {text('useWorld')}
                        </Button>
                        {downloadButton(world)}
                        <Button
                          size='xs'
                          color='red'
                          variant='light'
                          disabled={!canStop || !canDelete}
                          leftSection={<FontAwesomeIcon icon={faTrash} />}
                          onClick={() => setDeleting(world)}
                        >
                          {text('remove')}
                        </Button>
                      </>
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {uploading && <UploadModal onClose={() => setUploading(false)} />}

      <ConfirmationModal
        title={text('resetWorldTitle', { name: resetting?.name ?? '' })}
        opened={resetting !== null}
        onClose={() => setResetting(null)}
        confirm={text('resetWorld')}
        onConfirmed={async () => {
          if (!resetting) return;
          await whileStopped(async () => {
            await safetyBackup.run();
            await resetWorld(uuid, resetting, seed);
          });
          setResetting(null);
          await finish(text('worldReset'));
        }}
      >
        <Text size='sm' mb='sm'>
          {text('resetWorldWarning')}
        </Text>
        <TextInput
          label={text('seed')}
          description={text('seedHint')}
          value={seed}
          maxLength={200}
          onChange={(event) => setSeed(event.currentTarget.value)}
        />
        <SafetyBackupChoice backup={safetyBackup} />
        {restartNote}
      </ConfirmationModal>

      <ConfirmationModal
        title={text('deleteWorldTitle', { name: deleting?.name ?? '' })}
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        confirm={text('remove')}
        onConfirmed={async () => {
          if (!deleting) return;
          await whileStopped(async () => {
            await deleteWorld(uuid, deleting);
          });
          const { name } = deleting;
          setDeleting(null);
          await finish(text('removedToast', { name }));
        }}
      >
        <Text size='sm'>{text('trashWarning')}</Text>
        {restartNote}
      </ConfirmationModal>

      <ConfirmationModal
        title={text('useWorldTitle', { name: activating?.name ?? '' })}
        opened={activating !== null}
        onClose={() => setActivating(null)}
        confirm={text('useWorld')}
        confirmColor='blue'
        onConfirmed={async () => {
          if (!activating) return;
          const { name } = activating;
          await whileStopped(() => activateWorld(uuid, name));
          setActivating(null);
          await finish(text('worldActivated', { name }));
        }}
      >
        <Text size='sm'>{text('useWorldHint')}</Text>
        {restartNote}
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

import { faDownload, faEarthEurope, faRotateLeft, faTrash, faUpload } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import downloadFiles from '@/api/server/files/downloadFiles.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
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
import { downloadUrl } from '@/lib/network/url.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { hasWorlds } from './software.ts';
import { useText } from './text.ts';
import {
  activateWorld,
  deleteWorld,
  isWorldArchive,
  isWorldName,
  listWorlds,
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

export default function WorldsPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canDownload = useServerCan('files.read-content');
  const canEdit = useServerCan(['files.read-content', 'files.update'], false);
  const canDelete = useServerCan('files.delete');
  const canUpload = useServerCan(['files.create', 'files.archive', 'files.update', 'files.delete'], false);
  const [uploading, setUploading] = useState(false);
  const [resetting, setResetting] = useState<World | null>(null);
  const [deleting, setDeleting] = useState<World | null>(null);
  const [seed, setSeed] = useState('');

  const supported = useServerStore((state) => hasWorlds(state.server.egg.name));
  const worlds = useQuery({ queryKey: worldsKey(uuid), queryFn: () => listWorlds(uuid), enabled: supported });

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

  const activate = async (world: World) => {
    try {
      await activateWorld(uuid, world.name);
      await finish(text('worldActivated', { name: world.name }));
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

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
      {!stopped && (
        <Text size='sm' c='dimmed' mb='sm'>
          {text('worldsStopHint')}
        </Text>
      )}

      {worlds.isPending ? (
        <Spinner.Centered />
      ) : worlds.isError ? (
        <ErrorState error={httpErrorToHuman(worlds.error)} onRetry={() => void worlds.refetch()} />
      ) : worlds.data.length === 0 ? (
        <EmptyState icon={faEarthEurope} title={text('noWorlds')} description={text('noWorldsHint')} />
      ) : (
        <div className='flex flex-col gap-2'>
          {worlds.data.map((world) => (
            <Card key={world.name} p='sm'>
              <Group justify='space-between'>
                <div className='min-w-0'>
                  <Group gap='xs'>
                    <Text fw={600} className='break-all'>
                      {world.name}
                    </Text>
                    {world.active && <Badge variant='light'>{text('activeWorld')}</Badge>}
                  </Group>
                  <Text size='xs' c='dimmed' className='break-all'>
                    {world.folders.map((folder) => `/${folder}`).join(', ')}
                  </Text>
                </div>
                <Group gap='xs'>
                  <Button
                    size='xs'
                    variant='default'
                    disabled={!canDownload}
                    leftSection={<FontAwesomeIcon icon={faDownload} />}
                    onClick={() => download(world)}
                  >
                    {text('download')}
                  </Button>
                  {world.active ? (
                    <Button
                      size='xs'
                      color='red'
                      variant='light'
                      disabled={!stopped || !canEdit || !canDelete}
                      leftSection={<FontAwesomeIcon icon={faRotateLeft} />}
                      onClick={() => {
                        setSeed('');
                        setResetting(world);
                      }}
                    >
                      {text('resetWorld')}
                    </Button>
                  ) : (
                    <>
                      <Button
                        size='xs'
                        variant='default'
                        disabled={!stopped || !canEdit || !isWorldName(world.name)}
                        onClick={() => activate(world)}
                      >
                        {text('useWorld')}
                      </Button>
                      <Button
                        size='xs'
                        color='red'
                        variant='light'
                        disabled={!stopped || !canDelete}
                        leftSection={<FontAwesomeIcon icon={faTrash} />}
                        onClick={() => setDeleting(world)}
                      >
                        {text('remove')}
                      </Button>
                    </>
                  )}
                </Group>
              </Group>
            </Card>
          ))}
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
          await resetWorld(uuid, resetting, seed);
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
      </ConfirmationModal>

      <ConfirmationModal
        title={text('deleteWorldTitle', { name: deleting?.name ?? '' })}
        opened={deleting !== null}
        onClose={() => setDeleting(null)}
        confirm={text('remove')}
        onConfirmed={async () => {
          if (!deleting) return;
          await deleteWorld(uuid, deleting);
          const { name } = deleting;
          setDeleting(null);
          await finish(text('removedToast', { name }));
        }}
      >
        {text('trashWarning')}
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

import {
  faCircleInfo,
  faDownload,
  faFileZipper,
  faImage,
  faPalette,
  faTrash,
  faUpload,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import downloadFiles from '@/api/server/files/downloadFiles.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import {
  deleteIcon,
  deletePack,
  isResourcePack,
  MAX_PACK_BYTES,
  PACK_DIRECTORY,
  readCustomization,
  readIcon,
  saveIcon,
  saveTextSettings,
  type TextSettings,
  uploadPack,
} from './customization.ts';
import IconCropModal from './IconCropModal.tsx';
import MotdEditor from './MotdEditor.tsx';
import MotdPreview from './MotdPreview.tsx';
import { hasWorlds } from './software.ts';
import { useText } from './text.ts';

const MAX_PROMPT_LENGTH = 250;

function Field({ title, hint, children }: { title: string; hint: ReactNode; children: ReactNode }) {
  return (
    <div className='min-w-0'>
      <Text fw={600}>{title}</Text>
      <Text size='xs' c='dimmed' mb='xs'>
        {hint}
      </Text>
      {children}
    </div>
  );
}

function useObjectUrl(blob: Blob | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const created = URL.createObjectURL(blob);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [blob]);

  return url;
}

async function openImage(file: File): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    return image;
  } catch (error) {
    URL.revokeObjectURL(image.src);
    throw error;
  }
}

function takeFile(event: ChangeEvent<HTMLInputElement>): File | undefined {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';

  return file;
}

function CustomizationCard() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const canEdit = useServerCan(['files.read', 'files.read-content', 'files.create', 'files.update'], false);
  const canDelete = useServerCan('files.delete');
  const iconInput = useRef<HTMLInputElement>(null);
  const packInput = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<Partial<TextSettings>>({});
  const [cropping, setCropping] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [removing, setRemoving] = useState<'icon' | 'pack' | null>(null);

  const settingsKey = ['rimetail', 'customization', server.uuid];
  const iconKey = ['rimetail', 'icon', server.uuid];
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => readCustomization(server.uuid) });
  const icon = useQuery({ queryKey: iconKey, queryFn: () => readIcon(server.uuid) });
  const iconUrl = useObjectUrl(icon.data);

  useEffect(() => () => upload.current?.abort(), []);

  if (settings.isPending) return <Spinner.Centered />;
  if (settings.isError) {
    return <ErrorState error={httpErrorToHuman(settings.error)} onRetry={() => void settings.refetch()} />;
  }

  const { pack, ...saved } = settings.data;
  const current: TextSettings = { ...saved, ...draft };
  const changed = current.motd !== saved.motd || current.required !== saved.required || current.prompt !== saved.prompt;
  const update = (values: Partial<TextSettings>) => setDraft((previous) => ({ ...previous, ...values }));

  const save = async () => {
    setSaving(true);
    try {
      await saveTextSettings(server.uuid, saved, current);
      await queryClient.invalidateQueries({ queryKey: settingsKey });
      setDraft({});
      addToast(text('changedToast'), 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  const closeCrop = () => {
    if (cropping) URL.revokeObjectURL(cropping.src);
    setCropping(null);
  };

  const chooseIcon = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = takeFile(event);
    if (!file) return;
    try {
      setCropping(await openImage(file));
    } catch {
      addToast(text('iconUnreadable'), 'error');
    }
  };

  const storeIcon = async (blob: Blob) => {
    await saveIcon(server.uuid, blob);
    await queryClient.invalidateQueries({ queryKey: iconKey });
    addToast(text('changedToast'), 'success');
  };

  const choosePack = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = takeFile(event);
    if (!file) return;
    if (file.size > MAX_PACK_BYTES) {
      addToast(text('packTooBig'), 'error');
      return;
    }

    const controller = new AbortController();
    upload.current = controller;
    setProgress(0);
    try {
      if (!(await isResourcePack(file))) throw new Error(text('packInvalid'));
      await uploadPack(server.uuid, server.uuidShort, file, pack, setProgress, controller.signal);
      await queryClient.invalidateQueries({ queryKey: settingsKey });
      addToast(text('changedToast'), 'success');
    } catch (error) {
      if (!controller.signal.aborted) addToast(httpErrorToHuman(error), 'error');
    } finally {
      setProgress(null);
    }
  };

  const downloadPack = async () => {
    if (!pack) return;
    try {
      const url = pack.fileName
        ? (await downloadFiles(server.uuid, `/${PACK_DIRECTORY}`, [pack.fileName], false, 'zip')).url
        : pack.url;
      window.open(url, '_blank', 'noopener');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

  const remove = async () => {
    if (removing === 'icon') {
      await deleteIcon(server.uuid);
      await queryClient.invalidateQueries({ queryKey: iconKey });
    } else {
      await deletePack(server.uuid);
      setDraft(({ required: _required, ...rest }) => rest);
      await queryClient.invalidateQueries({ queryKey: settingsKey });
    }
    setRemoving(null);
    addToast(text('changedToast'), 'success');
  };

  return (
    <div className='flex flex-col gap-5'>
      <div>
        <MotdPreview name={server.name} motd={current.motd} icon={iconUrl} />
        <Text size='xs' c='dimmed' mt='xs'>
          <FontAwesomeIcon icon={faCircleInfo} /> {text('customizationRestart')}
        </Text>
      </div>

      <div className='grid grid-cols-1 gap-6 sm:grid-cols-[11rem_minmax(0,1fr)]'>
        <Field title={text('iconTitle')} hint={text('iconHint')}>
          <div className='flex size-28 items-center justify-center overflow-hidden rounded-md bg-(--mantine-color-default-hover)'>
            {iconUrl ? (
              <img
                src={iconUrl}
                alt={text('iconTitle')}
                className='size-full'
                style={{ imageRendering: 'pixelated' }}
              />
            ) : (
              <FontAwesomeIcon icon={faImage} size='2x' className='text-(--mantine-color-dimmed)' />
            )}
          </div>
          <Group gap='xs' mt='sm'>
            <Button
              size='xs'
              disabled={!canEdit}
              leftSection={<FontAwesomeIcon icon={faUpload} />}
              onClick={() => iconInput.current?.click()}
            >
              {text('upload')}
            </Button>
            {iconUrl && (
              <ActionIcon
                color='red'
                variant='light'
                aria-label={text('remove')}
                disabled={!canDelete}
                onClick={() => setRemoving('icon')}
              >
                <FontAwesomeIcon icon={faTrash} />
              </ActionIcon>
            )}
          </Group>
          <input
            ref={iconInput}
            type='file'
            hidden
            accept='image/png,image/jpeg,image/webp,image/gif'
            onChange={chooseIcon}
          />
        </Field>

        <Field title='MOTD' hint={text('motdHint')}>
          <MotdEditor value={current.motd} disabled={!canEdit || saving} onChange={(motd) => update({ motd })} />
        </Field>

        <Field title={text('packTitle')} hint={text('packHint')}>
          <div className='flex size-28 flex-col items-center justify-center gap-1 rounded-md bg-(--mantine-color-default-hover) p-2 text-center'>
            <FontAwesomeIcon icon={faFileZipper} size='2x' className='text-(--mantine-color-dimmed)' />
            <Text size='xs'>
              {progress !== null
                ? `${progress}%`
                : !pack
                  ? text('packNone')
                  : !pack.fileName
                    ? text('packExternal')
                    : pack.size === null
                      ? text('packMissing')
                      : bytesToString(pack.size)}
            </Text>
            {progress === null && pack?.modified && (
              <Text size='xs' c='dimmed' component='span'>
                <FormattedTimestamp timestamp={pack.modified} />
              </Text>
            )}
          </div>
          <Group gap='xs' mt='sm'>
            <Button
              size='xs'
              disabled={!canEdit}
              loading={progress !== null}
              leftSection={<FontAwesomeIcon icon={faUpload} />}
              onClick={() => packInput.current?.click()}
            >
              {text('upload')}
            </Button>
            {pack && progress === null && (
              <>
                <ActionIcon variant='default' aria-label={text('download')} onClick={downloadPack}>
                  <FontAwesomeIcon icon={faDownload} />
                </ActionIcon>
                <ActionIcon
                  color='red'
                  variant='light'
                  aria-label={text('remove')}
                  disabled={!canEdit || !canDelete}
                  onClick={() => setRemoving('pack')}
                >
                  <FontAwesomeIcon icon={faTrash} />
                </ActionIcon>
              </>
            )}
          </Group>
          <input ref={packInput} type='file' hidden accept='.zip,application/zip' onChange={choosePack} />
        </Field>

        <Field title={text('promptTitle')} hint={text('promptHint')}>
          <div className='flex flex-col gap-3'>
            <Switch
              label={text('packRequired')}
              description={text('packRequiredHint')}
              checked={current.required}
              disabled={!canEdit || saving || !pack}
              onChange={(event) => update({ required: event.currentTarget.checked })}
            />
            <TextInput
              label={text('promptMessage')}
              placeholder={text('promptPlaceholder')}
              value={current.prompt}
              maxLength={MAX_PROMPT_LENGTH}
              disabled={!canEdit || saving}
              onChange={(event) => update({ prompt: event.currentTarget.value })}
            />
          </div>
        </Field>
      </div>

      <Group gap='xs'>
        <Button disabled={!changed || !canEdit} loading={saving} onClick={save}>
          {text('save')}
        </Button>
        <Button variant='default' disabled={!changed || saving} onClick={() => setDraft({})}>
          {text('discard')}
        </Button>
      </Group>

      {cropping && <IconCropModal image={cropping} onSave={storeIcon} onClose={closeCrop} />}
      <ConfirmationModal
        title={text(removing === 'icon' ? 'iconRemoveTitle' : 'packRemoveTitle')}
        opened={removing !== null}
        onClose={() => setRemoving(null)}
        confirm={text('remove')}
        onConfirmed={remove}
      >
        <Text size='sm'>{text(removing === 'icon' ? 'iconRemoveHint' : 'packRemoveHint')}</Text>
      </ConfirmationModal>
    </div>
  );
}

export default function CustomizationPage() {
  const text = useText();
  const eggName = useServerStore((state) => state.server.egg.name);
  const canRead = useServerCan(['files.read', 'files.read-content'], false);

  return (
    <ServerContentContainer title={text('customization')}>
      {canRead && hasWorlds(eggName) ? (
        <Card p='lg'>
          <CustomizationCard />
        </Card>
      ) : (
        <EmptyState icon={faPalette} title={text('unsupported')} description={text('unsupportedPageHint')} />
      )}
    </ServerContentContainer>
  );
}

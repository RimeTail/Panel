import { faPuzzlePiece, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import loadDirectory from '@/api/server/files/loadDirectory.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import {
  fetchProjectTitles,
  fetchProjectVersions,
  type ModrinthProject,
  primaryFile,
  searchProjects,
} from './modrinth.ts';
import ProjectBrowser from './ProjectBrowser.tsx';
import { type AddonKind, addonsFor, hasSpigotPlugins, pullAndWait, readInstalledSoftware } from './software.ts';
import { installedSoftwareKey } from './SoftwarePage.tsx';
import { isTestedWith, type SpigotProject, searchSpigot, spigotDownload, spigotFileName } from './spigot.ts';
import { useText } from './text.ts';

const DISABLED_SUFFIX = '.disabled';

const addonFilesKey = (uuid: string, directory: string) => ['rimetail', 'addons', uuid, directory];

async function downloadAddon(uuid: string, directory: string, url: string, filename: string): Promise<boolean> {
  const existing = await listAddonFiles(uuid, directory);
  if (existing.some(({ name }) => name === filename || name === filename + DISABLED_SUFFIX)) return false;

  await pullAndWait(uuid, `/${directory}`, url, filename);
  const [file] = await statFiles(uuid, `/${directory}`, [filename]);
  if (!file?.file || file.size === 0) {
    await deleteFiles(uuid, `/${directory}`, [filename]).catch(() => undefined);
    throw new Error(`${filename}: 0 B`);
  }

  return true;
}

function InstallModal({
  project,
  kind,
  gameVersion,
  onClose,
}: {
  project: ModrinthProject;
  kind: AddonKind;
  gameVersion: string | null;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const versions = useQuery({
    queryKey: ['rimetail', 'project-versions', project.project_id, kind.loaders, gameVersion],
    queryFn: () => fetchProjectVersions(project.project_id, kind, gameVersion),
  });
  const installable = useMemo(() => (versions.data ?? []).filter((version) => primaryFile(version)), [versions.data]);
  const selected =
    installable.find((version) => version.id === versionId) ??
    installable.find((version) => version.version_type === 'release') ??
    installable[0];

  const requiredIds = (selected?.dependencies ?? [])
    .filter((dependency) => dependency.dependency_type === 'required')
    .flatMap((dependency) => dependency.project_id ?? []);
  const required = useQuery({
    queryKey: ['rimetail', 'project-titles', requiredIds],
    queryFn: () => fetchProjectTitles(requiredIds),
    enabled: requiredIds.length > 0,
  });

  const install = async () => {
    const file = selected && primaryFile(selected);
    if (!file) return;

    setInstalling(true);
    try {
      if (!(await downloadAddon(uuid, kind.directory, file.url, file.filename))) {
        addToast(text('replaceNotice', { name: file.filename }), 'warning');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: addonFilesKey(uuid, kind.directory) });
      addToast(text('installedToast', { name: project.title }), 'success');
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Modal title={project.title} opened onClose={onClose}>
      {versions.isPending ? (
        <Spinner.Centered />
      ) : versions.isError ? (
        <ErrorState error={httpErrorToHuman(versions.error)} onRetry={() => void versions.refetch()} />
      ) : !selected ? (
        <Text c='dimmed'>{text('noCompatible')}</Text>
      ) : (
        <>
          <Select
            label={text('chooseVersion')}
            value={selected.id}
            onChange={setVersionId}
            searchable
            data={installable.map((version) => ({
              value: version.id,
              label: `${version.version_number} (${version.game_versions.at(-1) ?? '?'}${version.version_type === 'release' ? '' : `, ${version.version_type}`})`,
            }))}
          />
          {!!required.data?.length && (
            <Text size='sm' c='yellow' mt='sm'>
              {text('requires', { names: required.data.join(', ') })}
            </Text>
          )}
        </>
      )}
      <ModalFooter>
        <Button disabled={!selected} loading={installing} onClick={install}>
          {text('install')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function SpigotInstallModal({
  project,
  kind,
  gameVersion,
  onClose,
}: {
  project: SpigotProject;
  kind: AddonKind;
  gameVersion: string | null;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const [installing, setInstalling] = useState(false);
  const filename = spigotFileName(project.title);

  const install = async () => {
    setInstalling(true);
    try {
      if (!(await downloadAddon(uuid, kind.directory, spigotDownload(project.project_id), filename))) {
        addToast(text('replaceNotice', { name: filename }), 'warning');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: addonFilesKey(uuid, kind.directory) });
      addToast(text('installedToast', { name: project.title }), 'success');
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Modal title={project.title} opened onClose={onClose}>
      <Text size='sm'>{text('spigotNewest', { name: filename })}</Text>
      {project.testedVersions.length > 0 && (
        <Text size='sm' c='dimmed' mt='sm'>
          {text('spigotTested', { versions: project.testedVersions.join(', ') })}
        </Text>
      )}
      {gameVersion && project.testedVersions.length > 0 && !isTestedWith(project.testedVersions, gameVersion) && (
        <Text size='sm' c='yellow' mt='sm'>
          {text('spigotUntested', { version: gameVersion })}
        </Text>
      )}
      <ModalFooter>
        <Button loading={installing} onClick={install}>
          {text('install')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function BrowseSpigot({ kind, defaultVersion }: { kind: AddonKind; defaultVersion: string | null }) {
  const text = useText();
  const canInstall = useServerCan(['files.create', 'files.read'], false);
  const [project, setProject] = useState<SpigotProject | null>(null);

  return (
    <>
      <Text size='sm' c='dimmed' mb='sm'>
        {text('spigotHint')}
      </Text>
      <ProjectBrowser
        icon={faPuzzlePiece}
        cacheKey='spigot'
        defaultVersion={null}
        canInstall={canInstall}
        placeholder={text('searchSpigot')}
        hasVersionFilter={false}
        search={(query, _gameVersion, page, signal) => searchSpigot(query, page, signal)}
        onInstall={(choice) => setProject(choice as SpigotProject)}
      />
      {project && (
        <SpigotInstallModal
          project={project}
          kind={kind}
          gameVersion={defaultVersion}
          onClose={() => setProject(null)}
        />
      )}
    </>
  );
}

function BrowseAddons({ kind, defaultVersion }: { kind: AddonKind; defaultVersion: string | null }) {
  const canInstall = useServerCan(['files.create', 'files.read'], false);
  const [choice, setChoice] = useState<{ project: ModrinthProject; gameVersion: string | null } | null>(null);

  return (
    <>
      <ProjectBrowser
        icon={faPuzzlePiece}
        cacheKey={kind.loaders.join()}
        defaultVersion={defaultVersion}
        canInstall={canInstall}
        search={(query, gameVersion, page, signal) => searchProjects(query, kind, gameVersion, page, signal)}
        onInstall={(project, gameVersion) => setChoice({ project, gameVersion })}
      />
      {choice && <InstallModal {...choice} kind={kind} onClose={() => setChoice(null)} />}
    </>
  );
}

async function listAddonFiles(uuid: string, directory: string) {
  const [folder] = await statFiles(uuid, '/', [directory]);
  if (!folder?.directory) return [];

  const entries = [];
  for (let page = 1; ; page++) {
    const { entries: result } = await loadDirectory(uuid, `/${directory}`, page, 'name_asc');
    entries.push(...result.data);
    if (result.data.length === 0 || page * result.perPage >= result.total) break;
  }

  return entries.filter((entry) => entry.file && /\.jar(?:\.disabled)?$/.test(entry.name));
}

function InstalledAddons({ kind }: { kind: AddonKind }) {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const canRename = useServerCan('files.update');
  const canDelete = useServerCan('files.delete');
  const [busyFile, setBusyFile] = useState<string | null>(null);

  const files = useQuery({
    queryKey: addonFilesKey(uuid, kind.directory),
    queryFn: () => listAddonFiles(uuid, kind.directory),
  });

  const rename = async (from: string, to: string) => {
    if (files.data?.some(({ name }) => name === to)) throw new Error(text('replaceNotice', { name: to }));
    const { renamed } = await renameFiles({ uuid, root: `/${kind.directory}`, files: [{ from, to }] });
    if (renamed !== 1) throw new Error(`${from} could not be renamed.`);
  };

  const change = async (name: string, action: () => Promise<unknown>, message: string) => {
    setBusyFile(name);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: addonFilesKey(uuid, kind.directory) });
      addToast(message, 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setBusyFile(null);
    }
  };

  if (files.isPending) return <Spinner.Centered />;
  if (files.isError) {
    return <ErrorState error={httpErrorToHuman(files.error)} onRetry={() => void files.refetch()} />;
  }
  if (files.data.length === 0) {
    return (
      <EmptyState
        icon={faPuzzlePiece}
        title={text('noneInstalled')}
        description={text('noneInstalledHint', { directory: kind.directory })}
      />
    );
  }

  return (
    <div className='flex flex-col gap-2'>
      {files.data.map(({ name, size }) => {
        const disabled = name.endsWith(DISABLED_SUFFIX);
        const target = disabled ? name.slice(0, -DISABLED_SUFFIX.length) : name + DISABLED_SUFFIX;
        const root = `/${kind.directory}`;

        return (
          <Card key={name} p='sm'>
            <Group justify='space-between'>
              <div className='min-w-0'>
                <Text fw={600} className='break-all'>
                  {disabled ? target : name}
                </Text>
                <Text size='xs' c='dimmed'>
                  {bytesToString(size)}
                </Text>
              </div>
              <Group gap='xs'>
                {disabled && <Badge color='gray'>{text('disabled')}</Badge>}
                <Button
                  size='xs'
                  variant='default'
                  disabled={!canRename || busyFile !== null}
                  loading={busyFile === name}
                  onClick={() => change(name, () => rename(name, target), text('changedToast'))}
                >
                  {text(disabled ? 'enable' : 'disable')}
                </Button>
                <Button
                  size='xs'
                  color='red'
                  variant='light'
                  disabled={!canDelete || busyFile !== null}
                  leftSection={<FontAwesomeIcon icon={faTrash} />}
                  onClick={() => change(name, () => deleteFiles(uuid, root, [name]), text('removedToast', { name }))}
                >
                  {text('remove')}
                </Button>
              </Group>
            </Group>
          </Card>
        );
      })}
    </div>
  );
}

export default function AddonsPage() {
  const text = useText();
  const server = useServerStore((state) => state.server);
  const [view, setView] = useState<'modrinth' | 'spigot' | 'installed'>('modrinth');

  const installed = useQuery({
    queryKey: installedSoftwareKey(server.uuid),
    queryFn: () => readInstalledSoftware(server.uuid),
  });
  const kind = addonsFor(server.egg.name, installed.data ?? null);

  return (
    <ServerContentContainer
      title={text('addonsTitle')}
      contentRight={
        kind && (
          <SegmentedControl
            value={view}
            onChange={(value) => setView(value as typeof view)}
            data={[
              { value: 'modrinth', label: 'Modrinth' },
              ...(hasSpigotPlugins(kind) ? [{ value: 'spigot', label: 'SpigotMC' }] : []),
              { value: 'installed', label: text('installed') },
            ]}
          />
        )
      }
    >
      {installed.isPending ? (
        <Spinner.Centered />
      ) : !kind ? (
        <EmptyState icon={faPuzzlePiece} title={text('noAddons')} description={text('noAddonsHint')} />
      ) : view === 'spigot' && hasSpigotPlugins(kind) ? (
        <BrowseSpigot kind={kind} defaultVersion={installed.data?.version ?? null} />
      ) : view !== 'installed' ? (
        <BrowseAddons key={kind.loaders.join()} kind={kind} defaultVersion={installed.data?.version ?? null} />
      ) : (
        <InstalledAddons kind={kind} />
      )}
    </ServerContentContainer>
  );
}

import { faDownload, faPuzzlePiece, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import loadDirectory from '@/api/server/files/loadDirectory.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Avatar from '@/elements/data-display/Avatar.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import { Pagination } from '@/elements/data-display/Table.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import {
  fetchProjectTitles,
  fetchProjectVersions,
  type ModrinthProject,
  PAGE_SIZE,
  primaryFile,
  searchProjects,
} from './modrinth.ts';
import { type AddonKind, addonsFor, fetchVersions, pullAndWait, readInstalledSoftware } from './software.ts';
import { installedSoftwareKey } from './SoftwarePage.tsx';
import { useText } from './text.ts';

const DISABLED_SUFFIX = '.disabled';
const ALL_VERSIONS = 'all';

const addonFilesKey = (uuid: string, directory: string) => ['rimetail', 'addons', uuid, directory];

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
      const existing = await statFiles(uuid, `/${kind.directory}`, [file.filename]).catch(() => []);
      if (existing.length > 0) {
        addToast(text('replaceNotice', { name: file.filename }), 'warning');
        return;
      }
      await pullAndWait(uuid, `/${kind.directory}`, file.url, file.filename);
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

function BrowseAddons({ kind, defaultVersion }: { kind: AddonKind; defaultVersion: string | null }) {
  const text = useText();
  const canInstall = useServerCan(['files.create', 'files.read'], false);
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [gameVersion, setGameVersion] = useState<string | null>(defaultVersion);
  const [project, setProject] = useState<ModrinthProject | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(input.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [input]);

  const gameVersions = useQuery({
    queryKey: ['rimetail', 'versions', 'vanilla'],
    queryFn: () => fetchVersions('vanilla'),
    staleTime: 600_000,
  });
  const results = useQuery({
    queryKey: ['rimetail', 'search', kind.loaders, gameVersion, query, page],
    queryFn: ({ signal }) => searchProjects(query, kind, gameVersion, page, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className='grid grid-cols-1 md:grid-cols-[1fr_16rem] gap-3 mb-4'>
        <TextInput
          placeholder={text('searchAddons')}
          aria-label={text('searchAddons')}
          value={input}
          onChange={(event) => setInput(event.currentTarget.value)}
        />
        <Select
          aria-label={text('minecraftVersion')}
          value={gameVersion ?? ALL_VERSIONS}
          onChange={(value) => {
            setGameVersion(value === ALL_VERSIONS ? null : value);
            setPage(1);
          }}
          searchable
          data={[
            { value: ALL_VERSIONS, label: text('allVersions') },
            ...[...new Set([...(defaultVersion ? [defaultVersion] : []), ...(gameVersions.data ?? [])])].map(
              (version) => ({ value: version, label: version }),
            ),
          ]}
        />
      </div>

      {results.isPending ? (
        <Spinner.Centered />
      ) : results.isError ? (
        <ErrorState error={httpErrorToHuman(results.error)} onRetry={() => void results.refetch()} />
      ) : results.data.hits.length === 0 ? (
        <EmptyState icon={faPuzzlePiece} title={text('noneFound')} description={text('noneFoundHint')} />
      ) : (
        <>
          <div className='grid grid-cols-1 xl:grid-cols-2 gap-3 mb-4'>
            {results.data.hits.map((hit) => (
              <Card key={hit.project_id} p='sm'>
                <div className='flex flex-row items-center gap-3'>
                  <Avatar src={hit.icon_url || null} radius='md' alt=''>
                    <FontAwesomeIcon icon={faPuzzlePiece} />
                  </Avatar>
                  <div className='min-w-0 flex-1'>
                    <Anchor href={`https://modrinth.com/project/${hit.slug}`} target='_blank' rel='noreferrer' fw={600}>
                      {hit.title}
                    </Anchor>
                    <Text size='sm' lineClamp={2}>
                      {hit.description}
                    </Text>
                    <Text size='xs' c='dimmed'>
                      {text('by')} {hit.author}, {hit.downloads.toLocaleString()} {text('downloads')}
                    </Text>
                  </div>
                  <Button
                    size='xs'
                    disabled={!canInstall}
                    leftSection={<FontAwesomeIcon icon={faDownload} />}
                    onClick={() => setProject(hit)}
                  >
                    {text('install')}
                  </Button>
                </div>
              </Card>
            ))}
          </div>
          <Pagination
            data={{ total: results.data.total_hits, perPage: PAGE_SIZE, page, data: results.data.hits }}
            onPageSelect={setPage}
          />
        </>
      )}

      {project && (
        <InstallModal project={project} kind={kind} gameVersion={gameVersion} onClose={() => setProject(null)} />
      )}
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
                  onClick={() =>
                    change(
                      name,
                      () => renameFiles({ uuid, root, files: [{ from: name, to: target }] }),
                      text('changedToast'),
                    )
                  }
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
  const [view, setView] = useState<'browse' | 'installed'>('browse');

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
              { value: 'browse', label: text('browse') },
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
      ) : view === 'browse' ? (
        <BrowseAddons key={kind.loaders.join()} kind={kind} defaultVersion={installed.data?.version ?? null} />
      ) : (
        <InstalledAddons kind={kind} />
      )}
    </ServerContentContainer>
  );
}

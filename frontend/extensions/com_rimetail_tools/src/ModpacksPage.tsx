import { faBoxOpen } from '@fortawesome/free-solid-svg-icons';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import installServer from '@/api/server/settings/installServer.ts';
import updateDockerImage from '@/api/server/startup/updateDockerImage.ts';
import updateVariables from '@/api/server/startup/updateVariables.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import Switch from '@/elements/input/Switch.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { fetchPackVersions, type ModrinthProject, searchModpacks, preferReleases } from './modrinth.ts';
import ProjectBrowser from './ProjectBrowser.tsx';
import { SafetyBackupChoice, useSafetyBackup } from './SafetyBackup.tsx';
import { isModpackEgg, javaFor, pickJavaImage } from './software.ts';
import { useText } from './text.ts';

const MODS_DIRECTORY = 'mods';

function InstallPackModal({
  project,
  gameVersion,
  onClose,
}: {
  project: ModrinthProject;
  gameVersion: string | null;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const server = useServerStore((state) => state.server);
  const updateServer = useServerStore((state) => state.updateServer);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canChangeJava = useServerCan('startup.docker-image');
  const [versionId, setVersionId] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const [wipe, setWipe] = useState(searchParams.get('fresh') === '1');
  const [installing, setInstalling] = useState(false);
  const safetyBackup = useSafetyBackup(true);

  const versions = useQuery({
    queryKey: ['rimetail', 'pack-versions', project.project_id, gameVersion],
    queryFn: async () => preferReleases(await fetchPackVersions(project.project_id, gameVersion)),
  });
  const selected = versions.data?.find((version) => version.id === versionId) ?? versions.data?.[0];

  const install = async () => {
    if (!selected) return;

    setInstalling(true);
    let removedMods = false;
    try {
      await safetyBackup.run();
      const java = javaFor(selected.game_versions.at(-1) ?? '');
      const image = pickJavaImage(server.egg.dockerImages, java);
      if (image && image !== server.image && canChangeJava) {
        await updateDockerImage(server.uuid, image);
        updateServer({ image });
      } else if (image !== server.image) {
        addToast(text('javaMissing', { name: project.title, java }), 'warning');
      }
      await updateVariables(server.uuid, [
        { envVariable: 'PROJECT_ID', value: project.project_id },
        { envVariable: 'VERSION_ID', value: selected.id },
      ]);
      if (!wipe) {
        const [mods] = await statFiles(server.uuid, '/', [MODS_DIRECTORY]);
        if (mods) {
          await deleteFiles(server.uuid, '/', [MODS_DIRECTORY]);
          removedMods = true;
        }
      }
      await installServer(server.uuid, { truncateDirectory: wipe, startOnCompletion: false });
      addToast(text('packInstalling', { name: project.title }), 'success');
      navigate(`/server/${server.uuidShort}`);
      updateServer({ status: 'installing' });
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
      if (removedMods) addToast(text('modsInTrash'), 'warning');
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
            data={versions.data.map((version) => ({
              value: version.id,
              label: `${version.version_number} (${version.game_versions.at(-1) ?? '?'}, ${version.loaders.join(', ')})`,
            }))}
          />
          <Text size='sm' mt='sm'>
            {text('packWarning')}
          </Text>
          <Switch
            mt='sm'
            color='red'
            label={text('packWipe')}
            description={text('packWipeHint')}
            checked={wipe}
            onChange={(event) => setWipe(event.currentTarget.checked)}
          />
          <SafetyBackupChoice backup={safetyBackup} />
          {!stopped && (
            <Text size='sm' c='yellow' mt='sm'>
              {text('stopFirst')}
            </Text>
          )}
        </>
      )}
      <ModalFooter>
        <Button
          color={wipe ? 'red' : undefined}
          disabled={!selected || !stopped}
          loading={installing}
          onClick={install}
        >
          {text(wipe ? 'packWipeConfirm' : 'install')}
        </Button>
        <Button variant='default' onClick={onClose}>
          {text('cancel')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export default function ModpacksPage() {
  const text = useText();
  const canInstall = useServerCan(['startup.update', 'settings.install', 'files.read', 'files.delete'], false);
  const supported = useServerStore((state) => isModpackEgg(state.server.egg.name));
  const [choice, setChoice] = useState<{ project: ModrinthProject; gameVersion: string | null } | null>(null);

  if (!supported) {
    return (
      <ServerContentContainer title={text('modpacks')}>
        <EmptyState icon={faBoxOpen} title={text('unsupported')} description={text('unsupportedPageHint')} />
      </ServerContentContainer>
    );
  }

  return (
    <ServerContentContainer title={text('modpacks')}>
      <ProjectBrowser
        icon={faBoxOpen}
        cacheKey='modpacks'
        defaultVersion={null}
        canInstall={canInstall}
        search={searchModpacks}
        onInstall={(project, gameVersion) => setChoice({ project, gameVersion })}
      />
      {choice && <InstallPackModal {...choice} onClose={() => setChoice(null)} />}
    </ServerContentContainer>
  );
}

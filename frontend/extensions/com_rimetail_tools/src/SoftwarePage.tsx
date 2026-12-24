import { faBoxArchive, faCube, faEarthEurope, faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import updateDockerImage from '@/api/server/startup/updateDockerImage.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ChoiceCard from './ChoiceCard.tsx';
import InstalledCard from './InstalledCard.tsx';
import { softwareLogos } from './logos.ts';
import {
  canSwitchSoftware,
  changesWorldFormat,
  fetchVersions,
  installSoftware,
  pickJavaImage,
  readJarFile,
  type SoftwareId,
  softwareIds,
  softwareNames,
} from './software.ts';
import { type TextKey, useText } from './text.ts';
import { describeSoftware, installedSoftwareKey, useInstalledSoftware, useStoppedServer } from './useSoftware.ts';

const softwareAbout: Record<SoftwareId, TextKey> = {
  paper: 'aboutPaper',
  purpur: 'aboutPurpur',
  folia: 'aboutFolia',
  fabric: 'aboutFabric',
  vanilla: 'aboutVanilla',
};

export default function SoftwarePage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const whileStopped = useStoppedServer();
  const server = useServerStore((state) => state.server);
  const updateServer = useServerStore((state) => state.updateServer);
  const powerState = useServerStore((state) => state.state);
  const canReplace = useServerCan(
    ['files.create', 'files.read', 'files.read-content', 'files.update', 'files.delete', 'startup.read'],
    false,
  );
  const canPower = useServerCan(['control.stop', 'control.start'], false);
  const canChangeJava = useServerCan('startup.docker-image');
  const supported = canSwitchSoftware(server.egg.name);

  const installed = useInstalledSoftware(server.uuid, server.egg.name, `${powerState}:${server.status ?? ''}`);
  const current = installed.data?.software ?? null;

  const [softwareChoice, setSoftwareChoice] = useState<SoftwareId | null>(null);
  const [versionChoice, setVersionChoice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const software = softwareChoice ?? current ?? 'paper';

  const versions = useQuery({
    queryKey: ['rimetail', 'versions', software],
    queryFn: () => fetchVersions(software),
    enabled: supported,
    staleTime: 600_000,
  });
  const installedVersion = current === software ? (installed.data?.version ?? null) : null;
  const common = versions.data?.common ?? [];
  const recommended = versions.data?.recommended ?? null;
  const older = (versions.data?.all ?? []).filter((candidate) => !common.includes(candidate));
  const version = versionChoice ?? recommended;

  const running = powerState !== 'offline';
  const sameAsInstalled = installedVersion !== null && installedVersion === version;
  const targetName = `${softwareNames[software]} ${version ?? ''}`.trim();

  const selectSoftware = (id: SoftwareId) => {
    setSoftwareChoice(id);
    setVersionChoice(null);
  };

  const replaceSoftware = async (target: string) => {
    const { java } = await installSoftware(server.uuid, await readJarFile(server.uuid), software, target);
    queryClient.setQueriesData({ queryKey: installedSoftwareKey(server.uuid) }, { software, version: target });
    setSoftwareChoice(null);
    setVersionChoice(null);

    const image = pickJavaImage(server.egg.dockerImages, java);
    if (image === server.image) return;
    if (!image || !canChangeJava) {
      addToast(text('javaMissing', { name: targetName, java }), 'warning');
      return;
    }
    await updateDockerImage(server.uuid, image);
    updateServer({ image });
  };

  const switchSoftware = async () => {
    if (!version) return;

    try {
      await whileStopped(() => replaceSoftware(version));
      setConfirming(false);
      addToast(text(running ? 'switchedStarting' : 'switchedToast', { name: targetName }), 'success');
    } finally {
      await queryClient.invalidateQueries({ queryKey: installedSoftwareKey(server.uuid) });
    }
  };

  const links = [
    { path: 'addons', label: text('openAddons'), icon: faPuzzlePiece },
    { path: 'worlds', label: text('openWorlds'), icon: faEarthEurope },
    { path: 'backups', label: text('makeBackup'), icon: faBoxArchive },
  ];

  if (!supported) {
    return (
      <ServerContentContainer title={text('software')}>
        <EmptyState icon={faCube} title={text('unsupported')} description={text('unsupportedHint')} />
      </ServerContentContainer>
    );
  }

  const shown = describeSoftware(server.egg.name, installed.data);

  return (
    <ServerContentContainer title={text('software')}>
      {installed.isPending ? (
        <Spinner.Centered />
      ) : installed.isError ? (
        <ErrorState error={httpErrorToHuman(installed.error)} onRetry={() => void installed.refetch()} />
      ) : (
        <div className='flex flex-col gap-6'>
          <InstalledCard
            logo={shown.logo}
            label={text('nowInstalled')}
            title={shown.name}
            badges={
              <Badge variant='light' color={running ? 'green' : 'gray'}>
                {text(running ? 'serverRunning' : 'serverStopped')}
              </Badge>
            }
            details={installed.data.version ? undefined : text('versionUnknown')}
            actions={links.map(({ path, label, icon }) => (
              <Button
                key={path}
                size='xs'
                variant='default'
                leftSection={<FontAwesomeIcon icon={icon} />}
                onClick={() => navigate(`/server/${server.uuidShort}/${path}`)}
              >
                {label}
              </Button>
            ))}
          />

          <section>
            <Text fw={600} mb='sm'>
              {text('chooseSoftware')}
            </Text>
            <div className='grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3'>
              {softwareIds.map((id) => (
                <ChoiceCard
                  key={id}
                  logo={softwareLogos[id]}
                  title={softwareNames[id]}
                  description={text(softwareAbout[id])}
                  selected={software === id}
                  badge={
                    id === current ? (
                      <Badge variant='light'>{text('installedBadge')}</Badge>
                    ) : id === 'paper' ? (
                      <Badge variant='light' color='green'>
                        {text('recommended')}
                      </Badge>
                    ) : null
                  }
                  onSelect={() => selectSoftware(id)}
                />
              ))}
            </div>
          </section>

          <section>
            <Text fw={600} mb='sm'>
              {text('chooseMinecraft')}
            </Text>
            {versions.isPending ? (
              <Spinner.Centered />
            ) : versions.isError ? (
              <ErrorState error={httpErrorToHuman(versions.error)} onRetry={() => void versions.refetch()} />
            ) : (
              <div className='flex flex-col gap-3'>
                <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3'>
                  {common.map((candidate) => (
                    <ChoiceCard
                      key={candidate}
                      compact
                      logo={softwareLogos[software]}
                      title={candidate}
                      selected={version === candidate}
                      badge={
                        candidate === installedVersion ? (
                          <Badge variant='light'>{text('installedBadge')}</Badge>
                        ) : candidate === recommended ? (
                          <Badge variant='light' color='green'>
                            {text('recommended')}
                          </Badge>
                        ) : null
                      }
                      onSelect={() => setVersionChoice(candidate)}
                    />
                  ))}
                </div>
                {older.length > 0 && (
                  <Select
                    className='w-full sm:w-72'
                    label={text('olderVersions')}
                    placeholder={text('olderVersionsPick')}
                    value={version && older.includes(version) ? version : null}
                    onChange={setVersionChoice}
                    data={older}
                    searchable
                    clearable
                  />
                )}
                <Text c='dimmed' size='xs'>
                  {text('stableOnly')}
                </Text>
              </div>
            )}
          </section>

          <Card p='md'>
            <Group justify='space-between'>
              <div className='min-w-0'>
                <Text fw={600}>{targetName}</Text>
                <Text c='dimmed' size='sm'>
                  {text(sameAsInstalled ? 'sameChoice' : running ? 'stopsServer' : 'reinstallHint')}
                </Text>
              </div>
              <Button disabled={!version || !canReplace || (running && !canPower)} onClick={() => setConfirming(true)}>
                {text(sameAsInstalled ? 'updateBuild' : 'switchTo', { name: targetName })}
              </Button>
            </Group>
          </Card>
        </div>
      )}

      <ConfirmationModal
        title={text('switchTitle')}
        opened={confirming}
        onClose={() => setConfirming(false)}
        confirm={text(sameAsInstalled ? 'updateBuild' : 'switchTo', { name: targetName })}
        confirmColor='blue'
        onConfirmed={switchSoftware}
      >
        <Text size='sm'>{text('switchWarning', { name: targetName })}</Text>
        {running && (
          <Text size='sm' mt='sm'>
            {text('stopsServer')}
          </Text>
        )}
        {changesWorldFormat(current, software) && (
          <Text size='sm' c='yellow' mt='sm'>
            {text('switchWorldWarning')}
          </Text>
        )}
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

import { faBoxArchive, faCube, faEarthEurope, faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import getVariables from '@/api/server/startup/getVariables.ts';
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
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ChoiceCard, { Logo } from './ChoiceCard.tsx';
import { softwareLogos } from './logos.ts';
import {
  canSwitchSoftware,
  changesWorldFormat,
  fetchVersions,
  installSoftware,
  pickJavaImage,
  readInstalledSoftware,
  type SoftwareGroup,
  type SoftwareId,
  softwareGroup,
  softwareIds,
  softwareNames,
  softwareOfEgg,
} from './software.ts';
import { type TextKey, useText } from './text.ts';

const DEFAULT_JAR = 'server.jar';

const softwareAbout: Record<SoftwareId, TextKey> = {
  paper: 'aboutPaper',
  purpur: 'aboutPurpur',
  folia: 'aboutFolia',
  fabric: 'aboutFabric',
  vanilla: 'aboutVanilla',
};

export const installedSoftwareKey = (uuid: string) => ['rimetail', 'software', uuid];

export default function SoftwarePage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const updateServer = useServerStore((state) => state.updateServer);
  const powerState = useServerStore((state) => state.state);
  const canReplace = useServerCan(
    ['files.create', 'files.read', 'files.read-content', 'files.update', 'files.delete', 'startup.read'],
    false,
  );
  const canChangeJava = useServerCan('startup.docker-image');
  const supported = canSwitchSoftware(server.egg.name);

  const installed = useQuery({
    queryKey: installedSoftwareKey(server.uuid),
    queryFn: () => readInstalledSoftware(server.uuid),
    enabled: supported,
  });
  const current = installed.data?.software ?? softwareOfEgg(server.egg.name);

  const navigate = useNavigate();
  const [group, setGroup] = useState<'all' | SoftwareGroup>('all');
  const [choice, setChoice] = useState<SoftwareId | null>(null);
  const software = choice ?? current ?? 'paper';
  const [version, setVersion] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const versions = useQuery({
    queryKey: ['rimetail', 'versions', software],
    queryFn: () => fetchVersions(software),
    enabled: supported,
    staleTime: 600_000,
  });

  useEffect(() => {
    const running = installed.data?.software === software ? installed.data.version : null;
    setVersion(versions.data?.find((candidate) => candidate === running) ?? versions.data?.[0] ?? null);
  }, [versions.data, installed.data, software]);

  const stopped = powerState === 'offline';
  const targetName = `${softwareNames[software]} ${version ?? ''}`.trim();

  const switchSoftware = async () => {
    if (!version) return;

    const variables = await getVariables(server.uuid);
    const jarFile = variables.find((variable) => variable.envVariable === 'SERVER_JARFILE')?.value || DEFAULT_JAR;
    const { java } = await installSoftware(server.uuid, jarFile, software, version);
    await queryClient.invalidateQueries({ queryKey: installedSoftwareKey(server.uuid) });
    setConfirming(false);
    addToast(text('switchedToast', { name: targetName }), 'success');

    const image = pickJavaImage(server.egg.dockerImages, java);
    if (image === server.image) return;
    if (!image || !canChangeJava) {
      addToast(text('javaMissing', { name: targetName, java }), 'warning');
      return;
    }
    await updateDockerImage(server.uuid, image);
    updateServer({ image });
  };

  const sameAsInstalled = installed.data?.software === software && installed.data.version === version;
  const links = [
    { path: 'addons', label: text('openAddons'), icon: faPuzzlePiece },
    { path: 'worlds', label: text('openWorlds'), icon: faEarthEurope },
    { path: 'backups', label: text('makeBackup'), icon: faBoxArchive },
  ];

  return (
    <ServerContentContainer title={text('software')}>
      {!supported ? (
        <EmptyState icon={faCube} title={text('unsupported')} description={text('unsupportedHint')} />
      ) : installed.isPending ? (
        <Spinner.Centered />
      ) : (
        <div className='flex flex-col gap-6'>
          <Card p='md'>
            <Group justify='space-between'>
              <Group gap='md'>
                <Logo source={current && softwareLogos[current]} size={48} />
                <div>
                  <Text size='sm' c='dimmed'>
                    {text('nowRunning')}
                  </Text>
                  <Text fw={600} size='lg'>
                    {current ? `${softwareNames[current]} ${installed.data?.version ?? ''}`.trim() : server.egg.name}
                  </Text>
                </div>
              </Group>
              <Group gap='xs'>
                {links.map(({ path, label, icon }) => (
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
              </Group>
            </Group>
          </Card>

          <section>
            <Group justify='space-between' mb='sm'>
              <Text fw={600}>{text('chooseSoftware')}</Text>
              <SegmentedControl
                size='xs'
                value={group}
                onChange={(value) => setGroup(value as typeof group)}
                data={[
                  { value: 'all', label: text('groupAll') },
                  { value: 'plugins', label: text('groupPlugins') },
                  { value: 'mods', label: text('groupMods') },
                  { value: 'plain', label: text('groupPlain') },
                ]}
              />
            </Group>
            <div className='grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3'>
              {softwareIds
                .filter((id) => group === 'all' || softwareGroup(id) === group)
                .map((id) => (
                  <ChoiceCard
                    key={id}
                    logo={softwareLogos[id]}
                    title={softwareNames[id]}
                    description={text(softwareAbout[id])}
                    selected={software === id}
                    badge={
                      id === current ? (
                        <Badge variant='light'>{text('current')}</Badge>
                      ) : id === 'paper' ? (
                        <Badge variant='light' color='green'>
                          {text('recommended')}
                        </Badge>
                      ) : null
                    }
                    onSelect={() => setChoice(id)}
                  />
                ))}
            </div>
          </section>

          <section>
            <Text fw={600} mb='sm'>
              {text('chooseMinecraft')}
            </Text>
            <Card p='md'>
              {versions.isPending ? (
                <Spinner.Centered />
              ) : versions.isError ? (
                <ErrorState error={httpErrorToHuman(versions.error)} onRetry={() => void versions.refetch()} />
              ) : (
                <Group gap='sm' align='end'>
                  <Logo source={softwareLogos[software]} size={36} />
                  <Select
                    className='w-full sm:w-64'
                    aria-label={text('minecraftVersion')}
                    value={version}
                    onChange={setVersion}
                    allowDeselect={false}
                    data={versions.data.map((candidate, index) => ({
                      value: candidate,
                      label: index === 0 ? `${candidate} (${text('newest')})` : candidate,
                    }))}
                    searchable
                  />
                  <Button disabled={!version || !stopped || !canReplace} onClick={() => setConfirming(true)}>
                    {text('switchTo', { name: targetName })}
                  </Button>
                </Group>
              )}
              {!stopped && (
                <Text c='yellow' size='sm' mt='sm'>
                  {text('stopFirst')}
                </Text>
              )}
              {sameAsInstalled && (
                <Text c='dimmed' size='sm' mt='sm'>
                  {text('sameChoice')}
                </Text>
              )}
              <Text c='dimmed' size='xs' mt='sm'>
                {text('reinstallHint')}
              </Text>
            </Card>
          </section>
        </div>
      )}

      <ConfirmationModal
        title={text('switchTitle')}
        opened={confirming}
        onClose={() => setConfirming(false)}
        confirm={text('switchTo', { name: targetName })}
        confirmColor='blue'
        onConfirmed={switchSoftware}
      >
        <Text size='sm'>{text('switchWarning', { name: targetName })}</Text>
        {changesWorldFormat(current, software) && (
          <Text size='sm' c='yellow' mt='sm'>
            {text('switchWorldWarning')}
          </Text>
        )}
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

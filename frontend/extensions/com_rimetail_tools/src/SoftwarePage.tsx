import { faCube } from '@fortawesome/free-solid-svg-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import getVariables from '@/api/server/startup/getVariables.ts';
import updateDockerImage from '@/api/server/startup/updateDockerImage.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import TitleCard from '@/elements/data-display/TitleCard.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import {
  canSwitchSoftware,
  changesWorldFormat,
  fetchVersions,
  installSoftware,
  pickJavaImage,
  readInstalledSoftware,
  type SoftwareId,
  softwareIds,
  softwareNames,
  softwareOfEgg,
} from './software.ts';
import { useText } from './text.ts';

const DEFAULT_JAR = 'server.jar';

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

  return (
    <ServerContentContainer title={text('software')}>
      {!supported ? (
        <EmptyState icon={faCube} title={text('unsupported')} description={text('unsupportedHint')} />
      ) : (
        <TitleCard
          title={text('software')}
          icon={faCube}
          rightSection={
            current && (
              <Badge variant='light'>
                {text('current')}: {softwareNames[current]} {installed.data?.version}
              </Badge>
            )
          }
        >
          <Text c='dimmed' size='sm' mb='md'>
            {text('softwareHint')}
          </Text>
          <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
            <Select
              label={text('software')}
              value={software}
              onChange={(value) => setChoice(value as SoftwareId)}
              data={softwareIds.map((id) => ({ value: id, label: softwareNames[id] }))}
            />
            {versions.isPending ? (
              <Spinner.Centered />
            ) : versions.isError ? (
              <ErrorState error={httpErrorToHuman(versions.error)} onRetry={() => void versions.refetch()} />
            ) : (
              <Select
                label={text('minecraftVersion')}
                value={version}
                onChange={setVersion}
                data={versions.data}
                searchable
              />
            )}
          </div>
          <div className='flex flex-row items-center gap-3 mt-4'>
            <Button disabled={!version || !stopped || !canReplace} onClick={() => setConfirming(true)}>
              {text('switchTo', { name: targetName })}
            </Button>
            {!stopped && (
              <Text c='dimmed' size='sm'>
                {text('stopFirst')}
              </Text>
            )}
          </div>
          <Text c='dimmed' size='xs' mt='md'>
            {text('reinstallHint')}
          </Text>
        </TitleCard>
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

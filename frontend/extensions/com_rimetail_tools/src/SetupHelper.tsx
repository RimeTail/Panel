import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import Button from '@/elements/buttons/Button.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { formatAllocation } from '@/lib/domain/server.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ChoiceCard from './ChoiceCard.tsx';
import { logoOfEgg } from './logos.ts';
import { type TextKey, useText } from './text.ts';

interface Choice {
  kind: 'paper' | 'fabric' | 'vanilla' | 'modpack' | 'node' | 'python' | 'rust';
  egg: string;
  title: TextKey;
  hint: TextKey;
}

const minecraftChoices: Choice[] = [
  { kind: 'paper', egg: 'Paper', title: 'setupPlugins', hint: 'setupPluginsHint' },
  { kind: 'modpack', egg: 'Modrinth Generic', title: 'setupModpack', hint: 'setupModpackHint' },
  { kind: 'fabric', egg: 'Fabric', title: 'setupMods', hint: 'setupModsHint' },
  { kind: 'vanilla', egg: 'Vanilla Minecraft', title: 'setupVanilla', hint: 'setupVanillaHint' },
];

const botChoices: Choice[] = [
  { kind: 'node', egg: 'Node.js', title: 'setupNode', hint: 'setupNodeHint' },
  { kind: 'python', egg: 'Python', title: 'setupPython', hint: 'setupPythonHint' },
  { kind: 'rust', egg: 'Rust', title: 'setupRust', hint: 'setupRustHint' },
];

export default function SetupHelper() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { uuid, uuidShort, egg, status, allocation, isOwner } = useServerStore((state) => state.server);
  const isOffline = useServerStore((state) => state.state) === 'offline';
  const [selected, setSelected] = useState<Choice | null>(null);
  const [finished, setFinished] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);
  const [closed, setClosed] = useState(false);

  const queryKey = ['rimetail', 'setup', uuid];
  const url = `/api/client/servers/${uuid}/rimetail-setup`;
  const { data } = useQuery({
    queryKey,
    queryFn: async () => (await axiosInstance.get<{ needed: boolean }>(url)).data,
    enabled: isOwner && status === null,
    retry: false,
    staleTime: Infinity,
  });

  if (closed || (!finished && (!isOwner || status !== null || !data?.needed))) return null;

  const isBot = botChoices.some((choice) => choice.egg === egg.name);
  const choices = isBot ? botChoices : minecraftChoices;
  const replaces = selected !== null && selected.egg !== egg.name;
  const address = allocation && !isBot ? formatAllocation(allocation) : null;

  const choose = async (choice: Choice | null) => {
    setSaving(true);
    try {
      await axiosInstance.post(url, { kind: choice?.kind ?? 'keep' });
      queryClient.setQueryData(queryKey, { needed: false });
      if (!choice) {
        setClosed(true);
      } else if (choice.kind === 'modpack') {
        window.location.assign(`/server/${uuidShort}/modpacks?fresh=1`);
      } else {
        setFinished(choice);
      }
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  const leave = (path = '') => {
    if (finished && finished.egg !== egg.name) {
      window.location.assign(`/server/${uuidShort}${path}`);
    } else {
      setClosed(true);
      if (path) navigate(`/server/${uuidShort}${path}`);
    }
  };

  const start = async () => {
    try {
      await sendPowerAction(uuid, 'start');
      setClosed(true);
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

  if (finished) {
    const isReady = finished.egg === egg.name;

    return (
      <Modal title={text('setupDone')} opened onClose={() => leave()}>
        <div className='flex flex-col gap-3'>
          <Text size='sm'>{text(isBot ? 'setupDoneBot' : isReady ? 'setupDoneReady' : 'setupDoneInstalling')}</Text>
          {address && (
            <div>
              <Text size='sm' c='dimmed'>
                {text('setupAddress')}
              </Text>
              <Text fw={600} size='lg' className='break-all'>
                {address}
              </Text>
            </div>
          )}
        </div>
        <ModalFooter>
          {isBot ? (
            <Button onClick={() => leave('/files')}>{text('setupFiles')}</Button>
          ) : isReady && isOffline ? (
            <Button onClick={start}>{text('setupStart')}</Button>
          ) : null}
          <Button variant='default' onClick={() => leave()}>
            {text('setupClose')}
          </Button>
        </ModalFooter>
      </Modal>
    );
  }

  return (
    <Modal title={text('setupTitle')} size='lg' opened onClose={() => setClosed(true)}>
      <div className='flex flex-col gap-3'>
        <Text size='sm'>{text(isBot ? 'setupBotHint' : 'setupHint')}</Text>
        {choices.map((choice) => (
          <ChoiceCard
            key={choice.kind}
            logo={logoOfEgg(choice.egg)}
            title={text(choice.title)}
            description={text(choice.hint)}
            selected={selected?.kind === choice.kind}
            onSelect={() => setSelected(choice)}
          />
        ))}
        {replaces && <Alert color='yellow'>{text('setupWipe')}</Alert>}
      </div>
      <ModalFooter>
        <Button variant='default' disabled={saving} onClick={() => choose(null)}>
          {text('setupSkip')}
        </Button>
        <Button disabled={!selected} loading={saving} onClick={() => choose(selected)}>
          {text('setupConfirm')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

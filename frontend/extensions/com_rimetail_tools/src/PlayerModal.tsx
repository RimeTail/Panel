import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { handleCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { formatTicks } from './playerData.ts';
import { type Player, type PlayerLists, readPlayerStats, samePlayer } from './players.ts';
import PlayerSkin from './PlayerSkin.tsx';
import { type TextKey, useText } from './text.ts';

export type PlayerAction =
  | 'op'
  | 'deop'
  | 'whitelist'
  | 'unwhitelist'
  | 'ban'
  | 'unban'
  | 'wipe'
  | 'kick'
  | 'clear'
  | 'banAddress'
  | 'kill';

const actionTexts: Record<PlayerAction, { label: TextKey; warning?: TextKey }> = {
  op: { label: 'playerOp', warning: 'playerOpWarning' },
  deop: { label: 'playerDeop' },
  whitelist: { label: 'playerWhitelist' },
  unwhitelist: { label: 'playerUnwhitelist' },
  ban: { label: 'playerBan', warning: 'playerBanWarning' },
  unban: { label: 'playerUnban' },
  wipe: { label: 'playerWipe', warning: 'playerWipeWarning' },
  kick: { label: 'playerKick' },
  clear: { label: 'playerClear', warning: 'playerClearWarning' },
  banAddress: { label: 'playerBanAddress', warning: 'playerBanAddressWarning' },
  kill: { label: 'playerKill', warning: 'playerKillWarning' },
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='min-w-0'>
      <Text size='xs' c='dimmed'>
        {label}
      </Text>
      <Text size='sm' fw={600} className='break-all'>
        {children}
      </Text>
    </div>
  );
}

function StatsView({ server, world, player }: { server: string; world: string; player: Player }) {
  const text = useText();
  const stats = useQuery({
    queryKey: ['rimetail', 'player-stats', server, world, player.uuid],
    queryFn: () => readPlayerStats(server, world, player),
  });

  if (stats.isPending) return <Spinner.Centered />;
  if (stats.isError) {
    return <ErrorState error={httpErrorToHuman(stats.error)} onRetry={() => void stats.refetch()} />;
  }
  if (!stats.data) {
    return (
      <Text size='sm' c='dimmed'>
        {text('playerNoStats')}
      </Text>
    );
  }

  const { data } = stats;
  const unknown = '-';

  return (
    <div className='flex flex-col gap-4'>
      <Fact label={text('statPosition')}>
        {data.position ? `${data.dimension ?? ''} ${data.position.join(' ')}`.trim() : unknown}
      </Fact>
      <div className='grid grid-cols-2 gap-4'>
        <Fact label={text('statGamemode')}>{data.gamemode ?? unknown}</Fact>
        <Fact label={text('statPlaytime')}>{data.playtime === null ? unknown : formatTicks(data.playtime)}</Fact>
        <Fact label={text('statPlayerKills')}>{data.playerKills.toLocaleString()}</Fact>
        <Fact label={text('statMobKills')}>{data.mobKills.toLocaleString()}</Fact>
        <Fact label={text('statDeaths')}>{data.deaths.toLocaleString()}</Fact>
        <Fact label={text('statLastDeath')}>
          {data.sinceDeath === null ? unknown : text('statAgo', { time: formatTicks(data.sinceDeath) })}
        </Fact>
        <Fact label={text('statLevel')}>
          {data.level === null ? unknown : `${data.level} (${data.experience ?? 0} XP)`}
        </Fact>
        <Fact label={text('statHealth')}>{data.health === null ? unknown : `${Math.ceil(data.health)} / 20`}</Fact>
      </div>
      <Text size='xs' c='dimmed'>
        {text('statNote')}
      </Text>
    </div>
  );
}

interface Props {
  server: string;
  player: Player;
  lists: PlayerLists;
  online: boolean;
  blocked: (action: PlayerAction, online: boolean) => boolean;
  onAction: (action: PlayerAction, player: Player) => Promise<void>;
  onClose: () => void;
}

export default function PlayerModal({ server, player, lists, online, blocked, onAction, onClose }: Props) {
  const text = useText();
  const { addToast } = useToast();
  const [view, setView] = useState<'actions' | 'stats'>('actions');
  const [busy, setBusy] = useState<PlayerAction | null>(null);
  const [confirming, setConfirming] = useState<PlayerAction | null>(null);

  const isIn = (list: Player[]) => list.some((entry) => samePlayer(entry, player));
  const actions: { action: PlayerAction; danger: boolean }[] = [
    { action: isIn(lists.operators) ? 'deop' : 'op', danger: false },
    { action: isIn(lists.whitelisted) ? 'unwhitelist' : 'whitelist', danger: false },
    { action: 'kick', danger: false },
    { action: isIn(lists.banned) ? 'unban' : 'ban', danger: !isIn(lists.banned) },
    { action: 'banAddress', danger: true },
    { action: 'clear', danger: true },
    { action: 'kill', danger: true },
    { action: 'wipe', danger: true },
  ];

  const run = async (action: PlayerAction) => {
    setBusy(action);
    try {
      await onAction(action, player);
      setConfirming(null);
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Modal
        opened
        onClose={onClose}
        size='lg'
        title={
          <Group gap='sm'>
            <PlayerSkin server={server} player={player} part='head' size={36} />
            <Text fw={600}>{player.name}</Text>
            <Badge variant='light' color={online ? 'green' : 'gray'}>
              {text(online ? 'playerOnline' : 'playerOffline')}
            </Badge>
          </Group>
        }
      >
        <div className='grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr]'>
          <Card p='md' className='hidden! items-center! justify-center! sm:flex!'>
            <PlayerSkin server={server} player={player} part='body' size={112} />
          </Card>
          <div className='flex min-w-0 flex-col gap-4'>
            <SegmentedControl
              fullWidth
              value={view}
              onChange={(value) => setView(value as typeof view)}
              data={[
                { value: 'actions', label: text('playerActions') },
                { value: 'stats', label: text('playerStats') },
              ]}
            />
            {view === 'stats' ? (
              <StatsView server={server} world={lists.world} player={player} />
            ) : (
              <>
                <Group justify='space-between' wrap='nowrap'>
                  <Fact label='UUID'>{player.uuid}</Fact>
                  <Button size='xs' variant='default' onClick={handleCopyToClipboard(player.uuid, addToast)}>
                    {text('copy')}
                  </Button>
                </Group>
                <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
                  {actions.map(({ action, danger }) => (
                    <Button
                      key={action}
                      variant={danger ? 'light' : 'default'}
                      color={danger ? 'red' : undefined}
                      loading={busy === action}
                      disabled={busy !== null || blocked(action, online)}
                      onClick={() => (actionTexts[action].warning ? setConfirming(action) : void run(action))}
                    >
                      {text(actionTexts[action].label)}
                    </Button>
                  ))}
                </div>
                {!online && (
                  <Text size='xs' c='dimmed'>
                    {text('playerOnlineOnly')}
                  </Text>
                )}
              </>
            )}
          </div>
        </div>
        <ModalFooter>
          <Button variant='default' onClick={onClose}>
            {text('close')}
          </Button>
        </ModalFooter>
      </Modal>
      <ConfirmationModal
        title={confirming ? `${text(actionTexts[confirming].label)}: ${player.name}` : ''}
        opened={confirming !== null}
        onClose={() => setConfirming(null)}
        confirm={confirming ? text(actionTexts[confirming].label) : undefined}
        confirmColor={confirming === 'op' ? 'blue' : 'red'}
        onConfirmed={async () => {
          if (confirming) await run(confirming);
        }}
      >
        <Text size='sm'>{confirming && text(actionTexts[confirming].warning ?? actionTexts[confirming].label)}</Text>
      </ConfirmationModal>
    </>
  );
}

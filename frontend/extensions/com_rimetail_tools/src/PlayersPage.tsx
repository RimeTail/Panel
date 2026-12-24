import { faEllipsisVertical, faPlus, faUsers } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { UnstyledButton } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import useWebsocketEvent, { SocketEvent, SocketRequest } from '@/plugins/websocket/useWebsocketEvent.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import PlayerHistory from './PlayerHistory.tsx';
import PlayerModal, { type PlayerAction } from './PlayerModal.tsx';
import {
  changeList,
  fetchProfile,
  fetchStatus,
  isPlayerName,
  type ListName,
  type Player,
  readPlayers,
  samePlayer,
  setWhitelist,
  unbanAddress,
  wipePlayer,
} from './players.ts';
import PlayerSkin from './PlayerSkin.tsx';
import { hasWorlds } from './software.ts';
import { type TextKey, useText } from './text.ts';

type Tab = ListName | 'known' | 'history';

const STATUS_REFRESH_MS = 10_000;
const COMMAND_DELAY_MS = 1_200;
const SHOWN_PLAYERS = 48;

const tabs: { id: Tab; label: TextKey; hint: TextKey; add?: PlayerAction }[] = [
  { id: 'operators', label: 'playersOperators', hint: 'playersOperatorsHint', add: 'op' },
  { id: 'whitelisted', label: 'playersWhitelisted', hint: 'playersWhitelistedHint', add: 'whitelist' },
  { id: 'banned', label: 'playersBanned', hint: 'playersBannedHint', add: 'ban' },
  { id: 'known', label: 'playersKnown', hint: 'playersKnownHint' },
  { id: 'history', label: 'historyTab', hint: 'historyHint' },
];

const commands: Record<Exclude<PlayerAction, 'wipe'>, string> = {
  op: 'op',
  deop: 'deop',
  whitelist: 'whitelist add',
  unwhitelist: 'whitelist remove',
  ban: 'ban',
  unban: 'pardon',
  kick: 'kick',
  clear: 'clear',
  banAddress: 'ban-ip',
  kill: 'kill',
};

const listChanges: Partial<Record<PlayerAction, { list: ListName; add: boolean }>> = {
  op: { list: 'operators', add: true },
  deop: { list: 'operators', add: false },
  whitelist: { list: 'whitelisted', add: true },
  unwhitelist: { list: 'whitelisted', add: false },
  ban: { list: 'banned', add: true },
  unban: { list: 'banned', add: false },
};

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function PlayerCard({ server, player, onOpen }: { server: string; player: Player; onOpen: () => void }) {
  const text = useText();

  return (
    <UnstyledButton
      aria-label={text('playerManage', { name: player.name })}
      onClick={onOpen}
      className='flex! min-w-0 items-center gap-3 rounded-md! border! border-(--mantine-color-default-border)! bg-(--mantine-color-default)! p-3! transition-colors hover:bg-(--mantine-color-default-hover)!'
    >
      <PlayerSkin server={server} player={player} part='head' size={40} />
      <Text component='span' fw={600} className='min-w-0 flex-1 truncate'>
        {player.name}
      </Text>
      <FontAwesomeIcon icon={faEllipsisVertical} className='opacity-60' />
    </UnstyledButton>
  );
}

function AddModal({
  title,
  onAdd,
  onClose,
}: {
  title: string;
  onAdd: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await onAdd(name);
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={title} opened onClose={onClose}>
      <form onSubmit={save}>
        <TextInput
          label={text('playerName')}
          value={name}
          maxLength={17}
          autoComplete='off'
          spellCheck={false}
          data-autofocus
          error={name && !isPlayerName(name) ? text('playerNameHint') : undefined}
          onChange={(event) => setName(event.currentTarget.value.trim())}
        />
        <ModalFooter>
          <Button type='submit' loading={saving} disabled={!isPlayerName(name)}>
            {text('playerAdd')}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

export default function PlayersPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const { uuid, egg } = useServerStore((state) => state.server);
  const socket = useServerStore((state) => state.socketInstance);
  const powerState = useServerStore((state) => state.state);
  const canRead = useServerCan(['files.read', 'files.read-content'], false);
  const canCommand = useServerCan('control.console');
  const canEdit = useServerCan('files.update');
  const canDelete = useServerCan('files.delete');
  const running = powerState === 'running';
  const stopped = powerState === 'offline';
  const enabled = hasWorlds(egg.name) && canRead;
  const canChange = running ? canCommand && !!socket : stopped && canEdit;

  const [tab, setTab] = useState<Tab>('operators');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(SHOWN_PLAYERS);
  const [selected, setSelected] = useState<Player | null>(null);
  const [adding, setAdding] = useState(false);
  const [listedNames, setListedNames] = useState<string[] | null>(null);

  const listsKey = ['rimetail', 'players', uuid];
  const statusKey = ['rimetail', 'player-status', uuid];
  const lists = useQuery({ queryKey: listsKey, queryFn: () => readPlayers(uuid), enabled });
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => fetchStatus(uuid),
    enabled: enabled && running,
    refetchInterval: STATUS_REFRESH_MS,
  });

  useWebsocketEvent(SocketEvent.CONSOLE_OUTPUT, (output) => {
    const match = /There are \d+ of a max of \d+ players online:(.*)$/m.exec(
      output.replace(/[^\x20-\x7e]\[[0-9;]*[A-Za-z]/g, ''),
    );
    if (match) {
      setListedNames(
        match[1]
          .split(',')
          .map((name) => name.trim())
          .filter(isPlayerName),
      );
    }
  });

  if (!enabled) {
    return (
      <ServerContentContainer title={text('players')}>
        <EmptyState icon={faUsers} title={text('unsupported')} description={text('unsupportedPageHint')} />
      </ServerContentContainer>
    );
  }
  if (lists.isPending || lists.isError) {
    return (
      <ServerContentContainer title={text('players')}>
        {lists.isPending ? (
          <Spinner.Centered />
        ) : (
          <ErrorState error={httpErrorToHuman(lists.error)} onRetry={() => void lists.refetch()} />
        )}
      </ServerContentContainer>
    );
  }

  const data = lists.data;
  const live = running ? (status.data ?? null) : null;
  const everyone = [...data.known, ...data.operators, ...data.whitelisted, ...data.banned];
  const extra = (listedNames ?? []).flatMap(
    (name) => everyone.find((player) => player.name.toLowerCase() === name.toLowerCase()) ?? [],
  );
  const online: Player[] = live
    ? [...live.players, ...extra].filter(
        (player, index, all) => all.findIndex((other) => samePlayer(other, player)) === index,
      )
    : [];
  const isOnline = (player: Player) => online.some((entry) => samePlayer(entry, player));
  const hidden = live ? Math.max(live.online - online.length, 0) : 0;

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: listsKey }),
      queryClient.invalidateQueries({ queryKey: statusKey }),
    ]);
  };

  const send = async (command: string) => {
    if (!socket) throw new Error(text('playersNoConsole'));
    socket.send(SocketRequest.SEND_COMMAND, command);
    await wait(COMMAND_DELAY_MS);
  };

  const act = async (action: PlayerAction, player: Player) => {
    if (action === 'wipe') {
      const removed = await wipePlayer(uuid, data.world, player);
      addToast(text(removed > 0 ? 'playerWiped' : 'playerNoStats', { name: player.name }), 'success');
      await queryClient.invalidateQueries({ queryKey: ['rimetail', 'player-stats', uuid] });
      return;
    }

    const change = listChanges[action];
    if (running) {
      await send(`${commands[action]} ${player.name}`);
    } else if (stopped && change) {
      await changeList(uuid, change.list, player, change.add);
    } else {
      throw new Error(text('playersWait'));
    }
    await refresh();
    addToast(text(running ? 'playerSent' : 'playerSaved', { name: player.name }), 'success');
  };

  const add = async (action: PlayerAction, name: string) => {
    const known = everyone.find((player) => player.name.toLowerCase() === name.toLowerCase());
    if (running || known) {
      await act(action, known ?? { uuid: '', name });
      return;
    }
    if (!data.onlineMode) throw new Error(text('playerStartFirst'));

    const profile = await fetchProfile(uuid, name);
    if (!profile) throw new Error(text('playerUnknown', { name }));
    await act(action, { uuid: profile.uuid, name: profile.name });
  };

  const blocked = (action: PlayerAction, playerOnline: boolean) => {
    if (action === 'wipe') return !canDelete || playerOnline || (!stopped && (!live || hidden > 0));
    if (listChanges[action]) return !canChange;

    return !running || !canChange || !playerOnline;
  };

  const toggleWhitelist = async (on: boolean) => {
    try {
      if (running) await send(`whitelist ${on ? 'on' : 'off'}`);
      else await setWhitelist(uuid, on);
      await refresh();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

  const unban = async (address: string) => {
    try {
      if (running) await send(`pardon-ip ${address}`);
      else await unbanAddress(uuid, address);
      await refresh();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    }
  };

  const current = tabs.find(({ id }) => id === tab) ?? tabs[0];
  const listed =
    tab === 'history' ? [] : tab === 'known' ? data.known.filter((player) => !isOnline(player)) : data[tab];
  const found = listed.filter((player) => player.name.toLowerCase().includes(search.toLowerCase()));
  const grid = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4';

  return (
    <ServerContentContainer
      title={text('players')}
      contentRight={
        live && (
          <Text size='sm' c='dimmed'>
            {text('playersCount', { online: live.online, max: live.max })} · {live.latency} ms ·{' '}
            {text(data.onlineMode ? 'playersOnlineMode' : 'playersOfflineMode')}
          </Text>
        )
      }
    >
      <div className='flex flex-col gap-8'>
        <section>
          <Text fw={600} mb='sm'>
            {text('playersPlaying')}
          </Text>
          {online.length > 0 && (
            <div className={grid}>
              {online.map((player) => (
                <PlayerCard key={player.uuid} server={uuid} player={player} onOpen={() => setSelected(player)} />
              ))}
            </div>
          )}
          {hidden > 0 ? (
            <Group gap='sm' mt='sm'>
              <Text size='sm' c='dimmed'>
                {text('playersMore', { count: hidden })}
              </Text>
              {listedNames === null && (
                <Button
                  size='xs'
                  variant='default'
                  disabled={!canCommand || !socket}
                  onClick={() => void send('list').catch((error) => addToast(httpErrorToHuman(error), 'error'))}
                >
                  {text('playersShowAll')}
                </Button>
              )}
            </Group>
          ) : (
            online.length === 0 && (
              <Text size='sm' c='dimmed'>
                {text(!running ? 'playersStopped' : live ? 'playersNobody' : 'playersNoAnswer')}
              </Text>
            )
          )}
        </section>

        <section className='flex flex-col gap-3'>
          <Group justify='space-between'>
            <Text fw={600}>{text('playersManage')}</Text>
            <SegmentedControl
              value={tab}
              onChange={(value) => {
                setTab(value as Tab);
                setLimit(SHOWN_PLAYERS);
              }}
              data={tabs.map(({ id, label }) => ({ value: id, label: text(label) }))}
            />
          </Group>
          <Card p='md'>
            <Group justify='space-between'>
              <Text size='sm' className='max-w-2xl'>
                {text(current.hint)}
              </Text>
              {tab === 'whitelisted' && (
                <Switch
                  label={text('playersWhitelistOn')}
                  checked={data.whitelistOn}
                  disabled={!canChange}
                  onChange={(event) => void toggleWhitelist(event.currentTarget.checked)}
                />
              )}
            </Group>
          </Card>
          {tab === 'history' && <PlayerHistory running={running} players={everyone} onOpen={setSelected} />}
          {tab !== 'history' && (found.length > SHOWN_PLAYERS / 4 || search) && (
            <TextInput
              className='w-full sm:w-72'
              aria-label={text('playersSearch')}
              placeholder={text('playersSearch')}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value.trim())}
            />
          )}
          <div className={grid}>
            {found.slice(0, limit).map((player) => (
              <PlayerCard key={player.uuid} server={uuid} player={player} onOpen={() => setSelected(player)} />
            ))}
            {current.add && (
              <Button
                variant='default'
                h='auto'
                mih={64}
                disabled={!canChange}
                leftSection={<FontAwesomeIcon icon={faPlus} />}
                onClick={() => setAdding(true)}
              >
                {text('playerAdd')}
              </Button>
            )}
          </div>
          {tab !== 'history' && found.length === 0 && (
            <Text size='sm' c='dimmed'>
              {text('playersNone')}
            </Text>
          )}
          {found.length > limit && (
            <Button variant='default' className='self-start' onClick={() => setLimit(limit + SHOWN_PLAYERS)}>
              {text('playersMore', { count: found.length - limit })}
            </Button>
          )}
          {tab === 'banned' && data.bannedAddresses.length > 0 && (
            <div className='flex flex-col gap-2'>
              <Text fw={600}>{text('playersAddresses')}</Text>
              {data.bannedAddresses.map((address) => (
                <Card key={address} p='sm'>
                  <Group justify='space-between'>
                    <Text size='sm'>{address}</Text>
                    <Button size='xs' variant='default' disabled={!canChange} onClick={() => void unban(address)}>
                      {text('playerUnban')}
                    </Button>
                  </Group>
                </Card>
              ))}
            </div>
          )}
        </section>
      </div>

      {selected && (
        <PlayerModal
          server={uuid}
          player={selected}
          lists={data}
          online={isOnline(selected)}
          blocked={blocked}
          onAction={act}
          onClose={() => setSelected(null)}
        />
      )}
      {adding && current.add && (
        <AddModal
          title={text(current.label)}
          onAdd={(name) => add(current.add ?? 'op', name)}
          onClose={() => setAdding(false)}
        />
      )}
    </ServerContentContainer>
  );
}

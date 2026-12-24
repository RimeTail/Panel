import { faArrowRight, faCube, faPen, faPlus, faTableCells, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Slider } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import NumberInput from '@/elements/input/NumberInput.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString, mbToBytes } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ChoiceCard from './ChoiceCard.tsx';
import InstalledCard from './InstalledCard.tsx';
import { logoOfEgg } from './logos.ts';
import { canSwitchSoftware } from './software.ts';
import { type TextKey, useText } from './text.ts';
import { describeSoftware, useInstalledSoftware, useStoppedServer } from './useSoftware.ts';

interface Share {
  memory: number;
  disk: number;
  cpu: number;
  databases: number;
  backups: number;
}

interface Part {
  uuid: string;
  short: string;
  name: string;
  egg: string;
  installing: boolean;
  share: Share;
}

interface Overview {
  main: Part;
  is_part: boolean;
  parts: Part[];
  kinds: { uuid: string; name: string }[];
  max_parts: number;
  minimum: Share;
}

type SliderKey = 'memory' | 'disk' | 'cpu';

const MAX_NAME_LENGTH = 40;
const INSTALL_REFRESH_MS = 5_000;
const RECOMMENDED_KINDS = ['Paper', 'Purpur', 'Fabric', 'Vanilla Minecraft', 'Velocity'];
const PART_COLORS = ['blue', 'teal', 'grape', 'orange', 'pink', 'lime'];

const sliderFields: { key: SliderKey; label: TextKey; step: number }[] = [
  { key: 'memory', label: 'splitMemory', step: 128 },
  { key: 'disk', label: 'splitDisk', step: 512 },
  { key: 'cpu', label: 'splitCpu', step: 5 },
];
const countFields: { key: 'databases' | 'backups'; label: TextKey }[] = [
  { key: 'databases', label: 'splitDatabases' },
  { key: 'backups', label: 'splitBackups' },
];

const formatShare = (key: SliderKey, value: number): string =>
  key === 'cpu' ? `${value}%` : bytesToString(mbToBytes(value));

const combine = (left: Share, right: Share, sign: 1 | -1): Share => ({
  memory: left.memory + sign * right.memory,
  disk: left.disk + sign * right.disk,
  cpu: left.cpu + sign * right.cpu,
  databases: left.databases + sign * right.databases,
  backups: left.backups + sign * right.backups,
});

function fraction(total: Share, minimum: Share, amount: number): Share {
  const part = (key: SliderKey, step: number) =>
    Math.min(Math.max(Math.round((total[key] * amount) / step) * step, minimum[key]), total[key] - minimum[key]);

  return {
    memory: part('memory', 128),
    disk: part('disk', 512),
    cpu: part('cpu', 5),
    databases: Math.floor(total.databases * amount),
    backups: Math.floor(total.backups * amount),
  };
}

function ShareFields({
  total,
  minimum,
  value,
  mainName,
  onChange,
}: {
  total: Share;
  minimum: Share;
  value: Share;
  mainName: string;
  onChange: (share: Share) => void;
}) {
  const text = useText();

  return (
    <div className='flex flex-col gap-4'>
      {sliderFields.map(({ key, label, step }) => (
        <div key={key}>
          <Group justify='space-between' mb={4}>
            <Text size='sm' fw={600}>
              {text(label)}: {formatShare(key, value[key])}
            </Text>
            <Text size='xs' c='dimmed'>
              {text('splitLeft', { name: mainName, amount: formatShare(key, total[key] - value[key]) })}
            </Text>
          </Group>
          <Slider
            aria-label={text(label)}
            min={minimum[key]}
            max={total[key] - minimum[key]}
            step={step}
            value={value[key]}
            label={null}
            disabled={total[key] - minimum[key] <= minimum[key]}
            onChange={(amount) => onChange({ ...value, [key]: amount })}
          />
        </div>
      ))}
      <div className='grid grid-cols-2 gap-3'>
        {countFields.map(({ key, label }) => (
          <NumberInput
            key={key}
            label={text(label)}
            description={text('splitLeft', { name: mainName, amount: total[key] - value[key] })}
            min={0}
            max={total[key]}
            clampBehavior='strict'
            allowDecimal={false}
            allowNegative={false}
            value={value[key]}
            onChange={(amount) => onChange({ ...value, [key]: Number(amount) || 0 })}
          />
        ))}
      </div>
    </div>
  );
}

function CreateModal({
  overview,
  url,
  onDone,
  onClose,
}: {
  overview: Overview;
  url: string;
  onDone: () => Promise<unknown>;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const { main, minimum, kinds } = overview;
  const recommendedKinds = RECOMMENDED_KINDS.flatMap((wanted) => kinds.find((entry) => entry.name === wanted) ?? []);
  const otherKinds = kinds.filter((entry) => !recommendedKinds.includes(entry));
  const whileStopped = useStoppedServer();
  const stopped = useServerStore((state) => state.state) === 'offline';
  const [showAll, setShowAll] = useState(recommendedKinds.length === 0);
  const [name, setName] = useState('');
  const [kind, setKind] = useState((recommendedKinds[0] ?? kinds[0])?.uuid ?? null);
  const [share, setShare] = useState(() => fraction(main.share, minimum, 0.5));
  const [saving, setSaving] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await whileStopped(async () => {
        await axiosInstance.post(url, { name: name.trim(), egg_uuid: kind, share });
      });
      addToast(text('splitCreated', { name: name.trim() }), 'success');
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
      await onDone();
    }
  };

  return (
    <Modal title={text('splitNew')} size='lg' opened onClose={onClose} closeOnClickOutside={!saving}>
      <form onSubmit={create} className='flex flex-col gap-4'>
        <TextInput
          label={text('splitName')}
          value={name}
          maxLength={MAX_NAME_LENGTH}
          required
          data-autofocus
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <div>
          <Text size='sm' fw={600} mb={4}>
            {text('splitType')}
          </Text>
          <div className='grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2'>
            {[...recommendedKinds, ...(showAll ? otherKinds : [])].map((entry) => (
              <ChoiceCard
                key={entry.uuid}
                compact
                logo={logoOfEgg(entry.name)}
                title={entry.name}
                selected={kind === entry.uuid}
                badge={
                  entry === recommendedKinds[0] ? (
                    <Badge variant='light' color='green'>
                      {text('recommended')}
                    </Badge>
                  ) : null
                }
                onSelect={() => setKind(entry.uuid)}
              />
            ))}
          </div>
          {!showAll && otherKinds.length > 0 && (
            <Button size='xs' variant='subtle' mt='xs' onClick={() => setShowAll(true)}>
              {text('showAllTypes', { count: otherKinds.length })}
            </Button>
          )}
        </div>
        <Group gap='xs'>
          <Button size='xs' variant='default' onClick={() => setShare(fraction(main.share, minimum, 0.5))}>
            {text('splitHalf')}
          </Button>
          <Button size='xs' variant='default' onClick={() => setShare(fraction(main.share, minimum, 0.25))}>
            {text('splitQuarter')}
          </Button>
        </Group>
        <ShareFields total={main.share} minimum={minimum} value={share} mainName={main.name} onChange={setShare} />
        {!stopped && (
          <Text size='sm' c='dimmed'>
            {text('stopsServer')}
          </Text>
        )}
        <ModalFooter>
          <Button type='submit' loading={saving} disabled={!name.trim() || !kind}>
            {text('splitCreate')}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

function ResizeModal({
  overview,
  part,
  url,
  onDone,
  onClose,
}: {
  overview: Overview;
  part: Part;
  url: string;
  onDone: () => Promise<unknown>;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const [share, setShare] = useState(part.share);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await axiosInstance.patch(`${url}/${part.uuid}`, { share });
      addToast(text('splitSaved'), 'success');
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
      await onDone();
    }
  };

  return (
    <Modal title={part.name} size='lg' opened onClose={onClose} closeOnClickOutside={!saving}>
      <ShareFields
        total={combine(overview.main.share, part.share, 1)}
        minimum={overview.minimum}
        value={share}
        mainName={overview.main.name}
        onChange={setShare}
      />
      <Text size='sm' c='dimmed' mt='md'>
        {text('splitStopBoth')}
      </Text>
      <ModalFooter>
        <Button loading={saving} onClick={save}>
          {text('splitSave')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function PlanBars({ servers }: { servers: Part[] }) {
  const text = useText();
  const total = servers.map((server) => server.share).reduce((sum, share) => combine(sum, share, 1));

  return (
    <Card p='md'>
      <div className='flex flex-col gap-4'>
        {sliderFields.map(({ key, label }) => (
          <div key={key}>
            <Group justify='space-between' mb={4}>
              <Text size='sm' fw={600}>
                {text(label)}
              </Text>
              <Text size='sm' c='dimmed'>
                {formatShare(key, total[key])}
              </Text>
            </Group>
            <div className='flex h-3 gap-0.5 overflow-hidden rounded-full' aria-hidden>
              {servers.map((server, index) => (
                <div
                  key={server.uuid}
                  title={`${server.name}: ${formatShare(key, server.share[key])}`}
                  style={{
                    flexGrow: server.share[key],
                    backgroundColor: `var(--mantine-color-${PART_COLORS[index % PART_COLORS.length]}-filled)`,
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function PartCard({ part, index, actions }: { part: Part; index: number; actions: ReactNode }) {
  const text = useText();
  const navigate = useNavigate();
  const installed = useInstalledSoftware(part.uuid, part.egg, String(part.installing));
  const { name, logo } = describeSoftware(part.egg, installed.data);

  return (
    <InstalledCard
      accent={`var(--mantine-color-${PART_COLORS[index % PART_COLORS.length]}-filled)`}
      logo={logo}
      label={name}
      title={part.name}
      badges={
        <>
          {index === 0 && <Badge variant='light'>{text('splitMain')}</Badge>}
          {part.installing && <Badge color='yellow'>{text('splitInstalling')}</Badge>}
        </>
      }
      details={[
        ...sliderFields.map(({ key }) => formatShare(key, part.share[key])),
        ...countFields.map(({ key, label }) => `${part.share[key]} ${text(label).toLowerCase()}`),
      ].join(' · ')}
      actions={
        <>
          {!part.installing && canSwitchSoftware(part.egg) && (
            <Button
              size='xs'
              variant='default'
              leftSection={<FontAwesomeIcon icon={faCube} />}
              onClick={() => navigate(`/server/${part.short}/software`)}
            >
              {text('software')}
            </Button>
          )}
          {actions}
          {index > 0 && (
            <Button
              size='xs'
              variant='default'
              rightSection={<FontAwesomeIcon icon={faArrowRight} />}
              onClick={() => navigate(`/server/${part.short}`)}
            >
              {text('open')}
            </Button>
          )}
        </>
      }
    />
  );
}

export default function SplitPage() {
  const text = useText();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const updateServer = useServerStore((state) => state.updateServer);
  const stopped = useServerStore((state) => state.state) === 'offline';
  const canPower = useServerCan(['control.stop', 'control.start'], false);
  const canManage = useServerCan('settings.install');
  const [creating, setCreating] = useState(false);
  const [resizing, setResizing] = useState<Part | null>(null);
  const [merging, setMerging] = useState<Part | null>(null);

  const url = `/api/client/servers/${server.uuid}/rimetail-split`;
  const queryKey = ['rimetail', 'split', server.uuid];
  const overview = useQuery({
    queryKey,
    queryFn: async () => (await axiosInstance.get<Overview>(url)).data,
    refetchInterval: (query) => (query.state.data?.parts.some((part) => part.installing) ? INSTALL_REFRESH_MS : false),
  });

  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey });
    const share = queryClient.getQueryData<Overview>(queryKey)?.main;
    if (share?.uuid !== server.uuid) return;
    updateServer({
      limits: { ...server.limits, memory: share.share.memory, disk: share.share.disk, cpu: share.share.cpu },
      featureLimits: { ...server.featureLimits, databases: share.share.databases, backups: share.share.backups },
    });
  };

  const merge = async () => {
    if (!merging) return;
    await axiosInstance.delete(`${url}/${merging.uuid}`);
    addToast(text('splitMerged', { name: merging.name }), 'success');
    setMerging(null);
    await reload();
  };

  if (overview.isPending || overview.isError) {
    return (
      <ServerContentContainer title={text('splitTitle')}>
        {overview.isPending ? (
          <Spinner.Centered />
        ) : (
          <ErrorState error={httpErrorToHuman(overview.error)} onRetry={() => void overview.refetch()} />
        )}
      </ServerContentContainer>
    );
  }

  const { main, parts, minimum, is_part: isPart, max_parts: maxParts } = overview.data;

  if (isPart) {
    return (
      <ServerContentContainer title={text('splitTitle')}>
        <Card p='md'>
          <Group justify='space-between'>
            <div>
              <Text fw={600}>{text('splitPart')}</Text>
              <Text size='sm' c='dimmed'>
                {text('splitPartHint')}
              </Text>
            </div>
            <Button onClick={() => navigate(`/server/${main.short}/split`)}>
              {text('splitOpenMain', { name: main.name })}
            </Button>
          </Group>
        </Card>
      </ServerContentContainer>
    );
  }

  const unlimited = sliderFields.some(({ key }) => main.share[key] === 0);
  const tooSmall = sliderFields.some(({ key }) => main.share[key] < minimum[key] * 2);
  const full = parts.length >= maxParts;
  const servers = [main, ...parts];
  const obstacle = unlimited
    ? text('splitUnlimited')
    : full
      ? text('splitFull', { count: maxParts })
      : tooSmall
        ? text('splitTooSmall', {
            memory: formatShare('memory', minimum.memory),
            disk: formatShare('disk', minimum.disk),
            cpu: minimum.cpu,
          })
        : null;

  return (
    <ServerContentContainer
      title={text('splitTitle')}
      contentRight={
        <Button
          leftSection={<FontAwesomeIcon icon={faPlus} />}
          disabled={!canManage || obstacle !== null || (!stopped && !canPower)}
          onClick={() => setCreating(true)}
        >
          {text('splitNew')}
        </Button>
      }
    >
      <div className='flex flex-col gap-4'>
        <Text size='sm' c='dimmed'>
          {text('splitHint')}
        </Text>
        {obstacle && (
          <Text size='sm' c='yellow'>
            {obstacle}
          </Text>
        )}
        {!unlimited && <PlanBars servers={servers} />}
        {servers.map((entry, index) => (
          <PartCard
            key={entry.uuid}
            part={entry}
            index={index}
            actions={
              index > 0 && (
                <>
                  <Button
                    size='xs'
                    variant='default'
                    disabled={!canManage || unlimited || entry.installing}
                    leftSection={<FontAwesomeIcon icon={faPen} />}
                    onClick={() => setResizing(entry)}
                  >
                    {text('splitChange')}
                  </Button>
                  <Button
                    size='xs'
                    color='red'
                    variant='light'
                    disabled={!canManage}
                    leftSection={<FontAwesomeIcon icon={faTrash} />}
                    onClick={() => setMerging(entry)}
                  >
                    {text('splitMerge')}
                  </Button>
                </>
              )
            }
          />
        ))}
        {parts.length === 0 && (
          <EmptyState icon={faTableCells} title={text('splitNone')} description={text('splitNoneHint')} />
        )}
      </div>

      {creating && (
        <CreateModal overview={overview.data} url={url} onDone={reload} onClose={() => setCreating(false)} />
      )}
      {resizing && (
        <ResizeModal
          overview={overview.data}
          part={resizing}
          url={url}
          onDone={reload}
          onClose={() => setResizing(null)}
        />
      )}
      <ConfirmationModal
        title={text('splitMergeTitle', { name: merging?.name ?? '' })}
        opened={merging !== null}
        onClose={() => setMerging(null)}
        confirm={text('splitMergeConfirm')}
        onConfirmed={merge}
      >
        <Text size='sm'>{text('splitMergeWarning', { name: merging?.name ?? '' })}</Text>
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

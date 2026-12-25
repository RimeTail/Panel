import {
  faArrowUpRightFromSquare,
  faGaugeHigh,
  faHeartPulse,
  faStopwatch,
  faTriangleExclamation,
  faUsers,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useLocalStorage } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import StatCard from '@/elements/data-display/StatCard.tsx';
import Table, { TableData, TableRow } from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Progress from '@/elements/feedback/Progress.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { formatDateTime } from '@/lib/format/time.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import { type LagReport, type LagSource, MEASURE_SECONDS, measureLag, readReport, type Verdict } from './lagReport.ts';
import { hasWorlds } from './software.ts';
import { type TextKey, useText } from './text.ts';

const verdicts: Record<Verdict, { color: string; title: TextKey; hint: TextKey }> = {
  good: { color: 'green', title: 'lagGood', hint: 'lagGoodHint' },
  tight: { color: 'yellow', title: 'lagTight', hint: 'lagTightHint' },
  bad: { color: 'red', title: 'lagBad', hint: 'lagBadHint' },
};

const areaHints: Partial<Record<TextKey, TextKey>> = {
  lagEntities: 'lagEntitiesHint',
  lagBlockEntities: 'lagBlockEntitiesHint',
  lagRedstone: 'lagRedstoneHint',
  lagChunks: 'lagChunksHint',
  lagSaving: 'lagSavingHint',
  lagPlayers: 'lagPlayersHint',
};

const formatNumber = (value: number | null, digits = 1): string => (value === null ? '-' : value.toFixed(digits));

function Source({ source }: { source: LagSource }) {
  const text = useText();
  const percent = Math.round(source.share * 100);
  const name = source.name ?? text(source.area ?? 'lagOther');
  const hint = source.name ? 'lagPluginHint' : source.area && areaHints[source.area];

  return (
    <li className='flex flex-col gap-1'>
      <div className='flex flex-wrap items-baseline justify-between gap-x-4'>
        <Text fw={600} className='wrap-anywhere'>
          {name}
        </Text>
        <Text size='sm' c='dimmed' className='tabular-nums'>
          {text('lagPerTick', { percent, time: source.milliseconds.toFixed(1) })}
        </Text>
      </div>
      <Progress
        value={percent}
        size='sm'
        hourglass={false}
        withLabel={false}
        color={source.name ? 'orange' : 'blue'}
        aria-label={`${name}: ${percent}%`}
      />
      {hint && (
        <Text size='sm' c='dimmed'>
          {text(hint)}
        </Text>
      )}
    </li>
  );
}

function Report({ report }: { report: LagReport }) {
  const text = useText();
  const verdict = verdicts[report.verdict];

  return (
    <div className='flex flex-col gap-4'>
      <Alert color={verdict.color} icon={faHeartPulse} title={text(verdict.title)}>
        <Text size='sm'>{text(verdict.hint)}</Text>
      </Alert>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
        <StatCard icon={faGaugeHigh} label={text('lagTps')} value={formatNumber(report.tps)} limit='20' />
        <StatCard icon={faStopwatch} label={text('lagMspt')} value={formatNumber(report.mspt)} limit='50 ms' />
        <StatCard icon={faUsers} label={text('lagOnline')} value={formatNumber(report.players, 0)} />
      </div>

      <Card p='md'>
        <Text fw={600}>{text('lagSources')}</Text>
        <Text size='sm' c='dimmed' mb='md'>
          {text('lagSourcesHint')}
        </Text>
        {report.sources.length > 0 ? (
          <ul className='flex flex-col gap-4 m-0 p-0 list-none'>
            {report.sources.map((source) => (
              <Source key={source.name ?? source.area} source={source} />
            ))}
          </ul>
        ) : (
          <Text size='sm'>{text('lagNoSources')}</Text>
        )}
      </Card>

      {report.worlds.length > 0 && (
        <div className='flex flex-col gap-2'>
          <Text fw={600}>{text('worlds')}</Text>
          <Text size='sm' c='dimmed'>
            {text('lagWorldsHint')}
          </Text>
          <Table columns={[{ name: text('lagWorld') }, { name: text('lagCreatures') }, { name: text('lagMost') }]}>
            {report.worlds.map((world) => (
              <TableRow key={world.name}>
                <TableData>{world.name}</TableData>
                <TableData>{world.entities}</TableData>
                <TableData>{world.kinds.map(({ name, count }) => `${count} ${name}`).join(', ') || '-'}</TableData>
              </TableRow>
            ))}
          </Table>
        </div>
      )}

      {report.chunks.length > 0 && (
        <div className='flex flex-col gap-2'>
          <Text fw={600}>{text('lagChunksTitle')}</Text>
          <Table columns={[{ name: text('lagWorld') }, { name: 'X, Z' }, { name: text('lagCreatures') }]}>
            {report.chunks.map((chunk) => (
              <TableRow key={`${chunk.world}-${chunk.x}-${chunk.z}`}>
                <TableData>{chunk.world}</TableData>
                <TableData>{`${chunk.x}, ${chunk.z}`}</TableData>
                <TableData>{chunk.entities}</TableData>
              </TableRow>
            ))}
          </Table>
        </div>
      )}

      <Text size='sm' c='dimmed'>
        {report.measuredAt && `${text('lagMeasured', { date: formatDateTime(report.measuredAt) })} `}
        <Anchor size='sm' href={report.url} target='_blank' rel='noopener'>
          {text('lagOpen')} <FontAwesomeIcon icon={faArrowUpRightFromSquare} size='xs' />
        </Anchor>
      </Text>
    </div>
  );
}

export default function LagPage() {
  const text = useText();
  const { uuid, egg } = useServerStore((state) => state.server);
  const socket = useServerStore((state) => state.socketInstance);
  const isRunning = useServerStore((state) => state.state) === 'running';
  const canCommand = useServerCan('control.console');
  const canRead = useServerCan('control.read-console');
  const [code, setCode] = useLocalStorage<string | null>({ key: `rimetail-lag-${uuid}`, defaultValue: null });
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [problem, setProblem] = useState<TextKey | null>(null);
  const controller = useRef<AbortController | null>(null);
  const report = useQuery({
    queryKey: ['rimetail', 'lag-report', code],
    queryFn: () => readReport(code ?? ''),
    enabled: code !== null && startedAt === null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 2,
  });

  useEffect(() => () => controller.current?.abort(), [uuid]);

  useEffect(() => {
    if (startedAt === null) return;

    const timer = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 500);
    return () => clearInterval(timer);
  }, [startedAt]);

  const measure = async () => {
    if (!socket) return;

    const current = new AbortController();
    controller.current = current;
    setProblem(null);
    setElapsed(0);
    setStartedAt(Date.now());
    const result = await measureLag(socket, current.signal);
    if (current.signal.aborted) return;

    setStartedAt(null);
    if ('code' in result) setCode(result.code);
    else setProblem(result.problem);
  };

  if (!hasWorlds(egg.name)) {
    return (
      <ServerContentContainer title={text('lagTitle')}>
        <EmptyState icon={faGaugeHigh} title={text('unsupported')} description={text('lagUnsupported')} />
      </ServerContentContainer>
    );
  }

  const isMeasuring = startedAt !== null;
  const isUploading = elapsed >= MEASURE_SECONDS;

  return (
    <ServerContentContainer title={text('lagTitle')}>
      <div className='flex flex-col gap-4'>
        <Card p='md'>
          <div className='flex flex-col items-start gap-3'>
            <Text size='sm'>{text('lagIntro', { seconds: MEASURE_SECONDS })}</Text>
            <Text size='sm' c='dimmed'>
              {text('lagPublic')}
            </Text>
            <Button
              loading={isMeasuring}
              disabled={!isRunning || !canCommand || !canRead || !socket}
              leftSection={<FontAwesomeIcon icon={faGaugeHigh} />}
              onClick={() => void measure()}
            >
              {text(code ? 'lagAgain' : 'lagStart')}
            </Button>
            {!isRunning && <Text size='sm'>{text('lagStartServer')}</Text>}
            {isMeasuring && (
              <div className='w-full'>
                <Text size='sm' mb='xs' role='status'>
                  {text(isUploading ? 'lagUploading' : 'lagMeasuring')}
                </Text>
                <Progress
                  value={(elapsed / MEASURE_SECONDS) * 100}
                  indeterminate={isUploading}
                  hourglass={false}
                  withLabel={false}
                  aria-label={text('lagMeasuring')}
                />
              </div>
            )}
          </div>
        </Card>

        {problem && (
          <Alert color='yellow' icon={faTriangleExclamation}>
            <Text size='sm'>{text(problem)}</Text>
          </Alert>
        )}

        {!isMeasuring &&
          code !== null &&
          (report.isError ? (
            <ErrorState error={httpErrorToHuman(report.error)} onRetry={() => void report.refetch()} />
          ) : report.data ? (
            <Report report={report.data} />
          ) : (
            <Spinner.Centered />
          ))}
      </div>
    </ServerContentContainer>
  );
}

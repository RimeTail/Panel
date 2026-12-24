import { faCalendarDay, faClock, faClockRotateLeft } from '@fortawesome/free-solid-svg-icons';
import { BarChart } from '@mantine/charts';
import { UnstyledButton } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ChartBlock from '@/elements/charts/ChartBlock.tsx';
import StatCard from '@/elements/data-display/StatCard.tsx';
import Table, { TableData, TableRow } from '@/elements/data-display/Table.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { Player } from './players.ts';
import { readHistory } from './logHistory.ts';
import { formatTicks } from './playerData.ts';
import PlayerSkin from './PlayerSkin.tsx';
import { useText } from './text.ts';

import '@mantine/charts/styles.css';

const PERIODS = [7, 30];
const SHOWN_PLAYERS = 25;
const FRESH_MS = 5 * 60 * 1000;
const TICK_MS = 50;
const MINUTE_MS = 60_000;

const formatDuration = (milliseconds: number): string => formatTicks(milliseconds / TICK_MS);
const formatHour = (hour: number): string => `${String(hour % 24).padStart(2, '0')}:00`;

function Bars({ label, values }: { label: string; values: { label: string; value: number }[] }) {
  return (
    <div role='img' aria-label={`${label}. ${values.map((entry) => `${entry.label}: ${entry.value}`).join(', ')}`}>
      <BarChart
        h={220}
        data={values}
        dataKey='label'
        series={[{ name: 'value', label, color: 'var(--mantine-primary-color-filled)' }]}
        yAxisProps={{ allowDecimals: false }}
      />
    </div>
  );
}

export default function PlayerHistory({
  running,
  players,
  onOpen,
}: {
  running: boolean;
  players: Player[];
  onOpen: (player: Player) => void;
}) {
  const text = useText();
  const { language } = useTranslations();
  const queryClient = useQueryClient();
  const { uuid, timezone } = useServerStore((state) => state.server);
  const [days, setDays] = useState(PERIODS[0]);
  const [limit, setLimit] = useState(SHOWN_PLAYERS);
  const history = useQuery({
    queryKey: ['rimetail', 'player-history', uuid, days, timezone, running],
    queryFn: () => readHistory(queryClient, uuid, days, timezone, running),
    staleTime: FRESH_MS,
  });

  const formatDate = (at: number, options: Intl.DateTimeFormatOptions = {}) =>
    new Date(at).toLocaleString(language, { timeZone: 'UTC', day: 'numeric', month: 'short', ...options });

  if (history.isPending) return <Spinner.Centered />;
  if (history.isError) {
    return <ErrorState error={httpErrorToHuman(history.error)} onRetry={() => void history.refetch()} />;
  }
  if (!history.data) {
    return (
      <EmptyState icon={faClockRotateLeft} title={text('historyNoLogs')} description={text('historyNoLogsHint')} />
    );
  }

  const { players: totals, days: joinDays, hours, since, limited, unreadable } = history.data;
  const busiest = hours.indexOf(Math.max(...hours));

  return (
    <div className='flex flex-col gap-4'>
      <SegmentedControl
        aria-label={text('historyPeriod')}
        className='self-start'
        value={String(days)}
        onChange={(value) => setDays(Number(value))}
        data={PERIODS.map((count) => ({ value: String(count), label: text('historyDays', { count }) }))}
      />
      <Text size='sm' c='dimmed'>
        {[
          text('historyClock'),
          since !== null && text(limited ? 'historyLimited' : 'historySince', { date: formatDate(since) }),
          unreadable > 0 &&
            text(unreadable === 1 ? 'historyUnreadableOne' : 'historyUnreadable', { count: unreadable }),
        ]
          .filter(Boolean)
          .join(' ')}
      </Text>
      {totals.length === 0 ? (
        <Text size='sm' c='dimmed'>
          {text('historyNobody')}
        </Text>
      ) : (
        <>
          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4'>
            <StatCard
              label={text('historyPlaytime')}
              value={formatDuration(totals.reduce((sum, player) => sum + player.playtime, 0))}
            />
            <StatCard label={text('historyPlayers')} value={totals.length} />
            <StatCard label={text('historyJoins')} value={joinDays.reduce((sum, day) => sum + day.joins, 0)} />
            <StatCard
              label={text('historyPeak')}
              value={hours[busiest] > 0 ? `${formatHour(busiest)} - ${formatHour(busiest + 1)}` : '-'}
            />
          </div>
          <div className='grid grid-cols-1 gap-3 xl:grid-cols-2'>
            <ChartBlock icon={faCalendarDay} title={text('historyJoinsPerDay')}>
              <Bars
                label={text('historyJoins')}
                values={joinDays.map((day) => ({ label: formatDate(day.at), value: day.joins }))}
              />
            </ChartBlock>
            <ChartBlock icon={faClock} title={text('historyHours')}>
              <Bars
                label={text('historyMinutes')}
                values={hours.map((played, hour) => ({
                  label: formatHour(hour),
                  value: Math.round(played / MINUTE_MS),
                }))}
              />
            </ChartBlock>
          </div>
          <Text fw={600}>{text('historyPlaytimePerPlayer')}</Text>
          <Table
            columns={[
              { name: text('historyPlayer') },
              { name: text('statPlaytime') },
              { name: text('historyJoins') },
              { name: text('historyLastSeen') },
            ]}
          >
            {totals.slice(0, limit).map((total) => {
              const known = players.find((player) => player.name.toLowerCase() === total.name.toLowerCase());
              const name = (
                <span className='flex items-center gap-3'>
                  <PlayerSkin server={uuid} player={known ?? { uuid: '', name: total.name }} part='head' size={24} />
                  {total.name}
                </span>
              );

              return (
                <TableRow key={total.name}>
                  <TableData>
                    {known ? (
                      <UnstyledButton
                        aria-label={text('playerManage', { name: total.name })}
                        className='text-sm! hover:underline'
                        onClick={() => onOpen(known)}
                      >
                        {name}
                      </UnstyledButton>
                    ) : (
                      name
                    )}
                  </TableData>
                  <TableData>{formatDuration(total.playtime)}</TableData>
                  <TableData>{total.joins}</TableData>
                  <TableData>{formatDate(total.lastSeen, { hour: '2-digit', minute: '2-digit' })}</TableData>
                </TableRow>
              );
            })}
          </Table>
          {totals.length > limit && (
            <Button variant='default' className='self-start' onClick={() => setLimit(limit + SHOWN_PLAYERS)}>
              {text('playersMore', { count: totals.length - limit })}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

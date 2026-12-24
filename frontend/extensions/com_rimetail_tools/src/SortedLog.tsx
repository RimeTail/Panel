import {
  faArrowUpRightFromSquare,
  faCloudArrowUp,
  faCopy,
  faFilter,
  faRotateRight,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import classNames from 'classnames';
import { useMemo, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import { Modal } from '@/elements/modals/Modal.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import Text from '@/elements/typography/Text.tsx';
import { copyToClipboard, handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { classifyLines, type LogCategory, type LogLine, readTerminal, uploadLog } from './consoleLog.ts';
import { type TextKey, useText } from './text.ts';

type Filter = LogCategory | 'all';

const filters: { value: Filter; label: TextKey }[] = [
  { value: 'all', label: 'all' },
  { value: 'chat', label: 'playerChat' },
  { value: 'command', label: 'playerCommands' },
  { value: 'join', label: 'joinsLeaves' },
  { value: 'server', label: 'serverMessages' },
  { value: 'warning', label: 'warnings' },
  { value: 'error', label: 'errors' },
];

const categoryClass: Partial<Record<LogCategory, string>> = {
  error: 'text-(--mantine-color-red-text)',
  warning: 'text-(--mantine-color-yellow-text)',
};

export default function SortedLog() {
  const text = useText();
  const { addToast } = useToast();
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [uploading, setUploading] = useState(false);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = {
      all: 0,
      chat: 0,
      command: 0,
      join: 0,
      server: 0,
      warning: 0,
      error: 0,
    };
    for (const line of lines ?? []) {
      result.all++;
      result[line.category]++;
    }
    return result;
  }, [lines]);

  const visible = useMemo(
    () => (filter === 'all' ? (lines ?? []) : (lines ?? []).filter((line) => line.category === filter)),
    [lines, filter],
  );

  const refresh = () => setLines(classifyLines(readTerminal()));

  const share = async () => {
    setUploading(true);
    try {
      const url = await uploadLog(visible.map((line) => line.text));
      const copied = await copyToClipboard(url).then(
        () => true,
        () => false,
      );
      addToast(text(copied ? 'shared' : 'sharedNoCopy', { url }), 'success', [
        {
          name: text('open'),
          icon: faArrowUpRightFromSquare,
          onClick: () => void window.open(url, '_blank', 'noopener'),
        },
      ]);
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <Tooltip label={text('logs')}>
        <ActionIcon
          className='group'
          size='xs'
          radius={0}
          variant='transparent'
          aria-label={text('logs')}
          onClick={refresh}
        >
          <FontAwesomeIcon
            icon={faFilter}
            className='text-(--mantine-color-dimmed) group-hover:text-(--mantine-color-text)'
          />
        </ActionIcon>
      </Tooltip>

      <Modal title={text('logs')} opened={lines !== null} onClose={() => setLines(null)} size='80rem'>
        <Group justify='space-between' mb='sm'>
          <div className='max-w-full overflow-x-auto'>
            <SegmentedControl
              value={filter}
              onChange={(value) => setFilter(value as Filter)}
              data={filters.map(({ value, label }) => ({ value, label: `${text(label)} (${counts[value]})` }))}
            />
          </div>
          <Group gap='xs'>
            <Button variant='default' leftSection={<FontAwesomeIcon icon={faRotateRight} />} onClick={refresh}>
              {text('refresh')}
            </Button>
            <Button
              variant='default'
              disabled={visible.length === 0}
              leftSection={<FontAwesomeIcon icon={faCopy} />}
              onClick={() => handleRawCopyToClipboard(visible.map((line) => line.text).join('\n'), addToast)}
            >
              {text('copy')}
            </Button>
            <Tooltip label={text('shareHint')}>
              <Button
                disabled={visible.length === 0}
                loading={uploading}
                leftSection={<FontAwesomeIcon icon={faCloudArrowUp} />}
                onClick={share}
              >
                {text('share')}
              </Button>
            </Tooltip>
          </Group>
        </Group>

        {visible.length === 0 ? (
          <Text c='dimmed' ta='center' py='xl'>
            {text('emptyLog')}
          </Text>
        ) : (
          <pre className='max-h-[60vh] overflow-auto whitespace-pre-wrap break-words font-mono text-xs m-0'>
            {visible.map((line, index) => (
              <div key={index} className={classNames(categoryClass[line.category])}>
                {line.text || ' '}
              </div>
            ))}
          </pre>
        )}
      </Modal>
    </>
  );
}

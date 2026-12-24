import { faArrowUp, faFile, faFolder } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { UnstyledButton } from '@mantine/core';
import Button from '@/elements/buttons/Button.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Group from '@/elements/layout/Group.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import type { Listing } from './transfer.ts';
import { type TextKey, useText } from './text.ts';

interface Props {
  listing: Listing;
  loading: boolean;
  selection: string[];
  onOpen: (path: string) => void;
  onSelect: (selection: string[]) => void;
  nothingPicked?: TextKey;
}

export default function FolderPicker({
  listing,
  loading,
  selection,
  onOpen,
  onSelect,
  nothingPicked = 'pickedAll',
}: Props) {
  const text = useText();
  const parent = listing.path.slice(0, listing.path.lastIndexOf('/')) || '/';

  return (
    <div className='flex flex-col gap-2' aria-busy={loading}>
      <Group justify='space-between'>
        <Text fw={600} className='break-all'>
          {listing.path}
        </Text>
        <Button
          size='xs'
          variant='default'
          disabled={loading || listing.path === '/'}
          leftSection={<FontAwesomeIcon icon={faArrowUp} />}
          onClick={() => onOpen(parent)}
        >
          {text('folderUp')}
        </Button>
      </Group>
      <div className='max-h-80 overflow-y-auto rounded-md border border-(--mantine-color-default-border)'>
        {listing.entries.length === 0 ? (
          <Text size='sm' c='dimmed' p='md'>
            {text('folderEmpty')}
          </Text>
        ) : (
          listing.entries.map(({ name, size, directory }) => (
            <div
              key={name}
              className='flex items-center gap-3 border-b border-(--mantine-color-default-border) px-3 py-2 last:border-b-0'
            >
              <Checkbox
                aria-label={name}
                checked={selection.includes(name)}
                disabled={loading}
                onChange={(event) =>
                  onSelect(
                    event.currentTarget.checked ? [...selection, name] : selection.filter((entry) => entry !== name),
                  )
                }
              />
              <FontAwesomeIcon icon={directory ? faFolder : faFile} className='opacity-60' />
              {directory ? (
                <UnstyledButton
                  className='min-w-0 flex-1 hover:underline'
                  disabled={loading}
                  onClick={() => onOpen(`${listing.path === '/' ? '' : listing.path}/${name}`)}
                >
                  <Text size='sm' className='break-all'>
                    {name}
                  </Text>
                </UnstyledButton>
              ) : (
                <Text size='sm' className='min-w-0 flex-1 break-all'>
                  {name}
                </Text>
              )}
              {!directory && (
                <Text size='xs' c='dimmed' className='shrink-0'>
                  {bytesToString(size)}
                </Text>
              )}
            </div>
          ))
        )}
      </div>
      <Text size='xs' c='dimmed'>
        {text(selection.length > 0 ? 'pickedCount' : nothingPicked, { count: selection.length })}
        {!listing.complete && ` ${text('folderCut')}`}
      </Text>
    </div>
  );
}

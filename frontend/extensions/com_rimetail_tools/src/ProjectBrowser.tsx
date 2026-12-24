import { faArrowUpRightFromSquare, faDownload } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Avatar } from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Icon, { type IconLike } from '@/elements/data-display/Icon.tsx';
import { Pagination } from '@/elements/data-display/Table.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Select from '@/elements/input/Select.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { type ModrinthProject, PAGE_SIZE, type SearchResult } from './modrinth.ts';
import { fetchVersions } from './software.ts';
import { useText } from './text.ts';

const ALL_VERSIONS = 'all';

interface Props {
  icon: IconLike;
  cacheKey: string;
  defaultVersion: string | null;
  canInstall: boolean;
  placeholder?: string;
  hasVersionFilter?: boolean;
  search: (query: string, gameVersion: string | null, page: number, signal: AbortSignal) => Promise<SearchResult>;
  onInstall: (project: ModrinthProject, gameVersion: string | null) => void;
}

export default function ProjectBrowser({
  icon,
  cacheKey,
  defaultVersion,
  canInstall,
  placeholder,
  hasVersionFilter = true,
  search,
  onInstall,
}: Props) {
  const text = useText();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [gameVersion, setGameVersion] = useState<string | null>(defaultVersion);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(input.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [input]);

  const gameVersions = useQuery({
    queryKey: ['rimetail', 'versions', 'vanilla'],
    queryFn: () => fetchVersions('vanilla'),
    staleTime: 600_000,
    enabled: hasVersionFilter,
  });
  const common = [...new Set([...(defaultVersion ? [defaultVersion] : []), ...(gameVersions.data?.common ?? [])])];
  const older = (gameVersions.data?.all ?? []).filter((version) => !common.includes(version));
  const results = useQuery({
    queryKey: ['rimetail', 'search', cacheKey, gameVersion, query, page],
    queryFn: ({ signal }) => search(query, gameVersion, page, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className={classNames('grid grid-cols-1 gap-3 mb-4', hasVersionFilter && 'md:grid-cols-[1fr_16rem]')}>
        <TextInput
          placeholder={placeholder ?? text('searchAddons')}
          aria-label={placeholder ?? text('searchAddons')}
          value={input}
          onChange={(event) => setInput(event.currentTarget.value)}
        />
        {hasVersionFilter && (
          <Select
            aria-label={text('minecraftVersion')}
            value={gameVersion ?? ALL_VERSIONS}
            onChange={(value) => {
              setGameVersion(value === ALL_VERSIONS ? null : value);
              setPage(1);
            }}
            searchable
            data={[
              {
                group: text('commonVersions'),
                items: [{ value: ALL_VERSIONS, label: text('allVersions') }, ...common],
              },
              { group: text('olderVersions'), items: older },
            ]}
          />
        )}
      </div>

      {results.isPending ? (
        <Spinner.Centered />
      ) : results.isError ? (
        <ErrorState error={httpErrorToHuman(results.error)} onRetry={() => void results.refetch()} />
      ) : results.data.hits.length === 0 ? (
        <EmptyState icon={icon} title={text('noneFound')} description={text('noneFoundHint')} />
      ) : (
        <>
          {results.data.unavailable && (
            <Text size='sm' c='yellow' mb='sm'>
              {text('sourceUnavailable', { name: results.data.unavailable })}
            </Text>
          )}
          <div className='grid grid-cols-1 xl:grid-cols-2 gap-3 mb-4'>
            {results.data.hits.map((hit) => (
              <Card key={hit.project_id} p='sm'>
                <div className='flex flex-row items-center gap-3'>
                  <Avatar src={hit.icon_url || null} radius='md' alt='' className='shrink-0'>
                    <Icon icon={icon} />
                  </Avatar>
                  <div className='min-w-0 flex-1'>
                    <Anchor
                      href={hit.page_url ?? `https://modrinth.com/project/${hit.slug}`}
                      target='_blank'
                      rel='noreferrer'
                      fw={600}
                    >
                      {hit.title}
                    </Anchor>
                    <Text size='sm' lineClamp={2}>
                      {hit.description}
                    </Text>
                    <Text size='xs' c='dimmed'>
                      {hit.author && `${text('by')} ${hit.author}, `}
                      {hit.downloads.toLocaleString()} {text('downloads')}
                      {hit.source && `, ${hit.source}`}
                    </Text>
                  </div>
                  {hit.installable === false ? (
                    <Anchor href={hit.page_url} target='_blank' rel='noreferrer' size='sm' className='shrink-0'>
                      {text('openPage')} <FontAwesomeIcon icon={faArrowUpRightFromSquare} size='xs' />
                    </Anchor>
                  ) : (
                    <Button
                      size='xs'
                      disabled={!canInstall}
                      leftSection={<FontAwesomeIcon icon={faDownload} />}
                      onClick={() => onInstall(hit, gameVersion)}
                    >
                      {text('install')}
                    </Button>
                  )}
                </div>
              </Card>
            ))}
          </div>
          <Pagination
            data={{ total: results.data.total_hits, perPage: PAGE_SIZE, page, data: results.data.hits }}
            onPageSelect={setPage}
          />
        </>
      )}
    </>
  );
}

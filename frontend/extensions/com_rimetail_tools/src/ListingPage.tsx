import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import MultiSelect from '@/elements/input/MultiSelect.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextArea from '@/elements/input/TextArea.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { useText } from './text.ts';

interface Listing {
  title: string;
  description: string;
  tags: string[];
  discord: string | null;
}

interface Overview {
  listing: Listing | null;
  hidden: boolean;
  name: string | null;
  domain: string;
  tags: string[];
  can_hide: boolean;
}

const MAX_TAGS = 4;
const SHORTEST_TITLE = 3;
const SHORTEST_DESCRIPTION = 20;
const emptyListing: Listing = { title: '', description: '', tags: [], discord: '' };

export default function ListingPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { uuid, uuidShort } = useServerStore((state) => state.server);
  const canEdit = useServerCan('allocations.update');
  const [draft, setDraft] = useState<Listing>(emptyListing);
  const [saving, setSaving] = useState(false);

  const queryKey = ['rimetail', 'listing', uuid];
  const url = `/api/client/servers/${uuid}/rimetail-listing`;
  const overview = useQuery({
    queryKey,
    queryFn: async () => (await axiosInstance.get<Overview>(url)).data,
    refetchOnWindowFocus: false,
  });
  const saved = overview.data?.listing;

  useEffect(() => {
    if (saved) setDraft({ ...saved, discord: saved.discord ?? '' });
  }, [saved]);

  const send = async (request: () => Promise<{ data: Overview }>, message: string) => {
    setSaving(true);
    try {
      const { data } = await request();
      queryClient.setQueryData(queryKey, data);
      addToast(message, 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    void send(() => axiosInstance.put<Overview>(url, draft), text('listingSaved'));
  };

  const remove = async () => {
    await send(() => axiosInstance.delete<Overview>(url), text('listingRemoved'));
    setDraft(emptyListing);
  };

  const isComplete =
    draft.title.trim().length >= SHORTEST_TITLE && draft.description.trim().length >= SHORTEST_DESCRIPTION;

  return (
    <ServerContentContainer title={text('listingTitle')}>
      {overview.isPending ? (
        <Spinner.Centered />
      ) : overview.isError ? (
        <ErrorState error={httpErrorToHuman(overview.error)} onRetry={() => void overview.refetch()} />
      ) : (
        <div className='flex flex-col gap-4'>
          {overview.data.hidden && <Alert color='red'>{text('listingHidden')}</Alert>}
          <Card p='md'>
            <Text size='sm'>{text('listingIntro')}</Text>
            {overview.data.name && saved && !overview.data.hidden && (
              <Anchor
                size='sm'
                href={`https://rimetail.com/servers/?name=${overview.data.name}`}
                target='_blank'
                rel='noopener'
              >
                {`${overview.data.name}.${overview.data.domain}`}
              </Anchor>
            )}
          </Card>

          {!overview.data.name ? (
            <Card p='md'>
              <div className='flex flex-col items-start gap-4'>
                <Text size='sm'>{text('listingNeedsAddress')}</Text>
                <Button onClick={() => navigate(`/server/${uuidShort}/address`)}>{text('addressPick')}</Button>
              </div>
            </Card>
          ) : (
            <Card p='md'>
              <form onSubmit={save} className='flex max-w-2xl flex-col gap-4'>
                <TextInput
                  label={text('listingName')}
                  value={draft.title}
                  maxLength={40}
                  disabled={!canEdit || saving}
                  onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
                />
                <TextArea
                  label={text('listingDescription')}
                  description={text('listingDescriptionHint')}
                  value={draft.description}
                  minRows={5}
                  autosize
                  maxLength={600}
                  disabled={!canEdit || saving}
                  onChange={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
                />
                <MultiSelect
                  label={text('listingTags')}
                  data={overview.data.tags}
                  value={draft.tags}
                  maxValues={MAX_TAGS}
                  disabled={!canEdit || saving}
                  onChange={(tags) => setDraft({ ...draft, tags })}
                />
                <TextInput
                  label={text('listingDiscord')}
                  placeholder='https://discord.gg/...'
                  value={draft.discord ?? ''}
                  maxLength={80}
                  disabled={!canEdit || saving}
                  onChange={(event) => setDraft({ ...draft, discord: event.currentTarget.value })}
                />
                <Text size='sm' c='dimmed'>
                  {text('listingRules')}
                </Text>
                <div className='flex gap-2'>
                  <Button type='submit' loading={saving} disabled={!canEdit || !isComplete}>
                    {text(saved ? 'listingUpdate' : 'listingPublish')}
                  </Button>
                  {saved && (
                    <Button variant='default' disabled={!canEdit || saving} onClick={remove}>
                      {text('listingRemove')}
                    </Button>
                  )}
                </div>
              </form>
            </Card>
          )}

          {overview.data.can_hide && saved && (
            <Card p='md'>
              <Switch
                label={text('listingHide')}
                description={text('listingHideHint')}
                checked={overview.data.hidden}
                disabled={saving}
                onChange={(event) => {
                  const hidden = event.currentTarget.checked;
                  void send(() => axiosInstance.put<Overview>(`${url}/hidden`, { hidden }), text('listingSaved'));
                }}
              />
            </Card>
          )}
        </div>
      )}
    </ServerContentContainer>
  );
}

import { faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Card from '@/elements/data-display/Card.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { handleCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { useText } from './text.ts';

interface Address {
  domain: string;
  name: string | null;
}

const NAME_PATTERN = /^(?!.*--)[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

export default function AddressPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const canEdit = useServerCan('allocations.update');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const url = `/api/client/servers/${uuid}/rimetail-subdomain`;
  const queryKey = ['rimetail', 'address', uuid];
  const address = useQuery({ queryKey, queryFn: async () => (await axiosInstance.get<Address>(url)).data });
  const current = address.data?.name ? `${address.data.name}.${address.data.domain}` : null;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { data } = await axiosInstance.put<Address>(url, { name });
      queryClient.setQueryData(queryKey, data);
      addToast(text('addressSaved', { address: `${data.name}.${data.domain}` }), 'success');
      setName('');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ServerContentContainer title={text('addressTitle')}>
      <Text size='sm' c='dimmed' mb='md'>
        {text('addressHint')}
      </Text>

      {address.isPending ? (
        <Spinner.Centered />
      ) : address.isError ? (
        <ErrorState error={httpErrorToHuman(address.error)} onRetry={() => void address.refetch()} />
      ) : (
        <div className='flex flex-col gap-4'>
          {current && (
            <Card p='md'>
              <Group justify='space-between'>
                <div className='min-w-0'>
                  <Text size='sm' c='dimmed'>
                    {text('addressCurrent')}
                  </Text>
                  <Text fw={600} className='break-all'>
                    {current}
                  </Text>
                </div>
                <Group gap='xs'>
                  <Button size='xs' variant='default' onClick={handleCopyToClipboard(current, addToast)}>
                    {text('copy')}
                  </Button>
                  <Button
                    size='xs'
                    color='red'
                    variant='light'
                    disabled={!canEdit}
                    leftSection={<FontAwesomeIcon icon={faTrash} />}
                    onClick={() => setRemoving(true)}
                  >
                    {text('remove')}
                  </Button>
                </Group>
              </Group>
            </Card>
          )}

          <Card p='md'>
            <form onSubmit={save} className='flex flex-col items-start gap-4'>
              <TextInput
                className='w-full max-w-md'
                label={text('addressName')}
                description={text('addressNameHint')}
                value={name}
                maxLength={30}
                disabled={!canEdit || saving}
                autoComplete='off'
                spellCheck={false}
                rightSection={
                  <Text size='sm' c='dimmed'>
                    .{address.data.domain}
                  </Text>
                }
                rightSectionWidth={120}
                error={name.length > 2 && !NAME_PATTERN.test(name) ? text('addressNameHint') : undefined}
                onChange={(event) => setName(event.currentTarget.value.trim().toLowerCase())}
              />
              <Button type='submit' loading={saving} disabled={!canEdit || !NAME_PATTERN.test(name)}>
                {text('addressSave')}
              </Button>
            </form>
          </Card>
        </div>
      )}

      <ConfirmationModal
        title={text('addressRemoveTitle', { address: current ?? '' })}
        opened={removing}
        onClose={() => setRemoving(false)}
        confirm={text('remove')}
        onConfirmed={async () => {
          const { data } = await axiosInstance.delete<Address>(url);
          queryClient.setQueryData(queryKey, data);
          setRemoving(false);
          addToast(text('addressRemoved'), 'success');
        }}
      >
        {text('addressRemoveWarning')}
      </ConfirmationModal>
    </ServerContentContainer>
  );
}

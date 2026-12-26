import { faCopy, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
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
import { formatAllocation } from '@/lib/domain/server.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { type Address, addressKey, addressUrl, fetchAddress } from './address.ts';
import { joinTarget } from './customDomain.ts';
import CustomDomainCard from './CustomDomainCard.tsx';
import { useText } from './text.ts';

const NAME_PATTERN = /^(?!.*--)[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

function JoinAddress({ label, address, children }: { label: string; address: string; children?: ReactNode }) {
  const text = useText();
  const { addToast } = useToast();

  return (
    <Group justify='space-between'>
      <div className='min-w-0'>
        <Text size='sm' c='dimmed'>
          {label}
        </Text>
        <Text fw={600} size='lg' className='break-all'>
          {address}
        </Text>
      </div>
      <Group gap='xs'>
        <Button
          size='xs'
          variant='default'
          leftSection={<FontAwesomeIcon icon={faCopy} />}
          onClick={handleCopyToClipboard(address, addToast)}
        >
          {text('copy')}
        </Button>
        {children}
      </Group>
    </Group>
  );
}

export default function AddressPage() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const allocation = useServerStore((state) => state.server.allocation);
  const numbered = allocation ? formatAllocation(allocation) : null;
  const target = allocation ? joinTarget(allocation.ipAlias || allocation.ip, allocation.port) : null;
  const canEdit = useServerCan('allocations.update');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const url = addressUrl(uuid);
  const queryKey = addressKey(uuid);
  const address = useQuery({ queryKey, queryFn: () => fetchAddress(uuid) });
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
      {address.isPending ? (
        <Spinner.Centered />
      ) : address.isError ? (
        <ErrorState error={httpErrorToHuman(address.error)} onRetry={() => void address.refetch()} />
      ) : (
        <div className='flex flex-col gap-4'>
          <Card p='md'>
            <div className='flex flex-col gap-4'>
              {current && (
                <JoinAddress label={text('addressCurrent')} address={current}>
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
                </JoinAddress>
              )}
              {numbered && <JoinAddress label={text(current ? 'addressAlso' : 'addressCurrent')} address={numbered} />}
              <Text size='sm' c='dimmed'>
                {text('addressJoin')}
              </Text>
            </div>
          </Card>

          <Card p='md'>
            <form onSubmit={save} className='flex flex-col items-start gap-4'>
              <div>
                <Text fw={600}>{text(current ? 'addressChange' : 'addressChoose')}</Text>
                <Text size='sm' c='dimmed'>
                  {text('addressHint')}
                </Text>
              </div>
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
              {NAME_PATTERN.test(name) && (
                <Text size='sm'>{text('addressPreview', { address: `${name}.${address.data.domain}` })}</Text>
              )}
              <Button type='submit' loading={saving} disabled={!canEdit || !NAME_PATTERN.test(name)}>
                {text('addressSave')}
              </Button>
            </form>
          </Card>

          {target && <CustomDomainCard target={target} />}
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

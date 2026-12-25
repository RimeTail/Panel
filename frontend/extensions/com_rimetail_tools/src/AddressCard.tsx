import { faSignature } from '@fortawesome/free-solid-svg-icons';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router';
import StatCard from '@/elements/data-display/StatCard.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import { addressKey, fetchAddress } from './address.ts';
import { canHaveAddress } from './software.ts';
import { useText } from './text.ts';

const FRESH_MS = 5 * 60 * 1000;
const POSITION = 15;

export default function AddressCard() {
  const text = useText();
  const { uuid, uuidShort, egg, allocation } = useServerStore((state) => state.server);
  const canRead = useServerCan('allocations.read');
  const canEdit = useServerCan('allocations.update');
  const isOffered = canRead && !!allocation && canHaveAddress(egg.name);
  const { data } = useQuery({
    queryKey: addressKey(uuid),
    queryFn: () => fetchAddress(uuid),
    enabled: isOffered,
    staleTime: FRESH_MS,
    retry: false,
  });

  if (!isOffered || !data || (!data.name && !canEdit)) return null;

  return (
    <StatCard
      icon={faSignature}
      label={text('addressCard')}
      order={POSITION}
      copyOnClick={!!data.name}
      value={
        data.name ? (
          `${data.name}.${data.domain}`
        ) : (
          <NavLink to={`/server/${uuidShort}/address`} className='text-(--mantine-color-anchor) hover:underline'>
            {text('addressPick')}
          </NavLink>
        )
      }
    />
  );
}

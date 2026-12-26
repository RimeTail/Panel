import { httpErrorToHuman } from '@/api/axios.ts';
import AdminContentContainer from '@/elements/containers/AdminContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Progress from '@/elements/feedback/Progress.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Group from '@/elements/layout/Group.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { levelColor, type NodeCapacity, percentOf, useCapacity } from './capacity.ts';
import CapacityWarning from './CapacityWarning.tsx';
import { useText } from './text.ts';

const BYTES_PER_MIB = 1024 * 1024;
const formatSize = (mebibytes: number): string => bytesToString(mebibytes * BYTES_PER_MIB);

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const text = useText();
  const percent = percentOf(used, total);

  return (
    <div>
      <Group justify='space-between' gap='xs'>
        <Text size='sm'>{label}</Text>
        <Text size='sm' c='dimmed'>
          {text('capacityOf', { used: formatSize(used), total: formatSize(total) })}
        </Text>
      </Group>
      <Progress value={percent} color={levelColor(percent)} hourglass={false} aria-label={label} />
    </div>
  );
}

function Resource({
  title,
  sold,
  limit,
  used,
  machine,
  machineTotal,
  forSale,
}: {
  title: string;
  sold: number;
  limit: number;
  used?: number;
  machine?: number;
  machineTotal?: number;
  forSale: boolean;
}) {
  const text = useText();
  const free = limit - sold;

  return (
    <div className='flex flex-col gap-3'>
      <Group justify='space-between'>
        <Text fw={600}>{title}</Text>
        {forSale && (
          <Text size='sm' c={free < 0 ? 'red' : undefined}>
            {text(free < 0 ? 'capacityOver' : 'capacityFree', { amount: formatSize(Math.abs(free)) })}
          </Text>
        )}
      </Group>
      <Meter label={text('capacitySold')} used={sold} total={limit} />
      {used !== undefined && <Meter label={text('capacityUsed')} used={used} total={limit} />}
      {machine !== undefined && machineTotal !== undefined && (
        <Meter label={text('capacityMachine')} used={machine} total={machineTotal} />
      )}
    </div>
  );
}

function NodeCard({ node }: { node: NodeCapacity }) {
  const text = useText();
  const { usage } = node;

  return (
    <Card p='lg'>
      <Group gap='sm' mb='md'>
        <Text size='lg' fw={600}>
          {node.name}
        </Text>
        <Text size='sm' c='dimmed'>
          {text('capacityServers', { count: node.servers })}
        </Text>
        {!node.for_sale && <Badge color='gray'>{text('capacityNotSold')}</Badge>}
      </Group>
      {!usage && (
        <Text size='sm' c='red' mb='md'>
          {text('capacityOffline')}
        </Text>
      )}
      <div className='grid grid-cols-1 gap-8 lg:grid-cols-2'>
        <Resource
          title={text('capacityMemory')}
          sold={node.memory_sold}
          limit={node.memory}
          used={usage?.servers_memory}
          machine={usage?.machine_memory}
          machineTotal={usage?.machine_memory_total}
          forSale={node.for_sale}
        />
        <Resource
          title={text('capacityDisk')}
          sold={node.disk_sold}
          limit={node.disk}
          used={usage?.servers_disk}
          machine={usage?.machine_disk}
          machineTotal={usage?.machine_disk_total}
          forSale={node.for_sale}
        />
      </div>
    </Card>
  );
}

export default function CapacityPage() {
  const text = useText();
  const capacity = useCapacity();

  return (
    <AdminContentContainer title={text('capacity')}>
      {capacity.isPending ? (
        <Spinner.Centered />
      ) : capacity.isError ? (
        <ErrorState error={httpErrorToHuman(capacity.error)} onRetry={() => void capacity.refetch()} />
      ) : capacity.data.length === 0 ? (
        <Text c='dimmed'>{text('capacityNone')}</Text>
      ) : (
        <div className='flex flex-col gap-4'>
          <CapacityWarning />
          {capacity.data.map((node) => (
            <NodeCard key={node.uuid} node={node} />
          ))}
        </div>
      )}
    </AdminContentContainer>
  );
}

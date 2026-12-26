import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from '@/api/axios.ts';
import type { TextKey } from './text.ts';

interface Usage {
  servers_memory: number;
  servers_disk: number;
  machine_memory: number;
  machine_memory_total: number;
  machine_disk: number;
  machine_disk_total: number;
}

export interface NodeCapacity {
  uuid: string;
  name: string;
  for_sale: boolean;
  servers: number;
  memory: number;
  disk: number;
  memory_sold: number;
  disk_sold: number;
  usage: Usage | null;
}

export interface CapacityWarning {
  id: string;
  message: 'capacityWarnSold' | 'capacityWarnMachine';
  node: string;
  resource: TextKey;
  percent: number;
}

const REFRESH_MS = 60_000;
const WARNING_PERCENT = 80;
const FULL_PERCENT = 95;

export const useCapacity = () =>
  useQuery({
    queryKey: ['rimetail', 'capacity'],
    queryFn: async () =>
      (await axiosInstance.get<{ nodes: NodeCapacity[] }>('/api/admin/rimetail-capacity')).data.nodes,
    refetchInterval: REFRESH_MS,
    retry: false,
  });

export const percentOf = (used: number, total: number): number => (total > 0 ? Math.round((used / total) * 100) : 0);

export const levelColor = (percent: number): string =>
  percent >= FULL_PERCENT ? 'red' : percent >= WARNING_PERCENT ? 'yellow' : 'blue';

export function findWarnings(nodes: NodeCapacity[]): CapacityWarning[] {
  return nodes
    .flatMap((node) => {
      const check = (message: CapacityWarning['message'], resource: TextKey, used: number, total: number) => ({
        id: `${node.uuid}-${message}-${resource}`,
        message,
        node: node.name,
        resource,
        percent: percentOf(used, total),
      });
      const { usage } = node;

      return [
        ...(node.for_sale
          ? [
              check('capacityWarnSold', 'capacityMemory', node.memory_sold, node.memory),
              check('capacityWarnSold', 'capacityDisk', node.disk_sold, node.disk),
            ]
          : []),
        ...(usage
          ? [
              check('capacityWarnMachine', 'capacityMemory', usage.machine_memory, usage.machine_memory_total),
              check('capacityWarnMachine', 'capacityDisk', usage.machine_disk, usage.machine_disk_total),
            ]
          : []),
      ];
    })
    .filter(({ percent }) => percent >= WARNING_PERCENT);
}

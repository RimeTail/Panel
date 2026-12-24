import type { z } from 'zod';
import loadDirectory from '@/api/server/files/loadDirectory.ts';
import { serverDirectoryEntrySchema } from '@/lib/schemas/server/files.ts';

export async function listEntries(
  uuid: string,
  directory: string,
  limit = Number.POSITIVE_INFINITY,
): Promise<z.infer<typeof serverDirectoryEntrySchema>[]> {
  const found: z.infer<typeof serverDirectoryEntrySchema>[] = [];
  for (let page = 1; ; page++) {
    const { entries } = await loadDirectory(uuid, directory, page, 'name_asc');
    found.push(...entries.data);
    if (entries.data.length === 0 || page * entries.perPage >= entries.total || found.length >= limit) {
      return found;
    }
  }
}

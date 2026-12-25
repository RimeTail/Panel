import type { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { serverBackupSchema } from '@/lib/schemas/server/backups.ts';
import createBackup from '@/api/server/backups/createBackup.ts';
import deleteBackup from '@/api/server/backups/deleteBackup.ts';
import getBackup from '@/api/server/backups/getBackup.ts';
import getBackups from '@/api/server/backups/getBackups.ts';
import getBackupUsage from '@/api/server/backups/getBackupUsage.ts';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Text from '@/elements/typography/Text.tsx';
import { generateBackupName } from '@/lib/domain/server.ts';
import { queryKeys } from '@/lib/queryKeys.ts';
import { findExpendableBackup } from '@/pages/server/backups/useBackupCreateGate.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import { staticText, useText } from './text.ts';

type Backup = z.infer<typeof serverBackupSchema>;
type BackupPlan = { state: 'free' } | { state: 'replace'; backup: Backup } | { state: 'full' };

const NAME_PREFIX = 'Automatic backup ';
const PAGE_SIZE = 100;
const POLL_MS = 3_000;
const TIMEOUT_MS = 60 * 60_000;
const MAX_FAILED_CHECKS = 10;

const isReplaceable = (backup: Backup): boolean =>
  backup.kind === 'server' &&
  backup.name.startsWith(NAME_PREFIX) &&
  backup.completed !== null &&
  !backup.isLocked &&
  !backup.deletionStatus;

async function planBackup(uuid: string, limit: number, canDelete: boolean): Promise<BackupPlan> {
  if (limit <= 0) return { state: 'full' };
  const usage = await getBackupUsage(uuid);
  if (usage.server + usage.databaseInstance < limit) return { state: 'free' };

  const { data: backups } = await getBackups(uuid, 1, undefined, false, undefined, PAGE_SIZE);
  if (findExpendableBackup(backups)) return { state: 'free' };
  const [oldest] = canDelete
    ? backups.filter(isReplaceable).sort((first, second) => first.created.getTime() - second.created.getTime())
    : [];

  return oldest ? { state: 'replace', backup: oldest } : { state: 'full' };
}

async function waitForBackup(uuid: string, backupUuid: string): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  let failedChecks = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    try {
      const backup = await getBackup(uuid, backupUuid);
      failedChecks = 0;
      if (!backup.completed) continue;
      if (backup.isSuccessful) return;
    } catch (error) {
      failedChecks += 1;
      if (failedChecks >= MAX_FAILED_CHECKS) throw error;
      continue;
    }
    throw new Error(staticText('safetyBackupFailed'));
  }
  throw new Error(staticText('safetyBackupTimeout'));
}

export function useSafetyBackup(enabled: boolean) {
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const limit = useServerStore((state) => state.server.featureLimits.backups);
  const isPermitted = useServerCan(['backups.create', 'backups.read'], false);
  const canDelete = useServerCan('backups.delete');
  const [isWanted, setIsWanted] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const backupsKey = queryKeys.server(uuid).backups.all();
  const plan = useQuery({
    queryKey: [...backupsKey, 'rimetail-safety', limit, canDelete],
    queryFn: () => planBackup(uuid, limit, canDelete),
    enabled: enabled && isPermitted && !isRunning,
  });

  const run = async (): Promise<void> => {
    if (!isPermitted || !isWanted || plan.data?.state === 'full') return;

    setIsRunning(true);
    try {
      const current = await planBackup(uuid, limit, canDelete);
      if (current.state === 'full') throw new Error(staticText('safetyBackupFull'));
      if (current.state === 'replace') await deleteBackup(uuid, current.backup.uuid);
      const { uuid: backupUuid } = await createBackup(uuid, {
        name: `${NAME_PREFIX}${generateBackupName()}`,
        ignoredFiles: [],
      });
      await waitForBackup(uuid, backupUuid);
    } finally {
      setIsRunning(false);
      await queryClient.invalidateQueries({ queryKey: backupsKey });
    }
  };

  return { isPermitted, isWanted, setIsWanted, isRunning, plan: plan.data, run };
}

export function SafetyBackupChoice({ backup }: { backup: ReturnType<typeof useSafetyBackup> }) {
  const text = useText();
  const { isPermitted, isWanted, setIsWanted, isRunning, plan } = backup;

  if (isRunning) {
    return (
      <Text size='sm' mt='md' role='status'>
        {text('safetyBackupRunning')}
      </Text>
    );
  }
  if (!isPermitted || plan?.state === 'full') {
    return (
      <Text size='sm' c='yellow' mt='md'>
        {text(isPermitted ? 'safetyBackupFull' : 'safetyBackupNoPermission')}
      </Text>
    );
  }

  return (
    <Checkbox
      mt='md'
      label={text('safetyBackup')}
      description={
        plan?.state === 'replace' ? text('safetyBackupReplaces', { name: plan.backup.name }) : text('safetyBackupHint')
      }
      checked={isWanted}
      onChange={(event) => setIsWanted(event.currentTarget.checked)}
    />
  );
}

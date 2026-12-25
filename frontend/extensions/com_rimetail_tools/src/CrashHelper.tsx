import type { CrashDetailProps } from 'shared/src/registries/pages/server/console/crashes.ts';
import { faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useMutation } from '@tanstack/react-query';
import { useMemo } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Text from '@/elements/typography/Text.tsx';
import { analyseLog } from './consoleLog.ts';
import { explainCrash } from './crashCauses.ts';
import CrashCauses from './CrashCauses.tsx';
import { useText } from './text.ts';

function CrashAnalysis({ crash, log }: CrashDetailProps) {
  const text = useText();
  const causes = useMemo(() => explainCrash(log ?? '', crash.oomKilled), [log, crash.oomKilled]);
  const analysis = useMutation({ mutationFn: (content: string) => analyseLog(content.split('\n')) });

  return (
    <div className='flex flex-col gap-3 px-4 py-3 text-sm max-h-60 overflow-y-auto shrink-0'>
      {causes.length > 0 && <CrashCauses causes={causes} />}
      {!analysis.data ? (
        <div className='flex flex-wrap items-center gap-3'>
          <Button
            size='xs'
            variant='default'
            disabled={!log}
            loading={analysis.isPending}
            leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
            onClick={() => analysis.mutate(log ?? '')}
          >
            {text(causes.length > 0 ? 'findMore' : 'findCause')}
          </Button>
          <Text size='xs' c={analysis.isError ? 'red' : 'dimmed'}>
            {analysis.isError ? httpErrorToHuman(analysis.error) : text('findCauseHint')}
          </Text>
        </div>
      ) : analysis.data.length === 0 ? (
        <Text size='sm' c='dimmed'>
          {text('noCause')}
        </Text>
      ) : (
        <ul className='flex flex-col gap-2 m-0 p-0 list-none'>
          {analysis.data.map((problem) => (
            <li key={problem.message}>
              <Text size='sm' fw={600}>
                {problem.message}
              </Text>
              {problem.solutions.map((solution) => (
                <Text key={solution} size='sm'>
                  {solution}
                </Text>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function CrashHelper(props: CrashDetailProps) {
  return <CrashAnalysis key={props.crash.id} {...props} />;
}

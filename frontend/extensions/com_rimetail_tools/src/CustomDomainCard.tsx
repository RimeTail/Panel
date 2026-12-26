import { faArrowUpRightFromSquare, faCircleCheck, faCircleXmark, faCopy } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Card from '@/elements/data-display/Card.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { handleCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import {
  type DomainTest,
  joinName,
  type JoinTarget,
  parseDomain,
  parsePrefix,
  recordName,
  testDomain,
} from './customDomain.ts';
import { type TextKey, useText } from './text.ts';

const GUIDE_URL = 'https://rimetail.com/help/domain/';
const EXAMPLE_DOMAIN = 'example.com';

function RecordRow({ label, value }: { label: TextKey; value: string }) {
  const text = useText();
  const { addToast } = useToast();

  return (
    <div className='flex items-center justify-between gap-3 py-2'>
      <div className='min-w-0'>
        <dt>
          <Text size='xs' c='dimmed'>
            {text(label)}
          </Text>
        </dt>
        <dd>
          <Text fw={600} className='break-all'>
            {value}
          </Text>
        </dd>
      </div>
      <Button
        size='xs'
        variant='default'
        className='shrink-0'
        aria-label={text('domainCopy', { name: text(label) })}
        leftSection={<FontAwesomeIcon icon={faCopy} />}
        onClick={handleCopyToClipboard(value, addToast)}
      >
        {text('copy')}
      </Button>
    </div>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className='flex flex-col items-start gap-3'>
      <Text fw={600}>
        {number}. {title}
      </Text>
      {children}
    </li>
  );
}

function TestRow({ isOk, title, help }: { isOk: boolean; title: string; help?: string }) {
  const text = useText();

  return (
    <li className='flex items-start gap-3'>
      <Text c={isOk ? 'green' : 'red'}>
        <FontAwesomeIcon
          icon={isOk ? faCircleCheck : faCircleXmark}
          title={text(isOk ? 'domainPassed' : 'domainFailed')}
        />
      </Text>
      <div className='min-w-0'>
        <Text className='break-words'>{title}</Text>
        {!isOk && help && (
          <Text size='sm' c='dimmed' className='break-words'>
            {help}
          </Text>
        )}
      </div>
    </li>
  );
}

function TestResult({
  test,
  domain,
  address,
  target,
}: {
  test: DomainTest;
  domain: string;
  address: string;
  target: JoinTarget;
}) {
  const text = useText();
  const isRunning = useServerStore((state) => state.state === 'running');
  const hasRecord = test.records.length > 0;
  const hasHost = test.records.every(({ host }) => host === target.host);
  const hasPort = test.records.every(({ port }) => port === target.port);
  const list = (values: (string | number)[]) => [...new Set(values)].join(', ');

  return (
    <div className='flex flex-col gap-3'>
      <ul className='flex flex-col gap-3'>
        <TestRow
          isOk={test.hasDomain}
          title={text(test.hasDomain ? 'domainExists' : 'domainUnknown', { domain })}
          help={text('domainUnknownHelp')}
        />
        {test.hasDomain && (
          <TestRow
            isOk={hasRecord}
            title={text(hasRecord ? 'domainRecordFound' : 'domainRecordMissing')}
            help={text(test.isDoubled ? 'domainDoubled' : 'domainMissing', { domain })}
          />
        )}
        {hasRecord && (
          <>
            <TestRow
              isOk={hasHost}
              title={text(hasHost ? 'domainHostRight' : 'domainHostWrong')}
              help={text('domainDifferent', { found: list(test.records.map(({ host }) => host)), target: target.host })}
            />
            <TestRow
              isOk={hasPort}
              title={text(hasPort ? 'domainPortRight' : 'domainPortWrong')}
              help={text('domainDifferent', {
                found: list(test.records.map(({ port }) => port)),
                target: String(target.port),
              })}
            />
            <TestRow
              isOk={isRunning}
              title={text(isRunning ? 'domainServerOn' : 'domainServerOff')}
              help={text('domainServerHelp')}
            />
          </>
        )}
      </ul>
      {test.hasDomain && hasRecord && hasHost && hasPort && (
        <Text fw={600}>{text(isRunning ? 'domainCorrect' : 'domainLinked', { address })}</Text>
      )}
    </div>
  );
}

export default function CustomDomainCard({ target }: { target: JoinTarget }) {
  const text = useText();
  const [domainInput, setDomainInput] = useState('');
  const [prefixInput, setPrefixInput] = useState('play');
  const [isDomainTouched, setDomainTouched] = useState(false);

  const domain = parseDomain(domainInput);
  const prefix = parsePrefix(prefixInput);
  const address = domain && prefix !== null ? joinName(prefix, domain) : null;
  const check = useMutation({
    mutationFn: (name: { prefix: string; domain: string }) => testDomain(name.prefix, name.domain),
  });

  return (
    <Card p='md'>
      <div className='flex flex-col gap-4'>
        <div>
          <Text fw={600}>{text('domainTitle')}</Text>
          <Text size='sm' c='dimmed'>
            {text('domainHint')}
          </Text>
        </div>

        <ol className='flex flex-col gap-6'>
          <Step number={1} title={text('domainStepName')}>
            <div className='grid w-full max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2'>
              <TextInput
                label={text('domainPrefix')}
                description={text('domainPrefixHint')}
                value={prefixInput}
                maxLength={63}
                autoComplete='off'
                autoCapitalize='none'
                spellCheck={false}
                error={prefix === null ? text('domainPrefixInvalid') : undefined}
                onChange={(event) => {
                  setPrefixInput(event.currentTarget.value);
                  check.reset();
                }}
              />
              <TextInput
                label={text('domainName')}
                description={text('domainNameHint')}
                placeholder={EXAMPLE_DOMAIN}
                value={domainInput}
                maxLength={253}
                inputMode='url'
                autoComplete='off'
                autoCapitalize='none'
                spellCheck={false}
                error={isDomainTouched && domainInput && !domain ? text('domainNameInvalid') : undefined}
                onBlur={() => setDomainTouched(domainInput !== '')}
                onChange={(event) => {
                  setDomainInput(event.currentTarget.value);
                  check.reset();
                }}
              />
            </div>
            {address && <Text size='sm'>{text('addressPreview', { address })}</Text>}
          </Step>

          <Step number={2} title={text('domainStepRecord')}>
            <Text size='sm' c='dimmed'>
              {text('domainRecordHint')}
            </Text>
            <dl className='w-full max-w-2xl divide-y divide-(--mantine-color-default-border)'>
              <RecordRow label='domainFieldName' value={recordName(prefix ?? '')} />
              <RecordRow label='domainFieldPriority' value='0' />
              <RecordRow label='domainFieldWeight' value='0' />
              <RecordRow label='domainFieldPort' value={String(target.port)} />
              <RecordRow label='domainFieldTarget' value={target.host} />
            </dl>
            <Text size='sm' c='dimmed'>
              {text('domainSplitHint', { name: prefix || '@' })}
            </Text>
          </Step>

          <Step number={3} title={text('domainStepCheck')}>
            <Button
              disabled={!address}
              loading={check.isPending}
              onClick={() => {
                if (domain && prefix !== null) check.mutate({ prefix, domain });
              }}
            >
              {text('domainCheck')}
            </Button>
            <div role='status' className='w-full max-w-2xl'>
              {check.isError && (
                <Text size='sm' c='red'>
                  {httpErrorToHuman(check.error)}
                </Text>
              )}
              {check.data && domain && address && (
                <TestResult test={check.data} domain={domain} address={address} target={target} />
              )}
            </div>
          </Step>
        </ol>

        <Text size='sm' c='dimmed'>
          {text('domainNotes')}{' '}
          <Anchor href={GUIDE_URL} target='_blank' rel='noreferrer' size='sm'>
            {text('domainGuide')} <FontAwesomeIcon icon={faArrowUpRightFromSquare} size='xs' />
          </Anchor>
        </Text>
      </div>
    </Card>
  );
}

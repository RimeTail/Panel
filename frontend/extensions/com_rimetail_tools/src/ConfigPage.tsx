import { faSliders } from '@fortawesome/free-solid-svg-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import ServerContentContainer from '@/elements/containers/ServerContentContainer.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import NumberInput from '@/elements/input/NumberInput.tsx';
import Select from '@/elements/input/Select.tsx';
import Switch from '@/elements/input/Switch.tsx';
import Group from '@/elements/layout/Group.tsx';
import Tabs from '@/elements/layout/Tabs.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { type ConfigFile, type ConfigValues, isUsable, readConfig, saveConfig } from './configFiles.ts';
import { type ConfigFileDefinition, type ConfigFileId, type ConfigOption, configFiles } from './configOptions.ts';
import { hasWorlds } from './software.ts';
import { useText } from './text.ts';

type Drafts = Partial<Record<ConfigFileId, ConfigValues>>;

function OptionInput({
  option,
  label,
  value,
  disabled,
  onChange,
}: {
  option: ConfigOption;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const text = useText();
  if (option.kind === 'switch') {
    return (
      <Switch
        aria-label={label}
        checked={value === 'true'}
        disabled={disabled}
        onChange={(event) => onChange(String(event.currentTarget.checked))}
      />
    );
  }
  if (option.kind === 'select') {
    return (
      <Select
        aria-label={label}
        className='w-40'
        data={option.choices}
        value={value}
        disabled={disabled}
        onChange={(choice) => choice && onChange(choice)}
      />
    );
  }

  return (
    <NumberInput
      aria-label={label}
      className='w-40'
      value={value}
      min={option.min}
      max={option.max}
      clampBehavior='none'
      disabled={disabled}
      error={isUsable(option, value) ? undefined : text('configRange', { min: option.min, max: option.max })}
      onChange={(entered) => onChange(String(entered))}
    />
  );
}

function OptionList({
  definition,
  file,
  draft,
  disabled,
  onChange,
}: {
  definition: ConfigFileDefinition;
  file: ConfigFile;
  draft: ConfigValues;
  disabled: boolean;
  onChange: (key: string, value: string) => void;
}) {
  const text = useText();
  const { language } = useTranslations();
  const locale = language === 'sv' ? 'sv' : 'en';

  return (
    <div className='flex flex-col divide-y divide-(--mantine-color-default-border)'>
      {definition.options
        .filter(({ key }) => key in file.values)
        .map((option) => (
          <div key={option.key} className='flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between'>
            <div className='min-w-0 max-w-xl'>
              <Group gap='xs'>
                <Text fw={600}>{option.label[locale]}</Text>
                {option.isRisky && <Badge color='yellow'>{text('configRisky')}</Badge>}
              </Group>
              <Text size='sm' c='dimmed'>
                {option.hint[locale]}
              </Text>
            </div>
            <OptionInput
              option={option}
              label={option.label[locale]}
              value={draft[option.key] ?? file.values[option.key]}
              disabled={disabled}
              onChange={(value) => onChange(option.key, value)}
            />
          </div>
        ))}
    </div>
  );
}

function ConfigCard() {
  const text = useText();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  const canEdit = useServerCan(['files.read-content', 'files.create', 'files.update'], false);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [saving, setSaving] = useState(false);

  const queryKey = ['rimetail', 'config', uuid];
  const config = useQuery({ queryKey, queryFn: () => readConfig(uuid), refetchOnWindowFocus: false });

  if (config.isPending) return <Spinner.Centered />;
  if (config.isError) {
    return <ErrorState error={httpErrorToHuman(config.error)} onRetry={() => void config.refetch()} />;
  }
  if (config.data.length === 0) {
    return <EmptyState icon={faSliders} title={text('configNone')} description={text('configNoneHint')} />;
  }

  const definitions = configFiles.flatMap((definition) => {
    const file = config.data.find(({ id }) => id === definition.id);

    return file ? [{ definition, file }] : [];
  });
  const count = Object.values(drafts).reduce((total, draft) => total + Object.keys(draft).length, 0);
  const isValid = definitions.every(({ definition, file }) =>
    definition.options.every((option) => {
      const value = drafts[file.id]?.[option.key];

      return value === undefined || isUsable(option, value);
    }),
  );

  const change = (file: ConfigFile, key: string, value: string) =>
    setDrafts((previous) => {
      const { [key]: _replaced, ...rest } = previous[file.id] ?? {};

      return { ...previous, [file.id]: value === file.values[key] ? rest : { ...rest, [key]: value } };
    });

  const save = async () => {
    setSaving(true);
    try {
      for (const { file } of definitions) {
        const changes = drafts[file.id];
        if (!changes || Object.keys(changes).length === 0) continue;
        await saveConfig(uuid, file.id, changes);
        setDrafts((previous) => ({ ...previous, [file.id]: {} }));
      }
      addToast(text('configSaved'), 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ['rimetail', 'customization', uuid] }),
      ]);
      setSaving(false);
    }
  };

  return (
    <Card p='lg'>
      <Text size='sm' c='dimmed' mb='md'>
        {text('configIntro')}
      </Text>
      <Tabs defaultValue={definitions[0].file.id} keepMounted={false}>
        <Tabs.List>
          {definitions.map(({ definition }) => (
            <Tabs.Tab key={definition.id} value={definition.id}>
              {definition.name}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {definitions.map(({ definition, file }) => (
          <Tabs.Panel key={file.id} value={file.id}>
            <OptionList
              definition={definition}
              file={file}
              draft={drafts[file.id] ?? {}}
              disabled={!canEdit || saving}
              onChange={(key, value) => change(file, key, value)}
            />
          </Tabs.Panel>
        ))}
      </Tabs>
      <Group gap='xs' mt='md'>
        <Button disabled={!canEdit || count === 0 || !isValid} loading={saving} onClick={save}>
          {text('save')}
        </Button>
        <Button variant='default' disabled={count === 0 || saving} onClick={() => setDrafts({})}>
          {text('discard')}
        </Button>
        {count > 0 && (
          <Text size='sm' c='dimmed'>
            {text('configChanges', { count })}
          </Text>
        )}
      </Group>
    </Card>
  );
}

export default function ConfigPage() {
  const text = useText();
  const eggName = useServerStore((state) => state.server.egg.name);
  const canRead = useServerCan(['files.read', 'files.read-content'], false);

  return (
    <ServerContentContainer title={text('config')}>
      {canRead && hasWorlds(eggName) ? (
        <ConfigCard />
      ) : (
        <EmptyState icon={faSliders} title={text('unsupported')} description={text('unsupportedPageHint')} />
      )}
    </ServerContentContainer>
  );
}

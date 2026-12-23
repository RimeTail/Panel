import type { ReactNode } from 'react';
import { faCube } from '@fortawesome/free-solid-svg-icons';
import { UnstyledButton } from '@mantine/core';
import classNames from 'classnames';
import Icon from '@/elements/data-display/Icon.tsx';
import Text from '@/elements/typography/Text.tsx';
import { needsLightBackground } from './logos.ts';

export function Logo({ source, size }: { source: string | null; size: number }) {
  return (
    <span
      className='flex shrink-0 items-center justify-center overflow-hidden rounded-md'
      style={{ width: size, height: size }}
    >
      {source ? (
        <img
          src={source}
          alt=''
          width={size}
          height={size}
          className={classNames(
            'h-full w-full object-contain',
            needsLightBackground(source) && 'rounded-md bg-white p-1',
          )}
        />
      ) : (
        <Icon icon={faCube} size='lg' />
      )}
    </span>
  );
}

interface Props {
  logo: string | null;
  title: string;
  description?: string;
  badge?: ReactNode;
  selected: boolean;
  compact?: boolean;
  onSelect: () => void;
}

export default function ChoiceCard({ logo, title, description, badge, selected, compact = false, onSelect }: Props) {
  return (
    <UnstyledButton
      aria-pressed={selected}
      onClick={onSelect}
      className={classNames(
        'flex! w-full items-center rounded-md! border! text-left transition-colors',
        compact ? 'gap-2 p-2!' : 'gap-4 p-4!',
        selected
          ? 'border-(--mantine-primary-color-filled)! bg-(--mantine-primary-color-light)!'
          : 'border-(--mantine-color-default-border)! bg-(--mantine-color-default)! hover:bg-(--mantine-color-default-hover)!',
      )}
    >
      <Logo source={logo} size={compact ? 28 : 48} />
      <span className='min-w-0 flex-1'>
        <span className='flex flex-wrap items-center gap-2'>
          <Text component='span' fw={600} size={compact ? 'sm' : 'md'}>
            {title}
          </Text>
          {badge}
        </span>
        {description && (
          <Text component='span' size='sm' c='dimmed' className='block'>
            {description}
          </Text>
        )}
      </span>
    </UnstyledButton>
  );
}

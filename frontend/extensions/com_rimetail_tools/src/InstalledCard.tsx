import type { ReactNode } from 'react';
import Card from '@/elements/data-display/Card.tsx';
import Group from '@/elements/layout/Group.tsx';
import Text from '@/elements/typography/Text.tsx';
import { Logo } from './ChoiceCard.tsx';

interface Props {
  logo: string | null;
  label: string;
  title: string;
  badges?: ReactNode;
  details?: ReactNode;
  actions?: ReactNode;
  accent?: string;
}

export default function InstalledCard({ logo, label, title, badges, details, actions, accent }: Props) {
  return (
    <Card p='md'>
      <Group justify='space-between'>
        <Group gap='md' wrap='nowrap' className='min-w-0'>
          {accent && <span className='h-12 w-1 shrink-0 rounded-full' style={{ backgroundColor: accent }} />}
          <Logo source={logo} size={48} />
          <div className='min-w-0'>
            <Text size='sm' c='dimmed'>
              {label}
            </Text>
            <Group gap='xs'>
              <Text fw={600} size='lg' className='break-all'>
                {title}
              </Text>
              {badges}
            </Group>
            {details && (
              <Text size='sm' c='dimmed'>
                {details}
              </Text>
            )}
          </div>
        </Group>
        {actions && <Group gap='xs'>{actions}</Group>}
      </Group>
    </Card>
  );
}

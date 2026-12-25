import Text from '@/elements/typography/Text.tsx';
import type { CrashCause } from './crashCauses.ts';
import { useText } from './text.ts';

export default function CrashCauses({ causes }: { causes: CrashCause[] }) {
  const text = useText();

  return (
    <ul className='flex flex-col gap-2 m-0 p-0 list-none'>
      {causes.map(({ key, values }) => (
        <li key={`${key}-${values.name ?? ''}`}>
          <Text size='sm' className='wrap-anywhere'>
            {text(key, values)}
          </Text>
        </li>
      ))}
    </ul>
  );
}

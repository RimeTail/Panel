import Alert from '@/elements/feedback/Alert.tsx';
import Text from '@/elements/typography/Text.tsx';
import { findWarnings, levelColor, useCapacity } from './capacity.ts';
import { useText } from './text.ts';

export default function CapacityWarning() {
  const text = useText();
  const { data } = useCapacity();
  const warnings = findWarnings(data ?? []);
  if (warnings.length === 0) return null;

  return (
    <Alert
      mb='md'
      color={levelColor(Math.max(...warnings.map(({ percent }) => percent)))}
      title={text('capacityWarning')}
    >
      {warnings.map(({ id, message, node, percent, resource }) => (
        <Text key={id} size='sm'>
          {text(message, { node, percent, resource: text(resource).toLowerCase() })}
        </Text>
      ))}
    </Alert>
  );
}

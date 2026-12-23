import {
  faBold,
  faEraser,
  faItalic,
  faShuffle,
  faStar,
  faStrikethrough,
  faUnderline,
  type IconDefinition,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import TextArea from '@/elements/input/TextArea.tsx';
import Popover from '@/elements/overlays/Popover.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import {
  clearStyle,
  insertText,
  MAX_MOTD_LINES,
  type MotdEdit,
  type MotdFormat,
  motdColors,
  motdSymbols,
  normalizeMotd,
  setColor,
  toggleFormat,
} from './motd.ts';
import { type TextKey, useText } from './text.ts';

const formats: { format: MotdFormat; label: TextKey; icon: IconDefinition }[] = [
  { format: 'l', label: 'motdBold', icon: faBold },
  { format: 'o', label: 'motdItalic', icon: faItalic },
  { format: 'n', label: 'motdUnderline', icon: faUnderline },
  { format: 'm', label: 'motdStrike', icon: faStrikethrough },
  { format: 'k', label: 'motdScrambled', icon: faShuffle },
];

export default function MotdEditor({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const text = useText();
  const field = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const [pickingSymbol, setPickingSymbol] = useState(false);

  useLayoutEffect(() => {
    if (!pendingSelection.current || !field.current) return;
    field.current.focus();
    field.current.setSelectionRange(...pendingSelection.current);
    pendingSelection.current = null;
  });

  const edit = (change: (value: string, start: number, end: number) => MotdEdit) => {
    const { selectionStart, selectionEnd } = field.current ?? {
      selectionStart: value.length,
      selectionEnd: value.length,
    };
    const result = change(value, selectionStart, selectionEnd);
    pendingSelection.current = [result.start, result.end];
    onChange(result.value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && value.split('\n').length >= MAX_MOTD_LINES) event.preventDefault();
  };

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-(--mantine-color-default-border) p-2'>
        <div className='grid grid-cols-8 gap-1'>
          {motdColors.map(({ code, name, hex }) => (
            <Tooltip key={code} label={`${name} (&${code})`} unwrapped>
              <button
                type='button'
                aria-label={name}
                disabled={disabled}
                className='size-5 cursor-pointer rounded-sm border border-white/20 hover:scale-110 focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50'
                style={{ backgroundColor: hex }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => edit((...selection) => setColor(...selection, code))}
              />
            </Tooltip>
          ))}
        </div>
        <div className='flex flex-wrap gap-1'>
          {formats.map(({ format, label, icon }) => (
            <Tooltip key={format} label={`${text(label)} (&${format})`} unwrapped>
              <ActionIcon
                variant='subtle'
                color='gray'
                aria-label={text(label)}
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => edit((...selection) => toggleFormat(...selection, format))}
              >
                <FontAwesomeIcon icon={icon} />
              </ActionIcon>
            </Tooltip>
          ))}
          <Tooltip label={text('motdClear')} unwrapped>
            <ActionIcon
              variant='subtle'
              color='gray'
              aria-label={text('motdClear')}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => edit(clearStyle)}
            >
              <FontAwesomeIcon icon={faEraser} />
            </ActionIcon>
          </Tooltip>
          <Popover opened={pickingSymbol} onChange={setPickingSymbol} position='bottom' withArrow shadow='md'>
            <Popover.Target>
              <ActionIcon
                variant='subtle'
                color='gray'
                aria-label={text('motdSymbol')}
                title={text('motdSymbol')}
                disabled={disabled}
                onClick={() => setPickingSymbol((open) => !open)}
              >
                <FontAwesomeIcon icon={faStar} />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown p='xs'>
              <div className='grid max-h-64 grid-cols-8 gap-1 overflow-y-auto'>
                {motdSymbols.map((symbol) => (
                  <button
                    key={symbol}
                    type='button'
                    className='size-8 cursor-pointer rounded-sm text-lg leading-none hover:bg-(--mantine-color-default-hover) focus-visible:outline-2'
                    onClick={() => {
                      edit((...selection) => insertText(...selection, symbol));
                      setPickingSymbol(false);
                    }}
                  >
                    {symbol}
                  </button>
                ))}
              </div>
            </Popover.Dropdown>
          </Popover>
        </div>
      </div>
      <TextArea
        ref={field}
        aria-label='MOTD'
        placeholder=''
        value={value}
        disabled={disabled}
        rows={MAX_MOTD_LINES}
        spellCheck={false}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
        onKeyDown={onKeyDown}
        onChange={(event) => onChange(normalizeMotd(event.currentTarget.value))}
      />
    </div>
  );
}

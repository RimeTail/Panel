import { faCube, faSignal } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useReducedMotion } from '@mantine/hooks';
import { type CSSProperties, useEffect, useState } from 'react';
import { colorOf, type MotdCharacter, motdLines } from './motd.ts';
import './minecraftFont.css';

const SCRAMBLED = 'ABCDEFGHJKLMNOPQRSTUVWXYZabcdeghjmnopqrsuvwxyz0123456789';
const SCRAMBLE_INTERVAL_MS = 80;

const scramble = (): string => SCRAMBLED[Math.floor(Math.random() * SCRAMBLED.length)];

function ScrambledCharacter() {
  const reducedMotion = useReducedMotion();
  const [character, setCharacter] = useState(scramble);

  useEffect(() => {
    if (reducedMotion) return;
    const timer = setInterval(() => setCharacter(scramble()), SCRAMBLE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [reducedMotion]);

  return <span className='inline-block w-[0.6em] text-center'>{character}</span>;
}

function styleOf(entry: MotdCharacter): CSSProperties {
  const color = colorOf(entry);
  const lines = [entry.formats.includes('n') && 'underline', entry.formats.includes('m') && 'line-through'];

  return {
    color,
    fontWeight: entry.formats.includes('l') ? 700 : 400,
    fontStyle: entry.formats.includes('o') ? 'italic' : 'normal',
    textDecorationLine: lines.filter(Boolean).join(' ') || 'none',
    textShadow: `2px 2px 0 color-mix(in srgb, ${color} 25%, black)`,
  };
}

export default function MotdPreview({ name, motd, icon }: { name: string; motd: string; icon: string | null }) {
  return (
    <div
      className='flex justify-center overflow-hidden rounded-md p-3'
      style={{ background: 'repeating-conic-gradient(#1d150f 0 25%, #221912 0 50%) 0 0 / 16px 16px' }}
    >
      <div
        className='flex w-full max-w-xl gap-2 border-2 border-[#808080] bg-black p-1 text-base leading-[1.35]'
        style={{ fontFamily: "'Minecraft Preview', monospace" }}
      >
        {icon ? (
          <img src={icon} alt='' className='size-16 shrink-0' style={{ imageRendering: 'pixelated' }} />
        ) : (
          <span className='flex size-16 shrink-0 items-center justify-center bg-[#222] text-[#777]'>
            <FontAwesomeIcon icon={faCube} size='2x' />
          </span>
        )}
        <div className='min-w-0 flex-1'>
          <div className='flex items-center justify-between gap-2 text-white'>
            <span className='truncate'>{name}</span>
            <FontAwesomeIcon icon={faSignal} className='shrink-0 text-[#00ff21]' />
          </div>
          {motdLines(motd).map((line, lineIndex) => (
            <div key={lineIndex} className='min-h-[1.35em] overflow-hidden whitespace-pre'>
              {line.map((entry, index) => (
                <span key={index} style={styleOf(entry)}>
                  {entry.formats.includes('k') && entry.character !== ' ' ? <ScrambledCharacter /> : entry.character}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

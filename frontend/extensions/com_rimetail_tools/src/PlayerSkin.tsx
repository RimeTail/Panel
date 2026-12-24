import { Avatar } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { fetchProfile, type Player } from './players.ts';

type Rectangle = [number, number, number, number];
interface Piece {
  from: Rectangle;
  to: [number, number];
}

const headPieces = (legacy: boolean): Piece[] => [
  { from: [8, 8, 8, 8], to: [0, 0] },
  ...(legacy ? [] : [{ from: [40, 8, 8, 8], to: [0, 0] } satisfies Piece]),
];

function bodyPieces(slim: boolean, legacy: boolean): Piece[] {
  const arm = slim ? 3 : 4;
  const base: Piece[] = [
    { from: [20, 20, 8, 12], to: [4, 8] },
    { from: [44, 20, arm, 12], to: [4 - arm, 8] },
    { from: legacy ? [44, 20, arm, 12] : [36, 52, arm, 12], to: [12, 8] },
    { from: [4, 20, 4, 12], to: [4, 20] },
    { from: legacy ? [4, 20, 4, 12] : [20, 52, 4, 12], to: [8, 20] },
  ];
  const outer: Piece[] = legacy
    ? []
    : [
        { from: [20, 36, 8, 12], to: [4, 8] },
        { from: [44, 36, arm, 12], to: [4 - arm, 8] },
        { from: [52, 52, arm, 12], to: [12, 8] },
        { from: [4, 36, 4, 12], to: [4, 20] },
        { from: [4, 52, 4, 12], to: [8, 20] },
      ];

  return [...base, ...outer, ...headPieces(legacy).map(({ from }): Piece => ({ from, to: [4, 0] }))];
}

const usesOfflineIds = (player: Player): boolean => player.uuid[14] !== '4';

export const useProfile = (server: string, player: Player) =>
  useQuery({
    queryKey: ['rimetail', 'player', usesOfflineIds(player) ? player.name.toLowerCase() : player.uuid],
    queryFn: () => fetchProfile(server, usesOfflineIds(player) ? player.name : player.uuid),
    enabled: !usesOfflineIds(player) || /^\w{1,16}$/.test(player.name),
    staleTime: 3_600_000,
    retry: false,
  });

interface Props {
  server: string;
  player: Player;
  part: 'head' | 'body';
  size: number;
}

export default function PlayerSkin({ server, player, part, size }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const profile = useProfile(server, player);
  const [drawn, setDrawn] = useState(false);
  const skin = profile.data?.skin;
  const slim = profile.data?.slim ?? false;
  const [width, height] = part === 'head' ? [8, 8] : [16, 32];

  useEffect(() => {
    setDrawn(false);
    if (!skin) return;

    const image = new Image();
    image.onload = () => {
      const context = canvas.current?.getContext('2d');
      if (!context) return;
      const scale = image.naturalWidth / 64;
      const legacy = image.naturalHeight < image.naturalWidth;
      context.imageSmoothingEnabled = false;
      context.clearRect(0, 0, width, height);
      for (const { from, to } of part === 'head' ? headPieces(legacy) : bodyPieces(slim, legacy)) {
        const [x, y, pieceWidth, pieceHeight] = from;
        context.drawImage(
          image,
          x * scale,
          y * scale,
          pieceWidth * scale,
          pieceHeight * scale,
          ...to,
          pieceWidth,
          pieceHeight,
        );
      }
      setDrawn(true);
    };
    image.src = skin;

    return () => {
      image.onload = null;
    };
  }, [skin, slim, part, width, height]);

  return (
    <span className='relative inline-flex shrink-0 items-center justify-center' style={{ width: size }}>
      {!drawn && <Avatar name={player.name} color='initials' radius='md' size={Math.min(size, 64)} alt='' />}
      <canvas
        ref={canvas}
        width={width}
        height={height}
        aria-hidden
        className={part === 'head' ? 'rounded-md' : undefined}
        style={{
          display: drawn ? 'block' : 'none',
          width: size,
          height: (size * height) / width,
          imageRendering: 'pixelated',
        }}
      />
    </span>
  );
}

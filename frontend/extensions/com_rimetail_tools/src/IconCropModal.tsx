import { faMagnifyingGlassMinus, faMagnifyingGlassPlus } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Slider } from '@mantine/core';
import { type KeyboardEvent, type PointerEvent, useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useToast } from '@/providers/ToastProvider.tsx';
import { ICON_SIZE } from './customization.ts';
import { useText } from './text.ts';

const CROP_SIZE = 256;
const MAX_ZOOM = 8;
const KEY_STEP = 8;
const WHEEL_SPEED = 0.002;

interface Position {
  x: number;
  y: number;
}

const arrowKeys: Record<string, Position> = {
  ArrowLeft: { x: KEY_STEP, y: 0 },
  ArrowRight: { x: -KEY_STEP, y: 0 },
  ArrowUp: { x: 0, y: KEY_STEP },
  ArrowDown: { x: 0, y: -KEY_STEP },
};

const clamp = (value: number, limit: number): number => Math.min(Math.max(value, -limit), limit);

export default function IconCropModal({
  image,
  onSave,
  onClose,
}: {
  image: HTMLImageElement;
  onSave: (icon: Blob) => Promise<void>;
  onClose: () => void;
}) {
  const text = useText();
  const { addToast } = useToast();
  const [preview, setPreview] = useState<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Position>({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);

  const baseScale = CROP_SIZE / Math.min(image.naturalWidth, image.naturalHeight);
  const scale = baseScale * zoom;
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const pixelated = Math.min(image.naturalWidth, image.naturalHeight) <= ICON_SIZE;
  const x = clamp(offset.x, (width - CROP_SIZE) / 2);
  const y = clamp(offset.y, (height - CROP_SIZE) / 2);

  useEffect(() => {
    const context = preview?.getContext('2d');
    if (!context) return;
    const visible = CROP_SIZE / scale;
    context.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    context.imageSmoothingEnabled = !pixelated;
    context.imageSmoothingQuality = 'high';
    context.drawImage(
      image,
      ((width - CROP_SIZE) / 2 - x) / scale,
      ((height - CROP_SIZE) / 2 - y) / scale,
      visible,
      visible,
      0,
      0,
      ICON_SIZE,
      ICON_SIZE,
    );
  }, [preview, image, scale, width, height, x, y, pixelated]);

  const changeZoom = (value: number) => {
    const next = Math.min(Math.max(value, 1), MAX_ZOOM);
    setOffset({ x: (x * next) / zoom, y: (y * next) / zoom });
    setZoom(next);
  };

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    setOffset({ x: x + event.movementX, y: y + event.movementY });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = arrowKeys[event.key];
    if (!step) return;
    event.preventDefault();
    setOffset({ x: x + step.x, y: y + step.y });
  };

  const save = async () => {
    setSaving(true);
    try {
      const icon = await new Promise<Blob | null>((resolve) =>
        preview ? preview.toBlob(resolve, 'image/png') : resolve(null),
      );
      if (!icon) throw new Error(text('iconUnreadable'));
      await onSave(icon);
      onClose();
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
      setSaving(false);
    }
  };

  return (
    <Modal title={text('iconCrop')} size='lg' opened onClose={onClose} closeOnClickOutside={false}>
      <div
        role='application'
        aria-label={text('iconMove')}
        tabIndex={0}
        className='relative cursor-move touch-none overflow-hidden rounded-md bg-black select-none focus-visible:outline-2'
        style={{ height: CROP_SIZE }}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={drag}
        onKeyDown={onKeyDown}
        onWheel={(event) => changeZoom(zoom * (1 - event.deltaY * WHEEL_SPEED))}
      >
        <img
          src={image.src}
          alt=''
          draggable={false}
          className='absolute max-w-none'
          style={{
            width,
            height,
            left: `calc(50% - ${width / 2 - x}px)`,
            top: CROP_SIZE / 2 - height / 2 + y,
            imageRendering: pixelated ? 'pixelated' : 'auto',
          }}
        />
        <div
          className='pointer-events-none absolute top-0 left-1/2 grid -translate-x-1/2 grid-cols-3 grid-rows-3 outline outline-white/70'
          style={{ width: CROP_SIZE, height: CROP_SIZE, boxShadow: '0 0 0 9999px rgb(0 0 0 / 60%)' }}
        >
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index} className='border border-white/20' />
          ))}
        </div>
      </div>
      <div className='mt-4 flex items-end gap-6'>
        <div className='min-w-0 flex-1'>
          <Text size='sm' mb={4}>
            {text('iconZoom')}
          </Text>
          <div className='flex items-center gap-3'>
            <FontAwesomeIcon icon={faMagnifyingGlassMinus} />
            <Slider
              className='flex-1'
              aria-label={text('iconZoom')}
              min={1}
              max={MAX_ZOOM}
              step={0.05}
              label={null}
              value={zoom}
              onChange={changeZoom}
            />
            <FontAwesomeIcon icon={faMagnifyingGlassPlus} />
          </div>
        </div>
        <div className='text-center'>
          <Text size='xs' mb={4}>
            {text('iconPreview')}
          </Text>
          <canvas
            ref={setPreview}
            width={ICON_SIZE}
            height={ICON_SIZE}
            className='size-16 rounded-sm'
            style={{ imageRendering: 'pixelated' }}
          />
        </div>
      </div>
      <ModalFooter>
        <Button loading={saving} onClick={save}>
          {text('save')}
        </Button>
        <Button variant='default' disabled={saving} onClick={onClose}>
          {text('close')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

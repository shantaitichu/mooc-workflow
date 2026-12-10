import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MediaInfo } from '../shared/types';
import { driverAperture, fitPresenter, type MotionPlacement } from '../shared/presenter-frame';
import { SyncedVideo } from './SyncedVideo';

type Dimensions = Pick<MediaInfo, 'width' | 'height'>;

// Older portable projects can contain a working transparent idle video without its stored dimensions.
export function useIdleDimensions(src: string | undefined, info?: MediaInfo): Dimensions | undefined {
  const [read, setRead] = useState<{ src: string; width: number; height: number }>();
  useEffect(() => {
    if (!src || (info?.width && info.height)) return;
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => setRead({ src, width: video.videoWidth, height: video.videoHeight });
    video.src = src;
    return () => {
      video.onloadedmetadata = null;
      video.removeAttribute('src');
      video.load();
    };
  }, [src, info?.width, info?.height]);
  return info?.width && info.height ? info : read?.src === src ? read : undefined;
}

export function PresenterVideo({
  box,
  src,
  info,
  driverReference,
  localCanvas,
  placement,
  decodeKey,
  onDecoded,
  time,
  playing,
}: {
  box: { x: number; y: number; w: number; h: number };
  src: string;
  info?: MediaInfo;
  driverReference?: Dimensions;
  localCanvas?: Dimensions;
  placement?: MotionPlacement | null;
  decodeKey?: string;
  onDecoded?: (key: string, ready: boolean) => void;
  time: number;
  playing: boolean;
}) {
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number }>();
  const size = loaded?.src === src ? loaded : info;
  const crop = driverAperture(driverReference, size);
  const canvas = placement?.canvas ?? localCanvas;
  const viewport =
    canvas?.width && canvas.height
      ? { w: canvas.width, h: canvas.height }
      : (crop ?? (size?.width && size.height ? { w: size.width, h: size.height } : undefined));
  const frame = viewport ? fitPresenter(box, viewport) : box;
  let content = { left: '0%', top: '0%', width: '100%', height: '100%' };
  if (placement) {
    const { canvas, rect } = placement;
    content = {
      left: (100 * rect.x) / canvas.width + '%',
      top: (100 * rect.y) / canvas.height + '%',
      width: (100 * rect.w) / canvas.width + '%',
      height: (100 * rect.h) / canvas.height + '%',
    };
  } else if (crop && size?.width && size.height) {
    content = {
      left: (-100 * crop.x) / crop.w + '%',
      top: (-100 * crop.y) / crop.h + '%',
      width: (100 * size.width) / crop.w + '%',
      height: (100 * size.height) / crop.h + '%',
    };
  }
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const video = container.current?.querySelector('video');
    if (!decodeKey || !video || !onDecoded) return;
    const decoded = () => onDecoded(decodeKey, true);
    video.addEventListener('loadeddata', decoded);
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentSrc === video.src) decoded();
    return () => {
      video.removeEventListener('loadeddata', decoded);
      onDecoded(decodeKey, false);
    };
  }, [src, decodeKey, onDecoded]);
  return (
    <foreignObject x={frame.x} y={frame.y} width={frame.w} height={frame.h}>
      <div
        ref={container}
        style={{ position: 'relative', overflow: 'hidden', width: '100%', height: '100%' }}
      >
        <div style={{ position: 'absolute', ...content }}>
          <SyncedVideo
            src={src}
            time={time}
            playing={playing}
            onDimensions={(width, height) => setLoaded({ src, width, height })}
          />
        </div>
      </div>
    </foreignObject>
  );
}

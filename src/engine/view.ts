import type { NormPoint } from '../types';

export interface ViewTransform {
  cssW: number;
  cssH: number;
  videoW: number;
  videoH: number;
  scale: number;
  offX: number;
  offY: number;
  mirrored: boolean;
}

export function makeViewTransform(
  cssW: number,
  cssH: number,
  videoW: number,
  videoH: number,
  mirrored: boolean,
): ViewTransform | null {
  if (cssW <= 0 || cssH <= 0 || videoW <= 0 || videoH <= 0) return null;
  const scale = Math.max(cssW / videoW, cssH / videoH);
  return {
    cssW,
    cssH,
    videoW,
    videoH,
    scale,
    offX: (cssW - videoW * scale) / 2,
    offY: (cssH - videoH * scale) / 2,
    mirrored,
  };
}

/** Raw normalized video coordinates -> canvas CSS pixels. */
export function rawToCss(p: NormPoint, vt: ViewTransform): NormPoint {
  const baseX = vt.offX + p.x * vt.videoW * vt.scale;
  const baseY = vt.offY + p.y * vt.videoH * vt.scale;
  return { x: vt.mirrored ? vt.cssW - baseX : baseX, y: baseY };
}

/** Raw normalized video coordinates -> normalized display coordinates on the canvas. */
export function rawToDisplay(p: NormPoint, vt: ViewTransform): NormPoint {
  const c = rawToCss(p, vt);
  return { x: c.x / vt.cssW, y: c.y / vt.cssH };
}

/** Normalized display coordinates -> canvas CSS pixels. */
export function displayToCss(p: NormPoint, vt: ViewTransform): NormPoint {
  return { x: p.x * vt.cssW, y: p.y * vt.cssH };
}

import type { FrameSample, NormPoint, SurfaceObservation } from '../types';
import { percentile } from './geometry';

/**
 * Surface Detector: builds a low-resolution paper mask from bright, weakly
 * saturated pixels, estimates the paper's top edge per column and measures how
 * much paper is visible in an annulus around the pen tip. It is a camera-only
 * estimate of the writing surface (no depth sensor is assumed).
 */
export class SurfaceDetector {
  private mask = new Uint8Array(0);
  private maskW = 0;
  private maskH = 0;
  private lastScanAt = 0;
  private top = 0.4;
  private coverage = 0;
  private detected = false;

  reset(): void {
    this.mask = new Uint8Array(0);
    this.maskW = 0;
    this.maskH = 0;
    this.lastScanAt = 0;
    this.top = 0.4;
    this.coverage = 0;
    this.detected = false;
  }

  private scan(frame: FrameSample, now: number): void {
    const { data, width, height } = frame;
    const pixels = data.data;
    if (this.maskW !== width || this.maskH !== height) {
      this.mask = new Uint8Array(width * height);
      this.maskW = width;
      this.maskH = height;
    }
    const mask = this.mask;
    // Adaptive exposure: measure the bright end of the frame (paper tends to
    // be the brightest large surface) so the mask also works in dim light.
    const hist = new Uint32Array(256);
    const lum = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const l = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      lum[p] = l;
      hist[l]++;
    }
    let acc = 0;
    const target = lum.length * 0.82;
    let bright = 170;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) {
        bright = i;
        break;
      }
    }
    const lumThreshold = Math.max(70, Math.min(135, bright * 0.55));

    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const s = max === 0 ? 0 : (max - min) / max;
      // Paper: bright, low saturation, not strongly warm (skin/wood).
      mask[p] =
        lum[p] >= lumThreshold && s <= 0.45 && max - min <= 70 && r - g <= 40 ? 1 : 0;
    }

    const startY = Math.floor(height * 0.28);
    const tops: number[] = [];
    for (let x = 0; x < width; x++) {
      let run = 0;
      let found = -1;
      for (let y = startY; y < height; y++) {
        if (mask[y * width + x]) {
          run++;
          if (run >= 4) {
            found = y - 3;
            break;
          }
        } else {
          run = 0;
        }
      }
      if (found >= 0) tops.push(found / height);
    }
    this.coverage = tops.length / width;
    this.detected = this.coverage > 0.1 && tops.length > 0;
    this.top = tops.length > 0 ? percentile(tops, 0.25) : 0.4;
    this.lastScanAt = now;
  }

  analyze(
    frame: FrameSample,
    tipRaw: NormPoint | null,
    handScaleNorm: number,
    now: number,
  ): SurfaceObservation {
    if (this.maskW !== frame.width || this.maskH !== frame.height || this.mask.length === 0) {
      this.scan(frame, now);
    } else if (now - this.lastScanAt > 90) {
      this.scan(frame, now);
    }

    let paperScore = 0;
    if (tipRaw && this.detected && this.mask.length > 0) {
      const W = this.maskW;
      const H = this.maskH;
      const cx = tipRaw.x * W;
      const cy = tipRaw.y * H;
      const hsPx = Math.max(10, handScaleNorm * Math.max(W, H));
      const r0 = Math.max(2, hsPx * 0.16);
      const r1 = Math.max(6, hsPx * 0.58);
      let paper = 0;
      let total = 0;
      for (let y = Math.floor(cy - r1); y <= Math.ceil(cy + r1); y += 2) {
        if (y < 0 || y >= H) continue;
        for (let x = Math.floor(cx - r1); x <= Math.ceil(cx + r1); x += 2) {
          if (x < 0 || x >= W) continue;
          const d = Math.hypot(x - cx, y - cy);
          if (d < r0 || d > r1) continue;
          total++;
          if (this.mask[y * W + x]) paper++;
        }
      }
      paperScore = total > 0 ? paper / total : 0;
    }

    return {
      detected: this.detected,
      coverage: this.coverage,
      paperScore,
      top: this.top,
    };
  }
}

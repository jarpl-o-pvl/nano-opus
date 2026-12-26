import type { ContactState, NormPoint } from '../types';
import { clamp } from './geometry';

export interface ContactInput {
  handDetected: boolean;
  gapRatio: number;
  tip: NormPoint;
  paperScore: number;
  surfaceDetected: boolean;
  handScaleCssPx: number;
  canvasCssH: number;
}

export interface ContactOutput {
  contact: ContactState;
  liftMm: number | null;
}

/**
 * Contact Detector: combines pinch geometry, paper visibility near the tip,
 * the tip's vertical position and a short hysteresis window. Lift is estimated
 * in millimetres from how far the tip has risen above its last contact height,
 * using the wrist-to-index-knuckle distance as a ~90 mm ruler. These are
 * camera-only estimates, not depth measurements.
 */
export class ContactDetector {
  private down = false;
  private downFrames = 0;
  private upFrames = 0;
  private baselineY: number | null = null;

  reset(): void {
    this.down = false;
    this.downFrames = 0;
    this.upFrames = 0;
    this.baselineY = null;
  }

  update(input: ContactInput): ContactOutput {
    const {
      handDetected,
      gapRatio,
      tip,
      paperScore,
      surfaceDetected,
      handScaleCssPx,
      canvasCssH,
    } = input;

    if (!handDetected) {
      this.reset();
      return { contact: 'UP', liftMm: null };
    }

    const pinched = gapRatio < 0.52;
    const candidate =
      pinched &&
      surfaceDetected &&
      paperScore >= 0.18 &&
      tip.y > 0.28 &&
      tip.y < 0.985;

    if (!this.down) {
      this.downFrames = candidate ? this.downFrames + 1 : 0;
      if (this.downFrames >= 2) {
        this.down = true;
        this.upFrames = 0;
        this.baselineY = tip.y;
      }
    } else {
      this.upFrames = candidate ? 0 : this.upFrames + 1;
      if (this.upFrames >= 3) {
        this.down = false;
        this.downFrames = 0;
      }
    }

    let liftMm: number | null;
    if (this.down) {
      this.baselineY =
        this.baselineY === null ? tip.y : this.baselineY * 0.92 + tip.y * 0.08;
      liftMm = clamp(gapRatio * 2.2, 0, 1.2);
    } else if (surfaceDetected) {
      const mmPerPxY = 90 / Math.max(20, handScaleCssPx);
      const base = this.baselineY ?? tip.y;
      liftMm = clamp(
        0.8 +
          Math.max(0, base - tip.y) * canvasCssH * mmPerPxY +
          Math.max(0, gapRatio - 0.28) * 5,
        0,
        12,
      );
    } else {
      liftMm = null;
    }

    return { contact: this.down ? 'DOWN' : 'UP', liftMm };
  }
}

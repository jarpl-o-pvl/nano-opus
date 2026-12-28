import type { NormPoint, TipTrack } from '../types';
import { clamp, lerp, lerpAngle } from './geometry';

export const PAGE_WIDTH_MM = 210;
export const PAGE_HEIGHT_MM = 148;

export interface TipObservation {
  detected: boolean;
  source: 'image' | 'landmark';
  tip: NormPoint;
  bodyStart: NormPoint;
  bodyEnd: NormPoint;
  width: number;
  gripGapRatio: number;
  handScaleCssPx: number;
  /** CSS-pixel positions of selected palm landmarks for the hand-motion graph. */
  handAnchors: NormPoint[];
}

export const emptyTrack = (): TipTrack => ({
  present: false,
  detected: false,
  source: 'landmark',
  tip: { x: 0.5, y: 0.5 },
  bodyStart: { x: 0.5, y: 0.3 },
  bodyEnd: { x: 0.5, y: 0.5 },
  width: 0.02,
  tiltDeg: null,
  azimuthDeg: null,
  directionDeg: null,
  speedMmS: 0,
  handMotionPx: 0,
  gripGapRatio: 0,
  handScaleCssPx: 0,
});

/**
 * Pen Tip Tracker: exponential smoothing for the tip and body, plus speed,
 * hand motion, tilt, azimuth and movement direction. All coordinates are in
 * display-normalized space, so the values match what the user sees.
 */
export class PenTipTracker {
  private tip: NormPoint | null = null;
  private bodyStart: NormPoint | null = null;
  private bodyEnd: NormPoint | null = null;
  private width = 0;
  private prevTip: NormPoint | null = null;
  private prevT = 0;
  private speed = 0;
  private tilt: number | null = null;
  private azimuth: number | null = null;
  private direction: number | null = null;
  private prevAnchors: NormPoint[] | null = null;
  private handMotion = 0;
  private gapRatio = 0;
  private handScaleCssPx = 0;
  private detected = false;
  private source: 'image' | 'landmark' = 'landmark';

  reset(): void {
    this.tip = null;
    this.bodyStart = null;
    this.bodyEnd = null;
    this.width = 0;
    this.prevTip = null;
    this.prevT = 0;
    this.speed = 0;
    this.tilt = null;
    this.azimuth = null;
    this.direction = null;
    this.prevAnchors = null;
    this.handMotion = 0;
    this.gapRatio = 0;
    this.handScaleCssPx = 0;
    this.detected = false;
    this.source = 'landmark';
  }

  update(
    obs: TipObservation | null,
    nowMs: number,
    canvasW: number,
    canvasH: number,
  ): TipTrack {
    if (!obs) {
      this.reset();
      return emptyTrack();
    }

    const move = this.tip
      ? Math.hypot(obs.tip.x - this.tip.x, obs.tip.y - this.tip.y)
      : 1;
    const snap =
      !this.tip ||
      move > 0.22 ||
      nowMs - this.prevT > 350;

    if (snap) {
      this.tip = { ...obs.tip };
      this.bodyStart = { ...obs.bodyStart };
      this.bodyEnd = { ...obs.bodyEnd };
      this.width = obs.width;
    } else {
      // Adaptive smoothing: strong filtering for small jitter, faster response
      // for real writing motion, so the tip keeps up without shaking.
      const tipA = clamp(0.32 + move * 9, 0.3, 0.9);
      const bodyA = 0.3;
      this.tip = {
        x: lerp(this.tip!.x, obs.tip.x, tipA),
        y: lerp(this.tip!.y, obs.tip.y, tipA),
      };
      this.bodyStart = {
        x: lerp(this.bodyStart!.x, obs.bodyStart.x, bodyA),
        y: lerp(this.bodyStart!.y, obs.bodyStart.y, bodyA),
      };
      this.bodyEnd = {
        x: lerp(this.bodyEnd!.x, obs.bodyEnd.x, 0.45),
        y: lerp(this.bodyEnd!.y, obs.bodyEnd.y, 0.45),
      };
      this.width = lerp(this.width, obs.width, 0.3);
    }

    const dt = this.prevT > 0 ? nowMs - this.prevT : 0;

    // Speed in millimetres per second, using the estimated page mapping.
    if (this.prevTip && dt > 4 && dt < 300) {
      const dxMm = (this.tip.x - this.prevTip.x) * PAGE_WIDTH_MM;
      const dyMm = (this.tip.y - this.prevTip.y) * PAGE_HEIGHT_MM;
      const rawSpeed = (Math.hypot(dxMm, dyMm) / dt) * 1000;
      this.speed = lerp(this.speed, clamp(rawSpeed, 0, 2500), 0.35);
      if (Math.hypot(dxMm, dyMm) > 0.2) {
        const dir = (Math.atan2(dyMm, dxMm) * 180) / Math.PI;
        this.direction =
          this.direction === null ? dir : lerpAngle(this.direction, dir, 0.35);
      }
    } else {
      this.speed = lerp(this.speed, 0, 0.25);
    }
    this.prevTip = { ...this.tip };
    this.prevT = nowMs;

    // Pen axis measured in CSS pixels so the aspect ratio is respected.
    const ax = (this.bodyStart.x - this.tip.x) * canvasW;
    const ay = (this.bodyStart.y - this.tip.y) * canvasH;
    if (Math.hypot(ax, ay) > 4) {
      const rawTilt = (Math.atan2(Math.abs(ax), Math.abs(ay)) * 180) / Math.PI;
      let rawAzimuth = (Math.atan2(ax, -ay) * 180) / Math.PI;
      rawAzimuth = ((rawAzimuth % 360) + 360) % 360;
      this.tilt = this.tilt === null ? rawTilt : lerp(this.tilt, rawTilt, 0.22);
      this.azimuth =
        this.azimuth === null ? rawAzimuth : lerpAngle(this.azimuth, rawAzimuth, 0.22);
    }

    // Mean movement of five palm anchors, in CSS px per processed frame.
    if (this.prevAnchors && this.prevAnchors.length === obs.handAnchors.length) {
      let sum = 0;
      for (let i = 0; i < obs.handAnchors.length; i++) {
        sum += Math.hypot(
          obs.handAnchors[i].x - this.prevAnchors[i].x,
          obs.handAnchors[i].y - this.prevAnchors[i].y,
        );
      }
      const mean = sum / obs.handAnchors.length;
      this.handMotion = lerp(this.handMotion, mean, 0.4);
    } else if (snap) {
      this.handMotion = 0;
    }
    this.prevAnchors = obs.handAnchors.map((p) => ({ ...p }));

    this.gapRatio = obs.gripGapRatio;
    this.handScaleCssPx = obs.handScaleCssPx;
    this.detected = obs.detected;
    this.source = obs.source;

    return {
      present: true,
      detected: this.detected,
      source: this.source,
      tip: { ...this.tip },
      bodyStart: { ...this.bodyStart! },
      bodyEnd: { ...this.bodyEnd! },
      width: this.width,
      tiltDeg: this.tilt,
      azimuthDeg: this.azimuth,
      directionDeg: this.direction,
      speedMmS: this.speed,
      handMotionPx: this.handMotion,
      gripGapRatio: this.gapRatio,
      handScaleCssPx: this.handScaleCssPx,
    };
  }
}

import type { ContactState, NormPoint, Stroke, TimedPoint } from '../types';
import { bboxFromPoints } from './geometry';

export interface StrokeFrame {
  handDetected: boolean;
  contact: ContactState;
  tip: NormPoint | null;
  now: number;
}

const MIN_STEP = 0.0016;
const MIN_SINGLE_POINT_MS = 95;

/**
 * Stroke Tracker: turns the contact state and tracked tip into timed strokes.
 * Contact DOWN starts a stroke, contact UP closes it. Every closed stroke is
 * emitted once and never modified again.
 */
export class StrokeTracker {
  private active: Stroke | null = null;
  private nextId = 1;
  private onStroke: (stroke: Stroke) => void;

  constructor(onStroke: (stroke: Stroke) => void) {
    this.onStroke = onStroke;
  }

  onFrame(input: StrokeFrame): void {
    const down = input.contact === 'DOWN' && input.handDetected && input.tip !== null;
    if (down && input.tip) {
      const p: TimedPoint = { x: input.tip.x, y: input.tip.y, t: input.now };
      if (!this.active) {
        this.active = {
          id: this.nextId++,
          points: [p],
          bbox: bboxFromPoints([p]),
          startedAt: input.now,
          endedAt: input.now,
          pathLength: 0,
        };
      } else {
        const last = this.active.points[this.active.points.length - 1];
        const step = Math.hypot(p.x - last.x, p.y - last.y);
        if (step >= MIN_STEP) {
          this.active.points.push(p);
          this.active.pathLength += step;
          this.active.endedAt = input.now;
          this.active.bbox = bboxFromPoints(this.active.points);
        }
      }
    } else {
      this.finalize(input.now);
    }
  }

  /** Close the active stroke at the given time (pen-up, pause, stop, reset). */
  finalize(now: number): void {
    const stroke = this.active;
    this.active = null;
    if (!stroke) return;
    const last = stroke.points[stroke.points.length - 1];
    stroke.endedAt = Math.max(last.t, Math.min(now, last.t + 4000));
    stroke.bbox = bboxFromPoints(stroke.points);
    const duration = stroke.endedAt - stroke.startedAt;
    const valid =
      stroke.points.length >= 2
        ? stroke.pathLength >= 0.0035 || duration >= 35
        : duration >= MIN_SINGLE_POINT_MS;
    if (valid) this.onStroke(stroke);
  }

  getActive(): Stroke | null {
    return this.active;
  }

  reset(): void {
    this.active = null;
  }
}

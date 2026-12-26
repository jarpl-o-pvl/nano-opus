import type { HistorySeries } from '../types';

export const HISTORY_LENGTH = 96;
const MIN_SAMPLE_INTERVAL_MS = 70;

export interface HistorySample {
  lift: number | null;
  speed: number | null;
  handMotion: number | null;
}

/**
 * Live Statistics: FPS, frame-processing time and the bounded histories that
 * feed the three analytics graphs. No synthetic values are ever inserted; when
 * there is no measurement the sample is null and the graph shows a gap.
 */
export class LiveStatistics {
  fps = 0;
  processingMs = 0;
  private lastFrameAt = 0;
  private lastSampleAt = 0;
  private lift: Array<number | null> = [];
  private speed: Array<number | null> = [];
  private handMotion: Array<number | null> = [];

  markFrameComplete(now: number, processingMs: number): void {
    if (this.lastFrameAt > 0) {
      const dt = now - this.lastFrameAt;
      if (dt > 3 && dt < 600) {
        const instant = 1000 / dt;
        this.fps = this.fps > 0 ? this.fps * 0.9 + instant * 0.1 : instant;
      }
    }
    this.lastFrameAt = now;
    this.processingMs =
      this.processingMs > 0 ? this.processingMs * 0.85 + processingMs * 0.15 : processingMs;
  }

  resetFrameClock(): void {
    this.lastFrameAt = 0;
  }

  pushSample(sample: HistorySample, now: number): void {
    if (now - this.lastSampleAt < MIN_SAMPLE_INTERVAL_MS) return;
    this.lastSampleAt = now;
    const push = (arr: Array<number | null>, value: number | null): void => {
      arr.push(value);
      if (arr.length > HISTORY_LENGTH) arr.shift();
    };
    push(this.lift, sample.lift);
    push(this.speed, sample.speed);
    push(this.handMotion, sample.handMotion);
  }

  snapshot(): HistorySeries {
    return {
      lift: this.lift.slice(),
      speed: this.speed.slice(),
      handMotion: this.handMotion.slice(),
    };
  }

  resetSession(): void {
    this.fps = 0;
    this.processingMs = 0;
    this.lastFrameAt = 0;
    this.lastSampleAt = 0;
    this.lift = [];
    this.speed = [];
    this.handMotion = [];
  }
}

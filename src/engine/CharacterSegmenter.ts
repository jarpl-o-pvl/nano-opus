import type { BBox, Stroke } from '../types';
import { bboxFromPoints, median, unionBBox } from './geometry';

export interface CharacterJob {
  strokes: Stroke[];
  bbox: BBox;
}

export interface PendingCluster {
  strokes: Stroke[];
  bbox: BBox;
  lastEndAt: number;
  /** Camera aspect at capture time; x distances are scaled by it. */
  aspect: number;
}

export interface SegmenterCallbacks {
  onCharacter: (job: CharacterJob) => void;
  onSpace: () => void;
}

const MERGE_WINDOW_MS = 760;
const IDLE_FINALIZE_MS = 700;
const SPACE_GAP_FACTOR = 0.95;

/**
 * Character Segmenter: groups strokes into single characters. A pen-up event
 * does not end a character by itself: a new stroke joins the pending cluster
 * when it is close in space and time (cross-bar of "t", dot of "i", accents).
 * A short idle delay lets multi-stroke characters settle before recognition.
 * A large horizontal gap between clusters becomes a word space.
 */
export class CharacterSegmenter {
  private pending: PendingCluster | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private recentHeights: number[] = [];
  private lastCluster: { bbox: BBox; endedAt: number } | null = null;
  private callbacks: SegmenterCallbacks;

  constructor(callbacks: SegmenterCallbacks) {
    this.callbacks = callbacks;
  }

  addStroke(stroke: Stroke, aspect = 1): void {
    const aspectX = Math.min(6, Math.max(0.2, aspect));
    if (this.pending && this.canMerge(stroke, this.pending, aspectX)) {
      this.pending.strokes.push(stroke);
      this.pending.bbox = unionBBox(this.pending.bbox, stroke.bbox);
      this.pending.lastEndAt = stroke.endedAt;
      this.scheduleIdle();
      return;
    }

    if (this.pending) this.flush();

    if (this.lastCluster && stroke.startedAt - this.lastCluster.endedAt <= 9000) {
      const refH = this.referenceHeight(this.lastCluster.bbox);
      const gapX = stroke.bbox.minX - this.lastCluster.bbox.maxX;
      const sameLine =
        stroke.bbox.cy > this.lastCluster.bbox.cy - refH * 1.15 &&
        stroke.bbox.cy < this.lastCluster.bbox.cy + refH * 1.15;
      // Horizontal gaps are measured in the same isotropic unit as heights.
      if (sameLine && gapX * aspectX > SPACE_GAP_FACTOR * refH && gapX * aspectX < refH * 7) {
        this.callbacks.onSpace();
      }
    }

    this.pending = {
      strokes: [stroke],
      bbox: { ...stroke.bbox },
      lastEndAt: stroke.endedAt,
      aspect: aspectX,
    };
    this.scheduleIdle();
  }

  private referenceHeight(fallback: BBox): number {
    const h = this.recentHeights.length > 0 ? median(this.recentHeights) : fallback.height;
    return Math.max(0.032, h);
  }

  private canMerge(stroke: Stroke, pending: PendingCluster, aspectX: number): boolean {
    if (stroke.startedAt - pending.lastEndAt > MERGE_WINDOW_MS) return false;
    const p = pending.bbox;
    const s = stroke.bbox;
    const refH = Math.max(p.height, s.height, 0.032);
    const k = aspectX;

    // A small mark above (or inside) the pending cluster is likely an i/j dot,
    // a breve/short mark or an accent, even with a visible vertical gap.
    const small = s.width * k < refH * 0.4 && s.height < refH * 0.4;
    if (small) {
      const xOverlap =
        s.cx * k >= (p.minX - refH * 0.38) * k && s.cx * k <= (p.maxX + refH * 0.38) * k;
      const gapAbove = p.minY - s.maxY;
      if (xOverlap && gapAbove >= -refH * 0.3 && gapAbove <= refH * 1.1 && s.cy < p.cy) {
        return true;
      }
    }

    // Horizontal gaps are scaled to the same unit as vertical gaps.
    const xGap = Math.max(s.minX - p.maxX, p.minX - s.maxX) * k;
    const yGap = Math.max(s.minY - p.maxY, p.minY - s.maxY);
    if (xGap > refH * 0.58) return false;
    if (yGap > refH * 0.72) return false;
    if (xGap > refH * 0.42 && yGap > refH * 0.42) return false;
    return true;
  }

  private scheduleIdle(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, IDLE_FINALIZE_MS);
  }

  /** Finalize the pending cluster immediately (idle timer, pause, stop). */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const cluster = this.pending;
    if (!cluster) return;
    this.pending = null;
    const bbox = bboxFromPoints(cluster.strokes.flatMap((s) => s.points));
    this.lastCluster = { bbox, endedAt: cluster.lastEndAt };
    if (bbox.height >= 0.016) {
      this.recentHeights.push(bbox.height);
      if (this.recentHeights.length > 7) this.recentHeights.shift();
    }
    this.callbacks.onCharacter({ strokes: cluster.strokes.slice(), bbox });
  }

  getPending(): PendingCluster | null {
    return this.pending;
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.recentHeights = [];
    this.lastCluster = null;
  }
}

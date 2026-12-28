import type { Alternative, BBox, CharSlot, Stroke } from '../types';
import type { HandwritingAIEngine, RecognitionResult } from './HandwritingAIEngine';

/**
 * Character Recognizer: owns the ordered list of character slots and a FIFO
 * recognition queue. Exactly one inference runs at a time, but the camera and
 * segmenter keep collecting strokes while it runs. Results always land in the
 * slot created at segmentation time, so completion order can never reorder
 * letters. Failed slots can be retried; any confirmed slot can be corrected.
 */
export class CharacterRecognizer {
  private slots: CharSlot[] = [];
  private queue: CharSlot[] = [];
  private running = false;
  private paused = false;
  private epoch = 0;
  private loopId = 0;
  private nextSlotId = 1;
  private nextOrdinal = 1;
  private ai: HandwritingAIEngine;
  private onUpdate: () => void;

  constructor(ai: HandwritingAIEngine, onUpdate: () => void) {
    this.ai = ai;
    this.onUpdate = onUpdate;
  }

  getSlots(): CharSlot[] {
    return this.slots;
  }

  enqueueCharacter(strokes: Stroke[], bbox: BBox, aspect = 1): CharSlot {
    const slot: CharSlot = {
      id: this.nextSlotId++,
      ordinal: this.nextOrdinal++,
      isSpace: false,
      strokes,
      bbox,
      aspect,
      status: 'queued',
      text: '',
      confidence: 0,
      alternatives: [],
      corrected: false,
      processingMs: 0,
    };
    this.slots.push(slot);
    this.queue.push(slot);
    this.onUpdate();
    this.kick();
    return slot;
  }

  enqueueSpace(): void {
    const last = this.slots[this.slots.length - 1];
    if (!last || last.isSpace) return;
    const space: CharSlot = {
      id: this.nextSlotId++,
      ordinal: 0,
      isSpace: true,
      strokes: [],
      bbox: null,
      aspect: 1,
      status: 'done',
      text: ' ',
      confidence: 0,
      alternatives: [],
      corrected: false,
      processingMs: 0,
    };
    this.slots.push(space);
    this.onUpdate();
  }

  private kick(): void {
    if (this.paused || this.running || this.queue.length === 0) return;
    this.running = true;
    void this.loop();
  }

  private async loop(): Promise<void> {
    const runId = ++this.loopId;
    while (runId === this.loopId && !this.paused && this.queue.length > 0) {
      const epoch = this.epoch;
      const slot = this.queue.shift();
      if (!slot || !slot.bbox) continue;
      slot.status = 'processing';
      this.onUpdate();
      let result: RecognitionResult | null = null;
      let error: unknown = null;
      const started = performance.now();
      try {
        result = await this.ai.recognize(slot.strokes, slot.bbox, slot.aspect);
      } catch (caught) {
        error = caught;
      }
      if (epoch !== this.epoch || runId !== this.loopId) return;
      slot.processingMs = performance.now() - started;
      if (result) {
        slot.status = 'done';
        slot.text = result.text;
        slot.confidence = result.confidence;
        slot.alternatives = result.alternatives;
        slot.error = undefined;
      } else {
        slot.status = 'error';
        slot.text = '';
        slot.error = error instanceof Error ? error.message : 'Recognition failed.';
      }
      this.onUpdate();
    }
    if (runId !== this.loopId) return;
    this.running = false;
    if (!this.paused && this.queue.length > 0) this.kick();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.kick();
  }

  /** Re-queue every failed character in original order (after AI recovery). */
  retryErrored(): void {
    if (this.running || this.paused) return;
    const failed = this.slots.filter((s) => !s.isSpace && s.status === 'error');
    if (failed.length === 0) return;
    for (const slot of failed) {
      slot.status = 'queued';
      slot.error = undefined;
    }
    this.queue = failed;
    this.onUpdate();
    this.kick();
  }

  /** Correct a confirmed character. Returns true when the text changed. */
  correctSlot(id: number, raw: string): boolean {
    const clean = Array.from(raw.trim())[0];
    if (!clean) return false;
    const slot = this.slots.find((s) => s.id === id && !s.isSpace);
    if (!slot || slot.status !== 'done' || slot.text === clean) return false;
    slot.text = clean;
    slot.corrected = true;
    this.onUpdate();
    return true;
  }

  /** Clear every slot and invalidate any in-flight inference result. */
  reset(): void {
    this.epoch++;
    this.loopId++;
    this.queue = [];
    this.slots = [];
    this.running = false;
    this.nextSlotId = 1;
    this.nextOrdinal = 1;
  }
}

export type { Alternative };

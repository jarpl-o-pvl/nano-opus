import * as ort from 'onnxruntime-web/wasm';
import type { AiStatus, Alternative, BBox, Stroke } from '../types';
import { clamp } from './geometry';

export const MODEL_CLASSES =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const MODEL_NAME = 'char_cnn.onnx · EMNIST CNN · 62 classes';
export const MODEL_URL_PATH = 'models/char_cnn.onnx';
const ORT_VERSION = '1.31.1';
const ORT_WASM_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;

const HI = 280;
const MID = 56;
const LO = 28;
const GLYPH_BOX = 232;
const STROKE_WIDTH = 21;

export interface RecognitionResult {
  text: string;
  confidence: number;
  alternatives: Alternative[];
  inferenceMs: number;
}

type StatusListener = (status: AiStatus, error: string | null) => void;

/**
 * Handwriting AI Engine: runs the open-weights char_cnn.onnx model locally with
 * ONNX Runtime Web (WASM). It rasterizes one segmented character (all strokes
 * in that character) into a 28×28 white-on-black tensor and returns the real
 * softmax top-3. The weights are served from this site; only the pinned
 * runtime WASM binary is loaded from jsDelivr.
 */
export class HandwritingAIEngine {
  status: AiStatus = 'LOADING';
  lastError: string | null = null;
  private session: ort.InferenceSession | null = null;
  private initPromise: Promise<void> | null = null;
  private onStatus: StatusListener;
  private hi: HTMLCanvasElement;
  private mid: HTMLCanvasElement;
  private lo: HTMLCanvasElement;
  private hiCtx: CanvasRenderingContext2D;
  private midCtx: CanvasRenderingContext2D;
  private loCtx: CanvasRenderingContext2D;

  constructor(onStatus: StatusListener) {
    this.onStatus = onStatus;
    this.hi = document.createElement('canvas');
    this.hi.width = HI;
    this.hi.height = HI;
    this.mid = document.createElement('canvas');
    this.mid.width = MID;
    this.mid.height = MID;
    this.lo = document.createElement('canvas');
    this.lo.width = LO;
    this.lo.height = LO;
    this.hiCtx = this.hi.getContext('2d')!;
    this.midCtx = this.mid.getContext('2d')!;
    this.loCtx = this.lo.getContext('2d', { willReadFrequently: true })!;
  }

  private setStatus(status: AiStatus, error: string | null = null): void {
    this.status = status;
    this.lastError = error;
    this.onStatus(status, error);
  }

  async init(force = false): Promise<void> {
    if (force) {
      this.release();
    }
    if (this.session) {
      if (this.status !== 'PROCESSING') this.setStatus('READY');
      return;
    }
    if (!this.initPromise) {
      if (this.status !== 'LOADING' || this.lastError) this.setStatus('LOADING');
      else this.setStatus('LOADING');
      this.initPromise = this.create().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.initPromise = null;
        this.setStatus('ERROR', message);
        throw new Error(message);
      });
    }
    await this.initPromise;
  }

  private async create(): Promise<void> {
    // Single-threaded WASM keeps the static site compatible with GitHub Pages
    // (no SharedArrayBuffer / COOP-COEP headers required).
    ort.env.wasm.wasmPaths = ORT_WASM_CDN;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.wasm.proxy = false;

    const modelUrl = new URL(MODEL_URL_PATH, document.baseURI).href;
    let response: Response;
    try {
      response = await fetch(modelUrl);
    } catch {
      throw new Error('Could not download the recognition model. Check the network and retry.');
    }
    if (!response.ok) {
      throw new Error(`Recognition model request failed (HTTP ${response.status}).`);
    }
    const buffer = await response.arrayBuffer();
    let session: ort.InferenceSession;
    try {
      session = await ort.InferenceSession.create(new Uint8Array(buffer), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`ONNX Runtime could not start the model: ${detail}`);
    }
    if (!session.inputNames.includes('image') || !session.outputNames.includes('logits')) {
      await session.release();
      throw new Error('The model graph does not match the expected image → logits interface.');
    }
    this.session = session;
    this.setStatus('READY');
  }

  private rasterize(strokes: Stroke[], bbox: BBox): Float32Array {
    const ctx = this.hiCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, HI, HI);
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = STROKE_WIDTH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Fit the longest character side to 24/28 of the input (232 px at 280),
    // centred, exactly like the model's EMNIST-style preprocessing.
    const dim = Math.max(bbox.width, bbox.height, 0.006);
    const scale = GLYPH_BOX / dim;
    const offsetX = HI / 2 - ((bbox.minX + bbox.maxX) / 2) * scale;
    const offsetY = HI / 2 - ((bbox.minY + bbox.maxY) / 2) * scale;

    for (const stroke of strokes) {
      const pts = stroke.points.map((p) => ({
        x: p.x * scale + offsetX,
        y: p.y * scale + offsetY,
      }));
      if (pts.length === 0) continue;
      const tiny = stroke.bbox.width * scale < STROKE_WIDTH * 0.4 && stroke.bbox.height * scale < STROKE_WIDTH * 0.4;
      if (pts.length === 1 || tiny) {
        const p = pts[Math.floor(pts.length / 2)];
        ctx.beginPath();
        ctx.arc(p.x, p.y, STROKE_WIDTH * 0.54, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    }

    // Two-step high-quality downsample: 280 → 56 → 28.
    const mctx = this.midCtx;
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(this.hi, 0, 0, MID, MID);
    const lctx = this.loCtx;
    lctx.imageSmoothingEnabled = true;
    lctx.imageSmoothingQuality = 'high';
    lctx.drawImage(this.mid, 0, 0, LO, LO);

    const pixels = lctx.getImageData(0, 0, LO, LO).data;
    const out = new Float32Array(LO * LO);
    let max = 0;
    for (let i = 0; i < LO * LO; i++) {
      const v = pixels[i * 4];
      out[i] = v;
      if (v > max) max = v;
    }
    if (max < 4) {
      throw new Error('The segmented character has no visible strokes.');
    }
    const cutoff = 0.25 * max;
    const divisor = 0.75 * max;
    for (let i = 0; i < LO * LO; i++) {
      out[i] = clamp((out[i] - cutoff) / divisor, 0, 1);
    }
    return out;
  }

  async recognize(strokes: Stroke[], bbox: BBox): Promise<RecognitionResult> {
    if (!this.session) await this.init();
    const session = this.session;
    if (!session) throw new Error('AI model is not ready.');
    this.setStatus('PROCESSING');
    try {
      const input = this.rasterize(strokes, bbox);
      const tensor = new ort.Tensor('float32', input, [1, 1, LO, LO]);
      const started = performance.now();
      const outputs = await session.run({ image: tensor });
      const inferenceMs = performance.now() - started;
      const logitsTensor = outputs.logits ?? outputs[Object.keys(outputs)[0]];
      if (!logitsTensor) throw new Error('The model returned no output tensor.');
      const logits = logitsTensor.data as Float32Array;
      if (logits.length !== MODEL_CLASSES.length) {
        throw new Error(`Unexpected model output size: ${logits.length}.`);
      }

      let maxLogit = -Infinity;
      for (let i = 0; i < logits.length; i++) {
        if (logits[i] > maxLogit) maxLogit = logits[i];
      }
      let sum = 0;
      const probs = new Float32Array(logits.length);
      for (let i = 0; i < logits.length; i++) {
        probs[i] = Math.exp(logits[i] - maxLogit);
        sum += probs[i];
      }
      for (let i = 0; i < probs.length; i++) probs[i] /= sum;

      const order = Array.from({ length: MODEL_CLASSES.length }, (_, i) => i).sort(
        (a, b) => probs[b] - probs[a],
      );
      const top = order.slice(0, 3);
      const alternatives: Alternative[] = top.map((idx, rank) => ({
        char: MODEL_CLASSES[idx],
        probability: probs[idx],
        rank: rank + 1,
      }));
      return {
        text: alternatives[0].char,
        confidence: alternatives[0].probability,
        alternatives,
        inferenceMs,
      };
    } finally {
      if (this.session) this.setStatus('READY');
    }
  }

  release(): void {
    try {
      void this.session?.release();
    } catch {
      // Ignore release errors from an already disposed session.
    }
    this.session = null;
    this.initPromise = null;
  }
}

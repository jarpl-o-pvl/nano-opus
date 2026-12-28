import * as ort from 'onnxruntime-web/wasm';
import type { AiStatus, Alternative, BBox, HandLanguage, Stroke } from '../types';
import { clamp } from './geometry';
import {
  CYRILLIC_CLASSES,
  CYRILLIC_MODEL_NAME,
  classifyCyrillic,
} from './cyrillic/cyrillicModel';

export const MODEL_CLASSES =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const MODEL_NAME = 'char_cnn.onnx · EMNIST CNN · 62 classes';
export const MODEL_NAMES: Record<HandLanguage, string> = {
  en: MODEL_NAME,
  ru: CYRILLIC_MODEL_NAME,
};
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
 * Handwriting AI Engine: runs two local character classifiers and routes each
 * segmented glyph to the active alphabet:
 *   • EN — the open-weights char_cnn.onnx (EMNIST CNN, 62 classes: 0-9, A-Z,
 *     a-z) with ONNX Runtime Web (WASM);
 *   • RU — an embedded CNN trained on CoMNIST (33 Cyrillic letters А-Я, Ё),
 *     int8-quantized and executed in TypeScript, no network request needed.
 * Both receive the same rasterized 28×28 white-on-black glyph and return real
 * softmax top-3 alternatives. The weights are served from this site; only the
 * pinned ONNX Runtime WASM binary is loaded from jsDelivr.
 */
export class HandwritingAIEngine {
  status: AiStatus = 'LOADING';
  lastError: string | null = null;
  language: HandLanguage = 'en';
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

  /** Switch the recognition alphabet. The Cyrillic model is always ready. */
  setLanguage(language: HandLanguage): void {
    if (this.language === language) return;
    this.language = language;
    if (this.status === 'PROCESSING') return;
    if (language === 'ru') {
      this.setStatus('READY', null);
      return;
    }
    if (this.session) this.setStatus('READY', null);
    else if (this.status === 'READY') this.setStatus('ERROR', this.lastError ?? 'AI model is not ready.');
    // LOADING / ERROR of the English model stays as it is.
  }

  async init(force = false): Promise<void> {
    if (force) {
      this.release();
    }
    if (this.session) {
      if (this.status !== 'PROCESSING' && this.language === 'en') this.setStatus('READY');
      return;
    }
    if (!this.initPromise) {
      this.setStatus('LOADING');
      this.initPromise = this.create().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.initPromise = null;
        // The Cyrillic model does not depend on ONNX Runtime: when it is the
        // active alphabet, keep it usable even if the English model failed.
        if (this.language === 'ru') this.setStatus('READY', message);
        else this.setStatus('ERROR', message);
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
    if (this.language === 'en') this.setStatus('READY', null);
  }

  private rasterize(strokes: Stroke[], bbox: BBox, aspect: number): Float32Array {
    // Strokes are stored in display-normalized space: x spans the camera
    // width, y spans the camera height. Multiply x by the viewport aspect so
    // both axes use the same unit; otherwise round letters on a wide screen
    // would be rasterized as tall narrow shapes and misread.
    const aspectX = clamp(aspect, 0.2, 6);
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
    const width = bbox.width * aspectX;
    const dim = Math.max(width, bbox.height, 0.006);
    const scale = GLYPH_BOX / dim;
    const offsetX = HI / 2 - ((bbox.minX + bbox.maxX) / 2) * aspectX * scale;
    const offsetY = HI / 2 - ((bbox.minY + bbox.maxY) / 2) * scale;

    for (const stroke of strokes) {
      const pts = stroke.points.map((p) => ({
        x: p.x * aspectX * scale + offsetX,
        y: p.y * scale + offsetY,
      }));
      if (pts.length === 0) continue;
      const tiny = stroke.bbox.width * aspectX * scale < STROKE_WIDTH * 0.4 && stroke.bbox.height * scale < STROKE_WIDTH * 0.4;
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

  async recognize(strokes: Stroke[], bbox: BBox, aspect = 1): Promise<RecognitionResult> {
    const language = this.language;
    if (language === 'en' && !this.session) await this.init();
    this.setStatus('PROCESSING');
    try {
      const input = this.rasterize(strokes, bbox, aspect);
      const started = performance.now();
      let logits: Float32Array;
      let classes: string;
      if (language === 'ru') {
        logits = classifyCyrillic(input);
        classes = CYRILLIC_CLASSES;
      } else {
        const session = this.session;
        if (!session) throw new Error('AI model is not ready.');
        const tensor = new ort.Tensor('float32', input, [1, 1, LO, LO]);
        const outputs = await session.run({ image: tensor });
        const logitsTensor = outputs.logits ?? outputs[Object.keys(outputs)[0]];
        if (!logitsTensor) throw new Error('The model returned no output tensor.');
        logits = logitsTensor.data as Float32Array;
        classes = MODEL_CLASSES;
      }
      const inferenceMs = performance.now() - started;
      if (logits.length !== classes.length) {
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

      const order = Array.from({ length: classes.length }, (_, i) => i).sort(
        (a, b) => probs[b] - probs[a],
      );
      const top = order.slice(0, 3);
      const alternatives: Alternative[] = top.map((idx, rank) => ({
        char: classes[idx],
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
      if (this.language === 'ru' || this.session) this.setStatus('READY');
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

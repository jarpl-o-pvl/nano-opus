import type {
  AiStatus,
  CameraDeviceInfo,
  ContactState,
  CurrentLetterView,
  FrameSample,
  HandLanguage,
  HandObservation,
  LandmarkPoint,
  NormPoint,
  Snapshot,
  Stroke,
  TipTrack,
  TrackingStatus,
  VisionStatus,
} from '../types';
import { CameraEngine } from './CameraEngine';
import { drawIdleBackground, drawPausedVideo, drawScene, type ScenePen } from './CameraRenderer';
import { CharacterRecognizer } from './CharacterRecognizer';
import { CharacterSegmenter } from './CharacterSegmenter';
import { ContactDetector } from './ContactDetector';
import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, PenTipTracker } from './PenTipTracker';
import { HandDetectionEngine } from './HandDetectionEngine';
import { MODEL_NAMES, HandwritingAIEngine } from './HandwritingAIEngine';
import { LiveStatistics } from './LiveStatistics';
import { PenDetectionEngine } from './PenDetectionEngine';
import { StrokeTracker } from './StrokeTracker';
import { SurfaceDetector } from './SurfaceDetector';
import { lerp } from './geometry';
import { displayToCss, makeViewTransform, rawToCss, rawToDisplay } from './view';
import { HISTORY_LENGTH } from './LiveStatistics';

interface LiveState {
  handDetected: boolean;
  penDetected: boolean;
  contact: ContactState;
  liftMm: number | null;
  track: TipTrack | null;
  handCss: NormPoint[] | null;
  penCss: ScenePen | null;
}

const emptyLive = (): LiveState => ({
  handDetected: false,
  penDetected: false,
  contact: 'UP',
  liftMm: null,
  track: null,
  handCss: null,
  penCss: null,
});

// Analysis frame size for pen/paper color segmentation. 320 px on the long side
// keeps thin pens and neutral barrels separable while staying real-time.
const LONG_FRAME_SIDE = 320;
const SNAPSHOT_INTERVAL_MS = 80;
const PEN_CONFIRM_FRAMES = 2;
const PEN_LOST_FRAMES = 2;
const MAX_STORED_STROKES = 600;

/**
 * Pen Motion Pipeline: owns the animation loop and connects every module:
 * Camera → HandDetection → PenDetection + Surface → PenTipTracker →
 * ContactDetector → StrokeTracker → CharacterSegmenter → CharacterRecognizer
 * (HandwritingAIEngine), with LiveStatistics and camera-scene rendering.
 * A failure in a vision or AI component never stops the UI loop.
 */
export class PenMotionPipeline {
  readonly camera = new CameraEngine();
  readonly hand = new HandDetectionEngine();
  readonly penDetector = new PenDetectionEngine();
  readonly tipTracker = new PenTipTracker();
  readonly surface = new SurfaceDetector();
  readonly contact = new ContactDetector();
  readonly stats = new LiveStatistics();
  readonly ai: HandwritingAIEngine;
  readonly recognizer: CharacterRecognizer;
  readonly segmenter: CharacterSegmenter;
  readonly strokes: StrokeTracker;

  private onSnapshot: (snapshot: Snapshot) => void;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private frameCanvas = document.createElement('canvas');
  private frameCtx: CanvasRenderingContext2D;
  private frameW = 0;
  private frameH = 0;

  private rafId = 0;
  private rafActive = false;
  private disposed = false;

  private running = false;
  private starting = false;
  private paused = false;
  private cameraReady = false;
  private cameraError: string | null = null;
  private visionStatus: VisionStatus = 'LOADING';
  private visionError: string | null = null;
  private visionLoading = false;
  private visionAttempt = 0;
  private handErrors = 0;
  private runtimeErrors = 0;

  private mirrored = false;
  private selectedDeviceId = '';
  private devices: CameraDeviceInfo[] = [];

  private sessionId = 0;
  private pathTick = 0;
  private viewportRevision = 0;
  private finalizedStrokes: Stroke[] = [];

  private elapsedAccum = 0;
  private activeSince = 0;
  private lastSnapshotAt = 0;

  private live = emptyLive();
  private smoothedHand: LandmarkPoint[] | null = null;
  private lastHandSeenAt = 0;
  private startToken = 0;
  private penSeenFrames = 0;
  private penMissFrames = 0;
  private penConfirmed = false;

  constructor(onSnapshot: (snapshot: Snapshot) => void) {
    this.onSnapshot = onSnapshot;
    const frameCtx = this.frameCanvas.getContext('2d', { willReadFrequently: true });
    if (!frameCtx) throw new Error('2D canvas is not available in this browser.');
    this.frameCtx = frameCtx;

    this.ai = new HandwritingAIEngine((_status: AiStatus, _error: string | null) => {
      this.requestSnapshot(true);
    });
    this.recognizer = new CharacterRecognizer(this.ai, () => {
      this.requestSnapshot(true);
    });
    this.segmenter = new CharacterSegmenter({
      onCharacter: (job) => {
        this.recognizer.enqueueCharacter(job.strokes, job.bbox, this.viewportAspect());
      },
      onSpace: () => {
        this.recognizer.enqueueSpace();
      },
    });
    this.strokes = new StrokeTracker((stroke) => {
      this.finalizedStrokes.push(stroke);
      if (this.finalizedStrokes.length > MAX_STORED_STROKES) {
        this.finalizedStrokes.splice(0, this.finalizedStrokes.length - MAX_STORED_STROKES);
      }
      this.segmenter.addStroke(stroke, this.viewportAspect());
      this.pathTick++;
      this.requestSnapshot(true);
    });

    this.camera.setDevicesHandler((devices) => {
      this.devices = devices;
      this.requestSnapshot(true);
    });
    this.camera.bindDeviceListener();
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  initEngines(): void {
    if (this.disposed) return;
    this.camera.bindDeviceListener();
    void this.camera.refreshDevices();
    void this.ai.init().catch(() => {
      // Status and error text are exposed through getters and snapshots.
    });
    this.ensureVision();
  }

  private ensureVision(): void {
    if (this.disposed || this.visionLoading || this.visionStatus === 'READY') return;
    this.visionLoading = true;
    this.visionStatus = 'LOADING';
    this.visionError = null;
    const attempt = ++this.visionAttempt;
    this.requestSnapshot(true);

    this.hand
      .init()
      .then(() => {
        if (attempt !== this.visionAttempt || this.disposed) return;
        this.visionStatus = 'READY';
        this.visionError = null;
        this.handErrors = 0;
      })
      .catch((error: unknown) => {
        if (attempt !== this.visionAttempt) return;
        this.visionStatus = 'ERROR';
        this.visionError = `Hand tracking model failed: ${
          error instanceof Error ? error.message : String(error)
        }`;
      })
      .finally(() => {
        if (attempt === this.visionAttempt) {
          this.visionLoading = false;
          this.requestSnapshot(true);
        }
      });
  }

  retryVision(): void {
    if (this.disposed || this.visionLoading) return;
    this.hand.close();
    this.visionStatus = 'LOADING';
    this.visionError = null;
    this.ensureVision();
  }

  attachVideo(video: HTMLVideoElement | null): void {
    this.video = video;
  }

  attachCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    if (!canvas) return;

    const updateSize = (w: number, h: number): void => {
      if (w < 1 || h < 1) return;
      this.cssW = w;
      this.cssH = h;
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(1, Math.round(w * this.dpr));
      const ph = Math.max(1, Math.round(h * this.dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      this.viewportRevision++;
      this.requestSnapshot(true);
    };

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateSize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    this.resizeObserver.observe(canvas);
    const rect = canvas.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    if (!this.rafActive) {
      this.rafActive = true;
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  private loop = (): void => {
    if (!this.rafActive) return;
    this.rafId = requestAnimationFrame(this.loop);
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx || this.cssW < 1 || this.cssH < 1) return;

    const now = performance.now();
    const video = this.video;
    const videoReady = !!video && video.readyState >= 2 && video.videoWidth > 0;

    if (this.running && this.cameraReady && videoReady && !this.paused) {
      try {
        this.processFrame(now, video as HTMLVideoElement, ctx);
      } catch (error) {
        this.runtimeErrors++;
        console.error('[Nano Opus] frame processing error:', error);
        if (this.runtimeErrors >= 3) {
          this.visionStatus = 'ERROR';
          this.visionError = `Live processing error: ${
            error instanceof Error ? error.message : String(error)
          }`;
          this.resetTrackingTransient();
          this.live = emptyLive();
        }
        this.requestSnapshot(true);
      }
      if (now - this.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) this.emitSnapshot(false);
    } else if (this.running && this.cameraReady && videoReady && this.paused) {
      const vt = makeViewTransform(
        this.cssW,
        this.cssH,
        (video as HTMLVideoElement).videoWidth,
        (video as HTMLVideoElement).videoHeight,
        this.mirrored,
      );
      if (vt) drawPausedVideo(ctx, this.dpr, vt, video);
    } else {
      drawIdleBackground(ctx, this.dpr, this.cssW, this.cssH);
    }
  };

  async start(): Promise<void> {
    if (this.disposed || this.running || this.starting) return;
    if (!this.video) {
      this.cameraError = 'The video surface is not ready. Reload the page and retry.';
      this.requestSnapshot(true);
      return;
    }
    const video = this.video;
    const token = ++this.startToken;
    this.starting = true;
    this.cameraError = null;
    this.requestSnapshot(true);

    try {
      const info = await this.camera.start(video, this.selectedDeviceId || undefined);
      if (token !== this.startToken || this.disposed) {
        this.camera.stop();
        return;
      }
      this.mirrored = info.mirrored;
      if (info.deviceId) this.selectedDeviceId = info.deviceId;
      this.cameraReady = true;
      this.running = true;
      this.paused = false;
      this.recognizer.setPaused(false);
      const now = performance.now();
      this.clearSession(now);
      this.sessionId++;
      this.stats.resetFrameClock();
      this.activeSince = now;
      this.elapsedAccum = 0;
      this.ensureVision();
    } catch (error) {
      if (token === this.startToken) {
        this.cameraError =
          error instanceof Error ? error.message : 'Camera start failed. Check the device and retry.';
        this.cameraReady = false;
        this.running = false;
      }
    } finally {
      if (token === this.startToken) {
        this.starting = false;
        this.requestSnapshot(true);
      }
    }
  }

  pauseResume(): void {
    if (!this.running) return;
    const now = performance.now();
    if (!this.paused) {
      this.elapsedAccum = this.elapsedMs(now);
      this.activeSince = 0;
      this.paused = true;
      this.recognizer.setPaused(true);
      this.finishActiveWork(now);
      this.resetTrackingTransient();
      this.stats.resetFrameClock();
    } else {
      this.paused = false;
      this.activeSince = now;
      this.recognizer.setPaused(false);
      this.stats.resetFrameClock();
    }
    this.requestSnapshot(true);
  }

  stop(): void {
    if (this.disposed) return;
    this.startToken++;
    const wasStarting = this.starting;
    this.starting = false;
    if (!this.running) {
      if (wasStarting) {
        this.camera.stop();
        this.requestSnapshot(true);
      }
      return;
    }
    const now = performance.now();
    this.finishActiveWork(now);
    this.elapsedAccum = this.elapsedMs(now);
    this.activeSince = 0;
    this.running = false;
    this.paused = false;
    this.cameraReady = false;
    this.camera.stop();
    this.recognizer.setPaused(false);
    this.resetTrackingTransient();
    this.live = emptyLive();
    this.surface.reset();
    this.stats.resetFrameClock();
    this.requestSnapshot(true);
  }

  reset(): void {
    if (this.disposed) return;
    this.startToken++;
    this.starting = false;
    this.cameraError = null;
    this.clearSession(performance.now());
    this.requestSnapshot(true);
  }

  async selectCamera(deviceId: string): Promise<void> {
    if (this.disposed || this.starting) return;
    this.selectedDeviceId = deviceId;
    if (!this.running || !this.video) {
      this.requestSnapshot(true);
      return;
    }
    const token = ++this.startToken;
    this.finishActiveWork(performance.now());
    this.resetTrackingTransient();
    this.live = emptyLive();
    this.cameraReady = false;
    this.requestSnapshot(true);
    try {
      const info = await this.camera.start(this.video, deviceId);
      if (token !== this.startToken || this.disposed) {
        this.camera.stop();
        return;
      }
      this.mirrored = info.mirrored;
      this.selectedDeviceId = info.deviceId || deviceId;
      this.cameraReady = true;
      this.cameraError = null;
      this.stats.resetFrameClock();
    } catch (error) {
      if (token !== this.startToken) return;
      this.cameraError =
        error instanceof Error ? error.message : 'Could not switch the camera.';
      this.cameraReady = false;
      this.running = false;
      this.paused = false;
      this.camera.stop();
      this.recognizer.setPaused(false);
    }
    this.requestSnapshot(true);
  }

  async retryAI(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ai.init(true);
      this.recognizer.retryErrored();
    } catch {
      // The engine has already published ERROR and its message.
    }
    this.requestSnapshot(true);
  }

  correctSlot(id: number, text: string): boolean {
    const changed = this.recognizer.correctSlot(id, text);
    if (changed) this.requestSnapshot(true);
    return changed;
  }

  /** Switch the recognition alphabet (EN: Latin + digits, RU: Cyrillic). */
  setLanguage(language: HandLanguage): void {
    if (this.disposed || this.ai.language === language) return;
    this.ai.setLanguage(language);
    this.requestSnapshot(true);
  }

  getStrokes(): Stroke[] {
    return this.finalizedStrokes;
  }

  getActiveStroke(): Stroke | null {
    return this.strokes.getActive();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.startToken++;
    this.rafActive = false;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.recognizer.setPaused(true);
    this.camera.dispose();
    this.hand.close();
    this.ai.release();
  }

  // ───────────────────────────── frame work ─────────────────────────────

  private processFrame(now: number, video: HTMLVideoElement, ctx: CanvasRenderingContext2D): void {
    const started = performance.now();
    const vt = makeViewTransform(
      this.cssW,
      this.cssH,
      video.videoWidth,
      video.videoHeight,
      this.mirrored,
    );
    if (!vt) return;

    let handObs: HandObservation | null = null;
    if (this.visionStatus === 'READY') {
      handObs = this.hand.detect(video, now);
      if (handObs.error) {
        this.handErrors++;
        if (this.handErrors >= 3) {
          this.visionStatus = 'ERROR';
          this.visionError = `Hand tracking failed: ${handObs.error}`;
          this.resetTrackingTransient();
          this.requestSnapshot(true);
        }
      } else {
        this.handErrors = 0;
      }
    }

    const rawHand =
      handObs?.detected && handObs.landmarks.length >= 21
        ? this.smoothHand(handObs.landmarks, now)
        : null;
    if (!rawHand) {
      this.smoothedHand = null;
      this.lastHandSeenAt = 0;
    }

    const handCss = rawHand ? rawHand.map((p) => rawToCss(p, vt)) : null;
    let activeStroke: Stroke | null = null;
    let renderPenCss: ScenePen | null = null;
    let renderHandCss: NormPoint[] | null = null;

    if (rawHand && handCss) {
      const frame = this.grabFrame(video);
      const penRaw = this.penDetector.analyze(frame, rawHand);
      // Temporal confirmation: the pen counts as detected only after it is
      // found in consecutive frames, and stays detected for a short grace
      // window so the overlay does not flicker. Everything else (overlay,
      // 'PEN DETECTED' chip) follows this confirmed state.
      const penConfirmed = this.confirmPen(penRaw.detected);
      const handScaleNorm = Math.max(
        0.035,
        Math.hypot(rawHand[5].x - rawHand[0].x, rawHand[5].y - rawHand[0].y),
      );
      const handScaleCssPx = Math.max(
        12,
        Math.hypot(handCss[5].x - handCss[0].x, handCss[5].y - handCss[0].y),
      );
      const anchors = [0, 5, 9, 13, 17].map((i) => handCss[i]);
      const track = this.tipTracker.update(
        {
          detected: penConfirmed && penRaw.detected,
          source: penRaw.source,
          tip: rawToDisplay(penRaw.tip, vt),
          bodyStart: rawToDisplay(penRaw.bodyStart, vt),
          bodyEnd: rawToDisplay(penRaw.bodyEnd, vt),
          width: penRaw.width,
          gripGapRatio: penRaw.gripGapRatio,
          handScaleCssPx,
          handAnchors: anchors,
        },
        now,
        this.cssW,
        this.cssH,
      );

      const surfaceObs = this.surface.analyze(frame, penRaw.tip, handScaleNorm, now);
      const contactObs = this.contact.update({
        handDetected: true,
        gapRatio: track.gripGapRatio,
        tip: track.tip,
        paperScore: surfaceObs.paperScore,
        surfaceDetected: surfaceObs.detected,
        handScaleCssPx,
        canvasCssH: this.cssH,
      });

      this.strokes.onFrame({
        handDetected: true,
        contact: contactObs.contact,
        tip: track.tip,
        now,
      });

      const bodyStartCss = displayToCss(track.bodyStart, vt);
      const tipCss = displayToCss(track.tip, vt);
      const bodyEndCss = displayToCss(track.bodyEnd, vt);
      const penCss: ScenePen = {
        tip: tipCss,
        bodyStart: bodyStartCss,
        bodyEnd: bodyEndCss,
        widthCss: track.width * vt.cssW,
        detected: track.detected,
        source: track.source,
      };

      this.live = {
        handDetected: true,
        penDetected: track.detected,
        contact: contactObs.contact,
        liftMm: contactObs.liftMm,
        track,
        handCss,
        penCss,
      };
      renderPenCss = penCss;
      renderHandCss = handCss;
      activeStroke = this.strokes.getActive();
    } else {
      this.tipTracker.update(null, now, this.cssW, this.cssH);
      this.contact.reset();
      this.strokes.onFrame({ handDetected: false, contact: 'UP', tip: null, now });
      this.penSeenFrames = 0;
      this.penMissFrames = 0;
      this.penConfirmed = false;
      this.live = emptyLive();
    }

    drawScene({
      ctx,
      dpr: this.dpr,
      vt,
      video,
      showVideo: true,
      handCss: renderHandCss,
      pen: renderPenCss,
      contact: renderPenCss ? this.live.contact : 'UP',
      strokes: this.finalizedStrokes,
      activeStroke,
      now,
    });

    const processingMs = performance.now() - started;
    this.stats.markFrameComplete(performance.now(), processingMs);
  }

  private confirmPen(rawDetected: boolean): boolean {
    if (rawDetected) {
      this.penMissFrames = 0;
      this.penSeenFrames++;
      if (this.penSeenFrames >= PEN_CONFIRM_FRAMES) this.penConfirmed = true;
    } else {
      this.penSeenFrames = 0;
      this.penMissFrames++;
      if (this.penMissFrames >= PEN_LOST_FRAMES) this.penConfirmed = false;
    }
    return this.penConfirmed;
  }

  /** Camera viewport aspect (width / height), used to keep glyph geometry isotropic. */
  private viewportAspect(): number {
    return this.cssW > 0 && this.cssH > 0 ? this.cssW / this.cssH : 1.6;
  }

  private smoothHand(raw: LandmarkPoint[], now: number): LandmarkPoint[] {
    const prev = this.smoothedHand;
    const jump = prev ? Math.hypot(raw[0].x - prev[0].x, raw[0].y - prev[0].y) : 1;
    if (!prev || prev.length !== raw.length || now - this.lastHandSeenAt > 280 || jump > 0.2) {
      this.smoothedHand = raw.map((p) => ({ ...p }));
    } else {
      const a = 0.68;
      this.smoothedHand = raw.map((p, i) => ({
        x: lerp(prev[i].x, p.x, a),
        y: lerp(prev[i].y, p.y, a),
        z: lerp(prev[i].z, p.z, a),
      }));
    }
    this.lastHandSeenAt = now;
    return this.smoothedHand;
  }

  private grabFrame(video: HTMLVideoElement): FrameSample {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let fw: number;
    let fh: number;
    if (vw >= vh) {
      fw = LONG_FRAME_SIDE;
      fh = Math.max(48, Math.round((LONG_FRAME_SIDE * vh) / vw));
    } else {
      fh = LONG_FRAME_SIDE;
      fw = Math.max(48, Math.round((LONG_FRAME_SIDE * vw) / vh));
    }
    if (this.frameW !== fw || this.frameH !== fh) {
      this.frameCanvas.width = fw;
      this.frameCanvas.height = fh;
      this.frameW = fw;
      this.frameH = fh;
    }
    this.frameCtx.drawImage(video, 0, 0, fw, fh);
    return {
      data: this.frameCtx.getImageData(0, 0, fw, fh),
      width: fw,
      height: fh,
    };
  }

  // ───────────────────────────── session helpers ─────────────────────────────

  private resetTrackingTransient(): void {
    this.tipTracker.reset();
    this.contact.reset();
    this.smoothedHand = null;
    this.lastHandSeenAt = 0;
    this.handErrors = 0;
    this.penSeenFrames = 0;
    this.penMissFrames = 0;
    this.penConfirmed = false;
  }

  private finishActiveWork(now: number): void {
    this.strokes.finalize(now);
    this.segmenter.flush();
  }

  private elapsedMs(now: number): number {
    return this.elapsedAccum + (this.activeSince > 0 ? Math.max(0, now - this.activeSince) : 0);
  }

  private clearSession(now: number): void {
    this.sessionId++;
    this.recognizer.reset();
    this.segmenter.reset();
    this.strokes.reset();
    this.finalizedStrokes = [];
    this.pathTick++;
    this.tipTracker.reset();
    this.contact.reset();
    this.surface.reset();
    this.stats.resetSession();
    this.live = emptyLive();
    this.smoothedHand = null;
    this.lastHandSeenAt = 0;
    this.handErrors = 0;
    this.penSeenFrames = 0;
    this.penMissFrames = 0;
    this.penConfirmed = false;
    this.runtimeErrors = 0;
    this.elapsedAccum = 0;
    this.activeSince = this.running && !this.paused ? now : 0;
  }

  // ───────────────────────────── snapshots ─────────────────────────────

  private requestSnapshot(force: boolean): void {
    if (this.disposed) return;
    const now = performance.now();
    if (!force && now - this.lastSnapshotAt < 70) return;
    this.emitSnapshot(force);
  }

  private emitSnapshot(force: boolean): void {
    if (this.disposed) return;
    const now = performance.now();
    if (!force && now - this.lastSnapshotAt < 70) return;
    this.lastSnapshotAt = now;

    if (this.running && !this.paused) {
      const live = this.live;
      this.stats.pushSample(
        {
          lift: live.handDetected ? live.liftMm : null,
          speed: live.handDetected && live.track ? live.track.speedMmS : null,
          handMotion: live.handDetected && live.track ? live.track.handMotionPx : null,
        },
        now,
      );
    }
    this.onSnapshot(this.buildSnapshot(now));
  }

  private buildSnapshot(now: number): Snapshot {
    const slots = this.recognizer.getSlots();
    const pending = this.segmenter.getPending();
    const nonSpace = slots.filter((slot) => !slot.isSpace);
    const doneCount = nonSpace.filter((slot) => slot.status === 'done').length;
    const total = nonSpace.length + (pending ? 1 : 0);

    let lastReadId: number | null = null;
    for (let i = nonSpace.length - 1; i >= 0; i--) {
      if (nonSpace[i].status === 'done') {
        lastReadId = nonSpace[i].id;
        break;
      }
    }

    let currentLetter: CurrentLetterView | null = null;
    if (pending) {
      currentLetter = {
        id: null,
        ordinal: nonSpace.length + 1,
        preview: true,
        status: 'writing',
        strokes: pending.strokes,
        text: '',
        confidence: 0,
        corrected: false,
      };
    } else {
      const last = nonSpace[nonSpace.length - 1];
      if (last) {
        currentLetter = {
          id: last.id,
          ordinal: last.ordinal,
          preview: false,
          status: last.status,
          strokes: last.strokes,
          text: last.text,
          confidence: last.confidence,
          corrected: last.corrected,
          error: last.error,
        };
      }
    }

    const live = this.live;
    const handNow = this.running && live.handDetected;
    const trackingStatus: TrackingStatus =
      !this.running || this.paused || !live.handDetected
        ? 'TRACKING LOST'
        : live.penDetected
          ? 'PEN DETECTED'
          : 'HAND DETECTED';

    const history = this.stats.snapshot();
    while (history.lift.length < HISTORY_LENGTH) {
      history.lift.unshift(null);
      history.speed.unshift(null);
      history.handMotion.unshift(null);
    }
    if (history.lift.length > HISTORY_LENGTH) {
      history.lift = history.lift.slice(-HISTORY_LENGTH);
      history.speed = history.speed.slice(-HISTORY_LENGTH);
      history.handMotion = history.handMotion.slice(-HISTORY_LENGTH);
    }

    const track = live.track;
    return {
      sessionId: this.sessionId,
      running: this.running,
      starting: this.starting,
      paused: this.paused,
      cameraReady: this.cameraReady,
      cameraError: this.cameraError,
      visionStatus: this.visionStatus,
      visionError: this.visionError,
      aiStatus: this.ai.status,
      aiError: this.ai.lastError,
      language: this.ai.language,
      modelName: MODEL_NAMES[this.ai.language],
      telemetry: {
        elapsedMs: this.elapsedMs(now),
        processingMs: this.stats.processingMs,
        fps: this.stats.fps,
        speedMmS: handNow && track ? track.speedMmS : null,
        contact: handNow ? live.contact : 'UP',
        liftMm: handNow ? live.liftMm : null,
        tipXmm: handNow && track ? track.tip.x * PAGE_WIDTH_MM : null,
        tipYmm: handNow && track ? track.tip.y * PAGE_HEIGHT_MM : null,
        tiltDeg: handNow && track ? track.tiltDeg : null,
        azimuthDeg: handNow && track ? track.azimuthDeg : null,
        handDetected: handNow,
        penDetected: handNow && live.penDetected,
        trackingStatus,
      },
      slots: slots.slice(),
      currentLetter,
      lastReadId,
      lettersDone: doneCount,
      lettersTotal: total,
      history,
      pathTick: this.pathTick,
      selectedDeviceId: this.selectedDeviceId,
      devices: this.devices.slice(),
      viewportRevision: this.viewportRevision,
      viewportAspect: this.viewportAspect(),
    };
  }
}

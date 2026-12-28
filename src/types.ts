export type ContactState = 'DOWN' | 'UP';
export type HandStatus = 'DETECTED' | 'LOST';
export type TrackingStatus = 'HAND DETECTED' | 'PEN DETECTED' | 'TRACKING LOST';
export type AiStatus = 'LOADING' | 'READY' | 'PROCESSING' | 'ERROR';
export type VisionStatus = 'LOADING' | 'READY' | 'ERROR';
export type SlotStatus = 'queued' | 'processing' | 'done' | 'error';
export type HandLanguage = 'en' | 'ru';

/** Normalized point in display space (0..1 on both axes). Time is ms from performance.now(). */
export interface NormPoint {
  x: number;
  y: number;
}

export interface TimedPoint extends NormPoint {
  t: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface Stroke {
  id: number;
  points: TimedPoint[];
  bbox: BBox;
  startedAt: number;
  endedAt: number;
  pathLength: number;
}

export interface LandmarkPoint {
  x: number;
  y: number;
  z: number;
}

export interface HandObservation {
  detected: boolean;
  landmarks: LandmarkPoint[];
  worldLandmarks: LandmarkPoint[];
  handedness: string;
  confidence: number;
  error?: string;
}

export interface FrameSample {
  data: ImageData;
  width: number;
  height: number;
}

export interface PenObservation {
  detected: boolean;
  /** Grip centre (raw normalized video coordinates). */
  grip: NormPoint;
  /** Writing tip from image contour, or the hand-derived estimate (raw normalized). */
  tip: NormPoint;
  bodyStart: NormPoint;
  bodyEnd: NormPoint;
  /** Normalized by source frame width. */
  width: number;
  elongation: number;
  area: number;
  handScale: number;
  gripGapRatio: number;
  source: 'image' | 'landmark';
}

export interface TipTrack {
  present: boolean;
  detected: boolean;
  source: 'image' | 'landmark';
  tip: NormPoint;
  bodyStart: NormPoint;
  bodyEnd: NormPoint;
  width: number;
  tiltDeg: number | null;
  azimuthDeg: number | null;
  directionDeg: number | null;
  speedMmS: number;
  handMotionPx: number;
  gripGapRatio: number;
  handScaleCssPx: number;
}

export interface ContactObservation {
  contact: ContactState;
  liftMm: number | null;
  surfaceDetected: boolean;
  paperScore: number;
}

export interface SurfaceObservation {
  detected: boolean;
  coverage: number;
  paperScore: number;
  top: number;
}

export interface Alternative {
  char: string;
  probability: number;
  rank: number;
}

export interface EditState {
  id: number;
  value: string;
}

export interface CharSlot {
  id: number;
  ordinal: number;
  /** True for word-space placeholders. */
  isSpace: boolean;
  strokes: Stroke[];
  bbox: BBox | null;
  /** Camera-viewport aspect (width / height) when the character was captured. */
  aspect: number;
  status: SlotStatus;
  text: string;
  confidence: number;
  alternatives: Alternative[];
  corrected: boolean;
  processingMs: number;
  error?: string;
}

export interface CurrentLetterView {
  id: number | null;
  ordinal: number;
  preview: boolean;
  status: SlotStatus | 'writing';
  strokes: Stroke[];
  text: string;
  confidence: number;
  corrected: boolean;
  error?: string;
}

export interface HistorySeries {
  lift: Array<number | null>;
  speed: Array<number | null>;
  handMotion: Array<number | null>;
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  facingMode: 'user' | 'environment' | null;
}

export interface CameraInfo {
  deviceId: string;
  label: string;
  mirrored: boolean;
}

export interface LiveTelemetry {
  elapsedMs: number;
  processingMs: number;
  fps: number;
  speedMmS: number | null;
  contact: ContactState;
  liftMm: number | null;
  tipXmm: number | null;
  tipYmm: number | null;
  tiltDeg: number | null;
  azimuthDeg: number | null;
  handDetected: boolean;
  penDetected: boolean;
  trackingStatus: TrackingStatus;
}

export interface Snapshot {
  sessionId: number;
  running: boolean;
  starting: boolean;
  paused: boolean;
  cameraReady: boolean;
  cameraError: string | null;
  visionStatus: VisionStatus;
  visionError: string | null;
  aiStatus: AiStatus;
  aiError: string | null;
  language: HandLanguage;
  modelName: string;
  telemetry: LiveTelemetry;
  slots: CharSlot[];
  currentLetter: CurrentLetterView | null;
  lastReadId: number | null;
  lettersDone: number;
  lettersTotal: number;
  history: HistorySeries;
  pathTick: number;
  selectedDeviceId: string;
  devices: CameraDeviceInfo[];
  viewportRevision: number;
  /** Current camera viewport aspect (width / height); used for isotropic glyph view. */
  viewportAspect: number;
}

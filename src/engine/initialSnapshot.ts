import type { Snapshot } from '../types';
import { MODEL_NAME } from './HandwritingAIEngine';
import { HISTORY_LENGTH } from './LiveStatistics';

const empty = () => new Array<number | null>(HISTORY_LENGTH).fill(null);

export function createInitialSnapshot(): Snapshot {
  return {
    sessionId: 0,
    running: false,
    starting: false,
    paused: false,
    cameraReady: false,
    cameraError: null,
    visionStatus: 'LOADING',
    visionError: null,
    aiStatus: 'LOADING',
    aiError: null,
    language: 'en',
    modelName: MODEL_NAME,
    telemetry: {
      elapsedMs: 0,
      processingMs: 0,
      fps: 0,
      speedMmS: null,
      contact: 'UP',
      liftMm: null,
      tipXmm: null,
      tipYmm: null,
      tiltDeg: null,
      azimuthDeg: null,
      handDetected: false,
      penDetected: false,
      trackingStatus: 'TRACKING LOST',
    },
    slots: [],
    currentLetter: null,
    lastReadId: null,
    lettersDone: 0,
    lettersTotal: 0,
    history: { lift: empty(), speed: empty(), handMotion: empty() },
    pathTick: 0,
    selectedDeviceId: '',
    devices: [],
    viewportRevision: 0,
    viewportAspect: 1.6,
  };
}

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandObservation, LandmarkPoint } from '../types';

const MEDIAPIPE_VERSION = '1.5.0';
const WASM_CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;

function emptyHandObservation(error?: string): HandObservation {
  return {
    detected: false,
    landmarks: [],
    worldLandmarks: [],
    handedness: '',
    confidence: 0,
    error,
  };
}

/**
 * Hand Detection Engine: MediaPipe HandLandmarker (VIDEO mode) on the live
 * camera frames. It returns 21 raw normalized landmarks per hand.
 */
export class HandDetectionEngine {
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<void> | null = null;
  private lastTimestamp = -1;
  private delegate: 'GPU' | 'CPU' = 'GPU';

  async init(): Promise<void> {
    if (this.landmarker) return;
    if (!this.initPromise) {
      this.initPromise = this.create().catch((error: unknown) => {
        this.initPromise = null;
        throw error;
      });
    }
    await this.initPromise;
  }

  private async create(): Promise<void> {
    const fileset = await FilesetResolver.forVisionTasks(WASM_CDN);
    const modelAssetPath = new URL('models/hand_landmarker.task', document.baseURI).href;
    const common = {
      runningMode: 'VIDEO' as const,
      numHands: 1,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55,
    };

    try {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        ...common,
        baseOptions: { modelAssetPath, delegate: 'GPU' },
      });
      this.delegate = 'GPU';
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        ...common,
        baseOptions: { modelAssetPath, delegate: 'CPU' },
      });
      this.delegate = 'CPU';
    }
  }

  get activeDelegate(): 'GPU' | 'CPU' {
    return this.delegate;
  }

  detect(video: HTMLVideoElement, timestampMs: number): HandObservation {
    if (!this.landmarker) return emptyHandObservation('Hand model is not ready.');
    if (video.readyState < 2) return emptyHandObservation();
    const ts = Math.max(Math.floor(timestampMs), this.lastTimestamp + 1);
    this.lastTimestamp = ts;
    try {
      const result = this.landmarker.detectForVideo(video, ts);
      const landmarks = result.landmarks?.[0];
      if (!landmarks || landmarks.length < 21) return emptyHandObservation();
      const world = result.worldLandmarks?.[0] ?? [];
      const category = result.handedness?.[0]?.[0] ?? result.handednesses?.[0]?.[0];
      return {
        detected: true,
        landmarks: landmarks.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        worldLandmarks: world.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        handedness: category?.categoryName ?? '',
        confidence: category?.score ?? 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown hand tracking error';
      return emptyHandObservation(message);
    }
  }

  close(): void {
    try {
      this.landmarker?.close();
    } catch {
      // Ignore cleanup errors on a closed landmarker.
    }
    this.landmarker = null;
    this.initPromise = null;
    this.lastTimestamp = -1;
  }
}

export type { LandmarkPoint };

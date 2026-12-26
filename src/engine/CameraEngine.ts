import type { CameraDeviceInfo, CameraInfo } from '../types';

export type CameraErrorCode =
  | 'insecure'
  | 'unsupported'
  | 'denied'
  | 'not-found'
  | 'busy'
  | 'overconstrained'
  | 'unknown';

export class CameraAccessError extends Error {
  code: CameraErrorCode;

  constructor(code: CameraErrorCode, message: string) {
    super(message);
    this.name = 'CameraAccessError';
    this.code = code;
  }
}

function guessFacing(label: string): 'user' | 'environment' | null {
  if (/front|user|facetime|face|selfie|передн|фронт/i.test(label)) return 'user';
  if (/back|rear|environment|world|задн|основн/i.test(label)) return 'environment';
  return null;
}

function describeCameraError(error: unknown): CameraAccessError {
  if (error instanceof CameraAccessError) return error;
  const name = error instanceof DOMException ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new CameraAccessError(
        'denied',
        'Camera permission was denied. Allow camera access in the browser address bar, then retry.',
      );
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return new CameraAccessError(
        'not-found',
        'No camera was found. Connect a camera and retry.',
      );
    case 'NotReadableError':
    case 'TrackStartError':
      return new CameraAccessError(
        'busy',
        'The camera is busy in another app or tab. Close that app, then retry.',
      );
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new CameraAccessError(
        'overconstrained',
        'This camera does not support the requested video mode. Pick another camera or retry.',
      );
    default:
      return new CameraAccessError(
        'unknown',
        `Could not start the camera${name ? ` (${name})` : ''}. Check the device and retry.`,
      );
  }
}

/**
 * Camera Engine: owns the MediaStream, device enumeration, facing mode and
 * mirrored-preview decision. It never serves recorded video.
 */
export class CameraEngine {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private devicesHandler: ((devices: CameraDeviceInfo[]) => void) | null = null;
  private boundDeviceChange: (() => void) | null = null;
  devices: CameraDeviceInfo[] = [];

  setDevicesHandler(handler: (devices: CameraDeviceInfo[]) => void): void {
    this.devicesHandler = handler;
  }

  private notifyDevices(): void {
    this.devicesHandler?.([...this.devices]);
  }

  bindDeviceListener(): void {
    if (this.boundDeviceChange || !navigator.mediaDevices?.addEventListener) return;
    this.boundDeviceChange = () => {
      void this.refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', this.boundDeviceChange);
  }

  async refreshDevices(): Promise<CameraDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      this.devices = [];
      this.notifyDevices();
      return [];
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const cams = all.filter((d) => d.kind === 'videoinput');
      this.devices = cams.map((d, i) => {
        const label = d.label || `Camera ${i + 1}`;
        return { deviceId: d.deviceId, label, facingMode: guessFacing(label) };
      });
      this.notifyDevices();
    } catch {
      // Enumeration can fail before permission is granted; keep the old list.
    }
    return this.devices;
  }

  async start(video: HTMLVideoElement, requestedDeviceId?: string): Promise<CameraInfo> {
    if (!window.isSecureContext) {
      throw new CameraAccessError(
        'insecure',
        'Camera access requires HTTPS or localhost. Open the GitHub Pages URL or run the app on localhost.',
      );
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new CameraAccessError(
        'unsupported',
        'This browser does not support camera capture. Use a current version of Chrome, Edge, Firefox or Safari.',
      );
    }

    this.stop();

    const base: MediaTrackConstraints = {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30, max: 60 },
    };
    const chosen = requestedDeviceId
      ? this.devices.find((d) => d.deviceId === requestedDeviceId)
      : undefined;

    let stream: MediaStream | null = null;
    try {
      if (requestedDeviceId) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { ...base, deviceId: { exact: requestedDeviceId } },
        });
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { ...base, facingMode: { ideal: 'environment' } },
        });
      }
    } catch (error) {
      const mapped = describeCameraError(error);
      const retrySimple =
        (mapped.code === 'overconstrained' || mapped.code === 'not-found') && !requestedDeviceId;
      if (retrySimple) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch (fallbackError) {
          throw describeCameraError(fallbackError);
        }
      } else {
        throw mapped;
      }
    }

    if (!stream) {
      throw new CameraAccessError('unknown', 'The browser returned an empty camera stream.');
    }

    this.stream = stream;
    this.video = video;
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try {
      await video.play();
    } catch {
      // Autoplay can still settle after loadedmetadata; the frame loop waits for readyState.
    }

    await this.refreshDevices();

    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    const actualDeviceId = settings.deviceId || requestedDeviceId || '';
    const actualLabel = track?.label || chosen?.label || 'Camera';
    const actualChosen =
      this.devices.find((d) => d.deviceId === actualDeviceId) ??
      this.devices.find((d) => d.label === actualLabel);
    const facing = settings.facingMode;
    let mirrored = false;
    if (facing === 'user') mirrored = true;
    else if (facing === 'environment') mirrored = false;
    else mirrored = (actualChosen?.facingMode ?? guessFacing(actualLabel)) === 'user';

    return { deviceId: actualDeviceId, label: actualLabel, mirrored };
  }

  stop(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      try {
        this.video.pause();
      } catch {
        // Ignore a video element that has already been torn down.
      }
      this.video.srcObject = null;
      this.video = null;
    }
  }

  dispose(): void {
    this.stop();
    if (this.boundDeviceChange && navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener('devicechange', this.boundDeviceChange);
    }
    this.boundDeviceChange = null;
    this.devicesHandler = null;
  }
}

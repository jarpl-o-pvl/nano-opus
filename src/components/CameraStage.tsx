import type { RefObject } from 'react';
import type { PenMotionActions } from '../hooks/usePenMotion';
import type { Snapshot } from '../types';
import { AlertIcon, CameraIcon, CrosshairIcon } from './icons';

interface CameraStageProps {
  snapshot: Snapshot;
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  actions: Pick<PenMotionActions, 'start' | 'retryAI' | 'retryVision'>;
}

function mm(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? 'n/a' : `${value.toFixed(digits)} mm`;
}

function deg(value: number | null): string {
  return value === null || !Number.isFinite(value) ? 'n/a' : `${Math.round(value)}°`;
}

function TelemetryPanel({ snapshot }: { snapshot: Snapshot }) {
  const t = snapshot.telemetry;
  const showTime = t.processingMs > 0;
  const handValue = t.handDetected ? 'DETECTED' : 'LOST';
  return (
    <aside className="telemetry" aria-label="Pen Motion Reader telemetry">
      <div className="tele-head">
        <h1 className="tele-title">
          PEN MOTION{' '}
          <br />
          READER
        </h1>
        <div className="tele-sub">
          <span>t {snapshot.running || snapshot.paused ? `${(t.elapsedMs / 1000).toFixed(2)}s` : '0.00s'}</span>
          <span>{t.fps > 0 ? `${Math.round(t.fps)} fps` : '— fps'}</span>
        </div>
      </div>

      <dl className="tele-rows">
        <div className="tele-row">
          <dt>TIME</dt>
          <dd>{showTime ? `${t.processingMs.toFixed(1)} ms` : '—'}</dd>
        </div>
        <div className="tele-row">
          <dt>SPEED</dt>
          <dd>{t.speedMmS === null ? 'n/a' : `${Math.round(t.speedMmS)} mm/s`}</dd>
        </div>
        <div className="tele-row">
          <dt>CONTACT</dt>
          <dd className={`val-contact ${t.contact === 'DOWN' ? 'is-down' : 'is-up'}`}>
            {t.contact}
          </dd>
        </div>
        <div className="tele-row">
          <dt>LIFT</dt>
          <dd>{mm(t.liftMm)}</dd>
        </div>
        <div className="tele-row">
          <dt>TIP X</dt>
          <dd>{mm(t.tipXmm)}</dd>
        </div>
        <div className="tele-row">
          <dt>TIP Y</dt>
          <dd>{mm(t.tipYmm)}</dd>
        </div>
        <div className="tele-row">
          <dt>TILT</dt>
          <dd>{deg(t.tiltDeg)}</dd>
        </div>
        <div className="tele-row">
          <dt>AZIMUTH</dt>
          <dd>{deg(t.azimuthDeg)}</dd>
        </div>
        <div className="tele-row">
          <dt>LETTERS</dt>
          <dd>
            {snapshot.lettersDone}/{snapshot.lettersTotal}
          </dd>
        </div>
        <div className="tele-row">
          <dt>HAND</dt>
          <dd className={t.handDetected ? 'val-ok' : snapshot.running ? 'val-bad' : 'val-dim'}>
            {handValue}
          </dd>
        </div>
      </dl>

      <div className="tele-foot">
        <span className="tele-foot-dot" />
        <span>LOCAL INFERENCE</span>
        <span className="tele-foot-sep">·</span>
        <span>{snapshot.aiStatus}</span>
      </div>
    </aside>
  );
}

export function CameraStage({ snapshot, videoRef, canvasRef, actions }: CameraStageProps) {
  const showIdle = !snapshot.running && !snapshot.starting;
  const hasErrorBanner =
    (snapshot.aiStatus === 'ERROR' && !showIdle) ||
    (snapshot.visionStatus === 'ERROR' && snapshot.running);

  return (
    <section className="stage" aria-label="Camera tracking">
      <div className="stage-view">
        <video
          ref={videoRef}
          className="camera-video"
          autoPlay
          muted
          playsInline
          aria-hidden="true"
        />
        <canvas ref={canvasRef} className="camera-canvas" aria-label="Live camera with hand and pen overlay" />

        {showIdle && !snapshot.cameraError && (
          <div className="stage-overlay">
            <div className="idle-card">
              <div className="idle-eyebrow">
                <span className="pulse-dot" />
                COMPUTER VISION / LIVE CAMERA
              </div>
              <div className="idle-icon">
                <CrosshairIcon size={34} />
              </div>
              <h2>Point. Write. Read.</h2>
              <p>
                Place the camera above the paper. Keep the pen tip and your grip in view. Write one
                character at a time.
              </p>
              <button type="button" className="btn btn-primary btn-lg" onClick={actions.start}>
                <CameraIcon size={15} />
                START CAMERA
              </button>
              <div className="idle-steps" aria-hidden="true">
                <span>01 ALLOW CAMERA</span>
                <span>02 SHOW HAND + PEN</span>
                <span>03 WRITE</span>
              </div>
            </div>
          </div>
        )}

        {showIdle && snapshot.cameraError && (
          <div className="stage-overlay">
            <div className="idle-card error-card" role="alert">
              <div className="idle-icon error">
                <AlertIcon size={30} />
              </div>
              <div className="idle-eyebrow error-eyebrow">CAMERA OFFLINE</div>
              <h2>Camera unavailable</h2>
              <p>{snapshot.cameraError}</p>
              <button type="button" className="btn btn-primary btn-lg" onClick={actions.start}>
                <CameraIcon size={15} />
                RETRY CAMERA
              </button>
              <p className="idle-fine">
                The live picture stays in this browser. Use HTTPS or localhost, and allow camera
                access when the browser asks.
              </p>
            </div>
          </div>
        )}

        {snapshot.starting && (
          <div className="stage-overlay">
            <div className="idle-card compact-card">
              <span className="spinner" aria-hidden="true" />
              <div className="idle-eyebrow">REQUESTING CAMERA</div>
              <p>Allow camera access in the browser prompt to start live tracking.</p>
            </div>
          </div>
        )}

        {snapshot.running && !snapshot.cameraReady && !snapshot.paused && (
          <div className="stage-overlay">
            <div className="idle-card compact-card">
              <span className="spinner" aria-hidden="true" />
              <div className="idle-eyebrow">SWITCHING CAMERA</div>
              <p>Waiting for the selected video device…</p>
            </div>
          </div>
        )}

        {snapshot.running && snapshot.paused && (
          <div className="paused-badge" role="status">
            PAUSED
            <span>processing on hold</span>
          </div>
        )}

        {snapshot.running && !snapshot.paused && snapshot.visionStatus === 'LOADING' && (
          <div className="stage-toast" role="status">
            <span className="spinner tiny" aria-hidden="true" />
            Loading hand tracking model…
          </div>
        )}

        {hasErrorBanner && (
          <div className="stage-banners">
            {snapshot.visionStatus === 'ERROR' && snapshot.running && (
              <div className="stage-banner" role="alert">
                <AlertIcon size={14} />
                <span>{snapshot.visionError ?? 'Hand tracking model failed.'}</span>
                <button type="button" className="banner-btn" onClick={actions.retryVision}>
                  RETRY VISION
                </button>
              </div>
            )}
            {snapshot.aiStatus === 'ERROR' && !showIdle && (
              <div className="stage-banner" role="alert">
                <AlertIcon size={14} />
                <span>{snapshot.aiError ?? 'Handwriting model failed to load.'}</span>
                <button type="button" className="banner-btn" onClick={actions.retryAI}>
                  RETRY AI
                </button>
              </div>
            )}
          </div>
        )}

        {snapshot.aiStatus === 'ERROR' && showIdle && (
          <div className="stage-banners">
            <div className="stage-banner" role="alert">
              <AlertIcon size={14} />
              <span>{snapshot.aiError ?? 'Handwriting model failed to load.'}</span>
              <button type="button" className="banner-btn" onClick={actions.retryAI}>
                RETRY AI
              </button>
            </div>
          </div>
        )}
      </div>

      <TelemetryPanel snapshot={snapshot} />
    </section>
  );
}

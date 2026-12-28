import type { PenMotionActions } from '../hooks/usePenMotion';
import type { Snapshot } from '../types';
import {
  CameraIcon,
  PauseIcon,
  PlayIcon,
  ResetIcon,
  StopIcon,
  TargetMark,
} from './icons';

interface TopBarProps {
  snapshot: Snapshot;
  actions: PenMotionActions;
}

function trackChip(snapshot: Snapshot): { text: string; tone: 'ok' | 'bad' | 'muted' | 'warn' } {
  if (snapshot.paused) return { text: 'PAUSED', tone: 'warn' };
  if (snapshot.starting) return { text: 'STARTING', tone: 'muted' };
  if (!snapshot.running) return { text: 'IDLE', tone: 'muted' };
  const status = snapshot.telemetry.trackingStatus;
  if (status === 'TRACKING LOST') {
    if (snapshot.visionStatus === 'LOADING') return { text: 'VISION LOADING', tone: 'warn' };
    if (snapshot.visionStatus === 'ERROR') return { text: 'VISION ERROR', tone: 'bad' };
    return { text: status, tone: 'bad' };
  }
  return { text: status, tone: 'ok' };
}

function aiTone(snapshot: Snapshot): 'ok' | 'bad' | 'warn' | 'muted' {
  if (snapshot.aiStatus === 'READY') return 'ok';
  if (snapshot.aiStatus === 'ERROR') return 'bad';
  if (snapshot.aiStatus === 'PROCESSING') return 'warn';
  return 'muted';
}

export function TopBar({ snapshot, actions }: TopBarProps) {
  const track = trackChip(snapshot);
  const selectedInList = snapshot.devices.some(
    (device) => device.deviceId === snapshot.selectedDeviceId,
  );

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">
          <TargetMark size={20} />
        </span>
        <span className="brand-name">NANO OPUS</span>
        <span className="brand-slash">/</span>
        <span className="brand-sub">PEN MOTION READER</span>
      </div>

      <div className="controls" role="group" aria-label="Session controls">
        <button
          type="button"
          className="btn btn-primary"
          onClick={actions.start}
          disabled={snapshot.running || snapshot.starting}
        >
          <PlayIcon size={11} />
          {snapshot.starting ? 'STARTING' : 'START'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={actions.pauseResume}
          disabled={!snapshot.running}
          title="Pause or resume processing. The camera stays connected."
        >
          <PauseIcon size={11} />
          {snapshot.paused ? 'RESUME' : 'PAUSE'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={actions.stop}
          disabled={!snapshot.running && !snapshot.starting}
          title="Stop the camera and processing"
        >
          <StopIcon size={10} />
          STOP
        </button>
        <button
          type="button"
          className="btn"
          onClick={actions.reset}
          title="Clear letters, strokes, graphs and timers"
        >
          <ResetIcon size={12} />
          RESET
        </button>
        <label className="camera-select" title="Select camera">
          <CameraIcon size={13} />
          <select
            aria-label="Select camera"
            value={selectedInList ? snapshot.selectedDeviceId : ''}
            onChange={(event) => actions.selectCamera(event.target.value)}
            disabled={snapshot.starting || snapshot.devices.length === 0}
          >
            <option value="">AUTO CAMERA</option>
            {snapshot.devices.map((device, index) => (
              <option key={device.deviceId || `camera-${index}`} value={device.deviceId}>
                {device.label || `Camera ${index + 1}`}
              </option>
            ))}
          </select>
        </label>
        <div className="lang-toggle" role="group" aria-label="Recognition alphabet">
          <button
            type="button"
            className={`lang-btn${snapshot.language === 'en' ? ' is-active' : ''}`}
            onClick={() => actions.setLanguage('en')}
            title="Latin letters and digits"
            aria-pressed={snapshot.language === 'en'}
          >
            EN
          </button>
          <button
            type="button"
            className={`lang-btn${snapshot.language === 'ru' ? ' is-active' : ''}`}
            onClick={() => actions.setLanguage('ru')}
            title="Русский алфавит: А–Я, Ё"
            aria-pressed={snapshot.language === 'ru'}
          >
            РУ
          </button>
        </div>
      </div>

      <div className="chips" aria-live="polite">
        <span className={`chip chip-ai tone-${aiTone(snapshot)}`} title="Local handwriting model status">
          <span className="chip-key">AI</span>
          {snapshot.aiStatus}
        </span>
        <span className={`chip chip-track tone-${track.tone}`} title="Hand and pen tracking status">
          <span className="chip-dot" />
          {track.text}
        </span>
      </div>
    </header>
  );
}

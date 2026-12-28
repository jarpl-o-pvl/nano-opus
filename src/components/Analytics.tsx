import { useCallback, useEffect, useRef } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type {
  Alternative,
  CharSlot,
  CurrentLetterView,
  EditState,
  Snapshot,
  Stroke,
} from '../types';
import { CheckIcon, CloseIcon } from './icons';

const TRACE_W = 320;
const TRACE_H = 36;

function formatPercent(probability: number): string {
  if (probability > 0 && probability < 0.005) return '<1%';
  return `${Math.round(probability * 100)}%`;
}

function drawLetterTrace(canvas: HTMLCanvasElement, strokes: Stroke[], aspect: number): void {
  const aspectX = Math.min(6, Math.max(0.2, aspect));
  const rect = canvas.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 2 || H < 2) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pw = Math.max(1, Math.round(W * dpr));
  const ph = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const all = strokes.flatMap((stroke) => stroke.points);
  if (all.length === 0) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of all) {
    const x = p.x * aspectX;
    if (x < minX) minX = x;
    if (p.y < minY) minY = p.y;
    if (x > maxX) maxX = x;
    if (p.y > maxY) maxY = p.y;
  }
  const bw = maxX - minX;
  const bh = maxY - minY;
  const dim = Math.max(bw, bh);
  const pad = Math.min(W, H) * 0.2;
  const scale =
    dim > 0.004
      ? Math.min(W - pad * 2, H - pad * 2) / dim
      : 1;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  // One dot (a tap) has no direction but still belongs on the motion view.
  const totalPoints = all.length;
  let seen = 0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowBlur = 6;
  ctx.shadowColor = 'rgba(0,0,0,0.45)';

  // Isotropic mapping: x is scaled by the camera aspect so circles stay round.
  const mapped = strokes.map((stroke) =>
    stroke.points.map((p) => ({
      x: W / 2 + (p.x * aspectX - cx) * scale,
      y: H / 2 + (p.y - cy) * scale,
    })),
  );

  for (let s = 0; s < mapped.length; s++) {
    const pts = mapped[s];
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      const t = totalPoints > 1 ? (seen + 0.5) / totalPoints : 0.5;
      const hue = 208 - 200 * t;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = `hsl(${hue} 88% 58%)`;
      ctx.fill();
      ctx.shadowBlur = 0;
      seen++;
      continue;
    }
    ctx.lineWidth = 3.8;
    for (let i = 1; i < pts.length; i++) {
      const t = totalPoints > 1 ? (seen + i) / (totalPoints - 1) : 0.5;
      const hue = 208 - 200 * Math.min(1, Math.max(0, t));
      ctx.strokeStyle = `hsl(${hue} 88% 58%)`;
      ctx.beginPath();
      ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
      ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
    seen += pts.length;
  }

  // Start marker (white) and current end marker (red), like a tracking trace.
  const first = mapped[0][0];
  const lastStroke = mapped[mapped.length - 1];
  const last = lastStroke[lastStroke.length - 1];
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.arc(first.x, first.y, 4.4, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(first.x, first.y, 2.1, 0, Math.PI * 2);
  ctx.fillStyle = '#152033';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(last.x, last.y, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = '#ff4b42';
  ctx.fill();
}

function LetterTrace({
  strokes,
  refresh,
  aspect,
}: {
  strokes: Stroke[];
  refresh: unknown;
  aspect: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) drawLetterTrace(canvas, strokes, aspect);
  }, [strokes, aspect]);
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawRef.current();
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw]);

  useEffect(() => {
    drawRef.current();
  }, [refresh, draw]);

  return <canvas ref={canvasRef} className="trace-canvas" aria-hidden="true" />;
}

function currentStatus(current: CurrentLetterView | null, snapshot: Snapshot): {
  label: string;
  tone: 'live' | 'warn' | 'ok' | 'bad' | 'muted';
} {
  if (snapshot.paused) return { label: 'PAUSED', tone: 'warn' };
  if (!current) {
    return snapshot.running
      ? { label: 'AWAITING PEN', tone: 'muted' }
      : { label: 'WAITING FOR CAMERA', tone: 'muted' };
  }
  if (current.preview) return { label: 'COLLECTING STROKES', tone: 'live' };
  if (current.status === 'queued') return { label: 'QUEUED FOR AI', tone: 'warn' };
  if (current.status === 'processing') return { label: 'PROCESSING…', tone: 'warn' };
  if (current.status === 'error') return { label: 'MODEL ERROR', tone: 'bad' };
  if (current.corrected) return { label: 'CORRECTED BY HAND', tone: 'warn' };
  return { label: `SHAPE MATCH #1 · ${formatPercent(current.confidence)}`, tone: 'ok' };
}

function CurrentLetterColumn({ snapshot }: { snapshot: Snapshot }) {
  const current = snapshot.currentLetter;
  const status = currentStatus(current, snapshot);
  const glyph = !current
    ? ''
    : current.preview || current.status === 'queued' || current.status === 'processing'
      ? '…'
      : current.status === 'error'
        ? '!'
        : current.text;

  return (
    <div className="an-col current-col">
      <div className="an-head">
        <span className="an-title">CURRENT LETTER</span>
        <span className="an-index">
          {current ? `#${String(current.ordinal).padStart(2, '0')}` : '#—'}
        </span>
      </div>
      <div className="current-body">
        <div className="trace-box">
          <LetterTrace
            strokes={current?.strokes ?? []}
            refresh={snapshot}
            aspect={snapshot.viewportAspect}
          />
          {glyph && (
            <span className={`trace-glyph${current?.preview ? ' is-preview' : ''}`} aria-hidden="true">
              {glyph}
            </span>
          )}
        </div>
        <div className="current-side">
          <div className={`current-status tone-${status.tone}`}>
            <span className="status-dot" />
            {status.label}
          </div>
          <div className="current-meta">
            {current?.preview
              ? `${current.strokes.length} stroke${current.strokes.length === 1 ? '' : 's'} · stroke view`
              : current
                ? 'stroke view · colour = time'
                : 'motion trace appears with the first stroke'}
          </div>
        </div>
      </div>
    </div>
  );
}

interface EditProps {
  editing: EditState | null;
  onStartEdit: (slot: CharSlot) => void;
  onEditValue: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
}

function LastLetterColumn({ snapshot, ...edit }: { snapshot: Snapshot } & EditProps) {
  let last: CharSlot | null = null;
  if (snapshot.lastReadId !== null) {
    last = snapshot.slots.find((slot) => slot.id === snapshot.lastReadId) ?? null;
  }
  const editingLast = !!last && edit.editing?.id === last.id;
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editingLast) return;
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [editingLast]);

  const submitEdit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (edit.editing && edit.editing.value.trim()) edit.onSaveEdit();
  };
  const onEditKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      edit.onCancelEdit();
    }
  };

  return (
    <div className="an-col last-col">
      <div className="an-head">
        <span className="an-title">LAST LETTER READ</span>
        {last && <span className="an-index">#{String(last.ordinal).padStart(2, '0')}</span>}
      </div>

      {editingLast && last && edit.editing && (
        <form className="edit-bar last-edit" onSubmit={submitEdit} aria-label="Correct letter">
          <span className="edit-label">EDIT #{String(last.ordinal).padStart(2, '0')}</span>
          <input
            ref={inputRef}
            className="edit-input"
            value={edit.editing.value}
            onChange={(event) => edit.onEditValue(event.target.value)}
            onKeyDown={onEditKeyDown}
            maxLength={1}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Corrected character"
          />
          <button
            type="submit"
            className="edit-btn save"
            disabled={!edit.editing.value.trim()}
            title="Save correction"
            aria-label="Save correction"
          >
            <CheckIcon size={13} />
          </button>
          <button
            type="button"
            className="edit-btn"
            onClick={edit.onCancelEdit}
            title="Cancel"
            aria-label="Cancel correction"
          >
            <CloseIcon size={12} />
          </button>
        </form>
      )}

      {!last ? (
        <div className="last-empty">
          <span className="last-empty-glyph">·</span>
          <span>{snapshot.running ? 'Awaiting the first decoded letter' : 'No decoded letters yet'}</span>
        </div>
      ) : (
        <>
          <div className="last-body">
            <button
              type="button"
              className={`last-glyph last-glyph-btn${editingLast ? ' is-editing' : ''}`}
              onClick={() => edit.onStartEdit(last as CharSlot)}
              title="Recognized letter · click to correct"
              aria-label={`Last decoded letter ${last.text}. Click to correct.`}
            >
              {last.text}
            </button>
            <div className="last-info">
              <div className="last-label">
                {last.corrected ? 'MANUAL CORRECTION' : 'SHAPE MATCH #1'}
              </div>
              <div className="last-sub">
                {last.corrected
                  ? `model top-1: ${last.alternatives[0]?.char ?? '—'}`
                  : `shape rank 1 · ${last.processingMs.toFixed(0)} ms`}
              </div>
              <div className="alts" aria-label="Top three model probabilities">
                {last.alternatives.map((alt: Alternative) => (
                  <div className="alt-row" key={`${alt.rank}-${alt.char}`}>
                    <span className="alt-char">{alt.char}</span>
                    <span className="alt-bar">
                      <span
                        className={`alt-fill${alt.rank === 1 ? ' is-top' : ''}`}
                        style={{ width: `${Math.max(2, alt.probability * 100)}%` }}
                      />
                    </span>
                    <span className="alt-pct">{formatPercent(alt.probability)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="last-note">closest shapes, from the isolated glyph · top-3 softmax</div>
        </>
      )}
    </div>
  );
}

function buildLinePath(values: Array<number | null>, max: number, w: number, h: number): string {
  const n = values.length;
  if (n === 0) return '';
  const pts: Array<{ x: number; y: number } | null> = values.map((value, i) => {
    if (value === null || !Number.isFinite(value)) return null;
    const x = n === 1 ? w : (i / (n - 1)) * w;
    const y = h - 1.5 - Math.min(1, Math.max(0, value / max)) * (h - 3);
    return { x, y };
  });

  const runs: Array<Array<{ x: number; y: number }>> = [];
  let run: Array<{ x: number; y: number }> = [];
  for (const p of pts) {
    if (p) {
      run.push(p);
    } else if (run.length > 0) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length > 0) runs.push(run);

  let d = '';
  for (const r of runs) {
    if (r.length < 2) continue;
    d += `M${r[0].x.toFixed(2)} ${r[0].y.toFixed(2)}`;
    for (let i = 0; i < r.length - 1; i++) {
      const p0 = r[Math.max(0, i - 1)];
      const p1 = r[i];
      const p2 = r[i + 1];
      const p3 = r[Math.min(r.length - 1, i + 2)];
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
  }
  return d;
}

interface MiniGraphProps {
  label: string;
  range: string;
  data: Array<number | null>;
  max: number;
  color: string;
  glow: string;
}

function MiniGraph({ label, range, data, max, color, glow }: MiniGraphProps) {
  const path = buildLinePath(data, max, TRACE_W, TRACE_H);
  return (
    <div className="graph-block">
      <div className="graph-head">
        <span className="graph-label">{label}</span>
        <span className="graph-range">{range}</span>
      </div>
      <div className="graph-plot">
        <svg
          viewBox={`0 0 ${TRACE_W} ${TRACE_H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {path && (
            <path
              d={path}
              fill="none"
              stroke={color}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              style={{ filter: `drop-shadow(0 0 3.5px ${glow})` }}
            />
          )}
        </svg>
      </div>
    </div>
  );
}

export function Analytics({ snapshot, ...edit }: { snapshot: Snapshot } & EditProps) {
  const h = snapshot.history;
  return (
    <section className="analytics" aria-label="Live analytics">
      <CurrentLetterColumn snapshot={snapshot} />
      <LastLetterColumn snapshot={snapshot} {...edit} />
      <div className="an-col graphs-col">
        <MiniGraph
          label="PEN LIFT"
          range="0–8 mm"
          data={h.lift}
          max={8}
          color="#5bd77a"
          glow="rgba(91, 215, 122, 0.55)"
        />
        <MiniGraph
          label="TIP SPEED"
          range="0–160 mm/s"
          data={h.speed}
          max={160}
          color="#3fb4ff"
          glow="rgba(63, 180, 255, 0.55)"
        />
        <MiniGraph
          label="HAND MOTION"
          range="0–24 px/frame"
          data={h.handMotion}
          max={24}
          color="#e879d0"
          glow="rgba(232, 121, 208, 0.55)"
        />
      </div>
    </section>
  );
}

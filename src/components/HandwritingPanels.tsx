import { useCallback, useEffect, useRef } from 'react';
import { drawRecoveredPath, drawWritingPaper } from '../engine/PenPathReconstructor';
import type { Snapshot, Stroke } from '../types';
import { TrashIcon } from './icons';

interface HandwritingPanelsProps {
  snapshot: Snapshot;
  getStrokes: () => Stroke[];
  getActiveStroke: () => Stroke | null;
  onClear: () => void;
}

function StrokeCanvas({
  snapshot,
  getStrokes,
  getActiveStroke,
  variant,
}: Pick<HandwritingPanelsProps, 'snapshot' | 'getStrokes' | 'getActiveStroke'> & {
  variant: 'writing' | 'recovered';
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const aspect = snapshot.viewportAspect;
    if (variant === 'writing') drawWritingPaper(canvas, getStrokes(), getActiveStroke(), aspect);
    else drawRecoveredPath(canvas, getStrokes(), getActiveStroke(), aspect);
  }, [getStrokes, getActiveStroke, variant, snapshot.viewportAspect]);
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // The snapshot advances at ~12 Hz; redraw with that cadence and on every
  // stroke/AI update. The renderer reads the live stroke arrays itself.
  useEffect(() => {
    draw();
  }, [draw, snapshot]);

  return (
    <canvas
      ref={canvasRef}
      className="recovered-canvas"
      aria-label={variant === 'writing' ? 'Writing paper with live pen ink' : 'Recovered pen path'}
    />
  );
}

/**
 * Two sheets of paper:
 *   1. WRITING PAPER — the sheet the person writes on: only the real pen ink
 *      is drawn here. Recognized letters are never written on the paper.
 *   2. RECOVERED PEN PATH — the technical trace of the same strokes.
 * Recognized characters are shown only in the bottom panels (CURRENT LETTER,
 * LAST LETTER READ).
 */
export function HandwritingPanels({
  snapshot,
  getStrokes,
  getActiveStroke,
  onClear,
}: HandwritingPanelsProps) {
  return (
    <section className="papers" aria-label="Handwriting analysis">
      <div className="paper decoded">
        <header className="paper-head">
          <span className="paper-title">WRITING PAPER</span>
          <span className="path-note">LIVE PEN INK · REAL STROKES</span>
        </header>
        <div className="decoded-body writing-body">
          <StrokeCanvas
            snapshot={snapshot}
            getStrokes={getStrokes}
            getActiveStroke={getActiveStroke}
            variant="writing"
          />
          {!snapshot.running && (
            <div className="writing-hint">
              This sheet shows what you write on paper. Press START CAMERA and write one
              character at a time — the recognized letter appears in CURRENT LETTER and LAST
              LETTER READ below.
            </div>
          )}
        </div>
      </div>

      <div className="paper recovered">
        <header className="paper-head">
          <span className="paper-title">RECOVERED PEN PATH</span>
          <div className="path-tools">
            <span className="path-note">PEN-UP BREAKS THE LINE</span>
            <ClearTraceButton onClear={onClear} />
          </div>
        </header>
        <div className="recovered-body">
          <StrokeCanvas
            snapshot={snapshot}
            getStrokes={getStrokes}
            getActiveStroke={getActiveStroke}
            variant="recovered"
          />
        </div>
      </div>
    </section>
  );
}

export function ClearTraceButton({ onClear }: { onClear: () => void }) {
  return (
    <button
      type="button"
      className="clear-btn"
      onClick={onClear}
      title="Clear the current session: path, letters, graphs and timers"
    >
      <TrashIcon size={10} />
      CLEAR
    </button>
  );
}

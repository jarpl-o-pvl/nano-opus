import { useCallback, useEffect, useRef } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { drawRecoveredPath } from '../engine/PenPathReconstructor';
import type { CharSlot, Snapshot, Stroke } from '../types';
import { CheckIcon, CloseIcon, TrashIcon } from './icons';

export interface EditState {
  id: number;
  value: string;
}

interface HandwritingPanelsProps {
  snapshot: Snapshot;
  getStrokes: () => Stroke[];
  getActiveStroke: () => Stroke | null;
  editing: EditState | null;
  onStartEdit: (slot: CharSlot) => void;
  onEditValue: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onClear: () => void;
}

function segmentClass(slot: CharSlot): string {
  if (slot.status === 'error') return 'seg-error';
  if (slot.status === 'queued' || slot.status === 'processing') return 'seg-pending';
  if (slot.corrected) return 'seg-corrected';
  if (slot.confidence >= 0.55) return 'seg-strong';
  if (slot.confidence >= 0.2) return 'seg-mid';
  return 'seg-visible';
}

function RecoveredPathCanvas({
  snapshot,
  getStrokes,
  getActiveStroke,
}: Pick<HandwritingPanelsProps, 'snapshot' | 'getStrokes' | 'getActiveStroke'>) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawRecoveredPath(canvas, getStrokes(), getActiveStroke());
  }, [getStrokes, getActiveStroke]);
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

  return <canvas ref={canvasRef} className="recovered-canvas" aria-label="Recovered pen path" />;
}

export function HandwritingPanels({
  snapshot,
  getStrokes,
  getActiveStroke,
  editing,
  onStartEdit,
  onEditValue,
  onSaveEdit,
  onCancelEdit,
  onClear,
}: HandwritingPanelsProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const editingId = editing?.id ?? null;

  useEffect(() => {
    if (editingId === null) return;
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [editingId]);

  const nonSpace = snapshot.slots.filter((slot) => !slot.isSpace);
  const preview = snapshot.currentLetter?.preview
    ? snapshot.currentLetter
    : null;
  const hasContent = snapshot.slots.length > 0 || preview !== null;
  const editingSlot =
    editing !== null ? snapshot.slots.find((slot) => slot.id === editing.id) ?? null : null;

  const submitEdit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editing && editing.value.trim()) onSaveEdit();
  };
  const onEditKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancelEdit();
    }
  };

  return (
    <section className="papers" aria-label="Handwriting analysis">
      <div className="paper decoded">
        <header className="paper-head">
          <span className="paper-title">DECODED HANDWRITING</span>
          <div className="legend" aria-label="Legend">
            <span>
              <i className="leg-dot leg-blue" />
              visible on page
            </span>
            <span>
              <i className="leg-dot leg-green" />
              shape #1
            </span>
            <span>
              <i className="leg-dot leg-teal" />
              shape top 3
            </span>
            <span>
              <i className="leg-dot leg-orange" />
              context
            </span>
          </div>
        </header>

        <div className="decoded-body">
          <div className="decoded-line" aria-live="polite" aria-label="Decoded handwriting text">
            {!hasContent && (
              <span className="paper-hint">
                {snapshot.running
                  ? 'Write one character at a time on paper. Each decoded letter appears here — click a letter to correct it.'
                  : 'Start the camera, then write one character at a time. Decoded letters appear here.'}
              </span>
            )}

            {snapshot.slots.map((slot) => {
              if (slot.isSpace) {
                return <span key={slot.id} className="glyph-space" aria-hidden="true" />;
              }
              if (slot.status === 'done') {
                return (
                  <button
                    key={slot.id}
                    type="button"
                    className={`glyph glyph-button${slot.corrected ? ' is-corrected' : ''}${
                      editing?.id === slot.id ? ' is-editing' : ''
                    }`}
                    onClick={() => onStartEdit(slot)}
                    title={`Letter #${slot.ordinal} · ${Math.round(slot.confidence * 100)}% · click to correct`}
                    aria-label={`Letter ${slot.ordinal}: ${slot.text}. Click to correct.`}
                  >
                    {slot.text}
                  </button>
                );
              }
              return (
                <span
                  key={slot.id}
                  className={`glyph glyph-wait${slot.status === 'error' ? ' is-error' : ''}`}
                  title={
                    slot.status === 'error'
                      ? slot.error ?? 'Recognition failed'
                      : slot.status === 'processing'
                        ? 'Recognition in progress'
                        : 'Waiting for AI'
                  }
                >
                  {slot.status === 'error' ? '!' : '·'}
                </span>
              );
            })}

            {preview && (
              <span className="glyph glyph-wait glyph-live" title="Collecting strokes for this letter">
                ·
              </span>
            )}

            {hasContent && <span className="decoded-caret" aria-hidden="true" />}
          </div>

          {editing && editingSlot && (
            <form className="edit-bar" onSubmit={submitEdit} aria-label="Correct letter">
              <span className="edit-label">EDIT #{String(editingSlot.ordinal).padStart(2, '0')}</span>
              <input
                ref={inputRef}
                className="edit-input"
                value={editing.value}
                onChange={(event) => onEditValue(event.target.value)}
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
                disabled={!editing.value.trim()}
                title="Save correction"
                aria-label="Save correction"
              >
                <CheckIcon size={13} />
              </button>
              <button
                type="button"
                className="edit-btn"
                onClick={onCancelEdit}
                title="Cancel"
                aria-label="Cancel correction"
              >
                <CloseIcon size={12} />
              </button>
            </form>
          )}
        </div>

        <div className="progress-row" aria-hidden="true">
          {nonSpace.map((slot) => (
            <span key={slot.id} className={`segment ${segmentClass(slot)}`} />
          ))}
          {preview && <span className="segment seg-live" />}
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
          <RecoveredPathCanvas
            snapshot={snapshot}
            getStrokes={getStrokes}
            getActiveStroke={getActiveStroke}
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

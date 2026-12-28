import type { Stroke } from '../types';

const INK = 'rgba(24, 62, 148, 0.93)';
const INK_ACTIVE = 'rgba(28, 72, 170, 0.97)';
const PAPER_INK = 'rgba(22, 48, 118, 0.9)';
const PAPER_INK_ACTIVE = 'rgba(26, 60, 146, 0.96)';

interface Fit {
  scale: number;
  ox: number;
  oy: number;
  aspect: number;
}

/**
 * Stroke points are stored in display-normalized space (x across the camera
 * width, y across the camera height). On a wide camera view the two axes have
 * different physical units, so multiply x by the viewport aspect before
 * fitting; then a circle drawn on screen stays a circle on paper.
 */
function fitStrokes(
  strokes: Stroke[],
  active: Stroke | null,
  W: number,
  H: number,
  aspect: number,
): Fit | null {
  const aspectX = Math.min(6, Math.max(0.2, aspect));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  const visit = (stroke: Stroke): void => {
    for (const p of stroke.points) {
      const x = p.x * aspectX;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      count++;
    }
  };
  for (const stroke of strokes) visit(stroke);
  if (active) visit(active);
  if (count === 0) return null;

  const pad = Math.min(10, H * 0.12);
  const bw = Math.max(maxX - minX, 1e-4);
  const bh = Math.max(maxY - minY, 1e-4);
  const sx = (W - pad * 2) / bw;
  const sy = (H - pad * 2) / bh;
  // Auto-fit the written strokes, with a zoom limit so tiny marks (dots,
  // accents) do not blow up to fill the whole sheet.
  let scale = Math.min(sx, sy, (H - pad * 2) / 0.05);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    scale,
    ox: W / 2 - cx * scale,
    oy: H / 2 - cy * scale,
    aspect: aspectX,
  };
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  fit: Fit,
  color: string,
  width: number,
): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    ctx.beginPath();
    ctx.arc(p.x * fit.aspect * fit.scale + fit.ox, p.y * fit.scale + fit.oy, width * 0.82, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.beginPath();
  for (let i = 0; i < stroke.points.length; i++) {
    const p = stroke.points[i];
    const x = p.x * fit.aspect * fit.scale + fit.ox;
    const y = p.y * fit.scale + fit.oy;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function prepareCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 2 || H < 2) return null;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.max(1, Math.round(W * dpr));
  const targetH = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  return { ctx, W, H };
}

/**
 * Writing-paper renderer: draws the real pen ink on the ruled sheet — what the
 * person wrote. It never draws recognized characters.
 */
export function drawWritingPaper(
  canvas: HTMLCanvasElement,
  strokes: Stroke[],
  active: Stroke | null,
  aspect = 1,
): void {
  const prepared = prepareCanvas(canvas);
  if (!prepared) return;
  const { ctx, W, H } = prepared;
  const fit = fitStrokes(strokes, active, W, H, aspect);
  if (!fit) return;

  for (const stroke of strokes) drawStroke(ctx, stroke, fit, PAPER_INK, 2.8);
  if (active) {
    drawStroke(ctx, active, fit, PAPER_INK_ACTIVE, 3);
    const last = active.points[active.points.length - 1];
    if (last) {
      const x = last.x * fit.aspect * fit.scale + fit.ox;
      const y = last.y * fit.scale + fit.oy;
      ctx.beginPath();
      ctx.arc(x, y, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 2.1, 0, Math.PI * 2);
      ctx.fillStyle = '#e3473f';
      ctx.fill();
    }
  }
}

/**
 * Pen Path Reconstructor renderer: draws every finalized stroke in order and
 * the active stroke on top. Each stroke starts a new sub-path, so a pen-up
 * (even if the hand later returns to the same spot) always stays a visible gap.
 */
export function drawRecoveredPath(
  canvas: HTMLCanvasElement,
  strokes: Stroke[],
  active: Stroke | null,
  aspect = 1,
): void {
  const prepared = prepareCanvas(canvas);
  if (!prepared) return;
  const { ctx, W, H } = prepared;
  const fit = fitStrokes(strokes, active, W, H, aspect);
  if (!fit) return;

  for (const stroke of strokes) drawStroke(ctx, stroke, fit, INK, 3.2);
  if (active) {
    drawStroke(ctx, active, fit, INK_ACTIVE, 3.2);
    const last = active.points[active.points.length - 1];
    if (last) {
      const x = last.x * fit.aspect * fit.scale + fit.ox;
      const y = last.y * fit.scale + fit.oy;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = '#e3473f';
      ctx.fill();
    }
  }
}

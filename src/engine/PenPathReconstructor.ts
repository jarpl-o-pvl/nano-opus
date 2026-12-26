import type { Stroke } from '../types';

const INK = 'rgba(24, 62, 148, 0.93)';
const INK_ACTIVE = 'rgba(28, 72, 170, 0.97)';

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  W: number,
  H: number,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.points.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke.points[0].x * W, stroke.points[0].y * H, 2.6, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.beginPath();
  for (let i = 0; i < stroke.points.length; i++) {
    const x = stroke.points[i].x * W;
    const y = stroke.points[i].y * H;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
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
): void {
  const rect = canvas.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  if (W < 2 || H < 2) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.max(1, Math.round(W * dpr));
  const targetH = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  for (const stroke of strokes) drawStroke(ctx, stroke, W, H, INK);
  if (active) {
    drawStroke(ctx, active, W, H, INK_ACTIVE);
    const last = active.points[active.points.length - 1];
    const x = last.x * W;
    const y = last.y * H;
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

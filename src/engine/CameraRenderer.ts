import type { ContactState, NormPoint, Stroke } from '../types';
import { clamp, lerp } from './geometry';
import { displayToCss, type ViewTransform } from './view';

export interface ScenePen {
  tip: NormPoint;
  bodyStart: NormPoint;
  bodyEnd: NormPoint;
  /** CSS pixels. */
  widthCss: number;
  detected: boolean;
  source: 'image' | 'landmark';
}

export interface SceneInput {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  vt: ViewTransform;
  video: HTMLVideoElement | null;
  showVideo: boolean;
  /** Smoothed hand landmarks already mapped to CSS pixels. */
  handCss: NormPoint[] | null;
  pen: ScenePen | null;
  contact: ContactState;
  strokes: Stroke[];
  activeStroke: Stroke | null;
  now: number;
}

const COLORS = {
  white: '#f7f7f7',
  orange: '#ff8b3d',
  yellow: '#ffd23f',
  green: '#58d477',
  cyan: '#42b9ef',
  pink: '#e879d0',
  blueInk: 'rgba(47, 108, 255, 0.82)',
  blueInkActive: 'rgba(73, 130, 255, 0.96)',
};

const FINGER_CHAINS: Array<{ indices: number[]; color: string }> = [
  { indices: [0, 1, 2, 3, 4], color: COLORS.orange },
  { indices: [5, 6, 7, 8], color: COLORS.yellow },
  { indices: [9, 10, 11, 12], color: COLORS.green },
  { indices: [13, 14, 15, 16], color: COLORS.cyan },
  { indices: [17, 18, 19, 20], color: COLORS.pink },
];

const PALM_EDGES: Array<[number, number]> = [
  [0, 5],
  [5, 9],
  [9, 13],
  [13, 17],
  [0, 17],
];

function jointColor(index: number): string {
  if (index === 0) return COLORS.white;
  if (index <= 4) return COLORS.orange;
  if (index <= 8) return COLORS.yellow;
  if (index <= 12) return COLORS.green;
  if (index <= 16) return COLORS.cyan;
  return COLORS.pink;
}

export function drawIdleBackground(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  W: number,
  H: number,
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#07090c';
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W * 0.5, H * 0.46, 0, W * 0.5, H * 0.46, Math.max(W, H) * 0.62);
  glow.addColorStop(0, 'rgba(39, 57, 86, 0.32)');
  glow.addColorStop(0.55, 'rgba(14, 20, 30, 0.16)');
  glow.addColorStop(1, 'rgba(4, 5, 7, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  const step = 32;
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(150, 180, 220, 0.045)';
  ctx.beginPath();
  for (let x = 0.5; x < W; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  for (let y = 0.5; y < H; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();

  // Quiet registration marks in the corners, like a measurement viewport.
  ctx.strokeStyle = 'rgba(200, 220, 245, 0.16)';
  ctx.lineWidth = 1;
  const m = 22;
  const l = 12;
  const corners: Array<[number, number, number, number]> = [
    [m, m, 1, 1],
    [W - m, m, -1, 1],
    [m, H - m, 1, -1],
    [W - m, H - m, -1, -1],
  ];
  for (const [x, y, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x + sx * l, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + sy * l);
    ctx.stroke();
  }
}

function drawVideoOnly(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  vt: ViewTransform,
  video: HTMLVideoElement | null,
): void {
  const W = vt.cssW;
  const H = vt.cssH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#07090c';
  ctx.fillRect(0, 0, W, H);
  if (!video || video.readyState < 2) return;
  ctx.save();
  if (vt.mirrored) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    video,
    vt.offX,
    vt.offY,
    vt.videoW * vt.scale,
    vt.videoH * vt.scale,
  );
  ctx.restore();
}

/** Paused preview: live camera picture without detection overlays. */
export function drawPausedVideo(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  vt: ViewTransform,
  video: HTMLVideoElement | null,
): void {
  drawVideoOnly(ctx, dpr, vt, video);
}

function polyline(
  ctx: CanvasRenderingContext2D,
  pts: NormPoint[],
  color: string,
  width: number,
  alpha: number,
): void {
  if (pts.length < 2) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}

function drawInkTail(
  ctx: CanvasRenderingContext2D,
  vt: ViewTransform,
  strokes: Stroke[],
  active: Stroke | null,
  now: number,
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(40, 95, 230, 0.55)';
  ctx.shadowBlur = 7;
  for (let i = Math.max(0, strokes.length - 4); i < strokes.length; i++) {
    const stroke = strokes[i];
    const age = now - stroke.endedAt;
    if (age > 2400) continue;
    const alpha = clamp(1 - age / 2400, 0.18, 1) * 0.82;
    const pts = stroke.points.map((p) => displayToCss(p, vt));
    polyline(ctx, pts, COLORS.blueInk, 2.6, alpha);
  }
  if (active) {
    const pts = active.points.map((p) => displayToCss(p, vt));
    polyline(ctx, pts, COLORS.blueInkActive, 2.9, 1);
  }
  ctx.restore();
}

function drawPenGhost(ctx: CanvasRenderingContext2D, pen: ScenePen): void {
  const sx = pen.bodyStart.x;
  const sy = pen.bodyStart.y;
  const ex = pen.tip.x;
  const ey = pen.tip.y;
  const dx = ex - sx;
  const dy = ey - sy;
  const len = Math.hypot(dx, dy);
  if (len < 24) return;
  const angle = Math.atan2(dy, dx);
  const ux = dx / len;
  const uy = dy / len;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (!pen.detected) {
    // Landmark-only fallback: show the inferred pen axis as a light dashed guide.
    ctx.strokeStyle = 'rgba(107, 211, 255, 0.62)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const half = clamp(pen.widthCss, 13, 62) / 2;
  const tipHalf = half * 0.42;

  // Translucent pen barrel: a tapered capsule from the visible far end to the tip.
  ctx.beginPath();
  ctx.arc(ex, ey, tipHalf, angle - Math.PI / 2, angle + Math.PI / 2, false);
  ctx.arc(sx, sy, half, angle + Math.PI / 2, angle + (3 * Math.PI) / 2, false);
  ctx.closePath();
  const fill = ctx.createLinearGradient(sx, sy, ex, ey);
  fill.addColorStop(0, 'rgba(86, 64, 220, 0.46)');
  fill.addColorStop(0.6, 'rgba(62, 48, 182, 0.34)');
  fill.addColorStop(1, 'rgba(42, 42, 158, 0.22)');
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = 'rgba(103, 215, 255, 0.96)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Cross-section rings make the translucent barrel read as a 3D pen overlay.
  ctx.strokeStyle = 'rgba(128, 225, 255, 0.86)';
  ctx.lineWidth = 1.25;
  const rings = 9;
  for (let i = 0; i < rings; i++) {
    const t = 0.08 + (i / (rings - 1)) * 0.76;
    const r = lerp(half, tipHalf, t);
    const cx = sx + ux * len * t;
    const cy = sy + uy * len * t;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 0.42, r * 0.98, angle, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Centre line of the pen body.
  ctx.strokeStyle = 'rgba(226, 248, 255, 0.88)';
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  ctx.moveTo(sx + ux * half * 0.9, sy + uy * half * 0.9);
  ctx.lineTo(ex - ux * tipHalf * 0.9, ey - uy * tipHalf * 0.9);
  ctx.stroke();
  ctx.restore();
}

function drawSkeleton(ctx: CanvasRenderingContext2D, pts: NormPoint[]): void {
  if (pts.length < 21) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Dark under-strokes keep the rig readable on both light and dark video.
  const strokeLine = (a: NormPoint, b: NormPoint, color: string, width: number): void => {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.lineWidth = width + 2.6;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  };

  for (const [a, b] of PALM_EDGES) {
    strokeLine(pts[a], pts[b], 'rgba(247, 247, 247, 0.93)', 2.6);
  }
  for (const finger of FINGER_CHAINS) {
    for (let i = 0; i < finger.indices.length - 1; i++) {
      strokeLine(
        pts[finger.indices[i]],
        pts[finger.indices[i + 1]],
        finger.color,
        2.9,
      );
    }
  }

  for (let i = 0; i < 21; i++) {
    const p = pts[i];
    const color = jointColor(i);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5.6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.8, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x - 1.05, p.y - 1.05, 1.35, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.fill();
  }
  ctx.restore();
}

function drawReticle(
  ctx: CanvasRenderingContext2D,
  tip: NormPoint,
  contact: ContactState,
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
  ctx.shadowBlur = 5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(tip.x + Math.cos(a) * 12, tip.y + Math.sin(a) * 12);
    ctx.lineTo(tip.x + Math.cos(a) * 18, tip.y + Math.sin(a) * 18);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 2.7, 0, Math.PI * 2);
  ctx.fillStyle = contact === 'DOWN' ? '#ff4d43' : 'rgba(255,255,255,0.96)';
  ctx.fill();
  ctx.restore();
}

/** Draw one complete camera frame: video, real stroke tail, pen, skeleton, reticle. */
export function drawScene(input: SceneInput): void {
  const { ctx, dpr, vt, video, showVideo, handCss, pen, contact, strokes, activeStroke, now } = input;
  drawVideoOnly(ctx, dpr, vt, showVideo ? video : null);

  if (showVideo) {
    drawInkTail(ctx, vt, strokes, activeStroke, now);
    if (pen) drawPenGhost(ctx, pen);
    if (handCss) drawSkeleton(ctx, handCss);
    if (pen) drawReticle(ctx, pen.tip, contact);
  }
}

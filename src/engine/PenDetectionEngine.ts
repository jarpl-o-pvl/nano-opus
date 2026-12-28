import type { FrameSample, LandmarkPoint, NormPoint, PenObservation } from '../types';
import { clamp, hsvFromRgb } from './geometry';

interface Component {
  pixels: number[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  contrast: number;
}

interface PcaResult {
  cx: number;
  cy: number;
  axisX: number;
  axisY: number;
  length: number;
  width: number;
  endpointA: NormPoint;
  endpointB: NormPoint;
}

type Cue = 'color' | 'dark' | 'light';

interface Candidate {
  pca: PcaResult;
  score: number;
  near: NormPoint;
  far: NormPoint;
  elongation: number;
  area: number;
}

const emptyObservation = (gripGapRatio = 0, handScale = 0): PenObservation => ({
  detected: false,
  grip: { x: 0, y: 0 },
  tip: { x: 0, y: 0 },
  bodyStart: { x: 0, y: 0 },
  bodyEnd: { x: 0, y: 0 },
  width: 0,
  elongation: 0,
  area: 0,
  handScale,
  gripGapRatio,
  source: 'landmark',
});

function norm3(x: number, y: number): NormPoint {
  const m = Math.hypot(x, y) || 1;
  return { x: x / m, y: y / m };
}

function pcaComponent(
  comp: Component,
  roiX: number,
  roiY: number,
  roiW: number,
  frameW: number,
  frameH: number,
): PcaResult | null {
  const n = comp.area;
  if (n < 3) return null;
  // Pixel indices are row-major inside the ROI, so x = idx % roiW.
  let mx = 0;
  let my = 0;
  for (const idx of comp.pixels) {
    mx += idx % roiW;
    my += Math.floor(idx / roiW);
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const idx of comp.pixels) {
    const lx = (idx % roiW) - mx;
    const ly = Math.floor(idx / roiW) - my;
    sxx += lx * lx;
    syy += ly * ly;
    sxy += lx * ly;
  }
  sxx /= n;
  syy /= n;
  sxy /= n;
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const axisX = Math.cos(angle);
  const axisY = Math.sin(angle);
  let minProj = Infinity;
  let maxProj = -Infinity;
  let minPerp = Infinity;
  let maxPerp = -Infinity;
  for (const idx of comp.pixels) {
    const lx = (idx % roiW) - mx;
    const ly = Math.floor(idx / roiW) - my;
    const proj = lx * axisX + ly * axisY;
    const perp = -lx * axisY + ly * axisX;
    if (proj < minProj) minProj = proj;
    if (proj > maxProj) maxProj = proj;
    if (perp < minPerp) minPerp = perp;
    if (perp > maxPerp) maxPerp = perp;
  }
  const length = maxProj - minProj;
  const width = Math.max(1, maxPerp - minPerp);
  const cx = roiX + mx;
  const cy = roiY + my;
  return {
    cx,
    cy,
    axisX,
    axisY,
    length,
    width,
    endpointA: {
      x: (cx - axisX * minProj) / frameW,
      y: (cy - axisY * minProj) / frameH,
    },
    endpointB: {
      x: (cx + axisX * maxProj) / frameW,
      y: (cy + axisY * maxProj) / frameH,
    },
  };
}

/** Connected components (8-connectivity) of a binary ROI mask. */
function components(
  mask: Uint8Array,
  rw: number,
  rh: number,
  contrast: Float32Array | null,
): Component[] {
  const visited = new Uint8Array(rw * rh);
  const stack: number[] = [];
  const out: Component[] = [];
  const total = rw * rh;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const start = y * rw + x;
      if (!mask[start] || visited[start]) continue;
      const comp: Component = {
        pixels: [],
        area: 0,
        minX: x,
        minY: y,
        maxX: x,
        maxY: y,
        contrast: 0,
      };
      visited[start] = 1;
      stack.length = 0;
      stack.push(start);
      while (stack.length > 0) {
        const cur = stack.pop() as number;
        comp.pixels.push(cur);
        comp.area++;
        if (contrast) comp.contrast += contrast[cur];
        const cx = cur % rw;
        const cy = Math.floor(cur / rw);
        if (cx < comp.minX) comp.minX = cx;
        if (cx > comp.maxX) comp.maxX = cx;
        if (cy < comp.minY) comp.minY = cy;
        if (cy > comp.maxY) comp.maxY = cy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= rh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= rw) continue;
            const nb = ny * rw + nx;
            if (nb < 0 || nb >= total) continue;
            if (mask[nb] && !visited[nb]) {
              visited[nb] = 1;
              stack.push(nb);
            }
          }
        }
      }
      if (comp.contrast > 0 && comp.area > 0) comp.contrast /= comp.area;
      out.push(comp);
    }
  }
  return out;
}

function medianFromHistogram(hist: Uint32Array, count: number): number {
  if (count <= 0) return 128;
  const target = count / 2;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}

/**
 * Pen Detection Engine: real per-frame segmentation inside a hand-centred ROI
 * using three independent cues:
 *   • color  — saturated ink (green, cyan, blue, violet, magenta, red/pink);
 *   • dark   — neutral dark barrels (black, grey, dark blue, brown) that are
 *              clearly darker than the local background;
 *   • light  — bright barrels (silver, white, transparent) on darker surfaces.
 * Skin-coloured pixels are excluded and the background level is measured from
 * the frame, so the detector adapts to lighting. Every connected component is
 * checked with PCA (length, elongation, solidity), must lie near the grip and
 * must be aligned with the hand's grip axis, so random elongated objects do
 * not become a pen. For a pen that is not visible, the pipeline falls back to
 * the landmark-derived guide and reports source = "landmark".
 */
export class PenDetectionEngine {
  analyze(frame: FrameSample, landmarks: LandmarkPoint[] | null): PenObservation {
    if (!landmarks || landmarks.length < 21) return emptyObservation();

    const wrist = landmarks[0];
    const indexMcp = landmarks[5];
    const indexTip = landmarks[8];
    const thumbTip = landmarks[4];
    const gripRaw = { x: (thumbTip.x + indexTip.x) / 2, y: (thumbTip.y + indexTip.y) / 2 };
    const handScale = Math.max(
      0.035,
      Math.hypot(indexMcp.x - wrist.x, indexMcp.y - wrist.y),
    );
    const gripGapRatio =
      Math.hypot(thumbTip.x - indexTip.x, thumbTip.y - indexTip.y) / handScale;

    const W = frame.width;
    const H = frame.height;
    // Isotropic hand size in source-frame pixels (important for portrait video).
    const hsPx = Math.max(
      10,
      Math.hypot((indexMcp.x - wrist.x) * W, (indexMcp.y - wrist.y) * H),
    );
    const gx = gripRaw.x * W;
    const gy = gripRaw.y * H;

    // Grip axis in pixel space: from the index knuckle to the finger tips.
    // A held pen normally points the same way (body behind the grip, tip
    // beyond the fingers toward the paper).
    const handDirPx = norm3(gx - indexMcp.x * W, gy - indexMcp.y * H);
    const handTipRaw = {
      x: gripRaw.x + (handDirPx.x * hsPx * 0.2) / W,
      y: gripRaw.y + (handDirPx.y * hsPx * 0.2) / H,
    };
    const bodyGuessStart = {
      x: clamp(gripRaw.x - (handDirPx.x * hsPx * 1.75) / W, -0.4, 1.4),
      y: clamp(gripRaw.y - (handDirPx.y * hsPx * 1.75) / H, -0.4, 1.4),
    };

    const notFound = (): PenObservation => ({
      ...emptyObservation(gripGapRatio, handScale),
      grip: gripRaw,
      tip: handTipRaw,
      bodyStart: bodyGuessStart,
      bodyEnd: gripRaw,
    });

    // ROI around the grip: wide enough for the whole barrel, biased upward
    // because the pen body leaves the hand on the far side of the fingers.
    const roiX0 = Math.max(0, Math.floor(gx - hsPx * 1.75));
    const roiX1 = Math.min(W - 1, Math.ceil(gx + hsPx * 1.75));
    const roiY0 = Math.max(0, Math.floor(gy - hsPx * 3.3));
    const roiY1 = Math.min(H - 1, Math.ceil(gy + hsPx * 0.55));
    const rw = roiX1 - roiX0 + 1;
    const rh = roiY1 - roiY0 + 1;
    if (rw < 8 || rh < 8) return notFound();

    const n = rw * rh;
    const pixels = frame.data.data;
    const lum = new Float32Array(n);
    const skin = new Uint8Array(n);
    const maskColor = new Uint8Array(n);
    const maskDark = new Uint8Array(n);
    const maskLight = new Uint8Array(n);
    const bgHist = new Uint32Array(256);
    let bgCount = 0;
    const allHist = new Uint32Array(256);

    // Pass 1: luminance, skin mask, colour mask and background histogram.
    for (let y = 0; y < rh; y++) {
      const row = (roiY0 + y) * W;
      for (let x = 0; x < rw; x++) {
        const i = (row + roiX0 + x) * 4;
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const idx = y * rw + x;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        lum[idx] = l;
        allHist[Math.round(clamp(l, 0, 255))]++;
        const { h, s, v } = hsvFromRgb(r, g, b);

        // Skin: orange/brown hues with moderate saturation. Excluded from the
        // neutral cues so the hand itself never becomes a "pen".
        const isSkin = h >= 4 && h <= 50 && s >= 0.12 && s <= 0.82 && v >= 0.16;
        skin[idx] = isSkin ? 1 : 0;

        // Colour cue: saturated ink. Green→cyan→blue→violet→magenta, plus red.
        // Skin (hue 10–45) and wood/desk tones are deliberately excluded.
        let ink = false;
        if (v >= 0.1 && s >= 0.32) {
          if (h >= 68 && h <= 336) ink = true;
          else if ((h >= 338 || h <= 9) && s >= 0.45 && v >= 0.18) ink = true;
        }
        if (ink) {
          maskColor[idx] = 1;
        } else if (!isSkin) {
          const li = Math.round(clamp(l, 0, 255));
          bgHist[li]++;
          bgCount++;
        }
      }
    }
    // Background luminance: median of non-skin, non-ink ROI pixels. When the
    // hand covers most of the ROI, fall back to all pixels.
    const bgL =
      bgCount > n * 0.08
        ? medianFromHistogram(bgHist, bgCount)
        : medianFromHistogram(allHist, n);
    const darkThreshold = clamp(bgL * 0.22, 24, 62);
    const lightThreshold = clamp(bgL * 0.2, 26, 62);
    const darkContrast = new Float32Array(n);
    const lightContrast = new Float32Array(n);

    // Pass 2: neutral cues relative to the measured background.
    for (let idx = 0; idx < n; idx++) {
      if (skin[idx] || maskColor[idx]) continue;
      const d = lum[idx] - bgL;
      if (d <= -darkThreshold) {
        maskDark[idx] = 1;
        darkContrast[idx] = -d / darkThreshold;
      } else if (d >= lightThreshold) {
        maskLight[idx] = 1;
        lightContrast[idx] = d / lightThreshold;
      }
    }

    let best: Candidate | null = null;
    const cues: Array<{ cue: Cue; mask: Uint8Array; contrast: Float32Array; weight: number }> = [
      { cue: 'color', mask: maskColor, contrast: darkContrast, weight: 1.0 },
      { cue: 'dark', mask: maskDark, contrast: darkContrast, weight: 0.95 },
      { cue: 'light', mask: maskLight, contrast: lightContrast, weight: 0.86 },
    ];

    for (const { cue, mask, contrast, weight } of cues) {
      const minContrast = cue === 'color' ? 0 : 1.12;
      for (const comp of components(mask, rw, rh, cue === 'color' ? null : contrast)) {
        if (comp.area < 14 || comp.area > n * 0.55) continue;
        if (minContrast > 0 && comp.contrast < minContrast) continue;
        const pca = pcaComponent(comp, roiX0, roiY0, rw, W, H);
        if (!pca) continue;
        const lengthPx = pca.length;
        const widthPx = pca.width;
        const elongation = lengthPx / Math.max(1, widthPx);
        if (elongation < (cue === 'color' ? 1.7 : 2.0)) continue;
        if (lengthPx < hsPx * 0.55 || lengthPx > hsPx * 4.4) continue;
        if (widthPx > lengthPx * 0.46) continue;
        const fill = comp.area / (lengthPx * widthPx + 1);
        if (fill < 0.34) continue;

        const aPx = { x: pca.endpointA.x * W, y: pca.endpointA.y * H };
        const bPx = { x: pca.endpointB.x * W, y: pca.endpointB.y * H };
        const da = Math.hypot(aPx.x - gx, aPx.y - gy);
        const db = Math.hypot(bPx.x - gx, bPx.y - gy);
        const nearPx = Math.min(da, db);
        // The writing tip can sit well beyond the finger tips (a long pen
        // barrel leaves the hand near its far end), so allow a generous radius
        // here; distance still lowers the score.
        if (nearPx > hsPx * 1.7) continue;
        const near = da <= db ? pca.endpointA : pca.endpointB;
        const far = da <= db ? pca.endpointB : pca.endpointA;
        const centerDist = Math.hypot(pca.cx - gx, pca.cy - gy);
        if (centerDist > hsPx * 2.9) continue;

        // Axis from body end toward the writing tip must follow the grip axis.
        const dir = norm3((near.x - far.x) * W, (near.y - far.y) * H);
        const align = dir.x * handDirPx.x + dir.y * handDirPx.y;
        if (align < (cue === 'color' ? 0.12 : 0.3)) continue;

        const alignFactor = 0.4 + 0.6 * clamp(align, 0, 1);
        const nearFactor = Math.exp(-nearPx / (hsPx * 0.9));
        const centerFactor = 1 - clamp(centerDist / (hsPx * 3), 0, 0.8);
        const scoreCore =
          (lengthPx / hsPx) *
          Math.min(5, elongation) *
          fill *
          nearFactor *
          alignFactor *
          centerFactor;
        const score = scoreCore * weight;
        if (!best || score > best.score) {
          best = { pca, score, near, far, elongation, area: comp.area };
        }
      }
    }

    if (!best) return notFound();

    // The writing tip is the pen-body endpoint nearest the grip. Extend it a
    // few millimetres toward the paper, then blend with the pinch geometry so
    // jitter in the colour contour cannot throw the tip off the hand.
    const towardGrip = norm3(
      (gripRaw.x - best.near.x) * W,
      (gripRaw.y - best.near.y) * H,
    );
    const imageTip = {
      x: clamp(best.near.x + (towardGrip.x * hsPx * 0.04) / W, 0, 1),
      y: clamp(best.near.y + (towardGrip.y * hsPx * 0.04) / H, 0, 1),
    };

    let tip = {
      x: imageTip.x * 0.45 + handTipRaw.x * 0.55,
      y: imageTip.y * 0.45 + handTipRaw.y * 0.55,
    };
    const tipOffsetPx = Math.hypot(
      (tip.x - handTipRaw.x) * W,
      (tip.y - handTipRaw.y) * H,
    );
    if (tipOffsetPx > hsPx * 0.15) {
      const k = (hsPx * 0.15) / tipOffsetPx;
      tip = {
        x: handTipRaw.x + (tip.x - handTipRaw.x) * k,
        y: handTipRaw.y + (tip.y - handTipRaw.y) * k,
      };
    }

    // Far endpoint is the body start. Guard against a contour that stops at
    // the frame edge by requiring a minimum visible body length.
    let far = best.far;
    const bodyLen = Math.hypot((far.x - tip.x) * W, (far.y - tip.y) * H);
    if (bodyLen < hsPx * 0.6) {
      far = { ...bodyGuessStart };
    }

    return {
      detected: true,
      grip: gripRaw,
      tip,
      bodyStart: {
        x: clamp(far.x, -0.5, 1.5),
        y: clamp(far.y, -0.5, 1.5),
      },
      bodyEnd: gripRaw,
      width: clamp(best.pca.width / W, 0.006, 0.25),
      elongation: best.elongation,
      area: best.area,
      handScale,
      gripGapRatio,
      source: 'image',
    };
  }
}

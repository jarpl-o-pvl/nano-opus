import type { FrameSample, LandmarkPoint, NormPoint, PenObservation } from '../types';
import { clamp, hsvFromRgb } from './geometry';

interface Component {
  pixels: number[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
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

/**
 * Pen Detection Engine: real per-frame color segmentation (HSV) inside a
 * hand-centred ROI, connected components, PCA axis and an endpoint search for
 * the writing tip. Cool hues, magenta and red pens are supported. For a pen
 * with a neutral color, the pipeline falls back to the landmark-derived axis
 * and reports source = "landmark".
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

    const handDir = norm3(gripRaw.x - indexMcp.x, gripRaw.y - indexMcp.y);
    const handTipRaw = {
      x: gripRaw.x + handDir.x * handScale * 0.18,
      y: gripRaw.y + handDir.y * handScale * 0.18,
    };
    const bodyGuessStart = {
      x: clamp(gripRaw.x - handDir.x * handScale * 1.75, -0.4, 1.4),
      y: clamp(gripRaw.y - handDir.y * handScale * 1.75, -0.4, 1.4),
    };

    const W = frame.width;
    const H = frame.height;
    // Isotropic hand size in source-frame pixels (important for portrait video).
    const hsPx = Math.max(
      10,
      Math.hypot((indexMcp.x - wrist.x) * W, (indexMcp.y - wrist.y) * H),
    );
    const gx = gripRaw.x * W;
    const gy = gripRaw.y * H;

    const roiX0 = Math.max(0, Math.floor(gx - hsPx * 1.55));
    const roiX1 = Math.min(W - 1, Math.ceil(gx + hsPx * 1.55));
    const roiY0 = Math.max(0, Math.floor(gy - hsPx * 3.1));
    const roiY1 = Math.min(H - 1, Math.ceil(gy + hsPx * 0.2));
    const rw = roiX1 - roiX0 + 1;
    const rh = roiY1 - roiY0 + 1;

    if (rw < 8 || rh < 8) {
      return {
        ...emptyObservation(gripGapRatio, handScale),
        grip: gripRaw,
        tip: handTipRaw,
        bodyStart: bodyGuessStart,
        bodyEnd: gripRaw,
      };
    }

    const mask = new Uint8Array(rw * rh);
    const pixels = frame.data.data;
    for (let y = 0; y < rh; y++) {
      const py = roiY0 + y;
      const row = py * W;
      for (let x = 0; x < rw; x++) {
        const px = roiX0 + x;
        const i = (row + px) * 4;
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const { h, s, v } = hsvFromRgb(r, g, b);
        // Pen ink: saturated cool hues (cyan→blue→violet→magenta), plus red.
        // Skin (hue 10–45) and wood/desk tones are deliberately excluded.
        let ink = false;
        if (v >= 0.1 && s >= 0.33) {
          if (h >= 176 && h <= 336) ink = true;
          else if ((h >= 338 || h <= 9) && s >= 0.45 && v >= 0.18) ink = true;
        }
        if (ink) mask[y * rw + x] = 1;
      }
    }

    const visited = new Uint8Array(rw * rh);
    const stack: number[] = [];
    let best: {
      pca: PcaResult;
      score: number;
      near: NormPoint;
      far: NormPoint;
      elongation: number;
      area: number;
    } | null = null;
    let bestFallback: { pca: PcaResult; score: number } | null = null;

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
        };
        visited[start] = 1;
        stack.length = 0;
        stack.push(start);
        while (stack.length > 0) {
          const cur = stack.pop() as number;
          comp.pixels.push(cur);
          comp.area++;
          const cx = cur % rw;
          const cy = Math.floor(cur / rw);
          if (cx < comp.minX) comp.minX = cx;
          if (cx > comp.maxX) comp.maxX = cx;
          if (cy < comp.minY) comp.minY = cy;
          if (cy > comp.maxY) comp.maxY = cy;
          const neighbours = [
            cur - 1,
            cur + 1,
            cur - rw,
            cur + rw,
          ];
          for (const nb of neighbours) {
            if (nb < 0 || nb >= rw * rh) continue;
            const nx = nb % rw;
            const ny = Math.floor(nb / rw);
            if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
            if (mask[nb] && !visited[nb]) {
              visited[nb] = 1;
              stack.push(nb);
            }
          }
        }
        if (comp.area < 10 || comp.area > rw * rh * 0.72) continue;
        const pca = pcaComponent(comp, roiX0, roiY0, rw, W, H);
        if (!pca) continue;
        const elongation = pca.length / Math.max(1, pca.width);
        if (elongation < 1.65) continue;
        const lenPx = pca.length;
        if (lenPx < hsPx * 0.45) continue;
        const da = Math.hypot(pca.endpointA.x * W - gx, pca.endpointA.y * H - gy);
        const db = Math.hypot(pca.endpointB.x * W - gx, pca.endpointB.y * H - gy);
        const nearPx = Math.min(da, db);
        const near = da <= db ? pca.endpointA : pca.endpointB;
        const far = da <= db ? pca.endpointB : pca.endpointA;
        const nearLimit = hsPx * 0.72;
        const centerDist = Math.hypot(pca.cx - gx, pca.cy - gy);
        const scoreCore = (lenPx / hsPx) * Math.min(5, elongation) * (comp.area / (lenPx * pca.width + 1));

        if (nearPx <= nearLimit && centerDist <= hsPx * 2.4) {
          const score = scoreCore * Math.exp(-nearPx / (hsPx * 0.4));
          if (!best || score > best.score) {
            best = {
              pca,
              score,
              near,
              far,
              elongation,
              area: comp.area,
            };
          }
        } else if (centerDist <= hsPx * 2.2) {
          const score = scoreCore * 0.25;
          if (!bestFallback || score > bestFallback.score) {
            bestFallback = { pca, score };
          }
        }
      }
    }

    let chosen = best;
    if (!chosen && bestFallback) {
      const pca = bestFallback.pca;
      const da = Math.hypot(pca.endpointA.x * W - gx, pca.endpointA.y * H - gy);
      const db = Math.hypot(pca.endpointB.x * W - gx, pca.endpointB.y * H - gy);
      const near = da <= db ? pca.endpointA : pca.endpointB;
      const far = da <= db ? pca.endpointB : pca.endpointA;
      // Only use a nearby elongated shape, never an unrelated far object.
      if (Math.min(da, db) <= hsPx * 1.15) {
        chosen = {
          pca,
          score: bestFallback.score,
          near,
          far,
          elongation: pca.length / Math.max(1, pca.width),
          area: Math.max(1, Math.round(pca.length * pca.width)),
        };
      }
    }

    if (!chosen) {
      return {
        ...emptyObservation(gripGapRatio, handScale),
        grip: gripRaw,
        tip: handTipRaw,
        bodyStart: bodyGuessStart,
        bodyEnd: gripRaw,
      };
    }

    // The writing tip is the pen-body endpoint nearest the grip. Extend it a
    // few millimetres toward the paper, then blend with the pinch geometry so
    // jitter in the colour contour cannot throw the tip off the hand.
    const towardGrip = norm3(gripRaw.x - chosen.near.x, gripRaw.y - chosen.near.y);
    const imageTip = {
      x: clamp(chosen.near.x + towardGrip.x * handScale * 0.035, 0, 1),
      y: clamp(chosen.near.y + towardGrip.y * handScale * 0.035, 0, 1),
    };

    let tip = {
      x: imageTip.x * 0.5 + handTipRaw.x * 0.5,
      y: imageTip.y * 0.5 + handTipRaw.y * 0.5,
    };
    const tipOffset = Math.hypot(tip.x - handTipRaw.x, tip.y - handTipRaw.y);
    if (tipOffset > handScale * 0.55) {
      const k = (handScale * 0.55) / tipOffset;
      tip = {
        x: handTipRaw.x + (tip.x - handTipRaw.x) * k,
        y: handTipRaw.y + (tip.y - handTipRaw.y) * k,
      };
    }

    // Far endpoint is the body start. Guard against a contour that stops at
    // the frame edge by requiring a minimum visible body length.
    let far = chosen.far;
    if (Math.hypot(far.x - tip.x, far.y - tip.y) < handScale * 0.6) {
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
      width: clamp(chosen.pca.width / W, 0.006, 0.25),
      elongation: chosen.elongation,
      area: chosen.area,
      handScale,
      gripGapRatio,
      source: 'image',
    };
  }
}

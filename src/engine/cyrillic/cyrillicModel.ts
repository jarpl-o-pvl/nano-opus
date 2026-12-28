import { CYRILLIC_META } from './cyrillicMeta';
import { CYRILLIC_WEIGHTS_CHUNK_0 } from './weights-0';
import { CYRILLIC_WEIGHTS_CHUNK_1 } from './weights-1';
import { CYRILLIC_WEIGHTS_CHUNK_2 } from './weights-2';
import { CYRILLIC_WEIGHTS_CHUNK_3 } from './weights-3';

/**
 * Cyrillic handwriting classifier: a small CNN trained on CoMNIST
 * (https://github.com/GregVial/CoMNIST, CC BY-SA 4.0) by
 * scripts/train-cyrillic.py. Architecture:
 *   conv3x3(1→16) → ReLU → maxpool2 → 14×14
 *   conv3x3(16→32) → ReLU → maxpool2 → 7×7
 *   conv3x3(32→32) → ReLU → maxpool2 → 3×3
 *   fc(288→64) → ReLU → fc(64→33)
 * Input: 28×28 white-on-black glyph (same rasterizer as the Latin model).
 * Weights are stored as int8 with one scale per output channel, so the whole
 * model is embedded in the bundle and no network request is needed.
 */

export const CYRILLIC_CLASSES = CYRILLIC_META.alphabet;
export const CYRILLIC_MODEL_NAME = 'cyr_cnn · CoMNIST CNN · 33 Cyrillic letters';

const SIDE = 28;
const HIDDEN = 64;
const CLASSES = 33;

interface Layers {
  conv1: Float32Array;
  conv2: Float32Array;
  conv3: Float32Array;
  fc1: Float32Array;
  fc2: Float32Array;
  b1: Float32Array;
  b2: Float32Array;
  b3: Float32Array;
  bf1: Float32Array;
  bf2: Float32Array;
}

let layers: Layers | null = null;

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Rebuild a float weight matrix from int8 values and per-channel scales. */
function dequantize(
  int8: Int8Array,
  offset: number,
  outC: number,
  inCount: number,
  scales: number[],
): { data: Float32Array; next: number } {
  const data = new Float32Array(outC * inCount);
  for (let oc = 0; oc < outC; oc++) {
    const scale = scales[oc];
    const base = oc * inCount;
    for (let i = 0; i < inCount; i++) {
      data[base + i] = int8[offset + base + i] * scale;
    }
  }
  return { data, next: offset + outC * inCount };
}

function ensureLayers(): Layers {
  if (layers) return layers;
  const b64 =
    CYRILLIC_WEIGHTS_CHUNK_0 +
    CYRILLIC_WEIGHTS_CHUNK_1 +
    CYRILLIC_WEIGHTS_CHUNK_2 +
    CYRILLIC_WEIGHTS_CHUNK_3;
  const bytes = decodeBase64(b64);
  const int8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s = CYRILLIC_META.scales;
  const b = CYRILLIC_META.biases;

  let offset = 0;
  const c1 = dequantize(int8, offset, 16, 1 * 9, s.conv1);
  offset = c1.next;
  const c2 = dequantize(int8, offset, 32, 16 * 9, s.conv2);
  offset = c2.next;
  const c3 = dequantize(int8, offset, 32, 32 * 9, s.conv3);
  offset = c3.next;
  const f1 = dequantize(int8, offset, HIDDEN, 32 * 9, s.fc1);
  offset = f1.next;
  const f2 = dequantize(int8, offset, CLASSES, HIDDEN, s.fc2);

  layers = {
    conv1: c1.data,
    conv2: c2.data,
    conv3: c3.data,
    fc1: f1.data,
    fc2: f2.data,
    b1: Float32Array.from(b.conv1),
    b2: Float32Array.from(b.conv2),
    b3: Float32Array.from(b.conv3),
    bf1: Float32Array.from(b.fc1),
    bf2: Float32Array.from(b.fc2),
  };
  return layers;
}

/** 3×3 convolution with zero padding and ReLU, followed by 2×2 max pooling. */
function convPool(
  input: Float32Array,
  inC: number,
  size: number,
  weights: Float32Array,
  bias: Float32Array,
  outC: number,
): { data: Float32Array; size: number } {
  const conv = new Float32Array(outC * size * size);
  for (let oc = 0; oc < outC; oc++) {
    const wBase = oc * inC * 9;
    const b = bias[oc];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = b;
        for (let ic = 0; ic < inC; ic++) {
          const inBase = (ic * size + y) * size + x;
          const wc = wBase + ic * 9;
          // Centre tap (always inside).
          sum += input[inBase] * weights[wc + 4];
          if (x > 0) sum += input[inBase - 1] * weights[wc + 3];
          if (x < size - 1) sum += input[inBase + 1] * weights[wc + 5];
          if (y > 0) {
            sum += input[inBase - size] * weights[wc + 1];
            if (x > 0) sum += input[inBase - size - 1] * weights[wc];
            if (x < size - 1) sum += input[inBase - size + 1] * weights[wc + 2];
          }
          if (y < size - 1) {
            sum += input[inBase + size] * weights[wc + 7];
            if (x > 0) sum += input[inBase + size - 1] * weights[wc + 6];
            if (x < size - 1) sum += input[inBase + size + 1] * weights[wc + 8];
          }
        }
        conv[(oc * size + y) * size + x] = sum > 0 ? sum : 0;
      }
    }
  }
  const half = size >> 1;
  const pooled = new Float32Array(outC * half * half);
  for (let oc = 0; oc < outC; oc++) {
    const inBase = oc * size * size;
    const outBase = oc * half * half;
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const i = inBase + (y * 2) * size + x * 2;
        const a = conv[i];
        const b = conv[i + 1];
        const c = conv[i + size];
        const d = conv[i + size + 1];
        pooled[outBase + y * half + x] = Math.max(a, b, c, d);
      }
    }
  }
  return { data: pooled, size: half };
}

function dense(
  input: Float32Array,
  weights: Float32Array,
  bias: Float32Array,
  outC: number,
  inC: number,
  relu: boolean,
): Float32Array {
  const out = new Float32Array(outC);
  for (let o = 0; o < outC; o++) {
    let sum = bias[o];
    const base = o * inC;
    for (let i = 0; i < inC; i++) sum += weights[base + i] * input[i];
    out[o] = relu && sum < 0 ? 0 : sum;
  }
  return out;
}

/** Run the CNN on one 28×28 white-on-black glyph and return 33 logits. */
export function classifyCyrillic(input: Float32Array): Float32Array {
  const l = ensureLayers();
  const p1 = convPool(input, 1, SIDE, l.conv1, l.b1, 16);
  const p2 = convPool(p1.data, 16, p1.size, l.conv2, l.b2, 32);
  const p3 = convPool(p2.data, 32, p2.size, l.conv3, l.b3, 32);
  const features = p3.data; // 32 × 3 × 3 = 288, channel-major like PyTorch
  const hidden = dense(features, l.fc1, l.bf1, HIDDEN, features.length, true);
  return dense(hidden, l.fc2, l.bf2, CLASSES, HIDDEN, false);
}

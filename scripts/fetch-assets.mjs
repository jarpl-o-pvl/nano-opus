#!/usr/bin/env node
/**
 * Fetch pinned open-weights model assets into public/models.
 * The binaries are not committed to Git; this script verifies their SHA-256.
 * Run automatically by `npm run dev` and `npm run build` (pre-scripts), or
 * manually with `npm run fetch-assets`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [
  {
    file: 'public/models/char_cnn.onnx',
    url: 'https://github.com/pulbhaba/handwriting-ocr/releases/download/v0.1.0/char_cnn.onnx',
    sha256: '6632c8bfc812ac13968f44e4dd59f5768ed8d302738f62413b6a6bea1fcf626a',
    label: 'Handwriting CNN (EMNIST, 62 classes, MIT)',
  },
  {
    file: 'public/models/hand_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    sha256: 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
    label: 'MediaPipe Hand Landmarker (float16, Apache-2.0)',
  },
];

async function sha256(path) {
  const bytes = await readFile(path);
  return createHash('sha256').update(bytes).digest('hex');
}

for (const asset of assets) {
  const target = resolve(root, asset.file);
  try {
    const existing = await sha256(target);
    if (existing === asset.sha256) {
      console.log(`[assets] ${asset.file}: present and verified`);
      continue;
    }
    console.warn(`[assets] ${asset.file}: checksum mismatch, downloading again`);
  } catch {
    // Missing file: download below.
  }

  console.log(`[assets] Downloading ${asset.label}…`);
  let response;
  try {
    response = await fetch(asset.url, { redirect: 'follow' });
  } catch (error) {
    console.error(`[assets] Network error while downloading ${asset.url}`);
    console.error(`[assets] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  if (!response.ok) {
    console.error(`[assets] HTTP ${response.status} for ${asset.url}`);
    process.exit(1);
  }
  const data = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(data).digest('hex');
  if (digest !== asset.sha256) {
    console.error(`[assets] Checksum mismatch for ${asset.file}`);
    console.error(`[assets] expected ${asset.sha256}`);
    console.error(`[assets] received ${digest}`);
    process.exit(1);
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data);
  console.log(`[assets] ${asset.file}: saved (${(data.length / 1024 / 1024).toFixed(2)} MB), SHA-256 verified`);
}

console.log('[assets] All model assets are ready.');

#!/usr/bin/env python3
"""Train a small CNN for isolated handwritten Cyrillic letters (33 classes)
on the CoMNIST dataset (CC BY-SA 4.0), then quantize its weights to int8 and
export them as base64 chunks for the in-browser TypeScript inference engine.

This is an offline development tool. The app itself never runs Python.

Data: CoMNIST Cyrillic archive (images/Cyrillic/<letter>/*.png, alpha = ink):
  https://github.com/GregVial/CoMNIST/raw/master/images/Cyrillic.zip
Extract it so folders sit under $CYR_DATA (default /tmp/cyr/data/Cyrillic).

Usage:
  python3 scripts/train-cyrillic.py [epochs]
Outputs (in $CYR_OUT, default /tmp/cyr/out):
  best.pt, eval.txt, meta.json, weights.b64.txt, chunks.json
"""
import base64
import glob
import json
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image

ALPHABET = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'
assert len(ALPHABET) == 33
DATA = os.environ.get('CYR_DATA', '/tmp/cyr/data/Cyrillic')
OUT = os.environ.get('CYR_OUT', '/tmp/cyr/out')
os.makedirs(OUT, exist_ok=True)
SEED = 20261227
random.seed(SEED)
np.random.seed(SEED)
torch.manual_seed(SEED)


def load_dataset():
    cache = os.path.join(OUT, 'dataset28.npz')
    if os.path.exists(cache):
        d = np.load(cache)
        return d['x'], d['y']
    xs, ys = [], []
    for ci, ch in enumerate(ALPHABET):
        files = sorted(glob.glob(os.path.join(DATA, ch, '*.png')))
        for f in files:
            im = Image.open(f)
            a = np.array(im)[..., 3] if im.mode == 'RGBA' else np.array(im.convert('L'))
            # ink = alpha (CoMNIST stores the glyph as black with an alpha mask)
            ys_, xs_ = np.where(a > 24)
            if len(ys_) == 0:
                continue
            crop = a[ys_.min():ys_.max() + 1, xs_.min():xs_.max() + 1]
            crop = Image.fromarray(crop).convert('L')
            h, w = crop.height, crop.width
            side = 24
            scale = side / max(h, w)
            nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
            pil = crop.resize((nw, nh), Image.Resampling.LANCZOS)
            canvas = Image.new('L', (28, 28), 0)
            canvas.paste(pil, ((28 - nw) // 2, (28 - nh) // 2))
            xs.append(np.array(canvas, dtype=np.float32) / 255.0)
            ys.append(ci)
    x = np.stack(xs)[:, None, :, :]
    y = np.array(ys, dtype=np.int64)
    np.savez(cache, x=x, y=y)
    print('dataset', x.shape, 'classes', len(np.unique(y)), flush=True)
    return x, y


class Net(nn.Module):
    """conv16 → pool → conv32 → pool → conv32 → pool → fc64 → fc33."""

    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(1, 16, 3, padding=1)
        self.conv2 = nn.Conv2d(16, 32, 3, padding=1)
        self.conv3 = nn.Conv2d(32, 32, 3, padding=1)
        self.fc1 = nn.Linear(32 * 3 * 3, 64)
        self.fc2 = nn.Linear(64, 33)

    def forward(self, x):
        x = F.max_pool2d(F.relu(self.conv1(x)), 2)   # 14
        x = F.max_pool2d(F.relu(self.conv2(x)), 2)   # 7
        x = F.max_pool2d(F.relu(self.conv3(x)), 2)   # 3
        x = x.flatten(1)
        x = F.relu(self.fc1(x))
        return self.fc2(x)


def augment(x):
    """x: float32 tensor [B,1,28,28]. Random affine + random stroke thickening."""
    b = x.shape[0]
    ang = (torch.rand(b) * 2 - 1) * (14 * np.pi / 180)
    scale = 0.86 + torch.rand(b) * 0.28
    tx = (torch.rand(b) * 2 - 1) * 0.10
    ty = (torch.rand(b) * 2 - 1) * 0.10
    cos, sin = torch.cos(ang), torch.sin(ang)
    theta = torch.zeros(b, 2, 3)
    theta[:, 0, 0] = cos / scale
    theta[:, 0, 1] = -sin / scale
    theta[:, 1, 0] = sin / scale
    theta[:, 1, 1] = cos / scale
    theta[:, 0, 2] = tx
    theta[:, 1, 2] = ty
    grid = F.affine_grid(theta, x.size(), align_corners=False)
    out = F.grid_sample(x, grid, mode='bilinear', padding_mode='zeros', align_corners=False)

    # Thicken some samples with 1–2 rounds of 3×3 max filtering so thin
    # touch strokes and thicker pen strokes are both represented.
    r = torch.rand(b)
    d1 = F.max_pool2d(out, 3, stride=1, padding=1)
    d2 = F.max_pool2d(d1, 3, stride=1, padding=1)
    w1 = (r < 0.65).float().view(b, 1, 1, 1)
    w2 = (r < 0.30).float().view(b, 1, 1, 1)
    out = out * (1 - w1) + d1 * (w1 - w2) + d2 * w2
    # Image-level brightness jitter (simulates fainter ink).
    out = out * (0.82 + torch.rand(b, 1, 1, 1) * 0.18)
    return out.clamp(0, 1)


def main():
    t0 = time.time()
    x, y = load_dataset()
    torch.set_num_threads(2)
    # Stratified split: about 10 % of every class goes to validation.
    rng = np.random.RandomState(SEED)
    val_mask = np.zeros(len(y), dtype=bool)
    for c in range(33):
        idx = np.where(y == c)[0]
        rng.shuffle(idx)
        val_mask[idx[: max(40, len(idx) // 10)]] = True
    xtr = torch.from_numpy(x[~val_mask])
    ytr = torch.from_numpy(y[~val_mask])
    xva = torch.from_numpy(x[val_mask])
    yva = torch.from_numpy(y[val_mask])
    print(f'train {len(ytr)} val {len(yva)}', flush=True)

    model = Net()
    nparams = sum(p.numel() for p in model.parameters())
    print('params', nparams, flush=True)
    opt = torch.optim.AdamW(model.parameters(), lr=1.6e-3, weight_decay=2e-4)
    epochs = int(sys.argv[1]) if len(sys.argv) > 1 else 24
    bs = 128
    steps = (len(ytr) + bs - 1) // bs
    sched = torch.optim.lr_scheduler.OneCycleLR(
        opt, max_lr=2.4e-3, total_steps=epochs * steps, pct_start=0.15
    )
    best = 0.0
    for ep in range(epochs):
        model.train()
        perm = torch.randperm(len(ytr))
        total_loss = 0.0
        for i in range(steps):
            idx = perm[i * bs:(i + 1) * bs]
            bx = augment(xtr[idx])
            by = ytr[idx]
            # label smoothing 0.05
            logits = model(bx)
            loss = F.cross_entropy(logits, by, label_smoothing=0.05)
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total_loss += float(loss) * len(idx)
        model.eval()
        correct = 0
        with torch.no_grad():
            for i in range(0, len(xva), 256):
                pred = model(xva[i:i + 256]).argmax(1)
                correct += int((pred == yva[i:i + 256]).sum())
        acc = correct / len(yva)
        print(f'epoch {ep + 1}/{epochs} loss {total_loss / len(ytr):.4f} val {acc * 100:.2f}% ({time.time() - t0:.0f}s)', flush=True)
        if acc >= best:
            best = acc
            torch.save(model.state_dict(), os.path.join(OUT, 'best.pt'))
    print(f'best val {best * 100:.2f}%', flush=True)

    # Per-class accuracy on the validation split.
    model.load_state_dict(torch.load(os.path.join(OUT, 'best.pt')))
    model.eval()
    with torch.no_grad():
        pred = model(xva).argmax(1)
    per = {}
    for c in range(33):
        m = yva == c
        per[ALPHABET[c]] = round(float((pred[m] == c).float().mean()) * 100, 1)
    with open(os.path.join(OUT, 'eval.txt'), 'w') as fh:
        fh.write(f'float val accuracy: {best * 100:.2f}%\n')
        fh.write(' '.join(f'{k}:{v}' for k, v in per.items()) + '\n')
    print(open(os.path.join(OUT, 'eval.txt')).read(), flush=True)

    # ── Quantization: symmetric per-output-channel int8 weights ──
    def quantize(w):
        flat = w.reshape(w.shape[0], -1)
        scale = flat.abs().amax(dim=1).clamp(min=1e-8) / 127.0
        q = torch.round(flat / scale[:, None]).clamp(-127, 127).to(torch.int8)
        return q, scale.numpy().astype(np.float32)

    layers = [('conv1', model.conv1), ('conv2', model.conv2), ('conv3', model.conv3), ('fc1', model.fc1), ('fc2', model.fc2)]
    qw, scales, biases = [], {}, {}
    for name, mod in layers:
        q, s = quantize(mod.weight.detach())
        qw.append(q.contiguous().numpy().reshape(-1))
        scales[name] = s.tolist()
        biases[name] = mod.bias.detach().numpy().astype(np.float32).tolist()
    qcat = np.concatenate(qw).astype(np.int8)
    b64 = base64.b64encode(qcat.tobytes()).decode('ascii')
    with open(os.path.join(OUT, 'weights.b64.txt'), 'w') as fh:
        fh.write(b64)
    meta = {
        'alphabet': ALPHABET,
        'scales': scales,
        'biases': biases,
        'weightBytes': int(len(qcat)),
        'params': int(nparams),
        'valAccuracy': round(best * 100, 2),
    }
    with open(os.path.join(OUT, 'meta.json'), 'w') as fh:
        json.dump(meta, fh)

    # Evaluate the int8-quantized network in float to measure quantization loss.
    qmodel = Net()
    off = 0
    for name, mod in layers:
        _, qmod = [(n, m) for n, m in [('conv1', qmodel.conv1), ('conv2', qmodel.conv2), ('conv3', qmodel.conv3), ('fc1', qmodel.fc1), ('fc2', qmodel.fc2)] if n == name][0]
        n = mod.weight.numel()
        q = torch.from_numpy(qcat[off:off + n].astype(np.float32)).reshape(mod.weight.shape)
        off += n
        s = torch.tensor(scales[name]).view(-1, *([1] * (mod.weight.dim() - 1)))
        qmod.weight.data.copy_(q * s)
        qmod.bias.data.copy_(torch.tensor(biases[name]))
    qmodel.eval()
    with torch.no_grad():
        qpred = qmodel(xva).argmax(1)
    qacc = float((qpred == yva).float().mean()) * 100
    line = f'int8 val accuracy: {qacc:.2f}%'
    with open(os.path.join(OUT, 'eval.txt'), 'a') as fh:
        fh.write(line + '\n')
    print(line, flush=True)
    print('base64 length', len(b64), flush=True)


if __name__ == '__main__':
    main()

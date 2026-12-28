# Third-party notices

Nano Opus uses the following open-source components and open-weights models.
No paid API, API key or server-side inference service is used.

## Handwriting CNN — `char_cnn.onnx`

- Project: [pulbhaba/handwriting-ocr](https://github.com/pulbhaba/handwriting-ocr)
- Release: [v0.1.0](https://github.com/pulbhaba/handwriting-ocr/releases/tag/v0.1.0)
- License: MIT, Copyright (c) 2026 pulbhaba
- Model SHA-256: `6632c8bfc812ac13968f44e4dd59f5768ed8d302738f62413b6a6bea1fcf626a`
- Training data: fonts rendered by the author, then fine-tuned on EMNIST
  (NIST Special Database 19). EMNIST and the fonts keep their own terms.
- Reported accuracy by the author: 86.0% exact on 20,000 unseen EMNIST test
  images (89.5% with look-alike pairs such as `o/O` merged).

## Cyrillic CNN — `cyr_cnn` (embedded weights)

- Dataset and source: [CoMNIST](https://github.com/GregVial/CoMNIST) by Greg Vial
- Dataset archive used for training:
  `https://github.com/GregVial/CoMNIST/raw/master/images/Cyrillic.zip`
  (15,480 images, 33 Cyrillic letter folders, all letters except Latin `I`)
- Dataset license: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- Model: small CNN (conv16 / conv32 / conv32 / fc64 / fc33, 34,689
  parameters) trained by `scripts/train-cyrillic.py` in this repository, then
  quantized to int8 (34,512 weight bytes) and embedded as TypeScript/base64 in
  `src/engine/cyrillic/`. The weights are a derivative work of CoMNIST and are
  distributed under **CC BY-SA 4.0**. The inference code in this repository is MIT.
- Validation accuracy on a held-out 10% split of CoMNIST: 95.51% float, 95.44%
  int8. Training used random affine transforms, random stroke thickening and
  brightness jitter as the only augmentation; no external data.
- Classes: `А Б В Г Д Е Ё Ж З И Й К Л М Н О П Р С Т У Ф Х Ц Ч Ш Щ Ъ Ы Ь Э Ю Я`.

## MediaPipe Tasks Vision — Hand Landmarker

- Project: [google-ai-edge/mediapipe](https://github.com/google-ai-edge/mediapipe)
- Package: `@mediapipe/tasks-vision` 1.5.0
- License: Apache License 2.0
- Hand Landmarker model (float16, version 1):
  `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`
- Model SHA-256: `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`
- Runtime WASM is loaded from jsDelivr at the pinned package version. The model
  file is hosted by this site and is never uploaded to a third party at runtime.

## ONNX Runtime Web

- Project: [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime)
- Package: `onnxruntime-web` 1.31.1
- License: MIT
- Runtime WASM binaries are loaded from jsDelivr at the pinned package version.
  Inference runs locally in the browser.

## Fonts

- Caveat Variable (Latin, Latin Extended, Cyrillic and Cyrillic Extended subsets) —
  SIL Open Font License 1.1 (via `@fontsource-variable/caveat`)
- IBM Plex Mono — SIL Open Font License 1.1 (via `@fontsource/ibm-plex-mono`)
- IBM Plex Sans — SIL Open Font License 1.1 (via `@fontsource/ibm-plex-sans`)

## Build and UI tooling

- React and React DOM — MIT
- Vite — MIT
- TypeScript — Apache License 2.0

The MIT-licensed components are distributed under their respective copyright
notices. Full license texts are available in the linked upstream repositories
and in the installed npm packages.

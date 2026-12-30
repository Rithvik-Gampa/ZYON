// This module and the locally bundled RNNoise model load only for voice input.
import { loadRnnoise, RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import worklet from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import url from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';

let model: Promise<ArrayBuffer> | undefined;

export async function loadDenoiser(context: AudioContext) {
  model ??= loadRnnoise({ url, simdUrl }).then((binary) => {
    if (!WebAssembly.validate(binary)) throw new Error('Noise suppression model unavailable');
    return binary;
  }).catch((error) => {
    model = undefined;
    throw error;
  });
  const [wasmBinary] = await Promise.all([model, context.audioWorklet.addModule(worklet)]);
  if (context.state === 'closed') return null;
  return new RnnoiseWorkletNode(context, { wasmBinary, maxChannels: 1 });
}

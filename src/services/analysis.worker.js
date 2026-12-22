/**
 * Essentia (tempo, energy) and Keysh (key) analysis, off the main thread.
 *
 * Web Audio has no presence in workers, so decoding stays on the main thread and
 * only the decoded PCM is transferred here (zero-copy). Analysis is ~350ms per
 * track, which would visibly jank the UI for a library of any size.
 */
import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';
import { analyzePcm, toMono } from '../lib/analyzeAudio.js';
import { computeWaveform } from '../lib/waveform.js';
import { createKeysh } from '../lib/keysh.js';
import modelUrl from '../assets/keysh-162k.onnx?url';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

let essentia = null;

/**
 * Keysh, loaded once per worker. If the runtime or the model can't load (an old
 * webview, a blocked file), analysis carries on with Essentia's key instead.
 */
let keysh = null;
function loadKeysh() {
  keysh ??= (async () => {
    const ort = await import('onnxruntime-web/wasm');
    // One thread: the pool already runs a worker per core, and threads would
    // need cross-origin isolation, which the app doesn't have.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
    const model = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer());
    return createKeysh(ort, model);
  })().catch((error) => {
    console.warn('Keysh unavailable; using Essentia for key.', error);
    return null;
  });
  return keysh;
}

self.onmessage = async (event) => {
  const { id, channels, length, sampleRate } = event.data;
  try {
    if (!essentia) essentia = new Essentia(EssentiaWASM);
    const mono = toMono(channels.map((buffer) => new Float32Array(buffer)), length);
    const estimateKey = await loadKeysh();
    const key = estimateKey ? await estimateKey(mono, sampleRate).catch(() => null) : null;
    const result = analyzePcm(essentia, mono, sampleRate, key);
    // The decoded audio is already here, so the waveform costs ~50 ms extra and
    // saves decoding the preview a second time later.
    let waveform = null;
    try {
      waveform = computeWaveform(mono, sampleRate);
    } catch {
      /* a waveform is a nice-to-have; never fail the analysis over it */
    }
    self.postMessage({ id, ok: true, result: { ...result, waveform } }, waveform ? [waveform.data.buffer] : []);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message || error) });
  }
};

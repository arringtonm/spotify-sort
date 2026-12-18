import { logCqt, CQT_BINS } from './cqt.js';

/**
 * Key detection with Keysh (github.com/dmckean44/keysh), a small neural network
 * that reads a constant-Q spectrogram and gives a probability for each of the
 * 24 major and minor keys.
 *
 * It replaced Essentia's KeyExtractor after a test on 151 expert-labelled
 * GiantSteps tracks (see docs/analysis.md): 67.5% exact against 57.0% on
 * two-minute clips, 61.6% against 51.7% on 30-second cuts.
 *
 * The weights (src/assets/keysh-162k.onnx) are CC BY-NC-SA 4.0; see
 * src/assets/KEYSH-LICENSE.md.
 */

/** Fitted by Keysh's authors on held-out songs; makes the probability honest. */
const TEMPERATURE = 0.9;

/**
 * Measured on the same 151 tracks: a top probability of 0.7 or more was right
 * about 80% of the time, 0.5 to 0.7 about half, below 0.5 about a third.
 */
export const KEYSH_CONFIDENT = 0.7;

/** 24 logits (C major … B major, C minor … B minor) -> the chosen key. */
export function keyFromLogits(logits) {
  let max = -Infinity;
  for (let i = 0; i < 24; i += 1) max = Math.max(max, logits[i] / TEMPERATURE);
  const probabilities = new Float64Array(24);
  let sum = 0;
  for (let i = 0; i < 24; i += 1) {
    probabilities[i] = Math.exp(logits[i] / TEMPERATURE - max);
    sum += probabilities[i];
  }
  let best = 0;
  for (let i = 0; i < 24; i += 1) {
    probabilities[i] /= sum;
    if (probabilities[i] > probabilities[best]) best = i;
  }
  return {
    pitchClass: best % 12,
    mode: best < 12 ? 'maj' : 'min',
    confidence: probabilities[best],
    probabilities,
  };
}

/**
 * @param ort    an ONNX Runtime module (onnxruntime-web)
 * @param model  the .onnx file's bytes (Uint8Array)
 * @returns an async (mono, sampleRate) -> { pitchClass, mode, confidence, probabilities } | null
 */
export async function createKeysh(ort, model) {
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  const input = session.inputNames[0];
  const output = session.outputNames[0];
  return async function estimateKey(mono, sampleRate) {
    // Under a second there is nothing to hear (Keysh's own rule).
    if (mono.length < sampleRate) return null;
    const { data, frames } = logCqt(mono, sampleRate);
    const tensor = new ort.Tensor('float32', data, [1, 1, CQT_BINS, frames]);
    const result = await session.run({ [input]: tensor });
    return keyFromLogits(result[output].data);
  };
}

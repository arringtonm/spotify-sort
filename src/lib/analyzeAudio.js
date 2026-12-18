import { toPitchClass, normaliseMode } from './musicalKey.js';
import { measureEnergyFeatures } from './energy.js';

import { KEYSH_CONFIDENT } from './keysh.js';

/**
 * Only for the fallback: when Keysh can't run, Essentia's KeyExtractor supplies
 * the key, and its `strength` at or above this was right 64% of the time
 * (below it, worse than a coin flip on mode).
 */
export const KEY_CONFIDENCE_THRESHOLD = 0.9;

/**
 * Bump whenever the analysis changes in a way that invalidates stored results —
 * different Essentia parameters, a different estimator, a changed confidence
 * threshold. Cached entries carrying an older version are recomputed instead of
 * being served silently stale.
 */
// 3: adds energy features (loudness, onset rate, brightness, danceability).
// 4: key comes from Keysh (src/lib/keysh.js) instead of Essentia's KeyExtractor.
export const ANALYZER_VERSION = 4;

/** Average channels down to mono. Essentia's estimators take a single vector. */
export function toMono(channels, length) {
  if (channels.length === 1) return channels[0].subarray(0, length);
  const mono = new Float32Array(length);
  const n = channels.length;
  for (let i = 0; i < length; i += 1) {
    let sum = 0;
    for (let c = 0; c < n; c += 1) sum += channels[c][i];
    mono[i] = sum / n;
  }
  return mono;
}

/**
 * Estimate tempo and energy from raw PCM, and attach the key.
 *
 * This exists because Spotify's /v1/audio-features — the original source of every
 * tempo and key in this project — was restricted on 27 Nov 2024, and no free API
 * returns musical key at all. Deezer supplies a 30s preview; we work it out ourselves.
 *
 * @param essentia  an initialised Essentia instance
 * @param mono      Float32Array of mono samples
 * @param sampleRate
 * @param keysh     Keysh's answer for the same audio ({ pitchClass, mode,
 *                  confidence }), or null to fall back to Essentia's own key
 */
export function analyzePcm(essentia, mono, sampleRate, keysh = null) {
  const vector = essentia.arrayToVector(mono);
  try {
    const rhythm = essentia.RhythmExtractor2013(vector, 208, 'multifeature', 40);
    const percival = essentia.PercivalBpmEstimator(
      vector, 1024, 2048, 128, 128, 210, 50, sampleRate
    );
    // Fallback only. Params from a grid sweep over 26 tracks with known keys
    // (profile x hpcpSize x maxFrequency x frameSize).
    const key = keysh
      ? null
      : essentia.KeyExtractor(vector, true, 8192, 4096, 12, 3500, 60, 25, 0.2, 'bgate', sampleRate);
    const keyFields = keysh
      ? {
          pitchClass: keysh.pitchClass,
          mode: keysh.mode,
          keyStrength: Number(keysh.confidence.toFixed(3)),
          keyConfident: keysh.confidence >= KEYSH_CONFIDENT,
          keyModel: 'keysh',
        }
      : {
          pitchClass: toPitchClass(key.key),
          mode: normaliseMode(key.scale),
          keyStrength: Number(Number(key.strength).toFixed(3)),
          keyConfident: Number(key.strength) >= KEY_CONFIDENCE_THRESHOLD,
          keyModel: 'essentia',
        };

    // RhythmExtractor2013 reports a confidence; prefer it when it is sure and
    // fall back to Percival, which is steadier on sparse or ambient material.
    const confidence = Number(rhythm.confidence);
    const useRhythm = Number.isFinite(confidence) && confidence >= 1.5;

    return {
      tempo: Number((useRhythm ? Number(rhythm.bpm) : Number(percival.bpm)).toFixed(2)),
      tempoConfidence: Number.isFinite(confidence) ? Number(confidence.toFixed(2)) : null,
      tempoAlt: Number((useRhythm ? Number(percival.bpm) : Number(rhythm.bpm)).toFixed(2)),
      ...keyFields,
      analyzerVersion: ANALYZER_VERSION,
      features: (() => {
        try {
          return measureEnergyFeatures(essentia, mono, sampleRate);
        } catch {
          return null;
        }
      })(),
      // Measured, not read from a tag: shown as an estimate.
      estimated: true,
    };
  } finally {
    vector.delete();
  }
}

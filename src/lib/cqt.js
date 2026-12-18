/**
 * The spectrogram Keysh listens to: log(1 + |constant-Q transform|).
 *
 * Keysh was trained on `librosa.cqt` of audio at 22,050 Hz: 144 bins, 24 per
 * octave from 41.2 Hz, one frame every 4,096 samples. librosa gets there by
 * resampling and halving the rate octave by octave; this computes the same
 * thing directly, at whatever rate the audio arrives in. Each bin is the audio
 * around the frame's centre multiplied by a Hann-windowed complex tone whose
 * length (in seconds) is fixed by the bin's frequency. The top bin is 2.6 kHz,
 * far below Nyquist at any usual rate, so nothing needs resampling.
 *
 * `scripts/validate-keysh.mjs` checks this against Keysh's own Python output.
 */

export const CQT_RATE = 22050;
export const CQT_HOP = 4096;
export const CQT_BINS = 144;
const BINS_PER_OCTAVE = 24;
const FMIN = 41.2;

// librosa's constant Q for equal-tempered bins: 1 / relative bandwidth.
const RATIO = 2 ** (2 / BINS_PER_OCTAVE);
const Q = (RATIO + 1) / (RATIO - 1);

const kernelCache = new Map();

/** Windowed tones for every bin at this sample rate; built once per rate (~10 MB at 44.1 kHz). */
function kernels(sampleRate) {
  let bank = kernelCache.get(sampleRate);
  if (bank) return bank;
  bank = [];
  for (let k = 0; k < CQT_BINS; k += 1) {
    const freq = FMIN * 2 ** (k / BINS_PER_OCTAVE);
    const seconds = Q / freq;
    const n = Math.max(2, Math.floor(seconds * sampleRate));
    const half = Math.floor(n / 2);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    // librosa: unit-sum window, then scaled by the square root of the filter
    // length at 22,050 Hz, so loudness reads the same in every bin.
    const gain = Math.sqrt(seconds * CQT_RATE) / sum;
    const step = (2 * Math.PI * freq) / sampleRate;
    for (let i = 0; i < n; i += 1) {
      const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) * gain;
      re[i] = w * Math.cos(step * (i - half));
      im[i] = w * Math.sin(step * (i - half));
    }
    bank.push({ re, im, half, n });
  }
  kernelCache.set(sampleRate, bank);
  return bank;
}

/**
 * @param mono        Float32Array of mono samples
 * @param sampleRate  its rate; any rate comfortably above 5.2 kHz
 * @returns {{ data: Float32Array, frames: number }} row-major [144, frames]
 */
export function logCqt(mono, sampleRate) {
  const bank = kernels(sampleRate);
  const length = mono.length;
  // Same frame count librosa gives for this audio resampled to 22,050 Hz.
  const frames = 1 + Math.floor(Math.round((length * CQT_RATE) / sampleRate) / CQT_HOP);
  const data = new Float32Array(CQT_BINS * frames);
  const hop = (CQT_HOP * sampleRate) / CQT_RATE;
  for (let k = 0; k < CQT_BINS; k += 1) {
    const { re, im, half, n } = bank[k];
    const row = k * frames;
    for (let t = 0; t < frames; t += 1) {
      const start = Math.round(t * hop) - half;
      // Beyond either end the audio counts as silence.
      const from = start < 0 ? -start : 0;
      const to = start + n > length ? length - start : n;
      let a = 0;
      let b = 0;
      for (let i = from; i < to; i += 1) {
        const x = mono[start + i];
        a += x * re[i];
        b += x * im[i];
      }
      data[row + t] = Math.log1p(Math.sqrt(a * a + b * b));
    }
  }
  return { data, frames };
}

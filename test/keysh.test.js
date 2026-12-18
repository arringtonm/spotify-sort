import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logCqt, CQT_BINS } from '../src/lib/cqt.js';
import { keyFromLogits } from '../src/lib/keysh.js';

test('a pure tone lands in its own constant-Q bin, at any sample rate', () => {
  for (const sampleRate of [22050, 44100, 48000]) {
    const mono = new Float32Array(sampleRate * 4);
    for (let i = 0; i < mono.length; i += 1) mono[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    const { data, frames } = logCqt(mono, sampleRate);
    assert.equal(frames, 1 + Math.floor((4 * 22050) / 4096));
    const t = Math.floor(frames / 2);
    let best = 0;
    for (let k = 0; k < CQT_BINS; k += 1) if (data[k * frames + t] > data[best * frames + t]) best = k;
    // 440 Hz is 24 * log2(440 / 41.2) = 82.0 bins above the lowest.
    assert.equal(best, 82);
  }
});

test('logits become a key and a probability', () => {
  const logits = new Float32Array(24).fill(0);
  logits[12 + 9] = 4; // A minor
  const key = keyFromLogits(logits);
  assert.equal(key.pitchClass, 9);
  assert.equal(key.mode, 'min');
  assert.ok(key.confidence > 0.7 && key.confidence < 1);
  assert.ok(Math.abs(key.probabilities.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.equal(keyFromLogits(new Float32Array(24).fill(0).map((_, i) => (i === 2 ? 3 : 0))).mode, 'maj');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onsetEnvelope, phaseOffset, fitGrid } from '../src/lib/beatAlign.js';

/** Kicks (a short decaying 60 Hz thump) on every beat from `first`, at `bpm`, over light noise. */
function kicks(bpm, first, seconds, rate = 22050) {
  const out = new Float32Array(Math.round(seconds * rate));
  let seed = 1;
  for (let i = 0; i < out.length; i += 1) {
    seed = (seed * 16807) % 2147483647;
    out[i] = (seed / 2147483647 - 0.5) * 0.01;
  }
  const beat = 60 / bpm;
  for (let t = first; t < seconds - 0.2; t += beat) {
    const start = Math.round(t * rate);
    for (let i = 0; i < rate * 0.12; i += 1) {
      out[start + i] += 0.8 * Math.exp(-i / (rate * 0.03)) * Math.sin((2 * Math.PI * 60 * i) / rate);
    }
  }
  return { channels: [out], rate };
}

test('finds how far the audio is from the grid', () => {
  // The audio's beats are 45 ms earlier than the grid says: a decoder that trimmed more.
  const { channels, rate } = kicks(124, 0.5 - 0.045, 60);
  const envelope = onsetEnvelope(channels, rate);
  const { offset, strength } = phaseOffset(envelope, { first: 0.5, bpm: 124 }, 5, 35);
  assert.ok(Math.abs(offset + 0.045) < 0.006, `offset ${offset}`);
  assert.ok(strength > 2.5);
});

test('moves a grid onto the audio when the checks agree', () => {
  const { channels, rate } = kicks(120, 1.03, 120);
  const fit = fitGrid(onsetEnvelope(channels, rate), { first: 1, bpm: 120 }, 0, 120);
  assert.equal(fit.sure, true);
  assert.ok(Math.abs(fit.shift - 0.03) < 0.006, `shift ${fit.shift}`);
  assert.ok(Math.abs(fit.grid.bpm - 120) < 0.02);
});

test('corrects a tempo that is slightly out', () => {
  // The grid says 120; the audio is 120.06, so beats creep 0.5 ms earlier each second.
  const { channels, rate } = kicks(120.06, 1, 240);
  const fit = fitGrid(onsetEnvelope(channels, rate), { first: 1, bpm: 120 }, 0, 240);
  assert.equal(fit.sure, true);
  assert.ok(Math.abs(fit.grid.bpm - 120.06) < 0.02, `bpm ${fit.grid.bpm}`);
});

test('leaves the grid alone when there is no beat to find', () => {
  const noise = new Float32Array(22050 * 60);
  let seed = 7;
  for (let i = 0; i < noise.length; i += 1) {
    seed = (seed * 16807) % 2147483647;
    noise[i] = seed / 2147483647 - 0.5;
  }
  const grid = { first: 1, bpm: 120 };
  const fit = fitGrid(onsetEnvelope([noise], 22050), grid, 0, 60);
  assert.equal(fit.sure, false);
  assert.equal(fit.grid, grid);
});

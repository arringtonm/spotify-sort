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

test('the usual offset for a kind of file: a starting value, then what was measured', async () => {
  const { fileKind, expectedOffset, withMeasurement } = await import('../src/lib/decodeOffset.js');
  const frame = (text) => {
    const bytes = new Uint8Array(600);
    bytes.set([0xff, 0xfb, 0x90, 0x00], 0);
    bytes.set([...text].map((c) => c.charCodeAt(0)), 36);
    return bytes;
  };
  assert.equal(fileKind(frame('Info'), '/a/b.mp3'), 'mp3-info');
  assert.equal(fileKind(frame('Xing'), '/a/b.MP3'), 'mp3-xing');
  assert.equal(fileKind(frame(''), '/a/b.mp3'), 'mp3-plain');
  assert.equal(fileKind(frame('Info'), '/a/b.m4a'), 'm4a');

  assert.equal(expectedOffset('mp3-info'), -0.045);
  assert.equal(expectedOffset('m4a'), 0);
  let measured = {};
  for (const v of [-0.02, -0.021, -0.019]) measured = withMeasurement(measured, 'mp3-info', v);
  assert.equal(expectedOffset('mp3-info', measured), -0.045); // not enough yet
  measured = withMeasurement(measured, 'mp3-info', -0.02);
  assert.equal(expectedOffset('mp3-info', measured), -0.02);
  // Measurements that scatter are not a usual offset.
  const scattered = { m4a: [0.05, -0.04, 0.0, 0.03, -0.06] };
  assert.equal(expectedOffset('m4a', scattered), 0);
});

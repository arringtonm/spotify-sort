import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canSeed, keyConfidence, keyRisk } from '../src/lib/trackInfo.js';

const analysed = (keyStrength, keyConfident) => ({
  tempo: 124, pitchClass: 9, key: 'A', mode: 'min', keySource: 'analysis', keyStrength, keyConfident,
});

test('uncertain keys can still start a mix', () => {
  assert.ok(canSeed(analysed(0.75, false)));
  assert.ok(!canSeed({ tempo: 124, pitchClass: null, mode: null }));
  assert.ok(!canSeed({ tempo: null, pitchClass: 9, mode: 'min' }));
});

test('confidence maps key strength to calibrated accuracy', () => {
  assert.equal(keyConfidence(analysed(0.95, true)).percent, 64);
  assert.equal(keyConfidence(analysed(0.85, false)).percent, 34);
  assert.equal(keyConfidence(analysed(0.75, false)).percent, 23);
  assert.equal(keyConfidence(analysed(0.5, false)).percent, 15);
  assert.equal(keyConfidence(analysed(null, false)).percent, null);
  const keysh = (strength) => ({ ...analysed(strength, strength >= 0.7), keyModel: 'keysh' });
  assert.equal(keyConfidence(keysh(0.9)).percent, 80);
  assert.equal(keyConfidence(keysh(0.6)).percent, 50);
  assert.equal(keyConfidence(keysh(0.4)).percent, 35);
  assert.equal(keyConfidence({ ...analysed(0.5, false), keySource: 'rekordbox' }), null);
});

test('risk ranks confident keys ahead of uncertain ones', () => {
  assert.equal(keyRisk({ keySource: 'rekordbox', pitchClass: 9 }), 0);
  assert.ok(keyRisk(analysed(0.95, true)) < keyRisk(analysed(0.75, false)));
});

test('release year comes from the import, else the Serato tag', async () => {
  const { parseYear, trackYear } = await import('../src/lib/trackInfo.js');
  assert.equal(parseYear('2026-03-14'), 2026);
  assert.equal(parseYear(1998), 1998);
  assert.equal(parseYear(''), null);
  assert.equal(parseYear('0'), null);
  assert.equal(trackYear({ year: 2026, serato: { year: '2019' } }), 2026);
  assert.equal(trackYear({ serato: { year: '2019' } }), 2019);
  assert.equal(trackYear({}), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tempoRate,
  snapToBeat,
  entryPoints,
  exitPoints,
  planBlend,
  phraseOrigin,
  anchorBars,
  barEnergies,
  energyChange,
  matchLoudness,
} from '../src/lib/blend.js';
import { readSeratoTags } from '../src/lib/seratoTags.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('tempo matching takes the smallest change, counting half and double time', () => {
  near(tempoRate(126, 124), 126 / 124);
  near(tempoRate(140, 70), 1);
  near(tempoRate(70, 138), 140 / 138);
});

test('without audio, mix points are boundaries and cues that fit', () => {
  const grid = { first: 0.2, bpm: 120 }; // beat 0.5 s, bar 2 s, 8 bars 16 s
  near(snapToBeat(8.31, grid), 8.2);
  const entries = entryPoints(grid, [{ index: 0, seconds: 16.22, name: 'drop' }], 300);
  near(entries.points[0].seconds, 0.2);
  assert.equal(entries.best, 0);
  assert.ok(entries.points.some((p) => p.kind === 'cue' && Math.abs(p.seconds - 16.2) < 1e-6));
  // A 16-bar blend is 32 s; it must finish before the track does.
  const cues = [{ index: 3, seconds: 240.2, name: '' }, { index: 4, seconds: 290, name: '' }];
  const exits = exitPoints(grid, cues, 300, 32);
  assert.ok(exits.points.every((e) => e.seconds + 32 < 300 && e.seconds >= 150));
  // The cue sits on a boundary: one candidate, labelled as the cue.
  assert.equal(exits.points.filter((e) => Math.abs(e.seconds - 240.2) < 0.01).length, 1);
  assert.match(exits.points.find((e) => Math.abs(e.seconds - 240.2) < 0.01).label, /^Cue 4 · 4:00$/);
});

/** A click track at `bpm` whose level per bar comes from `level(bar)`, with a bass tone when `bass(bar)`. */
function synth(bpm, bars, level, bass) {
  const rate = 8000;
  const bar = 240 / bpm;
  const out = new Float32Array(Math.round(bars * bar * rate));
  for (let i = 0; i < out.length; i += 1) {
    const k = Math.floor(i / rate / bar);
    const t = i / rate;
    out[i] = level(k) * (0.3 * Math.sin(2 * Math.PI * 1000 * t) + (bass(k) ? 0.6 * Math.sin(2 * Math.PI * 60 * t) : 0));
  }
  return { channels: [out], rate };
}

test('with audio, the blend starts where the track thins out and ends before it goes quiet', () => {
  const grid = { first: 0, bpm: 120 };
  // 96 bars: 8 quiet intro, full with bass to bar 72, 16 of outro without bass, then 8 of silence.
  const { channels, rate } = synth(120, 96, (k) => (k < 88 ? 1 : 0), (k) => k >= 8 && k < 72);
  const energy = barEnergies(channels, rate, grid);
  assert.equal(energy.total.length, 96);
  near(energy.end, 88 * 2, 1e-6);
  assert.ok(energyChange(energy, 72 * 2) < -6);
  assert.ok(energyChange(energy, 8 * 2) > 6);
  assert.ok(Math.abs(energyChange(energy, 40 * 2)) < 0.5);
  const exits = exitPoints(grid, [], 192, 32, energy);
  const best = exits.points[exits.best];
  near(best.seconds, 72 * 2, 1e-6);
  assert.match(best.label, /^Energy drops/);
  assert.ok(exits.points.every((p) => p.seconds + 32 <= energy.end + 1));
});

test('with audio, the second track comes in where its sound starts', () => {
  const grid = { first: 0, bpm: 120 };
  // 16 bars of silence first, then music; bass from bar 32.
  const { channels, rate } = synth(120, 96, (k) => (k < 16 ? 0 : 1), (k) => k >= 32);
  const energy = barEnergies(channels, rate, grid);
  near(energy.start, 32, 1e-6);
  const entries = entryPoints(grid, [], 192, energy);
  near(entries.points[entries.best].seconds, 32, 1e-6);
  assert.ok(entries.points.every((p) => p.seconds >= 32 - 0.05));
  assert.ok(entries.points.some((p) => /^\+16 bars, lifts/.test(p.label) && Math.abs(p.seconds - 64) < 1e-6));
});

test('phrases are counted from the first cue, not the grid\'s first bar', () => {
  const grid = { first: 0, bpm: 120 }; // bar 2 s
  // Cue 1 on bar 2 (2 s): the track's real first downbeat.
  const cues = [{ index: 0, seconds: 2.01, name: '' }];
  near(phraseOrigin(grid, cues), 2);
  const entries = entryPoints(grid, cues, 300);
  const at = (seconds) => entries.points.find((p) => Math.abs(p.seconds - seconds) < 1e-6);
  assert.match(at(2).label, /^Cue 1/);
  assert.match(at(18).label, /^\+8 bars · 0:18$/); // bar 10, not bar 9
  assert.match(at(34).label, /^\+16 bars/);
  assert.equal(at(16), undefined);
  // Mix-out boundaries sit on the same phrases.
  const exits = exitPoints(grid, cues, 300, 32);
  assert.ok(exits.points.every((p) => Math.abs((((p.seconds - 2) / 16) % 1)) < 1e-6));
  // A cue two beats into a bar moves the bar lines onto it.
  near(anchorBars(grid, [{ index: 0, seconds: 3, name: '' }]).first, 1);
  assert.equal(anchorBars(grid, cues), grid);
});

test('a plan needs grids and room, and offers a suggestion on each side', () => {
  const a = { grid: { first: 0, bpm: 120 }, cues: [], duration: 200 };
  assert.ok(planBlend({ ...a, grid: null }, a).error);
  assert.ok(planBlend({ ...a, duration: 20 }, a, 16).error);
  const plan = planBlend(a, { grid: { first: 0.1, bpm: 124 }, cues: [], duration: 200 }, 8);
  near(plan.overlap, 16);
  near(plan.rate, 120 / 124);
  assert.ok(plan.exits[plan.exitDefault] && plan.entries[plan.entryDefault]);
});

test('loudness is matched by turning the louder track down', () => {
  assert.deepEqual(matchLoudness(0.2, 0.1), { a: 0.5, b: 1 });
  assert.deepEqual(matchLoudness(0.1, 0.2), { a: 1, b: 0.5 });
  assert.deepEqual(matchLoudness(0, 0.2), { a: 1, b: 1 });
});

test('reads a Serato beatgrid and cues from an ID3 tag', () => {
  const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
  const f32 = (v) => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setFloat32(0, v);
    return out;
  };
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const geob = (name, data) => bytes([0], 'application/octet-stream', [0, 0], name, [0], data);
  const grid = bytes([1, 0], u32(1), f32(0.25), f32(124), [0]);
  const cue = bytes([0, 2], u32(31500), [0, 0xcc, 0, 0, 0, 0], 'drop', [0]);
  const inner = bytes([1, 1], 'CUE', [0], u32(cue.length), cue, 'BPMLOCK', [0], u32(1), [0]);
  const markers = bytes([1, 1], btoa(String.fromCharCode(...inner)).replace(/=+$/, ''), [0]);
  const body = bytes(geob('Serato BeatGrid', grid), geob('Serato Markers2', markers));
  const tag = bytes('ID3', [4, 0, 0], [0, 0, (body.length >> 7) & 127, body.length & 127], body, 'audio');
  const { grid: g, cues } = readSeratoTags(tag);
  near(g.first, 0.25);
  assert.equal(g.bpm, 124);
  assert.deepEqual(cues, [{ index: 2, seconds: 31.5, name: 'drop' }]);
  assert.deepEqual(readSeratoTags(bytes('no tags here')), { grid: null, cues: [] });
  // Two sections: 64 beats from 0.5 s to 32.5 s (120 BPM), then 126 BPM.
  const two = bytes([1, 0], u32(2), f32(0.5), u32(64), f32(32.5), f32(126), [0]);
  const changing = bytes(geob('Serato BeatGrid', two));
  const tagged = bytes('ID3', [4, 0, 0], [0, 0, (changing.length >> 7) & 127, changing.length & 127], changing);
  const g2 = readSeratoTags(tagged).grid;
  assert.equal(g2.bpm, 126);
  assert.equal(g2.tempoChanges, true);
  near(g2.opening.bpm, 120, 1e-3);
  near(g2.opening.first, 0.5);
});

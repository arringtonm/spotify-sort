import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempoRate, snapToBeat, entryPoints, exitPoints, planBlend, blendLevels } from '../src/lib/blend.js';
import { readSeratoTags } from '../src/lib/seratoTags.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('tempo matching takes the smallest change, counting half and double time', () => {
  near(tempoRate(126, 124), 126 / 124);
  near(tempoRate(140, 70), 1);
  near(tempoRate(70, 138), 140 / 138);
});

test('mix points land on beats and phrase boundaries', () => {
  const grid = { first: 0.2, bpm: 120 }; // beat 0.5 s, bar 2 s, 8 bars 16 s
  near(snapToBeat(8.31, grid), 8.2);
  const entries = entryPoints(grid, [{ index: 0, seconds: 16.22, name: 'drop' }], 300);
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'cue']);
  near(entries[0].seconds, 0.2);
  near(entries[1].seconds, 16.2);
  // A 16-bar blend is 32 s; it must finish before the track does.
  const exits = exitPoints(grid, [{ index: 3, seconds: 240.2, name: '' }, { index: 4, seconds: 290, name: '' }], 300, 32);
  assert.equal(exits[0].kind, 'cue');
  near(exits[0].seconds, 240.2);
  assert.ok(exits.every((e) => e.seconds + 32 < 300));
  // Boundaries are whole 8-bar blocks from the grid's first beat.
  for (const e of exits.filter((x) => x.kind === 'phrase')) near(((e.seconds - 0.2) / 16) % 1, 0, 1e-6);
});

test('a plan needs grids and room', () => {
  const a = { grid: { first: 0, bpm: 120 }, cues: [], duration: 200 };
  assert.ok(planBlend({ ...a, grid: null }, a).error);
  assert.ok(planBlend({ ...a, duration: 20 }, a, 16).error);
  const plan = planBlend(a, { grid: { first: 0.1, bpm: 124 }, cues: [], duration: 200 }, 8);
  near(plan.overlap, 16);
  near(plan.rate, 120 / 124);
  assert.ok(plan.exits.length && plan.entries.length);
});

test('levels: B fades up, basslines swap at the middle, A fades out', () => {
  assert.deepEqual(blendLevels(0), { aGain: 1, bGain: 0, aBass: -0, bBass: -24 });
  const mid = blendLevels(0.5);
  near(mid.aGain, 1);
  near(mid.bGain, 1);
  near(mid.aBass, -12);
  const end = blendLevels(1);
  near(end.aGain, 0);
  assert.equal(end.bBass, -0);
  assert.equal(end.aBass, -24);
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
});

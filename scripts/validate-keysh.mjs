/**
 * Checks the JavaScript port of Keysh (src/lib/cqt.js + src/lib/keysh.js) against
 * Keysh's own Python output, and scores it on labelled audio.
 *
 *   node scripts/validate-keysh.mjs <dir>
 *
 * <dir> holds  audio/<id>.mp3                       the clips
 *              ref.json                             { id: { short: [24 probs], whole: [24 probs] } } from Python Keysh
 *              labels.json   (optional)             { id: { pc, mode } }
 *              <id>.frames.f32 (optional)           Python spectrogram of the middle 30 s, float32 [144, T]
 *
 * "short" is the middle 30 seconds (what a preview gives), "whole" the full clip.
 */
import { readFileSync, existsSync } from 'node:fs';
import { MPEGDecoder } from 'mpg123-decoder';
import * as ort from 'onnxruntime-web';
import { toMono } from '../src/lib/analyzeAudio.js';
import { logCqt } from '../src/lib/cqt.js';
import { createKeysh } from '../src/lib/keysh.js';

const DIR = process.argv[2];
if (!DIR) throw new Error('usage: node scripts/validate-keysh.mjs <dir>');
const ref = JSON.parse(readFileSync(`${DIR}/ref.json`, 'utf8'));
const labels = existsSync(`${DIR}/labels.json`) ? JSON.parse(readFileSync(`${DIR}/labels.json`, 'utf8')) : null;
const estimate = await createKeysh(ort, readFileSync(new URL('../src/assets/keysh-162k.onnx', import.meta.url)));

const argmax = (p) => p.reduce((best, v, i) => (v > p[best] ? i : best), 0);
const stats = { n: 0, short: { same: 0, drift: 0, right: 0 }, whole: { same: 0, drift: 0, right: 0 }, ms: 0 };

for (const id of Object.keys(ref)) {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  const { channelData, sampleRate, samplesDecoded } = decoder.decode(new Uint8Array(readFileSync(`${DIR}/audio/${id}.mp3`)));
  decoder.free();
  const mono = toMono(channelData, samplesDecoded);
  const n30 = 30 * sampleRate;
  const mid = Math.max(0, Math.floor((mono.length - n30) / 2));
  const cuts = { short: mono.slice(mid, mid + n30), whole: mono };

  const framesFile = `${DIR}/${id}.frames.f32`;
  if (existsSync(framesFile)) {
    const want = new Float32Array(readFileSync(framesFile).buffer.slice(0));
    const got = logCqt(cuts.short, sampleRate).data;
    let diff = 0;
    let size = 0;
    for (let i = 0; i < Math.min(want.length, got.length); i += 1) {
      diff += Math.abs(want[i] - got[i]);
      size += Math.abs(want[i]);
    }
    console.log(`${id}: spectrogram ${got.length} vs ${want.length} values, mean difference ${((100 * diff) / size).toFixed(2)}%`);
  }

  stats.n += 1;
  for (const cut of ['short', 'whole']) {
    const t0 = performance.now();
    const mine = await estimate(cuts[cut], sampleRate);
    if (cut === 'whole') stats.ms += performance.now() - t0;
    const theirs = ref[id][cut];
    const top = argmax(theirs);
    if (mine.pitchClass + (mine.mode === 'min' ? 12 : 0) === top) stats[cut].same += 1;
    stats[cut].drift += Math.abs(mine.confidence - theirs[argmax([...mine.probabilities])]);
    const label = labels?.[id];
    if (label && label.pc === mine.pitchClass && label.mode === mine.mode) stats[cut].right += 1;
  }
}

for (const cut of ['short', 'whole']) {
  const s = stats[cut];
  console.log(
    `${cut}: same key as Python on ${s.same}/${stats.n}, confidence differs by ${(100 * s.drift / stats.n).toFixed(1)} points on average` +
      (labels ? `, exactly right on ${(100 * s.right / stats.n).toFixed(1)}%` : '')
  );
}
console.log(`whole clip: ${(stats.ms / stats.n).toFixed(0)} ms each`);

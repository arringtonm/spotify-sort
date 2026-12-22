/**
 * Checking a beatgrid against the audio itself.
 *
 * A grid from Serato says where the beats should be. Whether they are there
 * depends on things the grid can't know: how this decoder trims the start of an
 * MP3 or M4A compared with Serato's, and whether the track really holds one
 * tempo (a drummer doesn't). So the audio is asked directly: an onset envelope
 * marks where notes and drum hits begin, and a grid is slid and stretched over
 * it until the beats sit on the hits.
 */

/** Envelope frames per second: about 2.9 ms each at 44.1 kHz. */
const HOP = 128;

/**
 * Where sounds begin: for each short frame, how much the level rose over the
 * previous one, in the bass (kicks) and overall (snares, everything else).
 *
 * @param channels  decoded audio, one Float32Array per channel
 * @returns {{ env: Float32Array, step: number }}  `step` is seconds per frame
 */
export function onsetEnvelope(channels, sampleRate) {
  const left = channels[0];
  const right = channels[1] ?? left;
  const frames = Math.floor(left.length / HOP);
  const env = new Float32Array(frames);
  const alpha = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
  let low = 0;
  let lastLow = 0;
  let lastAll = 0;
  for (let f = 0; f < frames; f += 1) {
    let sumLow = 0;
    let sumAll = 0;
    for (let i = f * HOP; i < (f + 1) * HOP; i += 1) {
      const x = (left[i] + right[i]) * 0.5;
      low += alpha * (x - low);
      sumLow += low * low;
      sumAll += x * x;
    }
    // Log levels, so a hit counts by how much it stands out, not how loud the track is.
    const levelLow = Math.log(1e-7 + sumLow / HOP);
    const levelAll = Math.log(1e-7 + sumAll / HOP);
    env[f] = Math.max(0, levelLow - lastLow) + Math.max(0, levelAll - lastAll);
    lastLow = levelLow;
    lastAll = levelAll;
  }
  // The very first frames rise from digital silence: not a beat.
  env[0] = 0;
  return { env, step: HOP / sampleRate };
}

/** The envelope at a time, between frames. */
function at(env, step, seconds) {
  const x = seconds / step;
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= env.length) return 0;
  return env[i] + (env[i + 1] - env[i]) * (x - i);
}

/** How well beats at `first + n * beat` sit on onsets between two times. */
function combScore(env, step, first, beat, from, to) {
  let sum = 0;
  let n = 0;
  for (let k = Math.ceil((from - first) / beat); first + k * beat < to; k += 1) {
    const t = first + k * beat;
    // A hit is a few frames wide: take the best of the frame and its neighbours.
    sum += Math.max(at(env, step, t - step), at(env, step, t), at(env, step, t + step));
    n += 1;
  }
  return n ? sum / n : 0;
}

/**
 * The grid can be this far out and still be pulled onto the audio: a fifth of a
 * beat, and never more than 80 ms. That covers what decoders disagree by (up to
 * about 55 ms) and a slightly misplaced grid, and stays short of the nearest
 * sixteenth note, where a busy hi-hat would otherwise pass for the beat.
 */
const REACH_BEATS = 0.2;
const REACH_SECONDS = 0.08;
/** Bars per window when checking a grid along a track. */
const WINDOW_BARS = 8;

/**
 * How far the audio's beats are from the grid's between two times, keeping the
 * grid's tempo: positive means the audio is later than the grid says.
 *
 * Only looks a little way either side of each beat (see REACH above): a grid
 * further out than that is not something to fix silently.
 *
 * @returns {{ offset: number, strength: number }}  offset in seconds; strength
 *   is how many standard deviations the best fit stands above the rest (under
 *   about 2.5, no clear beat was found)
 */
export function phaseOffset(envelope, grid, from, to) {
  const { env, step } = envelope;
  const beat = 60 / grid.bpm;
  const reach = Math.min(REACH_BEATS * beat, REACH_SECONDS);
  const steps = Math.max(8, Math.round((2 * reach) / step));
  const scores = new Float32Array(steps + 1);
  let best = 0;
  for (let i = 0; i <= steps; i += 1) {
    const shift = (i / steps - 0.5) * 2 * reach;
    scores[i] = combScore(env, step, grid.first + shift, beat, from, to);
    if (scores[i] > scores[best]) best = i;
  }
  let mean = 0;
  for (const v of scores) mean += v / scores.length;
  let spread = 0;
  for (const v of scores) spread += ((v - mean) * (v - mean)) / scores.length;
  // Refine between the steps with a parabola through the peak and its neighbours.
  let fine = 0;
  if (best > 0 && best < steps) {
    const curve = scores[best - 1] - 2 * scores[best] + scores[best + 1];
    if (curve < 0) fine = (0.5 * (scores[best - 1] - scores[best + 1])) / curve;
  }
  return {
    offset: ((best + fine) / steps - 0.5) * 2 * reach,
    // A peak at the very edge of the search is the slope of something further out.
    strength: best < 2 || best > steps - 2 || spread === 0 ? 0 : (scores[best] - mean) / Math.sqrt(spread),
  };
}

const median = (values) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

/**
 * Check a grid against the audio, a few bars at a time.
 *
 * @returns {{ time: number, offset: number }[]}  for each stretch where a clear
 *   beat was found, its middle and how far the audio is from the grid there
 */
export function gridChecks(envelope, grid, from, to) {
  const span = (240 / grid.bpm) * WINDOW_BARS;
  const out = [];
  for (let start = Math.max(from, grid.first); start + span <= to; start += span) {
    const { offset, strength } = phaseOffset(envelope, grid, start, start + span);
    if (strength >= 2.5) out.push({ time: start + span / 2, offset });
  }
  return out;
}

/**
 * Fit a grid to the audio: slide it (a decoder that trims the start of the file
 * differently from Serato moves every beat by the same amount) and, if the
 * checks drift steadily, correct its tempo.
 *
 * @returns {{ grid, shift: number, spread: number, checks: number, sure: boolean }}
 *   `grid` is the corrected grid (the original when not `sure`); `shift` is how
 *   far it moved at its first beat and `spread` how much the checks disagree
 *   with the fit, both in seconds. `sure` needs several checks that agree.
 */
export function fitGrid(envelope, grid, from, to) {
  const checks = gridChecks(envelope, grid, from, to);
  const none = { grid, shift: 0, spread: 0, checks: checks.length, sure: false };
  const possible = Math.floor((to - Math.max(from, grid.first)) / ((240 / grid.bpm) * WINDOW_BARS));
  // A clear beat in at least four stretches, and in a third of the track.
  if (checks.length < 4 || checks.length < possible / 3) return none;
  // The middle of all the pairwise slopes: a few bad checks can't tilt it.
  const slopes = [];
  for (let i = 0; i < checks.length; i += 1) {
    for (let j = i + 1; j < checks.length; j += 1) {
      slopes.push((checks[j].offset - checks[i].offset) / (checks[j].time - checks[i].time));
    }
  }
  // Under about 0.02% is measurement noise, not a tempo error; a tempo is only
  // corrected on plenty of evidence.
  let slope = median(slopes);
  if (Math.abs(slope) < 2e-4 || checks.length < 8) slope = 0;
  const base = median(checks.map((c) => c.offset - slope * c.time));
  const spread = median(checks.map((c) => Math.abs(c.offset - slope * c.time - base)));
  if (spread > 0.012) return { ...none, spread };
  // A beat the grid puts at t is really at t + base + slope * t.
  const first = grid.first + base + slope * grid.first;
  return {
    grid: { ...grid, first, bpm: grid.bpm / (1 + slope) },
    shift: first - grid.first,
    spread,
    checks: checks.length,
    sure: true,
  };
}

/** How far the audio is from the grid around one stretch: the middle of the nearby checks. */
export function localOffset(checks, from, to) {
  const near = checks.filter((c) => c.time >= from && c.time <= to);
  return near.length ? median(near.map((c) => c.offset)) : null;
}

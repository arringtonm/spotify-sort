/**
 * Planning a blend from track A into track B: where A is left, where B comes
 * in, and how much B's tempo changes so the beats line up.
 *
 * Everything here is arithmetic on a beatgrid ({ first, bpm }: the time of a
 * bar's first beat, and the tempo) and cue points. Dance music changes in 8-bar
 * blocks, so with no cue to go by, mix points fall on 8-bar boundaries counted
 * from the grid's first beat.
 */

export const BAR_CHOICES = [8, 16, 32];
const PHRASE_BARS = 8;

export const barSeconds = (bpm) => 240 / bpm;

/**
 * How fast B must play for its beats to match A's. Half and double time count
 * as a match (a 70 BPM track sits under a 140 one), so the smallest change wins.
 */
export function tempoRate(bpmA, bpmB) {
  let best = bpmA / bpmB;
  for (const multiple of [0.5, 2]) {
    const rate = (bpmA * multiple) / bpmB;
    if (Math.abs(Math.log(rate)) < Math.abs(Math.log(best))) best = rate;
  }
  return best;
}

/** The nearest beat to `seconds` on a grid. */
export function snapToBeat(seconds, grid) {
  const beat = 60 / grid.bpm;
  return grid.first + Math.round((seconds - grid.first) / beat) * beat;
}

const label = (seconds) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const cueLabel = (cue) => `Cue ${cue.index + 1}${cue.name ? ` “${cue.name}”` : ''} · ${label(cue.seconds)}`;

/**
 * Places B can come in: its early cues (snapped to the beat) and its first bar.
 * The first is the default: the earliest cue, since that is usually where a DJ
 * marked the track as starting properly.
 */
export function entryPoints(grid, cues, duration) {
  const points = cues
    .filter((c) => c.seconds < duration * 0.5)
    .map((c) => ({ seconds: Math.max(0, snapToBeat(c.seconds, grid)), label: cueLabel(c), kind: 'cue' }));
  const bar = barSeconds(grid.bpm);
  // The first whole bar at or after the start of the audio.
  const firstBar = grid.first - Math.floor(grid.first / bar) * bar;
  if (!points.some((p) => Math.abs(p.seconds - firstBar) < 0.05)) {
    points.push({ seconds: firstBar, label: `First bar · ${label(firstBar)}`, kind: 'start' });
  }
  return points.sort((a, b) => a.seconds - b.seconds);
}

/**
 * Places the blend can start in A, given how long it lasts: late cues that leave
 * room for it, and the 8-bar boundaries near the end. The default (first) is the
 * latest cue that fits, else the last boundary that fits.
 */
export function exitPoints(grid, cues, duration, overlapSeconds) {
  const latest = duration - overlapSeconds - 1;
  const fits = (seconds) => seconds >= 0 && seconds <= latest;
  const fromCues = cues
    .filter((c) => c.seconds > duration * 0.4)
    .map((c) => ({ seconds: snapToBeat(c.seconds, grid), label: cueLabel(c), kind: 'cue' }))
    .filter((p) => fits(p.seconds))
    .reverse();
  const phrase = barSeconds(grid.bpm) * PHRASE_BARS;
  const lastIndex = Math.floor((latest - grid.first) / phrase);
  const boundaries = [];
  for (let k = lastIndex; k > lastIndex - 4; k -= 1) {
    const seconds = grid.first + k * phrase;
    if (fits(seconds) && !fromCues.some((p) => Math.abs(p.seconds - seconds) < 0.05)) {
      boundaries.push({ seconds, label: `8-bar boundary · ${label(seconds)}`, kind: 'phrase' });
    }
  }
  return [...fromCues, ...boundaries];
}

/**
 * @param a, b  { grid, cues, duration } for each track
 * @param bars  length of the blend, in bars of A
 * @returns the options and the tempo change, or { error } when it can't be planned
 */
export function planBlend(a, b, bars = 16) {
  if (!a.grid || !b.grid) return { error: 'Both tracks need a beatgrid.' };
  const overlap = barSeconds(a.grid.bpm) * bars;
  const exits = exitPoints(a.grid, a.cues, a.duration, overlap);
  if (!exits.length) return { error: `The first track is too short for a ${bars}-bar blend.` };
  const rate = tempoRate(a.grid.bpm, b.grid.bpm);
  return { bars, overlap, rate, exits, entries: entryPoints(b.grid, b.cues, b.duration) };
}

/**
 * Levels at `progress` (0 to 1) through the blend, the way a DJ would ride it:
 * B fades up over the first half with its bass held back, the basslines swap
 * over one beat-ish window at the midpoint, then A fades out over the second half.
 *
 * Gains are linear (0 to 1); bass is a low-shelf cut in decibels (0 = untouched).
 */
export function blendLevels(progress) {
  const p = Math.min(1, Math.max(0, progress));
  const swap = Math.min(1, Math.max(0, (p - 0.47) / 0.06));
  return {
    aGain: p < 0.5 ? 1 : Math.cos(((p - 0.5) / 0.5) * (Math.PI / 2)),
    bGain: p < 0.5 ? Math.sin((p / 0.5) * (Math.PI / 2)) : 1,
    aBass: -24 * swap,
    bBass: -24 * (1 - swap),
  };
}

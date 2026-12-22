/**
 * Planning a blend from track A into track B: where A is left, where B comes
 * in, and how much B's tempo changes so the beats line up.
 *
 * Positions come from a beatgrid ({ first, bpm }: the time of a bar's first
 * beat, and the tempo) and cue points. Dance music changes in 8-bar blocks, so
 * candidates are the 8-bar boundaries counted from the first cue (the first real
 * downbeat; failing that, the grid's first beat), plus the cues. Which candidate is suggested comes from listening: the energy of
 * every bar, and how it changes across each boundary (a blend should start
 * where A thins out, and B should come in where it begins something).
 */

export const BAR_CHOICES = [8, 16, 32];
const PHRASE_BARS = 8;
/** Bars compared on each side of a boundary. */
const WINDOW_BARS = 4;
/** How many mix points to offer on each side. */
const OFFERED = 6;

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

/** The first whole bar of the grid at or after the start of the audio. */
const firstBar = (grid) => {
  const bar = barSeconds(grid.bpm);
  return grid.first - Math.floor(grid.first / bar) * bar;
};

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const cueLabel = (cue) => `Cue ${cue.index + 1}${cue.name ? ` “${cue.name}”` : ''}`;

/**
 * How loud each bar is, overall and in the bass (below about 150 Hz).
 *
 * @param channels    the decoded audio, one Float32Array per channel
 * @returns {{ origin, bar, total: Float32Array, bass: Float32Array, start, end, loudness }}
 *   `origin` is the time of bar 0; `start` and `end` bound the audible part
 *   (intros and outros often fade from or to nothing); `loudness` is the level
 *   of the track's full-on bars, for matching one track to another.
 */
export function barEnergies(channels, sampleRate, grid) {
  const bar = barSeconds(grid.bpm);
  const origin = firstBar(grid);
  const samples = channels[0].length;
  const count = Math.max(0, Math.floor((samples / sampleRate - origin) / bar));
  const total = new Float32Array(count);
  const bass = new Float32Array(count);
  const left = channels[0];
  const right = channels[1] ?? left;
  const alpha = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
  let low = 0;
  for (let k = 0; k < count; k += 1) {
    const from = Math.round((origin + k * bar) * sampleRate);
    const to = Math.round((origin + (k + 1) * bar) * sampleRate);
    let sum = 0;
    let sumLow = 0;
    for (let i = from; i < to; i += 1) {
      const x = (left[i] + right[i]) * 0.5;
      low += alpha * (x - low);
      sum += x * x;
      sumLow += low * low;
    }
    total[k] = Math.sqrt(sum / (to - from));
    bass[k] = Math.sqrt(sumLow / (to - from));
  }
  const sorted = Float32Array.from(total).sort();
  const loud = sorted[Math.floor(sorted.length * 0.8)] ?? 0;
  // Audible: within about 26 dB of the track's loud bars.
  const audible = (k) => total[k] > loud * 0.05;
  let first = 0;
  while (first < count && !audible(first)) first += 1;
  let last = count - 1;
  while (last > first && !audible(last)) last -= 1;
  let squares = 0;
  let full = 0;
  for (let k = 0; k < count; k += 1) {
    if (total[k] > loud * 0.5) {
      squares += total[k] * total[k];
      full += 1;
    }
  }
  return {
    origin,
    bar,
    total,
    bass,
    start: origin + first * bar,
    end: count ? origin + (last + 1) * bar : samples / sampleRate,
    loudness: full ? Math.sqrt(squares / full) : 0,
  };
}

/**
 * How much the music steps up (positive) or down (negative) at `seconds`, in
 * decibels: the bars after against the bars before, bass weighted over the rest
 * because the bass arriving or leaving is what a section change mostly is.
 */
export function energyChange(energy, seconds) {
  const k = Math.round((seconds - energy.origin) / energy.bar);
  const side = (values, from, to) => {
    let sum = 0;
    let n = 0;
    for (let i = Math.max(0, from); i < Math.min(values.length, to); i += 1) {
      sum += values[i];
      n += 1;
    }
    return n ? sum / n : 0;
  };
  const step = (values, floor) =>
    20 * Math.log10((side(values, k, k + WINDOW_BARS) + floor) / (side(values, k - WINDOW_BARS, k) + floor));
  const floor = Math.max(energy.loudness * 0.02, 1e-5);
  return 0.6 * step(energy.bass, floor * 0.5) + 0.4 * step(energy.total, floor);
}

/**
 * Where a track's phrases are counted from: its first cue, on the beat. A DJ
 * puts cue 1 on the first real downbeat, which is often not where the grid
 * starts (a pickup, a bar of noise, an intro that begins on bar 2), and every
 * 8-bar block after it follows from there. With no cue, the grid's first beat.
 */
export function phraseOrigin(grid, cues) {
  if (!cues.length) return grid.first;
  return Math.max(0, snapToBeat(Math.min(...cues.map((c) => c.seconds)), grid));
}

/**
 * Move a grid by whole beats so its bar lines pass through the first cue: if
 * that cue is the downbeat, a grid whose bar 1 is a beat or two out is wrong
 * about every bar.
 */
export function anchorBars(grid, cues) {
  if (!cues.length || grid.guessed) return grid;
  const beat = 60 / grid.bpm;
  const beats = Math.round((phraseOrigin(grid, cues) - grid.first) / beat);
  const off = ((beats % 4) + 4) % 4;
  return off ? { ...grid, first: grid.first + off * beat } : grid;
}

/** 8-bar boundaries between two times, counted from `origin`. */
function phraseBoundaries(grid, from, to, origin = grid.first) {
  const phrase = barSeconds(grid.bpm) * PHRASE_BARS;
  const out = [];
  for (let k = Math.ceil((from - origin) / phrase - 1e-6); origin + k * phrase <= to + 1e-6; k += 1) {
    out.push(origin + k * phrase);
  }
  return out;
}

/** "+8 bars", "−16 bars": how far a point is from the phrase origin. */
function barsFrom(origin, seconds, grid) {
  const bars = Math.round((seconds - origin) / barSeconds(grid.bpm));
  return `${bars < 0 ? '−' : '+'}${Math.abs(bars)} bars`;
}

/** Candidates at boundaries and cues; a cue on a boundary is one candidate. */
function candidates(boundaries, cues, grid, fits) {
  const points = boundaries.filter(fits).map((seconds) => ({ seconds, kind: 'phrase', cue: null }));
  for (const cue of cues) {
    const seconds = Math.max(0, snapToBeat(cue.seconds, grid));
    if (!fits(seconds)) continue;
    const same = points.find((p) => Math.abs(p.seconds - seconds) < 0.05);
    if (same) Object.assign(same, { kind: 'cue', cue: same.cue ?? cue });
    else points.push({ seconds, kind: 'cue', cue });
  }
  return points;
}

/** Keep the best few, in time order, and say which is the suggestion. */
function offer(points) {
  const kept = [...points].sort((x, y) => y.score - x.score).slice(0, OFFERED);
  const best = kept[0];
  kept.sort((x, y) => x.seconds - y.seconds);
  return {
    points: kept.map(({ seconds, kind, label }) => ({
      seconds,
      kind,
      name: label,
      time: clock(seconds),
      label: `${label} · ${clock(seconds)}`,
    })),
    best: Math.max(0, kept.indexOf(best)),
  };
}

/**
 * Places B can come in, from the first half of the track. Suggested: where B
 * starts something, as early as possible. Nearly always that is where its sound
 * begins; a cue counts in a point's favour.
 *
 * @returns {{ points: { seconds, kind, name, time, label }[], best: number }}
 */
export function entryPoints(grid, cues, duration, energy = null) {
  const start = energy ? energy.start : firstBar(grid);
  const half = duration * 0.5;
  const fits = (seconds) => seconds >= start - 0.05 && seconds <= half;
  const origin = phraseOrigin(grid, cues);
  const points = candidates(phraseBoundaries(grid, start, half, origin), cues, grid, fits);
  // Where the sound begins, if that is not on a boundary (a pickup, or a short intro).
  if (!points.some((p) => Math.abs(p.seconds - start) < 0.05)) points.push({ seconds: start, kind: 'start', cue: null });
  for (const p of points) {
    // With no audio to go by, the start is taken to be where the track begins.
    const rise = energy ? energyChange(energy, p.seconds) : Math.abs(p.seconds - start) < 0.05 ? 12 : 0;
    p.score = clamp(rise / 12, -0.5, 1) + 0.8 * (1 - (p.seconds - start) / Math.max(1, half - start)) + (p.cue ? 0.3 : 0);
    if (p.cue) p.label = cueLabel(p.cue);
    else if (p.kind === 'start' || Math.abs(p.seconds - start) < 0.05) p.label = 'Start';
    // Counted from the first cue (or, with none, where the sound starts): the next phrases along.
    else p.label = `${barsFrom(cues.length ? origin : start, p.seconds, grid)}${rise >= 3 ? ', lifts' : ''}`;
  }
  return offer(points);
}

/**
 * Places the blend can start in A, given how long it lasts, from the second half
 * of the track. The blend must finish before A's sound does. Suggested: finishing
 * close to A's end so little of the track is lost, and starting where A thins out
 * (an outro beginning) when that is near the end; a cue counts in a point's favour.
 *
 * @returns {{ points: { seconds, kind, label }[], best: number }}
 */
export function exitPoints(grid, cues, duration, overlapSeconds, energy = null) {
  const end = energy ? energy.end : duration - 1;
  const latest = end - overlapSeconds + (energy ? energy.bar * 0.5 : 0);
  let earliest = duration * 0.5;
  // A short track, or a long blend: anywhere it fits.
  const origin = phraseOrigin(grid, cues);
  if (!phraseBoundaries(grid, earliest, latest, origin).length) earliest = 0;
  const fits = (seconds) => seconds >= earliest && seconds <= latest;
  const points = candidates(phraseBoundaries(grid, earliest, latest, origin), cues, grid, fits);
  for (const p of points) {
    const drop = energy ? -energyChange(energy, p.seconds) : 0;
    // Losing the end of the track costs more than a tidy drop gains: a mid-track
    // breakdown is a drop too, and leaving there throws away the rest of the song.
    const unused = (end - (p.seconds + overlapSeconds)) / (duration * 0.3);
    // A coming back up part-way through would land on top of B.
    const returns =
      energy &&
      phraseBoundaries(grid, p.seconds + 1, p.seconds + overlapSeconds - 1, origin).some((t) => energyChange(energy, t) > 4);
    p.score = 0.6 * clamp(drop / 12, -0.5, 1) + (1 - clamp(unused, 0, 1)) + (p.cue ? 0.3 : 0) - (returns ? 0.5 : 0);
    if (p.cue) p.label = cueLabel(p.cue);
    else p.label = drop >= 3 ? 'Energy drops' : '8-bar boundary';
  }
  return offer(points);
}

/**
 * Gains that bring two tracks to the same loudness by turning the louder one
 * down (never up, which could clip).
 */
export function matchLoudness(loudnessA, loudnessB) {
  if (!(loudnessA > 0) || !(loudnessB > 0)) return { a: 1, b: 1 };
  return { a: clamp(loudnessB / loudnessA, 0.35, 1), b: clamp(loudnessA / loudnessB, 0.35, 1) };
}

/**
 * @param a, b  { grid, cues, duration, energy? } for each track
 * @param bars  length of the blend, in bars of A
 * @returns the options and the tempo change, or { error } when it can't be planned
 */
export function planBlend(a, b, bars = 16) {
  if (!a.grid || !b.grid) return { error: 'Both tracks need a beatgrid.' };
  const overlap = barSeconds(a.grid.bpm) * bars;
  const exits = exitPoints(a.grid, a.cues, a.duration, overlap, a.energy);
  if (!exits.points.length) return { error: `The first track is too short for a ${bars}-bar blend.` };
  const entries = entryPoints(b.grid, b.cues, b.duration, b.energy);
  return {
    bars,
    overlap,
    rate: tempoRate(a.grid.bpm, b.grid.bpm),
    exits: exits.points,
    exitDefault: exits.best,
    entries: entries.points,
    entryDefault: entries.best,
  };
}

import { defineStore } from 'pinia';
import { markRaw } from 'vue';
import { readSeratoTags } from '../lib/seratoTags.js';
import { planBlend, barEnergies, matchLoudness, anchorBars, barSeconds, BAR_CHOICES } from '../lib/blend.js';
import { onsetEnvelope, fitGrid } from '../lib/beatAlign.js';
import { computeWaveform } from '../lib/waveform.js';
import { fileKind, expectedOffset, withMeasurement } from '../lib/decodeOffset.js';

/**
 * "Try the blend": play the end of one track into the start of another, beats
 * lined up, the way a DJ would, to hear whether the pair works.
 *
 * Both files are decoded into memory and played as Web Audio buffers, so every
 * start, fade and bass swap is scheduled on the audio clock, to the sample.
 * (Steering two <audio> elements by changing their speed was tried first: it
 * holds sync in Chrome but stutters badly in the Mac app's WebKit.)
 *
 * B is tempo-matched by playing it slightly faster or slower, like a turntable's
 * pitch fader, so its pitch moves with it: 1% is about a sixth of a semitone.
 *
 * Files only for now: previews are 30 seconds from mid-track, with no grid.
 */

/** How much of A plays before the blend starts, in bars. */
const LEAD_BARS = 4;
/** After the blend, B eases back to its own tempo over this many seconds. */
const GLIDE = 8;
/** Scheduling head start, so nothing is asked to happen in the past. */
const AHEAD = 0.12;
const BASS_CUT = -24;
/** A high-pass this low passes everything: the sweep filter at rest. */
const SWEEP_OPEN = 10;

/** The ways one track can hand over to the next. `bars` fixes the length where the choice of 8/16/32 doesn't apply. */
export const STYLES = [
  { id: 'swap', label: 'Bass swap', hint: 'Second track fades up without its bass, the basslines swap half-way, the first fades out.' },
  { id: 'fade', label: 'Crossfade', hint: 'A plain, even crossfade over the whole length.' },
  { id: 'filter', label: 'Filter', hint: 'The first track thins out from the bottom up as the second comes in underneath.' },
  { id: 'echo', label: 'Echo out', bars: 2, hint: 'The first track cuts on the bar and its last beat echoes away over the second.' },
  { id: 'cut', label: 'Cut', bars: 0, hint: 'Straight from one to the other on the bar.' },
];
/** Fade at the edges of a source that starts or stops mid-track. */
const EDGE = 0.012;

// Audio objects stay out of the store: Vue must not make them reactive.
let engine = null;
/** Bumped on every load and close, so a slow load can tell it was superseded. */
let generation = 0;

function stopSources() {
  if (!engine) return;
  clearInterval(engine.timer);
  engine.timer = null;
  for (const deck of [engine.a, engine.b]) {
    if (deck.source) {
      deck.source.onended = null;
      try {
        deck.source.stop();
      } catch {
        // never started
      }
      deck.source.disconnect();
      deck.source = null;
    }
    plain(deck, engine.context.currentTime);
  }
  engine.live = null;
}

function release() {
  if (!engine) return;
  stopSources();
  engine.context.close().catch(() => {});
  engine = null;
}

/** decodeAudioData takes over the buffer it is given, so hand it a copy. */
function copyOf(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  const view = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

/** Both decks meet here: a little headroom, then a limiter, so two full tracks can't clip. */
function makeOutput(context) {
  const master = context.createGain();
  master.gain.value = 0.85;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  master.connect(limiter).connect(context.destination);
  return master;
}

/**
 * source → shelf (bass swap) → sweep (filter transitions) → gain (fades) → trim (loudness match) → output
 *                                    └→ send → echo ⟲ feedback ─────────────┘
 * The echo is fed from before the fader, so it rings on after the track is cut.
 */
function makeDeck(context, buffer, output) {
  const shelf = context.createBiquadFilter();
  shelf.type = 'lowshelf';
  shelf.frequency.value = 220;
  const sweep = context.createBiquadFilter();
  sweep.type = 'highpass';
  sweep.frequency.value = SWEEP_OPEN;
  sweep.Q.value = 0.9;
  const gain = context.createGain();
  const trim = context.createGain();
  shelf.connect(sweep).connect(gain).connect(trim).connect(output);
  const send = context.createGain();
  send.gain.value = 0;
  const echo = context.createDelay(2);
  const feedback = context.createGain();
  feedback.gain.value = 0.55;
  sweep.connect(send).connect(echo).connect(trim);
  echo.connect(feedback).connect(echo);
  return { buffer, shelf, sweep, gain, trim, send, echo, source: null, edge: null, track: null, tags: null };
}

/** Clear a deck's scheduled moves from `now` on and put it back to plain: full level, no filtering, no echo feed. */
function plain(deck, now, level = 1) {
  for (const param of [deck.gain.gain, deck.shelf.gain, deck.sweep.frequency, deck.send.gain]) param.cancelScheduledValues(now);
  deck.gain.gain.setValueAtTime(level, now);
  deck.shelf.gain.setValueAtTime(0, now);
  deck.sweep.frequency.setValueAtTime(SWEEP_OPEN, now);
  deck.send.gain.setValueAtTime(0, now);
}

/** Each source has its own short fade in, so starting mid-track doesn't click. */
function startSource(deck, when, offset, rate = 1) {
  const { context } = engine;
  const source = context.createBufferSource();
  source.buffer = deck.buffer;
  source.playbackRate.value = rate;
  const edge = context.createGain();
  edge.gain.setValueAtTime(0, when);
  edge.gain.linearRampToValueAtTime(1, when + EDGE);
  source.connect(edge).connect(deck.shelf);
  source.start(when, Math.max(0, offset));
  Object.assign(deck, { source, edge });
  return source;
}

/** A quarter of a sine wave, for equal-power fades. */
const FADE_IN = Float32Array.from({ length: 65 }, (_, i) => Math.sin((i / 64) * (Math.PI / 2)));
const FADE_OUT = Float32Array.from(FADE_IN).reverse();
/** The same rise from an audible level, for a track dropped in by hand. */
const FADE_IN_HEARD = Float32Array.from({ length: 65 }, (_, i) => Math.sin((0.4 + 0.6 * (i / 64)) * (Math.PI / 2)));

/**
 * Where a source is in its track at `time`: it runs at `rate` until `glideAt`,
 * then eases to its own tempo over GLIDE seconds.
 */
function positionAt({ time, offset, rate, glideAt }, at) {
  const before = Math.min(at, glideAt) - time;
  const easing = Math.min(Math.max(0, at - glideAt), GLIDE);
  const after = Math.max(0, at - glideAt - GLIDE);
  // Mean speed over the eased stretch so far.
  const mean = rate + ((1 - rate) * easing) / (2 * GLIDE);
  return offset + Math.max(0, before) * rate + easing * mean + after;
}

/** Confirmed decoder offsets by kind of file, remembered between sessions. */
const MEASURED_KEY = 'spotify-sort.decode-offsets';
function measuredOffsets() {
  try {
    return JSON.parse(localStorage.getItem(MEASURED_KEY)) ?? {};
  } catch {
    return {};
  }
}
function rememberOffset(kind, offset) {
  try {
    localStorage.setItem(MEASURED_KEY, JSON.stringify(withMeasurement(measuredOffsets(), kind, offset)));
  } catch {
    // Storage full or unavailable: the starting values still apply.
  }
}

function describe(track, tags, buffer, opening) {
  // No Serato grid: assume the track starts on a beat, and say so.
  let grid = tags.grid ?? (track.tempo ? { first: 0, bpm: track.tempo, guessed: true } : null);
  // A track whose tempo changes is brought in on its opening tempo, and left on its last.
  if (opening && grid?.opening) grid = grid.opening;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
  const duration = buffer.duration;

  // Serato's grid is checked against the audio as this decoder delivers it.
  let fit = null;
  if (grid) {
    const serato = grid;
    const envelope = onsetEnvelope(channels, buffer.sampleRate);
    // The whole track gives the most evidence. If its checks disagree (a tempo
    // that wanders), the part the blend uses may still agree with itself.
    fit = fitGrid(envelope, grid, 0, duration);
    if (!fit.sure) fit = opening ? fitGrid(envelope, grid, 0, duration * 0.5) : fitGrid(envelope, grid, duration * 0.5, duration);
    grid = fit.grid;
    if (fit.sure) {
      // Only a slide teaches anything about the decoder; a tempo fix is the track's own.
      if (!serato.guessed && grid.bpm === serato.bpm) rememberOffset(tags.kind, fit.shift);
    } else if (!serato.guessed) {
      // The beats couldn't be confirmed: apply what this kind of file usually
      // needs, so it isn't left out of step with a track that was corrected.
      grid = { ...grid, first: grid.first + expectedOffset(tags.kind, measuredOffsets()) };
    }
    fit = { ...fit, shift: grid.first - serato.first };
  }
  // Cues were placed on Serato's timeline: they move with the grid. Then the
  // bar lines are put through the first cue, the likeliest true downbeat.
  const cues = fit && !grid.guessed ? tags.cues.map((c) => ({ ...c, seconds: Math.max(0, c.seconds + fit.shift) })) : tags.cues;
  if (grid) grid = anchorBars(grid, cues);

  const mono = new Float32Array(channels[0].length);
  const right = channels[1] ?? channels[0];
  for (let i = 0; i < mono.length; i += 1) mono[i] = (channels[0][i] + right[i]) * 0.5;

  // Large arrays: kept out of Vue's reactivity.
  return markRaw({
    grid,
    cues,
    duration,
    energy: grid ? barEnergies(channels, buffer.sampleRate, grid) : null,
    waveform: computeWaveform(mono, buffer.sampleRate, { binsPerSecond: 100 }),
    fit: fit && { sure: fit.sure, shiftMs: Math.round(fit.shift * 1000), checks: fit.checks },
  });
}

/** The nearest bar line to `seconds`. */
function barLine(grid, seconds) {
  const bar = barSeconds(grid.bpm);
  return Math.max(grid.first % bar, grid.first + Math.round((seconds - grid.first) / bar) * bar);
}

const clock = (seconds) => {
  const t = Math.max(0, Math.round(seconds));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** A mix point picked by hand, shaped like the suggested ones. */
function picked(grid, seconds) {
  const name = `Bar ${Math.round((seconds - grid.first) / barSeconds(grid.bpm)) + 1}`;
  return { seconds, kind: 'bar', name, time: clock(seconds), label: `${name} · ${clock(seconds)}` };
}

export const useBlendStore = defineStore('blend', {
  state: () => ({
    a: null,
    b: null,
    /** idle | loading | ready | playing | error */
    status: 'idle',
    error: '',
    info: null,
    bars: 16,
    /** The kind of transition: an id from STYLES. */
    style: 'swap',
    /** Chosen mix points; null means the suggested one. */
    exitIndex: null,
    entryIndex: null,
    /** Mix points picked by hand on the waveform, in seconds; they win over the above. */
    exitAt: null,
    entryAt: null,
    /** Move B against A: whole beats (the grid's bar 1 can be a beat out) and milliseconds. */
    shiftBeats: 0,
    fineMs: 0,
    /** lead | blend | after, with the bar of the blend being heard. */
    phase: null,
    bar: 0,
    /** Where each track is while playing, in its own seconds; null when not sounding. */
    aTime: null,
    bTime: null,
    /** The first track is still sounding while the next one loads. */
    carrying: false,
  }),

  getters: {
    open: (state) => state.status !== 'idle',
    plan(state) {
      return state.info ? planBlend(state.info.a, state.info.b, state.bars) : null;
    },
    exit(state) {
      if (state.exitAt != null && state.info) return picked(state.info.a.grid, state.exitAt);
      return this.plan?.exits?.[this.exitChoice] ?? null;
    },
    entry(state) {
      if (state.entryAt != null && state.info) return picked(state.info.b.grid, state.entryAt);
      return this.plan?.entries?.[this.entryChoice] ?? null;
    },
    exitChoice(state) {
      if (state.exitAt != null) return -1;
      return state.exitIndex ?? this.plan?.exitDefault ?? 0;
    },
    entryChoice(state) {
      if (state.entryAt != null) return -1;
      return state.entryIndex ?? this.plan?.entryDefault ?? 0;
    },
    /** Lengths that can be planned for this pair. */
    barChoices(state) {
      if (!state.info?.a.grid || !state.info?.b.grid) return BAR_CHOICES;
      return BAR_CHOICES.filter((bars) => !planBlend(state.info.a, state.info.b, bars).error);
    },
    /** How long the transition lasts, in bars of A and in seconds: the chosen length, unless the style fixes it. */
    spanBars(state) {
      return STYLES.find((s) => s.id === state.style)?.bars ?? state.bars;
    },
    span(state) {
      if (!state.info?.a.grid) return 0;
      // A cut still needs a moment to happen in.
      return Math.max(0.05, barSeconds(state.info.a.grid.bpm) * this.spanBars);
    },
    /** Where in B the blend's first moment falls, with the shifts applied. */
    entrySeconds(state) {
      if (!this.entry) return 0;
      return this.entry.seconds + (state.shiftBeats * 60) / state.info.b.grid.bpm + state.fineMs / 1000;
    },
  },

  actions: {
    /**
     * Load and decode both files and plan a blend from `a` into `b`.
     *
     * If `a` is the track the last blend ended on and it is still playing, it
     * carries on without a break and only `b` is loaded: mixing on down a set.
     */
    async load(a, b) {
      if (this.carriesOn(a)) return this.loadNext(a, b);
      this.close();
      const mine = generation;
      Object.assign(this, { a, b, status: 'loading', error: '', exitIndex: null, entryIndex: null, exitAt: null, entryAt: null, shiftBeats: 0, fineMs: 0 });
      let context = null;
      try {
        const { readAudioFile } = await import('../services/localLibraries.js');
        const [bytesA, bytesB] = await Promise.all([readAudioFile(a.serato.path), readAudioFile(b.serato.path)]);
        if (mine !== generation) return;
        const tags = [
          { ...readSeratoTags(copyOf(bytesA)), kind: fileKind(bytesA, a.serato.path) },
          { ...readSeratoTags(copyOf(bytesB)), kind: fileKind(bytesB, b.serato.path) },
        ];
        context = new (window.AudioContext || window.webkitAudioContext)();
        const [bufferA, bufferB] = await Promise.all([
          context.decodeAudioData(copyOf(bytesA)),
          context.decodeAudioData(copyOf(bytesB)),
        ]);
        if (mine !== generation) {
          context.close().catch(() => {});
          return;
        }
        const output = makeOutput(context);
        engine = { context, output, a: makeDeck(context, bufferA, output), b: makeDeck(context, bufferB, output), timer: null, live: null };
        Object.assign(engine.a, { track: a, tags: tags[0] });
        Object.assign(engine.b, { track: b, tags: tags[1] });
        this.describePair(false);
        this.status = 'ready';
      } catch (error) {
        if (mine !== generation) return;
        release();
        if (!engine) context?.close().catch(() => {});
        this.status = 'error';
        this.error = error?.message || 'Could not load those tracks.';
      }
    },

    /** Is `track` the one the last blend ended on, still playing by itself? */
    carriesOn(track) {
      return Boolean(
        engine?.b.source && engine.b.track?.id === track.id && this.status === 'playing' && this.phase === 'after'
      );
    },

    /** Measure both decks, plan, and match their levels. Throws if no blend can be planned. */
    describePair(smooth) {
      const { context, a, b } = engine;
      this.info = {
        a: describe(a.track, a.tags, a.buffer, false),
        b: describe(b.track, b.tags, b.buffer, true),
      };
      const trims = matchLoudness(this.info.a.energy?.loudness, this.info.b.energy?.loudness);
      // A deck that is sounding is eased to its new level, not jumped.
      if (smooth) a.trim.gain.setTargetAtTime(trims.a, context.currentTime, 0.5);
      else a.trim.gain.value = trims.a;
      b.trim.gain.value = trims.b;
      if (!this.info.a.grid || !this.info.b.grid) throw new Error('Both tracks need a tempo to line up.');
      if (!this.barChoices.length) throw new Error('The first track is too short to blend out of.');
      if (!this.barChoices.includes(this.bars)) this.bars = this.barChoices.at(-1);
    },

    /**
     * The second track becomes the first, still playing, and `next` is loaded to
     * blend into. The blend is scheduled for when the playing track reaches its
     * mix-out point; drop the next one in by hand to go sooner.
     */
    async loadNext(current, next) {
      generation += 1;
      const mine = generation;
      clearInterval(engine.timer);
      engine.timer = null;
      Object.assign(this, { a: current, b: next, status: 'loading', carrying: true, error: '', phase: null, aTime: null, bTime: null });
      try {
        const { readAudioFile } = await import('../services/localLibraries.js');
        const bytes = await readAudioFile(next.serato.path);
        if (mine !== generation) return;
        const tags = { ...readSeratoTags(copyOf(bytes)), kind: fileKind(bytes, next.serato.path) };
        const buffer = await engine.context.decodeAudioData(copyOf(bytes));
        if (mine !== generation) return;

        const { context, output } = engine;
        const playing = engine.b;
        const anchor = engine.live?.bAnchor;
        engine.a.gain.disconnect();
        engine.a = playing;
        engine.b = Object.assign(makeDeck(context, buffer, output), { track: next, tags });
        Object.assign(this, { exitIndex: null, entryIndex: null, exitAt: null, entryAt: null, shiftBeats: 0, fineMs: 0, carrying: false });
        this.describePair(true);

        const source = playing.source;
        if (!source || !anchor) {
          // It ran out while the next one loaded.
          engine.live = null;
          this.status = 'ready';
          return;
        }
        // From `steady` on the track runs at its own tempo; where is it then?
        const steady = Math.max(context.currentTime, anchor.glideAt + GLIDE);
        const { rate } = this.plan;
      const overlap = this.span;
      const bars = this.spanBars;
        engine.live = {
          rate,
          overlap,
          bars,
          aFrom: positionAt(anchor, steady),
          aStart: steady,
          blendStart: Infinity,
          blendEnd: Infinity,
          bAnchor: null,
          carried: true,
          // Until `steady` it is still easing to its own tempo; this follows it exactly.
          aAnchor: anchor,
        };
        source.onended = () => engine?.a.source === source && !engine.b.source && this.halt();
        this.status = 'playing';
        this.phase = 'lead';
        this.scheduleAtExit();
        this.startTimer();
      } catch (error) {
        if (mine !== generation) return;
        release();
        Object.assign(this, { status: 'error', carrying: false, error: error?.message || 'Could not load that track.' });
      }
    },

    /** Schedule the automatic blend for when A reaches the mix-out point, if that is still ahead. */
    scheduleAtExit() {
      const { context, live } = engine;
      const at = live.aStart + (this.exit.seconds - live.aFrom);
      if (at > context.currentTime + 0.1) this.scheduleBlend(at);
      else this.cancelBlend();
    },

    /** Take back a scheduled blend: A plays on, B waits to be dropped in. */
    cancelBlend() {
      const { context, a, b, live } = engine;
      const now = context.currentTime;
      this.stopB(now + EDGE);
      plain(a, now);
      plain(b, now, 0);
      // A stop can't be unscheduled, only moved: move it past the end of the track.
      a.source?.stop(now + a.buffer.duration + 60);
      Object.assign(live, { blendStart: Infinity, blendEnd: Infinity, bAnchor: null });
    },

    /** Change the length or the mix points; playback stops so the next play uses them. */
    choose(change) {
      // A suggestion and a hand-picked bar replace each other.
      const patch = { ...change };
      if ('exitIndex' in patch) patch.exitAt = null;
      if ('entryIndex' in patch) patch.entryAt = null;
      const playing = this.status === 'playing';
      // A track carried over from the last blend keeps playing: the blend is
      // re-planned around it, where a fresh pair would start again.
      if (playing && engine.live.carried && this.phase === 'lead') {
        Object.assign(this, patch);
        if (patch.bars) this.exitIndex = null;
        Object.assign(engine.live, { overlap: this.span, bars: this.spanBars });
        this.scheduleAtExit();
        return;
      }
      this.halt();
      Object.assign(this, patch);
      if (patch.bars && this.exitAt == null) this.exitIndex = null;
      // Changing a choice mid-listen means "now let me hear that one".
      if (playing) this.play();
    },

    /** Mix out of the first track ('a') or into the second ('b') at the bar line nearest `seconds`. */
    pickBar(deck, seconds) {
      const { grid, duration } = this.info[deck];
      const at = Math.min(barLine(grid, seconds), duration - barSeconds(grid.bpm));
      this.choose(deck === 'a' ? { exitAt: at } : { entryAt: at });
    },

    /** The same pair the other way round. */
    swap() {
      if (this.a && this.b) this.load(this.b, this.a);
    },

    resetShift() {
      this.shift({ beats: -this.shiftBeats, ms: -this.fineMs });
    },

    /** Move B by beats or milliseconds. While the blend is sounding, B re-starts in its new place. */
    shift({ beats = 0, ms = 0 }) {
      this.shiftBeats += beats;
      this.fineMs += ms;
      const live = engine?.live;
      if (!live || this.status !== 'playing' || !engine.b.source) return;
      const when = engine.context.currentTime + 0.06;
      // After the blend B is alone and easing in tempo: nothing to line up with.
      if (when >= live.blendEnd) return;
      this.stopB(when);
      this.startB(Math.max(when, live.blendStart));
    },

    /** Fade B's current source out, ending at `when`. */
    stopB(when) {
      const { b } = engine;
      if (!b.source) return;
      b.source.onended = null;
      b.edge.gain.cancelScheduledValues(Math.max(0, when - EDGE));
      b.edge.gain.setValueAtTime(1, Math.max(0, when - EDGE));
      b.edge.gain.linearRampToValueAtTime(0, when);
      try {
        b.source.stop(when);
      } catch {
        // not started yet
      }
      b.source = null;
    },

    /** Start B so that at `blendStart` it is at the entry point, beginning no earlier than `from`. */
    startB(from) {
      const { b, live } = engine;
      const { rate } = live;
      // B's position at time t is entrySeconds + (t - blendStart) * rate.
      let when = from;
      let offset = this.entrySeconds + (when - live.blendStart) * rate;
      if (offset < 0) {
        when -= offset / rate;
        offset = 0;
      }
      const source = startSource(b, when, offset, rate);
      const glide = Math.max(when, live.blendEnd);
      live.bAnchor = { time: when, offset, rate, glideAt: glide };
      source.playbackRate.setValueAtTime(rate, glide);
      source.playbackRate.linearRampToValueAtTime(1, glide + GLIDE);
      source.onended = () => b.source === source && this.halt();
    },

    /**
     * Schedule the blend to start at `blendStart` on the audio clock: the fades,
     * the bass swap, A's stop, and B itself.
     *
     * @param manual  B was dropped in by hand, so it is heard from the first beat
     *                (how else would you know you hit it?) and not faded from nothing.
     */
    scheduleBlend(blendStart, manual = false) {
      const { context, a, b, live } = engine;
      const { overlap } = live;
      const now = context.currentTime;
      const end = blendStart + overlap;
      const middle = blendStart + overlap / 2;
      const beat = 60 / this.info.a.grid.bpm;
      Object.assign(live, { blendStart, blendEnd: end });
      plain(a, now);
      plain(b, now, 0);
      const rise = manual ? FADE_IN_HEARD : FADE_IN;
      if (manual) b.gain.gain.setValueAtTime(rise[0], now);
      /** The basslines change hands around the midpoint, over a beat or so. */
      const swapBass = () => {
        a.shelf.gain.setValueAtTime(0, blendStart + overlap * 0.47);
        a.shelf.gain.linearRampToValueAtTime(BASS_CUT, blendStart + overlap * 0.53);
        b.shelf.gain.setValueAtTime(BASS_CUT, now);
        b.shelf.gain.setValueAtTime(BASS_CUT, blendStart + overlap * 0.47);
        b.shelf.gain.linearRampToValueAtTime(0, blendStart + overlap * 0.53);
      };
      /** B straight in at full level at `when`. */
      const bIn = (when) => {
        b.gain.gain.setValueAtTime(0, Math.max(now, when - EDGE));
        b.gain.gain.linearRampToValueAtTime(1, when);
      };
      /** A straight out at `when`. */
      const aOut = (when) => {
        a.gain.gain.setValueAtTime(1, Math.max(now, when - EDGE));
        a.gain.gain.linearRampToValueAtTime(0, when);
      };

      switch (this.style) {
        case 'fade':
          a.gain.gain.setValueCurveAtTime(FADE_OUT, blendStart, overlap);
          b.gain.gain.setValueCurveAtTime(rise, blendStart, overlap);
          break;
        case 'filter':
          // A loses its low end first, then its body, and is faded over the last quarter.
          a.sweep.frequency.setValueAtTime(20, blendStart);
          a.sweep.frequency.exponentialRampToValueAtTime(5000, end);
          a.gain.gain.setValueCurveAtTime(FADE_OUT, blendStart + overlap * 0.75, overlap * 0.25);
          // B opens up from the top down: its bass arrives as A's leaves.
          b.gain.gain.setValueCurveAtTime(rise, blendStart, overlap / 2);
          b.sweep.frequency.setValueAtTime(600, now);
          b.sweep.frequency.setValueAtTime(600, blendStart);
          b.sweep.frequency.exponentialRampToValueAtTime(SWEEP_OPEN, middle);
          break;
        case 'echo': {
          // By hand, A gets one more beat so there is something to echo.
          const cut = manual ? blendStart + beat : blendStart;
          a.echo.delayTime.setValueAtTime(beat * 0.75, now);
          a.send.gain.setValueAtTime(0, Math.max(now, cut - beat - EDGE));
          a.send.gain.linearRampToValueAtTime(1, Math.max(now + EDGE, cut - beat));
          a.send.gain.setValueAtTime(1, cut);
          a.send.gain.linearRampToValueAtTime(0, cut + EDGE);
          aOut(cut);
          bIn(blendStart);
          break;
        }
        case 'cut':
          aOut(blendStart);
          bIn(blendStart);
          break;
        default:
          // Bass swap. A: full until the midpoint, then out. B: up over the first half.
          a.gain.gain.setValueCurveAtTime(FADE_OUT, middle, overlap / 2);
          b.gain.gain.setValueCurveAtTime(rise, blendStart, overlap / 2);
          swapBass();
      }
      a.source?.stop(end + 0.05);
      this.startB(blendStart);
    },

    /**
     * Play the first track, and the blend when it gets to the mix-out point.
     *
     * @param from  where in the first track to start; by default a few bars before
     *              the mix-out point. Past that point, the first track just plays,
     *              for dropping the second in by hand.
     */
    async play({ from = null } = {}) {
      if (!engine || !this.exit || !this.entry) return;
      this.halt();
      const { context, a, b } = engine;
      const { rate } = this.plan;
      const overlap = this.span;
      const bars = this.spanBars;
      await context.resume().catch(() => {});

      const exit = this.exit.seconds;
      const lead = exit - barSeconds(this.info.a.grid.bpm) * LEAD_BARS;
      const aFrom = Math.max(0, Number.isFinite(from) ? from : lead);
      const start = context.currentTime + AHEAD;
      engine.live = { rate, overlap, bars, aFrom, aStart: start, blendStart: Infinity, blendEnd: Infinity, bAnchor: null };

      plain(a, context.currentTime);
      b.gain.gain.setValueAtTime(0, context.currentTime);
      const source = startSource(a, start, aFrom);
      // The first track ran out with nothing coming in.
      source.onended = () => a.source === source && !b.source && this.halt();
      if (aFrom <= exit) this.scheduleBlend(start + (exit - aFrom));

      this.status = 'playing';
      this.phase = 'lead';
      this.bar = 0;
      this.startTimer();
    },

    /** Keep the phase, bar count and playheads up to date while sound plays. */
    startTimer() {
      const { context } = engine;
      engine.timer = setInterval(() => {
        const { live } = engine;
        // What is heard now left the audio clock a little earlier.
        const now = context.currentTime - (context.outputLatency || context.baseLatency || 0);
        const progress = (now - live.blendStart) / live.overlap;
        const aNow = live.aAnchor ? positionAt(live.aAnchor, now) : live.aFrom + Math.max(0, now - live.aStart);
        this.aTime = progress < 1 ? aNow : null;
        // Close enough for a playhead: ignores the tempo easing after the blend.
        const anchor = live.bAnchor;
        this.bTime = anchor && progress >= 0 && now >= anchor.time ? positionAt(anchor, now) : null;
        if (progress >= 1) this.phase = 'after';
        else if (progress >= 0) {
          this.phase = 'blend';
          this.bar = Math.min(live.bars, Math.floor(progress * live.bars) + 1);
        } else this.phase = 'lead';
      }, 50);
    },

    /**
     * Drop the second track in by hand: it starts this instant from that mix
     * point (both tracks are already in memory), and the blend runs from here.
     * Timing is yours, as with a cue button on a deck. Once the first track has
     * gone, it simply jumps the second track to that point.
     */
    dropIn(index) {
      const live = engine?.live;
      if (!live || this.status !== 'playing') return;
      const { context, b } = engine;
      const now = context.currentTime;
      const alone = now >= live.blendEnd;
      this.stopB(now + EDGE);
      Object.assign(this, { entryIndex: index, entryAt: null, shiftBeats: 0, fineMs: 0 });
      if (alone) {
        plain(b, now);
        this.startBAt(now, this.entrySeconds);
      } else {
        this.scheduleBlend(now, true);
      }
    },

    /** B alone from `offset`, at its own tempo. */
    startBAt(when, offset) {
      const { b } = engine;
      const source = startSource(b, when, offset, 1);
      engine.live.bAnchor = { time: when, offset, rate: 1, glideAt: when };
      source.onended = () => b.source === source && this.halt();
    },

    /** Stop the sound, keep the panel and the plan. */
    halt() {
      stopSources();
      if (this.status === 'playing') this.status = 'ready';
      Object.assign(this, { phase: null, aTime: null, bTime: null });
    },

    close() {
      generation += 1;
      release();
      Object.assign(this, { a: null, b: null, status: 'idle', error: '', info: null, phase: null, carrying: false });
    },
  },
});

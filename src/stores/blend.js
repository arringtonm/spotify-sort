import { defineStore } from 'pinia';
import { readSeratoTags } from '../lib/seratoTags.js';
import { planBlend, barSeconds, BAR_CHOICES } from '../lib/blend.js';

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
    const now = engine.context.currentTime;
    deck.gain.gain.cancelScheduledValues(now);
    deck.shelf.gain.cancelScheduledValues(now);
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

function makeDeck(context, buffer) {
  const shelf = context.createBiquadFilter();
  shelf.type = 'lowshelf';
  shelf.frequency.value = 220;
  const gain = context.createGain();
  shelf.connect(gain).connect(context.destination);
  return { buffer, shelf, gain, source: null };
}

function startSource(deck, when, offset, rate = 1) {
  const source = engine.context.createBufferSource();
  source.buffer = deck.buffer;
  source.playbackRate.value = rate;
  source.connect(deck.shelf);
  source.start(when, Math.max(0, offset));
  deck.source = source;
  return source;
}

/** A quarter of a sine wave, for equal-power fades. */
const FADE_IN = Float32Array.from({ length: 65 }, (_, i) => Math.sin((i / 64) * (Math.PI / 2)));
const FADE_OUT = Float32Array.from(FADE_IN).reverse();

const describe = (track, tags, duration) => ({
  // No Serato grid: assume the track starts on a beat, and say so.
  grid: tags.grid ?? (track.tempo ? { first: 0, bpm: track.tempo, guessed: true } : null),
  cues: tags.cues,
  duration,
});

export const useBlendStore = defineStore('blend', {
  state: () => ({
    a: null,
    b: null,
    /** idle | loading | ready | playing | error */
    status: 'idle',
    error: '',
    info: null,
    bars: 16,
    exitIndex: 0,
    entryIndex: 0,
    /** Move B against A: whole beats (the grid's bar 1 can be a beat out) and milliseconds. */
    shiftBeats: 0,
    fineMs: 0,
    /** lead | blend | after, with the bar of the blend being heard. */
    phase: null,
    bar: 0,
  }),

  getters: {
    open: (state) => state.status !== 'idle',
    plan(state) {
      return state.info ? planBlend(state.info.a, state.info.b, state.bars) : null;
    },
    exit() {
      return this.plan?.exits?.[this.exitIndex] ?? this.plan?.exits?.[0] ?? null;
    },
    entry() {
      return this.plan?.entries?.[this.entryIndex] ?? this.plan?.entries?.[0] ?? null;
    },
    /** Lengths that fit in A. */
    barChoices(state) {
      if (!state.info?.a.grid) return BAR_CHOICES;
      return BAR_CHOICES.filter((bars) => barSeconds(state.info.a.grid.bpm) * bars < state.info.a.duration - 2);
    },
    /** Where in B the blend's first moment falls, with the shifts applied. */
    entrySeconds(state) {
      if (!this.entry) return 0;
      return this.entry.seconds + (state.shiftBeats * 60) / state.info.b.grid.bpm + state.fineMs / 1000;
    },
  },

  actions: {
    /** Load and decode both files and plan a blend from `a` into `b`. */
    async load(a, b) {
      this.close();
      const mine = generation;
      Object.assign(this, { a, b, status: 'loading', error: '', exitIndex: 0, entryIndex: 0, shiftBeats: 0, fineMs: 0 });
      let context = null;
      try {
        const { readAudioFile } = await import('../services/localLibraries.js');
        const [bytesA, bytesB] = await Promise.all([readAudioFile(a.serato.path), readAudioFile(b.serato.path)]);
        if (mine !== generation) return;
        const tags = [readSeratoTags(copyOf(bytesA)), readSeratoTags(copyOf(bytesB))];
        context = new (window.AudioContext || window.webkitAudioContext)();
        const [bufferA, bufferB] = await Promise.all([
          context.decodeAudioData(copyOf(bytesA)),
          context.decodeAudioData(copyOf(bytesB)),
        ]);
        if (mine !== generation) {
          context.close().catch(() => {});
          return;
        }
        engine = { context, a: makeDeck(context, bufferA), b: makeDeck(context, bufferB), timer: null, live: null };
        this.info = {
          a: describe(a, tags[0], bufferA.duration),
          b: describe(b, tags[1], bufferB.duration),
        };
        if (!this.barChoices.includes(this.bars)) this.bars = this.barChoices.at(-1) ?? 8;
        if (this.plan?.error) throw new Error(this.plan.error);
        this.status = 'ready';
      } catch (error) {
        if (mine !== generation) return;
        release();
        if (!engine) context?.close().catch(() => {});
        this.status = 'error';
        this.error = error?.message || 'Could not load those tracks.';
      }
    },

    /** Change the length or the mix points; playback stops so the next play uses them. */
    choose(patch) {
      this.halt();
      Object.assign(this, patch);
      if (patch.bars) this.exitIndex = 0;
    },

    /** Move B by beats or milliseconds. While the blend is sounding, B re-starts in its new place. */
    shift({ beats = 0, ms = 0 }) {
      this.shiftBeats += beats;
      this.fineMs += ms;
      const live = engine?.live;
      if (!live || this.status !== 'playing') return;
      const { context, b } = engine;
      const when = context.currentTime + 0.06;
      // After the blend B is alone and easing in tempo: nothing to line up with.
      if (when >= live.blendEnd) return;
      b.source.onended = null;
      try {
        b.source.stop(when);
      } catch {
        // not started yet
      }
      this.startB(Math.max(when, live.blendStart));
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
      source.playbackRate.setValueAtTime(rate, live.blendEnd);
      source.playbackRate.linearRampToValueAtTime(1, live.blendEnd + GLIDE);
      source.onended = () => b.source === source && this.halt();
    },

    async play() {
      if (!engine || !this.exit || !this.entry) return;
      this.halt();
      const { context, a, b } = engine;
      const { rate, overlap, bars } = this.plan;
      await context.resume().catch(() => {});

      const exit = this.exit.seconds;
      const from = Math.max(0, exit - barSeconds(this.info.a.grid.bpm) * LEAD_BARS);
      const start = context.currentTime + AHEAD;
      const blendStart = start + (exit - from);
      const middle = blendStart + overlap / 2;
      const blendEnd = blendStart + overlap;
      engine.live = { rate, blendStart, blendEnd };

      // A: full until the midpoint, then out; its bass goes at the swap.
      a.gain.gain.setValueAtTime(1, start);
      a.gain.gain.setValueCurveAtTime(FADE_OUT, middle, overlap / 2);
      a.shelf.gain.setValueAtTime(0, start);
      a.shelf.gain.setValueAtTime(0, blendStart + overlap * 0.47);
      a.shelf.gain.linearRampToValueAtTime(BASS_CUT, blendStart + overlap * 0.53);
      // B: up over the first half with its bass held back, then the bass comes in.
      b.gain.gain.setValueAtTime(0, start);
      b.gain.gain.setValueCurveAtTime(FADE_IN, blendStart, overlap / 2);
      b.shelf.gain.setValueAtTime(BASS_CUT, start);
      b.shelf.gain.setValueAtTime(BASS_CUT, blendStart + overlap * 0.47);
      b.shelf.gain.linearRampToValueAtTime(0, blendStart + overlap * 0.53);

      startSource(a, start, from).stop(blendEnd + 0.05);
      this.startB(blendStart);

      this.status = 'playing';
      this.phase = 'lead';
      this.bar = 0;
      engine.timer = setInterval(() => {
        const progress = (context.currentTime - blendStart) / overlap;
        if (progress >= 1) this.phase = 'after';
        else if (progress >= 0) {
          this.phase = 'blend';
          this.bar = Math.min(bars, Math.floor(progress * bars) + 1);
        }
      }, 100);
    },

    /** Stop the sound, keep the panel and the plan. */
    halt() {
      stopSources();
      if (this.status === 'playing') this.status = 'ready';
      this.phase = null;
    },

    close() {
      generation += 1;
      release();
      Object.assign(this, { a: null, b: null, status: 'idle', error: '', info: null, phase: null });
    },
  },
});

<template>
  <!-- Try a blend: the end of one track into the start of another. Floats above
       the player so the list stays usable while you listen. -->
  <Transition
    enter-from-class="translate-y-2 opacity-0"
    leave-to-class="translate-y-2 opacity-0"
    enter-active-class="transition duration-150 ease-out"
    leave-active-class="transition duration-100 ease-in"
  >
    <section
      v-if="blend.open"
      class="fixed right-3 bottom-[calc(var(--player-h,0px)+env(safe-area-inset-bottom)+0.75rem)] z-40 max-h-[calc(100dvh-var(--player-h,0px)-6rem)] w-[min(46rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface p-5 shadow-pop"
      aria-labelledby="blend-title"
    >
      <div class="flex items-start gap-1">
        <div class="min-w-0 flex-1">
          <h2
            id="blend-title"
            class="text-xs font-medium text-accent"
          >
            Try the blend
          </h2>
          <p
            v-if="blend.status === 'loading' || blend.status === 'error'"
            class="truncate text-sm"
          >
            <span class="font-semibold">{{ blend.a.title }}</span>
            <span class="text-muted"> into </span>
            <span class="font-semibold">{{ blend.b.title }}</span>
          </p>
          <p
            v-else
            class="text-xs text-muted tabular"
          >
            {{ tempoLine }}
          </p>
        </div>
        <div
          v-if="blend.status === 'ready' || blend.status === 'playing'"
          role="radiogroup"
          aria-label="Waveform view"
          class="flex shrink-0 rounded-full border border-border p-0.5"
        >
          <button
            v-for="option in [{ whole: true, label: 'Whole tracks' }, { whole: false, label: 'Zoom in' }]"
            :key="option.label"
            type="button"
            role="radio"
            :aria-checked="whole === option.whole"
            class="h-7 rounded-full px-3 text-xs whitespace-nowrap text-muted hover:text-text aria-checked:bg-accent-soft aria-checked:text-text pointer-coarse:h-9"
            @click="whole = option.whole"
          >
            {{ option.label }}
          </button>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Swap: blend the second track into the first"
          title="Swap the two tracks"
          :disabled="blend.status === 'loading'"
          @click="blend.swap()"
        >
          <ArrowLeftRight />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close blend"
          @click="blend.close()"
        >
          <X />
        </Button>
      </div>

      <p
        v-if="blend.status === 'loading'"
        class="mt-3 text-sm text-muted"
      >
        {{ blend.carrying ? `Loading the next track. “${blend.a.title}” plays on.` : 'Loading both files…' }}
      </p>
      <p
        v-else-if="blend.status === 'error'"
        class="mt-3 text-sm text-danger"
        role="alert"
      >
        {{ blend.error }}
      </p>

      <template v-else>
        <p
          v-for="note in notes"
          :key="note"
          class="mt-1 text-xs text-warn"
        >
          {{ note }}
        </p>

        <!-- Each track: its name, its part of the blend drawn bar by bar, and
             the mix points as buttons. -->
        <div
          v-for="deck in decks"
          :key="deck.id"
          class="mt-4"
        >
          <p
            :id="`blend-${deck.id}`"
            class="mb-1.5 flex items-baseline gap-2 text-sm"
          >
            <span class="shrink-0 text-xs text-muted">{{ deck.verb }}</span>
            <span class="truncate font-semibold">{{ deck.track.title }}</span>
            <!-- How the beatgrid was placed, so a pair that flams can be traced to a track. -->
            <span
              v-if="deck.beats"
              class="shrink-0 text-[11px] text-subtle"
              :class="{ 'text-warn': !deck.info.fit.sure }"
            >{{ deck.beats }}</span>
            <span class="ml-auto shrink-0 font-mono text-xs text-muted tabular">{{ deck.point.label }}</span>
          </p>
          <BlendStrip
            :waveform="deck.info.waveform"
            :grid="deck.info.grid"
            :from="deck.from"
            :to="deck.to"
            :blend-from="deck.blendFrom"
            :blend-to="deck.blendTo"
            :chosen="deck.point.seconds"
            :points="deck.points"
            :playhead="deck.playhead"
            :label="deck.id === 'a' ? 'Bar to start mixing out of the first track' : 'Bar to bring the second track in'"
            @pick="blend.pickBar(deck.id, $event)"
            @play="deck.id === 'a' && playFrom($event)"
          />
          <div
            role="radiogroup"
            :aria-labelledby="`blend-${deck.id}`"
            class="mt-1.5 flex flex-wrap gap-1.5"
          >
            <button
              v-for="(point, i) in deck.points"
              :key="i"
              type="button"
              role="radio"
              :aria-checked="i === deck.chosen"
              :aria-label="`${point.label}${i === deck.suggested ? ', suggested' : ''}`"
              :class="chipClass"
              @click="blend.choose({ [deck.key]: i })"
            >
              <span class="flex items-center gap-1 font-mono text-sm tabular">
                {{ point.time }}
                <Sparkles
                  v-if="i === deck.suggested"
                  class="size-3 text-accent"
                  aria-hidden="true"
                />
              </span>
              <span class="max-w-24 truncate text-[11px] leading-tight text-muted">{{ short(point) }}</span>
            </button>
          </div>

          <!-- By hand: start the second track this instant, like a cue button on a deck. -->
          <div
            v-if="deck.id === 'b'"
            class="mt-2 flex flex-wrap items-center gap-1.5"
          >
            <p class="basis-full text-xs text-muted">
              Drop in now
              <span class="text-subtle">· {{ blend.status === 'playing' ? 'press on the beat; the blend runs from there' : 'play the first track, then press on the beat' }}</span>
            </p>
            <button
              v-for="(point, i) in deck.points"
              :key="i"
              type="button"
              :class="padClass"
              :disabled="blend.status !== 'playing'"
              :aria-label="`Start the second track now from ${point.label}`"
              @pointerdown.prevent="blend.dropIn(i)"
              @keydown.enter.prevent="blend.dropIn(i)"
              @keydown.space.prevent="blend.dropIn(i)"
            >
              <Play aria-hidden="true" />{{ point.time }}
            </button>
          </div>
        </div>
        <p class="mt-1.5 flex items-center gap-1 text-[11px] text-subtle">
          <Sparkles
            class="size-3 text-accent"
            aria-hidden="true"
          /> suggested · click a bar to mix there · ⌥-click the first track to play from there
        </p>

        <!-- How one hands over to the other. -->
        <div
          role="radiogroup"
          aria-label="Transition"
          class="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-3"
        >
          <span class="mr-1 text-xs text-muted">Transition</span>
          <button
            v-for="style in STYLES"
            :key="style.id"
            type="button"
            role="radio"
            :aria-checked="blend.style === style.id"
            :title="style.hint"
            class="h-8 rounded-lg border border-border px-2.5 text-sm text-muted hover:text-text aria-checked:border-accent aria-checked:bg-accent-soft aria-checked:text-text pointer-coarse:h-10"
            @click="blend.choose({ style: style.id })"
          >
            {{ style.label }}
          </button>
          <p class="basis-full text-xs text-subtle">
            {{ currentStyle.hint }}
          </p>
        </div>

        <div class="mt-3 flex items-center gap-2">
          <Button
            v-if="blend.status !== 'playing'"
            variant="primary"
            size="sm"
            @click="play"
          >
            <Play /> Play blend
          </Button>
          <Button
            v-else
            variant="secondary"
            size="sm"
            @click="blend.halt()"
          >
            <Square /> Stop
          </Button>
          <div
            role="radiogroup"
            aria-label="Blend length"
            class="flex rounded-lg border border-border p-0.5"
            :class="{ 'opacity-45': fixedLength }"
            :title="fixedLength ? `${currentStyle.label} has its own length` : null"
          >
            <button
              v-for="bars in blend.barChoices"
              :key="bars"
              type="button"
              role="radio"
              :aria-checked="blend.bars === bars"
              :aria-label="`${bars} bars`"
              :disabled="fixedLength"
              class="h-8 rounded-md px-2.5 text-sm text-muted tabular hover:text-text aria-checked:bg-accent-soft aria-checked:text-text pointer-coarse:h-10"
              @click="blend.choose({ bars })"
            >
              {{ bars }}
            </button>
            <span class="self-center pr-2 pl-1 text-xs text-muted">bars</span>
          </div>
          <Button
            v-if="blend.phase === 'after'"
            variant="outline"
            size="sm"
            title="Keep this track playing and find what mixes out of it"
            @click="mixOn"
          >
            <Shuffle /> Mix on
          </Button>
          <!-- Takes the leftover width, so the buttons don't move as the phase changes. -->
          <span
            class="min-w-0 flex-1 truncate text-right text-xs text-muted tabular"
            aria-live="polite"
          >{{ phaseLine }}</span>
        </div>

        <p
          v-if="blend.phase === 'after'"
          class="mt-2 text-xs text-muted"
        >
          To keep going, open ⋯ on the next track and choose Try the blend. This one plays on while it loads.
        </p>

        <!-- If the beats flam or the bars feel crossed, move the second track.
             The caption row keeps its height, so nothing jumps when a move shows. -->
        <div class="mt-3 text-xs text-muted">
          <p class="flex h-9 items-center gap-1">
            <span>Move second track</span>
            <template v-if="blend.shiftBeats || blend.fineMs">
              <span class="ml-auto text-text tabular">{{ shiftLine }}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Undo the move"
                title="Undo the move"
                @click="blend.resetShift()"
              >
                <RotateCcw />
              </Button>
            </template>
          </p>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="step in steps"
              :key="step.label"
              type="button"
              :class="stepClass"
              :aria-label="step.aria"
              @click="blend.shift(step.by)"
            >
              {{ step.label }}
            </button>
          </div>
        </div>
      </template>
    </section>
  </Transition>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { X, Play, Square, ArrowLeftRight, RotateCcw, Sparkles, Shuffle } from '@lucide/vue';
import Button from './ui/Button.vue';
import BlendStrip from './BlendStrip.vue';
import { useBlendStore, STYLES } from '@/stores/blend.js';
import { usePlayerStore } from '@/stores/player.js';
import { useFiltersStore } from '@/stores/filters.js';
import { canSeed } from '@/lib/trackInfo.js';

const blend = useBlendStore();
const player = usePlayerStore();
const filters = useFiltersStore();

const currentStyle = computed(() => STYLES.find((s) => s.id === blend.style) ?? STYLES[0]);
/** Echo out and Cut happen on the bar: the 8/16/32 choice doesn't apply. */
const fixedLength = computed(() => currentStyle.value.bars != null);

/** Show each whole track, or (default) the half the blend is in, where bars are wide enough to pick. */
const whole = ref(false);

const chipClass =
  'flex min-h-10 flex-col items-start justify-center rounded-lg border border-border px-2.5 py-1 text-left hover:bg-surface-2 aria-checked:border-accent aria-checked:bg-accent-soft pointer-coarse:min-h-11';
const padClass =
  'flex h-8 items-center gap-1 rounded-lg bg-surface-2 px-2 font-mono text-xs tabular hover:bg-surface-3 active:bg-accent active:text-accent-fg disabled:pointer-events-none disabled:opacity-45 pointer-coarse:h-11 [&_svg]:size-3';
const stepClass =
  'h-8 rounded-lg border border-border px-2 text-xs text-text tabular hover:bg-surface-2 pointer-coarse:h-10';

const steps = [
  { label: '−1 beat', aria: 'Second track one beat earlier', by: { beats: -1 } },
  { label: '+1 beat', aria: 'Second track one beat later', by: { beats: 1 } },
  { label: '−10 ms', aria: 'Second track 10 milliseconds earlier', by: { ms: -10 } },
  { label: '+10 ms', aria: 'Second track 10 milliseconds later', by: { ms: 10 } },
];

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const bpm = (n) => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1));

/** What a mix point is, in a word or two (the time is shown beside it). */
function short(point) {
  if (point.kind === 'cue') return point.name;
  return { 'Energy drops': 'Drops', 'Energy lifts': 'Lifts', '8-bar boundary': '8 bars' }[point.name] ?? point.name;
}

/** How a track's beatgrid was placed against its audio, in a few words. */
function beatsNote(info) {
  if (!info.fit || info.grid.guessed) return '';
  const ms = info.fit.shiftMs;
  const moved = ms ? `${ms > 0 ? '+' : '−'}${Math.abs(ms)} ms` : 'as Serato has them';
  return info.fit.sure ? `beats ${moved}, checked` : `beats ${moved}, unchecked`;
}

/** The two rows: the end of the first track, the start of the second. */
const decks = computed(() => {
  const { a, b } = blend.info;
  const plan = blend.plan;
  const exit = blend.exit;
  const entry = blend.entry;
  const barA = 240 / a.grid.bpm;
  const barB = 240 / b.grid.bpm;
  const earliest = Math.min(exit.seconds, ...plan.exits.map((p) => p.seconds));
  const latest = Math.max(entry.seconds, ...plan.entries.map((p) => p.seconds));
  return [
    {
      id: 'a',
      key: 'exitIndex',
      verb: 'Leave',
      track: blend.a,
      info: a,
      point: exit,
      beats: beatsNote(a),
      // The second half of the track, or more if a mix point is earlier.
      from: whole.value ? 0 : Math.max(0, Math.min(a.duration * 0.5, earliest - barA * 8)),
      to: a.duration,
      blendFrom: exit.seconds,
      blendTo: exit.seconds + blend.span,
      points: plan.exits,
      chosen: blend.exitChoice,
      suggested: plan.exitDefault,
      playhead: blend.aTime,
    },
    {
      id: 'b',
      key: 'entryIndex',
      verb: 'Bring in',
      track: blend.b,
      info: b,
      point: entry,
      beats: beatsNote(b),
      from: 0,
      to: whole.value ? b.duration : Math.min(b.duration, Math.max(b.duration * 0.5, latest + plan.overlap * plan.rate) + barB * 8),
      blendFrom: blend.entrySeconds,
      blendTo: blend.entrySeconds + blend.span * plan.rate,
      points: plan.entries,
      chosen: blend.entryChoice,
      suggested: plan.entryDefault,
      playhead: blend.bTime,
    },
  ];
});

const tempoLine = computed(() => {
  const { a, b } = blend.info;
  const change = (blend.plan.rate - 1) * 100;
  const moved = Math.abs(change) < 0.05 ? 'same tempo' : `second track ${change > 0 ? 'sped up' : 'slowed'} ${Math.abs(change).toFixed(1)}%`;
  return `${bpm(a.grid.bpm)} into ${bpm(b.grid.bpm)} BPM · ${moved}`;
});

const notes = computed(() => {
  const out = [];
  const { a, b } = blend.info;
  if (Math.abs(blend.plan.rate - 1) > 0.03) out.push('A big tempo change: the second track’s pitch moves with it, so the keys may rub.');
  if (a.grid.guessed || b.grid.guessed) out.push('No Serato beatgrid on one of these, so line the beats up by ear below.');

  if (a.grid.tempoChanges || b.grid.tempoChanges) out.push('One of these changes tempo part-way; the beats may drift.');
  return out;
});

const phaseLine = computed(() => {
  if (blend.status !== 'playing') return '';
  if (blend.phase === 'lead') return blend.bTime == null && engineWaits.value ? 'Blend at the mix-out point' : 'First track';
  if (blend.phase === 'blend') return fixedLength.value ? currentStyle.value.label : `Bar ${blend.bar} of ${blend.bars}`;
  return 'Second track';
});

/** While a carried-over track plays, the blend may be minutes away: say it is coming. */
const engineWaits = computed(() => blend.exit && blend.aTime != null && blend.exit.seconds - blend.aTime > 12);

const shiftLine = computed(() => {
  const parts = [];
  if (blend.shiftBeats) parts.push(`${signed(blend.shiftBeats)} beat${Math.abs(blend.shiftBeats) === 1 ? '' : 's'}`);
  if (blend.fineMs) parts.push(`${signed(blend.fineMs)} ms`);
  return parts.join(', ');
});

function play() {
  player.pause();
  blend.play();
}

/** Show what mixes out of the track now playing; it keeps playing meanwhile. */
function mixOn() {
  if (canSeed(blend.b)) filters.seed(blend.b);
}

function playFrom(seconds) {
  player.pause();
  blend.play({ from: seconds });
}

// One thing plays at a time: starting the normal player stops the blend.
watch(
  () => player.currentId && !player.paused,
  (playing) => playing && blend.halt()
);
</script>

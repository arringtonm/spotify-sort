<template>
  <!-- One track's part in the blend, as its waveform: bar lines and numbers,
       where the blend falls, the suggested mix points, the chosen one, and a
       playhead. Click a bar to mix there; Option-click to play from there. -->
  <div>
    <!-- Bar numbers, counted from Serato's first beat. Only with a real beatgrid:
         a guessed one would number bars that may not be there. -->
    <div
      class="relative h-3.5"
      aria-hidden="true"
    >
      <span
        v-for="mark in measures.filter((m) => m.label)"
        :key="mark.bar"
        class="absolute top-0 pl-0.5 font-mono text-[10px] leading-none text-subtle tabular"
        :style="{ left: mark.left }"
      >{{ mark.bar }}</span>
    </div>
    <div
      ref="box"
      class="relative cursor-crosshair overflow-hidden rounded-md bg-surface-2"
      role="slider"
      tabindex="0"
      :aria-label="label"
      :aria-valuemin="Math.round(from)"
      :aria-valuemax="Math.round(to)"
      :aria-valuenow="Math.round(chosen)"
      :aria-valuetext="chosenText"
      @click="onClick"
      @pointermove="onMove"
      @pointerleave="hover = null"
      @keydown="onKeydown"
    >
      <WaveformCanvas
        :waveform="slice"
        :height="height"
        class="pointer-events-none"
      />
      <!-- The blend. -->
      <span
        class="pointer-events-none absolute inset-y-0 border-x border-accent bg-accent/25"
        :style="{ left: at(blendFrom), width: span(blendFrom, blendTo) }"
      />
      <!-- Measures: every bar faintly when there is room, every 4 as a notch, every 8 as a line. -->
      <span
        v-for="mark in measures"
        :key="mark.bar"
        class="pointer-events-none absolute top-0 w-px"
        :class="mark.phrase ? 'bottom-0 bg-white/30' : mark.four ? 'h-3 bg-white/40' : 'bottom-0 bg-white/8'"
        :style="{ left: mark.left }"
      />
      <!-- Suggested mix points. -->
      <span
        v-for="(point, i) in points"
        :key="`p${i}`"
        class="pointer-events-none absolute bottom-0 h-2.5 w-0.5 bg-accent"
        :style="{ left: at(point.seconds) }"
      />
      <span
        v-if="hover"
        class="pointer-events-none absolute inset-y-0 w-px bg-white/70"
        :style="{ left: at(hover.seconds) }"
      />
      <span
        v-if="hover"
        class="pointer-events-none absolute top-0.5 rounded bg-black/75 px-1 font-mono text-[10px] text-white tabular"
        :style="hover.side"
      >{{ hover.text }}</span>
      <span
        v-if="playhead != null && playhead >= from && playhead <= to"
        class="pointer-events-none absolute inset-y-0 w-0.5 bg-warn"
        :style="{ left: at(playhead) }"
      />
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import WaveformCanvas from './WaveformCanvas.vue';
import { CHANNELS } from '@/lib/waveform.js';

const props = defineProps({
  /** From computeWaveform, for the whole track. */
  waveform: { type: Object, required: true },
  /** The beatgrid ({ first, bpm, guessed? }). */
  grid: { type: Object, required: true },
  /** The stretch of the track shown, in seconds. */
  from: { type: Number, required: true },
  to: { type: Number, required: true },
  /** The blend within this track, in seconds; it starts at the chosen mix point. */
  blendFrom: { type: Number, required: true },
  blendTo: { type: Number, required: true },
  /** The chosen mix point, before any nudge, in seconds. */
  chosen: { type: Number, required: true },
  points: { type: Array, default: () => [] },
  playhead: { type: Number, default: null },
  label: { type: String, default: 'Mix point' },
  height: { type: Number, default: 96 },
});
const emit = defineEmits(['pick', 'play']);

const box = ref(null);
const hover = ref(null);

const bar = computed(() => 240 / props.grid.bpm);
const fraction = (seconds) => (seconds - props.from) / (props.to - props.from);
const at = (seconds) => `${Math.min(100, Math.max(0, fraction(seconds) * 100))}%`;
const span = (a, b) => `${Math.max(0, (Math.min(1, fraction(b)) - Math.max(0, fraction(a))) * 100)}%`;
const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const barIndex = (seconds) => Math.round((seconds - props.grid.first) / bar.value);
const barLine = (seconds) => props.grid.first + barIndex(seconds) * bar.value;
const describe = (seconds) => (props.grid.guessed ? clock(seconds) : `Bar ${barIndex(seconds) + 1} · ${clock(seconds)}`);
const chosenText = computed(() => describe(props.chosen));

/** The part of the waveform that is shown. */
const slice = computed(() => {
  const { data, bins, binsPerSecond } = props.waveform;
  const first = Math.max(0, Math.floor(props.from * binsPerSecond));
  const last = Math.min(bins, Math.ceil(props.to * binsPerSecond));
  return { ...props.waveform, bins: last - first, data: data.subarray(first * CHANNELS, last * CHANNELS) };
});

const measures = computed(() => {
  const { grid } = props;
  if (grid.guessed) return [];
  const shown = (props.to - props.from) / bar.value;
  // Single bars only when they would be more than a few pixels apart.
  const stride = shown <= 140 ? 1 : 4;
  const every = shown > 160 ? 16 : 8;
  const out = [];
  const start = Math.ceil((props.from - grid.first) / bar.value / stride - 1e-6) * stride;
  for (let k = Math.max(0, start); grid.first + k * bar.value < props.to; k += stride) {
    out.push({ bar: k + 1, phrase: k % 8 === 0, four: k % 4 === 0, label: k % every === 0, left: at(grid.first + k * bar.value) });
  }
  return out;
});

function secondsAt(event) {
  const rect = box.value.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  return props.from + x * (props.to - props.from);
}

function onMove(event) {
  const seconds = Math.max(0, barLine(secondsAt(event)));
  const right = fraction(seconds) > 0.8;
  hover.value = {
    seconds,
    text: describe(seconds),
    side: right ? { right: `calc(${100 - fraction(seconds) * 100}% + 4px)` } : { left: `calc(${fraction(seconds) * 100}% + 4px)` },
  };
}

function onClick(event) {
  const seconds = secondsAt(event);
  if (event.altKey) emit('play', seconds);
  else emit('pick', seconds);
}

/** Arrow keys move the mix point a bar at a time; with Shift, 8 bars. */
function onKeydown(event) {
  const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  emit('pick', props.chosen + step * bar.value * (event.shiftKey ? 8 : 1));
}
</script>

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
      class="fixed right-3 bottom-[calc(var(--player-h,0px)+env(safe-area-inset-bottom)+0.75rem)] z-40 w-[min(24rem,calc(100vw-1.5rem))] rounded-2xl border border-border bg-surface p-4 shadow-pop"
      aria-labelledby="blend-title"
    >
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <h2
            id="blend-title"
            class="text-xs font-medium text-accent"
          >
            Try the blend
          </h2>
          <p class="truncate text-sm font-semibold">
            {{ blend.a.title }}
          </p>
          <p class="truncate text-sm text-muted">
            into <span class="font-semibold text-text">{{ blend.b.title }}</span>
          </p>
        </div>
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
        Loading both files…
      </p>
      <p
        v-else-if="blend.status === 'error'"
        class="mt-3 text-sm text-danger"
        role="alert"
      >
        {{ blend.error }}
      </p>

      <template v-else>
        <p class="mt-3 text-xs text-muted tabular">
          {{ tempoLine }}
        </p>
        <p
          v-for="note in notes"
          :key="note"
          class="mt-1 text-xs text-warn"
        >
          {{ note }}
        </p>

        <div class="mt-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
          <label
            for="blend-exit"
            class="text-muted"
          >Leave first at</label>
          <select
            id="blend-exit"
            :class="selectClass"
            :value="blend.exitIndex"
            @change="blend.choose({ exitIndex: Number($event.target.value) })"
          >
            <option
              v-for="(point, i) in blend.plan.exits"
              :key="i"
              :value="i"
            >
              {{ point.label }}
            </option>
          </select>
          <label
            for="blend-entry"
            class="text-muted"
          >Bring second in at</label>
          <select
            id="blend-entry"
            :class="selectClass"
            :value="blend.entryIndex"
            @change="blend.choose({ entryIndex: Number($event.target.value) })"
          >
            <option
              v-for="(point, i) in blend.plan.entries"
              :key="i"
              :value="i"
            >
              {{ point.label }}
            </option>
          </select>
          <span
            id="blend-bars"
            class="text-muted"
          >Over</span>
          <div
            role="radiogroup"
            aria-labelledby="blend-bars"
            class="flex gap-1.5"
          >
            <button
              v-for="bars in blend.barChoices"
              :key="bars"
              type="button"
              role="radio"
              :aria-checked="blend.bars === bars"
              class="h-8 rounded-full border border-border px-3 text-sm whitespace-nowrap text-muted hover:text-text aria-checked:border-accent aria-checked:bg-accent-soft aria-checked:text-text pointer-coarse:h-10"
              @click="blend.choose({ bars })"
            >
              {{ bars }} bars
            </button>
          </div>
        </div>

        <div class="mt-4 flex items-center gap-2">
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
          <!-- Reserved width, so the buttons don't move as the phase changes. -->
          <span
            class="min-w-0 flex-1 truncate text-xs text-muted tabular"
            aria-live="polite"
          >{{ phaseLine }}</span>
        </div>

        <!-- If the beats flam or the bars feel crossed, move the second track. -->
        <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3 text-xs text-muted">
          <span class="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Second track one beat earlier"
              @click="blend.shift({ beats: -1 })"
            >
              <ChevronLeft />
            </Button>
            <span class="w-16 text-center tabular">{{ signed(blend.shiftBeats) }} beat{{ Math.abs(blend.shiftBeats) === 1 ? '' : 's' }}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Second track one beat later"
              @click="blend.shift({ beats: 1 })"
            >
              <ChevronRight />
            </Button>
          </span>
          <span class="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Second track 10 milliseconds earlier"
              @click="blend.shift({ ms: -10 })"
            >
              <ChevronLeft />
            </Button>
            <span class="w-16 text-center tabular">{{ signed(blend.fineMs) }} ms</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Second track 10 milliseconds later"
              @click="blend.shift({ ms: 10 })"
            >
              <ChevronRight />
            </Button>
          </span>
        </div>
      </template>
    </section>
  </Transition>
</template>

<script setup>
import { computed, watch } from 'vue';
import { X, Play, Square, ChevronLeft, ChevronRight } from '@lucide/vue';
import Button from './ui/Button.vue';
import { useBlendStore } from '@/stores/blend.js';
import { usePlayerStore } from '@/stores/player.js';

const blend = useBlendStore();
const player = usePlayerStore();

const selectClass =
  'h-9 min-w-0 rounded-lg border border-border bg-surface-2 px-2 text-sm text-text pointer-coarse:h-11';

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const bpm = (n) => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1));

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
  if (blend.phase === 'lead') return 'First track, 4 bars before the blend';
  if (blend.phase === 'blend') return `Blending · bar ${blend.bar} of ${blend.bars}`;
  return 'Second track alone, easing to its own tempo';
});

function play() {
  player.pause();
  blend.play();
}

// One thing plays at a time: starting the normal player stops the blend.
watch(
  () => player.currentId && !player.paused,
  (playing) => playing && blend.halt()
);
</script>

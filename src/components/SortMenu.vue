<template>
  <DropdownMenuRoot :modal="false">
    <DropdownMenuTrigger as-child>
      <Button
        variant="secondary"
        size="sm"
        :disabled="!crate && filters.ordered"
        :aria-label="`Sort: ${current}`"
      >
        <ArrowUpDown />
        <span class="hidden w-24 truncate text-left sm:inline">{{ shortLabel }}</span>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        :class="floatingPanel"
        align="end"
        :side-offset="4"
        :collision-padding="12"
      >
        <DropdownMenuLabel class="px-2.5 py-1.5 text-xs font-medium text-subtle">
          Sort by
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          :model-value="sort?.key ?? ORDER"
          @update:model-value="pickField"
        >
          <DropdownMenuRadioItem
            v-for="field in fields"
            :key="field.key"
            :value="field.key"
            :class="itemClass"
          >
            <DropdownMenuItemIndicator class="absolute left-2.5">
              <Check class="size-4" />
            </DropdownMenuItemIndicator>
            {{ field.label }}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <template v-if="sort && sort.key !== 'match'">
          <DropdownMenuSeparator class="my-1 h-px bg-border" />
          <DropdownMenuRadioGroup
            :model-value="sort.direction"
            @update:model-value="(d) => set(sort.key, d)"
          >
            <DropdownMenuRadioItem
              v-for="dir in directions"
              :key="dir.value"
              :value="dir.value"
              :class="itemClass"
            >
              <DropdownMenuItemIndicator class="absolute left-2.5">
                <Check class="size-4" />
              </DropdownMenuItemIndicator>
              {{ dir.label }}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<script setup>
import { computed } from 'vue';
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItemIndicator,
  DropdownMenuSeparator,
} from 'reka-ui';
import { ArrowUpDown, Check } from '@lucide/vue';
import Button from './ui/Button.vue';
import { floatingPanel } from './ui/menu.js';
import { useFiltersStore, SORT_FIELDS } from '@/stores/filters.js';

/** Explicit sort: field and direction as plain choices. Works the same on touch. */
const props = defineProps({
  /** A crate is open: sort its view, with the crate's own order as the default. */
  crate: Boolean,
});
const filters = useFiltersStore();

const ORDER = 'crate-order';
/** The sort in force: the crate's (null = its own order) or the library's. */
const sort = computed(() => (props.crate ? filters.crateSort : filters.sort));
function set(key, direction) {
  if (props.crate) filters.setCrateSort(key, direction);
  else filters.setSort(key, direction);
}
function pickField(key) {
  if (key === ORDER) filters.setCrateSort(null);
  else set(key, sort.value?.direction ?? 'asc');
}

const fields = computed(() => {
  if (props.crate) return [{ key: ORDER, label: 'Crate order' }, ...SORT_FIELDS];
  return filters.seedTrack ? [{ key: 'match', label: 'Best match' }, ...SORT_FIELDS] : SORT_FIELDS;
});

const directionLabels = {
  artist: ['A → Z', 'Z → A'],
  title: ['A → Z', 'Z → A'],
  tempo: ['Slowest first', 'Fastest first'],
  camelot: ['1A → 12B', '12B → 1A'],
  energy: ['Calmest first', 'Most energetic first'],
  year: ['Oldest first', 'Newest first'],
  durationMs: ['Shortest first', 'Longest first'],
};
const directions = computed(() => {
  const [asc, desc] = directionLabels[sort.value?.key] ?? ['Ascending', 'Descending'];
  return [
    { value: 'asc', label: asc },
    { value: 'desc', label: desc },
  ];
});

const current = computed(() => {
  if (props.crate && !sort.value) return 'Crate order';
  if (!props.crate && filters.ordered) return 'Play order';
  const field = fields.value.find((f) => f.key === sort.value.key);
  if (!field) return 'Sort';
  if (field.key === 'match') return field.label;
  const dir = directions.value.find((d) => d.value === sort.value.direction);
  return `${field.label}: ${dir.label}`;
});

/** Short, near-constant-width label for the toolbar; the menu holds the detail. */
const shortLabel = computed(() => {
  if (props.crate && !sort.value) return 'Crate order';
  if (!props.crate && filters.ordered) return 'Play order';
  const field = fields.value.find((f) => f.key === sort.value.key);
  if (!field) return 'Sort';
  if (field.key === 'match') return 'Best match';
  return `${field.label} ${sort.value.direction === 'asc' ? '↑' : '↓'}`;
});

const itemClass =
  'relative flex min-h-9 cursor-pointer select-none items-center rounded-md pr-3 pl-9 text-sm outline-none pointer-coarse:min-h-11 data-[highlighted]:bg-surface-2';
</script>

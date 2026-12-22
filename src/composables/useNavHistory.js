import { computed, nextTick, ref, watch } from 'vue';
import { useCratesStore } from '@/stores/crates.js';
import { useFiltersStore } from '@/stores/filters.js';
import { useLibraryStore } from '@/stores/library.js';

/**
 * Back and forward, like a browser's, for the places you can be: all tracks or
 * a crate, and which track you are mixing from. Each place remembers how far
 * down the list you had scrolled. Filters and sort are not places; they stay
 * as you left them.
 *
 * Kept in memory rather than in the URL: the desktop app has no address bar,
 * and a crate id in a link would mean nothing on another device.
 */
const MAX = 50;
const entries = ref([]);
const index = ref(-1);
let restoring = false;
let installed = false;

const canGoBack = computed(() => index.value > 0);
const canGoForward = computed(() => index.value < entries.value.length - 1);

export function useNavHistory() {
  const crates = useCratesStore();
  const filters = useFiltersStore();
  const library = useLibraryStore();

  const here = () => ({
    crateId: crates.activeId,
    seedId: filters.seedTrack?.id ?? null,
    // Which crate a mix draws its suggestions from, so coming back keeps it.
    mixCrate: filters.mixCrate,
    mixInCrate: filters.mixInCrate,
    scroll: 0,
  });

  /** Call once, from the app root. */
  function install() {
    if (installed) return;
    installed = true;
    entries.value = [here()];
    index.value = 0;
    watch(
      [() => crates.activeId, () => filters.seedTrack?.id ?? null],
      ([crateId, seedId]) => {
        if (restoring) return;
        const current = entries.value[index.value];
        if (current.crateId === crateId && current.seedId === seedId) return;
        // A new place drops anything you had gone back past.
        entries.value = [...entries.value.slice(0, index.value + 1), here()].slice(-MAX);
        index.value = entries.value.length - 1;
      },
      // After the views' own watchers, so "open a crate, which stops the mix"
      // is one step, not two.
      { flush: 'post' }
    );
    window.addEventListener(
      'scroll',
      () => {
        if (!restoring && entries.value[index.value]) entries.value[index.value].scroll = window.scrollY;
      },
      { passive: true }
    );
    // The back / forward buttons some mice have.
    window.addEventListener('mouseup', (event) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      go(event.button === 3 ? -1 : 1);
    });
  }

  async function go(step) {
    const target = entries.value[index.value + step];
    if (!target || restoring) return;
    restoring = true;
    try {
      index.value += step;
      // A crate deleted since then: show all tracks instead.
      crates.activeId = target.crateId && crates.byId(target.crateId) ? target.crateId : null;
      await nextTick();
      const seed = target.seedId ? library.tracks.find((t) => t.id === target.seedId) : null;
      if (!seed) {
        if (filters.seedTrack) filters.clearSeed();
      } else if (!filters.seedTrack) {
        filters.seed(seed, target.mixCrate ? { crate: target.mixCrate } : {});
        filters.mixInCrate = Boolean(target.mixCrate) && target.mixInCrate;
      } else if (filters.seedTrack.id !== seed.id) {
        // Still mixing: swap the track, keep the mode and scope.
        filters.seedTrack = seed;
      }
      await nextTick();
      // After the list has its new length, or the page is too short to scroll.
      requestAnimationFrame(() => {
        window.scrollTo({ top: target.scroll });
        restoring = false;
      });
    } catch (error) {
      restoring = false;
      throw error;
    }
  }

  return { install, canGoBack, canGoForward, back: () => go(-1), forward: () => go(1) };
}

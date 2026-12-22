import { camelotCode, trackPitchClass } from './camelot.js';

/** Display helpers shared by every view of a track. */

export function codeFor(track) {
  return camelotCode(trackPitchClass(track), track.mode);
}

/** Wheel order: 1A, 1B, 2A … 12B. Lexical order would put 10A before 2A. */
export function camelotRank(track) {
  const code = codeFor(track);
  if (!code) return null;
  return Number(code.slice(0, -1)) * 2 + (code.slice(-1) === 'B' ? 1 : 0);
}

export function isUncertain(track) {
  return track.keySource === 'analysis' && track.keyConfident === false;
}

export function isEstimated(track) {
  return track.keySource === 'analysis';
}

/**
 * A track can seed a mix whenever it has a tempo and a key — including an
 * uncertain estimate. The suggestions then carry that uncertainty (see
 * keyConfidence), rather than the app refusing outright.
 */
export function canSeed(track) {
  return Boolean(track.tempo && trackPitchClass(track) != null && track.mode);
}

/**
 * How likely an estimated key is to be exactly right, measured on 151
 * expert-labelled tracks (see docs/analysis.md). For a Keysh key the stored
 * strength is its probability for the chosen key:
 *
 *   0.70 or more   80% exact
 *   0.50 - 0.70    50%
 *   below 0.50     35%
 *
 * A key from the older analyser (no `keyModel`, or 'essentia') carries
 * Essentia's strength instead: 64% at 0.90 or more, 34% at 0.80, 23% at 0.70,
 * about 15% below.
 *
 * Returns null for keys that aren't estimates (DJ software, Spotify, your own
 * corrections), and { percent: null } for estimates with no stored strength.
 */
export function keyConfidence(track) {
  if (!track || track.keySource !== 'analysis' || trackPitchClass(track) == null) return null;
  const s = track.keyStrength;
  if (s == null) return { percent: null, strength: null };
  const percent =
    track.keyModel === 'keysh'
      ? (s >= 0.7 ? 80 : s >= 0.5 ? 50 : 35)
      : (s >= 0.9 ? 64 : s >= 0.8 ? 34 : s >= 0.7 ? 23 : 15);
  return { percent, strength: s };
}

/**
 * Extra cost, in BPM-equivalents, for suggesting a track whose key might be
 * wrong. Mix suggestions rank by tempo distance plus this, so a confident match
 * beats an uncertain one unless the uncertain one is a much closer tempo.
 */
export function keyRisk(track) {
  const confidence = keyConfidence(track);
  if (!confidence) return 0;
  if (!isUncertain(track)) return 0.5;
  return confidence.percent == null ? 3 : confidence.percent >= 30 ? 2 : 3;
}

export function formatTempo(tempo) {
  if (tempo == null) return '—';
  // Whole numbers: a tenth of a BPM is below what a preview can measure, and
  // DJ software shows whole BPM too.
  return String(Math.round(tempo));
}

export function keyName(track) {
  if (!track?.key) return '';
  return `${track.key} ${track.mode === 'maj' ? 'major' : 'minor'}`;
}

/** The first plausible year in a date, tag or number ("2026-03-14", "2026", 2026). */
export function parseYear(value) {
  if (value == null) return null;
  const match = String(value).match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : null;
}

/**
 * Release year: from the import (Spotify's album date, a DJ library's year
 * field), else the year tag Serato read from your file.
 */
export function trackYear(track) {
  return parseYear(track?.year) ?? parseYear(track?.serato?.year);
}

/** Spotify-backed tracks link out; DJ-library and Deezer-only tracks do not. */
export function spotifyUrl(track) {
  if (!track?.id || /:/.test(track.id)) return null;
  return `https://open.spotify.com/track/${track.id}`;
}

/**
 * Where a track lives: 'spotify', 'serato', or both (plus 'other' for links,
 * files and other DJ software). Older records have no `sources`, so infer it.
 */
export function trackSources(track) {
  const sources = new Set(track.sources ?? []);
  if (track.uri?.startsWith('spotify:track:') || /^[A-Za-z0-9]{22}$/.test(track.id)) sources.add('spotify');
  if (track.serato) sources.add('serato');
  if (!sources.size) sources.add('other');
  return sources;
}

/** Source filter values, in display order. */
export const SOURCE_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'spotify', label: 'Spotify' },
  { value: 'serato', label: 'Serato' },
  { value: 'both', label: 'In both' },
  { value: 'spotify-only', label: 'Not in Serato' },
];

export function matchesSource(track, filter) {
  if (!filter || filter === 'all') return true;
  const s = trackSources(track);
  switch (filter) {
    case 'spotify':
      return s.has('spotify');
    case 'serato':
      return s.has('serato');
    case 'both':
      return s.has('spotify') && s.has('serato');
    case 'spotify-only':
      return s.has('spotify') && !s.has('serato');
    default:
      return true;
  }
}

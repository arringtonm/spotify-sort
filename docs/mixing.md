# Mixing tools

[← README](../README.md)

## Mix from a track

Press **Mix** on any row (or Enter, or ⌘E for what's playing). That track becomes the *seed*:
the sidebar shows it, and the list turns into suggestions that mix with it. Click the seed's
artwork to play it, so you can compare it against each suggestion.

- **Best match** ranks tracks by tempo fit, the key move (same, relative or ±1 on the Camelot
  wheel), key confidence, shared genre words and the energy step. It shows the reasons on each
  row, e.g. "Same key · Same genre · Energy +1".
- **Best match favours** *Balance*, *Key*, *Tempo* or *Vibe* (genre and energy), which shifts
  the weights.
- **BPM tolerance** is adjustable. Half and double time count as matches and are marked `½×` /
  `2×`, so a 64 BPM track reads correctly against one at 128.
- **The trail.** Mixing from a suggestion keeps a trail of earlier seeds, with *Back* (⌘[).
  Clearing filters doesn't end the mix.
- **Scope.** Mixing from inside a crate suggests from that crate by default; switch to the
  whole library at any time.
- **Add to crate** on the seed builds a mixtape hop by hop.

## Build a set

Switch the seed card to *Build a set* to get a chained path where every step mixes into the
next. Choose whether the set builds up, holds level or winds down. *Save set as crate* keeps it.

**Transitions** are marked at every step of a set or crate: smooth, rough or clash. A crate's
header says how many steps clash.

## Energy and danceability

Spotify's audio features are closed to new apps, so these are measured locally from the
audio. Energy (1–10) combines onset rate, loudness, tempo and Essentia's danceability, and is
calibrated on a real disco/house library. Energy has a column, a sort and a range filter. The
raw measurements are stored, so the scale can be retuned without re-analysing
(`src/lib/energy.js`).

## Find new tracks

This rebuilds Spotify's playlist *Enhance*, which has no public API. Starting from a track or a
crate (F, or ⇧⌘F):

1. It pulls candidates from Deezer's artist radio and similar artists.
2. It drops what you already have.
3. It measures each preview's tempo and key.
4. It keeps only tracks that mix, best first, with near misses listed separately.

From the results, you can keep tracks in the library, add them straight to a crate, or open them
on Spotify.

## Crates

- **Your crates:** drag rows in, or use the row menu. Reorder them by dragging or with ⌥↑/↓,
  with Undo. Nest them, and export them to CSV or a Spotify playlist.
- **Serato's crates:** mirrored, read-only.
- **Past mixtapes:** an archive folder whose songs count as used (see
  [importing](importing.md#past-mixtapes)).
- **Navigation:** *Browse crates* (⌘K) searches the whole tree, and recently opened crates
  appear as one-click chips.

## Filters

- **Key:** a Camelot wheel showing how many tracks each key holds. *Mixable* selects
  compatible keys, and Shift-click selects a key plus its neighbours.
- **BPM range**, with an optional ½×/2× match.
- **Genre and free text.**
- **Source:** All · Spotify · Serato · In both · Not in Serato, with counts. Icons on every
  row show where a track lives.
- **Energy range** and **Repeats** (hide songs used in past mixtapes).

Applied filters show as removable chips, and the result count is always on screen. Filter
preferences persist between sessions.

## Waveforms

Every analysed or played track gets a Serato-style overview waveform. Height is loudness, and
colour shows the mix of **bass (red), mids (green) and treble (blue)**, so kicks, vocals,
breakdowns and drops are visible at a glance.

- It uses Linkwitz-Riley 4th-order crossovers at 250 Hz and 4 kHz, with RMS per band at 150
  slices/s.
- Each band is normalised on its own. Otherwise treble's small amplitude would make every
  waveform red.
- It's computed in the analysis worker from PCM it already has (~50 ms per preview), or by a
  lightweight worker the first time an unanalysed track is played. Each waveform is stored as
  ~18 KB of binary in IndexedDB.
- Tap or drag to seek. It also works as a keyboard slider.

## Correcting tempo and key

*Correct tempo or key* in any row's menu sets them by hand, on the wheel, with ½×/2×
shortcuts. Corrections outrank Serato, Spotify, Deezer and the analyser, and survive
re-imports and analyser upgrades.

## Export

Export to CSV (opens in Excel and Sheets) or straight to a new Spotify playlist.

## Try the blend

Hear the end of one track run into the start of another, beats lined up, before you commit
to the pair. In any row's ⋯ menu, **Try the blend from “…”** starts from the track you are
mixing from (or the one playing) and blends into that row. Both must be your own files.

- **Beats and bars come from Serato.** The app reads the beatgrid and cue points Serato
  saved in each file's tags (`src/lib/seratoTags.js`); nothing is written back.
- **Mix points.** Candidates are your cues plus the 8-bar boundaries counted from your
  first cue, which is taken as the track's first real downbeat (so with cue 1 on bar 2 the
  next ones are bars 10 and 18, shown as “+8 bars”, “+16 bars”). Bar lines are moved onto
  that cue too if Serato's bar 1 is a beat or two out. With no cue, Serato's first beat. The suggestion comes from the audio: the app measures how loud each bar
  is, overall and in the bass, and how that changes across each boundary (`barEnergies`
  and `energyChange` in `src/lib/blend.js`). The second track comes in where its sound
  starts. The first is left so the blend finishes just before its sound ends, earlier if
  an outro clearly begins near the end, and never where it would come back up under the
  second track. Both are menus (“Energy drops”, “Energy lifts”, cues, plain boundaries),
  so you can pick another.
- **Tempo.** The second track is played slightly faster or slower to match the first, like
  a turntable's pitch fader, so its pitch moves with it (1% is about a sixth of a semitone).
  It eases back to its own tempo once the first has gone.
- **Transitions.** Five ways to hand over, as buttons:
  - *Bass swap* (8, 16 or 32 bars): the second track fades up with its bass held back, the
    basslines swap at the midpoint, and the first fades out.
  - *Crossfade*: a plain, even crossfade over the whole length.
  - *Filter*: the first track thins out from the bottom up (a rising high-pass) and is
    faded at the end, while the second opens up underneath.
  - *Echo out*: the first track cuts on the bar and its last beat echoes away (a
    three-quarter-beat delay) over the second, which starts at full level.
  - *Cut*: straight from one to the other on the bar.
- **Levels.** The louder track is turned down to match the other, and a limiter on the
  output stops two full tracks from clipping.
- **The panel** shows each track as its waveform (the half the blend is in, or **Whole
  tracks**), with a line every bar, bar numbers every 8, the blend shaded and a playhead.
  **Click a bar** to mix out of the first track there, or to bring the second in there;
  arrow keys move the point a bar at a time. The suggestions stay as buttons underneath.
  Option-click the first track to play it from that spot.
- **Beats are checked against the audio.** Serato's grid says where beats should be, but
  the app's decoder can trim the start of an MP3 or M4A differently from Serato's (about
  45 ms on many files), and a grid can be slightly out. So each track's grid is slid onto
  the drum hits actually in the audio, 8 bars at a time, and moved only when the checks
  agree (`src/lib/beatAlign.js`). When they don't (no clear beat, or a tempo that wanders)
  the track gets what its kind of file usually needs instead (`src/lib/decodeOffset.js`):
  MP3s with an "Info" header start about 45 ms early here, other MP3s and M4As don't, and
  those figures are re-measured from every track that can be confirmed. Beside each title
  the panel says how the beats were placed ("beats −45 ms, checked" or "unchecked"), so a
  pair that flams can be traced to a track. The playhead allows for the output's latency.
- **By hand.** Option-click the first track's waveform to play it from there, then press a **Drop in
  now** button on the beat: the second track starts that instant from that mix point (both
  tracks are already in memory) and the blend runs from there. It comes in audible, not
  faded from nothing, so you can hear whether you hit it; the nudges still apply.
- **Mixing on.** Once the second track is playing alone, **Mix on** shows what mixes out of
  it, and Try the blend on any row then loads only that next track: the playing one
  carries on without a break and becomes the first track of the new blend, which is
  scheduled for its mix-out point (or drop the next one in by hand sooner).
- **If it sounds off,** shift the second track by a beat (Serato's bar 1 is sometimes a
  beat out) or by 10 ms (browsers decode MP3s a few milliseconds apart from Serato).

Both files are decoded into memory and played as Web Audio buffers (`src/stores/blend.js`),
so the start, fades and bass swap are scheduled on the audio clock, to the sample. Two
`<audio>` elements steered by speed changes were tried first and stuttered in the Mac app.

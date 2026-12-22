/**
 * How far this app's decoder puts the audio from where Serato's beatgrid
 * expects it, by kind of file.
 *
 * Encoders pad the start of a file, and decoders differ on whether to trim the
 * padding. Measured on this library in Chrome: an MP3 whose first frame is an
 * "Info" header (constant bitrate, written by LAME or ffmpeg) comes out about
 * 45 ms earlier than Serato's grid says; MP3s with no such header, and M4As,
 * come out where Serato expects. Other decoders (the Mac app's WebKit) may
 * differ, so these are only starting values: every track whose beats can be
 * confirmed against its audio adds a measurement for its kind, and once a kind
 * has a few that agree, their middle is used instead.
 */

/** Starting values, in seconds, until a kind has been measured here. */
const SEED = { 'mp3-info': -0.045 };
const KEEP = 40;
const ENOUGH = 4;

/** The kind of file, as far as decoder padding goes. */
export function fileKind(buffer, path = '') {
  const ext = path.split('.').pop().toLowerCase();
  if (ext !== 'mp3') return ext || 'unknown';
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let at = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    at = 10 + (((bytes[6] & 127) << 21) | ((bytes[7] & 127) << 14) | ((bytes[8] & 127) << 7) | (bytes[9] & 127));
  }
  // The first audio frame: eleven set bits. A header frame names itself inside it.
  const limit = Math.min(bytes.length - 200, at + 200000);
  for (let i = at; i < limit; i += 1) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0 || (bytes[i + 2] & 0xf0) === 0xf0) continue;
    let text = '';
    for (let j = i; j < i + 200; j += 1) text += String.fromCharCode(bytes[j]);
    if (text.includes('Info')) return 'mp3-info';
    if (text.includes('Xing')) return 'mp3-xing';
    return 'mp3-plain';
  }
  return 'mp3-plain';
}

const median = (values) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];

/**
 * The offset to expect for a kind of file, given the measurements so far.
 *
 * @param measured  { [kind]: number[] } of confirmed offsets, in seconds
 */
export function expectedOffset(kind, measured = {}) {
  const seen = measured[kind] ?? [];
  if (seen.length >= ENOUGH) {
    const middle = median(seen);
    // Only if they agree: a kind whose files scatter has no usual offset.
    if (median(seen.map((v) => Math.abs(v - middle))) < 0.012) return middle;
  }
  return SEED[kind] ?? 0;
}

/** Add a confirmed offset for a kind, keeping the most recent few dozen. */
export function withMeasurement(measured, kind, offset) {
  return { ...measured, [kind]: [...(measured[kind] ?? []), offset].slice(-KEEP) };
}

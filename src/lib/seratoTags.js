/**
 * Serato's beatgrid and cue points, read from an audio file's own tags.
 *
 * Serato writes them into the file: ID3 "GEOB" frames in MP3 / AIFF / WAV, and
 * base64 blobs in MP4 atoms and FLAC comments. Read-only; nothing is written.
 *
 *   Serato BeatGrid   [01 00] [count u32] then markers. The last marker is
 *                     (position f32, bpm f32); earlier ones (tracks whose tempo
 *                     changes) are (position f32, beats-until-next u32).
 *   Serato Markers2   [01 01] base64( [01 01] entries ), each entry
 *                     name\0, length u32, data. A CUE's data is
 *                     00, index, position u32 (ms), 00, r g b, 00 00, name\0.
 *
 * Positions are seconds from the start of the decoded audio. A browser may
 * decode an MP3 a few tens of milliseconds apart from Serato, which is what
 * the blend panel's fine nudge is for.
 */

const HEADER = 'application/octet-stream';
const latin1 = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
};
const encode = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function indexOf(bytes, pattern, from = 0) {
  const first = pattern[0];
  const last = bytes.length - pattern.length;
  for (let i = bytes.indexOf(first, from); i >= 0 && i <= last; i = bytes.indexOf(first, i + 1)) {
    let j = 1;
    while (j < pattern.length && bytes[i + j] === pattern[j]) j += 1;
    if (j === pattern.length) return i;
  }
  return -1;
}

const B64 = /[A-Za-z0-9+/]/;
/** Decode the base64 run starting at `from`. Serato's is line-wrapped and often unpadded. */
function decodeBase64(bytes, from) {
  let text = '';
  for (let i = from; i < bytes.length; i += 1) {
    const c = String.fromCharCode(bytes[i]);
    if (B64.test(c)) text += c;
    else if (c !== '\n' && c !== '\r' && c !== '=') break;
  }
  if (text.length % 4 === 1) text += 'A';
  while (text.length % 4) text += '=';
  try {
    return encode(atob(text));
  } catch {
    return null;
  }
}

/** The bytes that hold tags: the ID3 block when the file starts with one, else the whole file. */
function tagRegion(bytes) {
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 127) << 21) | ((bytes[7] & 127) << 14) | ((bytes[8] & 127) << 7) | (bytes[9] & 127);
    return bytes.subarray(0, Math.min(bytes.length, size + 10));
  }
  return bytes;
}

/** The data of one Serato tag, wherever this file format keeps it. */
function payload(bytes, name) {
  // ID3 GEOB: mime type, file name, then "<name>\0" and the raw data.
  const plain = encode(`${name}\0`);
  for (let i = indexOf(bytes, plain); i >= 0; i = indexOf(bytes, plain, i + 1)) {
    if (latin1(bytes.subarray(Math.max(0, i - 80), i)).includes(HEADER)) return bytes.subarray(i + plain.length);
  }
  // MP4 / FLAC: base64 of "application/octet-stream\0\0<name>\0" + data.
  const key = encode(btoa(`${HEADER}\0\0${name.slice(0, 3)}`).slice(0, 32));
  for (let i = indexOf(bytes, key); i >= 0; i = indexOf(bytes, key, i + 1)) {
    const decoded = decodeBase64(bytes, i);
    const at = decoded ? indexOf(decoded, plain) : -1;
    if (at >= 0) return decoded.subarray(at + plain.length);
  }
  return null;
}

function parseGrid(data) {
  if (!data || data.length < 14) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = view.getUint32(2);
  if (!count || count > 2000 || data.length < 6 + count * 8) return null;
  // The last marker carries the tempo. For the few tracks whose tempo changes,
  // that describes the final section, which is where a blend leaves from.
  const last = 6 + (count - 1) * 8;
  const position = view.getFloat32(last);
  const bpm = view.getFloat32(last + 4);
  if (!Number.isFinite(position) || !(bpm > 30 && bpm < 300)) return null;
  // The first marker of all is Serato's bar 1; step back to it in whole beats.
  const first = view.getFloat32(6);
  const beat = 60 / bpm;
  const anchor = count === 1 ? position : position - Math.round((position - first) / beat) * beat;
  const grid = { first: anchor, bpm, tempoChanges: count > 1 };
  if (count > 1) {
    // The opening section's own tempo, for bringing this track in from its start.
    const opening = (view.getUint32(10) * 60) / (view.getFloat32(14) - first);
    if (opening > 30 && opening < 300) grid.opening = { first, bpm: opening, tempoChanges: true };
  }
  return grid;
}

function parseCues(data) {
  if (!data || data[0] !== 1 || data[1] !== 1) return [];
  const inner = decodeBase64(data, 2);
  if (!inner || inner[0] !== 1 || inner[1] !== 1) return [];
  const view = new DataView(inner.buffer, inner.byteOffset, inner.byteLength);
  const cues = [];
  let at = 2;
  while (at < inner.length) {
    const end = inner.indexOf(0, at);
    if (end < 0 || end === at) break;
    const type = latin1(inner.subarray(at, end));
    if (end + 5 > inner.length) break;
    const length = view.getUint32(end + 1);
    const start = end + 5;
    if (start + length > inner.length) break;
    if (type === 'CUE' && length >= 12) {
      const nameEnd = inner.indexOf(0, start + 12);
      cues.push({
        index: inner[start + 1],
        seconds: view.getUint32(start + 2) / 1000,
        name: latin1(inner.subarray(start + 12, nameEnd < 0 ? start + length : Math.min(nameEnd, start + length))),
      });
    }
    at = start + length;
  }
  return cues.sort((a, b) => a.seconds - b.seconds);
}

/**
 * @param buffer  the audio file (ArrayBuffer or Uint8Array)
 * @returns {{ grid: { first, bpm, tempoChanges, opening? } | null, cues: { index, seconds, name }[] }}
 */
export function readSeratoTags(buffer) {
  const bytes = tagRegion(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  return {
    grid: parseGrid(payload(bytes, 'Serato BeatGrid')),
    cues: parseCues(payload(bytes, 'Serato Markers2')),
  };
}

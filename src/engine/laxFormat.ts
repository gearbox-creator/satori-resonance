/**
 * Verified Laxman (.lax / .rax) Format v0.42 Binary Parser & Serializer
 *
 * Byte-for-byte specification verified against LaxEdit v0.62 and 23 stock/custom sessions:
 *   Header:
 *     [0..3]       4 bytes    ASCII version "0.42"
 *     [4..53]      50 bytes   Display title (ISO-8859-1 / Latin-1, NUL-padded)
 *     [54..55]     uint16 LE  MP3 basename byte length L (0 if none)
 *     [56..56+L-1] L bytes    MP3 basename (single-byte CP1252/Latin-1, no NUL)
 *     [+0..+3]     uint32 LE  Total session duration in deciseconds (0.1 s)
 *     [+4..+5]     uint16 LE  Segment count N
 *   Segments (N * 23 bytes, little-endian packed):
 *     +0x00  uint16  hue              HSV Hue (0..359 deg)
 *     +0x02  uint8   saturation       HSV Saturation (0..255; 0 = white)
 *     +0x03  uint8   value            HSV Value (0..255; normally 255)
 *     +0x04  uint16  freqDeciHz       Strobe/modulation frequency in 0.1 Hz units
 *     +0x06  uint8   soundIntensity   0..255 <-> round(pct * 2.55)
 *     +0x07  uint8   lightIntensity   0..255 <-> round(pct * 2.55)
 *     +0x08  uint8   soundContrast    Deprecated/unused (hardcoded 0x00 on save)
 *     +0x09  uint8   lightContrast    0..255 <-> round(pct * 2.55)
 *     +0x0A  uint8   crossfade        0 = off, 1 = on
 *     +0x0B  uint8   reserved0b       Unused/reserved (always 0x00)
 *     +0x0C  uint8   audioPulse       0=Off, 1=Standard, 2=Hemicircle, 3=Binaural Beats
 *     +0x0D  uint8   pitchIndex       0..48 chromatic pitch ("C," .. "c''")
 *     +0x0E  uint32  startDs          Start time in deciseconds (0.1 s)
 *     +0x12  uint32  durationDs       Duration in deciseconds (0.1 s)
 *     +0x16  uint8   startEditable    0 for segment 0 (locked at 0.0 s), 1 for segments 1..N-1
 *   Trailer (12 bytes):
 *     +0x00  uint32 LE  mp3Reserved0   Always 0 in LaxEdit v0.62
 *     +0x04  uint32 LE  mp3DurationDs  Linked MP3 duration in deciseconds (0 if none)
 *     +0x08  uint32 LE  mp3SampleRate  Linked MP3 sample rate in Hz (e.g. 44100; 0 if none)
 */

import {
  type BrainwaveStateId,
  type EntrainmentCurve,
  type SessionConfig,
  evaluateAutoLightJourney,
  evaluateEntrainmentHz,
  getBrainwaveBand,
} from '../data/presets';

export const LAX_FORMAT_VERSION = '0.42';
export const LAX_TITLE_FIELD_SIZE = 50;
export const LAX_SEGMENT_SIZE = 23;
export const LAX_TRAILER_SIZE = 12;
export const LAX_DEFAULT_MP3_SAMPLE_RATE = 44100;

export const WHITE_SWATCH = Object.freeze({
  hue: 0,
  saturation: 0,
  value: 255,
});

export const AUDIO_PULSE_LABELS: Record<number, string> = {
  0: 'Off',
  1: 'Standard',
  2: 'Hemicircle',
  3: 'Binaural Beats',
};

export const PITCH_NAMES: readonly string[] = [
  'C,', 'C,#', 'D,', 'D,#', 'E,', 'F,', 'F,#', 'G,', 'G,#', 'A,', 'A,#', 'B,',
  'C',  'C#',  'D',  'D#',  'E',  'F',  'F#',  'G',  'G#',  'A',  'A#',  'B',
  'c',  'c#',  'd',  'd#',  'e',  'f',  'f#',  'g',  'g#',  'a',  'a#',  'b',
  "c'", "c#'", "d'", "d#'", "e'", "f'", "f#'", "g'", "g#'", "a'", "a#'", "b'",
  "c''",
];

export interface LaxSegment {
  hue: number;             // 0..359
  saturation: number;      // 0..255 (0 = White)
  value: number;           // 0..255
  freqDeciHz: number;      // 0.1 Hz units (e.g., 105 = 10.5 Hz)
  soundIntensityRaw: number; // 0..255
  lightIntensityRaw: number; // 0..255
  soundContrastRaw: number;  // always 0 in v0.42
  lightContrastRaw: number;  // 0..255
  crossfade: boolean;
  reserved0b: number;        // always 0 in v0.42
  audioPulse: 0 | 1 | 2 | 3;
  pitchIndex: number;        // 0..48
  startDs: number;           // deciseconds (0.1 s)
  durationDs: number;        // deciseconds (0.1 s)
  startEditable: boolean;    // false for segment 0, true for 1..N-1
}

export interface LaxSession {
  version: string;
  title: string;
  mp3Filename: string;
  totalDurationDs: number;
  segments: LaxSegment[];
  mp3Reserved0: number;
  mp3DurationDs: number;
  mp3SampleRate: number;
}

/** C99 round() (half away from zero) matching LaxEdit.exe's float rounding helper. */
export function cRound(val: number): number {
  return val >= 0 ? Math.floor(val + 0.5) : Math.ceil(val - 0.5);
}

/** Convert raw 0..255 byte to LaxEdit UI percentage (0..100). */
export function u8ToPct(raw: number): number {
  return Math.max(0, Math.min(100, cRound((raw * 100.0) / 255.0)));
}

/** Convert LaxEdit UI percentage (0..100) to raw 0..255 byte using IEEE-754 double * 2.55. */
export function pctToU8(pct: number): number {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return Math.max(0, Math.min(255, cRound(clamped * 2.55)));
}

/** Convert frequency in Hz to 0.1 Hz uint16 matching LaxEdit's `uint16(hz * 10.0 + 0.5)`. */
export function hzToDeciHz(hz: number): number {
  return Math.max(1, Math.min(65535, Math.floor(hz * 10.0 + 0.5)));
}

export function deciHzToHz(deciHz: number): number {
  return deciHz / 10.0;
}

/** Equal-temperament frequency in Hz for LaxEdit pitch index 0..48 (index 45 = a' = 440 Hz). */
export function pitchIndexToHz(index: number): number {
  return 440.0 * Math.pow(2.0, (index - 45) / 12.0);
}

/** Format deciseconds (0.1 s) as HH:MM:SS.d. */
export function formatDeciseconds(ds: number): string {
  const safe = Math.max(0, Math.round(ds));
  const tenths = safe % 10;
  const totalSec = Math.floor(safe / 10);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hrs = Math.floor(totalSec / 3600);
  return `${String(hrs).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${tenths}`;
}

/** Convert LaxEdit HSV (H: 0..359, S: 0..255, V: 0..255) to 8-bit RGB. */
export function hsvToRgb(hueDeg: number, satU8: number, valU8: number): [number, number, number] {
  const h = (((hueDeg % 360) + 360) % 360) / 60;
  const s = Math.max(0, Math.min(255, satU8)) / 255;
  const v = Math.max(0, Math.min(255, valU8)) / 255;
  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 1) [r, g, b] = [c, x, 0];
  else if (h < 2) [r, g, b] = [x, c, 0];
  else if (h < 3) [r, g, b] = [0, c, x];
  else if (h < 4) [r, g, b] = [0, x, c];
  else if (h < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

export function hsvToHex(hueDeg: number, satU8: number, valU8: number): string {
  const [r, g, b] = hsvToRgb(hueDeg, satU8, valU8);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

/** Encode JS string to single-byte ISO-8859-1 bytes. */
export function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i] = code <= 0xff ? code : 0x3f; // '?' fallback
  }
  return out;
}

/** Decode single-byte ISO-8859-1 bytes to JS string. */
export function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Sanitize a session/MP3 filename for Laxman SD card FAT32 hardware compatibility.
 * Strips diacritics, removes path separators and special symbols, replaces spaces with
 * underscores, trims to safe length, and enforces the target extension.
 */
export function sanitizeLaxmanFilename(rawName: string, ext: '.lax' | '.mp3'): string {
  const base = rawName
    .replace(/^.*[\\/]/, '')
    .replace(/\.(lax|rax|mp3|wav)$/i, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42);
  return `${base || 'LaxmanSession'}${ext}`;
}

/** Sanitize display title to <= 50 ISO-8859-1 safe characters. */
export function sanitizeLaxmanTitle(rawTitle: string): string {
  return rawTitle
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, LAX_TITLE_FIELD_SIZE) || 'Untitled Session';
}

/** Recalculate contiguous startDs, startEditable flags, and totalDurationDs. */
export function normalizeSessionTimeline(session: LaxSession): LaxSession {
  let cursor = 0;
  const segments = session.segments.map((seg, idx) => {
    const durationDs = Math.max(10, Math.round(seg.durationDs));
    const normalized: LaxSegment = {
      ...seg,
      hue: ((Math.round(seg.hue) % 360) + 360) % 360,
      saturation: Math.max(0, Math.min(255, Math.round(seg.saturation))),
      value: Math.max(0, Math.min(255, Math.round(seg.value))),
      freqDeciHz: Math.max(1, Math.min(65535, Math.round(seg.freqDeciHz))),
      soundIntensityRaw: Math.max(0, Math.min(255, Math.round(seg.soundIntensityRaw))),
      lightIntensityRaw: Math.max(0, Math.min(255, Math.round(seg.lightIntensityRaw))),
      soundContrastRaw: 0,
      lightContrastRaw: Math.max(0, Math.min(255, Math.round(seg.lightContrastRaw))),
      reserved0b: 0,
      pitchIndex: Math.max(0, Math.min(48, Math.round(seg.pitchIndex))),
      startDs: cursor,
      durationDs,
      startEditable: idx > 0,
    };
    cursor += durationDs;
    return normalized;
  });

  return {
    ...session,
    totalDurationDs: cursor,
    segments,
  };
}

/** Parse a binary v0.42 `.lax` or `.rax` buffer into a structured LaxSession. */
export function parseLaxBinary(input: Uint8Array | ArrayBuffer): LaxSession {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const minSize = 4 + LAX_TITLE_FIELD_SIZE + 2 + 4 + 2 + LAX_TRAILER_SIZE;
  if (bytes.byteLength < minSize) {
    throw new Error(`Invalid .lax file: expected at least ${minSize} bytes, got ${bytes.byteLength}`);
  }

  const version = decodeLatin1(bytes.subarray(0, 4));
  if (version !== LAX_FORMAT_VERSION) {
    throw new Error(`Unsupported Laxman format version "${version}" (expected "${LAX_FORMAT_VERSION}")`);
  }

  const titleSlice = bytes.subarray(4, 4 + LAX_TITLE_FIELD_SIZE);
  const nulPos = titleSlice.indexOf(0);
  const title = decodeLatin1(nulPos === -1 ? titleSlice : titleSlice.subarray(0, nulPos));

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mp3Len = view.getUint16(54, true);
  const mp3Start = 56;
  const mp3End = mp3Start + mp3Len;

  if (mp3End + 6 + LAX_TRAILER_SIZE > bytes.byteLength) {
    throw new Error(`Invalid .lax file: MP3 filename length (${mp3Len}) exceeds file size`);
  }

  const mp3Filename = mp3Len > 0 ? decodeLatin1(bytes.subarray(mp3Start, mp3End)) : '';
  const totalDurationDs = view.getUint32(mp3End, true);
  const segmentCount = view.getUint16(mp3End + 4, true);
  const segStart = mp3End + 6;
  const segEnd = segStart + segmentCount * LAX_SEGMENT_SIZE;
  const expectedTotal = segEnd + LAX_TRAILER_SIZE;

  if (bytes.byteLength < expectedTotal) {
    throw new Error(
      `Truncated .lax file: expected ${expectedTotal} bytes for ${segmentCount} segments, got ${bytes.byteLength}`
    );
  }

  const segments: LaxSegment[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const off = segStart + i * LAX_SEGMENT_SIZE;
    const pulseRaw = view.getUint8(off + 12);
    segments.push({
      hue: view.getUint16(off + 0, true),
      saturation: view.getUint8(off + 2),
      value: view.getUint8(off + 3),
      freqDeciHz: view.getUint16(off + 4, true),
      soundIntensityRaw: view.getUint8(off + 6),
      lightIntensityRaw: view.getUint8(off + 7),
      soundContrastRaw: view.getUint8(off + 8),
      lightContrastRaw: view.getUint8(off + 9),
      crossfade: view.getUint8(off + 10) !== 0,
      reserved0b: view.getUint8(off + 11),
      audioPulse: (pulseRaw <= 3 ? pulseRaw : 0) as 0 | 1 | 2 | 3,
      pitchIndex: view.getUint8(off + 13),
      startDs: view.getUint32(off + 14, true),
      durationDs: view.getUint32(off + 18, true),
      startEditable: view.getUint8(off + 22) !== 0,
    });
  }

  const mp3Reserved0 = view.getUint32(segEnd, true);
  const mp3DurationDs = view.getUint32(segEnd + 4, true);
  const mp3SampleRate = view.getUint32(segEnd + 8, true);

  return {
    version,
    title,
    mp3Filename,
    totalDurationDs,
    segments,
    mp3Reserved0,
    mp3DurationDs,
    mp3SampleRate,
  };
}

export interface SerializeLaxOptions {
  /** Re-quantize frequency (Hz -> 0.1 Hz) and 0..100% sliders via LaxEdit's exact float math. */
  viaUiUnits?: boolean;
}

/** Serialize a LaxSession to exact v0.42 little-endian binary bytes. */
export function serializeLaxBinary(session: LaxSession, options: SerializeLaxOptions = {}): Uint8Array {
  const { viaUiUnits = false } = options;
  const verBytes = encodeLatin1(session.version || LAX_FORMAT_VERSION);
  if (verBytes.length !== 4) {
    throw new Error(`Version must be exactly 4 ASCII bytes, got "${session.version}"`);
  }

  const titleEncoded = encodeLatin1(session.title).subarray(0, LAX_TITLE_FIELD_SIZE);
  const mp3Bytes = encodeLatin1(session.mp3Filename);
  const totalBytes =
    4 +
    LAX_TITLE_FIELD_SIZE +
    2 +
    mp3Bytes.length +
    4 +
    2 +
    session.segments.length * LAX_SEGMENT_SIZE +
    LAX_TRAILER_SIZE;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out.set(verBytes, 0);
  out.set(titleEncoded, 4); // remaining title bytes are already 0x00
  view.setUint16(54, mp3Bytes.length, true);
  out.set(mp3Bytes, 56);

  const metaPos = 56 + mp3Bytes.length;
  view.setUint32(metaPos, session.totalDurationDs >>> 0, true);
  view.setUint16(metaPos + 4, session.segments.length, true);

  let pos = metaPos + 6;
  for (const seg of session.segments) {
    const freqU16 = viaUiUnits ? hzToDeciHz(deciHzToHz(seg.freqDeciHz)) : seg.freqDeciHz;
    const sndI = viaUiUnits ? pctToU8(u8ToPct(seg.soundIntensityRaw)) : seg.soundIntensityRaw;
    const lgtI = viaUiUnits ? pctToU8(u8ToPct(seg.lightIntensityRaw)) : seg.lightIntensityRaw;
    const sndC = viaUiUnits ? 0 : seg.soundContrastRaw;
    const lgtC = viaUiUnits ? pctToU8(u8ToPct(seg.lightContrastRaw)) : seg.lightContrastRaw;
    const res0b = viaUiUnits ? 0 : seg.reserved0b;

    view.setUint16(pos + 0, seg.hue & 0xffff, true);
    view.setUint8(pos + 2, seg.saturation & 0xff);
    view.setUint8(pos + 3, seg.value & 0xff);
    view.setUint16(pos + 4, freqU16 & 0xffff, true);
    view.setUint8(pos + 6, sndI & 0xff);
    view.setUint8(pos + 7, lgtI & 0xff);
    view.setUint8(pos + 8, sndC & 0xff);
    view.setUint8(pos + 9, lgtC & 0xff);
    view.setUint8(pos + 10, seg.crossfade ? 1 : 0);
    view.setUint8(pos + 11, res0b & 0xff);
    view.setUint8(pos + 12, seg.audioPulse & 0xff);
    view.setUint8(pos + 13, seg.pitchIndex & 0xff);
    view.setUint32(pos + 14, seg.startDs >>> 0, true);
    view.setUint32(pos + 18, seg.durationDs >>> 0, true);
    view.setUint8(pos + 22, seg.startEditable ? 1 : 0);
    pos += LAX_SEGMENT_SIZE;
  }

  view.setUint32(pos + 0, session.mp3Reserved0 >>> 0, true);
  view.setUint32(pos + 4, session.mp3DurationDs >>> 0, true);
  view.setUint32(pos + 8, session.mp3SampleRate >>> 0, true);

  return out;
}

export interface AutoJourneyOptions {
  title: string;
  durationSec: number;
  baseHue: number;
  curve: EntrainmentCurve;
  brainwaveState?: BrainwaveStateId;
  dynamicDrift?: boolean;
  /** Optional normalized RMS energy envelope (0..1) from loaded MP3/WAV for audio-reactive phrasing. */
  rmsEnvelope?: number[];
  /** Override sleep Fade-to-Black ending (defaults to true for Delta/Sleep). */
  fadeToBlack?: boolean;
  mp3Filename?: string;
  mp3SampleRate?: number;
  segmentCount?: number;
  lightIntensityPct?: number;
  lightContrastPct?: number;
  includeWhiteClimax?: boolean;
}

/**
 * Partition totalDs into variable-length musical segments aligned to RMS energy swells
 * and quiet breaks when an audio envelope is present, or organic golden-ratio breathing
 * durations when synthesizing without an audio bed.
 */
function buildJourneyDurationsDs(
  totalDs: number,
  targetSegments: number,
  rmsEnvelope?: number[]
): Array<{ startDs: number; durationDs: number; avgEnergy: number; energyDelta: number }> {
  const boundaries: number[] = [0];

  if (rmsEnvelope && rmsEnvelope.length >= 16) {
    const n = rmsEnvelope.length;
    // Compute novelty (local RMS energy transitions + crest/trough inflection strength)
    const scores: Array<{ idx: number; score: number }> = [];
    for (let i = 2; i < n - 2; i++) {
      const prevAvg = (rmsEnvelope[i - 2] + rmsEnvelope[i - 1]) * 0.5;
      const nextAvg = (rmsEnvelope[i + 1] + rmsEnvelope[i + 2]) * 0.5;
      const cur = rmsEnvelope[i];
      const transition = Math.abs(nextAvg - prevAvg);
      const isExtremum = (cur > rmsEnvelope[i - 1] && cur >= rmsEnvelope[i + 1]) || (cur < rmsEnvelope[i - 1] && cur <= rmsEnvelope[i + 1]);
      scores.push({ idx: i, score: transition * 1.4 + (isExtremum ? 0.25 : 0) });
    }

    // Greedily pick strongest musical phrasing points with minimum spacing
    const minSpacingDs = Math.max(120, Math.floor((totalDs / targetSegments) * 0.52));
    const maxSpacingDs = Math.max(minSpacingDs * 2, Math.floor((totalDs / targetSegments) * 1.65));
    scores.sort((a, b) => b.score - a.score);

    const chosenDs: number[] = [];
    for (const cand of scores) {
      if (chosenDs.length >= targetSegments - 1) break;
      const ds = Math.round((cand.idx / n) * totalDs);
      if (ds < minSpacingDs || totalDs - ds < minSpacingDs) continue;
      if (chosenDs.every((existing) => Math.abs(existing - ds) >= minSpacingDs)) {
        chosenDs.push(ds);
      }
    }

    chosenDs.sort((a, b) => a - b);
    // Subdivide any overly long quiet gaps so segments never stagnate
    const allPts = [0, ...chosenDs, totalDs];
    for (let i = 0; i < allPts.length - 1; i++) {
      const a = allPts[i];
      const b = allPts[i + 1];
      const span = b - a;
      if (span > maxSpacingDs) {
        const parts = Math.ceil(span / maxSpacingDs);
        for (let k = 1; k < parts; k++) {
          boundaries.push(Math.round(a + (span * k) / parts));
        }
      }
      if (b < totalDs) boundaries.push(b);
    }
    boundaries.push(totalDs);
  } else {
    // Organic non-uniform phrasing (shorter arrival/peak breaths, fuller deepening drifts)
    const weights: number[] = [];
    const phi = 1.61803398875;
    let sumW = 0;
    for (let i = 0; i < targetSegments; i++) {
      const u = targetSegments > 1 ? i / (targetSegments - 1) : 0;
      const w = 0.78 + 0.34 * Math.sin(u * Math.PI) + 0.16 * Math.sin(i * phi * 2.1 + 0.5);
      weights.push(w);
      sumW += w;
    }
    let acc = 0;
    for (let i = 0; i < targetSegments - 1; i++) {
      acc += Math.max(10, Math.round((weights[i] / sumW) * totalDs));
      if (acc < totalDs - 10) boundaries.push(acc);
    }
    boundaries.push(totalDs);
  }

  // Deduplicate & enforce minimum 10 ds (1.0 s) Laxman hardware duration
  const cleanBounds: number[] = [0];
  for (let i = 1; i < boundaries.length; i++) {
    const pt = boundaries[i];
    if (pt - cleanBounds[cleanBounds.length - 1] >= 10 && (i === boundaries.length - 1 || totalDs - pt >= 10)) {
      cleanBounds.push(pt);
    }
  }
  if (cleanBounds[cleanBounds.length - 1] !== totalDs) {
    cleanBounds[cleanBounds.length - 1] = totalDs;
  }

  const results: Array<{ startDs: number; durationDs: number; avgEnergy: number; energyDelta: number }> = [];
  let prevEnergy = 0.5;
  for (let i = 0; i < cleanBounds.length - 1; i++) {
    const startDs = cleanBounds[i];
    const durationDs = Math.max(10, cleanBounds[i + 1] - startDs);
    let avgEnergy = 0.5;
    if (rmsEnvelope && rmsEnvelope.length > 0) {
      const idx0 = Math.floor((startDs / totalDs) * rmsEnvelope.length);
      const idx1 = Math.max(idx0 + 1, Math.floor(((startDs + durationDs) / totalDs) * rmsEnvelope.length));
      let sum = 0;
      let cnt = 0;
      for (let k = idx0; k < Math.min(rmsEnvelope.length, idx1); k++) {
        sum += rmsEnvelope[k];
        cnt++;
      }
      avgEnergy = cnt > 0 ? sum / cnt : 0.5;
    }
    results.push({ startDs, durationDs, avgEnergy, energyDelta: avgEnergy - prevEnergy });
    prevEnergy = avgEnergy;
  }

  return results;
}

/**
 * Auto-generate a non-repeating, 4-phase Laxman-hardware-ready HSV color + 0.1 Hz strobe journey:
 *   Phase 1 (0–18%):   Arrival / Descent
 *   Phase 2 (18–62%):  Deepening Organic Drift (non-repeating micro-undulations inside chosen band)
 *   Phase 3 (62–82%):  Peak Stillness (deepest band sweet spot + optional White luminous climax)
 *   Phase 4 (82–100%): Integration Return — OR Fade-to-Black for Delta/Sleep sessions
 *
 * Scales naturally to 25–60 unique segments on 20–30 minute sessions, and aligns segment boundaries,
 * intensity, contrast, and hue shifts to RMS energy swells when an audio envelope is provided.
 */
export function autoGenerateLightJourney(opts: AutoJourneyOptions): LaxSession {
  const totalDs = Math.max(100, Math.round(opts.durationSec * 10));
  const state = opts.brainwaveState ?? 'alpha';
  const band = getBrainwaveBand(state);
  const dynamicDrift = opts.dynamicDrift ?? true;
  const fadeToBlack = opts.fadeToBlack ?? band.fadeToBlackOnSleep;

  // Natural scaling: ~12–18 segments for 10 min, 28–56 segments for 20–30 min (clamped 8..60)
  const autoCount =
    opts.durationSec >= 1100
      ? Math.round(Math.max(26, Math.min(60, opts.durationSec / 34)))
      : Math.round(Math.max(8, Math.min(28, opts.durationSec / 38)));
  const targetSegCount = Math.max(4, Math.min(64, opts.segmentCount ?? autoCount));

  const hasMp3 = Boolean(opts.mp3Filename && opts.mp3Filename.trim().length > 0);
  const mp3Filename = hasMp3 ? sanitizeLaxmanFilename(opts.mp3Filename!, '.mp3') : '';
  const baseLgtPct = opts.lightIntensityPct ?? 84;
  const baseCntPct = opts.lightContrastPct ?? 82;
  const hasAudioChoreo = Boolean(opts.rmsEnvelope && opts.rmsEnvelope.length >= 16);

  const spans = buildJourneyDurationsDs(totalDs, targetSegCount, opts.rmsEnvelope);
  const segCount = spans.length;
  const phi = 1.61803398875;
  const sqrt2 = 1.41421356237;

  // Guarantee a Grounding Return phase covering the final 15% (~2–4 min on 15–30 min sessions)
  // for all non-Sleep states (Theta, Alpha, Beta, Gamma); Delta/Sleep keeps Fade-to-Black.
  const outroStart01 = 0.85;
  const climaxIdx = Math.min(segCount - 3, Math.max(1, Math.round(segCount * 0.7)));
  const groundingTargetHz = Math.max(10.0, Math.min(11.5, opts.curve.returnHz >= 10.0 && opts.curve.returnHz <= 11.5 ? opts.curve.returnHz : 10.8));
  const groundingHueDeg = 40; // warm golden amber

  const segments: LaxSegment[] = [];
  let cursor = 0;

  for (let i = 0; i < segCount; i++) {
    const span = spans[i];
    const durDs = i === segCount - 1 ? Math.max(10, totalDs - cursor) : span.durationDs;
    const midpoint01 = (cursor + durDs * 0.5) / totalDs;
    const isFinalOutro = midpoint01 >= outroStart01 || i === segCount - 1;

    // 1. Non-repeating organic frequency evaluation along the 4-phase curve
    let hz = evaluateEntrainmentHz(opts.curve, midpoint01, {
      dynamicDrift,
      brainwaveState: state,
    });

    // 2. Evolving complementary / analogous HSV palette across the 4 phases (never static)
    let phaseHueShift: number;
    let phaseIntensityScale: number;
    let phaseContrastScale: number;
    let explicitHueOverride: number | null = null;

    if (midpoint01 < 0.18) {
      // Phase 1: Arrival / Descent — warm grounding entry into base hue
      const t = midpoint01 / 0.18;
      phaseHueShift = -28 * (1 - t);
      phaseIntensityScale = 0.52 + 0.36 * t;
      phaseContrastScale = 0.55 + 0.32 * t;
    } else if (midpoint01 < 0.64) {
      // Phase 2: Deepening Organic Drift — evolving analogous + split-complementary sweeps
      const u = (midpoint01 - 0.18) / 0.46;
      const harmonicArc = Math.sin(u * Math.PI * 2 * phi) * 46 + Math.cos(u * Math.PI * 3 * sqrt2) * 26;
      phaseHueShift = harmonicArc + u * 38;
      phaseIntensityScale = 0.84 + 0.14 * Math.sin(u * Math.PI * phi);
      phaseContrastScale = 0.80 + 0.16 * Math.cos(u * Math.PI * sqrt2);
    } else if (!isFinalOutro) {
      // Phase 3: Peak Stillness — complementary harmonic glow
      const u = (midpoint01 - 0.64) / Math.max(0.01, outroStart01 - 0.64);
      phaseHueShift = 155 + Math.sin(u * Math.PI) * 25;
      phaseIntensityScale = 0.92 - 0.08 * u;
      phaseContrastScale = 0.88 - 0.06 * u;
    } else {
      // Phase 4 (final 15%): Grounding Return (10–11.5 Hz warm amber/gold) OR Fade-to-Black (Delta/Sleep)
      const u = Math.max(0, Math.min(1, (midpoint01 - outroStart01) / (1 - outroStart01)));
      const smoothU = 0.5 - 0.5 * Math.cos(Math.PI * u);
      if (fadeToBlack) {
        phaseHueShift = -18 - smoothU * 24;
        phaseIntensityScale = Math.max(0.06, 0.72 * Math.pow(1 - smoothU, 1.55));
        phaseContrastScale = Math.max(0.08, 0.65 * Math.pow(1 - smoothU, 1.45));
      } else {
        // Smoothly guide strobe Hz from previous band back to alert calm 10.0–11.5 Hz Alpha
        const startExitHz = evaluateEntrainmentHz(opts.curve, outroStart01, {
          dynamicDrift: false,
          brainwaveState: state,
        });
        hz = startExitHz + (groundingTargetHz - startExitHz) * smoothU;
        if (i === segCount - 1) {
          hz = groundingTargetHz;
        }

        // Smooth shortest-arc hue glide toward warm amber/gold (36°–44°)
        const preHue = ((opts.baseHue + 155) % 360 + 360) % 360;
        let deltaHue = ((groundingHueDeg - preHue + 540) % 360) - 180;
        const blendedHue = ((preHue + deltaHue * smoothU) % 360 + 360) % 360;
        explicitHueOverride = i === segCount - 1 ? groundingHueDeg : blendedHue;
        phaseHueShift = 0;

        // Gently lower light intensity & contrast before session finishes
        phaseIntensityScale = 0.82 - 0.44 * smoothU;
        phaseContrastScale = 0.80 - 0.42 * smoothU;
      }
    }

    // 3. Audio-reactive RMS modulation (when MP3/WAV waveform is loaded; gentled during Grounding Return)
    let audioHueBoost = 0;
    let audioIntScale = 1.0;
    let audioCntScale = 1.0;
    if (hasAudioChoreo) {
      const outroDamp = isFinalOutro ? 0.25 : 1.0;
      const centered = span.avgEnergy - 0.5;
      audioIntScale = 1.0 + (span.avgEnergy * 0.44 - 0.26) * outroDamp;
      audioCntScale = 1.0 + (span.avgEnergy * 0.42 - 0.28) * outroDamp;
      audioHueBoost = (centered * 48 + span.energyDelta * 36) * outroDamp;
    }

    const baseComputedHue = explicitHueOverride !== null ? explicitHueOverride : opts.baseHue + phaseHueShift;
    const hue = ((Math.round(baseComputedHue + audioHueBoost) % 360) + 360) % 360;
    const isClimax = Boolean(opts.includeWhiteClimax && i === climaxIdx && !isFinalOutro);

    const finalLgtPct = Math.max(
      fadeToBlack && i === segCount - 1 ? 0 : 12,
      Math.min(100, Math.round(baseLgtPct * phaseIntensityScale * audioIntScale))
    );
    const finalCntPct = Math.max(
      fadeToBlack && i === segCount - 1 ? 0 : 15,
      Math.min(100, Math.round(baseCntPct * phaseContrastScale * audioCntScale))
    );

    segments.push({
      hue: isClimax ? WHITE_SWATCH.hue : hue,
      saturation: isClimax ? WHITE_SWATCH.saturation : 255,
      value: 255,
      freqDeciHz: hzToDeciHz(hz),
      soundIntensityRaw: pctToU8(100),
      lightIntensityRaw: pctToU8(finalLgtPct),
      soundContrastRaw: 0,
      lightContrastRaw: pctToU8(finalCntPct),
      crossfade: true,
      reserved0b: 0,
      audioPulse: 0, // Off so Laxman plays paired 44.1 kHz MP3 cleanly
      pitchIndex: 24, // c (C3)
      startDs: cursor,
      durationDs: durDs,
      startEditable: i > 0,
    });
    cursor += durDs;
  }

  return {
    version: LAX_FORMAT_VERSION,
    title: sanitizeLaxmanTitle(opts.title),
    mp3Filename,
    totalDurationDs: cursor,
    segments,
    mp3Reserved0: 0,
    mp3DurationDs: hasMp3 ? cursor : 0,
    mp3SampleRate: hasMp3 ? (opts.mp3SampleRate ?? LAX_DEFAULT_MP3_SAMPLE_RATE) : 0,
  };
}

export interface BakeLiveSessionOptions {
  durationSec?: number;
  mp3Filename?: string;
  rmsEnvelope?: number[];
  includeWhiteClimax?: boolean;
}

/**
 * Compiles a live Satori Resonance Meditation Player `SessionConfig` (1–4 tone stack,
 * 3-layer soundscape/bed, entrainment curve, and Auto Light Journey hue arc) directly into a
 * verified v0.42 `.lax` session ready to pair with its offline-rendered 44.1 kHz `.mp3`.
 */
export function bakeLiveSessionToLax(
  config: SessionConfig,
  options: BakeLiveSessionOptions = {}
): LaxSession {
  const durationSec = Math.max(5, Math.round(options.durationSec ?? config.durationSec));
  const safeMp3 = sanitizeLaxmanFilename(
    options.mp3Filename || `${config.name || 'Satori_Session'}.mp3`,
    '.mp3'
  );
  const band = getBrainwaveBand(config.brainwaveState);
  const base = autoGenerateLightJourney({
    title: config.name || 'Satori Session',
    durationSec,
    baseHue: config.baseHue,
    curve: config.entrainmentCurve,
    brainwaveState: config.brainwaveState,
    dynamicDrift: config.dynamicDrift,
    rmsEnvelope: options.rmsEnvelope,
    fadeToBlack: band.fadeToBlackOnSleep || config.sleepFadeEnabled,
    mp3Filename: safeMp3,
    mp3SampleRate: LAX_DEFAULT_MP3_SAMPLE_RATE,
    includeWhiteClimax: options.includeWhiteClimax,
  });

  if (!config.autoLightJourney || base.segments.length === 0) {
    return base;
  }

  const totalDs = Math.max(1, base.totalDurationDs);
  const segCount = base.segments.length;
  const mappedSegments: LaxSegment[] = base.segments.map((seg, idx) => {
    // Preserve intentional White Climax segment if requested
    if (seg.saturation === 0 && seg.value === 255) {
      return seg;
    }
    const midDs = seg.startDs + seg.durationDs * 0.5;
    const progress01 = Math.max(0, Math.min(1, midDs / totalDs));
    const journey = evaluateAutoLightJourney(config.entrainmentCurve, progress01, {
      brainwaveState: config.brainwaveState,
      timeSec: midDs / 10,
    });
    const isSleepEnd =
      (band.fadeToBlackOnSleep || config.sleepFadeEnabled) && idx === segCount - 1;
    const baseLgtPct = u8ToPct(seg.lightIntensityRaw);
    const scaledLgtPct = isSleepEnd
      ? 0
      : Math.max(10, Math.min(100, Math.round(baseLgtPct * (0.72 + 0.28 * journey.luminance01))));
    const satU8 = Math.max(120, Math.min(255, Math.round(journey.saturation01 * 255)));

    return {
      ...seg,
      hue: ((Math.round(journey.hueDeg) % 360) + 360) % 360,
      saturation: satU8,
      lightIntensityRaw: pctToU8(scaledLgtPct),
      audioPulse: 0,
    };
  });

  return normalizeSessionTimeline({
    ...base,
    mp3Filename: safeMp3,
    segments: mappedSegments,
    mp3Reserved0: 0,
    mp3DurationDs: base.totalDurationDs,
    mp3SampleRate: LAX_DEFAULT_MP3_SAMPLE_RATE,
  });
}

export interface GoggleSimFrame {
  segmentIndex: number;
  hueDeg: number;
  saturation01: number;
  intensity01: number;
  contrast01: number;
  strobeHz: number;
  /** Instantaneous optical diffuser brightness in [0..1] after strobe modulation. */
  brightness01: number;
  hexColor: string;
}

/**
 * Evaluates a single optical frame of a `.lax` light timeline for the Closed-Eye Ganzfeld
 * LED Diffuser Simulator, accurately applying HSV segment crossfading & strobe contrast.
 */
export function evaluateLaxGoggleFrame(
  session: LaxSession,
  timeSec: number,
  softDiffuser = true
): GoggleSimFrame {
  const segs = session.segments;
  if (segs.length === 0) {
    return {
      segmentIndex: 0,
      hueDeg: 0,
      saturation01: 0,
      intensity01: 0,
      contrast01: 0,
      strobeHz: 0,
      brightness01: 0,
      hexColor: '#000000',
    };
  }

  const totalSec = Math.max(0.1, session.totalDurationDs / 10);
  const clampedSec = Math.max(0, Math.min(totalSec, timeSec));
  const ds = clampedSec * 10;

  let idx = segs.length - 1;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (ds >= s.startDs && ds < s.startDs + s.durationDs) {
      idx = i;
      break;
    }
  }

  const cur = segs[idx];
  const next = segs[Math.min(segs.length - 1, idx + 1)];
  const localU = Math.max(0, Math.min(1, (ds - cur.startDs) / Math.max(1, cur.durationDs)));

  let hue = cur.hue;
  let sat = cur.saturation / 255;
  let intensity = u8ToPct(cur.lightIntensityRaw) / 100;
  let contrast = u8ToPct(cur.lightContrastRaw) / 100;
  let strobeHz = deciHzToHz(cur.freqDeciHz);

  if (cur.crossfade && idx < segs.length - 1) {
    const dh = ((next.hue - cur.hue + 540) % 360) - 180;
    hue = ((cur.hue + dh * localU) % 360 + 360) % 360;
    sat = sat + (next.saturation / 255 - sat) * localU;
    intensity = intensity + (u8ToPct(next.lightIntensityRaw) / 100 - intensity) * localU;
    contrast = contrast + (u8ToPct(next.lightContrastRaw) / 100 - contrast) * localU;
    strobeHz = strobeHz + (deciHzToHz(next.freqDeciHz) - strobeHz) * localU;
  }

  // Photosensitivity-safe soft closed-eyelid diffuser caps peak contrast depth cleanly
  const safeDepth = softDiffuser ? Math.min(0.32, contrast * 0.42) : Math.min(0.85, contrast);
  const wave = 0.5 + 0.5 * Math.sin(clampedSec * Math.PI * 2 * Math.max(0.1, strobeHz));
  const brightness01 = Math.max(0, Math.min(1, intensity * (1 - safeDepth + safeDepth * wave)));

  return {
    segmentIndex: idx,
    hueDeg: hue,
    saturation01: Math.max(0, Math.min(1, sat)),
    intensity01: Math.max(0, Math.min(1, intensity)),
    contrast01: Math.max(0, Math.min(1, contrast)),
    strobeHz: Number(strobeHz.toFixed(1)),
    brightness01,
    hexColor: hsvToHex(Math.round(hue), Math.round(sat * 255), Math.round(Math.max(0.15, brightness01) * 255)),
  };
}

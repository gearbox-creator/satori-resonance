import {
  SCHUMANN_AUDIBLE_CARRIER_HZ,
  SLEEP_FADE_WINDOW_SEC,
  computeKeyLockAlignment,
  computeSleepFadeGain,
  getBreathHapticPattern,
  getEffectiveToneLayers,
  supportsHapticVibration,
  type BreathPacerState,
  type BrainwaveStateId,
  type EntrainmentCurve,
  type ProceduralSceneKind,
  type SacredGeometryForm,
  type SecondaryAtmosphereLayer,
  type SessionConfig,
  type SpatialOrbitSpeed,
  type VisualShaderMode,
  type VoicingMode,
  evaluateBreathPacer,
  evaluateEntrainmentHz,
} from '../data/presets';
import tracksManifest from '../data/tracks.json';
import { computeToneLayerNormalization, estimateParabolicPitchHz } from './cymatics';
import {
  type EncodedMp3Result,
  encodeAudioBufferToMp3,
  extractRmsEnvelope,
  extractWaveformPeaks,
  stitchAudioBuffersEqualPower,
} from './mp3Encoder';

export interface ProceduralSceneItem {
  id: string;
  sceneKind: ProceduralSceneKind;
  title: string;
  subtitle: string;
  mood: string;
  tags: string[];
}

export interface PrebuiltAlbumTrack {
  title: string;
  file?: string;
  url?: string;
  durationSec?: number;
}

export interface PrebuiltSessionItem {
  id: string;
  slug?: string;
  title: string;
  subtitle?: string;
  artist: string;
  sourceType: 'r2' | 'local-public';
  url: string;
  crossfadeSec?: number;
  tracks?: PrebuiltAlbumTrack[];
  mood: string;
  musicalKey: string;
  frequencyLabel?: string;
  carrierHz?: number;
  brainwaveState?: BrainwaveStateId;
  entrainmentTargetHz?: number;
  visualMode?: VisualShaderMode;
  sacredGeometryForm?: SacredGeometryForm;
  baseHue?: number;
  durationSec: number;
  tags: string[];
}

export interface LocalTrackClip {
  id: string;
  filename: string;
  durationSec: number;
  sampleRate: number;
  sizeBytes: number;
  blob: Blob;
  buffer: AudioBuffer;
}

export interface LoadedLocalTrack {
  id: string;
  filename: string;
  clipCount: number;
  crossfadeSec: number;
  durationSec: number;
  sampleRate: number;
  buffer: AudioBuffer;
  peaks: number[];
  rmsEnvelope: number[];
}

export interface GroundingTelemetry {
  active: boolean;
  durationSec: number;
  remainingSec: number;
  progress01: number;
  targetHueDeg: number;
}

export interface PlaybackTelemetry {
  isPlaying: boolean;
  audioCurrentTime: number;
  elapsedSec: number;
  durationSec: number;
  progress01: number;
  currentModHz: number;
  phaseRad: number;
  fftEnergy: number;
  bassEnergy: number;
  midEnergy: number;
  trebleEnergy: number;
  grounding: GroundingTelemetry;
  breath: BreathPacerState;
  activeMovementIndex: number;
  streamCurrentTimeSec: number;
  streamDurationSec: number;
  streamReadyState: number;
  streamPaused: boolean;
  ambientRms: number;
  musicRippleSample: number;
  trackedMusicHz: number;
  trackedMusicConfidence: number;
  musicEnergy: number;
  carrierAudible: boolean;
  activeTones: Array<{ hz: number; amp: number }>;
}

export const MAX_LOCAL_STITCH_TRACKS = 10;
export const DC_BLOCKER_HZ = 30;
export const MAX_FX_FEEDBACK = 0.35;
export const MASTER_LIMITER_THRESHOLD_DB = -1;
export const R2_SUITE_CROSSFADE_SEC = 5.0;
export const SILENCE_TRIM_THRESHOLD_DB = -52;
export const SILENCE_TRIM_THRESHOLD_AMP = Math.pow(10, SILENCE_TRIM_THRESHOLD_DB / 20);
export const SILENCE_TRIM_MAX_LEAD_SEC = 2.5;
export const SILENCE_TRIM_MAX_TAIL_SEC = 5.0;
export const KEEP_ALIVE_DURATION_SEC = 10.0;
export const KEEP_ALIVE_SAMPLE_RATE = 8000;
export const KEEP_ALIVE_FREQ_HZ = 22;
export const KEEP_ALIVE_PEAK_LSB = 3; // ~ -80 dBFS (3 / 32767): inaudible to humans, non-zero to Android Chrome's silence watchdog
export const FOREGROUND_TICK_INTERVAL_MS = 50;
export const BACKGROUND_TICK_INTERVAL_MS = 1000;
export const BACKGROUND_BYPASS_RAMP_SEC = 0.05;
const MAX_CACHED_R2_BUFFERS = 6;

/**
 * Generates a 10-second 16-bit mono PCM WAV containing an inaudible, non-zero -80 dBFS 22 Hz sine wave
 * (peak ±3 LSB out of 32767, exact integer cycles for clickless looping). Played on an independent
 * `<audio loop playsInline>` element (NEVER routed into MediaElementAudioSourceNode) so Android Chrome
 * keeps the foreground media service alive when the screen locks without WebRTC jitter or clock drift.
 */
export function createKeepAliveWavBytes(
  durationSec = KEEP_ALIVE_DURATION_SEC,
  sampleRate = KEEP_ALIVE_SAMPLE_RATE,
  freqHz = KEEP_ALIVE_FREQ_HZ,
  peakLsb = KEEP_ALIVE_PEAK_LSB
): Uint8Array<ArrayBuffer> {
  const safeRate = Math.max(8000, Math.min(48000, Math.round(sampleRate)));
  const safeDur = Math.max(1.0, durationSec);
  const numSamples = Math.round(safeDur * safeRate);
  const safePeak = Math.max(1, Math.min(10, Math.round(peakLsb)));
  const dataBytes = numSamples * 2; // 16-bit mono PCM
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);       // PCM chunk size
  view.setUint16(20, 1, true);        // PCM format
  view.setUint16(22, 1, true);        // 1 channel (mono)
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * 2, true);
  view.setUint16(32, 2, true);        // block align
  view.setUint16(34, 16, true);       // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  // Exact integer number of cycles across the buffer for a 100% clickless loop boundary
  const exactCycles = Math.max(1, Math.round(freqHz * safeDur));
  const phaseStep = (2 * Math.PI * exactCycles) / numSamples;
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin(i * phaseStep) * safePeak);
    view.setInt16(44 + i * 2, sample, true);
  }
  return new Uint8Array(buf);
}

/**
 * Connects the post-limiter master AudioNode directly to `ctx.destination` (zero WebRTC jitter,
 * zero double-playback).
 */
export function connectMasterToDestination(sourceNode: AudioNode, destination: AudioNode): void {
  sourceNode.connect(destination);
}

/**
 * Maps the Carrier Tone UI slider (0..1) to the master carrier bus gain with exact 0 mute at 0%.
 */
export function computeCarrierMasterGain(carrierVolume01: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(carrierVolume01) ? carrierVolume01 : 0));
  if (clamped <= 0.001) return 0;
  return clamped * 0.55;
}

export interface DecodedTrimBounds {
  startFrame: number;
  endFrame: number;
  trimmedLeadSec: number;
  trimmedTailSec: number;
}

/**
 * Scans inward from both ends of decoded PCM channels to detect leading/trailing MP3 encoder
 * silence below `-52 dBFS`, capped safely so intentional soft ambient intros/outros are never clipped.
 */
export function detectDecodedSilenceBounds(
  channels: ReadonlyArray<Float32Array>,
  sampleRate: number,
  options: {
    thresholdDb?: number;
    maxLeadTrimSec?: number;
    maxTailTrimSec?: number;
    padSec?: number;
  } = {}
): DecodedTrimBounds {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || sampleRate <= 0) {
    return { startFrame: 0, endFrame: length, trimmedLeadSec: 0, trimmedTailSec: 0 };
  }

  const thresholdDb = options.thresholdDb ?? SILENCE_TRIM_THRESHOLD_DB;
  const threshold = Math.pow(10, thresholdDb / 20);
  const maxLeadSec = Math.max(0, options.maxLeadTrimSec ?? SILENCE_TRIM_MAX_LEAD_SEC);
  const maxTailSec = Math.max(0, options.maxTailTrimSec ?? SILENCE_TRIM_MAX_TAIL_SEC);
  const padFrames = Math.max(0, Math.round((options.padSec ?? 0.01) * sampleRate));

  const maxLeadFrame = Math.min(Math.floor(maxLeadSec * sampleRate), Math.floor(length * 0.15));
  const maxTailFrames = Math.min(Math.floor(maxTailSec * sampleRate), Math.floor(length * 0.25));
  const numCh = channels.length;

  let firstLoud = -1;
  for (let i = 0; i < length; i++) {
    let peak = 0;
    for (let c = 0; c < numCh; c++) {
      const v = Math.abs(channels[c][i]);
      if (v > peak) peak = v;
    }
    if (peak >= threshold) {
      firstLoud = i;
      break;
    }
  }

  if (firstLoud === -1) {
    return { startFrame: 0, endFrame: length, trimmedLeadSec: 0, trimmedTailSec: 0 };
  }

  let lastLoud = firstLoud;
  for (let i = length - 1; i >= firstLoud; i--) {
    let peak = 0;
    for (let c = 0; c < numCh; c++) {
      const v = Math.abs(channels[c][i]);
      if (v > peak) peak = v;
    }
    if (peak >= threshold) {
      lastLoud = i;
      break;
    }
  }

  const cappedStart = Math.min(firstLoud, maxLeadFrame);
  const cappedEnd = Math.max(lastLoud + 1, length - maxTailFrames);

  const startFrame = Math.max(0, cappedStart - padFrames);
  const endFrame = Math.min(length, cappedEnd + padFrames);
  const minRemain = Math.min(length, Math.max(1, Math.floor(sampleRate * 0.25)));

  if (endFrame - startFrame < minRemain) {
    return { startFrame: 0, endFrame: length, trimmedLeadSec: 0, trimmedTailSec: 0 };
  }

  return {
    startFrame,
    endFrame,
    trimmedLeadSec: startFrame / sampleRate,
    trimmedTailSec: (length - endFrame) / sampleRate,
  };
}

/**
 * Returns a silence-trimmed copy of a decoded AudioBuffer with a 5ms cosine edge micro-fade
 * on any trimmed boundary to guarantee click-free gapless transitions.
 */
export function trimAudioBufferSilence(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  options?: {
    thresholdDb?: number;
    maxLeadTrimSec?: number;
    maxTailTrimSec?: number;
    padSec?: number;
  }
): AudioBuffer {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }
  const bounds = detectDecodedSilenceBounds(channels, buffer.sampleRate, options);
  const trimmedTotalSec = bounds.trimmedLeadSec + bounds.trimmedTailSec;
  if (trimmedTotalSec < 0.005 || (bounds.startFrame === 0 && bounds.endFrame === buffer.length)) {
    return buffer;
  }

  const newLen = bounds.endFrame - bounds.startFrame;
  const trimmed = ctx.createBuffer(buffer.numberOfChannels, newLen, buffer.sampleRate);
  const fadeFrames = Math.min(Math.floor(buffer.sampleRate * 0.005), Math.floor(newLen / 4));

  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = channels[c].subarray(bounds.startFrame, bounds.endFrame);
    const dst = trimmed.getChannelData(c);
    dst.set(src);
    if (bounds.startFrame > 0 && fadeFrames > 1) {
      for (let i = 0; i < fadeFrames; i++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeFrames);
        dst[i] *= w;
      }
    }
    if (bounds.endFrame < buffer.length && fadeFrames > 1) {
      for (let i = 0; i < fadeFrames; i++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeFrames);
        dst[newLen - 1 - i] *= w;
      }
    }
  }

  return trimmed;
}

export interface GaplessTransitionTiming {
  xfadeStartCtxTime: number;
  fadeSec: number;
  nextEndCtxTime: number;
}

/**
 * Computes sample-accurate AudioContext hardware-clock timing for a 5.0s equal-power
 * overlap crossfade before the current trimmed movement ends.
 */
export function computeGaplessTransitionTiming(
  currentEndCtxTime: number,
  nowCtxTime: number,
  nextDurationSec: number,
  desiredCrossfadeSec = R2_SUITE_CROSSFADE_SEC
): GaplessTransitionTiming {
  const safeNextDur = Math.max(0.5, nextDurationSec);
  const remaining = Math.max(0.25, currentEndCtxTime - nowCtxTime);
  const fadeSec = Math.max(
    0.25,
    Math.min(desiredCrossfadeSec, remaining * 0.9, safeNextDur * 0.45)
  );
  const xfadeStartCtxTime = Math.max(nowCtxTime + 0.02, currentEndCtxTime - fadeSec);
  return {
    xfadeStartCtxTime,
    fadeSec,
    nextEndCtxTime: xfadeStartCtxTime + safeNextDur,
  };
}

export interface SuitePlaybackCursor {
  trackId: string | null;
  movementIndex: number;
  movementOffsetSec: number;
  elapsedSessionSec: number;
}

/**
 * Pure cursor transition helper used by ResonantAudioEngine & unit tests:
 * - On Resume of the same track (startOffsetSec > 0), preserves exact movementIndex & movementOffsetSec.
 * - On Reset (startOffsetSec === 0) or switching to a different session/track, resets to Movement 1 (0:00).
 */
export function resolveSuiteResumeCursor(
  prev: SuitePlaybackCursor,
  nextTrackId: string,
  requestedStartOffsetSec: number,
  explicitMovementIdx?: number
): SuitePlaybackCursor {
  const isSameTrackResume =
    requestedStartOffsetSec > 0.001 &&
    prev.trackId === nextTrackId &&
    explicitMovementIdx === undefined;
  if (isSameTrackResume) {
    return {
      trackId: nextTrackId,
      movementIndex: Math.max(0, prev.movementIndex),
      movementOffsetSec: Math.max(0, prev.movementOffsetSec),
      elapsedSessionSec: Math.max(0, requestedStartOffsetSec),
    };
  }
  return {
    trackId: nextTrackId,
    movementIndex: Math.max(0, explicitMovementIdx ?? 0),
    movementOffsetSec: 0,
    elapsedSessionSec: Math.max(0, requestedStartOffsetSec),
  };
}

export const PROCEDURAL_SCENES: ProceduralSceneItem[] =
  tracksManifest.proceduralScenes as ProceduralSceneItem[];

export const PREBUILT_SESSIONS: PrebuiltSessionItem[] =
  tracksManifest.prebuiltSessions as PrebuiltSessionItem[];

export function getAudioBaseUrl(): string {
  const envUrl = import.meta.env?.VITE_AUDIO_BASE_URL;
  if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  return import.meta.env?.DEV ? '/local-audio' : 'https://audio.satorikairos.com/Audio-Masters';
}

export function encodeAudioPathSegments(...segments: string[]): string {
  return segments
    .flatMap((seg) => seg.split('/'))
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function resolvePrebuiltTrackUrl(item: PrebuiltSessionItem, track: PrebuiltAlbumTrack): string {
  if (typeof track.url === 'string' && track.url.trim().length > 0) {
    return track.url.trim();
  }
  if (typeof track.file === 'string' && track.file.trim().length > 0 && item.slug) {
    const encodedPath = encodeAudioPathSegments(item.slug, track.file);
    return `${getAudioBaseUrl()}/${encodedPath}`;
  }
  return '';
}

export function getPrebuiltTrackUrls(item: PrebuiltSessionItem): string[] {
  if (Array.isArray(item.tracks) && item.tracks.length > 0) {
    const urls = item.tracks
      .map((t) => resolvePrebuiltTrackUrl(item, t))
      .filter((u) => u.length > 0);
    if (urls.length > 0) return urls;
  }
  return item.url && item.url.trim().length > 0 ? [item.url.trim()] : [];
}

export function isPrebuiltSessionReady(item: PrebuiltSessionItem): boolean {
  return getPrebuiltTrackUrls(item).length > 0;
}

export function getAudioLabel(trackId: string, stitched: LoadedLocalTrack | null): string {
  if (trackId === 'local' && stitched) {
    return stitched.clipCount > 1
      ? `Stitched Mix (${stitched.clipCount} tracks · ${stitched.crossfadeSec}s xfade)`
      : `Local: ${stitched.filename}`;
  }
  const scene = PROCEDURAL_SCENES.find((s) => s.id === trackId);
  if (scene) return scene.title;
  const prebuilt = PREBUILT_SESSIONS.find((p) => p.id === trackId);
  if (prebuilt) return prebuilt.title;
  return 'Night Ocean Surf';
}

function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ============================================================================
// Master Ambience FX Bus: 6s Stereo Cathedral Convolution Reverb + Shimmer
// Ping-Pong Delay + Warm Mastering EQ & Soft-Clipping Saturation
// ============================================================================

const cathedralIrCache = new Map<number, AudioBuffer>();

/**
 * Generate a studio-grade 6.0-second stereo Hall/Cathedral Impulse Response
 * with decorrelated stereo early reflections and progressive high-frequency air damping.
 */
function getCathedralImpulseResponse(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const cached = cathedralIrCache.get(sr);
  if (cached) return cached;

  const durationSec = 6.0;
  const length = Math.floor(sr * durationSec);
  const ir = ctx.createBuffer(2, length, sr);
  const rand = makePrng(88421);

  // Early reflections (ms, amplitude, pan: -1..1)
  const earlyTaps: Array<[number, number, number]> = [
    [17, 0.42, -0.65],
    [29, 0.36, 0.7],
    [43, 0.31, -0.45],
    [61, 0.28, 0.55],
    [83, 0.24, -0.8],
    [109, 0.21, 0.82],
    [142, 0.17, -0.35],
    [178, 0.14, 0.4],
  ];

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);

    // 1. Place decorrelated stereo early reflections with soft 2ms micro-bloom
    for (const [ms, amp, pan] of earlyTaps) {
      const chGain = ch === 0 ? Math.cos(((pan + 1) * Math.PI) / 4) : Math.sin(((pan + 1) * Math.PI) / 4);
      const center = Math.floor((ms / 1000) * sr) + (ch === 1 ? Math.floor(sr * 0.0023) : 0);
      const spread = Math.floor(sr * 0.0025);
      for (let k = -spread; k <= spread; k++) {
        const idx = center + k;
        if (idx >= 0 && idx < length) {
          const w = Math.exp(-(k * k) / (spread * spread * 0.35));
          data[idx] += (rand() * 2 - 1) * amp * chGain * w * 0.35;
        }
      }
    }

    // 2. Smooth late diffuse cathedral tail (6.0s) with progressive HF air-absorption damping
    let lpState1 = 0;
    let lpState2 = 0;
    const preDelay = Math.floor(0.032 * sr);
    for (let i = preDelay; i < length; i++) {
      const t = (i - preDelay) / (length - preDelay); // 0..1 across 6s
      // Smooth attack bloom over initial 90ms so tail swells like real stone architecture
      const bloom = Math.min(1, (i - preDelay) / (sr * 0.09));
      // Dual-slope exponential decay (lush initial hall + long silky tail)
      const decay = 0.65 * Math.exp(-t * 4.4) + 0.35 * Math.exp(-t * 6.8);
      const white = rand() * 2 - 1;

      // Progressive air absorption: brighter early (~0.42), velvet warm late (~0.06)
      const alpha = 0.38 * Math.exp(-t * 2.6) + 0.055;
      lpState1 += alpha * (white - lpState1);
      lpState2 += alpha * (lpState1 - lpState2);

      data[i] += lpState2 * decay * bloom * 0.48;
    }
  }

  cathedralIrCache.set(sr, ir);
  return ir;
}

/** Smooth analog-style tanh soft-clipping waveshaper curve for mastering warmth. */
function createWarmSaturationCurve(drive = 1.25): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}

interface MasterAmbienceBus {
  dryInput: GainNode;
  wetSend: GainNode;
  shimmerSend: GainNode;
  setLowPowerBypass: (bypass: boolean) => void;
  isLowPowerBypassed: () => boolean;
}

/**
 * Shared Master Ambience FX Bus (identical in live AudioContext and OfflineAudioContext):
 *   - 6s Stereo Cathedral Convolution Reverb
 *   - Subtle Stereo Shimmer Ping-Pong Delay feeding into Cathedral Reverb
 *   - Warm Low-Shelf (+2.2 dB @ 110 Hz) + Air Smoothing + Soft-Clipping Saturator -> Limiter
 */
function buildMasterAmbienceBus(
  ctx: BaseAudioContext,
  destination: AudioNode,
  startTime: number
): MasterAmbienceBus {
  const dryInput = ctx.createGain();
  dryInput.gain.setValueAtTime(1.0, startTime);

  const wetSend = ctx.createGain();
  wetSend.gain.setValueAtTime(1.0, startTime);

  const shimmerSend = ctx.createGain();
  shimmerSend.gain.setValueAtTime(1.0, startTime);

  // Mastering warmth stage
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'lowshelf';
  lowShelf.frequency.setValueAtTime(110, startTime);
  lowShelf.gain.setValueAtTime(2.2, startTime);

  const highSmooth = ctx.createBiquadFilter();
  highSmooth.type = 'highshelf';
  highSmooth.frequency.setValueAtTime(8500, startTime);
  highSmooth.gain.setValueAtTime(-1.5, startTime);

  const saturator = ctx.createWaveShaper();
  saturator.curve = createWarmSaturationCurve(1.18);
  saturator.oversample = '2x';

  dryInput.connect(lowShelf);
  lowShelf.connect(highSmooth);
  highSmooth.connect(saturator);
  saturator.connect(destination);

  // 6-Second Stereo Cathedral Convolution Reverb
  const convolver = ctx.createConvolver();
  convolver.buffer = getCathedralImpulseResponse(ctx);
  convolver.normalize = true;

  const reverbReturn = ctx.createGain();
  reverbReturn.gain.setValueAtTime(0.46, startTime);
  const reverbHp = ctx.createBiquadFilter();
  reverbHp.type = 'highpass';
  reverbHp.frequency.setValueAtTime(140, startTime); // keep sub-bass crystal clean

  wetSend.connect(reverbHp);
  reverbHp.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(lowShelf);

  // Subtle Stereo Ping-Pong Shimmer Delay (370 ms L <-> 555 ms R) feeding Cathedral Reverb
  const delayL = ctx.createDelay(1.0);
  delayL.delayTime.setValueAtTime(0.37, startTime);
  const delayR = ctx.createDelay(1.0);
  delayR.delayTime.setValueAtTime(0.555, startTime);

  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.setValueAtTime(2400, startTime);

  const feedback = ctx.createGain();
  feedback.gain.setValueAtTime(Math.min(MAX_FX_FEEDBACK, 0.32), startTime);

  const delayReturn = ctx.createGain();
  delayReturn.gain.setValueAtTime(0.22, startTime);

  const merger = ctx.createChannelMerger(2);

  shimmerSend.connect(delayL);
  delayL.connect(delayFilter);
  delayFilter.connect(delayR);
  delayR.connect(feedback);
  feedback.connect(delayL);

  delayL.connect(merger, 0, 0);
  delayR.connect(merger, 0, 1);
  merger.connect(delayReturn);
  delayReturn.connect(lowShelf);
  delayReturn.connect(wetSend); // shimmer trails dissolve into the 6s cathedral

  let lowPowerBypassed = false;
  let convolverConnected = true;
  let bypassSeq = 0;
  let disconnectTimer: number | null = null;

  const setLowPowerBypass = (bypass: boolean) => {
    const next = Boolean(bypass);
    if (lowPowerBypassed === next) return;
    lowPowerBypassed = next;
    const mySeq = ++bypassSeq;
    if (disconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }

    const now = ctx.currentTime;
    const rampEnd = now + BACKGROUND_BYPASS_RAMP_SEC;

    if (next) {
      // Smooth 50ms click-free fade-out of heavy 6s cathedral ConvolverNode & shimmer delay sends
      try {
        wetSend.gain.cancelScheduledValues(now);
        wetSend.gain.setValueAtTime(Math.max(0.0001, wetSend.gain.value || 1.0), now);
        wetSend.gain.linearRampToValueAtTime(0.0001, rampEnd);

        reverbReturn.gain.cancelScheduledValues(now);
        reverbReturn.gain.setValueAtTime(Math.max(0.0001, reverbReturn.gain.value || 0.46), now);
        reverbReturn.gain.linearRampToValueAtTime(0.0001, rampEnd);

        shimmerSend.gain.cancelScheduledValues(now);
        shimmerSend.gain.setValueAtTime(Math.max(0.0001, shimmerSend.gain.value || 1.0), now);
        shimmerSend.gain.linearRampToValueAtTime(0.0001, rampEnd);

        delayReturn.gain.cancelScheduledValues(now);
        delayReturn.gain.setValueAtTime(Math.max(0.0001, delayReturn.gain.value || 0.22), now);
        delayReturn.gain.linearRampToValueAtTime(0.0001, rampEnd);
      } catch {
        // ignore
      }

      // Disconnect ConvolverNode after the 50ms ramp finishes so Chromium skips FFT convolution on efficiency cores
      const disconnectHeavyDsp = () => {
        if (mySeq !== bypassSeq || !lowPowerBypassed || !convolverConnected) return;
        try {
          reverbHp.disconnect(convolver);
        } catch {
          // ignore
        }
        try {
          convolver.disconnect(reverbReturn);
        } catch {
          // ignore
        }
        convolverConnected = false;
      };

      if (typeof window !== 'undefined') {
        disconnectTimer = window.setTimeout(disconnectHeavyDsp, Math.round(BACKGROUND_BYPASS_RAMP_SEC * 1000) + 15);
      } else {
        disconnectHeavyDsp();
      }
    } else {
      // Reconnect ConvolverNode & smoothly ramp reverb/shimmer back over 50ms
      if (!convolverConnected) {
        try {
          reverbHp.connect(convolver);
          convolver.connect(reverbReturn);
          convolverConnected = true;
        } catch {
          // ignore
        }
      }
      try {
        wetSend.gain.cancelScheduledValues(now);
        wetSend.gain.setValueAtTime(Math.max(0.0001, wetSend.gain.value || 0.0001), now);
        wetSend.gain.linearRampToValueAtTime(1.0, rampEnd);

        reverbReturn.gain.cancelScheduledValues(now);
        reverbReturn.gain.setValueAtTime(Math.max(0.0001, reverbReturn.gain.value || 0.0001), now);
        reverbReturn.gain.linearRampToValueAtTime(0.46, rampEnd);

        shimmerSend.gain.cancelScheduledValues(now);
        shimmerSend.gain.setValueAtTime(Math.max(0.0001, shimmerSend.gain.value || 0.0001), now);
        shimmerSend.gain.linearRampToValueAtTime(1.0, rampEnd);

        delayReturn.gain.cancelScheduledValues(now);
        delayReturn.gain.setValueAtTime(Math.max(0.0001, delayReturn.gain.value || 0.0001), now);
        delayReturn.gain.linearRampToValueAtTime(0.22, rampEnd);
      } catch {
        // ignore
      }
    }
  };

  return {
    dryInput,
    wetSend,
    shimmerSend,
    setLowPowerBypass,
    isLowPowerBypassed: () => lowPowerBypassed,
  };
}

// ============================================================================
// Seamless Procedural Noise & Acoustic Texture Buffers
// ============================================================================

export function createProceduralNoiseBuffer(
  ctx: BaseAudioContext,
  kind: 'pink' | 'brown',
  durationSec = 26,
  seed = 1337
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const rand = makePrng(seed);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    if (kind === 'pink') {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = rand() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.044;
        b6 = white * 0.115926;
      }
    } else {
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = rand() * 2 - 1;
        lastOut = (lastOut + 0.018 * white) / 1.018;
        out[i] = lastOut * 1.55;
      }
    }

    const fadeLen = Math.min(Math.floor(sampleRate * 0.8), Math.floor(length / 4));
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      const tailIdx = length - fadeLen + i;
      out[tailIdx] = out[tailIdx] * Math.cos(t * Math.PI * 0.5) + out[i] * Math.sin(t * Math.PI * 0.5);
    }
  }

  return buffer;
}

/** Generate organic clustered rain droplets or multi-layered warm hearth crackle clusters. */
function createOrganicTextureBuffer(
  ctx: BaseAudioContext,
  kind: 'droplets' | 'crackle',
  durationSec = 32
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const rand = makePrng(kind === 'droplets' ? 42429 : 91917);

  const l = buffer.getChannelData(0);
  const r = buffer.getChannelData(1);

  if (kind === 'droplets') {
    const dropCount = Math.floor(durationSec * 16);
    for (let d = 0; d < dropCount; d++) {
      const start = Math.floor(rand() * (length - 3000));
      const freq = 750 + rand() * 2400;
      const decaySamples = Math.floor((0.015 + rand() * 0.036) * sampleRate);
      const amp = 0.04 + rand() * 0.11;
      const pan = rand();
      const gL = Math.cos(pan * Math.PI * 0.5) * amp;
      const gR = Math.sin(pan * Math.PI * 0.5) * amp;
      for (let k = 0; k < decaySamples && start + k < length; k++) {
        const env = Math.exp(-k / (decaySamples * 0.25));
        const f = freq * (1 + (k / decaySamples) * 0.42);
        const s = Math.sin((2 * Math.PI * f * k) / sampleRate) * env;
        l[start + k] += s * gL;
        r[start + k] += s * gR;
      }
    }
  } else {
    // Organic fireside crackle clusters (randomized cluster density + warm ember snaps)
    const clusterCount = Math.floor(durationSec * 2.4);
    for (let c = 0; c < clusterCount; c++) {
      const clusterStart = Math.floor(rand() * (length - sampleRate * 0.6));
      const popsInCluster = 2 + Math.floor(rand() * 5);
      const clusterPan = 0.12 + rand() * 0.76;
      for (let p = 0; p < popsInCluster; p++) {
        const offset = clusterStart + Math.floor(rand() * sampleRate * 0.35);
        const burstLen = Math.floor((0.0018 + rand() * 0.009) * sampleRate);
        const amp = 0.05 + Math.pow(rand(), 2) * 0.22;
        const pan = Math.max(0, Math.min(1, clusterPan + (rand() - 0.5) * 0.25));
        const gL = Math.cos(pan * Math.PI * 0.5) * amp;
        const gR = Math.sin(pan * Math.PI * 0.5) * amp;
        let lp = 0;
        for (let k = 0; k < burstLen && offset + k < length; k++) {
          const env = Math.exp(-k / Math.max(1, burstLen * 0.18));
          const raw = (rand() * 2 - 1) * env;
          lp += 0.35 * (raw - lp);
          l[offset + k] += (raw * 0.55 + lp * 0.45) * gL;
          r[offset + k] += (raw * 0.55 + lp * 0.45) * gR;
        }
      }
    }
  }

  return buffer;
}

/** Short felt-mallet strike noise buffer cached per sampleRate for physical-modeled singing bowls. */
const malletBufferCache = new Map<number, AudioBuffer>();
function getMalletTransientBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = malletBufferCache.get(ctx.sampleRate);
  if (cached) return cached;
  const len = Math.floor(ctx.sampleRate * 0.045);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const out = buf.getChannelData(0);
  const rand = makePrng(7711);
  for (let i = 0; i < len; i++) {
    const t = i / len;
    const env = Math.sin(t * Math.PI) * Math.exp(-t * 3.8);
    out[i] = (rand() * 2 - 1) * env;
  }
  malletBufferCache.set(ctx.sampleRate, buf);
  return buf;
}

/** Derive a warm pentatonic singing bowl scale (150–440 Hz) harmonically tuned to the active carrier Hz. */
function buildHarmonicPentatonicScale(carrierHz: number): number[] {
  let root = carrierHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : carrierHz;
  while (root > 240) root *= 0.5;
  while (root < 130) root *= 2.0;
  // Just-intonation pentatonic scale + octave shimmer
  const ratios = [1.0, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2.0];
  return ratios.map((r) => root * r);
}

/**
 * Physical-modeled Tibetan Singing Bowl strike:
 *   - Authentic inharmonic bronze partials: 1.0, 2.756, 5.404, 8.933
 *   - Paired micro-detuned beating oscillators (±0.4–1.3 Hz natural acoustic shimmer)
 *   - Soft bandpass-filtered felt-mallet strike transient
 *   - Stereo panning into dry + 6s Cathedral Reverb + Shimmer Delay
 */
function triggerPhysicalSingingBowl(
  ctx: BaseAudioContext,
  dryDest: AudioNode,
  wetDest: AudioNode,
  shimmerDest: AudioNode,
  fundamentalHz: number,
  strikeTime: number,
  pan: number,
  rand: () => number
): AudioScheduledSourceNode[] {
  const nodes: AudioScheduledSourceNode[] = [];
  const bowlBus = ctx.createGain();
  const decaySec = 13.5 + rand() * 4.0;
  const velocity = 0.16 + rand() * 0.1;

  bowlBus.gain.setValueAtTime(0.0001, strikeTime);
  bowlBus.gain.linearRampToValueAtTime(velocity, strikeTime + 0.055);
  bowlBus.gain.exponentialRampToValueAtTime(0.0001, strikeTime + decaySec);

  let routed: AudioNode = bowlBus;
  if (typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(pan, strikeTime);
    bowlBus.connect(panner);
    routed = panner;
  }

  routed.connect(dryDest);
  const wetGain = ctx.createGain();
  wetGain.gain.setValueAtTime(0.88, strikeTime);
  routed.connect(wetGain);
  wetGain.connect(wetDest);

  const shimGain = ctx.createGain();
  shimGain.gain.setValueAtTime(0.32, strikeTime);
  routed.connect(shimGain);
  shimGain.connect(shimmerDest);

  // 1. Soft bandpass-filtered felt-mallet strike transient
  const malletSrc = ctx.createBufferSource();
  malletSrc.buffer = getMalletTransientBuffer(ctx);
  const malletBp = ctx.createBiquadFilter();
  malletBp.type = 'bandpass';
  malletBp.frequency.setValueAtTime(Math.min(2800, fundamentalHz * 1.9), strikeTime);
  malletBp.Q.setValueAtTime(2.4, strikeTime);
  const malletGain = ctx.createGain();
  malletGain.gain.setValueAtTime(0.42, strikeTime);
  malletSrc.connect(malletBp);
  malletBp.connect(malletGain);
  malletGain.connect(bowlBus);
  malletSrc.start(strikeTime);
  nodes.push(malletSrc);

  // 2. Authentic bronze bowl partials (1.0, 2.756, 5.404, 8.933) with micro-detuned beating pairs
  const beat1 = 0.45 + rand() * 0.45; // ±0.45–0.90 Hz fundamental shimmer
  const beat2 = 0.75 + rand() * 0.55; // ±0.75–1.30 Hz rim overtone shimmer
  const partials = [
    { ratio: 1.0, detune: 0, gain: 0.56, dur: decaySec },
    { ratio: 1.0, detune: beat1, gain: 0.28, dur: decaySec * 0.94 },
    { ratio: 2.756, detune: -beat2 * 0.5, gain: 0.16, dur: decaySec * 0.72 },
    { ratio: 2.756, detune: beat2 * 0.5, gain: 0.12, dur: decaySec * 0.68 },
    { ratio: 5.404, detune: 0.9, gain: 0.055, dur: decaySec * 0.44 },
    { ratio: 8.933, detune: -1.1, gain: 0.022, dur: decaySec * 0.24 },
  ];

  for (const part of partials) {
    const f = fundamentalHz * part.ratio + part.detune;
    if (f >= ctx.sampleRate * 0.42) continue;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, strikeTime);

    const pGain = ctx.createGain();
    pGain.gain.setValueAtTime(0.0001, strikeTime);
    pGain.gain.linearRampToValueAtTime(part.gain, strikeTime + 0.035);
    pGain.gain.exponentialRampToValueAtTime(0.0001, strikeTime + part.dur);

    osc.connect(pGain);
    pGain.connect(bowlBus);
    osc.start(strikeTime);
    osc.stop(strikeTime + part.dur + 0.08);
    nodes.push(osc);
  }

  return nodes;
}

/** Soft crystalline shimmer chime or wooden wind-chime note blooming into Cathedral Reverb. */
function triggerAmbientChime(
  ctx: BaseAudioContext,
  dryDest: AudioNode,
  wetDest: AudioNode,
  shimmerDest: AudioNode,
  hz: number,
  strikeTime: number,
  pan: number,
  woody: boolean
): AudioScheduledSourceNode[] {
  const nodes: AudioScheduledSourceNode[] = [];
  const dur = woody ? 3.2 : 6.8;
  const amp = woody ? 0.08 : 0.065;

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, strikeTime);
  g.gain.linearRampToValueAtTime(amp, strikeTime + (woody ? 0.015 : 0.08));
  g.gain.exponentialRampToValueAtTime(0.0001, strikeTime + dur);

  let out: AudioNode = g;
  if (typeof ctx.createStereoPanner === 'function') {
    const p = ctx.createStereoPanner();
    p.pan.setValueAtTime(pan, strikeTime);
    g.connect(p);
    out = p;
  }

  out.connect(dryDest);
  out.connect(wetDest);
  out.connect(shimmerDest);

  const ratios = woody ? [1.0, 2.58] : [1.0, 2.0, 3.0];
  ratios.forEach((r, idx) => {
    const f = hz * r;
    if (f >= ctx.sampleRate * 0.42) return;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, strikeTime);
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(idx === 0 ? 0.72 : idx === 1 ? 0.22 : 0.08, strikeTime);
    osc.connect(pg);
    pg.connect(g);
    osc.start(strikeTime);
    osc.stop(strikeTime + dur + 0.05);
    nodes.push(osc);
  });

  return nodes;
}

interface AmbientPlaybackPosition {
  activeUrl: string | null;
  movementIndex: number;
  movementOffsetSec: number;
  durationSec: number;
  readyState: number;
  paused: boolean;
}

interface AmbientSceneHandle {
  outputGain: GainNode;
  stop: () => void;
  jumpToTrack?: (index: number) => void;
  getActiveTrackIndex?: () => number;
  getPlaybackPosition?: () => AmbientPlaybackPosition;
}

/**
 * Studio-Grade Unified 8-Scene Procedural Soundscape Builder.
 * Routes dry bed + generous Cathedral Reverb & Shimmer Delay sends identically
 * in both realtime AudioContext (with 1.5s hot-swap) and OfflineAudioContext (44.1 kHz MP3).
 */
function buildProceduralSceneRig(
  ctx: BaseAudioContext,
  kind: ProceduralSceneKind,
  destination: AudioNode,
  fxBus: MasterAmbienceBus,
  carrierHz: number,
  startTime: number,
  options: { offlineDurationSec?: number; fadeInSec?: number } = {}
): AmbientSceneHandle {
  const outputGain = ctx.createGain();
  const fadeIn = options.fadeInSec ?? 0.05;
  if (fadeIn > 0.01) {
    outputGain.gain.setValueAtTime(0.0001, startTime);
    outputGain.gain.linearRampToValueAtTime(1.0, startTime + fadeIn);
  } else {
    outputGain.gain.setValueAtTime(1.0, startTime);
  }
  outputGain.connect(destination);

  // Per-scene FX send taps (so fading out outputGain cleanly fades out reverb/shimmer sends on hot-swap!)
  const sceneWetSend = ctx.createGain();
  sceneWetSend.gain.setValueAtTime(0.35, startTime);
  sceneWetSend.connect(fxBus.wetSend);

  const sceneShimmerSend = ctx.createGain();
  sceneShimmerSend.gain.setValueAtTime(0.25, startTime);
  sceneShimmerSend.connect(fxBus.shimmerSend);

  const scheduled: AudioScheduledSourceNode[] = [];
  const timers: number[] = [];

  const cleanup = () => {
    for (const id of timers) window.clearInterval(id);
    for (const node of scheduled) {
      try {
        node.stop();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    for (const n of [outputGain, sceneWetSend, sceneShimmerSend]) {
      try {
        n.disconnect();
      } catch {
        // ignore
      }
    }
  };

  if (kind === 'none') {
    return { outputGain, stop: cleanup };
  }

  if (kind === 'pink') {
    const src = ctx.createBufferSource();
    src.buffer = createProceduralNoiseBuffer(ctx, 'pink', 24, 101);
    src.loop = true;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(2300, startTime);
    src.connect(lpf);
    lpf.connect(outputGain);
    lpf.connect(sceneWetSend);
    sceneWetSend.gain.setValueAtTime(0.18, startTime);
    src.start(startTime);
    scheduled.push(src);
    return { outputGain, stop: cleanup };
  }

  if (kind === 'brown') {
    const src = ctx.createBufferSource();
    src.buffer = createProceduralNoiseBuffer(ctx, 'brown', 24, 202);
    src.loop = true;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(340, startTime);
    src.connect(lpf);
    lpf.connect(outputGain);
    src.start(startTime);
    scheduled.push(src);
    return { outputGain, stop: cleanup };
  }

  // 1. Night Ocean Surf: Independent L/R wave arrival timing (non-metronomic 6–13s periods),
  //    deep sub-bass wave rumble, rolling mid-band wash, and delicate receding foam fizz.
  if (kind === 'ocean') {
    sceneWetSend.gain.setValueAtTime(0.28, startTime);
    const brownSrc = ctx.createBufferSource();
    brownSrc.buffer = createProceduralNoiseBuffer(ctx, 'brown', 28, 303);
    brownSrc.loop = true;

    // Deep sub-bass ocean foundation
    const subLp = ctx.createBiquadFilter();
    subLp.type = 'lowpass';
    subLp.frequency.setValueAtTime(98, startTime);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.62, startTime);
    brownSrc.connect(subLp);
    subLp.connect(subGain);
    subGain.connect(outputGain);

    // Independent Left & Right rolling surf channels with incommensurate 6–13s swell periods
    const foamSrc = ctx.createBufferSource();
    foamSrc.buffer = createProceduralNoiseBuffer(ctx, 'pink', 24, 304);
    foamSrc.loop = true;

    const sideConfigs = [
      { pan: -0.78, p1: 8.3, p2: 12.1, foamDelay: 0.35 },
      { pan: 0.78, p1: 9.7, p2: 13.4, foamDelay: 0.55 },
    ];

    for (const side of sideConfigs) {
      const midLp = ctx.createBiquadFilter();
      midLp.type = 'lowpass';
      midLp.frequency.setValueAtTime(380, startTime);
      midLp.Q.setValueAtTime(0.7, startTime);

      const midGain = ctx.createGain();
      midGain.gain.setValueAtTime(0.42, startTime);

      const lfoA = ctx.createOscillator();
      lfoA.type = 'sine';
      lfoA.frequency.setValueAtTime(1 / side.p1, startTime);
      const lfoB = ctx.createOscillator();
      lfoB.type = 'sine';
      lfoB.frequency.setValueAtTime(1 / side.p2, startTime);

      const fDepthA = ctx.createGain();
      fDepthA.gain.setValueAtTime(240, startTime);
      const fDepthB = ctx.createGain();
      fDepthB.gain.setValueAtTime(175, startTime);
      lfoA.connect(fDepthA);
      lfoB.connect(fDepthB);
      fDepthA.connect(midLp.frequency);
      fDepthB.connect(midLp.frequency);

      const gDepthA = ctx.createGain();
      gDepthA.gain.setValueAtTime(0.22, startTime);
      const gDepthB = ctx.createGain();
      gDepthB.gain.setValueAtTime(0.14, startTime);
      lfoA.connect(gDepthA);
      lfoB.connect(gDepthB);
      gDepthA.connect(midGain.gain);
      gDepthB.connect(midGain.gain);

      // Delicate receding foam fizz riding slightly after each wave crest
      const foamBp = ctx.createBiquadFilter();
      foamBp.type = 'bandpass';
      foamBp.frequency.setValueAtTime(2450, startTime);
      foamBp.Q.setValueAtTime(0.75, startTime);

      const foamGain = ctx.createGain();
      foamGain.gain.setValueAtTime(0.08, startTime);
      const foamMod = ctx.createGain();
      foamMod.gain.setValueAtTime(0.075, startTime);
      lfoA.connect(foamMod);
      foamMod.connect(foamGain.gain);

      const panner =
        typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.setValueAtTime(side.pan, startTime);
        midGain.connect(panner);
        foamGain.connect(panner);
        panner.connect(outputGain);
        panner.connect(sceneWetSend);
      } else {
        midGain.connect(outputGain);
        foamGain.connect(outputGain);
      }

      brownSrc.connect(midLp);
      midLp.connect(midGain);
      foamSrc.connect(foamBp);
      foamBp.connect(foamGain);

      lfoA.start(startTime);
      lfoB.start(startTime);
      scheduled.push(lfoA, lfoB);
    }

    brownSrc.start(startTime);
    foamSrc.start(startTime);
    scheduled.push(brownSrc, foamSrc);
    return { outputGain, stop: cleanup };
  }

  // 2. Forest Rain & Canopy: rich stereo rain bed + randomized stereo water droplets +
  //    slow sweeping wind through leaves + subtle distant warm earth rumble.
  if (kind === 'rain') {
    sceneWetSend.gain.setValueAtTime(0.32, startTime);
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = createProceduralNoiseBuffer(ctx, 'pink', 26, 401);
    rainSrc.loop = true;

    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.setValueAtTime(260, startTime);
    const rainLp = ctx.createBiquadFilter();
    rainLp.type = 'lowpass';
    rainLp.frequency.setValueAtTime(3400, startTime);
    const rainGain = ctx.createGain();
    rainGain.gain.setValueAtTime(0.58, startTime);

    rainSrc.connect(rainHp);
    rainHp.connect(rainLp);
    rainLp.connect(rainGain);
    rainGain.connect(outputGain);
    rainGain.connect(sceneWetSend);

    // Sweeping wind through forest canopy
    const windBp = ctx.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.frequency.setValueAtTime(780, startTime);
    windBp.Q.setValueAtTime(1.5, startTime);
    const windGain = ctx.createGain();
    windGain.gain.setValueAtTime(0.28, startTime);

    const windLfo = ctx.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.setValueAtTime(1 / 16.2, startTime);
    const windFDepth = ctx.createGain();
    windFDepth.gain.setValueAtTime(420, startTime);
    const windGDepth = ctx.createGain();
    windGDepth.gain.setValueAtTime(0.16, startTime);
    windLfo.connect(windFDepth);
    windFDepth.connect(windBp.frequency);
    windLfo.connect(windGDepth);
    windGDepth.connect(windGain.gain);

    rainSrc.connect(windBp);
    windBp.connect(windGain);
    windGain.connect(outputGain);
    windGain.connect(sceneWetSend);

    // Distant warm earth rumble
    const earthSrc = ctx.createBufferSource();
    earthSrc.buffer = createProceduralNoiseBuffer(ctx, 'brown', 26, 402);
    earthSrc.loop = true;
    const earthLp = ctx.createBiquadFilter();
    earthLp.type = 'lowpass';
    earthLp.frequency.setValueAtTime(115, startTime);
    const earthGain = ctx.createGain();
    earthGain.gain.setValueAtTime(0.32, startTime);
    earthSrc.connect(earthLp);
    earthLp.connect(earthGain);
    earthGain.connect(outputGain);

    // Randomized stereo water droplet clusters
    const dropSrc = ctx.createBufferSource();
    dropSrc.buffer = createOrganicTextureBuffer(ctx, 'droplets', 32);
    dropSrc.loop = true;
    const dropBp = ctx.createBiquadFilter();
    dropBp.type = 'bandpass';
    dropBp.frequency.setValueAtTime(1950, startTime);
    dropBp.Q.setValueAtTime(0.9, startTime);
    const dropGain = ctx.createGain();
    dropGain.gain.setValueAtTime(0.46, startTime);
    dropSrc.connect(dropBp);
    dropBp.connect(dropGain);
    dropGain.connect(outputGain);
    dropGain.connect(sceneWetSend);

    rainSrc.start(startTime);
    earthSrc.start(startTime);
    dropSrc.start(startTime);
    windLfo.start(startTime);
    scheduled.push(rainSrc, earthSrc, dropSrc, windLfo);
    return { outputGain, stop: cleanup };
  }

  // 3. Tibetan Singing Bowls (Physical Modeling): authentic bronze partials + beating pairs +
  //    felt-mallet transient + session-tuned pentatonic scale swimming in 6s Cathedral Reverb + warm sub-drone.
  if (kind === 'bowls') {
    sceneWetSend.gain.setValueAtTime(0.92, startTime);
    sceneShimmerSend.gain.setValueAtTime(0.45, startTime);

    const scale = buildHarmonicPentatonicScale(carrierHz);
    const subRoot = scale[0] * 0.5;

    // Subtle continuous warm temple sub-drone bed
    const droneOsc1 = ctx.createOscillator();
    droneOsc1.type = 'sine';
    droneOsc1.frequency.setValueAtTime(subRoot, startTime);
    const droneOsc2 = ctx.createOscillator();
    droneOsc2.type = 'sine';
    droneOsc2.frequency.setValueAtTime(subRoot * 1.5, startTime); // warm fifth
    const droneLp = ctx.createBiquadFilter();
    droneLp.type = 'lowpass';
    droneLp.frequency.setValueAtTime(280, startTime);
    const droneGain = ctx.createGain();
    droneGain.gain.setValueAtTime(0.14, startTime);

    droneOsc1.connect(droneLp);
    droneOsc2.connect(droneLp);
    droneLp.connect(droneGain);
    droneGain.connect(outputGain);
    droneGain.connect(sceneWetSend);
    droneOsc1.start(startTime);
    droneOsc2.start(startTime);
    scheduled.push(droneOsc1, droneOsc2);

    const rand = makePrng(55591);
    let lastPitchIdx = -1;
    const pickNextPitch = () => {
      let idx = Math.floor(rand() * scale.length);
      if (idx === lastPitchIdx) idx = (idx + 1 + Math.floor(rand() * (scale.length - 1))) % scale.length;
      lastPitchIdx = idx;
      return scale[idx];
    };

    if (options.offlineDurationSec) {
      let t = startTime + 0.7;
      const end = startTime + options.offlineDurationSec - 5;
      while (t < end) {
        const pitch = pickNextPitch();
        const pan = (rand() - 0.5) * 1.25;
        scheduled.push(
          ...triggerPhysicalSingingBowl(ctx, outputGain, sceneWetSend, sceneShimmerSend, pitch, t, pan, rand)
        );
        // Occasional gentle harmonic answer bowl 3–5s later
        if (rand() > 0.58 && t + 4.5 < end) {
          const answerPitch = scale[(lastPitchIdx + 2) % scale.length];
          scheduled.push(
            ...triggerPhysicalSingingBowl(
              ctx,
              outputGain,
              sceneWetSend,
              sceneShimmerSend,
              answerPitch,
              t + 3.2 + rand() * 2.2,
              -pan * 0.8,
              rand
            )
          );
        }
        t += 10.5 + rand() * 7.5;
      }
    } else {
      let nextStrikeTime = startTime + 0.45;
      const fireNext = () => {
        const now = ctx.currentTime;
        if (now + 0.5 >= nextStrikeTime) {
          const strikeAt = Math.max(now + 0.05, nextStrikeTime);
          const pitch = pickNextPitch();
          const pan = (rand() - 0.5) * 1.25;
          triggerPhysicalSingingBowl(ctx, outputGain, sceneWetSend, sceneShimmerSend, pitch, strikeAt, pan, rand);
          if (rand() > 0.58) {
            const answerPitch = scale[(lastPitchIdx + 2) % scale.length];
            triggerPhysicalSingingBowl(
              ctx,
              outputGain,
              sceneWetSend,
              sceneShimmerSend,
              answerPitch,
              strikeAt + 3.4 + rand() * 2.2,
              -pan * 0.8,
              rand
            );
          }
          nextStrikeTime = strikeAt + 10.5 + rand() * 7.5;
        }
      };
      fireNext();
      timers.push(window.setInterval(fireNext, 450));
    }

    return { outputGain, stop: cleanup };
  }

  // 4. Deep Space Cathedral: multi-voice detuned stereo string/choir pads morphing slowly through
  //    non-repeating suspended chords (sus2 / maj9 / add11) via dual cascaded 24 dB resonant LPFs
  //    + deep sub swells + occasional crystalline high-octave shimmer chimes.
  if (kind === 'space') {
    sceneWetSend.gain.setValueAtTime(0.85, startTime);
    sceneShimmerSend.gain.setValueAtTime(0.55, startTime);

    // Dual cascaded 12 dB -> 24 dB resonant low-pass filter stage
    const lpf1 = ctx.createBiquadFilter();
    lpf1.type = 'lowpass';
    lpf1.frequency.setValueAtTime(640, startTime);
    lpf1.Q.setValueAtTime(1.4, startTime);

    const lpf2 = ctx.createBiquadFilter();
    lpf2.type = 'lowpass';
    lpf2.frequency.setValueAtTime(680, startTime);
    lpf2.Q.setValueAtTime(1.2, startTime);

    const sweepLfo1 = ctx.createOscillator();
    sweepLfo1.type = 'sine';
    sweepLfo1.frequency.setValueAtTime(1 / 23.7, startTime);
    const sweepDepth1 = ctx.createGain();
    sweepDepth1.gain.setValueAtTime(380, startTime);
    sweepLfo1.connect(sweepDepth1);
    sweepDepth1.connect(lpf1.frequency);

    const sweepLfo2 = ctx.createOscillator();
    sweepLfo2.type = 'sine';
    sweepLfo2.frequency.setValueAtTime(1 / 31.3, startTime);
    const sweepDepth2 = ctx.createGain();
    sweepDepth2.gain.setValueAtTime(340, startTime);
    sweepLfo2.connect(sweepDepth2);
    sweepDepth2.connect(lpf2.frequency);

    lpf1.connect(lpf2);
    lpf2.connect(outputGain);
    lpf2.connect(sceneWetSend);
    lpf2.connect(sceneShimmerSend);
    sweepLfo1.start(startTime);
    sweepLfo2.start(startTime);
    scheduled.push(sweepLfo1, sweepLfo2);

    // Tune root gently near C2..G2 aligned with session carrier
    let rootHz = carrierHz < 20 ? 65.41 : carrierHz;
    while (rootHz > 98) rootHz *= 0.5;
    while (rootHz < 52) rootHz *= 2.0;

    // Deep sub swell foundation
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(rootHz, startTime);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.24, startTime);
    const subLfo = ctx.createOscillator();
    subLfo.type = 'sine';
    subLfo.frequency.setValueAtTime(1 / 19.4, startTime);
    const subLfoAmp = ctx.createGain();
    subLfoAmp.gain.setValueAtTime(0.1, startTime);
    subLfo.connect(subLfoAmp);
    subLfoAmp.connect(subGain.gain);
    subOsc.connect(subGain);
    subGain.connect(outputGain);
    subOsc.start(startTime);
    subLfo.start(startTime);
    scheduled.push(subOsc, subLfo);

    // 4-voice morphing stereo pad choir: suspended chords (sus2, maj9, add11, sus4)
    const chords: number[][] = [
      [1.0, 1.5, 2.0, 2.25, 3.0],       // sus2
      [1.0, 1.25, 1.5, 1.875, 2.25],    // maj9
      [1.0, 1.333, 1.5, 2.0, 2.5],      // add11
      [1.0, 1.333, 1.5, 1.875, 2.667],  // ethereal sus4/maj7
    ];

    const voiceOscs: Array<{ left: OscillatorNode; right: OscillatorNode }> = [];
    const pans = [-0.75, -0.35, 0.0, 0.35, 0.75];

    for (let v = 0; v < 5; v++) {
      const freq0 = rootHz * chords[0][v];
      const oscL = ctx.createOscillator();
      oscL.type = v < 2 ? 'sawtooth' : 'triangle';
      oscL.frequency.setValueAtTime(freq0 * 0.997, startTime);

      const oscR = ctx.createOscillator();
      oscR.type = v < 2 ? 'sawtooth' : 'triangle';
      oscR.frequency.setValueAtTime(freq0 * 1.003, startTime);

      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(v < 2 ? 0.055 : 0.048, startTime);
      oscL.connect(vGain);
      oscR.connect(vGain);

      if (typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.setValueAtTime(pans[v], startTime);
        vGain.connect(p);
        p.connect(lpf1);
      } else {
        vGain.connect(lpf1);
      }

      oscL.start(startTime);
      oscR.start(startTime);
      scheduled.push(oscL, oscR);
      voiceOscs.push({ left: oscL, right: oscR });
    }

    const rand = makePrng(66421);
    const chimeNotes = [4.0, 4.5, 5.0, 6.0, 7.5, 8.0].map((r) => rootHz * r);

    if (options.offlineDurationSec) {
      // Morph chords slowly every 18–26s across the entire offline render + occasional shimmer chimes
      let t = startTime + 18;
      let chordIdx = 0;
      while (t < startTime + options.offlineDurationSec - 6) {
        chordIdx = (chordIdx + 1 + Math.floor(rand() * (chords.length - 1))) % chords.length;
        const chord = chords[chordIdx];
        voiceOscs.forEach((vo, v) => {
          const target = rootHz * chord[v];
          vo.left.frequency.linearRampToValueAtTime(target * 0.997, t + 6.5);
          vo.right.frequency.linearRampToValueAtTime(target * 1.003, t + 6.5);
        });
        const chimeHz = chimeNotes[Math.floor(rand() * chimeNotes.length)];
        scheduled.push(
          ...triggerAmbientChime(
            ctx,
            outputGain,
            sceneWetSend,
            sceneShimmerSend,
            chimeHz,
            t + 2 + rand() * 4,
            (rand() - 0.5) * 1.3,
            false
          )
        );
        t += 19 + rand() * 9;
      }
    } else {
      let nextChordAt = startTime + 16;
      let nextChimeAt = startTime + 7;
      let chordIdx = 0;
      timers.push(
        window.setInterval(() => {
          const now = ctx.currentTime;
          if (now >= nextChordAt) {
            chordIdx = (chordIdx + 1 + Math.floor(rand() * (chords.length - 1))) % chords.length;
            const chord = chords[chordIdx];
            voiceOscs.forEach((vo, v) => {
              const target = rootHz * chord[v];
              vo.left.frequency.setTargetAtTime(target * 0.997, now, 2.4);
              vo.right.frequency.setTargetAtTime(target * 1.003, now, 2.4);
            });
            nextChordAt = now + 18 + rand() * 9;
          }
          if (now >= nextChimeAt) {
            const chimeHz = chimeNotes[Math.floor(rand() * chimeNotes.length)];
            triggerAmbientChime(
              ctx,
              outputGain,
              sceneWetSend,
              sceneShimmerSend,
              chimeHz,
              now + 0.08,
              (rand() - 0.5) * 1.3,
              false
            );
            nextChimeAt = now + 11 + rand() * 9;
          }
        }, 600)
      );
    }

    return { outputGain, stop: cleanup };
  }

  // 5. Mountain Creek & Breeze: 3 sparkling bubbling stream voices + stereo alpine breeze +
  //    occasional soft wooden wind-chime harmonics blooming in Cathedral Reverb.
  if (kind === 'creek') {
    sceneWetSend.gain.setValueAtTime(0.45, startTime);
    sceneShimmerSend.gain.setValueAtTime(0.28, startTime);

    const streamSrc = ctx.createBufferSource();
    streamSrc.buffer = createProceduralNoiseBuffer(ctx, 'pink', 26, 601);
    streamSrc.loop = true;

    const bands = [
      { base: 980, q: 2.5, rate: 0.43, depth: 320, pan: -0.62, gain: 0.42 },
      { base: 1850, q: 3.1, rate: 0.67, depth: 480, pan: 0.0, gain: 0.34 },
      { base: 2750, q: 3.4, rate: 0.91, depth: 560, pan: 0.62, gain: 0.24 },
    ];

    for (const b of bands) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(b.base, startTime);
      bp.Q.setValueAtTime(b.q, startTime);
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(b.rate, startTime);
      const d = ctx.createGain();
      d.gain.setValueAtTime(b.depth, startTime);
      lfo.connect(d);
      d.connect(bp.frequency);

      const g = ctx.createGain();
      g.gain.setValueAtTime(b.gain, startTime);
      streamSrc.connect(bp);
      bp.connect(g);

      if (b.pan !== 0 && typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.setValueAtTime(b.pan, startTime);
        g.connect(p);
        p.connect(outputGain);
        p.connect(sceneWetSend);
      } else {
        g.connect(outputGain);
        g.connect(sceneWetSend);
      }

      lfo.start(startTime);
      scheduled.push(lfo);
    }

    // Alpine breeze bed
    const breezeSrc = ctx.createBufferSource();
    breezeSrc.buffer = createProceduralNoiseBuffer(ctx, 'brown', 26, 602);
    breezeSrc.loop = true;
    const breezeLp = ctx.createBiquadFilter();
    breezeLp.type = 'lowpass';
    breezeLp.frequency.setValueAtTime(420, startTime);
    const breezeGain = ctx.createGain();
    breezeGain.gain.setValueAtTime(0.32, startTime);
    const breezeLfo = ctx.createOscillator();
    breezeLfo.type = 'sine';
    breezeLfo.frequency.setValueAtTime(1 / 13.7, startTime);
    const breezeDepth = ctx.createGain();
    breezeDepth.gain.setValueAtTime(0.14, startTime);
    breezeLfo.connect(breezeDepth);
    breezeDepth.connect(breezeGain.gain);

    breezeSrc.connect(breezeLp);
    breezeLp.connect(breezeGain);
    breezeGain.connect(outputGain);

    streamSrc.start(startTime);
    breezeSrc.start(startTime);
    breezeLfo.start(startTime);
    scheduled.push(streamSrc, breezeSrc, breezeLfo);

    // Occasional soft wooden/bamboo wind-chime harmonics in Cathedral Reverb
    const chimeScale = buildHarmonicPentatonicScale(carrierHz).map((f) => f * 2.0);
    const rand = makePrng(6161);
    if (options.offlineDurationSec) {
      let t = startTime + 6;
      while (t < startTime + options.offlineDurationSec - 4) {
        const note = chimeScale[Math.floor(rand() * chimeScale.length)];
        scheduled.push(
          ...triggerAmbientChime(
            ctx,
            outputGain,
            sceneWetSend,
            sceneShimmerSend,
            note,
            t,
            (rand() - 0.5) * 1.2,
            true
          )
        );
        t += 9 + rand() * 10;
      }
    } else {
      let nextWoodAt = startTime + 5.5;
      timers.push(
        window.setInterval(() => {
          const now = ctx.currentTime;
          if (now >= nextWoodAt) {
            const note = chimeScale[Math.floor(rand() * chimeScale.length)];
            triggerAmbientChime(
              ctx,
              outputGain,
              sceneWetSend,
              sceneShimmerSend,
              note,
              now + 0.05,
              (rand() - 0.5) * 1.2,
              true
            );
            nextWoodAt = now + 9 + rand() * 10;
          }
        }, 500)
      );
    }

    return { outputGain, stop: cleanup };
  }

  // 6. Warm Fireside Hearth: deep cabin amber warmth + organic crackle/pop clusters
  sceneWetSend.gain.setValueAtTime(0.22, startTime);
  const rumbleSrc = ctx.createBufferSource();
  rumbleSrc.buffer = createProceduralNoiseBuffer(ctx, 'brown', 26, 701);
  rumbleSrc.loop = true;

  const rumbleLp = ctx.createBiquadFilter();
  rumbleLp.type = 'lowpass';
  rumbleLp.frequency.setValueAtTime(155, startTime);
  const rumbleGain = ctx.createGain();
  rumbleGain.gain.setValueAtTime(0.84, startTime);

  const flicker1 = ctx.createOscillator();
  flicker1.type = 'sine';
  flicker1.frequency.setValueAtTime(0.27, startTime);
  const f1Amp = ctx.createGain();
  f1Amp.gain.setValueAtTime(0.12, startTime);
  flicker1.connect(f1Amp);
  f1Amp.connect(rumbleGain.gain);

  const flicker2 = ctx.createOscillator();
  flicker2.type = 'sine';
  flicker2.frequency.setValueAtTime(0.61, startTime);
  const f2Amp = ctx.createGain();
  f2Amp.gain.setValueAtTime(0.06, startTime);
  flicker2.connect(f2Amp);
  f2Amp.connect(rumbleGain.gain);

  rumbleSrc.connect(rumbleLp);
  rumbleLp.connect(rumbleGain);
  rumbleGain.connect(outputGain);

  const crackleSrc = ctx.createBufferSource();
  crackleSrc.buffer = createOrganicTextureBuffer(ctx, 'crackle', 32);
  crackleSrc.loop = true;
  const crackleBp = ctx.createBiquadFilter();
  crackleBp.type = 'bandpass';
  crackleBp.frequency.setValueAtTime(2200, startTime);
  crackleBp.Q.setValueAtTime(0.75, startTime);
  const crackleGain = ctx.createGain();
  crackleGain.gain.setValueAtTime(0.48, startTime);

  crackleSrc.connect(crackleBp);
  crackleBp.connect(crackleGain);
  crackleGain.connect(outputGain);
  crackleGain.connect(sceneWetSend);

  rumbleSrc.start(startTime);
  crackleSrc.start(startTime);
  flicker1.start(startTime);
  flicker2.start(startTime);
  scheduled.push(rumbleSrc, crackleSrc, flicker1, flicker2);
  return { outputGain, stop: cleanup };
}

interface VoiceRig {
  oscillators: OscillatorNode[];
  ratios: number[];
  detuneOffsets: number[];
  outputGain: GainNode;
}

let cachedAnalogWarmthCurve: Float32Array<ArrayBuffer> | null = null;

function getAnalogWarmthCurve(): Float32Array<ArrayBuffer> {
  if (cachedAnalogWarmthCurve) return cachedAnalogWarmthCurve;
  const n = 513;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // Gentle even-harmonic tube/tape warmth (soft 2nd harmonic sheen + subtle cubic cushion)
    curve[i] = Math.max(-1, Math.min(1, (x + 0.085 * x * x - 0.04 * x * x * x) / 1.085));
  }
  cachedAnalogWarmthCurve = curve;
  return curve;
}

export function resolveEffectiveCarrierHz(rawHz: number, config: Pick<SessionConfig, 'trackId' | 'keyLockHarmonics'>): number {
  const audible = rawHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : rawHz;
  if (!config.keyLockHarmonics) return audible;
  const suite = PREBUILT_SESSIONS.find((s) => s.id === config.trackId);
  return computeKeyLockAlignment(audible, suite?.musicalKey ?? null).alignedHz;
}

function buildResonantVoice(
  ctx: BaseAudioContext,
  baseHz: number,
  voicing: VoicingMode,
  destination: AudioNode,
  startTime: number,
  pan = 0,
  keyLock = false
): VoiceRig {
  const outputGain = ctx.createGain();
  outputGain.gain.setValueAtTime(1.0, startTime);

  let tailNode: AudioNode = outputGain;

  if (keyLock && typeof ctx.createWaveShaper === 'function') {
    const warmth = ctx.createWaveShaper();
    warmth.curve = getAnalogWarmthCurve();
    warmth.oversample = '2x';
    tailNode.connect(warmth);
    tailNode = warmth;
  }

  if (voicing !== 'pure' || keyLock) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(
      voicing === 'harmonic'
        ? Math.max(900, baseHz * 3.2)
        : voicing === 'sub-octave'
          ? Math.max(650, baseHz * 2.2)
          : Math.max(1200, baseHz * 3.8),
      startTime
    );
    filter.Q.setValueAtTime(0.65, startTime);
    tailNode.connect(filter);
    tailNode = filter;
  }

  if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(pan, startTime);
    tailNode.connect(panner);
    panner.connect(destination);
  } else {
    tailNode.connect(destination);
  }

  const partials: Array<{ ratio: number; gain: number; detuneHz: number }> =
    voicing === 'pure'
      ? [{ ratio: 1.0, gain: 0.72, detuneHz: 0 }]
      : voicing === 'harmonic'
        ? [
            { ratio: 1.0, gain: 0.56, detuneHz: 0 },
            { ratio: 1.0, gain: 0.16, detuneHz: pan < 0 ? -0.18 : 0.18 },
            { ratio: 2.0, gain: 0.11, detuneHz: 0.12 },
            { ratio: 3.0, gain: 0.04, detuneHz: -0.15 },
          ]
        : [
            { ratio: 1.0, gain: 0.48, detuneHz: 0 },
            { ratio: 0.5, gain: 0.34, detuneHz: 0 },
            { ratio: 2.0, gain: 0.08, detuneHz: 0.1 },
          ];

  if (keyLock) {
    // Ultra-slow ±0.08 Hz organic analog drift + consonant just-intonation Perfect 5th (3:2) & Sub-Octave warmth
    partials.push({ ratio: 1.0, gain: 0.11, detuneHz: pan < 0 ? -0.08 : 0.08 });
    partials.push({ ratio: 1.5, gain: 0.065, detuneHz: 0.08 });
    if (voicing !== 'sub-octave' && baseHz >= 110) {
      partials.push({ ratio: 0.5, gain: 0.095, detuneHz: -0.08 });
    }
  }

  const oscillators: OscillatorNode[] = [];
  const ratios: number[] = [];
  const detuneOffsets: number[] = [];

  for (const p of partials) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const freq = Math.max(20, Math.min(ctx.sampleRate * 0.42, baseHz * p.ratio + p.detuneHz));
    osc.frequency.setValueAtTime(freq, startTime);

    const g = ctx.createGain();
    g.gain.setValueAtTime(p.gain, startTime);
    osc.connect(g);
    g.connect(outputGain);
    osc.start(startTime);

    oscillators.push(osc);
    ratios.push(p.ratio);
    detuneOffsets.push(p.detuneHz);
  }

  return { oscillators, ratios, detuneOffsets, outputGain };
}

export class ResonantAudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(128));
  private timeBins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(1024));
  private ambientFreqBins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(512));
  private ambientAnalyser: AnalyserNode | null = null;
  private trackedMusicHz = 0;
  private trackedMusicConfidence = 0;
  private trackedMusicEnergy = 0;
  private tapFxBus: MasterAmbienceBus | null = null;
  private lastBowlTapMs = 0;
  private errorHandler: ((msg: string) => void) | null = null;
  private startSeq = 0;

  private masterGain: GainNode | null = null;
  private fxBus: MasterAmbienceBus | null = null;
  private carrierGain: GainNode | null = null;
  private carrierReverbSend: GainNode | null = null;
  private carrierOrbitTap: GainNode | null = null;
  private entrainmentGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private ambientInputNode: GainNode | null = null;
  private orbitInputNode: GainNode | null = null;
  private orbitPanner: PannerNode | null = null;
  private orbitWetGain: GainNode | null = null;
  private orbitDryGain: GainNode | null = null;
  private orbitAngleRad = 0;

  private isoLfo: OscillatorNode | null = null;
  private leftVoice: VoiceRig | null = null;
  private rightVoice: VoiceRig | null = null;
  private toneLayerVoices: Array<{
    id: string;
    hz: number;
    level: number;
    gain: GainNode;
    voice: VoiceRig;
  }> = [];
  private activeAmbientHandle: AmbientSceneHandle | null = null;
  private secondaryHandles = new Map<
    string,
    { sceneId: string; handle: AmbientSceneHandle; layerGain: GainNode }
  >();
  private lastBreathPhaseIdx = -1;

  private activeConfig: SessionConfig | null = null;
  private localClips: LocalTrackClip[] = [];
  private stitchCrossfadeSec = 12;
  private stitchedLocalTrack: LoadedLocalTrack | null = null;
  private prebuiltBufferCache = new Map<string, AudioBuffer>();
  private inflightDecodes = new Map<string, Promise<AudioBuffer>>();

  private isPlaying = false;
  private playStartCtxTime = 0;
  private elapsedOffsetSec = 0;
  private lastTickCtxTime = 0;
  private phaseRad = 0;
  private currentModHz = 9.8;
  private tickTimer: number | null = null;
  private onEndedCallback: (() => void) | null = null;

  private groundingActive = false;
  private groundingStartCtxTime = 0;
  private groundingDurationSec = 90;
  private groundingStartHz = 6.0;
  private activeSuiteTrackId: string | null = null;
  private selectedMovementIdx = 0;
  private movementOffsetSec = 0;

  private contextInterruptListenerBound = false;
  private backgroundMode = false;
  private lastAutomationCtxTime = 0;
  private keepAliveAudio: HTMLAudioElement | null = null;
  private keepAliveUrl: string | null = null;
  private outputTailNode: AudioNode | null = null;

  /**
   * Independent 10-second non-zero inaudible (-80 dBFS 22 Hz, ±3 LSB) looped `<audio playsInline>`
   * keep-alive element backed by an in-memory WAV Blob URL. NEVER routed into
   * MediaElementAudioSourceNode so it prevents Android Chrome from dropping background/screen-off
   * audio without introducing WebRTC jitter or clock-drift crackling.
   */
  private ensureKeepAliveAudio(): HTMLAudioElement | null {
    if (this.keepAliveAudio) return this.keepAliveAudio;
    if (typeof window === 'undefined' || typeof Audio === 'undefined' || typeof URL === 'undefined') {
      return null;
    }
    try {
      const wavBytes = createKeepAliveWavBytes();
      const blob = new Blob([wavBytes], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.loop = true;
      audio.preload = 'auto';
      audio.muted = false;
      audio.volume = 1.0;
      audio.setAttribute('playsinline', '');
      audio.setAttribute('webkit-playsinline', '');
      this.keepAliveUrl = url;
      this.keepAliveAudio = audio;
      return audio;
    } catch {
      return null;
    }
  }

  private startKeepAlive(): void {
    const audio = this.ensureKeepAliveAudio();
    if (!audio) return;
    try {
      audio.loop = true;
      audio.muted = false;
      audio.volume = 1.0;
      if (audio.paused) {
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {});
        }
      }
    } catch {
      // ignore autoplay blocks before user gesture
    }
  }

  private pauseKeepAlive(): void {
    if (!this.keepAliveAudio) return;
    try {
      if (!this.keepAliveAudio.paused) {
        this.keepAliveAudio.pause();
      }
    } catch {
      // ignore
    }
  }

  /**
   * Keeps Web Audio + independent -80 dBFS keep-alive `<audio>` running across Android Chrome
   * backgrounding, screen-off, and tab visibility transitions.
   */
  public ensureBackgroundPlayback(): void {
    if (!this.isPlaying) return;
    if (this.ctx && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    this.startKeepAlive();
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // ignore
      }
    }
  }

  private scheduleAutomationTimer(): void {
    if (typeof window === 'undefined') return;
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (!this.isPlaying) return;
    const intervalMs = this.backgroundMode
      ? BACKGROUND_TICK_INTERVAL_MS
      : FOREGROUND_TICK_INTERVAL_MS;
    this.tickTimer = window.setInterval(() => this.updateAutomationTick(), intervalMs);
  }

  /**
   * Low-CPU screen-off / background audio mode for Android efficiency cores:
   * - When hidden: smoothly bypasses/disconnects the 6s cathedral ConvolverNode (50ms ramp),
   *   skips FFT AnalyserNode reads, and throttles the session automation timer to 1000ms.
   * - When visible: smoothly restores full cathedral reverb, live FFT telemetry, and 50ms control rate.
   */
  public setBackgroundMode(isHidden: boolean): void {
    const next = Boolean(isHidden);
    const changed = this.backgroundMode !== next;
    this.backgroundMode = next;
    this.fxBus?.setLowPowerBypass(next);
    if (changed && this.isPlaying) {
      this.scheduleAutomationTimer();
    }
    if (this.isPlaying) {
      this.ensureBackgroundPlayback();
    }
  }

  public isBackgroundMode(): boolean {
    return this.backgroundMode;
  }

  public getKeepAliveState(): { created: boolean; hasBlobUrl: boolean; paused: boolean } {
    return {
      created: Boolean(this.keepAliveAudio),
      hasBlobUrl: Boolean(this.keepAliveUrl),
      paused: this.keepAliveAudio ? this.keepAliveAudio.paused : true,
    };
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.ctx = new AudioCtx({ latencyHint: 'playback' });
      } catch {
        this.ctx = new AudioCtx();
      }
    }

    if (!this.contextInterruptListenerBound && this.ctx) {
      this.contextInterruptListenerBound = true;
      const ctxRef = this.ctx;
      ctxRef.onstatechange = () => {
        // Recover gracefully from Bluetooth disconnects, backgrounding, or OS interruptions while playing
        const state = ctxRef.state as string;
        if (this.isPlaying && (state === 'suspended' || state === 'interrupted')) {
          this.ensureBackgroundPlayback();
        }
      };
      if (typeof document !== 'undefined') {
        this.backgroundMode = Boolean(document.hidden);
        document.addEventListener('visibilitychange', () => {
          this.setBackgroundMode(document.hidden);
        });
      }
    }

    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public getLocalClips(): LocalTrackClip[] {
    return [...this.localClips];
  }

  public getStitchCrossfadeSec(): number {
    return this.stitchCrossfadeSec;
  }

  public getLocalTrack(): LoadedLocalTrack | null {
    return this.stitchedLocalTrack;
  }

  private rebuildStitchedTrack(): LoadedLocalTrack | null {
    if (this.localClips.length === 0) {
      this.stitchedLocalTrack = null;
      return null;
    }
    const ctx = this.ensureContext();
    const stitchedBuf = stitchAudioBuffersEqualPower(
      ctx,
      this.localClips.map((c) => c.buffer),
      this.stitchCrossfadeSec
    );
    const peaks = extractWaveformPeaks(stitchedBuf, 240);
    const rmsEnvelope = extractRmsEnvelope(stitchedBuf, 180);
    const label =
      this.localClips.length === 1
        ? this.localClips[0].filename
        : `${this.localClips[0].filename.replace(/\.(mp3|wav)$/i, '')}_Stitched_${this.localClips.length}x.mp3`;

    this.stitchedLocalTrack = {
      id: `stitched-${Date.now()}`,
      filename: label,
      clipCount: this.localClips.length,
      crossfadeSec: this.stitchCrossfadeSec,
      durationSec: stitchedBuf.duration,
      sampleRate: stitchedBuf.sampleRate,
      buffer: stitchedBuf,
      peaks,
      rmsEnvelope,
    };
    return this.stitchedLocalTrack;
  }

  public async addLocalAudioFiles(files: File[]): Promise<LoadedLocalTrack | null> {
    const ctx = this.ensureContext();
    const remainingSlots = Math.max(0, MAX_LOCAL_STITCH_TRACKS - this.localClips.length);
    const toDecode = files.slice(0, remainingSlots);

    for (const file of toDecode) {
      const arrayBuf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      this.localClips.push({
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        filename: file.name,
        durationSec: decoded.duration,
        sampleRate: decoded.sampleRate,
        sizeBytes: file.size,
        blob: file,
        buffer: decoded,
      });
    }

    const stitched = this.rebuildStitchedTrack();
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack('local');
    }
    return stitched;
  }

  public async loadSavedAlbumTracks(
    tracks: Array<{ filename: string; blob: Blob }>,
    crossfadeSec: number
  ): Promise<LoadedLocalTrack | null> {
    const ctx = this.ensureContext();
    const clampedXfade = Math.max(4, Math.min(20, Math.round(crossfadeSec)));
    this.stitchCrossfadeSec = clampedXfade;

    const nextClips: LocalTrackClip[] = [];
    for (const t of tracks.slice(0, MAX_LOCAL_STITCH_TRACKS)) {
      const arrayBuf = await t.blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      nextClips.push({
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        filename: t.filename,
        durationSec: decoded.duration,
        sampleRate: decoded.sampleRate,
        sizeBytes: t.blob.size,
        blob: t.blob,
        buffer: decoded,
      });
    }

    this.localClips = nextClips;
    const stitched = this.rebuildStitchedTrack();
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack(stitched ? 'local' : 'scene-ocean');
    }
    return stitched;
  }

  public clearLocalStitch(): void {
    this.localClips = [];
    this.stitchedLocalTrack = null;
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack('scene-ocean');
    }
  }

  public async loadLocalAudioFile(file: File): Promise<LoadedLocalTrack> {
    if (this.localClips.length >= MAX_LOCAL_STITCH_TRACKS) {
      this.localClips = [];
    }
    const result = await this.addLocalAudioFiles([file]);
    if (!result) throw new Error('Could not decode local audio file');
    return result;
  }

  public reorderLocalClip(fromIdx: number, toIdx: number): LoadedLocalTrack | null {
    if (
      fromIdx < 0 ||
      fromIdx >= this.localClips.length ||
      toIdx < 0 ||
      toIdx >= this.localClips.length ||
      fromIdx === toIdx
    ) {
      return this.stitchedLocalTrack;
    }
    const copy = [...this.localClips];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    this.localClips = copy;
    const stitched = this.rebuildStitchedTrack();
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack('local');
    }
    return stitched;
  }

  public removeLocalClip(clipId: string): LoadedLocalTrack | null {
    this.localClips = this.localClips.filter((c) => c.id !== clipId);
    const stitched = this.rebuildStitchedTrack();
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack(stitched ? 'local' : 'scene-ocean');
    }
    return stitched;
  }

  public setStitchCrossfadeSec(sec: number): LoadedLocalTrack | null {
    this.stitchCrossfadeSec = Math.max(4, Math.min(20, Math.round(sec)));
    const stitched = this.rebuildStitchedTrack();
    if (this.isPlaying && this.activeConfig?.trackId === 'local') {
      void this.hotSwapAmbientTrack('local');
    }
    return stitched;
  }

  public clearLocalTrack(): void {
    this.localClips = [];
    this.stitchedLocalTrack = null;
  }

  public setErrorHandler(handler: ((msg: string) => void) | null): void {
    this.errorHandler = handler;
  }

  private reportAudioError(message: string, err?: unknown): void {
    console.error('[Satori Resonance Audio]', message, err ?? '');
    this.errorHandler?.(message);
  }

  public getStreamingDiagnostics(): {
    activeUrl: string | null;
    readyState: number;
    networkState: number;
    paused: boolean;
    currentTime: number;
    duration: number;
    ambientRms: number;
  } {
    const pos = this.activeAmbientHandle?.getPlaybackPosition?.() ?? null;
    let ambientRms = 0;
    if (this.isPlaying && this.ambientAnalyser && !this.backgroundMode) {
      const timeData = new Uint8Array(this.ambientAnalyser.fftSize);
      this.ambientAnalyser.getByteTimeDomainData(timeData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        const centered = (timeData[i] - 128) / 128;
        sumSq += centered * centered;
      }
      ambientRms = Math.sqrt(sumSq / timeData.length);
    }
    return {
      activeUrl: pos?.activeUrl ?? null,
      readyState: pos?.readyState ?? 0,
      networkState: pos?.activeUrl ? 1 : 0,
      paused: pos ? pos.paused : !this.isPlaying,
      currentTime: pos?.movementOffsetSec ?? this.movementOffsetSec,
      duration: pos?.durationSec ?? 0,
      ambientRms,
    };
  }

  /**
   * Fetch, decode, and trim leading/trailing MP3 encoder silence (< -52 dBFS) for an R2 suite movement
   * via native Web Audio decodeAudioData() with LRU caching and concurrent-request deduplication.
   */
  private async fetchAndDecodeR2Track(ctx: BaseAudioContext, url: string): Promise<AudioBuffer> {
    const cached = this.prebuiltBufferCache.get(url);
    if (cached && cached.sampleRate === ctx.sampleRate) {
      // Refresh LRU recency
      this.prebuiltBufferCache.delete(url);
      this.prebuiltBufferCache.set(url, cached);
      return cached;
    }

    const cacheKey = `${ctx.sampleRate}|${url}`;
    const inflight = this.inflightDecodes.get(cacheKey);
    if (inflight) return inflight;

    const task = (async () => {
      const res = await fetch(url, { mode: 'cors' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${url}`);
      }
      const raw = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      const trimmed = trimAudioBufferSilence(ctx, decoded);
      this.prebuiltBufferCache.set(url, trimmed);
      while (this.prebuiltBufferCache.size > MAX_CACHED_R2_BUFFERS) {
        const oldestKey = this.prebuiltBufferCache.keys().next().value;
        if (oldestKey === undefined || oldestKey === url) break;
        this.prebuiltBufferCache.delete(oldestKey);
      }
      return trimmed;
    })();

    this.inflightDecodes.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inflightDecodes.delete(cacheKey);
    }
  }

  /**
   * Native Web Audio R2 Suite Deck (fetch -> decodeAudioData -> silence trim -> hardware-clock scheduled
   * AudioBufferSourceNode). Pre-decodes and schedules the next movement directly on the AudioContext
   * hardware clock with a smooth 5.0s equal-power overlap crossfade so transitions remain 100% gapless
   * even when the tab is backgrounded or the phone screen is locked.
   */
  private async buildNativeR2AlbumRig(
    ctx: AudioContext,
    urls: string[],
    crossfadeSec: number,
    destination: AudioNode,
    startTime: number,
    options: { fadeInSec?: number; initialTrackIdx?: number; initialMovementOffsetSec?: number } = {}
  ): Promise<AmbientSceneHandle> {
    const outGain = ctx.createGain();
    const fadeIn = options.fadeInSec ?? 0.05;
    const initNow = Math.max(startTime, ctx.currentTime);
    if (fadeIn > 0.01) {
      outGain.gain.setValueAtTime(0.0001, initNow);
      outGain.gain.linearRampToValueAtTime(1.0, initNow + fadeIn);
    } else {
      outGain.gain.setValueAtTime(1.0, initNow);
    }
    outGain.connect(destination);

    const effectiveCrossfadeSec = Math.max(0.5, Math.min(R2_SUITE_CROSSFADE_SEC, crossfadeSec || R2_SUITE_CROSSFADE_SEC));

    let disposed = false;
    let currentTrackIdx = Math.max(0, Math.min(urls.length - 1, options.initialTrackIdx ?? 0));
    let monitorTimer: number | null = null;
    let scheduleSeq = 0;

    interface NativeDeck {
      source: AudioBufferSourceNode | null;
      gain: GainNode;
      buffer: AudioBuffer | null;
      url: string | null;
      trackIdx: number;
      startedAtCtxTime: number;
      startOffsetSec: number;
      endCtxTime: number;
      cleanupTimer: number | null;
    }

    interface ScheduledTransition {
      seq: number;
      outIdx: 0 | 1;
      inIdx: 0 | 1;
      nextTrackIdx: number;
      xfadeStartCtxTime: number;
      fadeSec: number;
      nextEndCtxTime: number;
      promoted: boolean;
    }

    let scheduledNext: ScheduledTransition | null = null;

    const makeDeck = (initialGain: number): NativeDeck => {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(initialGain, initNow);
      gain.connect(outGain);
      return {
        source: null,
        gain,
        buffer: null,
        url: null,
        trackIdx: 0,
        startedAtCtxTime: initNow,
        startOffsetSec: 0,
        endCtxTime: initNow,
        cleanupTimer: null,
      };
    };

    const decks: [NativeDeck, NativeDeck] = [makeDeck(1.0), makeDeck(0.0001)];
    let activeDeckIdx: 0 | 1 = 0;

    // Equal-power crossfade curves (cos / sin)
    const curveLen = 48;
    const fadeOutCurve = new Float32Array(curveLen);
    const fadeInCurve = new Float32Array(curveLen);
    for (let i = 0; i < curveLen; i++) {
      const t = i / (curveLen - 1);
      fadeOutCurve[i] = Math.max(0.0001, Math.cos(t * Math.PI * 0.5));
      fadeInCurve[i] = Math.max(0.0001, Math.sin(t * Math.PI * 0.5));
    }

    const stopDeckSource = (deck: NativeDeck) => {
      if (deck.cleanupTimer !== null) {
        window.clearTimeout(deck.cleanupTimer);
        deck.cleanupTimer = null;
      }
      if (deck.source) {
        try {
          deck.source.onended = null;
          deck.source.stop();
        } catch {
          // already stopped
        }
        try {
          deck.source.disconnect();
        } catch {
          // ignore
        }
        deck.source = null;
      }
    };

    const getDeckCurrentOffset = (deck: NativeDeck): number => {
      if (!deck.buffer) return deck.startOffsetSec;
      const dur = Math.max(0.001, deck.buffer.duration);
      const elapsed = Math.max(0, ctx.currentTime - deck.startedAtCtxTime);
      const raw = deck.startOffsetSec + elapsed;
      return urls.length === 1 ? raw % dur : Math.min(dur, raw);
    };

    const startBufferOnDeck = (
      deckIdx: 0 | 1,
      buffer: AudioBuffer,
      url: string,
      trackIdx: number,
      offsetSec: number,
      whenCtxTime: number,
      fadeInDurationSec: number
    ): number => {
      const deck = decks[deckIdx];
      stopDeckSource(deck);

      const safeOffset =
        buffer.duration > 0.1
          ? Math.max(0, Math.min(buffer.duration - 0.05, offsetSec))
          : 0;
      const startAt = Math.max(ctx.currentTime, whenCtxTime);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = urls.length === 1;
      src.connect(deck.gain);

      deck.gain.gain.cancelScheduledValues(startAt);
      if (fadeInDurationSec > 0.05) {
        deck.gain.gain.setValueAtTime(0.0001, startAt);
        deck.gain.gain.setValueCurveAtTime(fadeInCurve, startAt, fadeInDurationSec);
      } else {
        deck.gain.gain.setValueAtTime(1.0, startAt);
      }

      src.start(startAt, safeOffset);
      const endCtxTime = startAt + Math.max(0.05, buffer.duration - safeOffset);
      deck.source = src;
      deck.buffer = buffer;
      deck.url = url;
      deck.trackIdx = trackIdx;
      deck.startedAtCtxTime = startAt;
      deck.startOffsetSec = safeOffset;
      deck.endCtxTime = endCtxTime;
      return endCtxTime;
    };

    const promoteScheduledTransition = (tr: ScheduledTransition) => {
      if (disposed || tr.promoted || tr.seq !== scheduleSeq) return;
      tr.promoted = true;
      scheduledNext = null;
      activeDeckIdx = tr.inIdx;
      currentTrackIdx = tr.nextTrackIdx;
      this.selectedMovementIdx = tr.nextTrackIdx;
      this.movementOffsetSec = getDeckCurrentOffset(decks[tr.inIdx]);
      stopDeckSource(decks[tr.outIdx]);
      void scheduleNextOnHardwareClock(tr.nextTrackIdx, tr.inIdx, tr.nextEndCtxTime);
    };

    const scheduleNextOnHardwareClock = async (
      fromTrackIdx: number,
      outIdx: 0 | 1,
      outEndCtxTime: number
    ) => {
      if (disposed || urls.length <= 1) return;
      const mySeq = scheduleSeq;
      const nextTrackIdx = (fromTrackIdx + 1) % urls.length;
      const nextUrl = urls[nextTrackIdx];
      if (!nextUrl) return;

      let nextBuffer: AudioBuffer;
      try {
        nextBuffer = await this.fetchAndDecodeR2Track(ctx, nextUrl);
      } catch (err) {
        if (!disposed && mySeq === scheduleSeq) {
          this.reportAudioError(
            `Audio movement failed to decode (${nextUrl}): ${err instanceof Error ? err.message : String(err)}`,
            err
          );
        }
        return;
      }

      if (disposed || mySeq !== scheduleSeq) return;

      const outDeck = decks[outIdx];
      const inIdx: 0 | 1 = outIdx === 0 ? 1 : 0;
      const timing = computeGaplessTransitionTiming(
        outEndCtxTime,
        ctx.currentTime,
        nextBuffer.duration,
        effectiveCrossfadeSec
      );

      // Schedule outgoing equal-power fade-out directly on the Web Audio hardware clock
      try {
        outDeck.gain.gain.cancelScheduledValues(timing.xfadeStartCtxTime);
        outDeck.gain.gain.setValueAtTime(1.0, timing.xfadeStartCtxTime);
        outDeck.gain.gain.setValueCurveAtTime(fadeOutCurve, timing.xfadeStartCtxTime, timing.fadeSec);
        outDeck.source?.stop(timing.xfadeStartCtxTime + timing.fadeSec + 0.05);
      } catch {
        // ignore if source already ended
      }

      // Schedule incoming movement directly on the Web Audio hardware clock at exact overlap start
      const nextEndCtxTime = startBufferOnDeck(
        inIdx,
        nextBuffer,
        nextUrl,
        nextTrackIdx,
        0,
        timing.xfadeStartCtxTime,
        timing.fadeSec
      );

      const transition: ScheduledTransition = {
        seq: mySeq,
        outIdx,
        inIdx,
        nextTrackIdx,
        xfadeStartCtxTime: timing.xfadeStartCtxTime,
        fadeSec: timing.fadeSec,
        nextEndCtxTime,
        promoted: false,
      };
      scheduledNext = transition;

      if (outDeck.source) {
        outDeck.source.onended = () => {
          promoteScheduledTransition(transition);
        };
      }
    };

    const manualJumpToTrack = async (
      targetTrackIdx: number,
      customFadeSec = 0.85,
      targetOffsetSec = 0
    ) => {
      if (disposed || urls.length === 0) return;
      const mySeq = ++scheduleSeq;
      const clampedTarget = ((targetTrackIdx % urls.length) + urls.length) % urls.length;
      const targetUrl = urls[clampedTarget];

      // Cancel any previously hardware-scheduled upcoming movement
      const outIdx: 0 | 1 = activeDeckIdx;
      const inIdx: 0 | 1 = outIdx === 0 ? 1 : 0;
      if (scheduledNext) {
        stopDeckSource(decks[scheduledNext.inIdx]);
        scheduledNext = null;
      }

      let nextBuffer: AudioBuffer;
      try {
        nextBuffer = await this.fetchAndDecodeR2Track(ctx, targetUrl);
      } catch (err) {
        if (!disposed && mySeq === scheduleSeq) {
          this.reportAudioError(
            `Audio movement failed to decode (${targetUrl}): ${err instanceof Error ? err.message : String(err)}`,
            err
          );
        }
        return;
      }

      if (disposed || mySeq !== scheduleSeq) return;

      const outDeck = decks[outIdx];
      const safeFade = Math.max(0.25, Math.min(customFadeSec, nextBuffer.duration * 0.4));
      const now = ctx.currentTime;

      outDeck.gain.gain.cancelScheduledValues(now);
      outDeck.gain.gain.setValueAtTime(Math.max(0.0001, outDeck.gain.gain.value || 1.0), now);
      outDeck.gain.gain.setValueCurveAtTime(fadeOutCurve, now, safeFade);

      const newEndCtxTime = startBufferOnDeck(
        inIdx,
        nextBuffer,
        targetUrl,
        clampedTarget,
        targetOffsetSec,
        now,
        safeFade
      );
      activeDeckIdx = inIdx;
      currentTrackIdx = clampedTarget;
      this.selectedMovementIdx = clampedTarget;
      this.movementOffsetSec = targetOffsetSec;

      if (outDeck.cleanupTimer !== null) {
        window.clearTimeout(outDeck.cleanupTimer);
      }
      outDeck.cleanupTimer = window.setTimeout(() => {
        if (disposed) return;
        stopDeckSource(outDeck);
      }, Math.round((safeFade + 0.12) * 1000));

      void scheduleNextOnHardwareClock(clampedTarget, inIdx, newEndCtxTime);
    };

    // Decode, trim, and mount initial movement immediately at the exact paused/requested offset
    const initialUrl = urls[currentTrackIdx];
    const initialOffset = Math.max(0, options.initialMovementOffsetSec ?? 0);
    if (initialUrl) {
      try {
        const firstBuf = await this.fetchAndDecodeR2Track(ctx, initialUrl);
        if (!disposed) {
          const endCtxTime = startBufferOnDeck(
            0,
            firstBuf,
            initialUrl,
            currentTrackIdx,
            initialOffset,
            Math.max(startTime, ctx.currentTime),
            0
          );
          this.selectedMovementIdx = currentTrackIdx;
          this.movementOffsetSec = initialOffset;
          void scheduleNextOnHardwareClock(currentTrackIdx, 0, endCtxTime);
        }
      } catch (err) {
        if (!disposed) {
          this.reportAudioError(
            `Failed to load suite audio (${initialUrl}): ${err instanceof Error ? err.message : String(err)}`,
            err
          );
        }
      }
    }

    // Lightweight housekeeping timer to keep UI cursor synced & promote transitions if onended lags
    if (!disposed && urls.length > 1) {
      monitorTimer = window.setInterval(() => {
        if (disposed) return;
        const tr = scheduledNext;
        if (tr && !tr.promoted && ctx.currentTime >= tr.xfadeStartCtxTime + tr.fadeSec + 0.08) {
          promoteScheduledTransition(tr);
        }
      }, 250);
    }

    const resolveLiveDeckAndIdx = (): { deck: NativeDeck; trackIdx: number } => {
      const tr = scheduledNext;
      if (tr && !tr.promoted && ctx.currentTime >= tr.xfadeStartCtxTime + tr.fadeSec * 0.5) {
        return { deck: decks[tr.inIdx], trackIdx: tr.nextTrackIdx };
      }
      return { deck: decks[activeDeckIdx], trackIdx: currentTrackIdx };
    };

    return {
      outputGain: outGain,
      getActiveTrackIndex: () => resolveLiveDeckAndIdx().trackIdx,
      getPlaybackPosition: () => {
        const { deck: active, trackIdx } = resolveLiveDeckAndIdx();
        const hasBuf = Boolean(active?.buffer);
        return {
          activeUrl: active?.url ?? urls[trackIdx] ?? null,
          movementIndex: trackIdx,
          movementOffsetSec: active ? getDeckCurrentOffset(active) : initialOffset,
          durationSec: active?.buffer?.duration ?? 0,
          readyState: hasBuf ? 4 : 1,
          paused: disposed || !hasBuf,
        };
      },
      jumpToTrack: (targetIdx: number) => {
        if (disposed || urls.length === 0) return;
        const clamped = Math.max(0, Math.min(urls.length - 1, targetIdx));
        void manualJumpToTrack(clamped, 0.85, 0);
      },
      stop: () => {
        disposed = true;
        scheduleSeq++;
        scheduledNext = null;
        if (monitorTimer !== null) {
          window.clearInterval(monitorTimer);
          monitorTimer = null;
        }
        for (const d of decks) {
          stopDeckSource(d);
          try {
            d.gain.disconnect();
          } catch {
            // ignore
          }
        }
        try {
          outGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  public jumpToPrebuiltMovement(index: number): void {
    const safeIdx = Math.max(0, Math.floor(index));
    this.selectedMovementIdx = safeIdx;
    this.movementOffsetSec = 0;
    if (this.isPlaying && this.activeAmbientHandle?.jumpToTrack) {
      this.activeAmbientHandle.jumpToTrack(safeIdx);
    }
  }

  public async analyzePrebuiltSuite(suiteId: string): Promise<{ peaks: number[]; rmsEnvelope: number[]; durationSec: number } | null> {
    const suite = PREBUILT_SESSIONS.find((p) => p.id === suiteId);
    if (!suite || !isPrebuiltSessionReady(suite)) return null;
    const urls = getPrebuiltTrackUrls(suite);
    const ctx = this.ensureContext();
    const decodedTracks: AudioBuffer[] = [];
    for (const url of urls) {
      try {
        const decoded = await this.fetchAndDecodeR2Track(ctx, url);
        decodedTracks.push(decoded);
      } catch {
        // skip unavailable movement
      }
    }
    if (decodedTracks.length === 0) return null;
    const xfade = R2_SUITE_CROSSFADE_SEC;
    const stitched =
      decodedTracks.length === 1
        ? decodedTracks[0]
        : stitchAudioBuffersEqualPower(ctx, decodedTracks, xfade);
    return {
      peaks: extractWaveformPeaks(stitched, 240),
      rmsEnvelope: extractRmsEnvelope(stitched, 180),
      durationSec: stitched.duration,
    };
  }

  private async mountAmbientSource(
    ctx: BaseAudioContext,
    trackId: string,
    destination: AudioNode,
    fxBus: MasterAmbienceBus,
    carrierHz: number,
    startTime: number,
    options: { fadeInSec?: number; elapsedOffsetSec?: number; offlineDurationSec?: number } = {}
  ): Promise<AmbientSceneHandle> {
    if (trackId === 'local' && this.stitchedLocalTrack) {
      const buf = this.stitchedLocalTrack.buffer;
      const outGain = ctx.createGain();
      const fadeIn = options.fadeInSec ?? 0.05;
      if (fadeIn > 0.01) {
        outGain.gain.setValueAtTime(0.0001, startTime);
        outGain.gain.linearRampToValueAtTime(1.0, startTime + fadeIn);
      } else {
        outGain.gain.setValueAtTime(1.0, startTime);
      }
      outGain.connect(destination);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(outGain);
      const offset = buf.duration > 0 ? (options.elapsedOffsetSec ?? 0) % buf.duration : 0;
      src.start(startTime, offset);

      return {
        outputGain: outGain,
        stop: () => {
          try {
            src.stop();
          } catch {
            // ignore
          }
          try {
            src.disconnect();
            outGain.disconnect();
          } catch {
            // ignore
          }
        },
      };
    }

    const sceneItem = PROCEDURAL_SCENES.find((s) => s.id === trackId);
    if (sceneItem) {
      return buildProceduralSceneRig(ctx, sceneItem.sceneKind, destination, fxBus, carrierHz, startTime, {
        fadeInSec: options.fadeInSec,
        offlineDurationSec: options.offlineDurationSec,
      });
    }

    const prebuilt = PREBUILT_SESSIONS.find((p) => p.id === trackId);
    if (prebuilt && isPrebuiltSessionReady(prebuilt)) {
      const urls = getPrebuiltTrackUrls(prebuilt);
      const xfadeSec = R2_SUITE_CROSSFADE_SEC;

      // Live AudioContext: native Web Audio fetch -> decodeAudioData -> silence trim -> hardware-clock 5.0s xfade
      if (typeof AudioContext !== 'undefined' && ctx instanceof AudioContext) {
        return this.buildNativeR2AlbumRig(ctx, urls, xfadeSec, destination, startTime, {
          fadeInSec: options.fadeInSec,
          initialTrackIdx: this.selectedMovementIdx,
          initialMovementOffsetSec: this.movementOffsetSec,
        });
      }

      // OfflineAudioContext (44.1 kHz MP3 export): decode, silence-trim & equal-power stitch all tracks in suite
      const decodedTracks: AudioBuffer[] = [];
      for (const url of urls) {
        try {
          const decoded = await this.fetchAndDecodeR2Track(ctx, url);
          decodedTracks.push(decoded);
        } catch {
          // skip failed movement
        }
      }

      if (decodedTracks.length > 0) {
        const finalBuf =
          decodedTracks.length === 1
            ? decodedTracks[0]
            : stitchAudioBuffersEqualPower(ctx, decodedTracks, xfadeSec);
        const outGain = ctx.createGain();
        const fadeIn = options.fadeInSec ?? 0.05;
        outGain.gain.setValueAtTime(fadeIn > 0.01 ? 0.0001 : 1.0, startTime);
        if (fadeIn > 0.01) outGain.gain.linearRampToValueAtTime(1.0, startTime + fadeIn);
        outGain.connect(destination);

        const src = ctx.createBufferSource();
        src.buffer = finalBuf;
        src.loop = true;
        src.connect(outGain);
        const offset = finalBuf.duration > 0 ? (options.elapsedOffsetSec ?? 0) % finalBuf.duration : 0;
        src.start(startTime, offset);
        return {
          outputGain: outGain,
          stop: () => {
            try {
              src.stop();
            } catch {
              // ignore
            }
            try {
              src.disconnect();
              outGain.disconnect();
            } catch {
              // ignore
            }
          },
        };
      }
      return buildProceduralSceneRig(ctx, 'none', destination, fxBus, carrierHz, startTime, options);
    }

    if (trackId === 'proc-pink-noise') {
      return buildProceduralSceneRig(ctx, 'pink', destination, fxBus, carrierHz, startTime, options);
    }
    if (trackId === 'proc-brown-noise') {
      return buildProceduralSceneRig(ctx, 'brown', destination, fxBus, carrierHz, startTime, options);
    }
    if (trackId === 'proc-silence') {
      return buildProceduralSceneRig(ctx, 'none', destination, fxBus, carrierHz, startTime, options);
    }

    return buildProceduralSceneRig(ctx, 'ocean', destination, fxBus, carrierHz, startTime, options);
  }

  public async hotSwapAmbientTrack(nextTrackId: string): Promise<void> {
    if (!this.isPlaying || !this.ctx || !this.ambientInputNode || !this.fxBus) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const xfadeSec = 1.5;

    const prevHandle = this.activeAmbientHandle;
    const nextHandle = await this.mountAmbientSource(
      ctx,
      nextTrackId,
      this.ambientInputNode,
      this.fxBus,
      this.activeConfig?.carrierHz ?? 528,
      now,
      {
        fadeInSec: xfadeSec,
        elapsedOffsetSec: this.getElapsedSec(),
      }
    );
    this.activeAmbientHandle = nextHandle;

    if (prevHandle) {
      try {
        prevHandle.outputGain.gain.cancelScheduledValues(now);
        prevHandle.outputGain.gain.setValueAtTime(prevHandle.outputGain.gain.value || 1.0, now);
        prevHandle.outputGain.gain.linearRampToValueAtTime(0.0001, now + xfadeSec);
      } catch {
        // ignore
      }
      window.setTimeout(() => prevHandle.stop(), Math.round((xfadeSec + 0.15) * 1000));
    }
  }

  public triggerGroundingExit(durationSec = 90): void {
    if (!this.isPlaying || !this.ctx || this.groundingActive) return;
    this.groundingActive = true;
    this.groundingStartCtxTime = this.ctx.currentTime;
    this.groundingDurationSec = Math.max(15, durationSec);
    this.groundingStartHz = this.currentModHz;
  }

  private teardownGraph(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    const stopSafe = (node: AudioScheduledSourceNode | null) => {
      if (!node) return;
      try {
        node.stop();
      } catch {
        // Already stopped
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    };

    for (const rig of [this.leftVoice, this.rightVoice]) {
      if (rig) {
        rig.oscillators.forEach(stopSafe);
        try {
          rig.outputGain.disconnect();
        } catch {
          // ignore
        }
      }
    }
    for (const entry of this.toneLayerVoices) {
      entry.voice.oscillators.forEach(stopSafe);
      try {
        entry.voice.outputGain.disconnect();
        entry.gain.disconnect();
      } catch {
        // ignore
      }
    }
    this.toneLayerVoices = [];
    this.activeAmbientHandle?.stop();
    for (const entry of this.secondaryHandles.values()) {
      entry.handle.stop();
      try {
        entry.layerGain.disconnect();
      } catch {
        // ignore
      }
    }
    this.secondaryHandles.clear();
    stopSafe(this.isoLfo);

    for (const node of [this.carrierReverbSend, this.carrierOrbitTap, this.outputTailNode]) {
      try {
        node?.disconnect();
      } catch {
        // ignore
      }
    }

    this.leftVoice = null;
    this.rightVoice = null;
    this.activeAmbientHandle = null;
    this.ambientInputNode = null;
    this.orbitInputNode = null;
    this.orbitPanner = null;
    this.orbitWetGain = null;
    this.orbitDryGain = null;
    this.fxBus = null;
    this.isoLfo = null;
    this.masterGain = null;
    this.carrierGain = null;
    this.carrierReverbSend = null;
    this.carrierOrbitTap = null;
    this.entrainmentGain = null;
    this.ambientGain = null;
    this.outputTailNode = null;
    this.groundingActive = false;
    this.lastBreathPhaseIdx = -1;
  }

  private glideVoiceFrequency(voice: VoiceRig, baseHz: number, now: number, glideSec = 0.045): void {
    const safeBase = Math.max(20, Math.min(20000, baseHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : baseHz));
    voice.oscillators.forEach((osc, i) => {
      const target = Math.max(20, Math.min(20000, safeBase * voice.ratios[i] + voice.detuneOffsets[i]));
      try {
        const cur = Math.max(20, osc.frequency.value || target);
        osc.frequency.cancelScheduledValues(now);
        osc.frequency.setValueAtTime(cur, now);
        osc.frequency.exponentialRampToValueAtTime(target, now + glideSec);
      } catch {
        osc.frequency.setTargetAtTime(target, now, 0.03);
      }
    });
  }

  private syncToneLayersLive(config: SessionConfig, now: number): void {
    if (!this.ctx || !this.carrierGain || !this.fxBus) return;
    const ctx = this.ctx;
    const layers = getEffectiveToneLayers(config);
    const norm = computeToneLayerNormalization(layers);

    const desiredIds = new Set(layers.map((l) => l.id));
    const remaining: typeof this.toneLayerVoices = [];

    // Smoothly fade out and retire removed tone layers
    for (const entry of this.toneLayerVoices) {
      if (!desiredIds.has(entry.id)) {
        try {
          entry.gain.gain.cancelScheduledValues(now);
          entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value || 0.0001), now);
          entry.gain.gain.linearRampToValueAtTime(0.0001, now + 0.14);
        } catch {
          // ignore
        }
        window.setTimeout(() => {
          entry.voice.oscillators.forEach((o) => {
            try {
              o.stop();
              o.disconnect();
            } catch {
              // ignore
            }
          });
          try {
            entry.voice.outputGain.disconnect();
            entry.gain.disconnect();
          } catch {
            // ignore
          }
        }, 200);
      } else {
        remaining.push(entry);
      }
    }

    const nextVoices: typeof this.toneLayerVoices = [];
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const audibleHz = resolveEffectiveCarrierHz(layer.hz, config);
      const targetGain = Math.max(0.0001, norm.effectiveLevels[i] ?? 0);
      const existing = remaining.find((e) => e.id === layer.id);

      if (existing) {
        existing.hz = audibleHz;
        existing.level = layer.level;
        this.glideVoiceFrequency(existing.voice, audibleHz, now, 0.05);
        existing.gain.gain.setTargetAtTime(targetGain, now, 0.05);
        nextVoices.push(existing);
      } else {
        const layerGain = ctx.createGain();
        layerGain.gain.setValueAtTime(0.0001, now);
        layerGain.gain.linearRampToValueAtTime(targetGain, now + 0.18);
        layerGain.connect(this.carrierGain);

        // Subtle stereo spread across multi-tone chords (0 for single tone, subtle ±0.22 for stacked chords)
        const pan = layers.length <= 1 ? 0 : (i / Math.max(1, layers.length - 1) - 0.5) * 0.44;
        const voice = buildResonantVoice(
          ctx,
          audibleHz,
          config.voicing,
          layerGain,
          now,
          pan,
          Boolean(config.keyLockHarmonics)
        );

        nextVoices.push({
          id: layer.id,
          hz: audibleHz,
          level: layer.level,
          gain: layerGain,
          voice,
        });
      }
    }

    this.toneLayerVoices = nextVoices;
  }

  /**
   * Direct click-free Carrier Tone master gain control (sweeps 0%..100% live via setTargetAtTime
   * across all dry, cathedral reverb, and 3D orbit carrier sends; mutes cleanly to exact 0 at 0%).
   */
  public setCarrierVolume(volume01: number): number {
    const safeVol = Math.max(0, Math.min(1, Number.isFinite(volume01) ? volume01 : 0));
    if (this.activeConfig) {
      this.activeConfig.carrierVolume = safeVol;
    }
    const targetGain = computeCarrierMasterGain(safeVol);
    if (this.ctx && this.carrierGain && this.isPlaying && !this.groundingActive) {
      this.carrierGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.03);
    }
    return targetGain;
  }

  /**
   * Click-free real-time frequency glide for the tactile Frequency Wheel (exponentialRampToValueAtTime).
   */
  public glideToneLayerHz(layerIndex: number, rawHz: number): void {
    const safeHz = Math.max(20, Math.min(20000, rawHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : rawHz));
    if (this.activeConfig) {
      const layers = getEffectiveToneLayers(this.activeConfig);
      if (layers[layerIndex]) {
        layers[layerIndex] = { ...layers[layerIndex], hz: safeHz };
        this.activeConfig.toneLayers = layers;
        if (layerIndex === 0) {
          this.activeConfig.carrierHz = safeHz;
        }
      }
    }
    if (!this.isPlaying || !this.ctx) return;
    const now = this.ctx.currentTime;
    const entry = this.toneLayerVoices[layerIndex];
    if (entry) {
      entry.hz = safeHz;
      this.glideVoiceFrequency(entry.voice, safeHz, now, 0.045);
    }
    if (layerIndex === 0 && this.activeConfig) {
      if (this.activeConfig.entrainmentMode === 'isochronic' && this.leftVoice) {
        this.glideVoiceFrequency(this.leftVoice, safeHz, now, 0.045);
      } else if (
        this.activeConfig.entrainmentMode === 'binaural' ||
        this.activeConfig.entrainmentMode === 'monaural'
      ) {
        const half = this.currentModHz * 0.5;
        if (this.leftVoice) this.glideVoiceFrequency(this.leftVoice, Math.max(25, safeHz - half), now, 0.045);
        if (this.rightVoice) this.glideVoiceFrequency(this.rightVoice, safeHz + half, now, 0.045);
      }
    }
  }

  private getOrbitAngularVelocity(speed: SpatialOrbitSpeed): number {
    const periodSec = speed === 'gentle' ? 36 : speed === 'hypnotic' ? 20 : 12;
    return (Math.PI * 2) / periodSec;
  }

  /** Sync up to 2 secondary procedural atmosphere layers with smooth 1.5s live fade-in/out. */
  private syncSecondaryLayersLive(layers: SecondaryAtmosphereLayer[], carrierHz: number): void {
    if (!this.ctx || !this.orbitInputNode || !this.fxBus) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const xfade = 1.5;

    const desired = new Map<string, SecondaryAtmosphereLayer>();
    for (const l of layers.slice(0, 2)) {
      if (l.enabled && l.sceneId && l.sceneId !== 'scene-none') {
        desired.set(l.id, l);
      }
    }

    // Fade out & remove layers no longer active or whose scene changed
    for (const [id, existing] of Array.from(this.secondaryHandles.entries())) {
      const next = desired.get(id);
      if (!next || next.sceneId !== existing.sceneId) {
        this.secondaryHandles.delete(id);
        try {
          existing.layerGain.gain.cancelScheduledValues(now);
          existing.layerGain.gain.setValueAtTime(Math.max(0.0001, existing.layerGain.gain.value), now);
          existing.layerGain.gain.linearRampToValueAtTime(0.0001, now + xfade);
        } catch {
          // ignore
        }
        window.setTimeout(() => {
          existing.handle.stop();
          try {
            existing.layerGain.disconnect();
          } catch {
            // ignore
          }
        }, Math.round((xfade + 0.15) * 1000));
      }
    }

    // Mount new layers or smoothly update volume on existing layers
    for (const [id, layer] of desired.entries()) {
      const existing = this.secondaryHandles.get(id);
      if (existing) {
        existing.layerGain.gain.setTargetAtTime(Math.max(0.0001, layer.volume * 0.9), now, 0.08);
        continue;
      }

      const sceneItem = PROCEDURAL_SCENES.find((s) => s.id === layer.sceneId);
      if (!sceneItem || sceneItem.sceneKind === 'none') continue;

      const layerGain = ctx.createGain();
      layerGain.gain.setValueAtTime(0.0001, now);
      layerGain.gain.linearRampToValueAtTime(Math.max(0.0001, layer.volume * 0.9), now + xfade);
      layerGain.connect(this.orbitInputNode);

      const handle = buildProceduralSceneRig(
        ctx,
        sceneItem.sceneKind,
        layerGain,
        this.fxBus,
        carrierHz,
        now,
        { fadeInSec: 0.25 }
      );

      this.secondaryHandles.set(id, { sceneId: layer.sceneId, handle, layerGain });
    }
  }

  public async start(
    config: SessionConfig,
    startOffsetSec = 0,
    onEnded?: () => void
  ): Promise<void> {
    const seq = ++this.startSeq;
    // Set activeConfig & teardown synchronously BEFORE awaiting ctx.resume() so React's
    // updateLiveConfig effect never races a duplicate hotSwapAmbientTrack during start().
    this.isPlaying = false;
    this.teardownGraph();
    this.activeConfig = { ...config, entrainmentCurve: { ...config.entrainmentCurve } };
    this.onEndedCallback = onEnded ?? null;

    // Start the independent non-zero -80 dBFS 22 Hz keep-alive <audio> synchronously inside
    // the user gesture so Android Chrome keeps AudioContext alive when the screen locks.
    this.startKeepAlive();

    const ctx = this.ensureContext();
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
    if (seq !== this.startSeq) {
      if (!this.isPlaying) this.pauseKeepAlive();
      return;
    }
    const resolvedCursor = resolveSuiteResumeCursor(
      {
        trackId: this.activeSuiteTrackId,
        movementIndex: this.selectedMovementIdx,
        movementOffsetSec: this.movementOffsetSec,
        elapsedSessionSec: this.elapsedOffsetSec,
      },
      config.trackId,
      Math.max(0, Math.min(config.durationSec, startOffsetSec))
    );
    this.activeSuiteTrackId = resolvedCursor.trackId;
    this.selectedMovementIdx = resolvedCursor.movementIndex;
    this.movementOffsetSec = resolvedCursor.movementOffsetSec;
    this.elapsedOffsetSec = resolvedCursor.elapsedSessionSec;
    this.playStartCtxTime = ctx.currentTime;
    this.lastTickCtxTime = ctx.currentTime;
    this.phaseRad = 0;
    this.groundingActive = false;

    const now = ctx.currentTime;
    const initialProgress = config.durationSec > 0 ? this.elapsedOffsetSec / config.durationSec : 0;
    this.currentModHz = evaluateEntrainmentHz(config.entrainmentCurve, initialProgress, {
      dynamicDrift: config.dynamicDrift,
      brainwaveState: config.brainwaveState,
    });

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, config.masterVolume * 0.72), now + 1.4);

    // 30 Hz high-pass DC blocker -> gentle -1 dB master limiter (clean long-session headroom on mobile & desktop)
    const dcBlocker = ctx.createBiquadFilter();
    dcBlocker.type = 'highpass';
    dcBlocker.frequency.setValueAtTime(DC_BLOCKER_HZ, now);
    dcBlocker.Q.setValueAtTime(0.707, now);

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(MASTER_LIMITER_THRESHOLD_DB, now);
    limiter.knee.setValueAtTime(4, now);
    limiter.ratio.setValueAtTime(12, now);
    limiter.attack.setValueAtTime(0.003, now);
    limiter.release.setValueAtTime(0.12, now);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.82;
    this.analyser = analyser;
    this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.timeBins = new Uint8Array(new ArrayBuffer(analyser.fftSize));

    masterGain.connect(dcBlocker);
    dcBlocker.connect(limiter);
    limiter.connect(analyser);
    connectMasterToDestination(analyser, ctx.destination);
    this.outputTailNode = analyser;
    this.masterGain = masterGain;

    // Shared Studio Master Ambience FX Bus (6s Cathedral Reverb + Shimmer Ping-Pong Delay + Mastering Warmth)
    const fxBus = buildMasterAmbienceBus(ctx, masterGain, now);
    if (this.backgroundMode) {
      fxBus.setLowPowerBypass(true);
    }
    this.fxBus = fxBus;

    const carrierGain = ctx.createGain();
    carrierGain.gain.setValueAtTime(computeCarrierMasterGain(config.carrierVolume), now);
    carrierGain.connect(fxBus.dryInput);
    // Post-fader cathedral reverb send so Carrier Tone slider controls 100% of dry + wet loudness (0% = true mute!)
    const carrierReverbSend = ctx.createGain();
    carrierReverbSend.gain.setValueAtTime(config.keyLockHarmonics ? 0.28 : 0.22, now);
    carrierGain.connect(carrierReverbSend);
    carrierReverbSend.connect(fxBus.wetSend);
    this.carrierGain = carrierGain;
    this.carrierReverbSend = carrierReverbSend;

    const entrainmentGain = ctx.createGain();
    entrainmentGain.gain.setValueAtTime(config.entrainmentVolume * 0.4, now);
    entrainmentGain.connect(masterGain); // keep binaural L/R phase separation surgical
    this.entrainmentGain = entrainmentGain;

    const ambientGain = ctx.createGain();
    ambientGain.gain.setValueAtTime(config.ambientVolume * 0.8, now);
    const ambientAnalyser = ctx.createAnalyser();
    ambientAnalyser.fftSize = 1024;
    ambientAnalyser.smoothingTimeConstant = 0.72;
    ambientGain.connect(ambientAnalyser);
    ambientAnalyser.connect(fxBus.dryInput);
    this.ambientGain = ambientGain;
    this.ambientAnalyser = ambientAnalyser;

    const effectiveTones = getEffectiveToneLayers(config);
    const primaryToneHz = effectiveTones[0]?.hz ?? config.carrierHz;
    const audibleCarrierHz = resolveEffectiveCarrierHz(primaryToneHz, config);

    if (config.entrainmentMode === 'binaural') {
      const half = this.currentModHz * 0.5;
      this.leftVoice = buildResonantVoice(ctx, Math.max(30, audibleCarrierHz - half), 'pure', entrainmentGain, now, -1);
      this.rightVoice = buildResonantVoice(ctx, audibleCarrierHz + half, 'pure', entrainmentGain, now, 1);
    } else if (config.entrainmentMode === 'monaural') {
      const half = this.currentModHz * 0.5;
      this.leftVoice = buildResonantVoice(ctx, Math.max(30, audibleCarrierHz - half), 'pure', entrainmentGain, now, 0);
      this.rightVoice = buildResonantVoice(ctx, audibleCarrierHz + half, 'pure', entrainmentGain, now, 0);
    } else if (config.entrainmentMode === 'isochronic') {
      const isoCarrierGain = ctx.createGain();
      isoCarrierGain.gain.setValueAtTime(0.56, now);
      isoCarrierGain.connect(entrainmentGain);

      const isoLfo = ctx.createOscillator();
      isoLfo.type = 'sine';
      isoLfo.frequency.setValueAtTime(Math.max(0.5, this.currentModHz), now);

      const isoLfoDepth = ctx.createGain();
      isoLfoDepth.gain.setValueAtTime(0.42, now);
      isoLfo.connect(isoLfoDepth);
      isoLfoDepth.connect(isoCarrierGain.gain);
      isoLfo.start(now);

      this.leftVoice = buildResonantVoice(ctx, audibleCarrierHz, config.voicing, isoCarrierGain, now, 0);
      this.isoLfo = isoLfo;
    }

    // Clean, undistorted full-bandwidth stereo ambient/R2 bus (no Direct Track amplitude chopping)
    const ambientInputNode = ctx.createGain();
    ambientInputNode.gain.setValueAtTime(1.0, now);
    ambientInputNode.connect(ambientGain);

    // 3D Spatial Audio Orbit Bus (HRTF PannerNode orbiting 360° around the listener)
    const orbitInputNode = ctx.createGain();
    orbitInputNode.gain.setValueAtTime(1.0, now);

    const orbitDryGain = ctx.createGain();
    orbitDryGain.gain.setValueAtTime(config.spatialOrbitEnabled ? 0.25 : 1.0, now);
    orbitInputNode.connect(orbitDryGain);
    orbitDryGain.connect(ambientInputNode);

    const orbitWetGain = ctx.createGain();
    orbitWetGain.gain.setValueAtTime(config.spatialOrbitEnabled ? 0.85 : 0.0001, now);

    if (typeof ctx.createPanner === 'function') {
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1.0;
      panner.maxDistance = 20.0;
      panner.rolloffFactor = 0.7;
      panner.positionX?.setValueAtTime(0, now);
      panner.positionY?.setValueAtTime(0, now);
      panner.positionZ?.setValueAtTime(-2.2, now);

      orbitInputNode.connect(panner);
      panner.connect(orbitWetGain);
      orbitWetGain.connect(ambientInputNode);
      this.orbitPanner = panner;
    } else {
      orbitInputNode.connect(orbitWetGain);
      orbitWetGain.connect(ambientInputNode);
    }

    // Post-fader carrier spatial orbit tap (scales 100% with carrierGain; 0% = true mute!)
    const carrierOrbitTap = ctx.createGain();
    carrierOrbitTap.gain.setValueAtTime(0.14, now);
    carrierGain.connect(carrierOrbitTap);
    carrierOrbitTap.connect(orbitInputNode);
    this.carrierOrbitTap = carrierOrbitTap;

    this.ambientInputNode = ambientInputNode;
    this.orbitInputNode = orbitInputNode;
    this.orbitDryGain = orbitDryGain;
    this.orbitWetGain = orbitWetGain;
    this.orbitAngleRad = 0;
    this.lastBreathPhaseIdx = -1;

    // Mount 1..4 equal-power normalized carrier tone layers (with subtle 3D orbit tap)
    this.syncToneLayersLive(config, now);

    this.activeAmbientHandle = await this.mountAmbientSource(
      ctx,
      config.trackId,
      ambientInputNode,
      fxBus,
      audibleCarrierHz,
      now,
      {
        fadeInSec: 0.45,
        elapsedOffsetSec: this.elapsedOffsetSec,
      }
    );
    if (seq !== this.startSeq) {
      this.activeAmbientHandle?.stop();
      this.activeAmbientHandle = null;
      return;
    }

    // Mount up to 2 secondary procedural atmosphere layers
    this.syncSecondaryLayersLive(config.secondaryLayers, audibleCarrierHz);

    this.isPlaying = true;
    this.lastAutomationCtxTime = ctx.currentTime;
    this.scheduleAutomationTimer();
  }

  private updateAutomationTick(): void {
    if (!this.isPlaying || !this.ctx || !this.activeConfig) return;

    const now = this.ctx.currentTime;
    const tickDt = Math.max(0.01, Math.min(2.0, now - this.lastAutomationCtxTime));
    this.lastAutomationCtxTime = now;
    const elapsed = this.elapsedOffsetSec + (now - this.playStartCtxTime);
    const dur = Math.max(1, this.activeConfig.durationSec);

    let modHz: number;

    if (this.groundingActive) {
      const gElapsed = now - this.groundingStartCtxTime;
      if (gElapsed >= this.groundingDurationSec) {
        this.stop(true);
        this.onEndedCallback?.();
        return;
      }
      const gp = Math.max(0, Math.min(1, gElapsed / this.groundingDurationSec));
      const rampT = Math.min(1, gp / 0.65);
      const smooth = 0.5 - 0.5 * Math.cos(Math.PI * rampT);
      modHz = this.groundingStartHz + (10.5 - this.groundingStartHz) * smooth;

      const toneSoften = Math.max(0.0001, 1.0 - Math.max(0, (gp - 0.42) / 0.48));
      const masterFade = Math.max(0.0001, 1.0 - Math.max(0, (gp - 0.58) / 0.42));
      this.carrierGain?.gain.setTargetAtTime(computeCarrierMasterGain(this.activeConfig.carrierVolume) * toneSoften, now, 0.12);
      this.entrainmentGain?.gain.setTargetAtTime(this.activeConfig.entrainmentVolume * 0.4 * toneSoften, now, 0.12);
      this.masterGain?.gain.setTargetAtTime(this.activeConfig.masterVolume * 0.72 * masterFade, now, 0.12);
    } else {
      if (elapsed >= dur) {
        this.stop(true);
        this.onEndedCallback?.();
        return;
      }
      const progress = elapsed / dur;
      modHz = evaluateEntrainmentHz(this.activeConfig.entrainmentCurve, progress, {
        dynamicDrift: this.activeConfig.dynamicDrift,
        brainwaveState: this.activeConfig.brainwaveState,
      });

      const remainingSec = dur - elapsed;
      if (this.activeConfig.sleepFadeEnabled && this.masterGain) {
        const fadeWin = Math.min(SLEEP_FADE_WINDOW_SEC, dur * 0.5);
        if (remainingSec <= fadeWin) {
          const sleepGain = computeSleepFadeGain(remainingSec, fadeWin);
          this.masterGain.gain.setTargetAtTime(
            Math.max(0.0001, this.activeConfig.masterVolume * 0.72 * sleepGain),
            now,
            0.12
          );
        }
      } else if (remainingSec <= 3.0 && this.masterGain) {
        const fadeFactor = Math.max(0.0001, remainingSec / 3.0);
        this.masterGain.gain.setTargetAtTime(this.activeConfig.masterVolume * 0.72 * fadeFactor, now, 0.08);
      }
    }

    this.currentModHz = modHz;
    const audibleCarrierHz = resolveEffectiveCarrierHz(this.activeConfig.carrierHz, this.activeConfig);
    const half = modHz * 0.5;

    if (this.activeConfig.entrainmentMode === 'binaural' || this.activeConfig.entrainmentMode === 'monaural') {
      if (this.leftVoice) {
        this.leftVoice.oscillators.forEach((osc, i) => {
          osc.frequency.setTargetAtTime(
            Math.max(25, (audibleCarrierHz - half) * this.leftVoice!.ratios[i]),
            now,
            0.08
          );
        });
      }
      if (this.rightVoice) {
        this.rightVoice.oscillators.forEach((osc, i) => {
          osc.frequency.setTargetAtTime(
            Math.max(25, (audibleCarrierHz + half) * this.rightVoice!.ratios[i]),
            now,
            0.08
          );
        });
      }
    }

    if (this.isoLfo) {
      this.isoLfo.frequency.setTargetAtTime(Math.max(0.5, modHz), now, 0.08);
    }

    // 3D HRTF Spatial Audio Orbit smooth 360° motion (scales cleanly across 50ms foreground / 1000ms background ticks)
    if (this.orbitPanner && this.activeConfig.spatialOrbitEnabled) {
      const omega = this.getOrbitAngularVelocity(this.activeConfig.spatialOrbitSpeed);
      this.orbitAngleRad = (this.orbitAngleRad + omega * tickDt) % (Math.PI * 2);
      const radius = 2.4;
      const x = Math.sin(this.orbitAngleRad) * radius;
      const y = Math.sin(this.orbitAngleRad * 0.5) * 0.3;
      const z = -Math.cos(this.orbitAngleRad) * radius;
      if (this.orbitPanner.positionX && this.orbitPanner.positionY && this.orbitPanner.positionZ) {
        this.orbitPanner.positionX.setTargetAtTime(x, now, 0.06);
        this.orbitPanner.positionY.setTargetAtTime(y, now, 0.06);
        this.orbitPanner.positionZ.setTargetAtTime(z, now, 0.06);
      } else {
        this.orbitPanner.setPosition(x, y, z);
      }
    }

    // Breath Pacer Transitions: Soft Phase Chime + Eyes-Closed Haptic Cues (Android/mobile)
    if (
      this.activeConfig.breathPacer !== 'off' &&
      (this.activeConfig.breathPhaseChime || this.activeConfig.breathHaptics) &&
      !this.groundingActive
    ) {
      const bState = evaluateBreathPacer(this.activeConfig.breathPacer, elapsed);
      if (this.lastBreathPhaseIdx !== -1 && bState.phaseIndex !== this.lastBreathPhaseIdx) {
        if (this.activeConfig.breathPhaseChime && this.fxBus && this.masterGain) {
          const scale = buildHarmonicPentatonicScale(audibleCarrierHz);
          const noteHz =
            bState.phase === 'inhale'
              ? scale[3] * 2.0 // luminous fifth rise on inhale
              : bState.phase === 'exhale'
                ? scale[0] * 2.0 // warm root release on exhale
                : scale[2] * 2.0; // gentle third whisper on hold
          triggerAmbientChime(
            this.ctx,
            this.fxBus.dryInput,
            this.fxBus.wetSend,
            this.fxBus.shimmerSend,
            noteHz,
            now + 0.02,
            bState.phase === 'inhale' ? -0.35 : 0.35,
            false
          );
        }
        if (this.activeConfig.breathHaptics && supportsHapticVibration()) {
          try {
            navigator.vibrate(getBreathHapticPattern(bState.phase));
          } catch {
            // ignore unsupported vibration errors
          }
        }
      }
      this.lastBreathPhaseIdx = bState.phaseIndex;
    }
  }

  public updateLiveConfig(next: SessionConfig): void {
    const prev = this.activeConfig;
    this.activeConfig = { ...next, entrainmentCurve: { ...next.entrainmentCurve } };
    if (!this.isPlaying || !this.ctx || !prev) return;

    if (
      prev.voicing !== next.voicing ||
      prev.entrainmentMode !== next.entrainmentMode ||
      prev.keyLockHarmonics !== next.keyLockHarmonics
    ) {
      const elapsed = this.getElapsedSec();
      const pos = this.activeAmbientHandle?.getPlaybackPosition?.();
      if (pos) {
        this.selectedMovementIdx = pos.movementIndex;
        this.movementOffsetSec = pos.movementOffsetSec;
      }
      void this.start(next, elapsed, this.onEndedCallback ?? undefined);
      return;
    }

    if (prev.trackId !== next.trackId) {
      this.activeSuiteTrackId = next.trackId;
      this.selectedMovementIdx = 0;
      this.movementOffsetSec = 0;
      void this.hotSwapAmbientTrack(next.trackId);
    }

    const now = this.ctx.currentTime;
    if (!this.groundingActive) {
      this.masterGain?.gain.setTargetAtTime(Math.max(0.0001, next.masterVolume * 0.72), now, 0.06);
      this.carrierGain?.gain.setTargetAtTime(computeCarrierMasterGain(next.carrierVolume), now, 0.03);
      this.entrainmentGain?.gain.setTargetAtTime(next.entrainmentVolume * 0.4, now, 0.06);
    }
    this.ambientGain?.gain.setTargetAtTime(next.ambientVolume * 0.8, now, 0.06);

    const nextLayers = getEffectiveToneLayers(next);
    const primaryHz = nextLayers[0]?.hz ?? next.carrierHz;
    const audibleCarrierHz = resolveEffectiveCarrierHz(primaryHz, next);
    this.syncToneLayersLive(next, now);

    if (next.entrainmentMode === 'isochronic' && this.leftVoice) {
      this.glideVoiceFrequency(this.leftVoice, audibleCarrierHz, now, 0.05);
    }

    // Live 3D Spatial Orbit toggle smoothing
    if (this.orbitDryGain && this.orbitWetGain) {
      this.orbitDryGain.gain.setTargetAtTime(next.spatialOrbitEnabled ? 0.25 : 1.0, now, 0.25);
      this.orbitWetGain.gain.setTargetAtTime(next.spatialOrbitEnabled ? 0.85 : 0.0001, now, 0.25);
    }

    // Live 3-Layer Soundscape Blender sync (1.5s fade-in/out on layer add/remove/swap)
    this.syncSecondaryLayersLive(next.secondaryLayers, audibleCarrierHz);

    this.updateAutomationTick();
  }

  public getElapsedSec(): number {
    if (!this.isPlaying || !this.ctx) return this.elapsedOffsetSec;
    return this.elapsedOffsetSec + (this.ctx.currentTime - this.playStartCtxTime);
  }

  public pause(): number {
    const elapsed = this.getElapsedSec();
    const pos = this.activeAmbientHandle?.getPlaybackPosition?.();
    if (pos) {
      this.selectedMovementIdx = pos.movementIndex;
      this.movementOffsetSec = pos.movementOffsetSec;
    }
    this.stop(false);
    this.elapsedOffsetSec = elapsed;
    return elapsed;
  }

  public stop(resetOffset = true): void {
    this.pauseKeepAlive();
    if (this.ctx && this.masterGain && this.isPlaying) {
      const now = this.ctx.currentTime;
      try {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(0.0001, now, 0.04);
      } catch {
        // ignore
      }
    }
    this.isPlaying = false;
    this.groundingActive = false;
    if (resetOffset) {
      this.elapsedOffsetSec = 0;
      this.selectedMovementIdx = 0;
      this.movementOffsetSec = 0;
    }
    this.teardownGraph();
  }

  public getPlaybackTelemetry(fallbackConfig: SessionConfig): PlaybackTelemetry {
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    const dt = Math.max(0, Math.min(0.1, now - this.lastTickCtxTime));
    this.lastTickCtxTime = now;

    const cfg = this.activeConfig ?? fallbackConfig;
    const durationSec = Math.max(1, cfg.durationSec);
    const elapsedSec = this.isPlaying
      ? Math.min(
          durationSec,
          this.elapsedOffsetSec + (this.ctx ? this.ctx.currentTime - this.playStartCtxTime : 0)
        )
      : this.elapsedOffsetSec;
    const progress01 = Math.max(0, Math.min(1, elapsedSec / durationSec));
    const modHz = this.isPlaying
      ? this.currentModHz
      : evaluateEntrainmentHz(cfg.entrainmentCurve, progress01, {
          dynamicDrift: cfg.dynamicDrift,
          brainwaveState: cfg.brainwaveState,
        });

    const effectiveHz = this.isPlaying ? modHz : Math.min(modHz, 1.5);
    this.phaseRad = (this.phaseRad + 2 * Math.PI * effectiveHz * dt) % (Math.PI * 2048);

    let fftEnergy = 0;
    let bassEnergy = 0;
    let midEnergy = 0;
    let trebleEnergy = 0;
    let musicRippleSample = 0;

    if (this.isPlaying && this.analyser && !this.backgroundMode) {
      this.analyser.getByteFrequencyData(this.freqBins);
      const len = this.freqBins.length;
      let sum = 0, bass = 0, mid = 0, treble = 0;
      for (let i = 0; i < len; i++) {
        const v = this.freqBins[i] / 255;
        sum += v;
        if (i < 12) bass += v;
        else if (i < 48) mid += v;
        else treble += v;
      }
      fftEnergy = sum / len;
      bassEnergy = bass / 12;
      midEnergy = mid / 36;
      trebleEnergy = treble / Math.max(1, len - 48);

      // Extract real low/mid-band time-domain ripple displacement + parabolic FFT dominant pitch from ambient bus
      const rippleSource = this.ambientAnalyser ?? this.analyser;
      if (this.timeBins.length !== rippleSource.fftSize) {
        this.timeBins = new Uint8Array(new ArrayBuffer(rippleSource.fftSize));
      }
      rippleSource.getByteTimeDomainData(this.timeBins);
      // Average first 16 samples as a natural low-pass filter for smooth physical water/sand drive
      let waveAcc = 0;
      const tapCount = Math.min(16, this.timeBins.length);
      for (let k = 0; k < tapCount; k++) {
        waveAcc += (this.timeBins[k] - 128) / 128;
      }
      const lpWave = tapCount > 0 ? waveAcc / tapCount : 0;
      musicRippleSample = Math.max(-1, Math.min(1, lpWave * 2.4 + (bassEnergy * 0.65 + midEnergy * 0.35) * Math.sin(now * 14.0)));

      // Lightweight (< 0.05 ms) parabolic FFT pitch tracker on ambient bus (melodies / handpan / MP3)
      if (this.ambientFreqBins.length !== rippleSource.frequencyBinCount) {
        this.ambientFreqBins = new Uint8Array(new ArrayBuffer(rippleSource.frequencyBinCount));
      }
      rippleSource.getByteFrequencyData(this.ambientFreqBins);
      const pitchEst = estimateParabolicPitchHz(
        this.ambientFreqBins,
        this.ctx?.sampleRate ?? 44100,
        rippleSource.fftSize,
        {
          minHz: 85,
          maxHz: 1250,
          prevHz: this.trackedMusicHz,
          smoothing: 0.14,
        }
      );
      if (pitchEst.confidence > 0.06) {
        this.trackedMusicHz = pitchEst.hz;
      }
      this.trackedMusicConfidence = this.trackedMusicConfidence * 0.84 + pitchEst.confidence * 0.16;
      this.trackedMusicEnergy = this.trackedMusicEnergy * 0.80 + pitchEst.energy * 0.20;
    } else {
      this.trackedMusicConfidence *= 0.85;
      this.trackedMusicEnergy *= 0.85;
    }

    const gElapsed =
      this.groundingActive && this.ctx ? Math.max(0, this.ctx.currentTime - this.groundingStartCtxTime) : 0;
    const gProgress = this.groundingActive ? Math.max(0, Math.min(1, gElapsed / this.groundingDurationSec)) : 0;
    const gRemaining = this.groundingActive ? Math.max(0, this.groundingDurationSec - gElapsed) : 0;

    const breath = evaluateBreathPacer(cfg.breathPacer, this.isPlaying ? elapsedSec : now);

    const streamDiag = this.getStreamingDiagnostics();
    const layers = getEffectiveToneLayers(cfg);
    const norm = computeToneLayerNormalization(layers);
    const activeTones = layers
      .map((l, idx) => ({
        hz:
          this.isPlaying && this.toneLayerVoices[idx]
            ? this.toneLayerVoices[idx].hz
            : l.hz < 20
              ? SCHUMANN_AUDIBLE_CARRIER_HZ
              : l.hz,
        amp: norm.effectiveLevels[idx] ?? 0,
      }))
      .filter((t) => t.amp > 0.001)
      .slice(0, 4);

    return {
      isPlaying: this.isPlaying,
      audioCurrentTime: now,
      elapsedSec,
      durationSec,
      progress01,
      currentModHz: modHz,
      phaseRad: this.phaseRad,
      fftEnergy,
      bassEnergy,
      midEnergy,
      trebleEnergy,
      grounding: {
        active: this.groundingActive,
        durationSec: this.groundingDurationSec,
        remainingSec: gRemaining,
        progress01: gProgress,
        targetHueDeg: 38,
      },
      breath,
      activeMovementIndex: this.activeAmbientHandle?.getActiveTrackIndex?.() ?? this.selectedMovementIdx,
      streamCurrentTimeSec: streamDiag.currentTime,
      streamDurationSec: streamDiag.duration,
      streamReadyState: streamDiag.readyState,
      streamPaused: streamDiag.paused,
      ambientRms: streamDiag.ambientRms,
      musicRippleSample,
      trackedMusicHz: this.trackedMusicHz,
      trackedMusicConfidence: this.trackedMusicConfidence,
      musicEnergy: this.trackedMusicEnergy,
      carrierAudible: cfg.carrierVolume > 0.015 && cfg.masterVolume > 0.01,
      activeTones:
        activeTones.length > 0
          ? activeTones
          : [{ hz: cfg.carrierHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : cfg.carrierHz, amp: 1.0 }],
    };
  }

  /**
   * Touch-to-Resonate interactive plate tap: strikes a delicate, key-matched physical-modeled
   * Tibetan Singing Bowl into the 6s cathedral reverb FX bus (protected by 30 Hz DC blocker + -1 dB limiter).
   */
  public triggerInteractiveBowlTap(config: SessionConfig, panNormalized = 0): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastBowlTapMs < 140) return;
    this.lastBowlTapMs = nowMs;

    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      let fx = this.isPlaying ? this.fxBus : null;
      if (!fx) {
        if (!this.tapFxBus) {
          const tapMaster = ctx.createGain();
          tapMaster.gain.setValueAtTime(Math.max(0.25, config.masterVolume * 0.58), ctx.currentTime);
          const dcBlocker = ctx.createBiquadFilter();
          dcBlocker.type = 'highpass';
          dcBlocker.frequency.setValueAtTime(DC_BLOCKER_HZ, ctx.currentTime);
          dcBlocker.Q.setValueAtTime(0.707, ctx.currentTime);
          const limiter = ctx.createDynamicsCompressor();
          limiter.threshold.setValueAtTime(MASTER_LIMITER_THRESHOLD_DB, ctx.currentTime);
          limiter.knee.setValueAtTime(4, ctx.currentTime);
          limiter.ratio.setValueAtTime(12, ctx.currentTime);
          limiter.attack.setValueAtTime(0.003, ctx.currentTime);
          limiter.release.setValueAtTime(0.12, ctx.currentTime);
          tapMaster.connect(dcBlocker);
          dcBlocker.connect(limiter);
          limiter.connect(ctx.destination);
          this.tapFxBus = buildMasterAmbienceBus(ctx, tapMaster, ctx.currentTime);
        }
        fx = this.tapFxBus;
      }

      // Compute consonant key-matched fundamental from active R2 suite key or carrier Hz
      const suite = PREBUILT_SESSIONS.find((s) => s.id === config.trackId);
      const rawHz = config.carrierHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : config.carrierHz;
      const aligned = computeKeyLockAlignment(rawHz, suite?.musicalKey ?? null);
      // Map horizontal tap position [-1..1] across a warm 5-note pentatonic bowl register (~180..440 Hz)
      let baseRoot = aligned.rootHz;
      while (baseRoot > 340) baseRoot *= 0.5;
      while (baseRoot < 150) baseRoot *= 2.0;
      const scale = buildHarmonicPentatonicScale(baseRoot);
      const safePan = Math.max(-0.85, Math.min(0.85, panNormalized));
      const idx = Math.max(0, Math.min(scale.length - 1, Math.round(((safePan + 0.85) / 1.7) * (scale.length - 1))));
      const bowlHz = scale[idx] ?? baseRoot;

      triggerPhysicalSingingBowl(
        ctx,
        fx.dryInput,
        fx.wetSend,
        fx.shimmerSend,
        bowlHz,
        ctx.currentTime + 0.008,
        safePan * 0.72,
        () => Math.random()
      );
    } catch {
      // ignore if audio context cannot unlock yet
    }
  }

  /**
   * Render the complete mixed session (including 6s Cathedral Reverb, Shimmer Ping-Pong Delay,
   * mastering warmth, any of the 8 studio scenes or stitched 1..4 local tracks, carrier + entrainment)
   * offline at 44,100 Hz stereo MP3.
   */
  public async renderOfflineMp3(
    config: SessionConfig,
    options: {
      durationSecOverride?: number;
      kbps?: number;
      onStage?: (stage: 'rendering' | 'encoding', progressPct: number) => void;
      signal?: AbortSignal;
    } = {}
  ): Promise<EncodedMp3Result> {
    const sampleRate = 44100;
    const durationSec = Math.max(5, Math.round(options.durationSecOverride ?? config.durationSec));
    const totalFrames = Math.ceil(durationSec * sampleRate);

    options.onStage?.('rendering', 5);
    const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

    const masterGain = offline.createGain();
    const peakMaster = Math.max(0.0001, config.masterVolume * 0.78);
    const fadeIn = Math.min(3.0, durationSec * 0.1);
    const fadeOut = Math.min(4.0, durationSec * 0.15);

    masterGain.gain.setValueAtTime(0.0001, 0);
    masterGain.gain.linearRampToValueAtTime(peakMaster, fadeIn);
    if (config.sleepFadeEnabled) {
      const fadeWin = Math.min(SLEEP_FADE_WINDOW_SEC, durationSec * 0.5);
      const fadeStart = Math.max(fadeIn, durationSec - fadeWin);
      masterGain.gain.setValueAtTime(peakMaster, fadeStart);
      const steps = 24;
      for (let i = 1; i <= steps; i++) {
        const rem = fadeWin * (1 - i / steps);
        const g = Math.max(0.0001, peakMaster * computeSleepFadeGain(rem, fadeWin));
        masterGain.gain.linearRampToValueAtTime(g, fadeStart + (fadeWin * i) / steps);
      }
    } else {
      masterGain.gain.setValueAtTime(peakMaster, Math.max(fadeIn, durationSec - fadeOut));
      masterGain.gain.linearRampToValueAtTime(0.0001, durationSec);
    }

    const dcBlocker = offline.createBiquadFilter();
    dcBlocker.type = 'highpass';
    dcBlocker.frequency.setValueAtTime(DC_BLOCKER_HZ, 0);
    dcBlocker.Q.setValueAtTime(0.707, 0);

    const limiter = offline.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(MASTER_LIMITER_THRESHOLD_DB, 0);
    limiter.knee.setValueAtTime(4, 0);
    limiter.ratio.setValueAtTime(12, 0);
    limiter.attack.setValueAtTime(0.003, 0);
    limiter.release.setValueAtTime(0.12, 0);
    masterGain.connect(dcBlocker);
    dcBlocker.connect(limiter);
    limiter.connect(offline.destination);

    // Identical Master Ambience FX Bus in OfflineAudioContext
    const fxBus = buildMasterAmbienceBus(offline, masterGain, 0);

    const carrierGain = offline.createGain();
    carrierGain.gain.setValueAtTime(computeCarrierMasterGain(config.carrierVolume), 0);
    carrierGain.connect(fxBus.dryInput);
    const offlineCarrierReverbSend = offline.createGain();
    offlineCarrierReverbSend.gain.setValueAtTime(config.keyLockHarmonics ? 0.28 : 0.22, 0);
    carrierGain.connect(offlineCarrierReverbSend);
    offlineCarrierReverbSend.connect(fxBus.wetSend);

    const entrainmentGain = offline.createGain();
    entrainmentGain.gain.setValueAtTime(config.entrainmentVolume * 0.4, 0);
    entrainmentGain.connect(masterGain);

    const ambientGain = offline.createGain();
    ambientGain.gain.setValueAtTime(config.ambientVolume * 0.8, 0);
    ambientGain.connect(fxBus.dryInput);

    const offlineTones = getEffectiveToneLayers(config);
    const offlineNorm = computeToneLayerNormalization(offlineTones);
    const primaryOfflineHz = offlineTones[0]?.hz ?? config.carrierHz;
    const audibleCarrierHz = resolveEffectiveCarrierHz(primaryOfflineHz, config);
    offlineTones.forEach((layer, idx) => {
      const eff = offlineNorm.effectiveLevels[idx] ?? 0;
      if (eff <= 0.001) return;
      const layerGain = offline.createGain();
      layerGain.gain.setValueAtTime(eff, 0);
      layerGain.connect(carrierGain);
      const pan = offlineTones.length <= 1 ? 0 : (idx / Math.max(1, offlineTones.length - 1) - 0.5) * 0.44;
      const hz = resolveEffectiveCarrierHz(layer.hz, config);
      buildResonantVoice(
        offline,
        hz,
        config.voicing,
        layerGain,
        0,
        pan,
        Boolean(config.keyLockHarmonics)
      );
    });

    const scheduleCurve = (
      curve: EntrainmentCurve,
      drift: boolean,
      state: BrainwaveStateId,
      apply: (t: number, hz: number) => void
    ) => {
      const steps = Math.max(8, Math.min(2400, Math.ceil(durationSec * 2)));
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * durationSec;
        const hz = evaluateEntrainmentHz(curve, i / steps, {
          dynamicDrift: drift,
          brainwaveState: state,
        });
        apply(t, hz);
      }
    };

    const startHz = evaluateEntrainmentHz(config.entrainmentCurve, 0, {
      dynamicDrift: config.dynamicDrift,
      brainwaveState: config.brainwaveState,
    });

    if (config.entrainmentMode === 'binaural' || config.entrainmentMode === 'monaural') {
      const panL = config.entrainmentMode === 'binaural' ? -1 : 0;
      const panR = config.entrainmentMode === 'binaural' ? 1 : 0;
      const left = buildResonantVoice(
        offline,
        Math.max(30, audibleCarrierHz - startHz * 0.5),
        'pure',
        entrainmentGain,
        0,
        panL
      );
      const right = buildResonantVoice(
        offline,
        audibleCarrierHz + startHz * 0.5,
        'pure',
        entrainmentGain,
        0,
        panR
      );

      scheduleCurve(config.entrainmentCurve, config.dynamicDrift, config.brainwaveState, (t, hz) => {
        const half = hz * 0.5;
        left.oscillators[0].frequency.linearRampToValueAtTime(Math.max(25, audibleCarrierHz - half), t);
        right.oscillators[0].frequency.linearRampToValueAtTime(Math.max(25, audibleCarrierHz + half), t);
      });
    } else if (config.entrainmentMode === 'isochronic') {
      const isoGain = offline.createGain();
      isoGain.gain.setValueAtTime(0.56, 0);
      isoGain.connect(entrainmentGain);

      const isoLfo = offline.createOscillator();
      isoLfo.type = 'sine';
      isoLfo.frequency.setValueAtTime(Math.max(0.5, startHz), 0);
      scheduleCurve(config.entrainmentCurve, config.dynamicDrift, config.brainwaveState, (t, hz) => {
        isoLfo.frequency.linearRampToValueAtTime(Math.max(0.5, hz), t);
      });

      const isoDepth = offline.createGain();
      isoDepth.gain.setValueAtTime(0.42, 0);
      isoLfo.connect(isoDepth);
      isoDepth.connect(isoGain.gain);
      isoLfo.start(0);

      buildResonantVoice(offline, audibleCarrierHz, config.voicing, isoGain, 0, 0);
    }

    // Clean, undistorted full-bandwidth stereo ambient/R2 bus (no Direct Track amplitude chopping)
    await this.mountAmbientSource(offline, config.trackId, ambientGain, fxBus, audibleCarrierHz, 0, {
      fadeInSec: 0,
      offlineDurationSec: durationSec,
    });

    // Offline Multi-Layer Soundscape Blender (up to 2 secondary procedural layers) + Stereo Orbit parity
    const activeSecondary = config.secondaryLayers
      .slice(0, 2)
      .filter((l) => l.enabled && l.sceneId && l.sceneId !== 'scene-none' && l.volume > 0.001);

    if (activeSecondary.length > 0) {
      let secondaryDest: AudioNode = ambientGain;
      if (config.spatialOrbitEnabled && typeof offline.createStereoPanner === 'function') {
        const orbitStereo = offline.createStereoPanner();
        orbitStereo.pan.setValueAtTime(0, 0);
        const orbitLfo = offline.createOscillator();
        orbitLfo.type = 'sine';
        const periodSec =
          config.spatialOrbitSpeed === 'gentle' ? 36 : config.spatialOrbitSpeed === 'hypnotic' ? 20 : 12;
        orbitLfo.frequency.setValueAtTime(1 / periodSec, 0);
        const orbitDepth = offline.createGain();
        orbitDepth.gain.setValueAtTime(0.82, 0);
        orbitLfo.connect(orbitDepth);
        orbitDepth.connect(orbitStereo.pan);
        orbitLfo.start(0);
        orbitStereo.connect(ambientGain);
        secondaryDest = orbitStereo;
      }

      for (const layer of activeSecondary) {
        const sceneItem = PROCEDURAL_SCENES.find((s) => s.id === layer.sceneId);
        if (!sceneItem || sceneItem.sceneKind === 'none') continue;
        const layerGain = offline.createGain();
        layerGain.gain.setValueAtTime(layer.volume * 0.9, 0);
        layerGain.connect(secondaryDest);
        buildProceduralSceneRig(offline, sceneItem.sceneKind, layerGain, fxBus, audibleCarrierHz, 0, {
          fadeInSec: 0,
          offlineDurationSec: durationSec,
        });
      }
    }

    if (options.signal?.aborted) {
      throw new DOMException('Export cancelled', 'AbortError');
    }

    options.onStage?.('rendering', 35);
    const renderedBuffer = await offline.startRendering();
    options.onStage?.('rendering', 100);

    return encodeAudioBufferToMp3(renderedBuffer, {
      kbps: options.kbps ?? 192,
      signal: options.signal,
      onProgress: (pct) => options.onStage?.('encoding', pct),
    });
  }
}

export const sharedAudioEngine = new ResonantAudioEngine();
if (import.meta.env?.DEV && typeof window !== 'undefined') {
  (window as unknown as { __satoriAudio?: ResonantAudioEngine }).__satoriAudio = sharedAudioEngine;
}

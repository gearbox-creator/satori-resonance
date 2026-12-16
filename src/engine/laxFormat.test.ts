import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LAX_DEFAULT_MP3_SAMPLE_RATE,
  LAX_FORMAT_VERSION,
  WHITE_SWATCH,
  autoGenerateLightJourney,
  deciHzToHz,
  hsvToHex,
  parseLaxBinary,
  pctToU8,
  pitchIndexToHz,
  sanitizeLaxmanFilename,
  serializeLaxBinary,
  u8ToPct,
} from './laxFormat';
import { stitchStereoChannelsEqualPower } from './mp3Encoder';
import { DEFAULT_SESSION_CONFIG, evaluateBreathPacer } from '../data/presets';
import { decodePresetHash, encodePresetHash } from './shareCodec';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SESSIONS_DIR = path.resolve(__dirname, '../../../Sessions');

describe('Laxman v0.42 binary format round-trip suite', () => {
  const sessionFiles = fs
    .readdirSync(SESSIONS_DIR)
    .filter((f) => f.toLowerCase().endsWith('.lax') || f.toLowerCase().endsWith('.rax'))
    .sort();

  it('discovers all 23 .lax and .rax session files in ../Sessions/', () => {
    expect(sessionFiles.length).toBe(23);
  });

  it.each(sessionFiles)('round-trips %s byte-for-byte (raw and UI-unit modes)', (filename) => {
    const filePath = path.join(SESSIONS_DIR, filename);
    const original = new Uint8Array(fs.readFileSync(filePath));

    const parsed = parseLaxBinary(original);
    expect(parsed.version).toBe(LAX_FORMAT_VERSION);
    expect(parsed.segments.length).toBeGreaterThan(0);

    const reserializedRaw = serializeLaxBinary(parsed, { viaUiUnits: false });
    expect(Buffer.compare(Buffer.from(reserializedRaw), Buffer.from(original))).toBe(0);

    const reserializedUi = serializeLaxBinary(parsed, { viaUiUnits: true });
    expect(Buffer.compare(Buffer.from(reserializedUi), Buffer.from(original))).toBe(0);
  });

  it('matches LaxEdit IEEE-754 0..100% quantization (50% -> 0x7F = 127)', () => {
    expect(pctToU8(50)).toBe(0x7f);
    expect(u8ToPct(0x7f)).toBe(50);
    expect(pctToU8(100)).toBe(0xff);
    expect(pctToU8(0)).toBe(0x00);
  });

  it('maps pitch index 45 (a\') to 440.0 Hz and index 0 (C,) to C1 (32.70 Hz)', () => {
    expect(pitchIndexToHz(45)).toBeCloseTo(440.0, 5);
    expect(pitchIndexToHz(0)).toBeCloseTo(32.7032, 3);
    expect(pitchIndexToHz(48)).toBeCloseTo(523.2511, 3);
  });

  it('provides White swatch helper (H=0, S=0, V=255 -> #FFFFFF) and ASCII filename sanitizer', () => {
    expect(WHITE_SWATCH).toEqual({ hue: 0, saturation: 0, value: 255 });
    expect(hsvToHex(WHITE_SWATCH.hue, WHITE_SWATCH.saturation, WHITE_SWATCH.value)).toBe('#FFFFFF');

    expect(sanitizeLaxmanFilename('Übung 528Hz — Deep Flow!.mp3', '.lax')).toBe('Ubung_528Hz_Deep_Flow.lax');
    expect(sanitizeLaxmanFilename('C:\\Music\\My Track (2026).wav', '.mp3')).toBe('My_Track_2026.mp3');
  });

  it('auto-generates a valid MP3-paired light journey with exact 12-byte 44100 Hz trailer', () => {
    const generated = autoGenerateLightJourney({
      title: '528 Hz Heart Journey',
      durationSec: 600,
      baseHue: 180,
      curve: { startHz: 11, targetHz: 6, returnHz: 10, rampInPct: 20, holdPct: 60, rampOutPct: 20 },
      mp3Filename: '528 Hz Heart Journey.mp3',
      includeWhiteClimax: true,
    });

    expect(generated.mp3Filename).toBe('528_Hz_Heart_Journey.mp3');
    expect(generated.mp3DurationDs).toBe(6000);
    expect(generated.totalDurationDs).toBe(6000);
    expect(generated.mp3SampleRate).toBe(LAX_DEFAULT_MP3_SAMPLE_RATE);
    expect(generated.segments.every((s) => s.audioPulse === 0)).toBe(true);
    expect(generated.segments[0].startEditable).toBe(false);
    expect(generated.segments.slice(1).every((s) => s.startEditable)).toBe(true);
    expect(generated.segments.some((s) => s.saturation === 0 && s.value === 255)).toBe(true);

    const bytes = serializeLaxBinary(generated);
    const reparsed = parseLaxBinary(bytes);
    expect(reparsed).toEqual(generated);
  });

  it('generates 25–60 non-repeating organic segments for 25-minute Theta sessions', () => {
    const generated = autoGenerateLightJourney({
      title: '25 Min Theta Drift',
      durationSec: 1500,
      baseHue: 268,
      brainwaveState: 'theta',
      dynamicDrift: true,
      curve: { startHz: 10.5, targetHz: 5.8, returnHz: 8.8, rampInPct: 18, holdPct: 64, rampOutPct: 18 },
      mp3Filename: 'Theta_25m.mp3',
    });

    expect(generated.segments.length).toBeGreaterThanOrEqual(25);
    expect(generated.segments.length).toBeLessThanOrEqual(60);
    expect(generated.totalDurationDs).toBe(15000);
    expect(generated.segments.every((s) => s.crossfade)).toBe(true);

    // Ensure middle body is non-repeating (many distinct frequencies & hues, no flat plateau)
    const midStart = Math.floor(generated.segments.length * 0.2);
    const midEnd = Math.floor(generated.segments.length * 0.8);
    const midSlice = generated.segments.slice(midStart, midEnd);
    const uniqueFreqs = new Set(midSlice.map((s) => s.freqDeciHz));
    const uniqueHues = new Set(midSlice.map((s) => s.hue));
    expect(uniqueFreqs.size).toBeGreaterThanOrEqual(8);
    expect(uniqueHues.size).toBeGreaterThanOrEqual(10);

    // Round-trip check
    const bytes = serializeLaxBinary(generated);
    expect(parseLaxBinary(bytes)).toEqual(generated);
  });

  it('applies Fade-to-Black ending for Delta/Sleep sessions', () => {
    const sleep = autoGenerateLightJourney({
      title: 'Delta Rest',
      durationSec: 1200,
      baseHue: 232,
      brainwaveState: 'delta',
      dynamicDrift: true,
      curve: { startHz: 8.5, targetHz: 2.2, returnHz: 1.4, rampInPct: 20, holdPct: 60, rampOutPct: 20 },
    });

    const midSeg = sleep.segments[Math.floor(sleep.segments.length * 0.5)];
    const lastSeg = sleep.segments[sleep.segments.length - 1];
    expect(lastSeg.lightIntensityRaw).toBeLessThan(midSeg.lightIntensityRaw);
    expect(u8ToPct(lastSeg.lightIntensityRaw)).toBeLessThanOrEqual(10);
  });

  it('aligns variable-length segments and modulates brightness to RMS swells in audio-reactive mode', () => {
    // Construct synthetic 180-bucket RMS envelope with distinct loud swells and quiet breaks
    const rms = Array.from({ length: 180 }, (_, i) => {
      const cycle = Math.sin((i / 180) * Math.PI * 10);
      return Math.max(0.08, Math.min(1.0, 0.5 + 0.45 * cycle));
    });

    const choreo = autoGenerateLightJourney({
      title: 'Audio Reactive 20m',
      durationSec: 1200,
      baseHue: 184,
      brainwaveState: 'alpha',
      dynamicDrift: true,
      rmsEnvelope: rms,
      curve: { startHz: 12.0, targetHz: 10.0, returnHz: 11.0, rampInPct: 18, holdPct: 64, rampOutPct: 18 },
      mp3Filename: 'ReactiveTrack.mp3',
    });

    expect(choreo.totalDurationDs).toBe(12000);
    const uniqueDurations = new Set(choreo.segments.map((s) => s.durationDs));
    const uniqueIntensities = new Set(choreo.segments.map((s) => s.lightIntensityRaw));
    expect(uniqueDurations.size).toBeGreaterThan(3);
    expect(uniqueIntensities.size).toBeGreaterThan(5);

    const bytes = serializeLaxBinary(choreo);
    expect(parseLaxBinary(bytes)).toEqual(choreo);
  });

  it('guarantees a warm amber 10–11.5 Hz Grounding Return outro for all non-Sleep states', () => {
    for (const state of ['theta', 'alpha', 'beta', 'gamma'] as const) {
      const journey = autoGenerateLightJourney({
        title: `${state} journey`,
        durationSec: 1200,
        baseHue: 220,
        brainwaveState: state,
        dynamicDrift: true,
        curve: { startHz: 11, targetHz: state === 'gamma' ? 40 : 6, returnHz: 10.8, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      });
      const midSeg = journey.segments[Math.floor(journey.segments.length * 0.5)];
      const lastSeg = journey.segments[journey.segments.length - 1];
      const finalHz = deciHzToHz(lastSeg.freqDeciHz);
      expect(finalHz).toBeGreaterThanOrEqual(10.0);
      expect(finalHz).toBeLessThanOrEqual(11.5);
      // Warm amber/gold hue around 40 deg
      expect(lastSeg.hue).toBeGreaterThanOrEqual(25);
      expect(lastSeg.hue).toBeLessThanOrEqual(55);
      // Lowered intensity at finish
      expect(lastSeg.lightIntensityRaw).toBeLessThan(midSeg.lightIntensityRaw);
    }
  });

  it('stitches multi-track stereo buffers with equal-power crossfade and exact duration math', () => {
    const sr = 1000;
    const lenA = 10000; // 10s
    const lenB = 10000; // 10s
    const fadeSec = 2;  // 2s -> expected stitched total = 18s = 18000 samples

    const aL = new Float32Array(lenA).fill(0.5);
    const aR = new Float32Array(lenA).fill(0.5);
    const bL = new Float32Array(lenB).fill(0.5);
    const bR = new Float32Array(lenB).fill(0.5);

    const stitched = stitchStereoChannelsEqualPower(
      [
        { left: aL, right: aR },
        { left: bL, right: bR },
      ],
      sr,
      fadeSec
    );

    expect(stitched.totalSamples).toBe(18000);
    // At exact midpoint of crossfade: cos(pi/4) + sin(pi/4) = sqrt(2) -> 0.5 * sqrt(2) ~ 0.707 (equal power, no dip!)
    const midOverlapIdx = lenA - 1000;
    expect(stitched.left[midOverlapIdx]).toBeGreaterThan(0.68);
    expect(stitched.left[midOverlapIdx]).toBeLessThan(0.73);
  });

  it('evaluates cosine-eased Breath Pacer phases accurately across all 3 breath patterns', () => {
    expect(evaluateBreathPacer('coherence', 0).phase).toBe('inhale');
    expect(evaluateBreathPacer('coherence', 5.49).value01).toBeGreaterThan(0.99);
    expect(evaluateBreathPacer('coherence', 8.25).phase).toBe('exhale');

    expect(evaluateBreathPacer('box', 5.0).phase).toBe('hold-in');
    expect(evaluateBreathPacer('box', 5.0).value01).toBe(1);
    expect(evaluateBreathPacer('box', 14.0).phase).toBe('hold-out');
    expect(evaluateBreathPacer('box', 14.0).value01).toBe(0);

    expect(evaluateBreathPacer('sleep-478', 8.0).phase).toBe('hold-in');
    expect(evaluateBreathPacer('sleep-478', 15.0).phase).toBe('exhale');
  });

  it('round-trips full session recipes via compact #preset=<base64url> share links', () => {
    const custom = {
      ...DEFAULT_SESSION_CONFIG,
      name: 'Twilight 528 Bowl Sanctuary',
      carrierHz: 528,
      spatialOrbitEnabled: true,
      spatialOrbitSpeed: 'hypnotic' as const,
      breathPacer: 'sleep-478' as const,
      breathPhaseChime: true,
      visualMode: 'sacred' as const,
      sacredGeometryForm: 'merkaba' as const,
      visualPalette: 'cosmic-violet' as const,
      visualSymmetry: 8,
      secondaryLayers: [
        { id: 'l1', sceneId: 'scene-rain', volume: 0.35, enabled: true },
        { id: 'l2', sceneId: 'scene-bowls', volume: 0.42, enabled: true },
      ],
    };

    const hash = encodePresetHash(custom);
    expect(hash.startsWith('#preset=')).toBe(true);
    const decoded = decodePresetHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.name).toBe('Twilight 528 Bowl Sanctuary');
    expect(decoded!.carrierHz).toBe(528);
    expect(decoded!.spatialOrbitEnabled).toBe(true);
    expect(decoded!.spatialOrbitSpeed).toBe('hypnotic');
    expect(decoded!.breathPacer).toBe('sleep-478');
    expect(decoded!.breathPhaseChime).toBe(true);
    expect(decoded!.visualMode).toBe('sacred');
    expect(decoded!.sacredGeometryForm).toBe('merkaba');
    expect(decoded!.visualPalette).toBe('cosmic-violet');
    expect(decoded!.visualSymmetry).toBe(8);
    expect(decoded!.secondaryLayers.length).toBe(2);
    expect(decoded!.secondaryLayers[0].sceneId).toBe('scene-rain');
    expect(decoded!.secondaryLayers[1].volume).toBeCloseTo(0.42, 2);
  });

  it('stitches a full 10-track meditation album with exact equal-power crossfade duration', () => {
    const sr = 1000;
    const trackLen = 10000; // 10s each
    const fadeSec = 2;      // 2s crossfade across 9 boundaries -> 100s - 18s = 82s = 82000 samples
    const album = Array.from({ length: 10 }, () => ({
      left: new Float32Array(trackLen).fill(0.4),
      right: new Float32Array(trackLen).fill(0.4),
    }));

    const stitched = stitchStereoChannelsEqualPower(album, sr, fadeSec);
    expect(stitched.totalSamples).toBe(82000);
    expect(stitched.appliedFadesSec.length).toBe(9);
  });
});

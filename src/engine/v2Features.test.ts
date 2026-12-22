import { describe, expect, it } from 'vitest';
import { DEFAULT_DRAWER_STATES } from '../components/MeditationPlayerTab';
import {
  DEFAULT_SESSION_CONFIG,
  SLEEP_FADE_WINDOW_SEC,
  computeKeyLockAlignment,
  computeSleepFadeGain,
  evaluateAutoLightJourney,
  getBreathHapticPattern,
  getEffectiveToneLayers,
  shouldHoldWakeLock,
  type SessionConfig,
} from '../data/presets';
import { bindMediaSessionHandlers } from '../hooks/useMediaSession';
import {
  BACKGROUND_BYPASS_RAMP_SEC,
  BACKGROUND_TICK_INTERVAL_MS,
  DC_BLOCKER_HZ,
  FOREGROUND_TICK_INTERVAL_MS,
  KEEP_ALIVE_DURATION_SEC,
  KEEP_ALIVE_FREQ_HZ,
  KEEP_ALIVE_PEAK_LSB,
  KEEP_ALIVE_SAMPLE_RATE,
  MASTER_LIMITER_THRESHOLD_DB,
  MAX_FX_FEEDBACK,
  R2_SUITE_CROSSFADE_SEC,
  ResonantAudioEngine,
  SILENCE_TRIM_THRESHOLD_DB,
  computeCarrierMasterGain,
  computeGaplessTransitionTiming,
  connectMasterToDestination,
  createKeepAliveWavBytes,
  detectDecodedSilenceBounds,
  resolveEffectiveCarrierHz,
  resolveSuiteResumeCursor,
} from './audioEngine';
import {
  LAX_DEFAULT_MP3_SAMPLE_RATE,
  bakeLiveSessionToLax,
  evaluateLaxGoggleFrame,
  parseLaxBinary,
  serializeLaxBinary,
} from './laxFormat';
import {
  AUTO_SCALE_DWELL_MAX_SEC,
  AUTO_SCALE_DWELL_MIN_SEC,
  AUTO_SCALE_PERIOD_SEC,
  CHLADNI_CIRCLE_C,
  CHLADNI_CIRCLE_RADIAL_BETA,
  CHLADNI_MORPH_DURATION_SEC,
  CHLADNI_PLATE_GAMMA,
  CHLADNI_SQUARE_C,
  CIRCLE_PLATE_MODES,
  ChladniModeMorpher,
  CymaticAutoScaleController,
  SIGNATURE_FREQUENCIES,
  SQUARE_PLATE_MODES,
  VisualCrossDissolveTracker,
  WAVE_GRID_SIZE,
  WAVE_PDE_C2,
  applyMagneticSnap,
  computeLorentzianPlateModes,
  computeToneLayerNormalization,
  computeWaveSimOmega,
  estimateParabolicPitchHz,
  formatToneStackSummary,
  mapCanvasPointerToPlate,
  mapFrequencyToCymaticMode,
  resolveCymaticDriverTones,
} from './cymatics';
import {
  ADAPTIVE_FRAME_BUDGET_MS,
  DESKTOP_MAX_DPR,
  MOBILE_TOUCH_MAX_DPR,
  computeEffectiveDpr,
  createAdaptiveBloomState,
  updateAdaptiveBloomState,
} from './visualEngine';
import { decodePresetHash, encodePresetHash } from './shareCodec';

describe('Satori Resonance v2 — Multi-Tone Normalization', () => {
  it('applies exact 1 / sqrt(activeLayers) equal-power normalization for 1..4 layers', () => {
    const one = computeToneLayerNormalization([{ level: 1.0, enabled: true }]);
    expect(one.activeCount).toBe(1);
    expect(one.normGain).toBeCloseTo(1.0, 6);
    expect(one.effectiveLevels[0]).toBeCloseTo(1.0, 6);

    const two = computeToneLayerNormalization([
      { level: 1.0, enabled: true },
      { level: 0.8, enabled: true },
    ]);
    expect(two.activeCount).toBe(2);
    expect(two.normGain).toBeCloseTo(1 / Math.SQRT2, 6);
    expect(two.effectiveLevels[0]).toBeCloseTo(1 / Math.SQRT2, 6);
    expect(two.effectiveLevels[1]).toBeCloseTo(0.8 / Math.SQRT2, 6);

    const four = computeToneLayerNormalization([
      { level: 1.0, enabled: true },
      { level: 1.0, enabled: true },
      { level: 1.0, enabled: true },
      { level: 1.0, enabled: true },
    ]);
    expect(four.activeCount).toBe(4);
    expect(four.normGain).toBeCloseTo(0.5, 6);
    // Total RMS energy stays balanced (sum of squares = 4 * 0.25 = 1.0)
    const energy = four.effectiveLevels.reduce((acc, v) => acc + v * v, 0);
    expect(energy).toBeCloseTo(1.0, 6);
  });

  it('ignores disabled or muted layers when counting active layers', () => {
    const mixed = computeToneLayerNormalization([
      { level: 1.0, enabled: true },
      { level: 0.9, enabled: false },
      { level: 0.0, enabled: true },
      { level: 0.6, enabled: true },
    ]);
    expect(mixed.activeCount).toBe(2);
    expect(mixed.normGain).toBeCloseTo(1 / Math.SQRT2, 6);
    expect(mixed.effectiveLevels[1]).toBe(0);
    expect(mixed.effectiveLevels[2]).toBe(0);
    expect(mixed.effectiveLevels[3]).toBeCloseTo(0.6 / Math.SQRT2, 6);
  });
});

describe('Satori Resonance v2 — Cymatic Eigenmodes & Resonance Lock', () => {
  it('maps lower Hz to wider foundational rings and higher Hz to finer crystalline lattices', () => {
    const om = mapFrequencyToCymaticMode(136.1);
    const heart = mapFrequencyToCymaticMode(528);
    const gamma = mapFrequencyToCymaticMode(963);

    expect(om.angularOrder).toBeLessThan(heart.angularOrder);
    expect(heart.angularOrder).toBeLessThan(gamma.angularOrder);
    expect(om.radialWaveNumber).toBeLessThan(heart.radialWaveNumber);
    expect(heart.radialWaveNumber).toBeLessThan(gamma.radialWaveNumber);
  });

  it('snaps Resonance Lock to ~1.0 on all 11 signature landmarks and drops in between', () => {
    for (const landmark of SIGNATURE_FREQUENCIES) {
      const m = mapFrequencyToCymaticMode(landmark);
      expect(m.resonanceLock).toBeGreaterThan(0.99);
      expect(m.nearestLandmarkHz).toBe(landmark);
    }

    const inBetween = mapFrequencyToCymaticMode(480);
    expect(inBetween.resonanceLock).toBeLessThan(0.1);
  });

  it('calibrates 2D Wave PDE dispersion monotonically within CFL & Nyquist stability bounds', () => {
    // 9-point isotropic Laplacian Verlet stability limit is c^2 < 0.75
    expect(WAVE_GRID_SIZE).toBe(256);
    expect(WAVE_PDE_C2).toBeGreaterThan(0);
    expect(WAVE_PDE_C2).toBeLessThan(0.75);

    const w100 = computeWaveSimOmega(100);
    const w174 = computeWaveSimOmega(174);
    const w528 = computeWaveSimOmega(528);
    const w963 = computeWaveSimOmega(963);
    expect(w100).toBeLessThan(w174);
    expect(w174).toBeLessThan(w528);
    expect(w528).toBeLessThan(w963);
    // Comfortably below spatial/temporal Nyquist so high Hz stays crisp without grid aliasing
    expect(w963).toBeLessThan(0.35);

    // Plate Scale (0.5x..6.0x) scales virtual plate wavenumber monotonically while staying CFL/Nyquist-safe
    const w528ZoomIn = computeWaveSimOmega(528, 0.5);
    const w528Default = computeWaveSimOmega(528, 1.0);
    const w528Mid = computeWaveSimOmega(528, 3.0);
    const w528Max = computeWaveSimOmega(528, 6.0);
    expect(w528ZoomIn).toBeLessThan(w528Default);
    expect(w528Default).toBeLessThan(w528Mid);
    expect(w528Mid).toBeLessThan(w528Max);
    expect(w528Max).toBeLessThan(0.46);

    // Even at extreme 963 Hz + 6.0x, dispersion stays strictly monotonic and below Nyquist (0.46)
    const w963Mid = computeWaveSimOmega(963, 3.5);
    const w963Max = computeWaveSimOmega(963, 6.0);
    expect(w963Mid).toBeLessThan(w963Max);
    expect(w963Max).toBeLessThan(0.46);
  });

  it('magnetically snaps near signature landmarks and glides freely elsewhere', () => {
    const near528 = applyMagneticSnap(525.2);
    expect(near528.snappedTo).toBe(528);
    expect(near528.hz).toBe(528);

    const mid = applyMagneticSnap(480.4);
    expect(mid.snappedTo).toBeNull();
    expect(mid.hz).toBeCloseTo(480.4, 1);
  });
});

describe('Satori Resonance v2 — Kirchhoff-Love / Chladni Law Lorentzian Modal Synthesis', () => {
  it('defines extended Square (up to 12,14) and Circle (up to m=24, n=12) banks obeying Chladni Law', () => {
    expect(SQUARE_PLATE_MODES.length).toBeGreaterThanOrEqual(36);
    const maxSq = SQUARE_PLATE_MODES[SQUARE_PLATE_MODES.length - 1];
    expect(maxSq.p1).toBeGreaterThanOrEqual(12);
    expect(maxSq.p2).toBeGreaterThanOrEqual(14);
    for (const mode of SQUARE_PLATE_MODES) {
      expect(Number.isInteger(mode.p1)).toBe(true);
      expect(Number.isInteger(mode.p2)).toBe(true);
      expect(mode.eigenHz).toBeCloseTo(
        CHLADNI_SQUARE_C * (mode.p1 * mode.p1 + mode.p2 * mode.p2),
        3
      );
      if (mode.p1 === mode.p2) {
        expect(mode.sign).toBe(1);
      }
    }

    expect(CIRCLE_PLATE_MODES.length).toBeGreaterThanOrEqual(30);
    const maxCirc = CIRCLE_PLATE_MODES[CIRCLE_PLATE_MODES.length - 1];
    expect(maxCirc.p1).toBeGreaterThanOrEqual(24);
    expect(maxCirc.p2).toBeGreaterThanOrEqual(12);
    for (const mode of CIRCLE_PLATE_MODES) {
      expect(Number.isInteger(mode.p1)).toBe(true);
      expect(Number.isInteger(mode.p2)).toBe(true);
      expect(mode.eigenHz).toBeCloseTo(
        CHLADNI_CIRCLE_C * Math.pow(mode.p1 + 2 * mode.p2, 2),
        3
      );
    }
  });

  it('locks sharply at high Q (~95) with varied geometric coupling archetypes across signature frequencies', () => {
    const qFactor = 1 / CHLADNI_PLATE_GAMMA;
    expect(qFactor).toBeGreaterThan(80);
    expect(qFactor).toBeLessThan(115);

    // Square (3, 4) has exact eigenHz = 21.12 * (9 + 16) = 528.0 Hz -> locks cleanly as pure single mode
    const sq528 = computeLorentzianPlateModes('square', [{ hz: 528, amp: 1.0 }], 1.0);
    expect(sq528.topModes[0].mode.p1).toBe(3);
    expect(sq528.topModes[0].mode.p2).toBe(4);
    expect(sq528.peakResponse).toBeCloseTo(1.0, 5);
    expect(sq528.resonanceSharpness).toBeCloseTo(1.0, 5);
    expect(sq528.topModes[0].weight).toBeGreaterThan(0.98);

    // RMS weight normalization: sum(w^2) == 1.0 and uniformVec4s matches topModes
    const sqRmsSq = sq528.topModes.reduce((acc, m) => acc + m.weight * m.weight, 0);
    expect(sqRmsSq).toBeCloseTo(1.0, 5);
    expect(sq528.uniformVec4s).toHaveLength(16);
    expect(sq528.uniformVec4s[0]).toBe(3);
    expect(sq528.uniformVec4s[1]).toBe(4);
    expect(sq528.uniformVec4s[3]).toBeCloseTo(sq528.topModes[0].weight, 5);

    // Circle signature frequencies span all 3 distinct coupling archetypes:
    // - 639 Hz -> crisp radiating Star-Web (beta <= 0.08, no 2*m overtone)
    const circ639 = computeLorentzianPlateModes('circle', [{ hz: 639, amp: 1.0 }], 1.0);
    expect(circ639.topModes[0].mode.archetype).toBe('star-web');
    expect(circ639.topModes[0].mode.radialBeta).toBeLessThanOrEqual(0.08);
    expect(circ639.topModes[0].mode.harmonic2Amp).toBe(0);

    // - 528 Hz & 963 Hz -> interlocking Cellular lattices (beta 0.18..0.28 + 2*m harmonic overtone)
    const circ528 = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 1.0);
    expect(circ528.topModes[0].mode.archetype).toBe('cellular');
    expect(circ528.topModes[0].mode.radialBeta).toBeGreaterThanOrEqual(0.18);
    expect(circ528.topModes[0].mode.radialBeta).toBeLessThanOrEqual(0.28);
    expect(circ528.topModes[0].mode.harmonic2Amp).toBeGreaterThan(0.2);

    const circ963 = computeLorentzianPlateModes('circle', [{ hz: 963, amp: 1.0 }], 1.0);
    expect(circ963.topModes[0].mode.archetype).toBe('cellular');
    expect(circ963.topModes[0].mode.p1).not.toBe(circ528.topModes[0].mode.p1);
    // Strict harmonic compatibility: every excited mode for a single tone is m0, 2*m0, or 0
    const m963 = circ963.topModes[0].mode.p1;
    for (const entry of circ963.topModes) {
      if (entry.weight > 0.001) {
        expect(entry.mode.p1 === 0 || entry.mode.p1 === m963 || entry.mode.p1 === m963 * 2).toBe(true);
      }
    }

    // - 174 Hz & 432 Hz -> Sacred Lotus rosettes (beta 0.34..0.42)
    const circ432 = computeLorentzianPlateModes('circle', [{ hz: 432, amp: 1.0 }], 1.0);
    expect(circ432.topModes[0].mode.archetype).toBe('lotus');
    expect(circ432.topModes[0].mode.radialBeta).toBeGreaterThanOrEqual(0.34);
    expect(circ432.topModes[0].mode.radialBeta).toBeLessThanOrEqual(0.42);
    expect(CHLADNI_CIRCLE_RADIAL_BETA).toBeGreaterThanOrEqual(0.34);
  });

  it('produces distinct dominant modes across 432, 528, and 963 Hz at BOTH 1.0x and 6.0x (zero ceiling clamp)', () => {
    for (const geom of ['circle', 'square'] as const) {
      for (const scale of [1.0, 6.0]) {
        const m174 = computeLorentzianPlateModes(geom, [{ hz: 174, amp: 1.0 }], scale);
        const m432 = computeLorentzianPlateModes(geom, [{ hz: 432, amp: 1.0 }], scale);
        const m528 = computeLorentzianPlateModes(geom, [{ hz: 528, amp: 1.0 }], scale);
        const m639 = computeLorentzianPlateModes(geom, [{ hz: 639, amp: 1.0 }], scale);
        const m963 = computeLorentzianPlateModes(geom, [{ hz: 963, amp: 1.0 }], scale);

        const ids = [
          m174.topModes[0].mode.id,
          m432.topModes[0].mode.id,
          m528.topModes[0].mode.id,
          m639.topModes[0].mode.id,
          m963.topModes[0].mode.id,
        ];
        // All 5 frequencies must lock onto 5 completely distinct physical eigenmodes even at 6.0x!
        expect(new Set(ids).size).toBe(5);
        // Strictly monotonically increasing eigenfrequencies (zero ceiling clamp at 6.0x!)
        expect(m174.topModes[0].mode.eigenHz).toBeLessThan(m432.topModes[0].mode.eigenHz);
        expect(m432.topModes[0].mode.eigenHz).toBeLessThan(m528.topModes[0].mode.eigenHz);
        expect(m528.topModes[0].mode.eigenHz).toBeLessThan(m639.topModes[0].mode.eigenHz);
        expect(m639.topModes[0].mode.eigenHz).toBeLessThan(m963.topModes[0].mode.eigenHz);
      }
    }
  });

  it('drops resonance sharpness between high-Q eigenfrequencies and only co-resonates same-symmetry neighbors', () => {
    // Midpoint between same-parity Square (1,4,+1) at 359.04 Hz and (3,3,+1) at 380.16 Hz -> 369.5 Hz
    const sqSameParityMid = computeLorentzianPlateModes('square', [{ hz: 369.5, amp: 1.0 }], 1.0);
    expect(sqSameParityMid.resonanceSharpness).toBeLessThan(0.25);
    const activeSq = sqSameParityMid.topModes.filter((m) => m.weight > 0.01);
    expect(activeSq.length).toBeGreaterThanOrEqual(2);
    const domSign = activeSq[0].mode.sign;
    for (const entry of activeSq) {
      expect(entry.mode.sign).toBe(domSign);
    }

    // Midpoint between Circle p=13 (7,3 at 459.68 Hz) and p=14 (6,4 at 533.12 Hz) -> 496 Hz
    // Continuous raised-cosine window smoothly overlaps both adjacent eigenmodes (zero sudden snap!)
    const circMid = computeLorentzianPlateModes('circle', [{ hz: 496, amp: 1.0 }], 1.0);
    expect(circMid.resonanceSharpness).toBeLessThan(0.20);
    const activeCircM = circMid.topModes.filter((m) => m.weight > 0.1).map((m) => m.mode.p1);
    expect(activeCircM).toContain(7);
    expect(activeCircM).toContain(6);
  });

  it('simultaneously excites distinct physical plate modes for multi-tone chords and scales across plateScale', () => {
    // 528 Hz + 963 Hz chord on Square plate -> simultaneously excites (3,4) AND (3,6)
    const sqChord = computeLorentzianPlateModes(
      'square',
      [
        { hz: 528, amp: 0.75 },
        { hz: 963, amp: 0.75 },
      ],
      1.0
    );
    const sqTopIds = sqChord.topModes.filter((m) => m.weight > 0.1).map((m) => `${m.mode.p1},${m.mode.p2}`);
    expect(sqTopIds).toContain('3,4');
    expect(sqTopIds).toContain('3,6');

    // 528 Hz + 963 Hz chord on Circle plate -> simultaneously excites p=14 (6,4) AND p=19 (11,4)
    const circChord = computeLorentzianPlateModes(
      'circle',
      [
        { hz: 528, amp: 0.75 },
        { hz: 963, amp: 0.75 },
      ],
      1.0
    );
    const circTopIds = circChord.topModes
      .filter((m) => m.weight > 0.1)
      .map((m) => `${m.mode.p1},${m.mode.p2}`);
    expect(circTopIds).toContain('6,4');
    expect(circTopIds).toContain('11,4');

    // Sweeping plateScale from 0.5x -> 1.0x -> 6.0x excites monotonically higher eigenfrequencies
    const lowScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 0.5);
    const midScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 1.0);
    const highScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 6.0);
    expect(lowScale.topModes[0].mode.eigenHz).toBeLessThan(midScale.topModes[0].mode.eigenHz);
    expect(midScale.topModes[0].mode.eigenHz).toBeLessThan(highScale.topModes[0].mode.eigenHz);
  });
});

describe('Satori Resonance v2 — Multi-Tone Persistence & #preset= Codec Round-Trip', () => {
  it('round-trips multi-tone chord stacks and cymaticOverlay through #preset= share hash', () => {
    const multiToneConfig: SessionConfig = {
      ...DEFAULT_SESSION_CONFIG,
      id: 'custom-chord-1',
      name: '528 + 963 Crystalline Heart',
      durationSec: 1800,
      carrierHz: 528,
      toneLayers: [
        { id: 't0', hz: 528, level: 0.9, enabled: true },
        { id: 't1', hz: 963, level: 0.65, enabled: true },
        { id: 't2', hz: 136.1, level: 0.5, enabled: true },
      ],
      visualMode: 'fractal',
      cymaticOverlay: 0.45,
      cymaticMedium: 'sand',
      cymaticGeometry: 'square',
      cymaticScale: 1.75,
      cymaticMusicRipples: false,
      trackId: 'suite-celestial-temple',
    };

    const hash = encodePresetHash(multiToneConfig);
    expect(hash.startsWith('#preset=')).toBe(true);

    const decoded = decodePresetHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.name).toBe('528 + 963 Crystalline Heart');
    expect(decoded!.carrierHz).toBe(528);
    expect(decoded!.toneLayers).toHaveLength(3);
    expect(decoded!.toneLayers[0].hz).toBe(528);
    expect(decoded!.toneLayers[1].hz).toBe(963);
    expect(decoded!.toneLayers[1].level).toBeCloseTo(0.65, 2);
    expect(decoded!.toneLayers[2].hz).toBe(136.1);
    expect(decoded!.cymaticOverlay).toBeCloseTo(0.45, 2);
    expect(decoded!.cymaticMedium).toBe('sand');
    expect(decoded!.cymaticGeometry).toBe('square');
    expect(decoded!.cymaticScale).toBeCloseTo(1.75, 2);
    expect(decoded!.cymaticMusicRipples).toBe(false);
    expect(decoded!.trackId).toBe('suite-celestial-temple');
    expect(formatToneStackSummary(decoded!.toneLayers)).toBe('528 + 963 + 136.1 Hz');

    // Also verify Cymatic Fractal sub-mode round-trips cleanly
    const fractalHash = encodePresetHash({
      ...multiToneConfig,
      visualMode: 'cymatic',
      cymaticMedium: 'fractal',
      cymaticScale: 1.4,
    });
    const decodedFractal = decodePresetHash(fractalHash);
    expect(decodedFractal).not.toBeNull();
    expect(decodedFractal!.visualMode).toBe('cymatic');
    expect(decodedFractal!.cymaticMedium).toBe('fractal');
    expect(decodedFractal!.cymaticScale).toBeCloseTo(1.4, 2);

    // Also verify Quantum Field (3D Photon Resonance Chamber) + high Scale (4.8x) + Auto Scale round-trips cleanly
    const quantumHash = encodePresetHash({
      ...multiToneConfig,
      visualMode: 'cymatic',
      cymaticMedium: 'quantum',
      cymaticGeometry: 'circle',
      cymaticScale: 4.8,
      cymaticAutoScale: true,
    });
    const decodedQuantum = decodePresetHash(quantumHash);
    expect(decodedQuantum).not.toBeNull();
    expect(decodedQuantum!.visualMode).toBe('cymatic');
    expect(decodedQuantum!.cymaticMedium).toBe('quantum');
    expect(decodedQuantum!.cymaticGeometry).toBe('circle');
    expect(decodedQuantum!.cymaticScale).toBeCloseTo(4.8, 2);
    expect(decodedQuantum!.cymaticAutoScale).toBe(true);

    // Also verify v2.1 Pure Polar + Copper/Gold plate finish + autoLightJourney round-trip cleanly
    const v21Hash = encodePresetHash({
      ...multiToneConfig,
      visualMode: 'cymatic',
      cymaticMedium: 'sand',
      cymaticGeometry: 'polar',
      cymaticPlateFinish: 'copper-gold',
      autoLightJourney: false,
    });
    const decodedV21 = decodePresetHash(v21Hash);
    expect(decodedV21).not.toBeNull();
    expect(decodedV21!.cymaticGeometry).toBe('polar');
    expect(decodedV21!.cymaticPlateFinish).toBe('copper-gold');
    expect(decodedV21!.autoLightJourney).toBe(false);
  });

  it('normalizes legacy single-tone saved presets without toneLayers cleanly', () => {
    const legacy = {
      ...DEFAULT_SESSION_CONFIG,
      carrierHz: 432,
      toneLayers: undefined as unknown as SessionConfig['toneLayers'],
    };
    const normalized = getEffectiveToneLayers(legacy);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].hz).toBe(432);
    expect(normalized[0].enabled).toBe(true);
    expect(normalized[0].level).toBe(1);
  });
});

describe('Satori Resonance v2.1 — Audio Cursor, Auto Light Journey, Pure Polar & Clean Launch', () => {
  it('preserves exact movementIndex and movementOffsetSec on Pause/Resume and resets on Reset or track change', () => {
    const pausedCursor = {
      trackId: 'suite-celestial-temple',
      movementIndex: 2,
      movementOffsetSec: 114.65,
      elapsedSessionSec: 632.4,
    };

    // Resume on same suite (startOffsetSec > 0): preserves exact movement & sub-second offset!
    const resumed = resolveSuiteResumeCursor(pausedCursor, 'suite-celestial-temple', 632.4);
    expect(resumed.trackId).toBe('suite-celestial-temple');
    expect(resumed.movementIndex).toBe(2);
    expect(resumed.movementOffsetSec).toBeCloseTo(114.65, 5);
    expect(resumed.elapsedSessionSec).toBeCloseTo(632.4, 5);

    // Reset (startOffsetSec === 0): resets back to Movement 1 / 0:00
    const reset = resolveSuiteResumeCursor(pausedCursor, 'suite-celestial-temple', 0);
    expect(reset.movementIndex).toBe(0);
    expect(reset.movementOffsetSec).toBe(0);
    expect(reset.elapsedSessionSec).toBe(0);

    // Switching to a different suite/session: resets back to Movement 1 / 0:00
    const switched = resolveSuiteResumeCursor(pausedCursor, 'suite-obsidian-drift', 632.4);
    expect(switched.trackId).toBe('suite-obsidian-drift');
    expect(switched.movementIndex).toBe(0);
    expect(switched.movementOffsetSec).toBe(0);

    // Verify clean audio mastering safety constants
    expect(DC_BLOCKER_HZ).toBe(30);
    expect(MAX_FX_FEEDBACK).toBeLessThanOrEqual(0.35);
    expect(MASTER_LIMITER_THRESHOLD_DB).toBe(-1);
  });

  it('progresses Auto Light Journey smoothly through Ramp-In -> Hold -> Return stages', () => {
    const curve = { startHz: 12, targetHz: 6, returnHz: 10.5, rampInPct: 20, holdPct: 60, rampOutPct: 20 };

    // Ramp-In starts in warm amber/gold (~38°)
    const rampStart = evaluateAutoLightJourney(curve, 0.0, {
      brainwaveState: 'theta',
      timeSec: 0,
    });
    expect(rampStart.stage).toBe('ramp-in');
    expect(rampStart.hueDeg).toBeGreaterThan(20);
    expect(rampStart.hueDeg).toBeLessThan(60);

    // Hold shifts into deep resonant violet/emerald sanctuary hues
    const holdMid = evaluateAutoLightJourney(curve, 0.5, {
      brainwaveState: 'theta',
      timeSec: 120,
    });
    expect(holdMid.stage).toBe('hold');
    expect(holdMid.hueDeg).toBeGreaterThan(140);
    expect(holdMid.hueDeg).toBeLessThan(300);

    // Return shifts toward warm sunrise/awakening with lifted luminance
    const retEnd = evaluateAutoLightJourney(curve, 0.98, {
      brainwaveState: 'theta',
      timeSec: 600,
    });
    expect(retEnd.stage).toBe('return');
    expect(retEnd.luminance01).toBeGreaterThan(0.9);

    // Delta/Sleep gently dims luminance during Sleep Fade return
    const deltaHold = evaluateAutoLightJourney(curve, 0.5, { brainwaveState: 'delta', timeSec: 100 });
    const deltaFade = evaluateAutoLightJourney(curve, 0.98, { brainwaveState: 'delta', timeSec: 600 });
    expect(deltaFade.stageLabel).toBe('Sleep Fade');
    expect(deltaFade.luminance01).toBeLessThan(deltaHold.luminance01);
  });

  it('defaults all 4 accordion drawers to collapsed on initial launch and locks Pure Polar to coupled non-dartboard polar superpositions', () => {
    expect(DEFAULT_DRAWER_STATES).toEqual({
      library: false,
      audioBed: false,
      builder: false,
      studio: false,
    });

    // Pure Polar at 528 Hz & 639 Hz must lock onto a coupled two-mode polar superposition (m1,n1)+(m2,n2)
    // with balanced coupling w2 so nodal contours genuinely curve/interlock (NEVER a straight-line dartboard!)
    const polar528 = computeLorentzianPlateModes('polar', [{ hz: 528, amp: 1.0 }], 1.0);
    expect(polar528.topModes[0].mode.p1).toBeGreaterThan(0);
    expect(polar528.topModes[0].weight).toBeGreaterThan(0.55);
    expect(polar528.topModes[1].weight).toBeGreaterThan(0.45);
    expect(
      polar528.topModes[0].mode.p1 !== polar528.topModes[1].mode.p1 ||
        polar528.topModes[0].mode.p2 !== polar528.topModes[1].mode.p2
    ).toBe(true);
    const rms528 = Math.hypot(...polar528.topModes.map((m) => m.weight));
    expect(rms528).toBeCloseTo(1.0, 5);

    const polar639 = computeLorentzianPlateModes('polar', [{ hz: 639, amp: 1.0 }], 1.0);
    expect(polar639.topModes[0].mode.p1).not.toBe(polar528.topModes[0].mode.p1);
    expect(polar639.topModes[1].weight).toBeGreaterThan(0.40);

    // Pure Polar dynamically maps distinct progressively finer (m, n) modes across scale (1.0x -> 3.0x -> 6.0x)
    const polar528_1x = computeLorentzianPlateModes('polar', [{ hz: 528, amp: 1.0 }], 1.0);
    const polar528_3x = computeLorentzianPlateModes('polar', [{ hz: 528, amp: 1.0 }], 3.0);
    const polar528_6x = computeLorentzianPlateModes('polar', [{ hz: 528, amp: 1.0 }], 6.0);
    expect(polar528_1x.topModes[0].mode.id).not.toBe(polar528_3x.topModes[0].mode.id);
    expect(polar528_3x.topModes[0].mode.id).not.toBe(polar528_6x.topModes[0].mode.id);
    // Both spokes (m) and radial rings (n) increase cleanly with scale
    expect(polar528_1x.topModes[0].mode.p1).toBeLessThan(polar528_3x.topModes[0].mode.p1);
    expect(polar528_3x.topModes[0].mode.p1).toBeLessThan(polar528_6x.topModes[0].mode.p1);
    expect(polar528_1x.topModes[0].mode.p2).toBeLessThan(polar528_3x.topModes[0].mode.p2);
    expect(polar528_3x.topModes[0].mode.p2).toBeLessThan(polar528_6x.topModes[0].mode.p2);

    // Pure Polar also yields 5 distinct fingerprints across 174, 432, 528, 639, and 963 Hz
    const polarFreqIds = [174, 432, 528, 639, 963].map(
      (hz) => computeLorentzianPlateModes('polar', [{ hz, amp: 1.0 }], 1.0).topModes[0].mode.id
    );
    expect(new Set(polarFreqIds).size).toBe(5);

    // Continuous Auto-Scale sweep across Pure Polar & Circle must have zero discrete snap across scale boundaries
    for (const geom of ['polar', 'circle'] as const) {
      const sweepMorpher = new ChladniModeMorpher(CHLADNI_MORPH_DURATION_SEC);
      let prevSnapModes: Float32Array | null = null;
      for (let step = 0; step <= 800; step++) {
        const scale = 0.85 + (step / 800) * (4.2 - 0.85);
        const modal = computeLorentzianPlateModes(geom, [{ hz: 528, amp: 1.0 }], scale);
        const snap = sweepMorpher.update(modal, 0.016);
        expect(snap.isMorphing).toBe(false);
        if (prevSnapModes) {
          // Compare matched (p1, p2, sign) weight continuity across every fine scale step
          const wA = new Map<string, number>();
          const wB = new Map<string, number>();
          for (let i = 0; i < 4; i++) {
            const off = i * 4;
            if (prevSnapModes[off + 3] > 0.002) {
              const k = `${prevSnapModes[off]}:${prevSnapModes[off + 1]}:${prevSnapModes[off + 2]}`;
              wA.set(k, (wA.get(k) ?? 0) + prevSnapModes[off + 3]);
            }
            if (snap.nextModes[off + 3] > 0.002) {
              const k = `${snap.nextModes[off]}:${snap.nextModes[off + 1]}:${snap.nextModes[off + 2]}`;
              wB.set(k, (wB.get(k) ?? 0) + snap.nextModes[off + 3]);
            }
          }
          const keys = new Set([...wA.keys(), ...wB.keys()]);
          let l2 = 0;
          for (const k of keys) {
            const d = (wA.get(k) ?? 0) - (wB.get(k) ?? 0);
            l2 += d * d;
          }
          expect(Math.sqrt(l2)).toBeLessThan(0.10);
        }
        prevSnapModes = new Float32Array(snap.nextModes);
      }
    }
  });

  it('smoothly crossfades Chladni eigenmodes over ~1.45s with bell-curve sin(PI*morphT) agitation and zero 1-frame snap', () => {
    const morpher = new ChladniModeMorpher(CHLADNI_MORPH_DURATION_SEC);
    const m528 = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 1.0);
    const m639 = computeLorentzianPlateModes('circle', [{ hz: 639, amp: 1.0 }], 1.0);
    const m963 = computeLorentzianPlateModes('circle', [{ hz: 963, amp: 1.0 }], 1.0);

    // Initial lock: settled immediately with zero morph agitation
    const s0 = morpher.update(m528, 0.016);
    expect(s0.morphT).toBe(1);
    expect(s0.isMorphing).toBe(false);
    expect(s0.morphAgitation).toBeCloseTo(0, 5);
    expect(s0.nextModes[0]).toBe(m528.uniformVec4s[0]);

    // Transition to 639 Hz: launches smooth crossfade (does NOT snap in 1 frame!)
    const sStart = morpher.update(m639, 0.016);
    expect(sStart.isMorphing).toBe(true);
    expect(sStart.morphT).toBeGreaterThan(0);
    expect(sStart.morphT).toBeLessThan(0.05);
    expect(sStart.prevModes[0]).toBe(m528.uniformVec4s[0]);
    expect(sStart.nextModes[0]).toBe(m639.uniformVec4s[0]);

    // Step to mid-transition (~0.725s): bell-curve sin(PI * morphT) peaks near 1.0!
    let mid = sStart;
    for (let i = 0; i < 44; i++) {
      mid = morpher.update(m639, 0.016);
    }
    expect(mid.morphT).toBeGreaterThan(0.45);
    expect(mid.morphT).toBeLessThan(0.55);
    expect(mid.morphAgitation).toBeGreaterThan(0.97);

    // Rapid change to 963 Hz mid-morph queues cleanly instead of popping mid-air
    const queuedFrame = morpher.update(m963, 0.016);
    expect(queuedFrame.nextModes[0]).toBe(m639.uniformVec4s[0]);

    // Finish first morph -> automatically launches queued 639 -> 963 transition cleanly
    let after = queuedFrame;
    for (let i = 0; i < 48; i++) {
      after = morpher.update(m963, 0.016);
    }
    expect(after.prevModes[0]).toBe(m639.uniformVec4s[0]);
    expect(after.nextModes[0]).toBe(m963.uniformVec4s[0]);

    // Finish second morph -> settles at morphT = 1.0, morphAgitation = 0
    for (let i = 0; i < 100; i++) {
      after = morpher.update(m963, 0.016);
    }
    expect(after.morphT).toBe(1);
    expect(after.isMorphing).toBe(false);
    expect(after.morphAgitation).toBeCloseTo(0, 5);
  });
});

describe('Satori Resonance v2.2 Wave A — Key-Lock, Bedside Sleep Sanctuary, Haptics & AVS Live-Mix Baker', () => {
  it('aligns carrier tones to active R2 suite musical keys via consonant just-intonation intervals', () => {
    // 528 Hz in C Major (Celestial Temple) -> snaps gently to C5 Root (523.25 Hz)
    const cMaj = computeKeyLockAlignment(528, 'C Major');
    expect(cMaj.musicalKey).toBe('C Major');
    expect(cMaj.intervalLabel).toBe('Root (1:1)');
    expect(cMaj.alignedHz).toBeCloseTo(523.25, 1);
    expect(cMaj.fifthHz).toBeCloseTo(cMaj.rootHz * 0.75, 1); // 3/4 = perfect 5th below or 3/2 above

    // 432 Hz in A Minor (Obsidian Drift) -> calibrates A4=432 Hz, zero detune!
    const aMin = computeKeyLockAlignment(432, 'A Minor');
    expect(aMin.referenceA4Hz).toBe(432);
    expect(aMin.alignedHz).toBeCloseTo(432.0, 2);
    expect(aMin.centsOffset).toBeCloseTo(0, 1);

    // 396 Hz in G Major (closest consonant interval is Perfect 5th D4 ~ 293.66 or G4 = 392.00 Hz Root)
    const gMaj = computeKeyLockAlignment(396, 'G Major');
    expect(gMaj.alignedHz).toBeCloseTo(392.0, 1);
    expect(gMaj.intervalLabel).toBe('Root (1:1)');

    // 417 Hz in D Minor (closest consonant interval is Perfect 5th A4 = 440.00 Hz!)
    const dMin5th = computeKeyLockAlignment(417, 'D Minor');
    expect(dMin5th.intervalLabel).toBe('Perfect 5th (3:2)');
    expect(dMin5th.alignedHz).toBeCloseTo(440.49, 1);

    // No musical key (procedural scene) -> preserves exact baseHz with warm just voicing
    const noKey = computeKeyLockAlignment(528, null);
    expect(noKey.alignedHz).toBe(528);
    expect(noKey.intervalLabel).toBe('Warm Just Voicing');

    // resolveEffectiveCarrierHz respects keyLockHarmonics toggle on R2 suite vs disabled
    expect(
      resolveEffectiveCarrierHz(528, { trackId: 'suite-celestial-temple', keyLockHarmonics: false })
    ).toBe(528);
    expect(
      resolveEffectiveCarrierHz(528, { trackId: 'suite-celestial-temple', keyLockHarmonics: true })
    ).toBeCloseTo(523.25, 1);

    // Share codec round-trips keyLockHarmonics, breathHaptics, and sleepFadeEnabled
    const waveAHash = encodePresetHash({
      ...DEFAULT_SESSION_CONFIG,
      keyLockHarmonics: true,
      breathPacer: 'coherence',
      breathHaptics: true,
      sleepFadeEnabled: true,
    });
    const decodedWaveA = decodePresetHash(waveAHash);
    expect(decodedWaveA).not.toBeNull();
    expect(decodedWaveA!.keyLockHarmonics).toBe(true);
    expect(decodedWaveA!.breathHaptics).toBe(true);
    expect(decodedWaveA!.sleepFadeEnabled).toBe(true);
  });

  it('binds MediaSession previoustrack & nexttrack handlers and cleans them up on unmount', () => {
    const registry = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
    const fakeMs = {
      setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
        registry.set(action, handler);
      },
    };

    const calls: string[] = [];
    const cleanup = bindMediaSessionHandlers(fakeMs, {
      onPlay: () => calls.push('play'),
      onPause: () => calls.push('pause'),
      onStop: () => calls.push('stop'),
      onPreviousTrack: () => calls.push('prev'),
      onNextTrack: () => calls.push('next'),
    });

    registry.get('previoustrack')?.({ action: 'previoustrack' });
    registry.get('nexttrack')?.({ action: 'nexttrack' });
    registry.get('play')?.({ action: 'play' });
    registry.get('pause')?.({ action: 'pause' });
    registry.get('stop')?.({ action: 'stop' });
    expect(calls).toEqual(['prev', 'next', 'play', 'pause', 'stop']);

    cleanup();
    expect(registry.get('previoustrack')).toBeNull();
    expect(registry.get('nexttrack')).toBeNull();
    expect(registry.get('play')).toBeNull();
  });

  it('enforces Sleep Blackout Wake Lock release on finish and silky 3-minute exponential audio sleep fade', () => {
    // Wake Lock held strictly while playing; released immediately on finish even in Dark / Sleep Blackout
    expect(shouldHoldWakeLock(true, 'dark', true)).toBe(true);
    expect(shouldHoldWakeLock(true, 'fractal', false)).toBe(true);
    expect(shouldHoldWakeLock(false, 'dark', true)).toBe(false);
    expect(shouldHoldWakeLock(false, 'dark', false)).toBe(false);

    // 3-minute (180s) exponential sleep fade curve
    expect(SLEEP_FADE_WINDOW_SEC).toBe(180);
    expect(computeSleepFadeGain(240)).toBe(1.0);
    expect(computeSleepFadeGain(180)).toBe(1.0);
    const g120 = computeSleepFadeGain(120);
    const g60 = computeSleepFadeGain(60);
    const g10 = computeSleepFadeGain(10);
    const g0 = computeSleepFadeGain(0);
    expect(g120).toBeLessThan(1.0);
    expect(g60).toBeLessThan(g120);
    expect(g10).toBeLessThan(g60);
    expect(g0).toBeCloseTo(0.0001, 5);
  });

  it('provides distinct eyes-closed haptic breath cadence patterns for every breath phase', () => {
    const inhale = getBreathHapticPattern('inhale');
    const holdIn = getBreathHapticPattern('hold-in');
    const exhale = getBreathHapticPattern('exhale');
    const holdOut = getBreathHapticPattern('hold-out');

    // Inhale is a rising double-pulse [vibrate, pause, vibrate]
    expect(inhale).toHaveLength(3);
    expect(inhale[2]).toBeGreaterThan(inhale[0]);
    // Hold & Exhale are single feather-light pulses
    expect(holdIn).toHaveLength(1);
    expect(exhale).toHaveLength(1);
    expect(holdOut).toHaveLength(1);
    expect(exhale[0]).toBeGreaterThan(0);
    expect(holdIn[0]).toBeGreaterThan(0);
  });

  it('bakes a live 4-tone + 3-layer + Auto Light Journey session into a byte-verified v0.42 .lax & evaluates goggle diffuser frames', () => {
    const liveCfg: SessionConfig = {
      ...DEFAULT_SESSION_CONFIG,
      name: 'Crystalline Theta Live Mix',
      durationSec: 600,
      carrierHz: 432,
      toneLayers: [
        { id: 't0', hz: 432, level: 0.9, enabled: true },
        { id: 't1', hz: 528, level: 0.6, enabled: true },
        { id: 't2', hz: 963, level: 0.45, enabled: true },
      ],
      keyLockHarmonics: true,
      brainwaveState: 'theta',
      autoLightJourney: true,
      trackId: 'suite-obsidian-drift',
      secondaryLayers: [
        { id: 's0', sceneId: 'scene-rain', volume: 0.35, enabled: true },
        { id: 's1', sceneId: 'scene-bowls', volume: 0.4, enabled: true },
      ],
    };

    const baked = bakeLiveSessionToLax(liveCfg, {
      mp3Filename: 'Crystalline_Theta_Live_Mix.mp3',
    });

    expect(baked.version).toBe('0.42');
    expect(baked.totalDurationDs).toBe(6000);
    expect(baked.mp3DurationDs).toBe(6000);
    expect(baked.mp3SampleRate).toBe(LAX_DEFAULT_MP3_SAMPLE_RATE);
    expect(baked.segments.length).toBeGreaterThanOrEqual(12);
    expect(baked.segments.every((s) => s.audioPulse === 0)).toBe(true);

    // Exact byte-for-byte v0.42 binary round-trip verification
    const bytes1 = serializeLaxBinary(baked);
    const parsed = parseLaxBinary(bytes1);
    const bytes2 = serializeLaxBinary(parsed);
    expect(bytes2.byteLength).toBe(bytes1.byteLength);
    expect(Array.from(bytes2)).toEqual(Array.from(bytes1));

    // Auto Light Journey stage hues are reflected in the baked segments (warm Ramp-In -> deep Hold)
    expect(baked.segments[0].hue).toBeGreaterThan(10);
    expect(baked.segments[0].hue).toBeLessThan(90);
    const midSeg = baked.segments[Math.floor(baked.segments.length / 2)];
    expect(midSeg.hue).not.toBe(baked.segments[0].hue);

    // Closed-eye Ganzfeld LED Diffuser simulator frame evaluation & soft-diffuser safety cap
    const fStart = evaluateLaxGoggleFrame(baked, 0.2, true);
    const fMid = evaluateLaxGoggleFrame(baked, 300, true);
    expect(fStart.segmentIndex).toBe(0);
    expect(fMid.segmentIndex).toBeGreaterThan(0);
    expect(fStart.brightness01).toBeGreaterThanOrEqual(0);
    expect(fStart.brightness01).toBeLessThanOrEqual(1);
    expect(fMid.hexColor).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('Satori Resonance v2.2 Wave B — Parabolic Pitch Tracking, Touch-to-Plate & Dual-FBO Dissolve', () => {
  it('estimates sub-bin parabolic FFT pitch accurately, applies exponential damping, and drives muted-carrier cymatics', () => {
    const sampleRate = 44100;
    const fftSize = 1024;
    const binHz = sampleRate / fftSize; // ~43.066 Hz per bin

    const makeBinsForHz = (targetHz: number): Uint8Array => {
      const bins = new Uint8Array(fftSize / 2);
      const exactBin = targetHz / binHz;
      for (let k = 1; k < bins.length; k++) {
        const dist = k - exactBin;
        // Gaussian mainlobe + faint noise floor
        const mag = Math.round(220 * Math.exp(-0.75 * dist * dist) + 4);
        bins[k] = Math.min(255, mag);
      }
      return bins;
    };

    const est528 = estimateParabolicPitchHz(makeBinsForHz(528), sampleRate, fftSize);
    expect(est528.rawHz).toBeGreaterThan(522);
    expect(est528.rawHz).toBeLessThan(534);
    expect(est528.confidence).toBeGreaterThan(0.6);
    expect(est528.midEnergy).toBeGreaterThan(0);

    // Exponential damping smoothly glides from 432 Hz toward 528 Hz instead of jumping instantaneously
    const damped = estimateParabolicPitchHz(makeBinsForHz(528), sampleRate, fftSize, {
      prevHz: 432,
      smoothing: 0.15,
    });
    expect(damped.hz).toBeGreaterThan(434);
    expect(damped.hz).toBeLessThan(475);

    // Muted-carrier fallback: drives Cymatic modes 100% from the live tracked music pitch!
    const mutedDrivers = resolveCymaticDriverTones([{ hz: 528, amp: 1.0 }], {
      musicRipples: true,
      carrierMuted: true,
      trackedPitchHz: 392.0,
      pitchConfidence: 0.85,
      musicEnergy: 0.45,
    });
    expect(mutedDrivers[0].hz).toBeCloseTo(392.0, 1);
    expect(mutedDrivers[0].amp).toBeGreaterThan(0.5);

    // Audible-carrier hybrid mode: preserves carrier + blends live tracked music pitch
    const hybridDrivers = resolveCymaticDriverTones([{ hz: 528, amp: 0.8 }], {
      musicRipples: true,
      carrierMuted: false,
      trackedPitchHz: 392.0,
      pitchConfidence: 0.85,
      musicEnergy: 0.45,
    });
    expect(hybridDrivers.map((d) => d.hz)).toContain(528);
    expect(hybridDrivers.map((d) => d.hz)).toContain(392.0);

    // Music Ripples OFF: strictly uses carrier tones only
    const offDrivers = resolveCymaticDriverTones([{ hz: 528, amp: 1.0 }], {
      musicRipples: false,
      carrierMuted: true,
      trackedPitchHz: 392.0,
      pitchConfidence: 0.9,
      musicEnergy: 0.8,
    });
    expect(offDrivers).toHaveLength(1);
    expect(offDrivers[0].hz).toBe(528);
  });

  it('maps DOM pointer/touch coordinates cleanly to aspect-normalized Wave PDE UVs and Chladni plate boundaries', () => {
    const desktopRect = { left: 100, top: 50, width: 1280, height: 720 };
    // Exact center -> uv=(0.5, 0.5), plate=(0, 0), insidePlate=true
    const center = mapCanvasPointerToPlate(100 + 640, 50 + 360, desktopRect, 'circle');
    expect(center.uvX).toBeCloseTo(0.5, 5);
    expect(center.uvY).toBeCloseTo(0.5, 5);
    expect(center.plateX).toBeCloseTo(0, 5);
    expect(center.plateY).toBeCloseTo(0, 5);
    expect(center.insidePlate).toBe(true);

    // Upper half of canvas -> positive WebGL Y-up plateY
    const upper = mapCanvasPointerToPlate(100 + 640, 50 + 180, desktopRect, 'circle');
    expect(upper.plateY).toBeCloseTo(0.25, 5);
    expect(upper.uvY).toBeCloseTo(0.75, 5);
    expect(upper.insidePlate).toBe(true);

    // Far left letterbox margin on 16:9 -> outside circular & square plate!
    const margin = mapCanvasPointerToPlate(100 + 40, 50 + 360, desktopRect, 'circle');
    expect(margin.insidePlate).toBe(false);

    // Corner at (0.40, 0.40) -> inside Square plate (max <= 0.455), outside Circle plate (hypot 0.566 > 0.468)!
    const cornerX = 100 + 640 + 0.40 * 720;
    const cornerY = 50 + 360 - 0.40 * 720;
    expect(mapCanvasPointerToPlate(cornerX, cornerY, desktopRect, 'square').insidePlate).toBe(true);
    expect(mapCanvasPointerToPlate(cornerX, cornerY, desktopRect, 'circle').insidePlate).toBe(false);
  });

  it('progresses Dual-FBO optical cross-dissolve smoothly from 0 -> 1 without dipping to black', () => {
    const tracker = new VisualCrossDissolveTracker<string>(1.0);

    // Initial frame settles immediately on starting mode
    const s0 = tracker.update('fractal', 0.016);
    expect(s0.isDissolving).toBe(false);
    expect(s0.fromKey).toBe('fractal');
    expect(s0.toKey).toBe('fractal');
    expect(s0.blend01).toBe(1.0);

    // Switch to Sacred Merkaba -> smooth optical dissolve over 1.0s
    const sStart = tracker.update('sacred-merkaba', 0.016, 1.0);
    expect(sStart.isDissolving).toBe(true);
    expect(sStart.fromKey).toBe('fractal');
    expect(sStart.toKey).toBe('sacred-merkaba');
    expect(sStart.blend01).toBeGreaterThan(0);
    expect(sStart.blend01).toBeLessThan(0.05);

    // Midpoint (~0.5s): blend01 ~ 0.5, both worlds live simultaneously
    let mid = sStart;
    for (let i = 0; i < 30; i++) {
      mid = tracker.update('sacred-merkaba', 0.016, 1.0);
    }
    expect(mid.isDissolving).toBe(true);
    expect(mid.blend01).toBeGreaterThan(0.45);
    expect(mid.blend01).toBeLessThan(0.55);

    // Complete dissolve -> settles cleanly with fromKey === toKey
    let done = mid;
    for (let i = 0; i < 40; i++) {
      done = tracker.update('sacred-merkaba', 0.016, 1.0);
    }
    expect(done.isDissolving).toBe(false);
    expect(done.fromKey).toBe('sacred-merkaba');
    expect(done.toKey).toBe('sacred-merkaba');
    expect(done.blend01).toBe(1.0);
  });
});

describe('Satori Resonance v2.3 — Field-Test Polish Pass', () => {
  it('trims leading & trailing MP3 silence below -52 dBFS while safely capping soft intros and scheduling 5.0s hardware-clock crossfades', () => {
    expect(SILENCE_TRIM_THRESHOLD_DB).toBe(-52);
    expect(R2_SUITE_CROSSFADE_SEC).toBe(5.0);

    const sr = 1000; // 1 kHz synthetic rate for crisp deterministic math
    const totalFrames = 20 * sr; // 20s track
    const chL = new Float32Array(totalFrames);
    const chR = new Float32Array(totalFrames);

    // 1.2s leading silence (< -52 dBFS = 0.00251), 16.0s audible music, 2.8s trailing silence
    for (let i = Math.round(1.2 * sr); i < Math.round(17.2 * sr); i++) {
      chL[i] = 0.35 * Math.sin(i * 0.2);
      chR[i] = 0.32 * Math.cos(i * 0.2);
    }
    // Tiny -65 dBFS digital floor in lead/tail must still be trimmed
    for (let i = 0; i < Math.round(1.2 * sr); i++) chL[i] = 0.0005;
    for (let i = Math.round(17.2 * sr); i < totalFrames; i++) chR[i] = 0.0004;

    const bounds = detectDecodedSilenceBounds([chL, chR], sr);
    expect(bounds.trimmedLeadSec).toBeGreaterThan(1.1);
    expect(bounds.trimmedLeadSec).toBeLessThanOrEqual(1.25);
    expect(bounds.trimmedTailSec).toBeGreaterThan(2.7);
    expect(bounds.trimmedTailSec).toBeLessThanOrEqual(2.85);

    // Intentional 7s ultra-soft intro is safely capped (never clipped past maxLeadTrimSec / 15%)
    const softIntro = new Float32Array(30 * sr);
    for (let i = 7 * sr; i < 29 * sr; i++) softIntro[i] = 0.4;
    const cappedBounds = detectDecodedSilenceBounds([softIntro], sr);
    expect(cappedBounds.trimmedLeadSec).toBeLessThanOrEqual(2.55);
    expect(cappedBounds.trimmedLeadSec).toBeGreaterThan(2.0);

    // Completely silent buffer returns untrimmed safely (never produces 0-length AudioBuffer)
    const silent = new Float32Array(5 * sr);
    const silentBounds = detectDecodedSilenceBounds([silent], sr);
    expect(silentBounds.startFrame).toBe(0);
    expect(silentBounds.endFrame).toBe(silent.length);

    // Hardware-clock transition scheduling places a 5.0s equal-power overlap directly before trimmed end
    const timing = computeGaplessTransitionTiming(260.0, 12.0, 265.0);
    expect(timing.fadeSec).toBeCloseTo(5.0, 5);
    expect(timing.xfadeStartCtxTime).toBeCloseTo(255.0, 5);
    expect(timing.nextEndCtxTime).toBeCloseTo(520.0, 5);
  });

  it('generates a 10s non-zero inaudible (-80 dBFS, ±3 LSB) PCM keep-alive WAV and routes master directly to ctx.destination', () => {
    const wav = createKeepAliveWavBytes();
    const expectedSamples = KEEP_ALIVE_DURATION_SEC * KEEP_ALIVE_SAMPLE_RATE;
    expect(wav.byteLength).toBe(44 + expectedSamples * 2);

    const header = String.fromCharCode(wav[0], wav[1], wav[2], wav[3], wav[8], wav[9], wav[10], wav[11]);
    expect(header).toBe('RIFFWAVE');

    // Inspect signed 16-bit little-endian PCM samples: must be non-zero yet bounded within ±10 LSB
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    let maxAbs = 0;
    let nonZeroCount = 0;
    for (let i = 0; i < expectedSamples; i++) {
      const sample = view.getInt16(44 + i * 2, true);
      const absVal = Math.abs(sample);
      if (absVal > maxAbs) maxAbs = absVal;
      if (absVal > 0) nonZeroCount++;
    }
    expect(maxAbs).toBe(KEEP_ALIVE_PEAK_LSB);
    expect(maxAbs).toBeGreaterThan(0);
    expect(maxAbs).toBeLessThanOrEqual(10);
    expect(nonZeroCount).toBeGreaterThan(expectedSamples * 0.5);

    // Seamless loop boundary: exact integer cycles (22 Hz * 10s = 220 cycles), starting and ending at 0
    expect(Number.isInteger(KEEP_ALIVE_FREQ_HZ * KEEP_ALIVE_DURATION_SEC)).toBe(true);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(44 + (expectedSamples - 1) * 2, true)).toBe(0);

    // Low-CPU screen-off background mode constants & toggle
    expect(BACKGROUND_BYPASS_RAMP_SEC).toBe(0.05);
    expect(FOREGROUND_TICK_INTERVAL_MS).toBe(50);
    expect(BACKGROUND_TICK_INTERVAL_MS).toBe(1000);
    const bgEngine = new ResonantAudioEngine();
    const bypassCalls: boolean[] = [];
    (bgEngine as unknown as { fxBus: { setLowPowerBypass: (b: boolean) => void } }).fxBus = {
      setLowPowerBypass: (b: boolean) => bypassCalls.push(b),
    };
    bgEngine.setBackgroundMode(true);
    expect(bgEngine.isBackgroundMode()).toBe(true);
    bgEngine.setBackgroundMode(false);
    expect(bgEngine.isBackgroundMode()).toBe(false);
    expect(bypassCalls).toEqual([true, false]);

    // Direct ctx.destination routing (zero WebRTC MediaStreamAudioDestinationNode jitter)
    const connected: unknown[] = [];
    const fakeSource = {
      connect(dest: unknown) {
        connected.push(dest);
        return dest;
      },
    } as unknown as AudioNode;
    const fakeDest = { id: 'ctx.destination' } as unknown as AudioNode;
    connectMasterToDestination(fakeSource, fakeDest);
    expect(connected).toEqual([fakeDest]);
  });

  it('wires Carrier Tone volume slider directly to the live carrier master gain node via setTargetAtTime and mutes cleanly at 0%', () => {
    expect(computeCarrierMasterGain(0)).toBe(0);
    expect(computeCarrierMasterGain(0.0005)).toBe(0);
    expect(computeCarrierMasterGain(0.5)).toBeCloseTo(0.275, 5);
    expect(computeCarrierMasterGain(1.0)).toBeCloseTo(0.55, 5);
    expect(computeCarrierMasterGain(0.5)).toBeGreaterThan(computeCarrierMasterGain(0.2));
    expect(computeCarrierMasterGain(1.0)).toBeGreaterThan(computeCarrierMasterGain(0.5));

    // Verify live setCarrierVolume calls setTargetAtTime directly on the active carrierGain node
    const calls: Array<{ value: number; startTime: number; timeConstant: number }> = [];
    const engine = new ResonantAudioEngine();
    const internal = engine as unknown as {
      isPlaying: boolean;
      groundingActive: boolean;
      ctx: { currentTime: number };
      activeConfig: SessionConfig;
      carrierGain: {
        gain: {
          setTargetAtTime: (value: number, startTime: number, timeConstant: number) => void;
        };
      };
    };
    internal.isPlaying = true;
    internal.groundingActive = false;
    internal.ctx = { currentTime: 42.5 };
    internal.activeConfig = { ...DEFAULT_SESSION_CONFIG };
    internal.carrierGain = {
      gain: {
        setTargetAtTime(value: number, startTime: number, timeConstant: number) {
          calls.push({ value, startTime, timeConstant });
        },
      },
    };

    const midGain = engine.setCarrierVolume(0.6);
    const maxGain = engine.setCarrierVolume(1.0);
    const muteGain = engine.setCarrierVolume(0);

    expect(midGain).toBeCloseTo(0.33, 5);
    expect(maxGain).toBeCloseTo(0.55, 5);
    expect(muteGain).toBe(0);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({ value: midGain, startTime: 42.5, timeConstant: 0.03 });
    expect(calls[1]).toEqual({ value: maxGain, startTime: 42.5, timeConstant: 0.03 });
    expect(calls[2]).toEqual({ value: 0, startTime: 42.5, timeConstant: 0.03 });
  });

  it('disables Direct Track Modulation by default while keeping old #preset= links backward-compatible', () => {
    expect(DEFAULT_SESSION_CONFIG.directTrackModulation).toBe(false);
    expect(DEFAULT_SESSION_CONFIG.directTrackModDepth).toBe(0);

    const hash = encodePresetHash({
      ...DEFAULT_SESSION_CONFIG,
      directTrackModulation: true,
      directTrackModDepth: 0.45,
    });
    const decoded = decodePresetHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.directTrackModulation).toBe(false);
    expect(decoded!.directTrackModDepth).toBe(0);
  });

  it('caps DPR cleanly (1.5 desktop, 1.25 mobile/touch) and dials down Velvet Bloom when rolling frame time exceeds 22 ms', () => {
    expect(DESKTOP_MAX_DPR).toBe(1.5);
    expect(MOBILE_TOUCH_MAX_DPR).toBe(1.25);
    expect(ADAPTIVE_FRAME_BUDGET_MS).toBe(22.0);

    expect(computeEffectiveDpr(3.0, false)).toBe(1.5);
    expect(computeEffectiveDpr(1.25, false)).toBe(1.25);
    expect(computeEffectiveDpr(3.0, true)).toBe(1.25);
    expect(computeEffectiveDpr(1.0, true)).toBe(1.0);

    // Healthy 16.6ms frames preserve full bloom
    let bloom = createAdaptiveBloomState();
    for (let i = 0; i < 20; i++) {
      bloom = updateAdaptiveBloomState(bloom, 16.6);
    }
    expect(bloom.bloomScale).toBe(1.0);
    expect(bloom.skipBloomPasses).toBe(false);

    // Slow 32ms frames push rolling average > 22 ms and automatically dial down / skip bloom passes
    for (let i = 0; i < 25; i++) {
      bloom = updateAdaptiveBloomState(bloom, 32.0);
    }
    expect(bloom.rollingFrameMs).toBeGreaterThan(22.0);
    expect(bloom.bloomScale).toBeLessThan(0.2);
    expect(bloom.skipBloomPasses).toBe(true);
  });

  it('slows Chladni Sand Auto Scale and dwells 6–10 seconds on each locked resonant mandala before gliding to the next', () => {
    expect(AUTO_SCALE_PERIOD_SEC).toBeGreaterThanOrEqual(300);
    expect(AUTO_SCALE_DWELL_MIN_SEC).toBe(6.0);
    expect(AUTO_SCALE_DWELL_MAX_SEC).toBe(10.0);

    const ctrl = new CymaticAutoScaleController();
    ctrl.reset(1.0);

    const dt = 0.1; // 100ms simulation ticks
    const dwells: Array<{ modeId: string; durationSec: number; scale: number }> = [];
    let inDwell = false;
    let activeModeId = '';
    let activeDwellSec = 0;
    let activeScale = 1.0;

    // Simulate 65 seconds of Chladni Sand Auto Scale at 528 Hz
    for (let step = 0; step < 650; step++) {
      const res = ctrl.step({
        dtSec: dt,
        geometry: 'circle',
        carrierHz: 528,
        isChladniSand: true,
      });

      if (res.isDwelling) {
        if (!inDwell) {
          inDwell = true;
          activeModeId = res.lockedModeId ?? '';
          activeDwellSec = dt;
          activeScale = res.scale;
        } else {
          activeDwellSec += dt;
          // While dwelling on a locked mandala, scale stays rock-steady!
          expect(res.scale).toBeCloseTo(activeScale, 5);
        }
      } else if (inDwell) {
        dwells.push({ modeId: activeModeId, durationSec: activeDwellSec, scale: activeScale });
        inDwell = false;
        activeDwellSec = 0;
      }
    }

    // Must complete at least 2 distinct locked mandala dwells within 65s, each lasting 6–10 seconds!
    expect(dwells.length).toBeGreaterThanOrEqual(2);
    for (const d of dwells) {
      expect(d.durationSec).toBeGreaterThanOrEqual(5.9);
      expect(d.durationSec).toBeLessThanOrEqual(10.2);
    }
    // Consecutive dwells advance to distinct resonant mandalas
    expect(dwells[0].modeId).not.toBe(dwells[1].modeId);
    expect(dwells[1].scale).toBeGreaterThan(dwells[0].scale);
  });
});

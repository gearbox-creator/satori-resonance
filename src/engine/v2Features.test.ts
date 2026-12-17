import { describe, expect, it } from 'vitest';
import { DEFAULT_DRAWER_STATES } from '../components/MeditationPlayerTab';
import {
  DEFAULT_SESSION_CONFIG,
  evaluateAutoLightJourney,
  getEffectiveToneLayers,
  type SessionConfig,
} from '../data/presets';
import {
  DC_BLOCKER_HZ,
  MASTER_LIMITER_THRESHOLD_DB,
  MAX_FX_FEEDBACK,
  resolveSuiteResumeCursor,
} from './audioEngine';
import {
  CHLADNI_CIRCLE_C,
  CHLADNI_CIRCLE_RADIAL_BETA,
  CHLADNI_MORPH_DURATION_SEC,
  CHLADNI_PLATE_GAMMA,
  CHLADNI_SQUARE_C,
  CIRCLE_PLATE_MODES,
  ChladniModeMorpher,
  SIGNATURE_FREQUENCIES,
  SQUARE_PLATE_MODES,
  WAVE_GRID_SIZE,
  WAVE_PDE_C2,
  applyMagneticSnap,
  computeLorentzianPlateModes,
  computeToneLayerNormalization,
  computeWaveSimOmega,
  formatToneStackSummary,
  mapFrequencyToCymaticMode,
} from './cymatics';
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

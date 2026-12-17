import { describe, expect, it } from 'vitest';
import { DEFAULT_SESSION_CONFIG, getEffectiveToneLayers, type SessionConfig } from '../data/presets';
import {
  CHLADNI_CIRCLE_C,
  CHLADNI_SQUARE_C,
  CIRCLE_PLATE_MODES,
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
  it('defines ~30 physical Square and Circle eigenmodes obeying Chladni Law exactly', () => {
    expect(SQUARE_PLATE_MODES.length).toBeGreaterThanOrEqual(28);
    expect(SQUARE_PLATE_MODES.length).toBeLessThanOrEqual(36);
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

    expect(CIRCLE_PLATE_MODES.length).toBeGreaterThanOrEqual(28);
    expect(CIRCLE_PLATE_MODES.length).toBeLessThanOrEqual(36);
    for (const mode of CIRCLE_PLATE_MODES) {
      expect(Number.isInteger(mode.p1)).toBe(true);
      expect(Number.isInteger(mode.p2)).toBe(true);
      expect(mode.eigenHz).toBeCloseTo(
        CHLADNI_CIRCLE_C * Math.pow(mode.p1 + 2 * mode.p2, 2),
        3
      );
    }
  });

  it('peaks sharply at exact plate eigenfrequencies with RMS-normalized top-4 weights', () => {
    // Square (3, 4) has exact eigenHz = 21.12 * (9 + 16) = 528.0 Hz
    const sq528 = computeLorentzianPlateModes('square', [{ hz: 528, amp: 1.0 }], 1.0);
    expect(sq528.topModes[0].mode.p1).toBe(3);
    expect(sq528.topModes[0].mode.p2).toBe(4);
    expect(sq528.peakResponse).toBeCloseTo(1.0, 5);
    expect(sq528.resonanceSharpness).toBeCloseTo(1.0, 5);
    expect(sq528.topModes[0].weight).toBeGreaterThan(0.8);

    // RMS weight normalization: sum(w^2) == 1.0 and uniformVec4s matches topModes
    const sqRmsSq = sq528.topModes.reduce((acc, m) => acc + m.weight * m.weight, 0);
    expect(sqRmsSq).toBeCloseTo(1.0, 5);
    expect(sq528.uniformVec4s).toHaveLength(16);
    expect(sq528.uniformVec4s[0]).toBe(3);
    expect(sq528.uniformVec4s[1]).toBe(4);
    expect(sq528.uniformVec4s[3]).toBeCloseTo(sq528.topModes[0].weight, 5);

    // Circle (6, 2) + (0, 5) have exact eigenHz = 5.28 * 10^2 = 528.0 Hz
    const circ528 = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 1.0);
    expect(circ528.topModes[0].mode.p1).toBe(6);
    expect(circ528.topModes[0].mode.p2).toBe(2);
    expect(circ528.topModes[1].mode.p1).toBe(0);
    expect(circ528.topModes[1].mode.p2).toBe(5);
    expect(circ528.resonanceSharpness).toBeCloseTo(1.0, 5);
    const circRmsSq = circ528.topModes.reduce((acc, m) => acc + m.weight * m.weight, 0);
    expect(circRmsSq).toBeCloseTo(1.0, 5);
  });

  it('blends neighboring modes smoothly between resonances with lower resonance sharpness', () => {
    // Midpoint between Square (2,4) at 422.4 Hz and (3,4) at 528.0 Hz -> 475 Hz
    const sqMid = computeLorentzianPlateModes('square', [{ hz: 475, amp: 1.0 }], 1.0);
    expect(sqMid.resonanceSharpness).toBeLessThan(0.35);
    const sqPairIds = sqMid.topModes.slice(0, 2).map((m) => `${m.mode.p1},${m.mode.p2}`);
    expect(sqPairIds).toContain('2,4');
    expect(sqPairIds).toContain('3,4');
    // Both neighbors carry meaningful weight (smooth interference blend, neither 0 nor 1)
    expect(sqMid.topModes[0].weight).toBeGreaterThan(0.45);
    expect(sqMid.topModes[1].weight).toBeGreaterThan(0.45);

    // Midpoint between Circle p=9 (427.68 Hz) and p=10 (528.0 Hz) -> 478 Hz
    const circMid = computeLorentzianPlateModes('circle', [{ hz: 478, amp: 1.0 }], 1.0);
    expect(circMid.resonanceSharpness).toBeLessThan(0.35);
    const circPs = circMid.topModes.slice(0, 4).map((m) => m.mode.p1 + 2 * m.mode.p2);
    expect(circPs).toContain(9);
    expect(circPs).toContain(10);
  });

  it('simultaneously excites distinct physical plate modes for multi-tone chords and scales across plateScale', () => {
    // 528 Hz + 963 Hz chord on Square plate -> simultaneously excites ~528 Hz (3,4) AND ~950 Hz (3,6)
    const sqChord = computeLorentzianPlateModes(
      'square',
      [
        { hz: 528, amp: 0.75 },
        { hz: 963, amp: 0.75 },
      ],
      1.0
    );
    const sqTopIds = sqChord.topModes.map((m) => `${m.mode.p1},${m.mode.p2}`);
    expect(sqTopIds).toContain('3,4');
    expect(sqTopIds).toContain('3,6');

    // 528 Hz + 892 Hz chord on Circle plate -> simultaneously excites p=10 (6,2) AND p=13 (9,2)
    const circChord = computeLorentzianPlateModes(
      'circle',
      [
        { hz: 528, amp: 0.75 },
        { hz: 892.32, amp: 0.75 },
      ],
      1.0
    );
    const circTopIds = circChord.topModes.map((m) => `${m.mode.p1},${m.mode.p2}`);
    expect(circTopIds).toContain('6,2');
    expect(circTopIds).toContain('9,2');

    // Sweeping plateScale from 0.5x -> 1.0x -> 5.0x excites monotonically higher eigenfrequencies
    const lowScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 0.5);
    const midScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 1.0);
    const highScale = computeLorentzianPlateModes('circle', [{ hz: 528, amp: 1.0 }], 5.0);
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

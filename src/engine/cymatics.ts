/**
 * Physical standing-wave cymatics math, Resonance Lock landmarks, magnetic dial detents,
 * and equal-power multi-tone normalization shared by the Web Audio engine, WebGL2 shaders,
 * tactile Frequency Wheel, and unit tests.
 */

export const SIGNATURE_FREQUENCIES: readonly number[] = [
  136.1,
  174,
  285,
  396,
  417,
  432,
  528,
  639,
  741,
  852,
  963,
];

export const SIGNATURE_FREQUENCY_LABELS: Record<number, string> = {
  136.1: 'OM · Earth Year',
  174: 'Deep Grounding',
  285: 'Cellular Restoration',
  396: 'Tension Release',
  417: 'Creative Renewal',
  432: 'Natural Alignment',
  528: 'Heart Coherence',
  639: 'Compassion',
  741: 'Mental Clarity',
  852: 'Inner Vision',
  963: 'Gamma Awakening',
};

export interface ToneNormalizationResult {
  activeCount: number;
  normGain: number;
  effectiveLevels: number[];
}

/**
 * Automatic equal-power normalization (1 / sqrt(activeLayers)) for 1..4 stacked tones
 * so chords stay warm, consistent in perceived loudness, and headroom-safe.
 */
export function computeToneLayerNormalization(
  layers: ReadonlyArray<{ level: number; enabled?: boolean }>
): ToneNormalizationResult {
  const clamped = layers.slice(0, 4).map((l) => ({
    enabled: l.enabled !== false && l.level > 0.001,
    level: Math.max(0, Math.min(1, l.level)),
  }));

  const activeCount = clamped.filter((l) => l.enabled).length;
  if (activeCount === 0) {
    return {
      activeCount: 0,
      normGain: 1,
      effectiveLevels: clamped.map(() => 0),
    };
  }

  const normGain = 1 / Math.sqrt(activeCount);
  return {
    activeCount,
    normGain,
    effectiveLevels: clamped.map((l) => (l.enabled ? l.level * normGain : 0)),
  };
}

export interface CymaticEigenmode {
  hz: number;
  normalizedLog01: number;
  angularOrder: number;       // m: ~3 (136 Hz) -> ~13 (963 Hz)
  radialOrder: number;        // n: ~2 (136 Hz) -> ~7 (963 Hz)
  radialWaveNumber: number;   // k for circular Chladni-Bessel field
  resonanceLock: number;      // 0..1 (1 = snapped sharp on harmonic landmark)
  nearestLandmarkHz: number;
  landmarkDeltaHz: number;
}

const LOG_MIN_HZ = Math.log2(100);
const LOG_MAX_HZ = Math.log2(963);

/**
 * Map any carrier frequency (Hz) smoothly to circular Chladni-Bessel standing-wave
 * eigenmodes (m, n) and compute Resonance Lock intensity (0..1) near harmonic landmarks.
 */
export function mapFrequencyToCymaticMode(hz: number): CymaticEigenmode {
  const safeHz = Math.max(60, Math.min(4000, Number.isFinite(hz) ? hz : 528));
  const normalizedLog01 = Math.max(
    0,
    Math.min(1, (Math.log2(safeHz) - LOG_MIN_HZ) / (LOG_MAX_HZ - LOG_MIN_HZ))
  );

  let nearestLandmarkHz = SIGNATURE_FREQUENCIES[0];
  let minDelta = Infinity;
  for (const landmark of SIGNATURE_FREQUENCIES) {
    const d = Math.abs(safeHz - landmark);
    if (d < minDelta) {
      minDelta = d;
      nearestLandmarkHz = landmark;
    }
  }
  // Also recognize 250.56 Hz (32x Schumann 7.83 Hz) as a harmonic landmark
  const schumannDelta = Math.abs(safeHz - 250.56);
  if (schumannDelta < minDelta) {
    minDelta = schumannDelta;
    nearestLandmarkHz = 250.56;
  }

  // Smooth Gaussian resonance lock: crisp lock within ~±2 Hz, shimmering wave interference between landmarks
  const sigmaHz = Math.max(2.2, nearestLandmarkHz * 0.009);
  const resonanceLock = Math.exp(-0.5 * Math.pow(minDelta / sigmaHz, 2));

  // Smooth eigenmode mapping: low Hz -> wide bold 3–4 fold rings; high Hz -> intricate 10–13 fold crystalline stars
  const continuousM = 3.0 + normalizedLog01 * 10.0;
  const snappedM = Math.round(continuousM);
  const angularOrder = continuousM + (snappedM - continuousM) * resonanceLock;

  const continuousN = 2.0 + normalizedLog01 * 5.2;
  const snappedN = Math.round(continuousN);
  const radialOrder = continuousN + (snappedN - continuousN) * resonanceLock;

  const radialWaveNumber = 8.5 + radialOrder * 3.1;

  return {
    hz: safeHz,
    normalizedLog01,
    angularOrder,
    radialOrder,
    radialWaveNumber,
    resonanceLock,
    nearestLandmarkHz,
    landmarkDeltaHz: minDelta,
  };
}

/**
 * Apply magnetic snap detents for the tactile Frequency Wheel at signature frequencies.
 */
export function applyMagneticSnap(
  rawHz: number,
  snapWindowPct = 0.014
): { hz: number; snappedTo: number | null; label: string | null } {
  const clamped = Math.max(100, Math.min(963, rawHz));
  let bestLandmark: number | null = null;
  let bestDist = Infinity;

  for (const landmark of SIGNATURE_FREQUENCIES) {
    const windowHz = Math.max(3.2, landmark * snapWindowPct);
    const dist = Math.abs(clamped - landmark);
    if (dist <= windowHz && dist < bestDist) {
      bestDist = dist;
      bestLandmark = landmark;
    }
  }

  if (bestLandmark !== null) {
    return {
      hz: bestLandmark,
      snappedTo: bestLandmark,
      label: SIGNATURE_FREQUENCY_LABELS[bestLandmark] ?? null,
    };
  }

  return {
    hz: Number(clamped.toFixed(1)),
    snappedTo: null,
    label: null,
  };
}

export const WAVE_GRID_SIZE = 256;
/** CFL-stable squared wave speed (c^2 = 0.36 -> c = 0.60 < 0.866 limit for 9-point isotropic Laplacian). */
export const WAVE_PDE_C2 = 0.36;
export const CYMATIC_SCALE_MIN = 0.5;
export const CYMATIC_SCALE_MAX = 6.0;

/**
 * Calibrates real carrier frequency (Hz) and virtual Plate Scale (0.5x..6.0x) monotonically
 * into the wave grid's physical dispersion band (rad/substep) while staying strictly below
 * spatial/temporal Nyquist via a smooth monotonic soft-knee ceiling (< 0.46 rad/substep).
 */
export function computeWaveSimOmega(hz: number, plateScale = 1.0): number {
  const safeHz = Math.max(60, Math.min(2000, Number.isFinite(hz) ? hz : 528));
  const safeScale = Math.max(
    CYMATIC_SCALE_MIN,
    Math.min(CYMATIC_SCALE_MAX, Number.isFinite(plateScale) ? plateScale : 1.0)
  );
  const baseOmega = 0.022 * Math.pow(safeHz / 100, 0.72);
  const scaleMul = Math.pow(safeScale, 0.76);
  const raw = baseOmega * scaleMul;
  return 0.46 * Math.tanh(raw / 0.46);
}

export function formatToneStackSummary(
  layers: ReadonlyArray<{ hz: number; enabled?: boolean; label?: string }>
): string {
  const active = layers.filter((l) => l.enabled !== false);
  if (active.length === 0) return '528 Hz';
  return (
    active
      .slice(0, 4)
      .map((l) => (Number.isInteger(l.hz) ? `${l.hz}` : `${Number(l.hz.toFixed(1))}`))
      .join(' + ') + ' Hz'
  );
}

// ============================================================================
// Physical Kirchhoff-Love / Chladni's Law Brass-Plate Eigenmode Banks
// & High-Q Lorentzian Modal Synthesis Solver
// ============================================================================

/** Square brass plate bending-wave constant: f_nm = CHLADNI_SQUARE_C * (n^2 + m^2).
 * Calibrated so (3, 4) resonates cleanly at 528.0 Hz (21.12 * 25) and 100..963 Hz × 0.5x..6.0x
 * spans the full fundamental-to-cathedral eigenmode spectrum. */
export const CHLADNI_SQUARE_C = 21.12;

/** Circular brass plate Chladni's Law constant: f_mn = CHLADNI_CIRCLE_C * (m + 2*n)^2.
 * Calibrated so (6, 2) / (0, 5) resonate cleanly at 528.0 Hz (5.28 * 100) and (7, 2) at 638.9 Hz. */
export const CHLADNI_CIRCLE_C = 5.28;

/** High-Q brass plate modal damping factor (gamma ≈ 0.048 -> Q = 1 / gamma ≈ 20.8). */
export const CHLADNI_PLATE_GAMMA = 0.048;

export interface ChladniPlateMode {
  id: string;
  geometry: 'circle' | 'square';
  /** Square plate: integer mode index n; Circle plate: integer angular nodal diameters m. */
  p1: number;
  /** Square plate: integer mode index m; Circle plate: integer radial nodal circles n. */
  p2: number;
  /** Square plate: +1 (symmetric) or -1 (antisymmetric) parity; Circle plate: +1. */
  sign: 1 | -1;
  /** Natural physical eigenfrequency in Hz governed by Chladni's Law. */
  eigenHz: number;
  /** Relative transducer modal coupling (1.0 primary, 0.68 companion radial/sub-harmonic). */
  coupling: number;
}

const RAW_SQUARE_MODES: ReadonlyArray<[number, number, 1 | -1]> = [
  [1, 2, 1],   // n^2+m^2 = 5   ->  105.60 Hz
  [2, 2, 1],   // 8             ->  168.96 Hz
  [1, 3, 1],   // 10            ->  211.20 Hz
  [2, 3, -1],  // 13            ->  274.56 Hz
  [1, 4, 1],   // 17            ->  359.04 Hz
  [3, 3, 1],   // 18            ->  380.16 Hz
  [2, 4, -1],  // 20            ->  422.40 Hz
  [3, 4, 1],   // 25            ->  528.00 Hz
  [1, 5, -1],  // 26            ->  549.12 Hz
  [2, 5, 1],   // 29            ->  612.48 Hz
  [4, 4, 1],   // 32            ->  675.84 Hz
  [3, 5, -1],  // 34            ->  718.08 Hz
  [1, 6, 1],   // 37            ->  781.44 Hz
  [2, 6, -1],  // 40            ->  844.80 Hz
  [4, 5, 1],   // 41            ->  865.92 Hz
  [3, 6, 1],   // 45            ->  950.40 Hz
  [5, 5, 1],   // 50            -> 1056.00 Hz
  [4, 6, -1],  // 52            -> 1098.24 Hz
  [2, 7, 1],   // 53            -> 1119.36 Hz
  [3, 7, -1],  // 58            -> 1224.96 Hz
  [5, 6, 1],   // 61            -> 1288.32 Hz
  [4, 7, -1],  // 65            -> 1372.80 Hz
  [2, 8, 1],   // 68            -> 1436.16 Hz
  [3, 8, 1],   // 73            -> 1541.76 Hz
  [5, 7, -1],  // 74            -> 1562.88 Hz
  [4, 8, 1],   // 80            -> 1689.60 Hz
  [6, 7, -1],  // 85            -> 1795.20 Hz
  [5, 8, 1],   // 89            -> 1879.68 Hz
  [6, 8, -1],  // 100           -> 2112.00 Hz
  [5, 9, 1],   // 106           -> 2238.72 Hz
  [7, 8, -1],  // 113           -> 2386.56 Hz
  [8, 9, 1],   // 145           -> 3062.40 Hz
];

export const SQUARE_PLATE_MODES: readonly ChladniPlateMode[] = RAW_SQUARE_MODES.map(
  ([n, m, sign]) => ({
    id: `sq-${n}-${m}-${sign > 0 ? 'p' : 'm'}`,
    geometry: 'square',
    p1: n,
    p2: m,
    sign,
    eigenHz: Number((CHLADNI_SQUARE_C * (n * n + m * m)).toFixed(4)),
    coupling: 1.0,
  })
);

// Circular plate: (m = angular nodal diameters, n = radial nodal circles, coupling)
// Natural Chladni degeneracies (m + 2n = const) pair azimuthal lotus modes with radial/sub-harmonic
// companions, producing authentic closed circular Ernst Chladni mandalas purely from the physics.
const RAW_CIRCLE_MODES: ReadonlyArray<[number, number, number]> = [
  [2, 1, 1.0],   // m+2n = 4  ->   84.48 Hz
  [0, 2, 0.68],  // 4         ->   84.48 Hz
  [3, 1, 1.0],   // 5         ->  132.00 Hz
  [4, 1, 1.0],   // 6         ->  190.08 Hz
  [0, 3, 0.68],  // 6         ->  190.08 Hz
  [5, 1, 1.0],   // 7         ->  258.72 Hz
  [3, 2, 0.68],  // 7         ->  258.72 Hz
  [4, 2, 1.0],   // 8         ->  337.92 Hz
  [0, 4, 0.68],  // 8         ->  337.92 Hz
  [5, 2, 1.0],   // 9         ->  427.68 Hz
  [3, 3, 0.68],  // 9         ->  427.68 Hz
  [6, 2, 1.0],   // 10        ->  528.00 Hz
  [0, 5, 0.68],  // 10        ->  528.00 Hz
  [7, 2, 1.0],   // 11        ->  638.88 Hz
  [3, 4, 0.68],  // 11        ->  638.88 Hz
  [8, 2, 1.0],   // 12        ->  760.32 Hz
  [4, 4, 0.68],  // 12        ->  760.32 Hz
  [9, 2, 1.0],   // 13        ->  892.32 Hz
  [3, 5, 0.68],  // 13        ->  892.32 Hz
  [10, 2, 1.0],  // 14        -> 1034.88 Hz
  [0, 7, 0.68],  // 14        -> 1034.88 Hz
  [9, 3, 1.0],   // 15        -> 1188.00 Hz
  [3, 6, 0.68],  // 15        -> 1188.00 Hz
  [12, 2, 1.0],  // 16        -> 1351.68 Hz
  [8, 4, 0.72],  // 16        -> 1351.68 Hz
  [12, 3, 1.0],  // 18        -> 1710.72 Hz
  [6, 6, 0.68],  // 18        -> 1710.72 Hz
  [12, 4, 1.0],  // 20        -> 2112.00 Hz
  [0, 10, 0.65], // 20        -> 2112.00 Hz
  [14, 4, 1.0],  // 22        -> 2555.52 Hz
  [16, 4, 1.0],  // 24        -> 3041.28 Hz
  [8, 8, 0.68],  // 24        -> 3041.28 Hz
];

export const CIRCLE_PLATE_MODES: readonly ChladniPlateMode[] = RAW_CIRCLE_MODES.map(
  ([m, n, coupling]) => ({
    id: `circ-${m}-${n}`,
    geometry: 'circle',
    p1: m,
    p2: n,
    sign: 1,
    eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(m + 2 * n, 2)).toFixed(4)),
    coupling,
  })
);

export interface ExcitedChladniMode {
  mode: ChladniPlateMode;
  /** Unnormalized summed Lorentzian response across all active tone layers. */
  rawResponse: number;
  /** RMS-normalized modal weight passed to the WebGL2 Chladni field shader. */
  weight: number;
}

export interface LorentzianPlateResult {
  geometry: 'circle' | 'square';
  effectiveHz: number[];
  /** Top 4 physically excited modes, RMS-normalized so sum(weight^2) == 1. */
  topModes: [ExcitedChladniMode, ExcitedChladniMode, ExcitedChladniMode, ExcitedChladniMode];
  /** Packed 16-float uniform array for 4 x vec4(p1, p2, sign, weight). */
  uniformVec4s: Float32Array;
  /** 0..1 resonance lock sharpness (~1.0 right on an eigenfrequency, lower between resonances). */
  resonanceSharpness: number;
  /** Highest raw Lorentzian response across all plate modes. */
  peakResponse: number;
}

/**
 * Smoothly maps virtual Plate Scale (0.5x..6.0x) to an effective excitation frequency multiplier.
 * Exact 1.0x identity at plateScale = 1.0 so real carrier Hz hits physical plate eigenfrequencies directly.
 */
export function plateScaleToFreqMultiplier(plateScale = 1.0): number {
  const safeScale = Math.max(
    CYMATIC_SCALE_MIN,
    Math.min(CYMATIC_SCALE_MAX, Number.isFinite(plateScale) ? plateScale : 1.0)
  );
  return Math.pow(safeScale, 0.72);
}

/**
 * True physical Kirchhoff-Love / Chladni's Law Lorentzian modal resonance solver.
 * Evaluates all 32 physical plate eigenmodes against 1..4 active tone layers in < 0.05 ms,
 * returning the top 4 RMS-normalized excited modes and resonance sharpness for GPU synthesis.
 */
export function computeLorentzianPlateModes(
  geometry: 'circle' | 'square',
  tones: ReadonlyArray<{ hz: number; amp: number }>,
  plateScale = 1.0,
  gamma = CHLADNI_PLATE_GAMMA
): LorentzianPlateResult {
  const bank = geometry === 'square' ? SQUARE_PLATE_MODES : CIRCLE_PLATE_MODES;
  const safeGamma = Math.max(0.005, Math.min(0.5, Number.isFinite(gamma) ? gamma : CHLADNI_PLATE_GAMMA));
  const scaleMul = plateScaleToFreqMultiplier(plateScale);

  // Filter active tones (fallback to 528 Hz if empty/muted so the plate always has a valid resting mode)
  const activeTones: Array<{ fEff: number; amp: number }> = [];
  for (let i = 0; i < Math.min(4, tones.length); i++) {
    const t = tones[i];
    if (!t || !Number.isFinite(t.hz) || t.amp <= 0.002) continue;
    const safeHz = Math.max(40, Math.min(4000, t.hz));
    activeTones.push({ fEff: safeHz * scaleMul, amp: Math.max(0, t.amp) });
  }
  if (activeTones.length === 0) {
    activeTones.push({ fEff: 528 * scaleMul, amp: 1.0 });
  }

  // Track best pure Lorentzian match per tone for physical resonance sharpness (0..1)
  const toneMaxLor = new Float64Array(activeTones.length);
  const scored: Array<{ mode: ChladniPlateMode; rawResponse: number }> = new Array(bank.length);

  for (let mIdx = 0; mIdx < bank.length; mIdx++) {
    const mode = bank[mIdx];
    const fMn = mode.eigenHz;
    const fMn2 = fMn * fMn;
    let raw = 0;

    for (let tIdx = 0; tIdx < activeTones.length; tIdx++) {
      const { fEff, amp } = activeTones[tIdx];
      const fEff2 = fEff * fEff;
      const dampTerm = safeGamma * fEff * fMn;
      const diffTerm = fEff2 - fMn2;
      const denom = Math.hypot(diffTerm, dampTerm);
      const lor = denom > 1e-9 ? dampTerm / denom : 1.0;

      if (lor > toneMaxLor[tIdx]) {
        toneMaxLor[tIdx] = lor;
      }
      raw += amp * mode.coupling * lor;
    }

    scored[mIdx] = { mode, rawResponse: raw };
  }

  // Sort descending by physical Lorentzian excitation (deterministic tie-break)
  scored.sort((a, b) => {
    const diff = b.rawResponse - a.rawResponse;
    if (Math.abs(diff) > 1e-12) return diff;
    if (b.mode.coupling !== a.mode.coupling) return b.mode.coupling - a.mode.coupling;
    return a.mode.eigenHz - b.mode.eigenHz;
  });

  const top4Raw = [scored[0], scored[1], scored[2], scored[3]];
  const rms = Math.hypot(
    top4Raw[0].rawResponse,
    top4Raw[1].rawResponse,
    top4Raw[2].rawResponse,
    top4Raw[3].rawResponse
  );

  const uniformVec4s = new Float32Array(16);
  const topModes = top4Raw.map((entry, idx) => {
    const weight = rms > 1e-8 ? entry.rawResponse / rms : idx === 0 ? 1.0 : 0.0;
    const off = idx * 4;
    uniformVec4s[off] = entry.mode.p1;
    uniformVec4s[off + 1] = entry.mode.p2;
    uniformVec4s[off + 2] = entry.mode.sign;
    uniformVec4s[off + 3] = weight;
    return {
      mode: entry.mode,
      rawResponse: entry.rawResponse,
      weight,
    };
  }) as [ExcitedChladniMode, ExcitedChladniMode, ExcitedChladniMode, ExcitedChladniMode];

  let weightedSharpness = 0;
  let totalAmp = 0;
  for (let tIdx = 0; tIdx < activeTones.length; tIdx++) {
    weightedSharpness += activeTones[tIdx].amp * toneMaxLor[tIdx];
    totalAmp += activeTones[tIdx].amp;
  }
  const resonanceSharpness = Math.max(0, Math.min(1, totalAmp > 1e-6 ? weightedSharpness / totalAmp : 0));

  return {
    geometry,
    effectiveHz: activeTones.map((t) => t.fEff),
    topModes,
    uniformVec4s,
    resonanceSharpness,
    peakResponse: topModes[0].rawResponse,
  };
}

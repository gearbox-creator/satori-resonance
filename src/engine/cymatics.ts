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
 * Calibrated for a large studio brass disc so signature frequencies (136.1, 174, 285, 396, 432,
 * 528, 639, 741, 852, 963 Hz) each lock onto a visually distinct symmetry order & archetype,
 * with full 0.5x–6.0x headroom up to m=24, n=12 (6,267 Hz, zero ceiling clamp). */
export const CHLADNI_CIRCLE_C = 2.72;

/** High-Q brass plate modal damping factor (gamma = 0.0105 -> Q = 1 / gamma ≈ 95.2). */
export const CHLADNI_PLATE_GAMMA = 0.0105;

/** Default axisymmetric radial J_0 companion coupling ratio when a mode does not specify one. */
export const CHLADNI_CIRCLE_RADIAL_BETA = 0.36;

export type ChladniArchetype = 'star-web' | 'cellular' | 'lotus' | 'kirchhoff-square';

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
  /** Relative transducer modal coupling (1.0 primary). */
  coupling: number;
  /** Mode-specific axisymmetric J_0 radial coupling (0.0–0.08 Star-Web, 0.18–0.28 Cellular, 0.34–0.42 Lotus). */
  radialBeta: number;
  /** Optional subtle 2*m harmonic overtone coupling for interlocking Cellular/Honeycomb lattices. */
  harmonic2Amp: number;
  /** Geometric coupling archetype for visual diversity across the frequency spectrum. */
  archetype: ChladniArchetype;
  /** Optional coupled second polar harmonic (m2, n2, w2) for non-dartboard curved Pure Polar modes. */
  pairM2?: number;
  pairN2?: number;
  pairW2?: number;
}

const RAW_SQUARE_MODES: ReadonlyArray<[number, number, 1 | -1]> = [
  [1, 2, 1],    // n^2+m^2 =   5 ->  105.60 Hz
  [2, 2, 1],    //             8 ->  168.96 Hz
  [1, 3, 1],    //            10 ->  211.20 Hz
  [2, 3, -1],   //            13 ->  274.56 Hz
  [1, 4, 1],    //            17 ->  359.04 Hz
  [3, 3, 1],    //            18 ->  380.16 Hz
  [2, 4, -1],   //            20 ->  422.40 Hz
  [3, 4, 1],    //            25 ->  528.00 Hz
  [1, 5, -1],   //            26 ->  549.12 Hz
  [2, 5, 1],    //            29 ->  612.48 Hz
  [4, 4, 1],    //            32 ->  675.84 Hz
  [3, 5, -1],   //            34 ->  718.08 Hz
  [1, 6, 1],    //            37 ->  781.44 Hz
  [2, 6, -1],   //            40 ->  844.80 Hz
  [4, 5, 1],    //            41 ->  865.92 Hz
  [3, 6, 1],    //            45 ->  950.40 Hz
  [5, 5, 1],    //            50 -> 1056.00 Hz
  [4, 6, -1],   //            52 -> 1098.24 Hz
  [2, 7, 1],    //            53 -> 1119.36 Hz
  [3, 7, -1],   //            58 -> 1224.96 Hz
  [5, 6, 1],    //            61 -> 1288.32 Hz
  [4, 7, -1],   //            65 -> 1372.80 Hz
  [2, 8, 1],    //            68 -> 1436.16 Hz
  [3, 8, 1],    //            73 -> 1541.76 Hz
  [5, 7, -1],   //            74 -> 1562.88 Hz
  [4, 8, 1],    //            80 -> 1689.60 Hz
  [6, 7, -1],   //            85 -> 1795.20 Hz
  [5, 8, 1],    //            89 -> 1879.68 Hz
  [6, 8, -1],   //           100 -> 2112.00 Hz
  [5, 9, 1],    //           106 -> 2238.72 Hz
  [7, 8, -1],   //           113 -> 2386.56 Hz
  [6, 9, 1],    //           117 -> 2471.04 Hz
  [7, 9, -1],   //           130 -> 2745.60 Hz
  [6, 10, 1],   //           136 -> 2872.32 Hz
  [8, 9, -1],   //           145 -> 3062.40 Hz
  [7, 10, 1],   //           149 -> 3146.88 Hz
  [8, 10, 1],   //           164 -> 3463.68 Hz
  [9, 10, -1],  //           181 -> 3822.72 Hz
  [9, 11, 1],   //           202 -> 4266.24 Hz
  [10, 11, -1], //           221 -> 4667.52 Hz
  [10, 12, 1],  //           244 -> 5153.28 Hz
  [11, 13, -1], //           290 -> 6124.80 Hz
  [12, 14, 1],  //           340 -> 7180.80 Hz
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
    radialBeta: 0,
    harmonic2Amp: 0,
    archetype: 'kirchhoff-square',
  })
);

// Circular plate: [m (angular nodal diameters), n (radial nodal circles), archetype, radialBeta, harmonic2Amp]
// Every entry obeys Chladni's circular-plate Law f_mn = CHLADNI_CIRCLE_C * (m + 2*n)^2, spanning
// m up to 24 and n up to 12 (6,267 Hz) with varied coupling archetypes:
//   - star-web (beta 0.00–0.08): crisp classic radiating spoke-and-ring Chladni plates (e.g. 639 Hz)
//   - cellular (beta 0.18–0.28 + 2*m overtone): interlocking honeycomb / arched nodal cells (e.g. 528, 963 Hz)
//   - lotus    (beta 0.34–0.42): sacred curved flower-petal rosettes (e.g. 174, 432 Hz)
const RAW_CIRCLE_MODES: ReadonlyArray<[number, number, ChladniArchetype, number, number]> = [
  [2,  2, 'lotus',    0.36, 0.00], // p= 6 ->   97.92 Hz
  [3,  2, 'star-web', 0.05, 0.00], // p= 7 ->  133.28 Hz (136.1 Hz OM)
  [4,  2, 'lotus',    0.38, 0.00], // p= 8 ->  174.08 Hz (174 Hz Grounding)
  [5,  2, 'cellular', 0.22, 0.28], // p= 9 ->  220.32 Hz
  [6,  2, 'star-web', 0.04, 0.00], // p=10 ->  272.00 Hz (285 Hz Restoration)
  [5,  3, 'lotus',    0.36, 0.00], // p=11 ->  329.12 Hz
  [4,  4, 'cellular', 0.24, 0.30], // p=12 ->  391.68 Hz (396 Hz Release)
  [7,  3, 'lotus',    0.35, 0.00], // p=13 ->  459.68 Hz (432 Hz Alignment)
  [6,  4, 'cellular', 0.22, 0.30], // p=14 ->  533.12 Hz (528 Hz Heart Coherence)
  [9,  3, 'star-web', 0.03, 0.00], // p=15 ->  612.00 Hz (639 Hz Compassion Star-Web)
  [8,  4, 'lotus',    0.38, 0.00], // p=16 ->  696.32 Hz
  [7,  5, 'cellular', 0.24, 0.28], // p=17 ->  786.08 Hz (741 Hz Mental Clarity)
  [10, 4, 'star-web', 0.06, 0.00], // p=18 ->  881.28 Hz (852 Hz Inner Vision)
  [11, 4, 'cellular', 0.20, 0.32], // p=19 ->  981.92 Hz (963 Hz Gamma Crystalline Disc)
  [12, 4, 'lotus',    0.36, 0.00], // p=20 -> 1088.00 Hz
  [9,  6, 'star-web', 0.04, 0.00], // p=21 -> 1199.52 Hz
  [12, 5, 'cellular', 0.22, 0.30], // p=22 -> 1316.48 Hz
  [13, 5, 'lotus',    0.35, 0.00], // p=23 -> 1438.88 Hz
  [12, 6, 'star-web', 0.05, 0.00], // p=24 -> 1566.72 Hz (432 Hz @ 6.0x)
  [15, 5, 'cellular', 0.24, 0.30], // p=25 -> 1700.00 Hz
  [14, 6, 'lotus',    0.36, 0.00], // p=26 -> 1838.72 Hz
  [15, 6, 'cellular', 0.21, 0.30], // p=27 -> 1982.88 Hz (528 Hz @ 6.0x)
  [16, 6, 'star-web', 0.04, 0.00], // p=28 -> 2132.48 Hz
  [15, 7, 'lotus',    0.35, 0.00], // p=29 -> 2287.52 Hz (639 Hz @ 6.0x)
  [16, 7, 'cellular', 0.22, 0.28], // p=30 -> 2448.00 Hz
  [17, 7, 'star-web', 0.05, 0.00], // p=31 -> 2613.92 Hz (741 Hz @ 6.0x)
  [18, 7, 'lotus',    0.34, 0.00], // p=32 -> 2785.28 Hz
  [18, 8, 'cellular', 0.22, 0.30], // p=34 -> 3144.32 Hz (852 Hz @ 6.0x)
  [20, 8, 'star-web', 0.04, 0.00], // p=36 -> 3525.12 Hz (963 Hz @ 6.0x)
  [20, 9, 'cellular', 0.20, 0.28], // p=38 -> 3927.68 Hz
  [20,10, 'lotus',    0.34, 0.00], // p=40 -> 4352.00 Hz
  [22,10, 'star-web', 0.05, 0.00], // p=42 -> 4798.08 Hz
  [23,11, 'cellular', 0.22, 0.28], // p=45 -> 5508.00 Hz
  [24,12, 'lotus',    0.34, 0.00], // p=48 -> 6266.88 Hz (m=24, n=12 headroom!)
];

export const CIRCLE_PLATE_MODES: readonly ChladniPlateMode[] = RAW_CIRCLE_MODES.map(
  ([m, n, archetype, radialBeta, harmonic2Amp]) => ({
    id: `circ-${m}-${n}`,
    geometry: 'circle',
    p1: m,
    p2: n,
    sign: 1,
    eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(m + 2 * n, 2)).toFixed(4)),
    coupling: 1.0,
    radialBeta,
    harmonic2Amp,
    archetype,
  })
);

// Coupled Two-Mode Pure Polar Bessel mode table:
// Every entry pairs primary (m1, n1) with a harmonically related partner (m2, n2) at balanced
// coupling w2 in [0.60, 0.80] so Z(r,θ) = w1*J_m1(k1*r)cos(m1*θ) + w2*J_m2(k2*r)cos(m2*θ)
// genuinely curves, pinches, and interlocks into etched petals, beaded chains & cellular rings
// (NEVER collapsing into a plain straight-line dartboard!).
// [m1, n1, m2, n2, w2]
const RAW_POLAR_MODES: ReadonlyArray<[number, number, number, number, number]> = [
  [4,  1,  2,  3, 0.70], // p= 6 ->   97.92 Hz
  [3,  2,  6,  1, 0.68], // p= 7 ->  133.28 Hz (136.1 Hz OM)
  [4,  2,  8,  3, 0.72], // p= 8 ->  174.08 Hz (174 Hz Grounding)
  [5,  2, 10,  1, 0.66], // p= 9 ->  220.32 Hz
  [6,  2,  3,  4, 0.74], // p=10 ->  272.00 Hz (285 Hz Restoration)
  [5,  3, 10,  2, 0.70], // p=11 ->  329.12 Hz (528 Hz @ 0.5x)
  [6,  3, 12,  2, 0.72], // p=12 ->  391.68 Hz (396 Hz Release)
  [7,  3, 14,  2, 0.68], // p=13 ->  459.68 Hz (432 Hz Alignment)
  [6,  4, 12,  2, 0.76], // p=14 ->  533.12 Hz (528 Hz Heart Coherence — curved honeycomb chains)
  [7,  4, 14,  2, 0.70], // p=15 ->  612.00 Hz (639 Hz Compassion — 7/14-fold floral star arches)
  [8,  4,  4,  6, 0.68], // p=16 ->  696.32 Hz
  [7,  5, 14,  3, 0.72], // p=17 ->  786.08 Hz (741 Hz Mental Clarity)
  [8,  5, 16,  3, 0.74], // p=18 ->  881.28 Hz (852 Hz Inner Vision / 528 Hz @ 2.0x)
  [9,  5, 18,  3, 0.78], // p=19 ->  981.92 Hz (963 Hz Gamma Crystalline Disc)
  [10, 5, 20,  3, 0.76], // p=20 -> 1088.00 Hz
  [9,  6, 18,  4, 0.72], // p=21 -> 1199.52 Hz (528 Hz @ 3.0x)
  [10, 6,  5,  8, 0.70], // p=22 -> 1316.48 Hz
  [12, 6,  6,  9, 0.74], // p=24 -> 1566.72 Hz (432 Hz @ 6.0x)
  [12, 7, 24,  4, 0.72], // p=26 -> 1838.72 Hz
  [14, 7,  7, 10, 0.76], // p=28 -> 2132.48 Hz (528 Hz @ 6.0x)
  [14, 8,  7, 11, 0.70], // p=30 -> 2448.00 Hz (639 Hz @ 6.0x)
  [16, 8,  8, 12, 0.74], // p=32 -> 2785.28 Hz (741 Hz @ 6.0x)
  [16, 9,  8, 13, 0.72], // p=34 -> 3144.32 Hz (852 Hz @ 6.0x)
  [18, 9,  9, 13, 0.76], // p=36 -> 3525.12 Hz (963 Hz @ 6.0x)
  [18,10,  9, 14, 0.72], // p=38 -> 3927.68 Hz
  [20,10, 10, 14, 0.74], // p=40 -> 4352.00 Hz
  [20,11, 10, 15, 0.70], // p=42 -> 4798.08 Hz
  [22,11, 11, 16, 0.74], // p=44 -> 5265.92 Hz
  [24,12, 12, 16, 0.76], // p=48 -> 6266.88 Hz
];

export const POLAR_PLATE_MODES: readonly ChladniPlateMode[] = RAW_POLAR_MODES.map(
  ([m1, n1, m2, n2, w2]) => ({
    id: `polar-${m1}-${n1}`,
    geometry: 'circle',
    p1: m1,
    p2: n1,
    sign: 1,
    eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(m1 + 2 * n1, 2)).toFixed(4)),
    coupling: 1.0,
    radialBeta: 0,
    harmonic2Amp: w2,
    archetype: 'cellular',
    pairM2: m2,
    pairN2: n2,
    pairW2: w2,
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
  geometry: 'circle' | 'polar' | 'square';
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
 * True physical Kirchhoff-Love / Chladni's Law High-Q Lorentzian modal resonance solver.
 *
 * Uses high-Q brass damping (Q ≈ 95, gamma = 0.0105) with harmonic symmetry coupling so each active
 * tone layer locks cleanly onto its strongest physical eigenmode instead of bleeding across
 * mismatched angular symmetries:
 * - Circle Plate: locks each tone to its dominant integer azimuthal mode (m0, n0) paired with its
 *   axisymmetric radial companion beta * J_0(k_0 * r) (beta = 0.50), allowing only harmonically
 *   compatible co-resonators (m0, 2*m0, or m = 0) for that tone.
 * - Square Plate: locks each tone to its dominant Kirchhoff-Love (n0, m0, sign0) eigenmode,
 *   allowing only same-parity (sign === sign0) close neighbors to co-resonate.
 * - Multi-tone chords (e.g. 528 + 963 Hz) excite each tone's dominant mode simultaneously.
 */
export function computeLorentzianPlateModes(
  geometry: 'circle' | 'polar' | 'square',
  tones: ReadonlyArray<{ hz: number; amp: number }>,
  plateScale = 1.0,
  gamma = CHLADNI_PLATE_GAMMA
): LorentzianPlateResult {
  const isSquare = geometry === 'square';
  const isPurePolar = geometry === 'polar';
  const bank = isSquare ? SQUARE_PLATE_MODES : isPurePolar ? POLAR_PLATE_MODES : CIRCLE_PLATE_MODES;
  const safeGamma = Math.max(0.002, Math.min(0.5, Number.isFinite(gamma) ? gamma : CHLADNI_PLATE_GAMMA));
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

  const lorentzian = (fEff: number, fMn: number): number => {
    const dampTerm = safeGamma * fEff * fMn;
    const diffTerm = fEff * fEff - fMn * fMn;
    const denom = Math.hypot(diffTerm, dampTerm);
    return denom > 1e-9 ? dampTerm / denom : 1.0;
  };

  // Accumulate per-mode physical excitation & synthesis weights across all active tones
  const modeById = new Map<string, { mode: ChladniPlateMode; rawResponse: number; synthWeight: number }>();
  const addContribution = (mode: ChladniPlateMode, rawAdd: number, synthAdd: number) => {
    const existing = modeById.get(mode.id);
    if (existing) {
      existing.rawResponse += rawAdd;
      existing.synthWeight += synthAdd;
    } else {
      modeById.set(mode.id, { mode, rawResponse: rawAdd, synthWeight: synthAdd });
    }
  };

  let weightedSharpness = 0;
  let totalAmp = 0;
  let maxRawPeak = 0;

  for (let tIdx = 0; tIdx < activeTones.length; tIdx++) {
    const { fEff, amp } = activeTones[tIdx];
    totalAmp += amp;

    // 1. Evaluate exact Lorentzian response across every mode in the physical bank for this tone
    let domMode = bank[0];
    let domLor = -1;
    const lors = new Float64Array(bank.length);

    for (let mIdx = 0; mIdx < bank.length; mIdx++) {
      const mode = bank[mIdx];
      const lor = lorentzian(fEff, mode.eigenHz);
      lors[mIdx] = lor;

      // For Circle / Pure Polar Plate, the dominant locked mode must be an azimuthal mode (m0 > 0) so we never
      // collapse into featureless bullseye rings; axisymmetric J_0 is paired explicitly below.
      const eligiblePrimary = isSquare || mode.p1 > 0;
      if (eligiblePrimary) {
        if (
          lor > domLor + 1e-12 ||
          (Math.abs(lor - domLor) <= 1e-12 &&
            (mode.p1 > domMode.p1 || (mode.p1 === domMode.p1 && mode.eigenHz < domMode.eigenHz)))
        ) {
          domLor = lor;
          domMode = mode;
        }
      }
    }

    const safeDomLor = Math.max(0, domLor);
    weightedSharpness += amp * safeDomLor;
    const domRaw = amp * safeDomLor;
    if (domRaw > maxRawPeak) maxRawPeak = domRaw;
    const lockedDrive = amp * (0.30 + 0.70 * safeDomLor);

    const emitPolarCoupledPair = (mode: ChladniPlateMode, baseRaw: number, baseWeight: number) => {
      if (baseWeight <= 0.001) return;
      addContribution(mode, baseRaw, baseWeight);
      const m2 = mode.pairM2 ?? mode.p1 * 2;
      const n2 = mode.pairN2 ?? Math.max(1, mode.p2 - 1);
      const w2 = mode.pairW2 ?? 0.72;
      const partner: ChladniPlateMode = {
        id: `polar-pair-${m2}-${n2}`,
        geometry: 'circle',
        p1: m2,
        p2: n2,
        sign: 1,
        eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(m2 + 2 * n2, 2)).toFixed(4)),
        coupling: w2,
        radialBeta: 0,
        harmonic2Amp: 0,
        archetype: 'cellular',
      };
      addContribution(partner, baseRaw * w2, baseWeight * w2);
    };

    const emitCircleArchetype = (
      mode: ChladniPlateMode,
      baseRaw: number,
      baseWeight: number,
      h2Scale = 1.0
    ) => {
      if (baseWeight <= 0.001) return;
      addContribution(mode, baseRaw, baseWeight);
      const m0 = mode.p1;
      const n0 = mode.p2;
      const beta = mode.radialBeta;
      const h2Amp = mode.harmonic2Amp * h2Scale;
      if (beta > 0.005) {
        const nRad = Math.max(2, Math.round(n0 + m0 * 0.42));
        const matchedRadial: ChladniPlateMode = {
          id: `circ-0-${nRad}`,
          geometry: 'circle',
          p1: 0,
          p2: nRad,
          sign: 1,
          eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(2 * nRad, 2)).toFixed(4)),
          coupling: beta,
          radialBeta: 0,
          harmonic2Amp: 0,
          archetype: mode.archetype,
        };
        addContribution(matchedRadial, baseRaw * beta, baseWeight * beta);
      }
      if (h2Amp > 0.005) {
        const m2 = m0 * 2;
        const n2 = Math.max(1, Math.round(n0 * 0.72));
        const harm2Mode: ChladniPlateMode = {
          id: `circ-${m2}-${n2}-h2`,
          geometry: 'circle',
          p1: m2,
          p2: n2,
          sign: 1,
          eigenHz: Number((CHLADNI_CIRCLE_C * Math.pow(m2 + 2 * n2, 2)).toFixed(4)),
          coupling: h2Amp,
          radialBeta: 0,
          harmonic2Amp: 0,
          archetype: mode.archetype,
        };
        addContribution(harm2Mode, baseRaw * h2Amp, baseWeight * h2Amp);
      }
    };

    // Single-tone continuous overlapping bell/raised-cosine weighting across adjacent coupled modes
    // for Pure Polar & Circle -> C1-continuous zero-snap flow during Auto Scale & manual scale sweeps!
    if (!isSquare && activeTones.length === 1) {
      let iLo = 0;
      let iHi = 0;
      if (fEff <= bank[0].eigenHz) {
        iLo = 0;
        iHi = 0;
      } else if (fEff >= bank[bank.length - 1].eigenHz) {
        iLo = bank.length - 1;
        iHi = bank.length - 1;
      } else {
        for (let b = 0; b < bank.length - 1; b++) {
          if (fEff >= bank[b].eigenHz && fEff <= bank[b + 1].eigenHz) {
            iLo = b;
            iHi = b + 1;
            break;
          }
        }
      }

      const mLo = bank[iLo];
      const mHi = bank[iHi];
      const u =
        iLo === iHi
          ? 0
          : Math.max(
              0,
              Math.min(
                1,
                (Math.log(fEff) - Math.log(mLo.eigenHz)) /
                  Math.max(1e-6, Math.log(mHi.eigenHz) - Math.log(mLo.eigenHz))
              )
            );
      // Exact C1-continuous raised-cosine overlapping window with crisp resonant lock plateaus:
      // - u <= 0.22: locked on mLo (h2 fades smoothly 1->0 over [0.00, 0.22] before mHi enters)
      // - u in (0.22, 0.78): both h2 == 0, so mLo (<=2 modes) + mHi (<=2 modes) <= 4 slots -> ZERO truncation jump!
      // - u >= 0.78: locked on mHi (h2 fades smoothly 0->1 over [0.78, 1.00] after mLo reaches 0)
      const smooth01 = (x: number) => {
        const c = Math.max(0, Math.min(1, x));
        return c * c * (3 - 2 * c);
      };
      const s = smooth01((u - 0.22) / 0.56);
      const gLo = Math.cos(s * Math.PI * 0.5);
      const gHi = Math.sin(s * Math.PI * 0.5);

      if (isPurePolar) {
        emitPolarCoupledPair(mLo, domRaw * gLo, lockedDrive * gLo);
        if (iHi !== iLo) {
          emitPolarCoupledPair(mHi, domRaw * gHi, lockedDrive * gHi);
        }
      } else {
        const h2LoFade = iHi === iLo ? 1.0 : 1.0 - smooth01(u / 0.22);
        const h2HiFade = iHi === iLo ? 1.0 : smooth01((u - 0.78) / 0.22);
        emitCircleArchetype(mLo, domRaw * gLo, lockedDrive * gLo, h2LoFade);
        if (iHi !== iLo) {
          emitCircleArchetype(mHi, domRaw * gHi, lockedDrive * gHi, h2HiFade);
        }
      }
    } else if (isPurePolar) {
      emitPolarCoupledPair(domMode, domRaw, lockedDrive);
    } else if (!isSquare) {
      emitCircleArchetype(domMode, domRaw, lockedDrive);
      // Allow ONLY harmonically compatible bank modes (m === m0 or m === 2 * m0) to co-resonate
      const m0 = domMode.p1;
      for (let mIdx = 0; mIdx < bank.length; mIdx++) {
        const cand = bank[mIdx];
        if (cand.id === domMode.id || cand.p1 === 0) continue;
        if (cand.p1 !== m0 && cand.p1 !== m0 * 2) continue;
        const lor = lors[mIdx];
        if (lor >= Math.max(0.14, safeDomLor * 0.42)) {
          addContribution(cand, amp * cand.coupling * lor, amp * 0.42 * lor);
        }
      }
    } else {
      addContribution(domMode, domRaw, lockedDrive);
      // Square Plate: allow ONLY same-parity (sign === domMode.sign) close neighbors to
      // co-resonate when within the high-Q overlap zone (preserves exact 8-fold D_4 symmetry!).
      for (let mIdx = 0; mIdx < bank.length; mIdx++) {
        const cand = bank[mIdx];
        if (cand.id === domMode.id) continue;
        if (cand.sign !== domMode.sign) continue;
        const lor = lors[mIdx];
        if (lor >= Math.max(0.12, safeDomLor * 0.35)) {
          const coDrive = amp * (0.30 + 0.70 * lor) * (lor / Math.max(1e-6, safeDomLor));
          addContribution(cand, amp * lor, coDrive);
        }
      }
    }
  }

  // Sort excited modes descending by synthWeight (deterministic tie-break)
  const ranked = Array.from(modeById.values()).sort((a, b) => {
    const diff = b.synthWeight - a.synthWeight;
    if (Math.abs(diff) > 1e-12) return diff;
    if (b.rawResponse !== a.rawResponse) return b.rawResponse - a.rawResponse;
    return a.mode.eigenHz - b.mode.eigenHz;
  });

  // Pad to 4 slots cleanly with zero-weight fallback descriptors if fewer than 4 modes are excited
  const fallbackMode = ranked[0]?.mode ?? bank[0];
  while (ranked.length < 4) {
    ranked.push({ mode: fallbackMode, rawResponse: 0, synthWeight: 0 });
  }

  const top4 = [ranked[0], ranked[1], ranked[2], ranked[3]];
  const rms = Math.hypot(
    top4[0].synthWeight,
    top4[1].synthWeight,
    top4[2].synthWeight,
    top4[3].synthWeight
  );

  const uniformVec4s = new Float32Array(16);
  const topModes = top4.map((entry, idx) => {
    const weight = rms > 1e-8 ? entry.synthWeight / rms : idx === 0 ? 1.0 : 0.0;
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

  const resonanceSharpness = Math.max(
    0,
    Math.min(1, totalAmp > 1e-6 ? weightedSharpness / totalAmp : 0)
  );

  return {
    geometry,
    effectiveHz: activeTones.map((t) => t.fEff),
    topModes,
    uniformVec4s,
    resonanceSharpness,
    peakResponse: Math.max(maxRawPeak, topModes[0].rawResponse),
  };
}

/** Smooth Chladni eigenmode crossfade duration in seconds (~1.45s organic sand migration). */
export const CHLADNI_MORPH_DURATION_SEC = 1.45;

export interface ChladniMorphSnapshot {
  prevModes: Float32Array;
  nextModes: Float32Array;
  /** Raw normalized progress 0..1 across the active morph. */
  morphT: number;
  /** Smoothstepped 0..1 blend weight for Z = mix(Z_prev, Z_next, smoothT). */
  smoothT: number;
  /** Bell-curve mid-transition acoustic agitation: sin(PI * morphT) in [0..1]. */
  morphAgitation: number;
  /** Smoothly interpolated resonance sharpness across prev -> next. */
  resonanceSharpness: number;
  /** True while a crossfade morph is actively running (0 < morphT < 1). */
  isMorphing: boolean;
}

function buildModalSignature(modal: LorentzianPlateResult): string {
  const parts: string[] = [modal.geometry];
  for (let i = 0; i < 4; i++) {
    const entry = modal.topModes[i];
    if (entry && entry.weight > 0.015) {
      parts.push(`${entry.mode.p1}:${entry.mode.p2}:${entry.mode.sign}`);
    }
  }
  return parts.join('|');
}

function computeMatchedModeDelta(a: Float32Array, b: Float32Array): number {
  const weightsA = new Map<string, number>();
  const weightsB = new Map<string, number>();
  for (let i = 0; i < 4; i++) {
    const off = i * 4;
    if (a[off + 3] > 0.002) {
      const k = `${a[off]}:${a[off + 1]}:${a[off + 2]}`;
      weightsA.set(k, (weightsA.get(k) ?? 0) + a[off + 3]);
    }
    if (b[off + 3] > 0.002) {
      const k = `${b[off]}:${b[off + 1]}:${b[off + 2]}`;
      weightsB.set(k, (weightsB.get(k) ?? 0) + b[off + 3]);
    }
  }
  const allKeys = new Set([...weightsA.keys(), ...weightsB.keys()]);
  let sumSq = 0;
  for (const k of allKeys) {
    const d = (weightsA.get(k) ?? 0) - (weightsB.get(k) ?? 0);
    sumSq += d * d;
  }
  return Math.sqrt(sumSq);
}

/**
 * Stateful zero-snap eigenmode morpher for Chladni Sand.
 * - During continuous Auto Scale / smooth scale sweeps across overlapping windows (matched L2 delta < 0.26),
 *   passes continuous weights straight through with gentle flow agitation (zero discrete switch or end-snap!).
 * - On discrete jumps (e.g., clicking a new frequency card or Square mode switch), smoothly crossfades
 *   `uPrevModes -> uNextModes` over ~1.45s with bell-curve acoustic agitation `sin(PI * morphT)`.
 */
export class ChladniModeMorpher {
  private prevModes = new Float32Array(16);
  private nextModes = new Float32Array(16);
  private prevSharpness = 1.0;
  private nextSharpness = 1.0;
  private nextSig = '';
  private initialized = false;
  private morphT = 1.0;
  private continuousFlowAgitation = 0;
  private durationSec: number;
  private pendingModal: LorentzianPlateResult | null = null;
  private pendingSig = '';

  constructor(durationSec = CHLADNI_MORPH_DURATION_SEC) {
    this.durationSec = Math.max(0.25, durationSec);
  }

  public reset(): void {
    this.initialized = false;
    this.nextSig = '';
    this.morphT = 1.0;
    this.continuousFlowAgitation = 0;
    this.pendingModal = null;
    this.pendingSig = '';
  }

  public update(modal: LorentzianPlateResult, dtSec: number): ChladniMorphSnapshot {
    const sig = buildModalSignature(modal);
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0.016));

    if (!this.initialized) {
      this.prevModes.set(modal.uniformVec4s);
      this.nextModes.set(modal.uniformVec4s);
      this.prevSharpness = modal.resonanceSharpness;
      this.nextSharpness = modal.resonanceSharpness;
      this.nextSig = sig;
      this.morphT = 1.0;
      this.continuousFlowAgitation = 0;
      this.initialized = true;
      return this.snapshot();
    }

    // Geometry switch (e.g. Circle <-> Square): snap cleanly to avoid mixing polar & cartesian fields
    const prevGeom = this.nextSig.split('|')[0];
    if (prevGeom && prevGeom !== modal.geometry) {
      this.prevModes.set(modal.uniformVec4s);
      this.nextModes.set(modal.uniformVec4s);
      this.prevSharpness = modal.resonanceSharpness;
      this.nextSharpness = modal.resonanceSharpness;
      this.nextSig = sig;
      this.morphT = 1.0;
      this.continuousFlowAgitation = 0;
      this.pendingModal = null;
      this.pendingSig = '';
      return this.snapshot();
    }

    // Decay subtle continuous-flow shimmer smoothly
    this.continuousFlowAgitation *= Math.pow(0.08, safeDt);
    if (this.continuousFlowAgitation < 0.004) this.continuousFlowAgitation = 0;

    const matchedDelta = computeMatchedModeDelta(this.nextModes, modal.uniformVec4s);

    if (sig === this.nextSig || (this.morphT >= 1.0 && matchedDelta < 0.62)) {
      // Continuous C1 weight evolution (including zero-weight bracket handoffs during Auto Scale!):
      // pass straight through without restarting a discrete morph timer -> zero snapping!
      if (matchedDelta > 0.002) {
        this.continuousFlowAgitation = Math.min(0.45, Math.max(this.continuousFlowAgitation, matchedDelta * 3.2));
      }
      this.nextModes.set(modal.uniformVec4s);
      this.nextSharpness = modal.resonanceSharpness;
      this.nextSig = sig;
      this.pendingModal = null;
      this.pendingSig = '';
      if (this.morphT >= 1.0) {
        this.prevModes.set(this.nextModes);
        this.prevSharpness = this.nextSharpness;
      }
    } else if (this.morphT >= 1.0) {
      // Discrete frequency/mode jump -> launch fresh 1.45s smooth eigenmode crossfade
      this.prevModes.set(this.nextModes);
      this.prevSharpness = this.nextSharpness;
      this.nextModes.set(modal.uniformVec4s);
      this.nextSharpness = modal.resonanceSharpness;
      this.nextSig = sig;
      this.morphT = 0.0;
      this.pendingModal = null;
      this.pendingSig = '';
    } else if (this.morphT < 0.12) {
      // Barely started morphing (smoothstep < 0.04): redirect target seamlessly with zero visible jump
      this.nextModes.set(modal.uniformVec4s);
      this.nextSharpness = modal.resonanceSharpness;
      this.nextSig = sig;
      this.pendingModal = null;
      this.pendingSig = '';
    } else {
      // Mid-morph: queue latest target so current transition finishes fluidly before starting the next
      this.pendingModal = modal;
      this.pendingSig = sig;
    }

    if (this.morphT < 1.0) {
      this.morphT = Math.min(1.0, this.morphT + safeDt / this.durationSec);
      if (this.morphT >= 1.0) {
        this.prevModes.set(this.nextModes);
        this.prevSharpness = this.nextSharpness;
        if (this.pendingModal && this.pendingSig !== this.nextSig) {
          const queued = this.pendingModal;
          const queuedSig = this.pendingSig;
          this.pendingModal = null;
          this.pendingSig = '';
          this.nextModes.set(queued.uniformVec4s);
          this.nextSharpness = queued.resonanceSharpness;
          this.nextSig = queuedSig;
          this.morphT = 0.0;
        }
      }
    }

    return this.snapshot();
  }

  private snapshot(): ChladniMorphSnapshot {
    const t = Math.max(0, Math.min(1, this.morphT));
    const smoothT = t * t * (3 - 2 * t);
    const morphAgitation = Math.max(Math.sin(Math.PI * t), this.continuousFlowAgitation);
    const resonanceSharpness =
      this.prevSharpness + (this.nextSharpness - this.prevSharpness) * smoothT;
    return {
      prevModes: this.prevModes,
      nextModes: this.nextModes,
      morphT: t,
      smoothT,
      morphAgitation,
      resonanceSharpness,
      isMorphing: t > 0 && t < 1,
    };
  }
}

// ============================================================================
// Wave B (v2.2): Parabolic FFT Pitch Tracker, Touch-to-Plate Mapper &
// Dual-FBO Optical Cross-Dissolve Tracker
// ============================================================================

export interface MusicPitchEstimate {
  /** Parabolic-interpolated dominant frequency in Hz (smoothed when prevHz provided). */
  hz: number;
  /** Unsmoothed instantaneous peak frequency in Hz (0 when silent). */
  rawHz: number;
  /** Normalized peak prominence confidence in [0..1]. */
  confidence: number;
  /** Normalized 3-band spectral energies in [0..1]. */
  lowEnergy: number;
  midEnergy: number;
  highEnergy: number;
  /** Overall weighted musical energy in [0..1]. */
  energy: number;
}

/**
 * Lightweight (< 0.05 ms) parabolic FFT peak pitch tracker & 3-band spectral analyzer.
 * Extracts the dominant melodic / handpan frequency in [minHz..maxHz] with sub-bin quadratic
 * interpolation and gentle exponential damping so Chladni & Quantum Field flow musically.
 */
export function estimateParabolicPitchHz(
  freqBins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  options: {
    minHz?: number;
    maxHz?: number;
    prevHz?: number;
    smoothing?: number;
  } = {}
): MusicPitchEstimate {
  const len = freqBins.length;
  if (len < 4 || sampleRate <= 0 || fftSize <= 0) {
    return {
      hz: options.prevHz ?? 0,
      rawHz: 0,
      confidence: 0,
      lowEnergy: 0,
      midEnergy: 0,
      highEnergy: 0,
      energy: 0,
    };
  }

  const binHz = sampleRate / fftSize;
  const minHz = Math.max(40, options.minHz ?? 85);
  const maxHz = Math.min(sampleRate * 0.45, options.maxHz ?? 1250);
  const minBin = Math.max(1, Math.floor(minHz / binHz));
  const maxBin = Math.min(len - 2, Math.ceil(maxHz / binHz));

  // 3-band spectral energy (Low: 40-220 Hz, Mid: 220-1200 Hz, High: 1200-4500 Hz)
  const lowEnd = Math.min(len, Math.max(2, Math.round(220 / binHz)));
  const midEnd = Math.min(len, Math.max(lowEnd + 1, Math.round(1200 / binHz)));
  const highEnd = Math.min(len, Math.max(midEnd + 1, Math.round(4500 / binHz)));

  let lowSum = 0;
  let midSum = 0;
  let highSum = 0;
  for (let i = 1; i < highEnd; i++) {
    const v = freqBins[i] / 255;
    if (i < lowEnd) lowSum += v;
    else if (i < midEnd) midSum += v;
    else highSum += v;
  }
  const lowEnergy = lowSum / Math.max(1, lowEnd - 1);
  const midEnergy = midSum / Math.max(1, midEnd - lowEnd);
  const highEnergy = highSum / Math.max(1, highEnd - midEnd);
  const energy = Math.min(1, lowEnergy * 0.42 + midEnergy * 0.46 + highEnergy * 0.12);

  // Dominant peak search in musical range with slight melodic presence weighting (favors 140..900 Hz fundamentals)
  let bestBin = -1;
  let bestWeighted = 0;
  let bandMeanSum = 0;
  let bandCount = 0;

  for (let k = minBin; k <= maxBin; k++) {
    const mag = freqBins[k] / 255;
    bandMeanSum += mag;
    bandCount++;
    const f = k * binHz;
    // Gentle vocal/handpan fundamental presence bell so sub-rumble doesn't mask melodies
    const presence = f < 130 ? 0.72 : f <= 950 ? 1.0 : 0.84;
    const weighted = mag * presence;
    if (weighted > bestWeighted) {
      bestWeighted = weighted;
      bestBin = k;
    }
  }

  const bandMean = bandCount > 0 ? bandMeanSum / bandCount : 0;
  const peakMag = bestBin >= 0 ? freqBins[bestBin] / 255 : 0;

  if (bestBin <= 0 || peakMag < 0.045) {
    return {
      hz: options.prevHz ?? 0,
      rawHz: 0,
      confidence: 0,
      lowEnergy,
      midEnergy,
      highEnergy,
      energy,
    };
  }

  // Parabolic quadratic interpolation around peak bin [k-1, k, k+1]
  const yL = freqBins[bestBin - 1] / 255;
  const yC = peakMag;
  const yR = freqBins[bestBin + 1] / 255;
  const denom = yL - 2 * yC + yR;
  const delta = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom)) : 0;
  const rawHz = Math.max(minHz, Math.min(maxHz, (bestBin + delta) * binHz));

  // Prominence-based confidence in [0..1]
  const snr = peakMag / Math.max(0.015, bandMean);
  const confidence = Math.max(0, Math.min(1, (peakMag - 0.04) * 2.1 * Math.min(1, (snr - 1.05) / 1.4)));

  const prevHz = options.prevHz ?? 0;
  const alpha = Math.max(0.02, Math.min(1, options.smoothing ?? 0.14));
  const hz =
    prevHz > 40 && confidence > 0.02
      ? prevHz + (rawHz - prevHz) * (alpha * (0.35 + 0.65 * confidence))
      : rawHz;

  return {
    hz: Number(hz.toFixed(2)),
    rawHz: Number(rawHz.toFixed(2)),
    confidence: Number(confidence.toFixed(3)),
    lowEnergy,
    midEnergy,
    highEnergy,
    energy,
  };
}

/**
 * Resolves the effective physical driver tones for Cymatic modes (`Chladni Sand`, `Water Dish`,
 * `Cymatic Fractal`, `Quantum Field`) when live Music-to-Cymatics Pitch Tracking is active:
 * - If synthesized carrier is muted: drives eigenstates 100% from the tracked music pitch!
 * - If carrier is audible: blends the tracked music pitch as a dynamic live overtone driver.
 */
export function resolveCymaticDriverTones(
  carrierTones: ReadonlyArray<{ hz: number; amp: number }>,
  options: {
    musicRipples: boolean;
    carrierMuted: boolean;
    trackedPitchHz: number;
    pitchConfidence: number;
    musicEnergy: number;
  }
): Array<{ hz: number; amp: number }> {
  const validCarriers = carrierTones
    .filter((t) => Number.isFinite(t.hz) && t.hz >= 20 && t.amp > 0.002)
    .slice(0, 4);

  const hasLivePitch =
    options.musicRipples &&
    options.trackedPitchHz >= 65 &&
    options.pitchConfidence >= 0.12 &&
    options.musicEnergy >= 0.02;

  if (!hasLivePitch) {
    return validCarriers.length > 0 ? [...validCarriers] : [{ hz: 528, amp: 1.0 }];
  }

  const musicHz = Math.max(85, Math.min(1250, options.trackedPitchHz));

  // Muted-carrier mode: 100% driven by live R2 suite / user MP3 melodies!
  if (options.carrierMuted || validCarriers.length === 0) {
    const primaryAmp = Math.max(0.55, Math.min(1.0, 0.55 + options.musicEnergy * 0.45));
    if (options.musicEnergy > 0.28) {
      return [
        { hz: musicHz, amp: primaryAmp },
        { hz: Math.min(1250, musicHz * 1.5), amp: primaryAmp * 0.42 },
      ];
    }
    return [{ hz: musicHz, amp: primaryAmp }];
  }

  // Hybrid mode: blend live tracked pitch gently alongside the healing carrier stack
  const musicDriveAmp = Math.max(
    0.16,
    Math.min(0.68, options.pitchConfidence * (0.32 + options.musicEnergy * 0.55))
  );
  const combined = [...validCarriers.slice(0, 3), { hz: musicHz, amp: musicDriveAmp }];
  return combined;
}

export interface PlatePointerCoords {
  /** Wave PDE FBO UV in [0..1], centered at (0.5, 0.5). */
  uvX: number;
  uvY: number;
  /** Chladni plate centered coordinates in [-0.45..0.45], Y-up (matching WebGL gl_FragCoord). */
  plateX: number;
  plateY: number;
  /** True when the pointer lies physically inside the Circle/Polar or Square plate boundary. */
  insidePlate: boolean;
}

/**
 * Maps a DOM pointer/touch event `(clientX, clientY)` onto the exact WebGL2 Cymatic plate coordinate
 * system (matching `(gl_FragCoord.xy - 0.5 * uResolution) / min(uResolution.x, uResolution.y)`).
 */
export function mapCanvasPointerToPlate(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  geometry: 'circle' | 'polar' | 'square'
): PlatePointerCoords {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const minDim = Math.min(w, h);
  const localX = clientX - rect.left;
  const localY = clientY - rect.top;

  // WebGL Y-up centered aspect-normalized coordinates matching shader `uv`
  const plateX = (localX - 0.5 * w) / minDim;
  const plateY = (0.5 * h - localY) / minDim;

  const uvX = plateX + 0.5;
  const uvY = plateY + 0.5;

  const insidePlate =
    geometry === 'square'
      ? Math.max(Math.abs(plateX), Math.abs(plateY)) <= 0.455
      : Math.hypot(plateX, plateY) <= 0.468;

  return { uvX, uvY, plateX, plateY, insidePlate };
}

export interface CrossDissolveSnapshot<T extends string = string> {
  fromKey: T;
  toKey: T;
  /** Smoothstepped optical blend factor 0 (100% fromKey) -> 1 (100% toKey). */
  blend01: number;
  /** True while rendering BOTH FBOs for a live optical cross-dissolve. */
  isDissolving: boolean;
}

/**
 * Pure Dual-FBO optical cross-dissolve state machine (zero dip to black across
 * Auto-Morph, Sacred Cycle, and manual visual mode switches).
 */
export class VisualCrossDissolveTracker<T extends string = string> {
  private fromKey: T | null = null;
  private toKey: T | null = null;
  private rawT = 1.0;
  private durationSec: number;

  constructor(defaultDurationSec = 1.25) {
    this.durationSec = Math.max(0.15, defaultDurationSec);
  }

  public reset(): void {
    this.fromKey = null;
    this.toKey = null;
    this.rawT = 1.0;
  }

  public update(targetKey: T, dtSec: number, overrideDurationSec?: number): CrossDissolveSnapshot<T> {
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0.016));
    if (this.toKey === null || this.fromKey === null) {
      this.fromKey = targetKey;
      this.toKey = targetKey;
      this.rawT = 1.0;
      return { fromKey: targetKey, toKey: targetKey, blend01: 1.0, isDissolving: false };
    }

    if (targetKey !== this.toKey) {
      this.durationSec = Math.max(0.15, overrideDurationSec ?? this.durationSec);
      this.fromKey = this.toKey;
      this.toKey = targetKey;
      this.rawT = 0.0;
    }

    if (this.rawT < 1.0) {
      this.rawT = Math.min(1.0, this.rawT + safeDt / this.durationSec);
      if (this.rawT >= 1.0) {
        this.fromKey = this.toKey;
      }
    }

    const t = Math.max(0, Math.min(1, this.rawT));
    const blend01 = t * t * (3 - 2 * t);
    return {
      fromKey: this.fromKey,
      toKey: this.toKey,
      blend01,
      isDissolving: this.fromKey !== this.toKey && t < 1.0,
    };
  }
}

// ============================================================================
// v2.3 Slower Meditative Cymatic Auto Scale + 6-10s Resonant Mandala Dwell
// ============================================================================

export const AUTO_SCALE_MIN = 0.85;
export const AUTO_SCALE_MAX = 4.20;
export const AUTO_SCALE_MID = (AUTO_SCALE_MIN + AUTO_SCALE_MAX) * 0.5;
export const AUTO_SCALE_AMP = (AUTO_SCALE_MAX - AUTO_SCALE_MIN) * 0.5;
/** Calm ~6-minute base cosine breathing period (2.4x slower than v2.2's 150s sweep). */
export const AUTO_SCALE_PERIOD_SEC = 360.0;
export const AUTO_SCALE_DWELL_MIN_SEC = 6.0;
export const AUTO_SCALE_DWELL_MAX_SEC = 10.0;
const AUTO_SCALE_LOCK_THRESHOLD = 0.72;

function dwellCosShape(c: number): number {
  return 1.3 * c - 0.3 * c * c * c;
}

function invertDwellCosShape(target: number): number {
  let c = Math.max(-1, Math.min(1, target));
  for (let i = 0; i < 4; i++) {
    const err = dwellCosShape(c) - target;
    c = Math.max(-1, Math.min(1, c - err / (1.3 - 0.9 * c * c)));
  }
  return c;
}

export interface CymaticAutoScaleStepOptions {
  dtSec: number;
  geometry: 'circle' | 'polar' | 'square';
  carrierHz: number;
  isChladniSand: boolean;
}

export interface CymaticAutoScaleStepResult {
  scale: number;
  isDwelling: boolean;
  dwellRemainingSec: number;
  dwellDurationSec: number;
  lockedModeId: string | null;
  resonanceSharpness: number;
}

/**
 * Meditative Auto Scale controller for Cymatics.
 * - Sweeps slowly across [0.85x .. 4.20x] (~360s full breath period).
 * - In Chladni Sand, detects each locked resonant mandala (resonanceSharpness >= 0.72) and
 *   holds/dwells smoothly for 6–10 seconds so users can soak in each geometry before gliding on.
 */
export class CymaticAutoScaleController {
  private phase = Math.acos(invertDwellCosShape((AUTO_SCALE_MID - 1.0) / AUTO_SCALE_AMP));
  private currentScale = 1.0;
  private startScale = 1.0;
  private entryElapsedSec = 0;
  private isDwelling = false;
  private dwellElapsedSec = 0;
  private dwellTargetSec = 0;
  private lockedModeId: string | null = null;
  private lastDwelledModeId: string | null = null;
  private glideRampElapsedSec = 2.0;
  private lastSinSign = 1;

  public reset(initialScale = 1.0): void {
    const clamped = Math.max(AUTO_SCALE_MIN, Math.min(AUTO_SCALE_MAX, Number.isFinite(initialScale) ? initialScale : 1.0));
    const norm = Math.max(-1, Math.min(1, (AUTO_SCALE_MID - clamped) / AUTO_SCALE_AMP));
    this.phase = Math.acos(invertDwellCosShape(norm));
    this.currentScale = clamped;
    this.startScale = clamped;
    this.entryElapsedSec = 0;
    this.isDwelling = false;
    this.dwellElapsedSec = 0;
    this.dwellTargetSec = 0;
    this.lockedModeId = null;
    this.lastDwelledModeId = null;
    this.glideRampElapsedSec = 2.0;
    this.lastSinSign = Math.sin(this.phase) >= 0 ? 1 : -1;
  }

  public getCurrentScale(): number {
    return this.currentScale;
  }

  public step(options: CymaticAutoScaleStepOptions): CymaticAutoScaleStepResult {
    const safeDt = Math.max(0, Math.min(0.25, Number.isFinite(options.dtSec) ? options.dtSec : 0.016));
    this.entryElapsedSec += safeDt;

    const evalScaleFromPhase = (p: number): number => {
      const waveScale = AUTO_SCALE_MID - AUTO_SCALE_AMP * dwellCosShape(Math.cos(p));
      const entry = Math.min(1, this.entryElapsedSec / 2.0);
      const entryEase = 0.5 - 0.5 * Math.cos(Math.PI * entry);
      return this.startScale + (waveScale - this.startScale) * entryEase;
    };

    if (options.isChladniSand && this.isDwelling) {
      this.dwellElapsedSec += safeDt;
      const modal = computeLorentzianPlateModes(
        options.geometry,
        [{ hz: options.carrierHz, amp: 1.0 }],
        this.currentScale
      );

      if (this.dwellElapsedSec >= this.dwellTargetSec) {
        this.lastDwelledModeId = this.lockedModeId;
        this.isDwelling = false;
        this.dwellElapsedSec = 0;
        this.dwellTargetSec = 0;
        this.lockedModeId = null;
        this.glideRampElapsedSec = 0;
      }

      return {
        scale: this.currentScale,
        isDwelling: this.isDwelling,
        dwellRemainingSec: this.isDwelling ? Math.max(0, this.dwellTargetSec - this.dwellElapsedSec) : 0,
        dwellDurationSec: this.dwellTargetSec,
        lockedModeId: this.lockedModeId,
        resonanceSharpness: modal.resonanceSharpness,
      };
    }

    // Gliding smoothly toward the next resonant scale
    this.glideRampElapsedSec += safeDt;
    const preModal = options.isChladniSand
      ? computeLorentzianPlateModes(
          options.geometry,
          [{ hz: options.carrierHz, amp: 1.0 }],
          this.currentScale
        )
      : null;

    const exitProgress = Math.min(1, this.glideRampElapsedSec / 1.5);
    const exitEase = 0.18 + 0.82 * (0.5 - 0.5 * Math.cos(Math.PI * exitProgress));
    const approachSlow = preModal
      ? 1.0 - 0.52 * Math.pow(preModal.resonanceSharpness, 1.45)
      : 1.0;

    const baseOmega = (Math.PI * 2) / AUTO_SCALE_PERIOD_SEC;
    this.phase = (this.phase + baseOmega * safeDt * approachSlow * exitEase) % (Math.PI * 2);

    // Clear lastDwelledModeId on sweep direction turnaround (0.85x or 4.20x peak)
    const sinSign = Math.sin(this.phase) >= 0 ? 1 : -1;
    if (sinSign !== this.lastSinSign) {
      this.lastSinSign = sinSign;
      this.lastDwelledModeId = null;
    }

    this.currentScale = evalScaleFromPhase(this.phase);

    if (options.isChladniSand) {
      const postModal = computeLorentzianPlateModes(
        options.geometry,
        [{ hz: options.carrierHz, amp: 1.0 }],
        this.currentScale
      );
      const domMode = postModal.topModes[0].mode;
      const domId = domMode.id;

      // Once we've drifted cleanly away from the previously dwelled mode, allow future re-entry
      if (this.lastDwelledModeId && domId !== this.lastDwelledModeId && postModal.resonanceSharpness < 0.55) {
        this.lastDwelledModeId = null;
      }

      if (postModal.resonanceSharpness >= AUTO_SCALE_LOCK_THRESHOLD && domId !== this.lastDwelledModeId) {
        const modeSpread01 = ((domMode.p1 * 7 + domMode.p2 * 11) % 7) / 6;
        const sharpnessBonus = Math.min(
          1,
          Math.max(0, (postModal.resonanceSharpness - AUTO_SCALE_LOCK_THRESHOLD) / (1 - AUTO_SCALE_LOCK_THRESHOLD))
        );
        const dwellFactor = Math.max(0, Math.min(1, 0.15 + 0.65 * modeSpread01 + 0.20 * sharpnessBonus));
        this.dwellTargetSec =
          AUTO_SCALE_DWELL_MIN_SEC +
          (AUTO_SCALE_DWELL_MAX_SEC - AUTO_SCALE_DWELL_MIN_SEC) * dwellFactor;
        this.dwellElapsedSec = 0;
        this.isDwelling = true;
        this.lockedModeId = domId;
      }

      return {
        scale: this.currentScale,
        isDwelling: this.isDwelling,
        dwellRemainingSec: this.isDwelling ? this.dwellTargetSec : 0,
        dwellDurationSec: this.dwellTargetSec,
        lockedModeId: this.lockedModeId,
        resonanceSharpness: postModal.resonanceSharpness,
      };
    }

    return {
      scale: this.currentScale,
      isDwelling: false,
      dwellRemainingSec: 0,
      dwellDurationSec: 0,
      lockedModeId: null,
      resonanceSharpness: 0,
    };
  }
}

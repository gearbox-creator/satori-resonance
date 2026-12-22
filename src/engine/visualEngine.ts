import type {
  CymaticGeometry,
  CymaticMedium,
  CymaticPlateFinish,
  SacredGeometryForm,
  VisualFlowSpeed,
  VisualPaletteId,
  VisualShaderMode,
} from '../data/presets';
import {
  ChladniModeMorpher,
  VisualCrossDissolveTracker,
  WAVE_GRID_SIZE,
  WAVE_PDE_C2,
  computeLorentzianPlateModes,
  computeWaveSimOmega,
  resolveCymaticDriverTones,
  type ChladniMorphSnapshot,
} from './cymatics';

export const SAFE_PULSE_THRESHOLD = 0.35;
export const DESKTOP_MAX_DPR = 1.5;
export const MOBILE_TOUCH_MAX_DPR = 1.25;
export const ADAPTIVE_FRAME_BUDGET_MS = 22.0;

/**
 * Caps WebGL2 canvas DPR to 1.5 on desktop and 1.25 on touch/mobile viewports to eliminate
 * fill-rate choppiness while preserving crisp visuals.
 */
export function computeEffectiveDpr(devicePixelRatio: number, isTouchOrMobile: boolean): number {
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(safeDpr, isTouchOrMobile ? MOBILE_TOUCH_MAX_DPR : DESKTOP_MAX_DPR);
}

export interface AdaptiveBloomState {
  rollingFrameMs: number;
  bloomScale: number;       // 0..1 multiplier on Velvet Bloom strength
  skipBloomPasses: boolean; // skip H/V quarter-res bloom FBO passes under load
}

export function createAdaptiveBloomState(): AdaptiveBloomState {
  return { rollingFrameMs: 16.67, bloomScale: 1.0, skipBloomPasses: false };
}

/**
 * Lightweight rolling frame-time monitor: when rolling frame time exceeds 22 ms,
 * dials down Velvet Bloom intensity and skips bloom passes so rendering stays silky smooth.
 */
export function updateAdaptiveBloomState(
  prev: AdaptiveBloomState,
  frameDtMs: number
): AdaptiveBloomState {
  const clampedDt = Math.max(4, Math.min(100, Number.isFinite(frameDtMs) ? frameDtMs : 16.67));
  const rollingFrameMs = prev.rollingFrameMs * 0.88 + clampedDt * 0.12;
  let bloomScale = prev.bloomScale;
  if (rollingFrameMs > ADAPTIVE_FRAME_BUDGET_MS) {
    const pressure = Math.min(1, (rollingFrameMs - ADAPTIVE_FRAME_BUDGET_MS) / 10);
    bloomScale = Math.max(0, bloomScale - (0.08 + pressure * 0.14));
  } else if (rollingFrameMs < 18.5) {
    bloomScale = Math.min(1, bloomScale + 0.025);
  }
  const skipBloomPasses = rollingFrameMs > ADAPTIVE_FRAME_BUDGET_MS + 3.0 || bloomScale < 0.08;
  return { rollingFrameMs, bloomScale, skipBloomPasses };
}

export interface VisualRenderState {
  mode: VisualShaderMode;
  sacredForm: SacredGeometryForm;
  cymaticMedium: CymaticMedium;
  cymaticGeometry: CymaticGeometry;
  cymaticPlateFinish: CymaticPlateFinish;
  cymaticScale: number;      // 0.5..6.0 virtual plate scale / zoom
  cymaticMusicRipples: boolean;
  musicRippleSample: number;
  trackedMusicHz?: number;
  trackedMusicConfidence?: number;
  musicEnergy?: number;
  carrierAudible?: boolean;
  touchUvX?: number;
  touchUvY?: number;
  touchPlateX?: number;
  touchPlateY?: number;
  touchVelX?: number;
  touchVelY?: number;
  touchForce?: number;
  scatterSandNonce: number;
  quantumOrbitYaw: number;   // radians, interactive 3D camera yaw
  quantumOrbitPitch: number; // radians, interactive 3D camera pitch
  symmetry: number;          // 4..12
  flowSpeed: VisualFlowSpeed;
  palette: VisualPaletteId;
  autoMorph: boolean;
  isFullscreen: boolean;
  hueDeg: number;            // 0..359
  saturation01: number;      // 0..1 (0 = White)
  value01: number;           // 0..1
  carrierHz: number;
  toneHz: [number, number, number, number];
  toneAmp: [number, number, number, number];
  toneCount: number;
  cymaticOverlay: number;    // 0..1 optional standing-wave overlay in Fractal mode
  modHz: number;
  audioCurrentTime: number;
  progress01: number;        // 0..1 overall session arc
  phaseRad: number;          // audio-clock integrated modulation phase
  fftEnergy: number;         // 0..1
  bassEnergy: number;        // 0..1
  midEnergy: number;         // 0..1
  trebleEnergy: number;      // 0..1
  breath01: number;          // 0..1 cosine-eased breath pacer
  breathActive: boolean;
  pulseDepth: number;        // 0..1 requested depth
  highContrastOptIn: boolean;
  isPlaying: boolean;
}

export interface VisualEngineDiagnostics {
  renderer: 'webgl2' | 'canvas2d';
  estimatedDisplayHz: number;
  aliasingGuardActive: boolean;
  reducedMotionActive: boolean;
  contextLost: boolean;
}

type ShaderKey =
  | 'fractal'
  | 'nebula'
  | 'sacred-flower'
  | 'sacred-merkaba'
  | 'sacred-tree'
  | 'cymatic'
  | 'cymatic-fractal'
  | 'quantum-field'
  | 'aurora'
  | 'volumetric'
  | 'ganzfeld';

const AUTO_MORPH_WORLDS: readonly ShaderKey[] = [
  'fractal',
  'nebula',
  'sacred-flower',
  'sacred-merkaba',
  'sacred-tree',
  'cymatic',
  'aurora',
  'volumetric',
];

const SACRED_CYCLE_FORMS: readonly ShaderKey[] = [
  'sacred-flower',
  'sacred-merkaba',
  'sacred-tree',
];

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Compact shared preamble included in each small, fast-compiling per-mode fragment shader
const COMMON_FS_HEADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2  uResolution;
uniform float uTime;
uniform float uProgress;
uniform float uPhase;
uniform float uModHz;
uniform float uCarrierHz;
uniform float uHue;
uniform float uSat;
uniform float uVal;
uniform float uPulseAmp;
uniform float uFft;
uniform float uBass;
uniform float uMid;
uniform float uTreble;
uniform float uBreath;
uniform int   uBreathActive;
uniform float uSymmetry;
uniform float uSpeed;
uniform int   uPalette;
uniform float uFade;
uniform float uToneHz[4];
uniform float uToneAmp[4];
uniform int   uToneCount;
uniform float uBeatHz;
uniform float uCymaticOverlay;
uniform int   uCymaticMedium;
uniform int   uCymaticGeom;
uniform int   uPlateFinish;
uniform float uCymaticScale;
uniform float uMusicRipple;
uniform vec4  uPrevModes[4];
uniform vec4  uNextModes[4];
uniform float uMorphT;
uniform float uMorphAgitation;
uniform float uResonanceSharpness;
uniform int   uSimIsFloat;
uniform float uWaveGridSize;
uniform sampler2D uWaveTex;
uniform sampler2D uSandTex;

const float PI    = 3.14159265359;
const float TAU   = 6.28318530718;
const float PHI   = 1.61803398875;
const float SQRT2 = 1.41421356237;
const float SQRT3 = 1.73205080757;
const float EULER = 2.71828182846;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

mat2 rot(float a) {
  float s = sin(a), c = cos(a);
  return mat2(c, -s, s, c);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 samplePalette(float t, float baseHue, float sat) {
  float macroShift = 0.06 * sin(uTime * 0.0041 * PHI + uProgress * TAU)
                   + 0.04 * cos(uTime * 0.0029 * SQRT2);

  if (uPalette == 1) {
    vec3 a = vec3(0.45, 0.45, 0.52);
    vec3 b = vec3(0.45, 0.42, 0.48);
    vec3 d = vec3(0.05 + macroShift, 0.36, 0.68);
    return a + b * cos(TAU * (t + d));
  }
  if (uPalette == 2) {
    vec3 c1 = vec3(0.04, 0.72, 0.62);
    vec3 c2 = vec3(0.95, 0.74, 0.28);
    vec3 c3 = vec3(0.08, 0.36, 0.56);
    vec3 col = mix(c1, c3, 0.5 + 0.5 * sin(TAU * t));
    return mix(col, c2, 0.45 * pow(0.5 + 0.5 * cos(TAU * t * PHI + 0.8), 2.0));
  }
  if (uPalette == 3) {
    vec3 c1 = vec3(0.44, 0.16, 0.92);
    vec3 c2 = vec3(0.14, 0.72, 0.96);
    vec3 c3 = vec3(0.92, 0.30, 0.76);
    vec3 col = mix(c1, c2, 0.5 + 0.5 * sin(TAU * t));
    return mix(col, c3, 0.42 * (0.5 + 0.5 * cos(TAU * t * SQRT2 - 0.6)));
  }
  if (uPalette == 4) {
    vec3 c1 = vec3(0.96, 0.58, 0.14);
    vec3 c2 = vec3(0.92, 0.24, 0.32);
    vec3 c3 = vec3(1.00, 0.86, 0.45);
    vec3 col = mix(c1, c2, 0.5 + 0.5 * sin(TAU * t));
    return mix(col, c3, 0.40 * pow(0.5 + 0.5 * cos(TAU * t * PHI), 2.0));
  }

  float h0 = fract(baseHue + macroShift);
  vec3 c1 = hsv2rgb(vec3(h0, sat, 0.92));
  vec3 c2 = hsv2rgb(vec3(fract(h0 + 0.13 + 0.05 * sin(uProgress * PI)), max(0.35, sat * 0.9), 0.95));
  vec3 c3 = hsv2rgb(vec3(fract(h0 - 0.18 + 0.06 * cos(uTime * 0.0033 * SQRT3)), max(0.35, sat * 0.85), 0.88));
  vec3 gold = vec3(0.98, 0.78, 0.42);
  vec3 col = mix(c1, c2, 0.5 + 0.5 * sin(TAU * t));
  col = mix(col, c3, 0.35 + 0.35 * cos(TAU * t * PHI * 0.82 + 1.2 + uProgress * PI));
  col = mix(col, gold, (0.14 + 0.08 * uFft) * pow(0.5 + 0.5 * sin(TAU * t * SQRT2 * 1.4 - 0.8), 3.0));
  return col;
}

vec2 getUv(out float breathMul) {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / min(uResolution.x, uResolution.y);
  float breathRad = 1.0;
  if (uBreathActive == 1) {
    uv *= mix(1.13, 0.85, uBreath);
    breathRad = 0.86 + 0.28 * uBreath;
  }
  float osc = 0.5 + 0.5 * cos(uPhase);
  breathMul = mix(1.0, 0.28 + 0.72 * osc, uPulseAmp) * breathRad;
  return uv;
}

vec4 finishAces(vec3 col) {
  col = acesFilm(col * 1.12);
  col = pow(max(col, vec3(0.0)), vec3(0.96));
  return vec4(clamp(col * uFade, 0.0, 1.0), 1.0);
}
`;

// ============================================================================
// True Physical GPU 2D Wave-Equation PDE Solver & Chladni Sand-Migration Shaders
// Allocated lazily (256x256 ping-pong FBOs) ONLY when Cymatic or Fractal Overlay > 0.
// ============================================================================

const WAVE_SIM_FS_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPrevState; // R: u_curr, G: u_prev, B: E_rms
uniform vec2  uTexel;
uniform int   uIsFloat;
uniform int   uGeom;          // 0 = Circular Dish, 1 = Square Plate
uniform float uDamping;
uniform float uDriveCenter;
uniform float uDriveRim;
uniform float uDriveRing2;
uniform float uDriveSym;
uniform float uDriveSym2;
uniform float uC2;
uniform int   uClear;
uniform vec2  uTouchUv;
uniform float uTouchStrength;

float decodeU(float v) {
  return (uIsFloat == 1) ? v : (v - 0.5) * 4.0;
}

float encodeU(float u) {
  return (uIsFloat == 1) ? u : clamp(u * 0.25 + 0.5, 0.0, 1.0);
}

bool insideDomain(vec2 uv) {
  vec2 d = uv - 0.5;
  if (uGeom == 0) {
    return length(d) <= 0.468;
  }
  return max(abs(d.x), abs(d.y)) <= 0.455;
}

vec2 sampleU2(vec2 uv, vec2 fallback) {
  if (!insideDomain(uv)) return fallback; // Exact Neumann free-edge reflection (dU/dn = 0)
  vec2 s = texture(uPrevState, uv).rg;
  return vec2(decodeU(s.r), decodeU(s.g));
}

float sampleU(vec2 uv, float fallback) {
  if (!insideDomain(uv)) return fallback;
  return decodeU(texture(uPrevState, uv).r);
}

// Smooth C-infinity azimuthal harmonic blend between adjacent integers (zero seam at theta = +/-PI)
float smoothAzim(float ang, float order, float phaseShift) {
  float mLo = max(2.0, floor(order));
  float mHi = mLo + 1.0;
  float frac = smoothstep(0.15, 0.85, fract(order));
  return mix(cos(mLo * ang + phaseShift), cos(mHi * ang + phaseShift), frac);
}

void main() {
  if (uClear == 1 || !insideDomain(vUv)) {
    fragColor = vec4(encodeU(0.0), encodeU(0.0), 0.0, 1.0);
    return;
  }

  vec4 cur = texture(uPrevState, vUv);
  float uC = decodeU(cur.r);
  float uPrev = decodeU(cur.g);
  float prevE = cur.b;
  vec2 cPair = vec2(uC, uPrev);

  // Cardinal neighbors carry (u_curr, u_prev) for both isotropic Laplacian & Kelvin-Voigt fluid viscosity
  vec2 pL = sampleU2(vUv + vec2(-uTexel.x,  0.0), cPair);
  vec2 pR = sampleU2(vUv + vec2( uTexel.x,  0.0), cPair);
  vec2 pD = sampleU2(vUv + vec2( 0.0, -uTexel.y), cPair);
  vec2 pU = sampleU2(vUv + vec2( 0.0,  uTexel.y), cPair);

  // Diagonal neighbors for 9-point isotropic Laplacian (cardinal 4/6, diagonal 1/6 -> true circular waves)
  float uUL = sampleU(vUv + vec2(-uTexel.x,  uTexel.y), uC);
  float uUR = sampleU(vUv + vec2( uTexel.x,  uTexel.y), uC);
  float uDL = sampleU(vUv + vec2(-uTexel.x, -uTexel.y), uC);
  float uDR = sampleU(vUv + vec2( uTexel.x, -uTexel.y), uC);

  float lap = (4.0 * (pL.x + pR.x + pD.x + pU.x) + (uUL + uUR + uDL + uDR) - 20.0 * uC) / 6.0;

  // Kelvin-Voigt spatial fluid viscosity (nu * lap(du/dt)): eliminates Nyquist checkerboard chatter
  // while leaving smooth physical standing waves resonant and silky.
  float vC = uC - uPrev;
  float velLap = ((pL.x - pL.y) + (pR.x - pR.y) + (pD.x - pD.y) + (pU.x - pU.y) - 4.0 * vC);
  float uNext = uC * 0.9992 + vC * uDamping + uC2 * lap + 0.056 * velLap;

  // Physical acoustic transducer driver: balanced broad center piston + azimuthal rim/plate coupling
  vec2 d = vUv - 0.5;
  float r = length(d);
  float sq = max(abs(d.x), abs(d.y));
  float ang = atan(d.y, d.x);

  // Broad, smooth center piston (never blasts a sharp spike or empties center Chladni sand)
  float centerPiston = exp(-(r * r) / 0.0024);
  uNext += uDriveCenter * centerPiston * 0.078;

  if (uGeom == 0) {
    // Circular Dish: outer rim azimuthal standing-wave coupling + inner harmonic counter-ring
    // breaks pure radial bullseye symmetry so intricate star, flower, and polygonal mandalas emerge
    float rimBand = exp(-pow(r - 0.440, 2.0) / 0.00062);
    float innerRing = exp(-pow(r - 0.220, 2.0) / 0.00088);
    float azim1 = smoothAzim(ang, uDriveSym, 0.0);
    float azim2 = smoothAzim(ang, uDriveSym2, 0.5236);
    uNext += uDriveRim * rimBand * azim1 * 0.125;
    uNext += uDriveRing2 * innerRing * azim2 * 0.056;
  } else {
    // Square Plate: balanced perimeter bowing along all 4 edges so standing lattices fill center to corners
    float edgeBand = exp(-pow(sq - 0.432, 2.0) / 0.00060);
    float azimSq = smoothAzim(ang, uDriveSym, 0.0);
    float sqMode = 0.60 * cos(4.0 * ang) + 0.40 * azimSq;
    uNext += uDriveRim * edgeBand * sqMode * 0.095;
  }

  // Touch-to-Resonate interactive water ripple injection (drag or tap directly on Water Dish)
  if (uTouchStrength > 0.001) {
    float dT = length(vUv - uTouchUv);
    uNext += uTouchStrength * exp(-(dT * dT) / 0.00125) * 0.42;
  }

  // Soft ceiling for absolute CFL numerical safety
  uNext = clamp(uNext, -1.65, 1.65);
  float instE = min(1.6, abs(uNext) * 2.8);
  float nextE = clamp(mix(prevE, instE, 0.042), 0.0, 1.6);

  fragColor = vec4(encodeU(uNext), encodeU(uC), (uIsFloat == 1) ? nextE : clamp(nextE * 0.60, 0.0, 1.0), 1.0);
}
`;

// ============================================================================
// True Physical Kirchhoff-Love / Chladni's Law Lorentzian Modal Field (Smooth Crossfade)
// Shared by the Chladni Sand Plate Powder Shader & 32,000-Grain Transform Feedback Pass
// Blends Z = mix(Z_prev, Z_next, smoothstep(0.0, 1.0, uMorphT)) across ~1.45s so patterns
// transform fluidly during Auto Scale, manual scale drag, or frequency changes (zero snap!).
// ============================================================================

const CHLADNI_HIGH_Q_FIELD_GLSL = `
// Smooth analytic Bessel function J_m(x) approximation (accurate asymptotic zeros + smooth origin envelope)
float chladniBesselJ(float m, float x) {
  if (m < 0.5) {
    return cos(x - 0.7853982) / sqrt(1.0 + 0.36 * x);
  }
  float env = pow(clamp(x / max(0.85, m * 0.62 + 0.45), 0.0, 1.0), min(m * 0.42, 1.65));
  float phase = x - m * 1.5707963 - 0.7853982;
  return env * cos(phase) / sqrt(1.0 + 0.24 * x);
}

float evalChladniModeSet(
  vec4 modes[4],
  int geom,
  float rNorm,
  float ang,
  vec2 sqXY,
  float spin,
  float breathe
) {
  float psi = 0.0;
  for (int k = 0; k < 4; k++) {
    vec4 mode = modes[k];
    float w = mode.w;
    if (w <= 0.002) continue;

    if (geom == 2) {
      // Pure Polar: coupled two-mode Bessel standing wave superposition
      // Z(r, theta) = w1 * J_m1(k1 * r) * cos(m1 * theta) + w2 * J_m2(k2 * r) * cos(m2 * theta)
      // kRad = (n + 0.50*m + 0.25)*PI satisfies free-edge dJ/dr = 0 at r = 1 across every mode;
      // harmonically paired (m1, n1) + (m2, n2) curves & pinches contours into etched petals and cellular rings.
      float m = mode.x;
      float n = mode.y;
      float kRad = (n + 0.50 * m + 0.25) * PI;
      float x = kRad * rNorm;
      float polarEnv = (m < 0.5)
        ? 1.0
        : pow(clamp(rNorm * (1.25 + 0.35 * n), 0.0, 1.0), 1.15);
      float phase = x - m * 1.5707963 - 0.7853982;
      float jPolar = polarEnv * cos(phase) / sqrt(1.0 + 0.22 * x);
      psi += w * mode.z * jPolar * cos(m * (ang + spin));
    } else if (geom == 0) {
      // Exact seamless integer-m circular Chladni-Bessel eigenmode J_m(k_mn * r) * cos(m * theta)
      float m = mode.x;
      float n = mode.y;
      float kRad = (n + 0.42 * m + 0.12) * PI;
      float psiM = (m < 0.5)
        ? chladniBesselJ(0.0, kRad * rNorm + 0.045 * breathe)
        : chladniBesselJ(m, kRad * rNorm) * cos(m * (ang + spin));
      psi += w * psiM;
    } else {
      // Exact integer free-edge Kirchhoff-Love square plate mode
      float n = mode.x;
      float m = mode.y;
      float s = mode.z;
      float psiM = cos(n * PI * sqXY.x) * cos(m * PI * sqXY.y)
                 + s * cos(m * PI * sqXY.x) * cos(n * PI * sqXY.y);
      psi += w * psiM * 0.58;
    }
  }
  return psi;
}

// Evaluates smoothly crossfaded Kirchhoff-Love brass-plate displacement Z = mix(Z_prev, Z_next, smoothstep(uMorphT))
float evalChladniPsi(vec2 d, int geom) {
  float t = uTime * uSpeed;
  float beatMod = clamp(uBeatHz, 0.5, 18.0) * 0.045;

  float rNorm = length(d) / 0.456;
  float ang = atan(d.y, d.x);
  vec2 sqXY = d / 0.440;

  // Single coherent gentle plate-orientation drift preserves exact mirror/dihedral axes on Circle plate
  float spin = t * (0.032 + beatMod * 0.16);
  float breathe = sin(t * (0.28 + beatMod));

  float blend = smoothstep(0.0, 1.0, clamp(uMorphT, 0.0, 1.0));
  float psi;
  if (blend <= 0.0005) {
    psi = evalChladniModeSet(uPrevModes, geom, rNorm, ang, sqXY, spin, breathe);
  } else if (blend >= 0.9995) {
    psi = evalChladniModeSet(uNextModes, geom, rNorm, ang, sqXY, spin, breathe);
  } else {
    float zPrev = evalChladniModeSet(uPrevModes, geom, rNorm, ang, sqXY, spin, breathe);
    float zNext = evalChladniModeSet(uNextModes, geom, rNorm, ang, sqXY, spin, breathe);
    psi = mix(zPrev, zNext, blend);
  }

  // Subtle living radial shimmer from live Music Ripples (preserves exact rotational & 4-way symmetry!)
  psi += uMusicRipple * 0.12 * cos(rNorm * 9.5 - t * 2.6);
  return psi;
}
`;

// ============================================================================
// Lazy-Allocated 32,000-Grain Native-Resolution WebGL2 Chladni Sand Engine
// Newton-projects every grain directly onto the smoothly morphed |Psi(p)| = 0 curves
// with bell-curve mid-transition acoustic agitation and lively Scatter Sand bursts.
// ============================================================================

const SAND_GRAIN_COUNT = 32000;

const SAND_PARTICLE_UPDATE_VS_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aGrain; // xy: rendered pos in [-0.45, 0.45], z: fixed grain id in [0,1], w: agitation

uniform int   uGeom;               // 0 = Circle Plate, 1 = Square Plate, 2 = Pure Polar
uniform float uTime;
uniform float uSpeed;
uniform float uBeatHz;
uniform float uMusicRipple;
uniform vec4  uPrevModes[4];       // Previous eigenmode set during smooth crossfade
uniform vec4  uNextModes[4];       // Target eigenmode set during smooth crossfade
uniform float uMorphT;             // 0..1 crossfade progress across ~1.45s
uniform float uMorphAgitation;     // sin(PI * morphT) bell-curve mid-transition acoustic agitation
uniform float uResonanceSharpness; // 0..1 (~1 on exact brass plate eigenfrequency)
uniform int   uScatter;            // 1 = instant manual scatter kick all 32,000 grains
uniform float uAgitation;          // 0..1 manual frequency-sweep shake
uniform float uSeed;
uniform vec2  uTouchPos;           // Finger/pointer pos in plate coords [-0.45..0.45]
uniform vec2  uTouchVel;           // Pointer drag velocity vector
uniform float uTouchForce;         // 0..1 touch interaction strength

out vec4 vOutGrain;

const float PI = 3.14159265359;
${CHLADNI_HIGH_Q_FIELD_GLSL}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Fixed, uniform low-discrepancy home seed (x0, y0) per grain inside Circle/Polar or Square plate
vec2 homePlatePos(float id) {
  vec2 rnd = hash22(vec2(id * 917.31 + 1.73, id * 271.97 + 3.19));
  if (uGeom != 1) {
    float r = sqrt(rnd.x) * 0.440;
    float ang = rnd.y * 6.28318530718;
    return vec2(cos(ang), sin(ang)) * r;
  }
  return (rnd * 2.0 - 1.0) * 0.432;
}

vec2 randomPlatePos(float id, float salt) {
  vec2 rnd = hash22(vec2(id * 917.3 + salt * 13.7, salt * 31.1 + id * 271.9));
  if (uGeom != 1) {
    float r = sqrt(rnd.x) * 0.442;
    float ang = rnd.y * 6.28318530718;
    return vec2(cos(ang), sin(ang)) * r;
  }
  return (rnd * 2.0 - 1.0) * 0.432;
}

void main() {
  vec2 prevPos = aGrain.xy;
  float id = aGrain.z;
  float prevAg = aGrain.w;

  // Instant manual Scatter Sand: kick all 32,000 grains to fresh random positions so they dance back into lines
  if (uScatter == 1) {
    vec2 fresh = randomPlatePos(id, uSeed + 17.3);
    vOutGrain = vec4(fresh, id, 1.0);
    return;
  }

  // 1. Start from fixed uniform home seed (x0, y0) and run 6 quadratic-converging Newton projection
  //    steps onto the exact Lorentzian |Psi(p)| = 0 nodal contours so 32k grains draw delicate powdery ridges.
  vec2 targetPos = homePlatePos(id);
  const float eps = 0.0014;
  vec2 lastGrad = vec2(1.0, 0.0);
  for (int s = 0; s < 6; s++) {
    float f0 = evalChladniPsi(targetPos, uGeom);
    float fx = (evalChladniPsi(targetPos + vec2(eps, 0.0), uGeom)
              - evalChladniPsi(targetPos - vec2(eps, 0.0), uGeom)) / (2.0 * eps);
    float fy = (evalChladniPsi(targetPos + vec2(0.0, eps), uGeom)
              - evalChladniPsi(targetPos - vec2(0.0, eps), uGeom)) / (2.0 * eps);
    vec2 grad = vec2(fx, fy);
    lastGrad = grad;
    float g2 = dot(grad, grad) + 0.036;
    vec2 stepVec = clamp((f0 * grad) / g2, vec2(-0.055), vec2(0.055));
    targetPos -= stepVec * 0.88;

    // Soft interior keep-in (zero rim clumping!)
    if (uGeom != 1) {
      float rT = length(targetPos);
      if (rT > 0.440) {
        targetPos *= (0.440 - (rT - 0.440) * 0.5) / rT;
      }
      if (rT < 0.019) {
        vec2 n = (rT > 1e-4) ? (targetPos / rT) : vec2(1.0, 0.0);
        targetPos = n * 0.020;
      }
    } else {
      targetPos = clamp(targetPos, vec2(-0.430), vec2(0.430));
    }
  }

  // Micro powdery grain spread perpendicular & tangent to the nodal line (natural CymaVis fine-sand texture)
  vec2 grainSpread = hash22(vec2(id * 419.1 + 2.3, id * 887.7 + 5.1)) * 2.0 - 1.0;
  float gLen = max(0.001, length(lastGrad));
  vec2 gNorm = lastGrad / gLen;
  vec2 gTang = vec2(-gNorm.y, gNorm.x);
  targetPos += gNorm * (grainSpread.x * 0.0011) + gTang * (grainSpread.y * 0.0018);

  // 2. Smooth physical spring-glide toward targetPos + bell-curve mid-transition acoustic agitation:
  //    grains gently loosen & shimmer as the old pattern dissolves (sin(PI * morphT)), then glide
  //    and lock razor-sharp onto the new nodal lines as morphT -> 1.0.
  float morphBurst = clamp(uMorphAgitation, 0.0, 1.0);
  float glideRate = mix(0.16, 0.095, morphBurst);
  vec2 pos = mix(prevPos, targetPos, glideRate);
  float localPsi = abs(evalChladniPsi(pos, uGeom));
  vec2 rnd = hash22(vec2(id * 613.7 + uSeed * 19.3, uSeed * 43.1 + pos.x * 137.0 + pos.y * 89.0)) * 2.0 - 1.0;
  float offResJitter = (1.0 - clamp(uResonanceSharpness, 0.0, 1.0)) * 0.0010;
  float shimmerAmp = 0.00016 + offResJitter + morphBurst * 0.0068 + 0.0032 * smoothstep(0.06, 0.58, localPsi) + uAgitation * 0.009;
  pos += rnd * shimmerAmp;

  // Touch-to-Resonate finger parting & organic swirl across the 32,000 Chladni grains
  float touchAgBoost = 0.0;
  if (uTouchForce > 0.005) {
    vec2 toGrain = pos - uTouchPos;
    float dist = length(toGrain);
    float radius = 0.115;
    if (dist < radius) {
      float falloff = smoothstep(radius, 0.0, dist);
      float f2 = falloff * falloff;
      vec2 radialDir = (dist > 1e-4) ? (toGrain / dist) : normalize(rnd + vec2(0.01));
      vec2 swirlDir = vec2(-radialDir.y, radialDir.x);
      vec2 pushVec = radialDir * (0.044 * f2 * uTouchForce)
                   + uTouchVel * (0.38 * falloff * uTouchForce)
                   + swirlDir * (0.016 * f2 * uTouchForce);
      pos += clamp(pushVec, vec2(-0.08), vec2(0.08));
      touchAgBoost = falloff * uTouchForce * 0.85;
    }
  }

  if (uGeom != 1) {
    float rP = length(pos);
    if (rP > 0.442) pos *= 0.442 / rP;
  } else {
    pos = clamp(pos, vec2(-0.432), vec2(0.432));
  }

  float travel = length(targetPos - prevPos);
  float offResAg = (1.0 - clamp(uResonanceSharpness, 0.0, 1.0)) * 0.16;
  float targetAg = clamp(
    smoothstep(0.14, 0.65, localPsi) + travel * 9.5 + morphBurst * 0.48 + uAgitation * 0.45 + offResAg + touchAgBoost,
    0.0,
    1.0
  );
  float nextAg = mix(prevAg, targetAg, 0.20);
  vOutGrain = vec4(pos, id, nextAg);
}
`;

const SAND_PARTICLE_DISCARD_FS_SRC = `#version 300 es
precision lowp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}
`;

const SAND_PARTICLE_RENDER_VS_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aGrain; // xy: plate pos, z: grain id, w: agitation

uniform vec2  uResolution;
uniform float uTime;
uniform float uHue;
uniform float uSat;
uniform float uBreath;
uniform int   uBreathActive;
uniform float uFft;
uniform float uFade;
uniform int   uPlateFinish; // 0 = Obsidian Brass, 1 = Etched Copper/Gold

out vec3  vGrainCol;
out float vGrainAlpha;
out float vSparkle;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec2 d = aGrain.xy;
  float id = aGrain.z;
  float ag = aGrain.w;

  // Exact pixel-locked alignment with SHADER_BODIES.cymatic (dishUv = getUv(breath) * 1.12 + 0.5)
  float breathMulUv = (uBreathActive == 1) ? mix(1.13, 0.85, uBreath) : 1.0;
  vec2 uvRaw = d / (1.12 * breathMulUv);
  float minDim = min(uResolution.x, uResolution.y);
  vec2 ndc = uvRaw * (2.0 * minDim / max(vec2(1.0), uResolution));

  gl_Position = vec4(ndc, 0.0, 1.0);

  // Delicate CymaVis-inspired fine pinpoint silica grains (1.35 - 2.45 px DPR-scaled)
  float dprScale = clamp(uResolution.y / 640.0, 0.85, 1.75);
  float sizeVar = fract(id * 37.73);
  gl_PointSize = clamp((1.36 + 0.88 * sizeVar + 0.24 * ag) * dprScale, 1.30, 2.55);

  float toneA = fract(id * 19.31);
  float toneB = fract(id * 53.17);
  float locked = smoothstep(0.05, 0.84, clamp(1.0 - ag, 0.0, 1.0));
  float glint = pow(0.5 + 0.5 * sin(uTime * (2.6 + ag * 13.0) + id * 431.7), 5.0);

  if (uPlateFinish == 1) {
    // Copper / Gold Plate: deep etched indigo-violet & royal amethyst powdery grains
    vec3 indigoDeep = vec3(0.08, 0.05, 0.24);
    vec3 violetMid  = vec3(0.18, 0.10, 0.42);
    vec3 plumAccent = vec3(0.28, 0.14, 0.52);
    vec3 baseSand = mix(indigoDeep, violetMid, toneA);
    baseSand = mix(baseSand, plumAccent, smoothstep(0.45, 0.95, toneB) * 0.55);
    vGrainCol = baseSand * mix(1.25, 0.88, locked);
    vSparkle = glint * 0.14;
    vGrainAlpha = mix(0.24, 0.84, locked) * uFade;
  } else {
    // Obsidian Brass Plate: crisp luminous ivory / champagne-gold silica grains
    vec3 silicaIvory     = vec3(1.00, 0.97, 0.86);
    vec3 silicaChampagne = vec3(1.00, 0.88, 0.58);
    vec3 silicaGold      = vec3(0.96, 0.74, 0.34);
    vec3 syncTint        = hsv2rgb(vec3(fract(uHue), max(0.32, uSat * 0.72), 0.96));

    vec3 baseSand = mix(silicaGold, silicaChampagne, toneA);
    baseSand = mix(baseSand, silicaIvory, smoothstep(0.26, 0.90, toneB) * 0.72);
    vGrainCol = mix(baseSand, syncTint, 0.07) * mix(0.68, 1.18, locked);
    vSparkle = glint * (0.45 + 0.52 * ag + 0.22 * uFft);
    vGrainAlpha = mix(0.22, 0.74, locked) * uFade;
  }
}
`;

const SAND_PARTICLE_RENDER_FS_SRC = `#version 300 es
precision highp float;

in vec3  vGrainCol;
in float vGrainAlpha;
in float vSparkle;
out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d2 = dot(c, c);
  if (d2 > 0.25) discard;

  // Crisp anti-aliased fine spherical sand grain micro-shading + pinpoint specular highlight
  float edge = smoothstep(0.25, 0.045, d2);
  float z = sqrt(max(0.0, 0.25 - d2));
  vec3 n = normalize(vec3(c.x, -c.y, z));
  float diff = 0.70 + 0.30 * max(dot(n, normalize(vec3(-0.35, 0.45, 0.82))), 0.0);
  vec3 col = vGrainCol * diff + vec3(1.0, 0.96, 0.86) * (vSparkle * smoothstep(0.18, 0.02, d2));

  fragColor = vec4(col, vGrainAlpha * edge);
}
`;

// Lightweight physical wave-field sampling helper — prepended ONLY to 'cymatic' and 'fractal'
// so all 9 WebGL2 programs remain strictly separate, compact, and instant to compile.
const CYMATIC_DISPLAY_HELPER = `
float decodeWaveU(float v) {
  return (uSimIsFloat == 1) ? v : (v - 0.5) * 4.0;
}

float decodeWaveE(float v) {
  return (uSimIsFloat == 1) ? v : v / 0.60;
}

float decodeSandS(float v) {
  return (uSimIsFloat == 1) ? v : v * 3.0;
}

// Samples the live 256x256 GPU wave FBO for Fractal Cymatic Overlay (caustics + standing-wave E_rms)
vec3 evalLiveWaveOverlay(vec2 p, float t) {
  vec2 dishUv = p * 1.12 + 0.5;
  vec2 d = dishUv - 0.5;
  float edgeMask = (uCymaticGeom != 1)
    ? smoothstep(0.472, 0.435, length(d))
    : smoothstep(0.460, 0.425, max(abs(d.x), abs(d.y)));
  if (edgeMask <= 0.001) return vec3(0.0);

  vec2 tx = vec2(1.5 / max(64.0, uWaveGridSize));
  float uC = decodeWaveU(texture(uWaveTex, dishUv).r);
  float uL = decodeWaveU(texture(uWaveTex, dishUv - vec2(tx.x, 0.0)).r);
  float uR = decodeWaveU(texture(uWaveTex, dishUv + vec2(tx.x, 0.0)).r);
  float uD = decodeWaveU(texture(uWaveTex, dishUv - vec2(0.0, tx.y)).r);
  float uU = decodeWaveU(texture(uWaveTex, dishUv + vec2(0.0, tx.y)).r);
  float eRms = decodeWaveE(texture(uWaveTex, dishUv).b);

  float slope = length(vec2(uR - uL, uU - uD));
  float nodal = exp(-eRms * 12.0) * smoothstep(0.02, 0.14, length(d));
  float caustic = clamp(slope * 2.8 + abs(uC) * 0.85, 0.0, 1.35);

  vec3 pal = samplePalette(length(d) * 1.1 + eRms * 0.4 + t * 0.014 + uProgress * 0.3, uHue, uSat);
  vec3 gold = vec3(1.0, 0.86, 0.54);
  vec3 col = pal * (caustic * 0.68 + eRms * 0.45) + mix(pal, gold, 0.45) * (nodal * 0.52);
  return col * edgeMask;
}
`;

type FullscreenShaderKey = Exclude<ShaderKey, 'quantum-field'>;

const SHADER_BODIES: Record<FullscreenShaderKey, string> = {
  // 1. Holographic Fractal (deep obsidian contrast, razor-sharp Julia filaments, prismatic rim dispersion)
  fractal: `
vec3 evalJulia(vec2 p, float t, float disp) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float folds = max(4.0, floor(uSymmetry + 0.5));
  float sector = TAU / folds;
  float spin = t * 0.045 + 0.30 * sin(t * 0.011 * SQRT3 + uProgress * TAU) + disp * 0.008;
  a = mod(a + spin, sector);
  a = abs(a - sector * 0.5);
  vec2 z = vec2(cos(a), sin(a)) * (r * (1.0 + disp * 0.012));

  float t1 = t * 0.09;
  float t2 = t * 0.09 / PHI;
  float t3 = t * 0.09 / EULER;
  vec2 c = vec2(
    -0.758 + 0.088 * cos(t1 + uProgress * PI) + 0.042 * sin(t2 * SQRT2) + uBass * 0.045,
     0.172 + 0.082 * sin(t1 * 0.77 - uProgress * PI) + 0.040 * cos(t3 * SQRT3) + uMid * 0.04
  );

  float minOrbit = 1e5;
  float ringTrap = 1e5;
  float crossTrap = 1e5;
  float foldTwist = 0.045 * sin(t2 * 0.65) + 0.025 * cos(t3 * PHI);
  float ringR = 0.78 + 0.14 * sin(uProgress * PI + t3);

  for (int i = 0; i < 16; i++) {
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    z *= rot(foldTwist);
    float d = length(z);
    minOrbit = min(minOrbit, d);
    ringTrap = min(ringTrap, abs(d - ringR));
    crossTrap = min(crossTrap, min(abs(z.x), abs(z.y)));
    if (d > 6.5) break;
  }

  float ridge = exp(-ringTrap * 18.0) * 0.85 + exp(-crossTrap * 15.0) * 0.42;
  float coreAccent = exp(-minOrbit * 6.2) * 0.32;
  return vec3(ridge, coreAccent, minOrbit);
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;
  p *= 1.05 + 0.18 * sin(t * 0.008 * PHI + uProgress * PI) + 0.08 * cos(t * 0.005 * SQRT2);
  float r = length(p);

  vec3 cR = evalJulia(p, t,  1.0);
  vec3 cG = evalJulia(p, t,  0.0);
  vec3 cB = evalJulia(p, t, -1.0);

  vec3 pal = samplePalette(cG.z * 0.58 + r * 0.28 + t * 0.015 + uProgress * 0.4, uHue, uSat);
  vec3 prismRim = vec3(cR.x, cG.x, cB.x);
  vec3 filaments = mix(pal * cG.x, pal * prismRim * 1.25, 0.55);

  vec3 voidBg = vec3(0.012, 0.018, 0.032) + pal * (0.045 * exp(-r * 1.6));
  vec3 col = voidBg + filaments * (0.95 + 0.35 * uFft) + pal * (cG.y * (0.55 + 0.35 * uTreble));
  col *= smoothstep(2.0, 0.18, r);

  // Optional live physical GPU wave-equation overlay softly blended over Holographic Fractal
  if (uCymaticOverlay > 0.005) {
    vec2 pBase = getUv(breath);
    vec3 cymOverlay = evalLiveWaveOverlay(pBase, t);
    col += cymOverlay * (uCymaticOverlay * 0.95);
  }

  fragColor = finishAces(col * breath);
}
`,

  // 2. 3D Fractal Nebula (lightweight raymarched clouds + parallax stardust)
  nebula: `
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  vec3 ro = vec3(0.0, 0.0, t * 0.34);
  vec3 rd = normalize(vec3(p, 1.45));
  rd.xy *= rot(t * 0.035 + 0.25 * sin(uProgress * TAU));
  rd.xz *= rot(0.18 * sin(t * 0.021 * PHI));

  vec3 accum = vec3(0.01, 0.014, 0.026);
  float dist = 0.45;

  for (int i = 0; i < 18; i++) {
    vec3 q = ro + rd * dist;
    vec3 w = q * 0.65;
    w.xy *= rot(q.z * 0.18 + t * 0.02);
    float n1 = noise3(w + vec3(0.0, t * 0.06, -t * 0.04));
    float n2 = noise3(w * 2.15 + vec3(n1 * 1.5));
    float fbm = n1 * 0.62 + n2 * 0.38;

    float cloud = smoothstep(0.40, 0.84, fbm);
    float ridge = pow(max(0.0, 1.0 - abs(fbm - 0.60) * 6.0), 2.4);
    vec3 pal = samplePalette(fbm * 0.9 + dist * 0.08 + uProgress * 0.45, uHue, uSat);

    accum += pal * (cloud * 0.095 + ridge * (0.16 + 0.10 * uBass)) * exp(-dist * 0.21);
    dist += 0.30;
  }

  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer) + 1.0;
    vec2 sp = p * (4.5 + fl * 3.5) + vec2(t * 0.05 * fl / PHI, -t * 0.035 * fl);
    vec2 cell = floor(sp);
    vec2 f = fract(sp) - 0.5;
    float rnd = hash21(cell + fl * 37.0);
    if (rnd > 0.72) {
      vec2 starPos = (vec2(hash21(cell * 1.7), hash21(cell * 2.3)) - 0.5) * 0.65;
      float d = length(f - starPos);
      float twinkle = 0.55 + 0.45 * sin(t * (2.2 + rnd * 3.0) + rnd * TAU);
      float star = exp(-d * 24.0) * twinkle * (0.45 + 0.75 * uTreble);
      accum += mix(vec3(1.0, 0.96, 0.88), samplePalette(rnd, uHue, uSat), 0.45) * star;
    }
  }

  fragColor = finishAces(accum * breath);
}
`,

  // 3a. Sacred Geometry — Exact 19-Circle Hexagonal Flower of Life + Double Containment Ring
  'sacred-flower': `
void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  // Normalize limiting dimension to [-0.89, +0.89] so outer containment ring (R*3.16 = 0.711)
  // fills ~80% of canvas height (landscape) or width (portrait) with balanced breathing room.
  vec2 ps = p * 1.78;
  float r = length(ps);
  vec2 q = ps * rot(t * 0.042 + 0.25 * sin(uProgress * TAU));

  float tiltX = 0.20 * sin(t * 0.09 * PHI);
  float tiltY = 0.16 * cos(t * 0.07 * SQRT2);
  vec2 q3 = q / (1.0 + tiltX * q.x * 0.28 + tiltY * q.y * 0.28);

  float R = 0.225;
  vec2 e1 = vec2(1.0, 0.0) * R;
  vec2 e2 = vec2(0.5, 0.8660254) * R;

  float minRing = 1e5;
  float accumGlow = 0.0;
  float prismR = 0.0;
  float prismB = 0.0;

  // Exact 19 hexagonal lattice points (|u|<=2, |v|<=2, |u+v|<=2)
  for (int iu = -2; iu <= 2; iu++) {
    for (int iv = -2; iv <= 2; iv++) {
      if (abs(iu + iv) <= 2) {
        vec2 center = float(iu) * e1 + float(iv) * e2;
        float d = abs(length(q3 - center) - R);
        minRing = min(minRing, d);
        accumGlow += exp(-d * 54.0) * 0.56 + exp(-d * 16.0) * 0.085;
        prismR += exp(-abs(length(q3 * 1.008 - center) - R) * 54.0) * 0.45;
        prismB += exp(-abs(length(q3 * 0.992 - center) - R) * 54.0) * 0.45;
      }
    }
  }

  float dOuter1 = abs(length(q3) - R * 3.0);
  float dOuter2 = abs(length(q3) - R * 3.16);
  float containment = exp(-dOuter1 * 50.0) * 0.95 + exp(-dOuter2 * 46.0) * 0.78
                    + exp(-dOuter1 * 13.0) * 0.18;

  float innerMask = smoothstep(R * 3.05, R * 2.92, length(q3));
  vec3 pal = samplePalette(r * 0.52 + minRing * 3.5 + t * 0.018 + uProgress * 0.35, uHue, uSat);
  vec3 gold = vec3(1.0, 0.84, 0.48);

  vec3 prism = vec3(prismR, accumGlow, prismB) * innerMask;
  vec3 filaments = mix(pal * accumGlow * innerMask, pal * prism * 1.12, 0.42);
  vec3 ringsCol = mix(pal, gold, 0.38) * containment;

  vec3 bg = vec3(0.010, 0.014, 0.026) + pal * (0.055 * exp(-r * 1.55));
  vec3 col = bg + filaments * (0.78 + 0.32 * uFft) + ringsCol * (0.85 + 0.25 * uBass);
  fragColor = finishAces(col * breath);
}
`,

  // 3b. Sacred Geometry — Spinning 3D Merkaba (Interlocking Dual Star Tetrahedron)
  'sacred-merkaba': `
vec2 segDistT(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
  return vec2(length(pa - ba * h), h);
}

bool inTri(vec2 p, vec2 a, vec2 b, vec2 c) {
  vec2 v0 = c - a, v1 = b - a, v2 = p - a;
  float d00 = dot(v0, v0), d01 = dot(v0, v1), d02 = dot(v0, v2);
  float d11 = dot(v1, v1), d12 = dot(v1, v2);
  float inv = 1.0 / max(1e-6, d00 * d11 - d01 * d01);
  float u = (d11 * d02 - d01 * d12) * inv;
  float v = (d00 * d12 - d01 * d02) * inv;
  return u >= 0.0 && v >= 0.0 && (u + v) <= 1.0;
}

vec3 projectVert(vec3 v, float spinY, float tiltX, float tiltZ) {
  v.xz *= rot(spinY);
  v.yz *= rot(tiltX);
  v.xy *= rot(tiltZ);
  float z = 3.15 - v.z;
  // Projection zoom tuned to ~1.18 so rotating vertices + outer halo fill ~80% vertical frame
  return vec3((v.xy / z) * 1.18, z);
}

float edgeGlow(vec2 p, vec3 a, vec3 b) {
  vec2 dt = segDistT(p, a.xy, b.xy);
  float z = mix(a.z, b.z, dt.y);
  float bright = clamp(2.6 / max(1.2, z), 0.45, 1.35);
  return (exp(-dt.x * 78.0) * 0.95 + exp(-dt.x * 18.0) * 0.18) * bright;
}

float faceGlow(vec2 p, vec3 a, vec3 b, vec3 c) {
  if (!inTri(p, a.xy, b.xy, c.xy)) return 0.0;
  float zAvg = (a.z + b.z + c.z) * 0.3333;
  return 0.095 * clamp((3.6 - zAvg) * 0.55, 0.15, 0.85);
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;
  float r = length(p);
  float ang = atan(p.y, p.x);

  float spinA = t * 0.36;
  float spinB = -t * 0.22 + sin(uProgress * TAU) * 0.35;
  float tiltX = 0.42 + 0.22 * sin(t * 0.14 * PHI);
  float tiltZ = 0.24 * cos(t * 0.11 * SQRT2);

  vec3 v0 = vec3( 0.0,       1.0,       0.0);
  vec3 v1 = vec3( 0.942809, -0.333333,  0.0);
  vec3 v2 = vec3(-0.471405, -0.333333,  0.816497);
  vec3 v3 = vec3(-0.471405, -0.333333, -0.816497);

  vec3 a0 = projectVert( v0, spinA, tiltX, tiltZ);
  vec3 a1 = projectVert( v1, spinA, tiltX, tiltZ);
  vec3 a2 = projectVert( v2, spinA, tiltX, tiltZ);
  vec3 a3 = projectVert( v3, spinA, tiltX, tiltZ);

  vec3 b0 = projectVert(-v0, spinB, tiltX, tiltZ);
  vec3 b1 = projectVert(-v1, spinB, tiltX, tiltZ);
  vec3 b2 = projectVert(-v2, spinB, tiltX, tiltZ);
  vec3 b3 = projectVert(-v3, spinB, tiltX, tiltZ);

  vec3 palA = samplePalette(r * 0.45 + t * 0.02 + uProgress * 0.4, uHue, uSat);
  vec3 palB = samplePalette(r * 0.45 + 0.36 + t * 0.02 + uProgress * 0.4, uHue, uSat);
  vec3 gold = vec3(1.0, 0.84, 0.48);

  float gFaceA = faceGlow(p, a0, a1, a2) + faceGlow(p, a0, a2, a3) + faceGlow(p, a0, a3, a1) + faceGlow(p, a1, a2, a3);
  float gFaceB = faceGlow(p, b0, b1, b2) + faceGlow(p, b0, b2, b3) + faceGlow(p, b0, b3, b1) + faceGlow(p, b1, b2, b3);
  vec3 glassCol = mix(palA, gold, 0.25) * gFaceA + palB * gFaceB;

  float gEdgeA = edgeGlow(p, a0, a1) + edgeGlow(p, a0, a2) + edgeGlow(p, a0, a3)
               + edgeGlow(p, a1, a2) + edgeGlow(p, a2, a3) + edgeGlow(p, a3, a1);
  float gEdgeB = edgeGlow(p, b0, b1) + edgeGlow(p, b0, b2) + edgeGlow(p, b0, b3)
               + edgeGlow(p, b1, b2) + edgeGlow(p, b2, b3) + edgeGlow(p, b3, b1);

  float starsA = exp(-length(p - a0.xy) * 26.0) + exp(-length(p - a1.xy) * 26.0)
               + exp(-length(p - a2.xy) * 26.0) + exp(-length(p - a3.xy) * 26.0);
  float starsB = exp(-length(p - b0.xy) * 26.0) + exp(-length(p - b1.xy) * 26.0)
               + exp(-length(p - b2.xy) * 26.0) + exp(-length(p - b3.xy) * 26.0);

  vec3 edgeCol = mix(palA, gold, 0.35) * gEdgeA + palB * gEdgeB
               + vec3(1.0, 0.94, 0.82) * starsA * (0.40 + 0.35 * uTreble)
               + palB * starsB * (0.40 + 0.35 * uMid);

  float fieldRing = exp(-abs(r - (0.40 + 0.02 * sin(t * 0.7 + uBass * 3.0))) * 26.0) * (0.35 + 0.35 * uFft);
  float fieldRays = pow(0.5 + 0.5 * cos(ang * 6.0 - t * 0.45), 5.0) * exp(-r * 2.5) * (0.28 + 0.32 * uBass);
  float core = exp(-r * r * 36.0) * (0.45 + 0.45 * uBass);

  vec3 bg = vec3(0.010, 0.014, 0.028) + palA * (0.045 * exp(-r * 1.4));
  vec3 col = bg + glassCol + edgeCol * (0.78 + 0.28 * uFft)
           + mix(palA, palB, 0.5) * (fieldRing + fieldRays) + gold * core * 0.55;
  fragColor = finishAces(col * breath);
}
`,

  // 3c. Sacred Geometry — Exact 10-Sephiroth / 22-Pathway Tree of Life
  'sacred-tree': `
vec3 pathPlasma(vec2 q, vec2 a, vec2 b, float idx, float flowPhase, float t) {
  vec2 pa = q - a;
  vec2 ba = b - a;
  float s = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
  float d = length(pa - ba * s);
  float plasma = 0.60 + 0.40 * sin(s * 11.0 + flowPhase + idx * 0.7);
  float beam = (exp(-d * 68.0) * 0.78 + exp(-d * 18.0) * 0.16) * plasma;
  return samplePalette(0.15 + idx * 0.042 + t * 0.015 + uProgress * 0.3, uHue, uSat) * beam;
}

vec3 sephiraOrb(vec2 q, vec2 pos, float idx, float orbR, bool accentGold, float t) {
  float d = length(q - pos);
  float core = exp(-d * 21.0) * (0.78 + 0.34 * uFft);
  float rim = exp(-abs(d - orbR) * 58.0) * 0.96;
  float innerRing = exp(-abs(d - orbR * 0.56) * 76.0) * 0.36;
  float halo = exp(-d * 7.4) * (0.24 + 0.18 * uBass);
  vec3 nodePal = samplePalette(idx * 0.095 + t * 0.015 + uProgress * 0.25, uHue, uSat);
  vec3 gold = vec3(1.0, 0.85, 0.50);
  return mix(nodePal, gold, accentGold ? 0.45 : 0.18) * (core + rim + innerRing) + nodePal * halo;
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  // Map vertical canvas span cleanly to [-1.02, +1.02] in both landscape & portrait
  // so Keter (s0, +0.74) through Malkuth (s9, -0.74) + orb rims fill ~80% of frame height.
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float treeScale = (aspect >= 1.0) ? 2.04 : max(2.04 * aspect, 1.08);
  vec2 q = p * treeScale + vec2(0.014 * sin(t * 0.22 * PHI), 0.012 * cos(t * 0.18));

  // Exact 10 Sephiroth positions (Keter -> Malkuth)
  vec2 s0 = vec2( 0.00,  0.74);
  vec2 s1 = vec2( 0.36,  0.50);
  vec2 s2 = vec2(-0.36,  0.50);
  vec2 s3 = vec2( 0.36,  0.16);
  vec2 s4 = vec2(-0.36,  0.16);
  vec2 s5 = vec2( 0.00, -0.02);
  vec2 s6 = vec2( 0.36, -0.26);
  vec2 s7 = vec2(-0.36, -0.26);
  vec2 s8 = vec2( 0.00, -0.48);
  vec2 s9 = vec2( 0.00, -0.74);

  float flowDir = (uBreathActive == 1) ? mix(1.0, -1.0, uBreath) : -1.0;
  float fp = t * (0.65 + uModHz * 0.04) * flowDir;

  // All 22 exact connecting pathways (zero dynamic array indexing -> instant ANGLE D3D11 compile)
  vec3 c = vec3(0.0);
  c += pathPlasma(q, s0, s1,  0.0, fp, t) + pathPlasma(q, s0, s2,  1.0, fp, t) + pathPlasma(q, s0, s5,  2.0, fp, t);
  c += pathPlasma(q, s1, s2,  3.0, fp, t) + pathPlasma(q, s1, s3,  4.0, fp, t) + pathPlasma(q, s1, s5,  5.0, fp, t);
  c += pathPlasma(q, s2, s4,  6.0, fp, t) + pathPlasma(q, s2, s5,  7.0, fp, t);
  c += pathPlasma(q, s3, s4,  8.0, fp, t) + pathPlasma(q, s3, s5,  9.0, fp, t) + pathPlasma(q, s3, s6, 10.0, fp, t);
  c += pathPlasma(q, s4, s5, 11.0, fp, t) + pathPlasma(q, s4, s7, 12.0, fp, t);
  c += pathPlasma(q, s5, s6, 13.0, fp, t) + pathPlasma(q, s5, s7, 14.0, fp, t) + pathPlasma(q, s5, s8, 15.0, fp, t);
  c += pathPlasma(q, s6, s7, 16.0, fp, t) + pathPlasma(q, s6, s8, 17.0, fp, t) + pathPlasma(q, s6, s9, 18.0, fp, t);
  c += pathPlasma(q, s7, s8, 19.0, fp, t) + pathPlasma(q, s7, s9, 20.0, fp, t) + pathPlasma(q, s8, s9, 21.0, fp, t);

  vec3 orbs = vec3(0.0);
  orbs += sephiraOrb(q, s0, 0.0, 0.074, true,  t) + sephiraOrb(q, s1, 1.0, 0.062, false, t);
  orbs += sephiraOrb(q, s2, 2.0, 0.062, false, t) + sephiraOrb(q, s3, 3.0, 0.062, false, t);
  orbs += sephiraOrb(q, s4, 4.0, 0.062, false, t) + sephiraOrb(q, s5, 5.0, 0.074, true,  t);
  orbs += sephiraOrb(q, s6, 6.0, 0.062, false, t) + sephiraOrb(q, s7, 7.0, 0.062, false, t);
  orbs += sephiraOrb(q, s8, 8.0, 0.062, false, t) + sephiraOrb(q, s9, 9.0, 0.074, true,  t);

  float spine = exp(-abs(q.x) * 6.5) * exp(-abs(q.y) * 0.95) * (0.10 + 0.08 * uMid);
  float aura = exp(-abs(length(q * vec2(1.18, 0.95)) - 0.84) * 16.0) * (0.14 + 0.12 * uBass);
  vec3 bg = vec3(0.010, 0.014, 0.026) + samplePalette(q.y * 0.4 + 0.5, uHue, uSat) * (spine + aura);
  vec3 col = bg + c * (0.86 + 0.30 * uFft) + orbs * 0.90;
  fragColor = finishAces(col * breath);
}
`,

  // 4. True Physical GPU 2D Wave-Equation Water Dish + High-Q Exact Ernst Chladni Sand Plate
  cymatic: `
${CHLADNI_HIGH_Q_FIELD_GLSL}

vec4 bsplineW(float f) {
  float f2 = f * f;
  float f3 = f2 * f;
  float omf = 1.0 - f;
  return vec4(
    (omf * omf * omf) / 6.0,
    (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0,
    (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0,
    f3 / 6.0
  );
}

vec4 bsplineDW(float f) {
  float f2 = f * f;
  float omf = 1.0 - f;
  return vec4(
    -0.5 * omf * omf,
    0.5 * (3.0 * f2 - 4.0 * f),
    0.5 * (-3.0 * f2 + 2.0 * f + 1.0),
    0.5 * f2
  );
}

vec4 bsplineDDW(float f) {
  return vec4(1.0 - f, 3.0 * f - 2.0, -3.0 * f + 1.0, f);
}

// Exact C2-smooth 16-tap Bicubic B-Spline sampler over the temporally smooth E_rms (B) channel:
// yields silk-smooth standing-wave height, C1-continuous 3D surface normals, and analytic C2
// Laplacian curvature with ZERO texel stair-stepping and ZERO 60 Hz strobe jitter!
void sampleWaterBicubicE(
  vec2 uv,
  out float outE,
  out vec2 outGrad,
  out float outLap
) {
  float gridN = max(64.0, uWaveGridSize);
  float invN = 1.0 / gridN;
  vec2 p = clamp(uv, 0.008, 0.992) * gridN - 0.5;
  vec2 i = floor(p);
  vec2 f = fract(p);

  vec4 wX   = bsplineW(f.x);
  vec4 wY   = bsplineW(f.y);
  vec4 dwX  = bsplineDW(f.x);
  vec4 dwY  = bsplineDW(f.y);
  vec4 ddwX = bsplineDDW(f.x);
  vec4 ddwY = bsplineDDW(f.y);

  float eSum = 0.0;
  float gxSum = 0.0;
  float gySum = 0.0;
  float lapSum = 0.0;

  for (int iy = 0; iy < 4; iy++) {
    float wy = wY[iy];
    float dwy = dwY[iy];
    float ddwy = ddwY[iy];
    float ty = (i.y + float(iy) - 0.5) * invN;
    for (int ix = 0; ix < 4; ix++) {
      float wx = wX[ix];
      float dwx = dwX[ix];
      float ddwx = ddwX[ix];
      float tx = (i.x + float(ix) - 0.5) * invN;
      float eTap = decodeWaveE(texture(uWaveTex, vec2(tx, ty)).b);
      eSum   += wx * wy * eTap;
      gxSum  += dwx * wy * eTap;
      gySum  += wx * dwy * eTap;
      lapSum += (ddwx * wy + wx * ddwy) * eTap;
    }
  }

  float scaleRatio = gridN / 256.0;
  outE = eSum;
  outGrad = vec2(gxSum, gySum) * scaleRatio;
  outLap = lapSum * scaleRatio * scaleRatio;
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  // Frame the dish/plate cleanly at ~84% of vertical canvas height (or width in portrait)
  vec2 dishUv = p * 1.12 + 0.5;
  vec2 d = dishUv - 0.5;
  float r = length(d);
  float sq = max(abs(d.x), abs(d.y));

  bool isCircle = (uCymaticGeom != 1);
  float edgeCoord = isCircle ? r : sq;
  float innerLim = isCircle ? 0.466 : 0.453;
  float rimOuter = isCircle ? 0.494 : 0.480;

  vec3 pal = samplePalette(r * 1.15 + t * 0.012 + uProgress * 0.35, uHue, uSat);
  vec3 gold = vec3(1.0, 0.86, 0.52);

  // Deep studio table backdrop outside the dish/plate
  vec3 bg = vec3(0.008, 0.011, 0.020) + pal * (0.042 * exp(-edgeCoord * 3.2));

  // Machined metallic dish rim / Beveled Chladni brass or etched copper-bronze plate bezel
  float rimMask = smoothstep(innerLim - 0.004, innerLim + 0.003, edgeCoord)
                * smoothstep(rimOuter + 0.005, rimOuter - 0.004, edgeCoord);
  float rimAngle = atan(d.y, d.x);
  float rimT = clamp((edgeCoord - innerLim) / max(1e-4, rimOuter - innerLim), 0.0, 1.0);
  vec3 rimMetal;
  if (uCymaticMedium == 0) {
    float rimSheen = 0.35 + 0.65 * pow(0.5 + 0.5 * cos(rimAngle * 2.0 - 0.7), 2.5);
    rimMetal = mix(vec3(0.14, 0.17, 0.22), vec3(0.55, 0.68, 0.80), rimSheen) + pal * 0.14;
  } else {
    float bevelProfile = sin(rimT * PI);
    float keyLight = pow(0.5 + 0.5 * cos(rimAngle - 2.35), 2.2);
    float bounceLight = pow(0.5 + 0.5 * cos(rimAngle + 0.75), 3.0) * 0.42;
    float innerChamfer = exp(-pow((rimT - 0.14) * 14.0, 2.0)) * (0.35 + 0.65 * keyLight);
    float crestSpec = exp(-pow((rimT - 0.44) * 8.5, 2.0)) * (0.28 + 0.72 * keyLight);
    float outerLip = smoothstep(0.98, 0.78, rimT);
    vec3 brassDark = (uPlateFinish == 1) ? vec3(0.16, 0.08, 0.04) : vec3(0.15, 0.11, 0.055);
    vec3 brassMid  = (uPlateFinish == 1) ? vec3(0.58, 0.34, 0.16) : vec3(0.64, 0.48, 0.22);
    vec3 brassHi   = (uPlateFinish == 1) ? vec3(0.96, 0.76, 0.48) : vec3(1.00, 0.89, 0.58);
    rimMetal = mix(brassDark, brassMid, 0.28 + 0.72 * bevelProfile * (0.45 + 0.55 * keyLight + bounceLight));
    rimMetal += brassHi * (crestSpec * 0.52 + innerChamfer * 0.42);
    rimMetal *= (0.55 + 0.45 * outerLip);
  }

  float insideMask = smoothstep(innerLim + 0.003, innerLim - 0.004, edgeCoord);
  if (insideMask <= 0.001) {
    vec3 outCol = mix(bg, rimMetal, rimMask);
    fragColor = finishAces(outCol * breath);
    return;
  }

  vec3 surfaceCol;

  if (uCymaticMedium == 0) {
    // === WATER DISH (CymaScope): Calm, hypnotic C2-smooth Bicubic liquid-crystal surface ===
    // 82% temporally smooth standing-wave E_rms envelope + 18% gentle slow-motion phase-locked ripple
    // eliminates all 60 Hz strobe jitter while breathing silky glassy caustics across the petals.
    float eRms;
    vec2 eGrad;
    float eLap;
    sampleWaterBicubicE(dishUv, eRms, eGrad, eLap);

    float ripplePhase = t * (0.90 + clamp(uBeatHz, 0.5, 12.0) * 0.055) - r * 16.0;
    float slowWave = sin(ripplePhase);
    vec2 radialDir = (r > 1e-4) ? (d / r) : vec2(0.0);

    vec2 calmGrad = eGrad * 0.82
      + (eGrad * (0.18 * slowWave) - radialDir * (0.036 * cos(ripplePhase) * (0.28 + eRms)));
    float calmLap = eLap * 0.82 + eLap * (0.18 * slowWave);

    vec2 nXY = calmGrad * 6.2;
    vec3 N = normalize(vec3(-nXY.x, -nXY.y, 1.0));
    vec3 V = normalize(vec3(-d * 0.42, 1.0));
    vec3 R = reflect(-V, N);

    // Soft studio overhead ring light reflection (silky obsidian glass highlights, zero blockiness)
    vec2 ceilHit = d + R.xy * (1.65 / max(0.28, R.z));
    float ringDist = abs(length(ceilHit) - 0.64);
    float ringLight = exp(-ringDist * 8.0) * 0.62 + exp(-ringDist * 2.6) * 0.16;

    // Glossy key specular + grazing Fresnel reflection
    vec3 L1 = normalize(vec3(0.42, 0.52, 1.35));
    vec3 H1 = normalize(L1 + V);
    float spec = pow(max(dot(N, H1), 0.0), 68.0) * 0.58;
    float fresnel = 0.06 + 0.64 * pow(1.0 - max(dot(N, V), 0.0), 3.4);

    // Smooth analytic bicubic curvature caustics & standing-wave E_rms glow
    float slope = length(nXY);
    float caustic = clamp(abs(calmLap) * 2.15 + slope * 0.48, 0.0, 1.15);
    float eSoft = eRms / (0.34 + eRms);

    // Subtle deep obsidian liquid bed + luminous cyan/violet/gold standing-wave caustics
    vec3 deepWater = vec3(0.008, 0.015, 0.030) + pal * (0.048 + 0.20 * eSoft);
    vec3 ringTint = mix(vec3(0.76, 0.88, 0.98), pal, 0.52);
    vec3 causticTint = mix(pal, gold, 0.24);

    // Delicate luminous nodal-valley contrast so the geometric mandala stays crystal clear in liquid
    float nodalSilk = exp(-eRms * 10.5) * smoothstep(0.03, 0.14, r) * 0.12;

    surfaceCol = deepWater
      + ringTint * (ringLight * (0.42 + 0.58 * fresnel))
      + mix(vec3(0.92, 0.96, 1.0), pal, 0.48) * spec
      + causticTint * caustic * (0.50 + 0.22 * uFft)
      + mix(pal, gold, 0.40) * nodalSilk;

    // Subtle meniscus rim reflection near the dish wall
    float meniscus = exp(-abs(edgeCoord - innerLim) * 65.0) * 0.28;
    surfaceCol += mix(pal, vec3(0.78, 0.90, 1.0), 0.45) * meniscus;
  } else {
    // === CHLADNI SAND PLATE: Delicate CymaVis-Inspired Powdery Trace + 32,000 Fine Grains ===
    // Supports both Obsidian Brass (uPlateFinish == 0) and Etched Copper/Gold (uPlateFinish == 1).

    // Subtle anisotropic brushed metal grain (radial lathe on Circle/Pure Polar, linear on Square)
    float brushFine = isCircle
      ? (0.93 + 0.045 * sin(r * 250.0) + 0.025 * sin(r * 540.0 + rimAngle * 2.0))
      : (0.93 + 0.045 * sin(d.x * 320.0) + 0.025 * cos(d.y * 200.0));
    float anisoSheen = 0.84 + 0.16 * pow(0.5 + 0.5 * cos(rimAngle * 2.0 - 1.55), 2.0);

    // Soft overhead studio spotlight centered slightly upper-left for metallic depth
    vec2 spotVec = d - vec2(-0.08, 0.09);
    float studioSpot = exp(-dot(spotVec, spotVec) * 4.0);
    vec3 plateCol;
    if (uPlateFinish == 1) {
      // Warm brushed etched Copper / Gold metallic disc
      vec3 copperEdge = vec3(0.36, 0.20, 0.09);
      vec3 copperMid  = vec3(0.68, 0.43, 0.20);
      vec3 goldSpot   = vec3(0.92, 0.69, 0.36);
      plateCol = mix(copperEdge, copperMid, smoothstep(0.46, 0.10, edgeCoord) * 0.65 + 0.35);
      plateCol = mix(plateCol, goldSpot, studioSpot * 0.68) * brushFine * anisoSheen;
    } else {
      vec3 obsidianEdge = vec3(0.008, 0.010, 0.016);
      vec3 obsidianSpot = vec3(0.028, 0.032, 0.044);
      plateCol = mix(obsidianEdge, obsidianSpot, studioSpot) * brushFine * anisoSheen;
    }

    // Soft directional inner rim drop shadow (ambient occlusion tucked under the beveled rim)
    float rimDistIn = max(0.0, innerLim - edgeCoord);
    float innerAO = 1.0 - exp(-rimDistIn * 54.0);
    float dirBias = 0.72 + 0.28 * cos(rimAngle - 2.35);
    plateCol *= mix(1.0, (uPlateFinish == 1 ? 0.45 : 0.32) + (uPlateFinish == 1 ? 0.55 : 0.68) * innerAO, clamp(dirBias, 0.45, 1.0));

    // Delicate CymaVis powdery residue trace under the 32,000 fine grains (dialed way back so
    // the individual grains themselves draw the crisp, powdery nodal lines!)
    float psi = evalChladniPsi(d, uCymaticGeom);
    float fw = max(fwidth(psi), 0.0052);
    float distPx = abs(psi) / fw;
    float rimKeepIn = smoothstep(innerLim - 0.003, innerLim - 0.016, edgeCoord);
    float pinKeepOut = smoothstep(0.016, 0.025, r);

    float grainFine = hash21(floor(dishUv * 820.0) + vec2(3.7, 9.1));
    float grainUltra = hash21(floor(dishUv * 1500.0) + vec2(17.3, 5.4));
    float sandTex = 0.65 + 0.55 * (grainFine * 0.55 + grainUltra * 0.45);
    float edgeScatter = (grainFine - 0.5) * 1.45;

    float densitySlim = smoothstep(0.045, 0.24, fw);
    float traceWidth = mix(2.45, 2.05, uResonanceSharpness) * mix(1.0, 0.76, densitySlim);
    float morphFade = 1.0 - 0.55 * clamp(uMorphAgitation, 0.0, 1.0);
    float dustTrace = (1.0 - smoothstep(0.45, traceWidth, distPx + edgeScatter)) * rimKeepIn * pinKeepOut * morphFade;
    float dustCore  = (1.0 - smoothstep(0.0, mix(1.25, 0.95, densitySlim), distPx)) * rimKeepIn * pinKeepOut * morphFade;

    if (uPlateFinish == 1) {
      // Deep indigo-violet etched nodal contrast on brushed copper/gold metallic disc
      vec3 etchedIndigo = vec3(0.07, 0.04, 0.20) * (0.78 + 0.30 * grainUltra);
      vec3 etchedViolet = vec3(0.14, 0.07, 0.34);
      vec3 etchCol = mix(etchedViolet, etchedIndigo, clamp(dustCore * 0.9, 0.0, 1.0));
      plateCol = mix(plateCol, etchCol, clamp((dustTrace * 0.42 + dustCore * 0.24) * sandTex, 0.0, 0.62));
    } else {
      // Delicate dusty silica under-trace so the 32,000 additive grains lead the visual texture
      vec3 dustyGold = vec3(0.86, 0.72, 0.42) * sandTex * (0.85 + 0.20 * studioSpot);
      vec3 ivoryCore = vec3(0.98, 0.92, 0.76);
      vec3 dustCol = mix(dustyGold, ivoryCore, clamp(dustCore * 0.55, 0.0, 1.0));
      plateCol = mix(plateCol, dustCol, clamp(dustTrace * 0.30 + dustCore * 0.14, 0.0, 0.42));
      plateCol += vec3(0.92, 0.76, 0.42) * (exp(-distPx * 0.52) * 0.045 * rimKeepIn * pinKeepOut);
    }

    // Beveled machined bronze center transducer pin with tiny top-left studio specular gleam
    float pinMask = smoothstep(0.016, 0.009, r);
    float pinShadow = smoothstep(0.030, 0.014, r) * (1.0 - pinMask);
    plateCol *= (1.0 - 0.45 * pinShadow);
    vec2 pinLocal = d / 0.015;
    float pinSpec = exp(-dot(pinLocal - vec2(-0.32, 0.32), pinLocal - vec2(-0.32, 0.32)) * 5.0);
    vec3 pinDark = (uPlateFinish == 1) ? vec3(0.16, 0.09, 0.05) : vec3(0.32, 0.24, 0.12);
    vec3 pinHi   = (uPlateFinish == 1) ? vec3(0.55, 0.36, 0.18) : vec3(0.76, 0.60, 0.34);
    vec3 pinCol = mix(pinDark, pinHi, 0.55 + 0.45 * (1.0 - clamp(r / 0.015, 0.0, 1.0)))
                + vec3(1.0, 0.92, 0.72) * (pinSpec * 0.45);
    plateCol = mix(plateCol, pinCol, pinMask * 0.92);
    surfaceCol = plateCol;
  }

  vec3 col = mix(bg, surfaceCol, insideMask);
  col = mix(col, rimMetal, rimMask);
  fragColor = finishAces(col * breath);
}
`,

  // 4b. Cymatic Fractal — High-Definition Hermite-Interpolated E_rms + fwidth() Anti-Aliased Filaments
  'cymatic-fractal': `
vec2 foldToWaveDomain(vec2 pos) {
  if (uCymaticGeom != 1) {
    // Circular Dish: seamless radial ping-pong fold inside the active physical circular wave field
    float r = length(pos);
    float a = atan(pos.y, pos.x);
    float rFold = 0.430 * (1.0 - abs(mod(r * 2.10, 2.0) - 1.0));
    return vec2(cos(a), sin(a)) * rFold + 0.5;
  }
  // Square Plate: seamless mirror reflection tiling of the physical Chladni square lattice
  vec2 folded = abs(mod(pos * 1.12 + 0.420, 1.680) - 0.840) - 0.420;
  return folded + 0.5;
}

// Smooth 4-texel Hermite UV interpolation (u = f*f*(3 - 2*f)) on uWaveTex.b (E_rms) + exact
// analytic Hermite gradient: zero blockiness and zero upscaled blur on LINEAR or NEAREST FBOs!
vec3 sampleHermiteE(vec2 uv) {
  float gridN = max(64.0, uWaveGridSize);
  vec2 p = clamp(uv, 0.004, 0.996) * gridN - 0.5;
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float inv = 1.0 / gridN;

  float e00 = decodeWaveE(texture(uWaveTex, (i + vec2(0.5, 0.5)) * inv).b);
  float e10 = decodeWaveE(texture(uWaveTex, (i + vec2(1.5, 0.5)) * inv).b);
  float e01 = decodeWaveE(texture(uWaveTex, (i + vec2(0.5, 1.5)) * inv).b);
  float e11 = decodeWaveE(texture(uWaveTex, (i + vec2(1.5, 1.5)) * inv).b);

  float val = mix(mix(e00, e10, u.x), mix(e01, e11, u.x), u.y);
  float gx = mix(e10 - e00, e11 - e01, u.y) * du.x;
  float gy = mix(e01 - e00, e11 - e10, u.x) * du.y;
  return vec3(val, gx, gy);
}

void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;
  float r = length(p);

  // Calm, meditative rotation + slow outward fractal bloom
  float beatSpin = uTime * (0.018 + clamp(uBeatHz, 0.5, 36.0) * 0.0028) * uSpeed;
  float macroDrift = 0.16 * sin(t * 0.009 * PHI + uProgress * TAU) + 0.08 * cos(t * 0.006 * SQRT2);
  float bloomClock = t * 0.026;

  // Gentle Hermite-seeded silk warp from the central standing-wave envelope
  vec2 baseRot = p * rot(beatSpin * 0.45 + macroDrift * 0.30);
  vec3 seedE = sampleHermiteE(foldToWaveDomain(baseRot * 0.88));
  vec2 warp = vec2(-seedE.z, seedE.y) * 0.24;

  vec3 gold = vec3(1.00, 0.86, 0.52);
  vec3 accum = vec3(0.0);
  float folds = max(4.0, floor(uSymmetry + 0.5));

  // 3 clean, slow-blooming octaves with razor-sharp fwidth() anti-aliased iso-contour filaments
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float life = fract(fi / 3.0 + bloomClock);
    float env = sin(life * PI);
    env = env * env;

    float sc = exp2(mix(0.95, -1.35, life));
    float octRot = beatSpin * (1.0 + 0.12 * fi) + macroDrift * (0.55 - 0.08 * fi) + fi * 0.28 * PHI;

    vec2 q = p * rot(octRot) * sc;
    q += warp * (0.048 + 0.020 * uFft);

    vec3 ef = sampleHermiteE(foldToWaveDomain(q));
    float eVal = ef.x;
    vec2 grad = ef.yz;
    float slope = length(grad);
    float eNorm = eVal / (0.28 + eVal);

    // Subtle organic tangent warp feedback
    warp = warp * 0.48 + vec2(-grad.y, grad.x) * 0.22;

    // Screen-space fwidth() anti-aliased iso-contour ridge hairlines (crisp at every zoom & fullscreen DPR!)
    float fw = max(fwidth(eNorm), 0.0022);
    float d1 = abs(eNorm - 0.34);
    float d2 = abs(eNorm - 0.56);
    float ridge1 = 1.0 - smoothstep(0.0, fw * 2.1 + 0.011, d1);
    float ridge2 = 1.0 - smoothstep(0.0, fw * 1.7 + 0.009, d2);

    // Tight high-exponent razor core highlights + narrow luminous aura (deep obsidian between lines!)
    float core1 = pow(clamp(ridge1, 0.0, 1.0), 3.2);
    float core2 = pow(clamp(ridge2, 0.0, 1.0), 3.2);
    float aura1 = exp(-d1 * 28.0) * 0.34;
    float aura2 = exp(-d2 * 30.0) * 0.22;

    // Native-resolution harmonic fine-line crystalline detail modulated by live E_rms
    float qAng = atan(q.y, q.x);
    float harmWave = sin(eNorm * 18.0 + length(q) * 7.5 + 0.45 * cos(qAng * folds));
    float fwH = max(fwidth(harmWave), 0.015);
    float fineDetail = pow(1.0 - smoothstep(0.0, fwH * 1.8 + 0.03, abs(harmWave)), 3.2)
                     * smoothstep(0.08, 0.42, eNorm) * 0.36;

    vec3 pal = samplePalette(
      life * 0.46 + fi * 0.24 + r * 0.30 + eNorm * 0.42 + uProgress * 0.38,
      uHue,
      min(1.0, uSat * 1.08)
    );
    vec3 prismRim = samplePalette(
      life * 0.46 + fi * 0.24 + 0.25 + slope * 1.4,
      uHue,
      1.0
    );

    vec3 filCol = pal * (aura1 + aura2 + fineDetail * 0.85)
                + mix(prismRim, vec3(0.92, 0.98, 1.0), 0.38) * (core1 * 1.15)
                + mix(prismRim, gold, 0.62) * (core2 * 0.95 + fineDetail * 0.55);

    accum += filCol * env;
  }

  // Soft luminous harmonic core at r = 0 (radiant lotus heart, no hard dark pinhole)
  vec3 corePal = samplePalette(r * 0.55 + t * 0.014 + uProgress * 0.32, uHue, uSat);
  float heartInner = exp(-r * r * 20.0) * (0.46 + 0.20 * uBass);
  float heartHalo = exp(-r * 5.8) * 0.16;
  vec3 coreGlow = mix(corePal, gold, 0.44) * heartInner + corePal * heartHalo;

  // Deep obsidian void contrast between crisp filaments
  vec3 bg = vec3(0.006, 0.009, 0.019) + corePal * (0.026 * exp(-r * 2.1));
  vec3 col = bg + accum * (0.95 + 0.32 * uFft) + coreGlow;
  col *= smoothstep(1.65, 0.16, r);

  fragColor = finishAces(col * breath);
}
`,

  // 5. Holographic Aurora (multi-layered 3D silk northern lights curtains)
  aurora: `
void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  vec3 col = vec3(0.008, 0.012, 0.026) * (1.2 - p.y * 0.35);

  vec2 sp = p * 9.5 + vec2(t * 0.015, 0.0);
  vec2 cell = floor(sp);
  float rnd = hash21(cell);
  if (rnd > 0.84) {
    float d = length(fract(sp) - 0.5);
    col += vec3(0.75, 0.86, 1.0) * exp(-d * 28.0) * (0.35 + 0.45 * sin(t * 2.5 + rnd * TAU));
  }

  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float z = 1.0 + fi * 0.42;
    float x = p.x * (1.35 + fi * 0.28);
    float wave =
      0.24 * sin(x * 1.8 + t * (0.18 + fi * 0.03) / PHI + fi * 1.7) +
      0.13 * cos(x * 3.1 - t * 0.14 * SQRT2 + uProgress * TAU) +
      0.06 * sin(x * 5.7 + t * 0.25 + uBass * 1.8);

    float yOffset = -0.22 + fi * 0.12 + wave;
    float dy = p.y - yOffset;
    float curtain = exp(-max(0.0, dy) * (4.2 + fi * 0.4)) * smoothstep(-0.16, 0.02, dy);
    float shimmer = 0.65 + 0.35 * sin(x * 11.0 + t * 0.65 + dy * 5.0 + fi * 2.0);

    vec3 pal = samplePalette(0.15 * fi + x * 0.16 + dy * 0.45 + uProgress * 0.35, uHue, uSat);
    col += pal * curtain * shimmer * (0.34 + 0.18 * uFft) / z;
  }

  fragColor = finishAces(col * breath);
}
`,

  // 6. Volumetric Light Field (3D hypnotic energy torus/tunnel)
  volumetric: `
void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;

  float travel = t * 0.68 + 1.6 * sin(t * 0.011 * PHI);
  vec3 ro = vec3(0.0, 0.0, travel);
  vec3 rd = normalize(vec3(p, 1.32 + 0.12 * sin(uProgress * PI)));
  rd.xy *= rot(t * 0.048 + 0.35 * sin(t * 0.008 * SQRT2 + uProgress * TAU));

  vec3 accum = vec3(0.01, 0.014, 0.024);
  float dist = 0.22;
  float ringScale = 0.78 + 0.12 * sin(uProgress * PI * 2.0) + 0.06 * cos(t * 0.013 * SQRT3);
  float helixTwist = 1.55 + 0.45 * sin(t * 0.009 * PHI + uProgress * PI);

  for (int i = 0; i < 24; i++) {
    vec3 q = ro + rd * dist;
    q.x += sin(q.z * 0.32 + t * 0.017 * PHI) * 0.4 + cos(q.z * 0.19 * SQRT2) * 0.14;
    q.y += cos(q.z * 0.26 - t * 0.013 * EULER) * 0.4 + sin(q.z * 0.17 * SQRT3) * 0.14;

    vec3 cell = q;
    cell.z = mod(cell.z + 1.15, 2.3) - 1.15;
    vec2 tor = vec2(length(cell.xy) - (ringScale + 0.1 * sin(q.z * 0.58 + uBass * 2.0)), cell.z);
    float dTorus = abs(length(tor) - (0.095 + 0.02 * uMid));

    float helixA = abs(length(cell.xy - vec2(cos(q.z * helixTwist), sin(q.z * helixTwist)) * 0.48) - 0.05);
    float helixB = abs(length(cell.xy + vec2(cos(q.z * helixTwist / PHI), sin(q.z * helixTwist / PHI)) * 0.44) - 0.042);
    float d = min(dTorus, min(helixA, helixB));

    float fog = exp(-dist * 0.18);
    float density = exp(-d * 16.0) * (0.12 + 0.08 * uFft) * fog;
    vec3 pal = samplePalette(q.z * 0.09 + dist * 0.04 + uProgress * 0.5, uHue, uSat);
    accum += pal * density;
    dist += max(0.095, d * 0.55);
    if (dist > 12.0) break;
  }

  fragColor = finishAces(accum * 1.15 * breath);
}
`,

  // 7. Ganzfeld Color Wash (soft diffused HSV glow for closed-eye sessions)
  ganzfeld: `
void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;
  float r = length(p);
  float cloud = 0.5 + 0.5 * sin(p.x * 1.6 + t * 0.22) * cos(p.y * 1.4 - t * 0.18);
  vec3 base = hsv2rgb(vec3(uHue, uSat, uVal));
  vec3 warmShift = hsv2rgb(vec3(fract(uHue + 0.03), uSat * 0.85, uVal));
  vec3 col = mix(base, warmShift, cloud * 0.18);
  float diffusion = 0.78 + 0.22 * exp(-r * r * 0.65);
  fragColor = vec4(clamp(col * diffusion * breath * uFade, 0.0, 1.0), 1.0);
}
`,
};

// ============================================================================
// Lazy-Allocated 3D Quantum Field (3D Photon Resonance Chamber — 18,000 Photons)
// Allocated ONLY when Cymatic -> Quantum Field is active; zero GPU cost otherwise.
// ============================================================================

const QUANTUM_PHOTON_COUNT = 18000;

const QUANTUM_CHAMBER_FS_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2  uResolution;
uniform float uTime;
uniform float uProgress;
uniform float uHue;
uniform float uSat;
uniform float uVal;
uniform int   uPalette;
uniform int   uCymaticGeom; // 0 = Sphere Chamber, 1 = Cube Chamber
uniform float uYaw;
uniform float uPitch;
uniform float uBreath;
uniform int   uBreathActive;
uniform float uFft;
uniform float uFade;

const float PI  = 3.14159265359;
const float TAU = 6.28318530718;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 camTransform(vec3 p, float yaw, float pitch) {
  float cy = cos(yaw), sy = sin(yaw);
  p.xz = mat2(cy, -sy, sy, cy) * p.xz;
  float cp = cos(pitch), sp = sin(pitch);
  p.yz = mat2(cp, -sp, sp, cp) * p.yz;
  return p;
}

vec3 projectPoint(vec3 p, float aspect, float breathScale) {
  vec3 v = camTransform(p * breathScale, uYaw, uPitch);
  float zCam = 3.10 - v.z;
  vec2 ndc = (v.xy / max(0.5, zCam)) * 2.28;
  if (aspect >= 1.0) ndc.x /= aspect;
  else ndc.y *= aspect;
  return vec3(ndc, zCam);
}

float wireSegGlow(vec2 ndc, vec3 a, vec3 b, float aspect, float sharpness, float gain) {
  vec2 pa = ndc - a.xy;
  vec2 ba = b.xy - a.xy;
  if (aspect >= 1.0) {
    pa.x *= aspect;
    ba.x *= aspect;
  } else {
    pa.y /= aspect;
    ba.y /= aspect;
  }
  float h = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
  float d = length(pa - ba * h);
  float z = mix(a.z, b.z, h);
  // Strong front-to-back depth contrast so 3D volume reads immediately when orbiting
  float depthFade = clamp((4.15 - z) * 0.52, 0.16, 1.05);
  return (exp(-d * sharpness) * gain + exp(-d * 30.0) * (gain * 0.16)) * depthFade;
}

// Projects a true 3D circle on the unit sphere (planeMode: 0=equator XZ, 1=meridian XY, 2=meridian YZ)
float sphereRingGlow(vec2 ndc, float radius, int planeMode, float aspect, float breathScale) {
  float acc = 0.0;
  const int SEGS = 24;
  vec3 prev;
  for (int i = 0; i <= SEGS; i++) {
    float a = (float(i) / float(SEGS)) * TAU;
    float ca = cos(a) * radius;
    float sa = sin(a) * radius;
    vec3 p3 = (planeMode == 0) ? vec3(ca, 0.0, sa)
            : (planeMode == 1) ? vec3(ca, sa, 0.0)
            : vec3(0.0, ca, sa);
    vec3 cur = projectPoint(p3, aspect, breathScale);
    if (i > 0) {
      acc += wireSegGlow(ndc, prev, cur, aspect, 175.0, 0.125);
    }
    prev = cur;
  }
  return min(0.55, acc);
}

void main() {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  vec2 ndc = (gl_FragCoord.xy / uResolution) * 2.0 - 1.0;
  vec2 p = ndc;
  if (aspect >= 1.0) p.x *= aspect;
  else p.y /= aspect;
  float r = length(p);

  float breathScale = (uBreathActive == 1) ? mix(0.92, 1.08, uBreath) : 1.0;
  float lum = clamp(uVal, 0.35, 1.0);

  // Hue-synced & Auto-Light-Journey-reactive spectral colors
  vec3 primaryTint = hsv2rgb(vec3(fract(uHue), max(0.55, uSat * 0.90), 0.96));
  vec3 compTint    = hsv2rgb(vec3(fract(uHue + 0.14 + 0.04 * sin(uTime * 0.06)), max(0.52, uSat * 0.85), 0.92));
  vec3 goldCore    = vec3(1.00, 0.85, 0.50);

  // Deep obsidian space + soft volumetric core glow pulsing gently with breath & FFT
  float coreInner = exp(-r * r * 14.0) * (0.14 + 0.08 * uFft);
  float coreHalo  = exp(-r * r * 3.1) * (0.075 + 0.035 * uFft);
  vec3 col = vec3(0.004, 0.006, 0.015)
    + mix(primaryTint, goldCore, 0.38) * coreInner
    + mix(primaryTint, compTint, 0.45) * coreHalo;

  if (uCymaticGeom == 0) {
    // Translucent dark-glass spherical containment shell + true 3D rotating meridian & equatorial wireframe
    float rSphere = 0.72 * breathScale;
    float rim = exp(-abs(r - rSphere) * 56.0) * 0.24 + exp(-abs(r - rSphere) * 12.0) * 0.048;
    float glassFill = smoothstep(rSphere + 0.02, rSphere - 0.12, r) * (0.024 + 0.014 * uFft);
    vec3 rimCol = mix(compTint, primaryTint, 0.55);

    float eqGlow = sphereRingGlow(ndc, 0.91, 0, aspect, breathScale);
    float m1Glow = sphereRingGlow(ndc, 0.91, 1, aspect, breathScale);
    float m2Glow = sphereRingGlow(ndc, 0.91, 2, aspect, breathScale);

    col += rimCol * (rim + eqGlow * 1.15)
      + mix(primaryTint, vec3(0.85, 0.95, 1.0), 0.35) * ((m1Glow + m2Glow) * 0.72)
      + mix(vec3(0.06, 0.14, 0.28), primaryTint * 0.28, 0.45) * glassFill;
  } else {
    // Crisp 3D translucent cavity wireframe cube + subtle internal axis crosshairs
    float s = 0.85;
    vec3 c000 = projectPoint(vec3(-s, -s, -s), aspect, breathScale);
    vec3 c100 = projectPoint(vec3( s, -s, -s), aspect, breathScale);
    vec3 c010 = projectPoint(vec3(-s,  s, -s), aspect, breathScale);
    vec3 c110 = projectPoint(vec3( s,  s, -s), aspect, breathScale);
    vec3 c001 = projectPoint(vec3(-s, -s,  s), aspect, breathScale);
    vec3 c101 = projectPoint(vec3( s, -s,  s), aspect, breathScale);
    vec3 c011 = projectPoint(vec3(-s,  s,  s), aspect, breathScale);
    vec3 c111 = projectPoint(vec3( s,  s,  s), aspect, breathScale);

    float wire = 0.0;
    wire += wireSegGlow(ndc, c000, c100, aspect, 155.0, 0.26) + wireSegGlow(ndc, c010, c110, aspect, 155.0, 0.26);
    wire += wireSegGlow(ndc, c001, c101, aspect, 155.0, 0.26) + wireSegGlow(ndc, c011, c111, aspect, 155.0, 0.26);
    wire += wireSegGlow(ndc, c000, c010, aspect, 155.0, 0.26) + wireSegGlow(ndc, c100, c110, aspect, 155.0, 0.26);
    wire += wireSegGlow(ndc, c001, c011, aspect, 155.0, 0.26) + wireSegGlow(ndc, c101, c111, aspect, 155.0, 0.26);
    wire += wireSegGlow(ndc, c000, c001, aspect, 155.0, 0.26) + wireSegGlow(ndc, c100, c101, aspect, 155.0, 0.26);
    wire += wireSegGlow(ndc, c010, c011, aspect, 155.0, 0.26) + wireSegGlow(ndc, c110, c111, aspect, 155.0, 0.26);

    // Delicate inner cavity axis filaments
    vec3 axN = projectPoint(vec3(-s, 0.0, 0.0), aspect, breathScale);
    vec3 axP = projectPoint(vec3( s, 0.0, 0.0), aspect, breathScale);
    vec3 ayN = projectPoint(vec3(0.0, -s, 0.0), aspect, breathScale);
    vec3 ayP = projectPoint(vec3(0.0,  s, 0.0), aspect, breathScale);
    vec3 azN = projectPoint(vec3(0.0, 0.0, -s), aspect, breathScale);
    vec3 azP = projectPoint(vec3(0.0, 0.0,  s), aspect, breathScale);
    float axes = wireSegGlow(ndc, axN, axP, aspect, 210.0, 0.09)
               + wireSegGlow(ndc, ayN, ayP, aspect, 210.0, 0.09)
               + wireSegGlow(ndc, azN, azP, aspect, 210.0, 0.09);

    vec3 wireCol = mix(compTint, primaryTint, 0.55);
    col += wireCol * wire + mix(primaryTint, goldCore, 0.4) * axes;
  }

  fragColor = vec4(clamp(col * lum * uFade, 0.0, 1.0), 1.0);
}
`;

const QUANTUM_POINTS_VS_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aSeed; // xyz in [-1, 1], w = normalized photon id in [0, 1]

uniform vec2  uResolution;
uniform float uTime;
uniform float uProgress;
uniform float uHue;
uniform float uSat;
uniform float uVal;
uniform int   uPalette;
uniform int   uCymaticGeom; // 0 = Sphere Chamber, 1 = Cube Chamber
uniform float uScale;       // 0.5..6.0 Plate Scale / Zoom
uniform float uYaw;
uniform float uPitch;
uniform float uBreath;
uniform int   uBreathActive;
uniform float uBeatHz;
uniform float uSpeed;
uniform float uFft;
uniform float uMusicRipple;
uniform float uFade;
uniform float uToneHz[4];
uniform float uToneAmp[4];
uniform int   uToneCount;

out vec3  vColor;
out float vAlpha;

const float PI  = 3.14159265359;
const float TAU = 6.28318530718;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// Exact integer-blended azimuthal symmetry (zero seam at phi = +/-PI, crisp readable radial lobes)
float smoothAzim3D(float phi, float order, float phaseShift) {
  float mLo = max(2.0, floor(order));
  float mHi = mLo + 1.0;
  float frac = smoothstep(0.22, 0.78, fract(order));
  return mix(cos(mLo * phi + phaseShift), cos(mHi * phi + phaseShift), frac);
}

// Evaluates high-contrast 3D spherical/cubic harmonic standing-wave eigenstates Psi(x,y,z)
float evalStandingField(vec3 p, out float phaseMix) {
  float sumPsi = 0.0;
  float sumW = 0.0;
  float sumPhase = 0.0;

  float t = uTime * uSpeed;
  float beatMod = clamp(uBeatHz, 0.5, 36.0) * 0.022;
  float logSpan = log2(963.0) - log2(100.0);
  float scaleShift = log2(max(0.5, uScale)) * 0.42;

  float r = length(p);
  float invR = 1.0 / max(1e-4, r);
  float cosT = clamp(p.y * invR, -1.0, 1.0);
  float theta = acos(cosT);
  float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  float phi = atan(p.z, p.x);

  for (int k = 0; k < 4; k++) {
    if (k >= uToneCount) break;
    float w = uToneAmp[k];
    if (w <= 0.005) continue;

    float hz = max(60.0, uToneHz[k]);
    float fNorm = clamp((log2(hz) - log2(100.0)) / logSpan + scaleShift, -0.25, 1.90);
    float fClamped = clamp(fNorm, 0.0, 1.85);

    float fk = float(k);
    float phaseK = t * (0.20 + 0.11 * fk + beatMod) + fk * 1.47;
    float psiK = 0.0;

    if (uCymaticGeom == 0) {
      // Crisp 3D Spherical Harmonic Nodal Shells: concentric radial standing shells + distinct symmetry lobes
      float kr = mix(2.0, 5.2, fClamped);
      float lOrder = mix(2.0, 7.0, fClamped);
      float mOrder = mix(3.0, 8.0, fClamped);

      float radialShell = cos(kr * r * PI + 0.16 * sin(phaseK * 0.45));
      float zonal = cos(floor(lOrder + 0.5) * theta);
      float azim = smoothAzim3D(phi, mOrder, phaseK * 0.24 * (mod(fk, 2.0) < 0.5 ? 1.0 : -1.0));
      float lobe = sinT * cos(max(1.0, floor(lOrder * 0.5 + 0.5)) * theta) * azim;
      psiK = radialShell * (0.38 + 0.44 * lobe + 0.28 * zonal) + 0.24 * sin(kr * r * PI) * lobe;
    } else {
      // Crisp 3D Cubic Cavity Standing-Wave Lattices: exact integer-blended harmonic nodal sheets
      float nx = floor(mix(2.0, 5.5, fClamped) + 0.5);
      float ny = floor(mix(2.0, 6.0, fClamped) + 0.5);
      float nz = floor(mix(1.0, 4.5, fClamped) + 0.5);

      float cA = cos(nx * PI * p.x) * cos(ny * PI * p.y) * cos(nz * PI * p.z);
      float cB = cos(ny * PI * p.x) * cos(nz * PI * p.y) * cos(nx * PI * p.z);
      float cC = cos(nz * PI * p.x) * cos(nx * PI * p.y) * cos(ny * PI * p.z);
      psiK = cA + 0.72 * cB * cos(phaseK * 0.32) - 0.55 * cC * sin(phaseK * 0.26);
    }

    float superMod = (uToneCount > 1) ? (0.74 + 0.26 * cos(phaseK * 0.55)) : 1.0;
    sumPsi += w * superMod * psiK;
    sumPhase += w * (0.5 + 0.5 * psiK);
    sumW += w;
  }

  float invW = 1.0 / max(0.001, sumW);
  phaseMix = sumPhase * invW;
  return sumPsi * invW;
}

vec3 camTransform(vec3 p, float yaw, float pitch) {
  float cy = cos(yaw), sy = sin(yaw);
  p.xz = mat2(cy, -sy, sy, cy) * p.xz;
  float cp = cos(pitch), sp = sin(pitch);
  p.yz = mat2(cp, -sp, sp, cp) * p.yz;
  return p;
}

void main() {
  float id = aSeed.w;
  float t = uTime * uSpeed;
  float logSpan = log2(963.0) - log2(100.0);
  float primaryHz = max(60.0, uToneHz[0]);
  float fNorm0 = clamp((log2(primaryHz) - log2(100.0)) / logSpan + log2(max(0.5, uScale)) * 0.42, 0.0, 1.85);

  bool isFilament = (id > 0.88);
  vec3 p;
  float phaseMix = 0.5;
  float nodalLock = 1.0;

  if (isFilament) {
    // Dedicated 12% luminous 3D meridian / orbital harmonic energy filaments for effortless 3D readability
    float u = (id - 0.88) / 0.12;
    if (uCymaticGeom == 0) {
      float ringIdx = floor(u * 6.0);
      float s = fract(u * 6.0) * TAU + t * (0.14 + 0.03 * ringIdx);
      float lobes = floor(mix(3.0, 8.0, fNorm0) + 0.5);
      float shellR = mix(0.42, 0.86, mod(ringIdx, 3.0) / 2.0);
      float waveR = shellR * (1.0 + 0.085 * cos(lobes * s + t * 0.45));
      if (ringIdx < 3.0) {
        // Horizontal latitude harmonic rings
        float lat = (ringIdx - 1.0) * 0.58;
        p = vec3(cos(s) * cos(lat), sin(lat), sin(s) * cos(lat)) * waveR;
      } else {
        // Tilted meridian orbital filaments
        float tilt = (ringIdx - 3.0) * (PI / 3.0) + t * 0.06;
        vec3 base = vec3(cos(s), sin(s), 0.0) * waveR;
        float ct = cos(tilt), st = sin(tilt);
        p = vec3(base.x * ct - base.z * st, base.y, base.x * st + base.z * ct);
      }
      phaseMix = 0.5 + 0.5 * sin(lobes * s);
    } else {
      // Cube cavity luminous standing-wave harmonic ribbon filaments
      float idx = floor(u * 6.0);
      float s = fract(u * 6.0) * 2.0 - 1.0;
      float nFreq = floor(mix(2.0, 5.0, fNorm0) + 0.5);
      float amp = 0.22 * cos(nFreq * PI * s + t * 0.4);
      float edge = 0.82;
      if (idx < 2.0) p = vec3(s * edge, amp * (idx < 1.0 ? 1.0 : -1.0), (idx < 1.0 ? 0.36 : -0.36));
      else if (idx < 4.0) p = vec3((idx < 3.0 ? 0.36 : -0.36), s * edge, amp * (idx < 3.0 ? 1.0 : -1.0));
      else p = vec3(amp * (idx < 5.0 ? 1.0 : -1.0), (idx < 5.0 ? 0.36 : -0.36), s * edge);
      phaseMix = 0.5 + 0.5 * cos(nFreq * PI * s);
    }
    nodalLock = 0.94;
  } else {
    // 88% volumetric photons projected sharply onto 3D spherical/cubic harmonic nodal shells (Psi = 0)
    if (uCymaticGeom == 0) {
      vec3 dir = normalize(aSeed.xyz + vec3(1e-4, -1e-4, 1e-4));
      float rad = pow(fract(id * 11.73 + length(aSeed.xyz) * 0.41), 0.38) * 0.88;
      p = dir * rad;
    } else {
      p = aSeed.xyz * 0.82;
    }

    float driftA = t * 0.075 + id * TAU;
    p += 0.024 * vec3(sin(driftA), cos(driftA * 0.77 + 1.1), sin(driftA * 0.61 - 0.8));

    // 6-step tetrahedral Newton relaxation -> crisp, sculptural, unmistakable 3D nodal shells
    float dummyPhase = 0.0;
    const float eps = 0.015;
    const vec3 e1 = vec3( 1.0, -1.0, -1.0);
    const vec3 e2 = vec3(-1.0, -1.0,  1.0);
    const vec3 e3 = vec3(-1.0,  1.0, -1.0);
    const vec3 e4 = vec3( 1.0,  1.0,  1.0);

    for (int i = 0; i < 6; i++) {
      float f0 = evalStandingField(p, phaseMix);
      vec3 grad = (
        e1 * evalStandingField(p + e1 * eps, dummyPhase) +
        e2 * evalStandingField(p + e2 * eps, dummyPhase) +
        e3 * evalStandingField(p + e3 * eps, dummyPhase) +
        e4 * evalStandingField(p + e4 * eps, dummyPhase)
      ) / (4.0 * eps);
      float g2 = dot(grad, grad) + 0.055;
      vec3 stepVec = clamp((f0 * grad) / g2, vec3(-0.16), vec3(0.16));
      p -= stepVec * 0.78;
    }

    if (uCymaticGeom == 0) {
      float rNow = length(p);
      if (rNow > 0.89) {
        p *= 0.89 / (0.89 + (rNow - 0.89) * 2.4);
      }
    } else {
      p = clamp(p, vec3(-0.83), vec3(0.83));
    }

    float resid = abs(evalStandingField(p, phaseMix));
    nodalLock = pow(exp(-resid * 6.5), 1.35);
  }

  float rFinal = length(p);
  float breathScale = (uBreathActive == 1) ? mix(0.92, 1.08, uBreath) : 1.0;
  float musicWave = 1.0 + uMusicRipple * 0.13 * sin(rFinal * 8.5 - t * 3.6 + id * 2.0);
  vec3 pWorld = p * breathScale * musicWave;

  // Perspective 3D projection matching the chamber containment backdrop
  vec3 v = camTransform(pWorld, uYaw, uPitch);
  float zCam = 3.10 - v.z;
  float aspect = uResolution.x / max(1.0, uResolution.y);
  vec2 ndc = (v.xy / max(0.5, zCam)) * 2.28;
  if (aspect >= 1.0) ndc.x /= aspect;
  else ndc.y *= aspect;

  gl_Position = vec4(ndc, clamp((zCam - 1.5) / 3.5, -0.95, 0.95), 1.0);

  // Strong near/far depth-based point size attenuation & near/far brightness contrast
  float nearFactor = clamp((4.15 - zCam) / 2.10, 0.0, 1.0); // 0 = far back, 1 = crisp foreground
  float depthSize = mix(0.46, 1.72, pow(nearFactor, 1.15));
  float pxScale = clamp(uResolution.y / 620.0, 0.72, 2.0);
  float basePt = isFilament ? (2.2 + 1.2 * uFft) : (1.9 + 3.4 * nodalLock + 1.1 * uFft);
  gl_PointSize = clamp(basePt * depthSize * pxScale, 1.25, 11.0);

  // Frequency-reactive spectral gradients responding vividly to BOTH manual Visual Hue & Auto Light Journey
  float lum = clamp(uVal, 0.35, 1.0);
  float hueSpan = 0.18 + 0.08 * fNorm0;
  vec3 hueA = hsv2rgb(vec3(fract(uHue - hueSpan * 0.45), max(0.62, uSat), 0.98));
  vec3 hueB = hsv2rgb(vec3(fract(uHue + hueSpan * 0.55 + rFinal * 0.12), max(0.58, uSat), 0.98));
  vec3 gold = vec3(1.00, 0.87, 0.52);

  vec3 baseSpec = mix(hueA, hueB, smoothstep(0.10, 0.90, rFinal * 0.65 + phaseMix * 0.45));
  if (uPalette == 1) {
    baseSpec = hsv2rgb(vec3(fract(uHue + rFinal * 0.45 + phaseMix * 0.35 + uProgress * 0.4), 0.88, 0.98));
  } else if (uPalette == 2) {
    baseSpec = mix(vec3(0.06, 0.84, 0.68), gold, rFinal * 0.65);
  } else if (uPalette == 3) {
    baseSpec = mix(vec3(0.54, 0.24, 1.0), vec3(0.94, 0.34, 0.84), phaseMix);
  } else if (uPalette == 4) {
    baseSpec = mix(vec3(0.98, 0.48, 0.14), gold, rFinal * 0.6 + phaseMix * 0.4);
  }

  // Far-side atmospheric cool dimming + foreground warm crystalline brilliance
  vec3 depthTint = mix(baseSpec * vec3(0.55, 0.65, 0.92), baseSpec * 1.18, nearFactor);
  float coreGold = pow(nodalLock, 2.0) * (isFilament ? 0.58 : (0.40 + 0.55 * exp(-rFinal * 1.35)));
  vColor = mix(depthTint, gold, clamp(coreGold, 0.0, 0.78)) * (0.88 + 0.34 * uFft) * lum;

  float depthAlpha = mix(0.14, 1.0, pow(nearFactor, 1.25));
  float shimmer = 0.84 + 0.16 * sin(t * 2.8 + id * 97.3);
  float baseAlpha = isFilament ? 0.36 : (0.04 + 0.34 * nodalLock);
  vAlpha = baseAlpha * depthAlpha * shimmer * lum * uFade;
}
`;

const QUANTUM_POINTS_FS_SRC = `#version 300 es
precision highp float;

in vec3  vColor;
in float vAlpha;
out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d2 = dot(c, c);
  if (d2 > 0.25) discard;

  // Soft radial Gaussian photon sprite (crisp glowing pinpoint + silky halo)
  float core = exp(-d2 * 28.0);
  float halo = exp(-d2 * 8.5) * 0.44;
  float glow = core + halo;
  fragColor = vec4(vColor * glow, clamp(vAlpha * glow, 0.0, 1.0));
}
`;

const UNIFORM_NAMES = [
  'uResolution',
  'uTime',
  'uProgress',
  'uPhase',
  'uModHz',
  'uCarrierHz',
  'uHue',
  'uSat',
  'uVal',
  'uPulseAmp',
  'uFft',
  'uBass',
  'uMid',
  'uTreble',
  'uBreath',
  'uBreathActive',
  'uSymmetry',
  'uSpeed',
  'uPalette',
  'uFade',
  'uToneHz',
  'uToneAmp',
  'uToneCount',
  'uBeatHz',
  'uCymaticOverlay',
  'uCymaticMedium',
  'uCymaticGeom',
  'uPlateFinish',
  'uCymaticScale',
  'uMusicRipple',
  'uPrevModes',
  'uNextModes',
  'uMorphT',
  'uMorphAgitation',
  'uResonanceSharpness',
  'uSimIsFloat',
  'uWaveGridSize',
  'uWaveTex',
  'uSandTex',
] as const;

interface PingPongFbo {
  textures: [WebGLTexture, WebGLTexture];
  fbos: [WebGLFramebuffer, WebGLFramebuffer];
  readIdx: 0 | 1;
}

interface WaveSimResources {
  isFloat: boolean;
  gridSize: number;
  waveFbo: PingPongFbo;
  waveProgram: WebGLProgram;
  waveUniforms: Record<string, WebGLUniformLocation | null>;
  lastGeom: CymaticGeometry;
  waveWarmedUp: boolean;
}

interface SandParticleResources {
  vaos: [WebGLVertexArrayObject, WebGLVertexArrayObject];
  vbos: [WebGLBuffer, WebGLBuffer];
  readIdx: 0 | 1;
  count: number;
  updateProgram: WebGLProgram;
  updateUniforms: Record<string, WebGLUniformLocation | null>;
  renderProgram: WebGLProgram;
  renderUniforms: Record<string, WebGLUniformLocation | null>;
  lastGeom: CymaticGeometry;
  initialized: boolean;
  recycleCursor: number;
}

interface QuantumFieldResources {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  pointCount: number;
  pointsProgram: WebGLProgram;
  pointsUniforms: Record<string, WebGLUniformLocation | null>;
  chamberProgram: WebGLProgram;
  chamberUniforms: Record<string, WebGLUniformLocation | null>;
}

interface CachedProgram {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function paletteToIndex(palette: VisualPaletteId): number {
  switch (palette) {
    case 'sync':
      return 0;
    case 'prism':
      return 1;
    case 'emerald-gold':
      return 2;
    case 'cosmic-violet':
      return 3;
    case 'solar-amber':
      return 4;
  }
}

function flowSpeedToScalar(speed: VisualFlowSpeed): number {
  switch (speed) {
    case 'slow':
      return 0.55;
    case 'medium':
      return 1.0;
    case 'deep':
      return 1.55;
  }
}

// ============================================================================
// Wave B (v2.2): Dual-FBO Optical Cross-Dissolve & Quarter-Res Velvet Bloom
// ============================================================================

interface SingleFbo {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
}

interface PostFxResources {
  sceneA: SingleFbo;
  sceneB: SingleFbo;
  bloomA: SingleFbo;
  bloomB: SingleFbo;
  bloomHProgram: WebGLProgram;
  bloomHUniforms: Record<string, WebGLUniformLocation | null>;
  bloomVProgram: WebGLProgram;
  bloomVUniforms: Record<string, WebGLUniformLocation | null>;
  compositeProgram: WebGLProgram;
  compositeUniforms: Record<string, WebGLUniformLocation | null>;
}

const POST_BLOOM_H_FS_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneA;
uniform sampler2D uSceneB;
uniform float uDissolve;
uniform int   uIsDissolving;
uniform vec2  uTexel;

vec3 sampleHighlight(vec2 uv) {
  vec3 c = (uIsDissolving == 1)
    ? mix(texture(uSceneA, uv).rgb, texture(uSceneB, uv).rgb, uDissolve)
    : texture(uSceneB, uv).rgb;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float mask = smoothstep(0.42, 0.94, luma);
  return c * mask;
}

void main() {
  vec3 sum = sampleHighlight(vUv) * 0.28;
  sum += (sampleHighlight(vUv + vec2(uTexel.x * 1.4, 0.0)) + sampleHighlight(vUv - vec2(uTexel.x * 1.4, 0.0))) * 0.23;
  sum += (sampleHighlight(vUv + vec2(uTexel.x * 3.2, 0.0)) + sampleHighlight(vUv - vec2(uTexel.x * 3.2, 0.0))) * 0.13;
  fragColor = vec4(sum, 1.0);
}
`;

const POST_BLOOM_V_FS_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uBloomTex;
uniform vec2 uTexel;

void main() {
  vec3 sum = texture(uBloomTex, vUv).rgb * 0.28;
  sum += (texture(uBloomTex, vUv + vec2(0.0, uTexel.y * 1.4)).rgb + texture(uBloomTex, vUv - vec2(0.0, uTexel.y * 1.4)).rgb) * 0.23;
  sum += (texture(uBloomTex, vUv + vec2(0.0, uTexel.y * 3.2)).rgb + texture(uBloomTex, vUv - vec2(0.0, uTexel.y * 3.2)).rgb) * 0.13;
  fragColor = vec4(sum, 1.0);
}
`;

const POST_COMPOSITE_FS_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneA;
uniform sampler2D uSceneB;
uniform sampler2D uBloomTex;
uniform float uDissolve;
uniform int   uIsDissolving;
uniform float uBloomStrength;

void main() {
  vec3 base = (uIsDissolving == 1)
    ? mix(texture(uSceneA, vUv).rgb, texture(uSceneB, vUv).rgb, uDissolve)
    : texture(uSceneB, vUv).rgb;
  vec3 bloom = texture(uBloomTex, vUv).rgb;
  // Soft screen-like velvet bloom that preserves deep obsidian shadows without blowing out highlights
  vec3 combined = base + bloom * uBloomStrength * (1.0 - base * 0.35);
  fragColor = vec4(clamp(combined, 0.0, 1.0), 1.0);
}
`;

/**
 * Resolve which lightweight cached shader program to draw and its optical cross-dissolve duration.
 * Dual-FBO cross-dissolve handles Auto-Morph, Sacred Cycle, and manual mode switches smoothly with zero dip to black.
 */
function resolveActiveProgram(
  state: VisualRenderState,
  shaderTime: number
): { key: ShaderKey | 'dark'; fade: number; dissolveSec: number } {
  if (state.mode === 'dark') return { key: 'dark', fade: 1.0, dissolveSec: 0.75 };
  if (state.mode === 'ganzfeld') return { key: 'ganzfeld', fade: 1.0, dissolveSec: 1.1 };

  if (state.autoMorph) {
    const segDurationSec = 36.0;
    const total = shaderTime / segDurationSec + state.progress01 * 2.0;
    const idx = Math.floor(total) % AUTO_MORPH_WORLDS.length;
    const world = AUTO_MORPH_WORLDS[idx];
    const resolved =
      world === 'cymatic'
        ? state.cymaticMedium === 'fractal'
          ? 'cymatic-fractal'
          : state.cymaticMedium === 'quantum'
            ? 'quantum-field'
            : 'cymatic'
        : world;
    return { key: resolved, fade: 1.0, dissolveSec: 2.4 };
  }

  if (state.mode === 'sacred') {
    if (state.sacredForm === 'flower') return { key: 'sacred-flower', fade: 1.0, dissolveSec: 1.05 };
    if (state.sacredForm === 'merkaba') return { key: 'sacred-merkaba', fade: 1.0, dissolveSec: 1.05 };
    if (state.sacredForm === 'tree') return { key: 'sacred-tree', fade: 1.0, dissolveSec: 1.05 };

    // Cycle All: Dual-FBO optical cross-dissolve between Flower of Life -> Spinning Merkaba -> Tree of Life
    const segDurationSec = 28.0;
    const total = shaderTime / segDurationSec + state.progress01 * 1.5;
    const idx = Math.floor(total) % SACRED_CYCLE_FORMS.length;
    return { key: SACRED_CYCLE_FORMS[idx], fade: 1.0, dissolveSec: 2.2 };
  }

  if (state.mode === 'cymatic') {
    const key: ShaderKey =
      state.cymaticMedium === 'fractal'
        ? 'cymatic-fractal'
        : state.cymaticMedium === 'quantum'
          ? 'quantum-field'
          : 'cymatic';
    return { key, fade: 1.0, dissolveSec: 1.0 };
  }

  return { key: state.mode as ShaderKey, fade: 1.0, dissolveSec: 1.05 };
}

export class HolographicVisualEngine {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private vertexShader: WebGLShader | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private programCache = new Map<ShaderKey, CachedProgram>();
  private waveSim: WaveSimResources | null = null;
  private sandParticles: SandParticleResources | null = null;
  private quantumField: QuantumFieldResources | null = null;
  private postFx: PostFxResources | null = null;
  private dissolveTracker = new VisualCrossDissolveTracker<ShaderKey | 'dark'>(1.1);
  private tonePhases: [number, number, number, number] = [0, 0, 0, 0];
  private lastToneSig = '';
  private lastCymaticScale = 1.0;
  private smoothedMusicDrive = 0;
  private freqSweepAgitation = 0;
  private lastScatterNonce = 0;
  private chladniMorpher = new ChladniModeMorpher();
  private adaptiveBloom: AdaptiveBloomState = createAdaptiveBloomState();
  private contextLost = false;
  private renderPaused = false;
  private hiddenAutoPaused = false;

  private rafId: number | null = null;
  private lastRafMs = 0;
  private estimatedDisplayHz = 60;
  private aliasingGuardActive = false;
  private reducedMotion = false;
  private reducedMotionMql: MediaQueryList | null = null;
  private stateProvider: () => VisualRenderState;
  private onDiagnostics?: (diag: VisualEngineDiagnostics) => void;
  private lastDiagEmitMs = 0;

  constructor(
    canvas: HTMLCanvasElement,
    stateProvider: () => VisualRenderState,
    onDiagnostics?: (diag: VisualEngineDiagnostics) => void
  ) {
    this.canvas = canvas;
    this.stateProvider = stateProvider;
    this.onDiagnostics = onDiagnostics;

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.reducedMotionMql.matches;
      this.reducedMotionMql.addEventListener?.('change', this.handleReducedMotionChange);
    }

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.initRenderer();
  }

  private handleReducedMotionChange = (e: MediaQueryListEvent) => {
    this.reducedMotion = e.matches;
  };

  private handleVisibilityChange = () => {
    if (document.hidden) {
      if (!this.renderPaused) {
        this.hiddenAutoPaused = true;
        this.setPaused(true);
      }
    } else if (this.hiddenAutoPaused) {
      this.hiddenAutoPaused = false;
      this.setPaused(false);
    } else if (!this.contextLost && !this.renderPaused) {
      this.startLoop();
    }
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.stopLoop();
    this.programCache.clear();
    this.waveSim = null;
    this.sandParticles = null;
    this.quantumField = null;
    this.postFx = null;
    this.dissolveTracker.reset();
    this.vertexShader = null;
    this.vao = null;
    this.emitDiagnostics(true);
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    this.initRenderer();
    this.emitDiagnostics(true);
    if (!document.hidden) {
      this.startLoop();
    }
  };

  private initRenderer(): void {
    this.programCache.clear();
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!gl || gl.isContextLost()) {
      this.gl = null;
      this.ctx2d = this.canvas.getContext('2d');
      return;
    }

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    if (!vs) {
      this.gl = null;
      this.ctx2d = this.canvas.getContext('2d');
      return;
    }

    this.gl = gl;
    this.vertexShader = vs;
    this.vao = gl.createVertexArray();
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private createPingPongFbo(
    gl: WebGL2RenderingContext,
    size: number,
    useFloat: boolean,
    linearFilter: boolean
  ): PingPongFbo | null {
    const textures: WebGLTexture[] = [];
    const fbos: WebGLFramebuffer[] = [];
    const internalFormat = useFloat ? gl.RGBA16F : gl.RGBA8;
    const type = useFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    const filter = linearFilter ? gl.LINEAR : gl.NEAREST;

    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture();
      const fbo = gl.createFramebuffer();
      if (!tex || !fbo) {
        if (tex) gl.deleteTexture(tex);
        if (fbo) gl.deleteFramebuffer(fbo);
        return null;
      }

      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, size, size, 0, gl.RGBA, type, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

      textures.push(tex);
      fbos.push(fbo);

      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        textures.forEach((t) => gl.deleteTexture(t));
        fbos.forEach((f) => gl.deleteFramebuffer(f));
        return null;
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return {
      textures: [textures[0], textures[1]],
      fbos: [fbos[0], fbos[1]],
      readIdx: 0,
    };
  }

  private linkSimpleProgram(
    gl: WebGL2RenderingContext,
    fsSrc: string,
    uniformNames: readonly string[]
  ): { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } | null {
    if (!this.vertexShader) return null;
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!fs) return null;
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of uniformNames) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  /** Lazily allocate ping-pong Wave PDE FBO (384x384 on desktop >= 768px, 256x256 on mobile). */
  private ensureWaveSim(geom: CymaticGeometry): WaveSimResources | null {
    if (this.waveSim) return this.waveSim;
    if (!this.gl || !this.vertexShader || this.gl.isContextLost()) return null;

    const gl = this.gl;
    const gridSize = typeof window !== 'undefined' && window.innerWidth >= 768 ? 384 : WAVE_GRID_SIZE;
    const hasFloatExt = Boolean(
      gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
    );
    const hasHalfLinear = Boolean(gl.getExtension('OES_texture_half_float_linear'));

    let isFloat = false;
    let waveFbo: PingPongFbo | null = null;

    if (hasFloatExt) {
      waveFbo = this.createPingPongFbo(gl, gridSize, true, hasHalfLinear);
      if (waveFbo) {
        isFloat = true;
      }
    }

    if (!waveFbo) {
      waveFbo = this.createPingPongFbo(gl, gridSize, false, true);
      isFloat = false;
    }

    if (!waveFbo) return null;

    const waveLinked = this.linkSimpleProgram(gl, WAVE_SIM_FS_SRC, [
      'uPrevState',
      'uTexel',
      'uIsFloat',
      'uGeom',
      'uDamping',
      'uDriveCenter',
      'uDriveRim',
      'uDriveRing2',
      'uDriveSym',
      'uDriveSym2',
      'uC2',
      'uClear',
      'uTouchUv',
      'uTouchStrength',
    ]);

    if (!waveLinked) {
      this.deletePingPongFbo(gl, waveFbo);
      return null;
    }

    this.waveSim = {
      isFloat,
      gridSize,
      waveFbo,
      waveProgram: waveLinked.program,
      waveUniforms: waveLinked.uniforms,
      lastGeom: geom,
      waveWarmedUp: false,
    };
    return this.waveSim;
  }

  private deletePingPongFbo(gl: WebGL2RenderingContext, pp: PingPongFbo | null): void {
    if (!pp) return;
    pp.textures.forEach((t) => gl.deleteTexture(t));
    pp.fbos.forEach((f) => gl.deleteFramebuffer(f));
  }

  private disposeWaveSim(): void {
    if (!this.waveSim || !this.gl) {
      this.waveSim = null;
      return;
    }
    const gl = this.gl;
    this.deletePingPongFbo(gl, this.waveSim.waveFbo);
    gl.deleteProgram(this.waveSim.waveProgram);
    this.waveSim = null;
  }

  /** Lazily allocate 20,000-grain Transform-Feedback Chladni Sand buffers & shaders ONLY in Sand mode. */
  private ensureSandParticles(geom: CymaticGeometry): SandParticleResources | null {
    if (this.sandParticles) return this.sandParticles;
    if (!this.gl || this.gl.isContextLost()) return null;

    const gl = this.gl;

    // 1. Link Transform-Feedback update program
    const updVs = this.compileShader(gl, gl.VERTEX_SHADER, SAND_PARTICLE_UPDATE_VS_SRC);
    const updFs = this.compileShader(gl, gl.FRAGMENT_SHADER, SAND_PARTICLE_DISCARD_FS_SRC);
    if (!updVs || !updFs) {
      if (updVs) gl.deleteShader(updVs);
      if (updFs) gl.deleteShader(updFs);
      return null;
    }
    const updateProgram = gl.createProgram();
    if (!updateProgram) {
      gl.deleteShader(updVs);
      gl.deleteShader(updFs);
      return null;
    }
    gl.attachShader(updateProgram, updVs);
    gl.attachShader(updateProgram, updFs);
    gl.transformFeedbackVaryings(updateProgram, ['vOutGrain'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(updateProgram);
    gl.deleteShader(updVs);
    gl.deleteShader(updFs);
    if (!gl.getProgramParameter(updateProgram, gl.LINK_STATUS)) {
      gl.deleteProgram(updateProgram);
      return null;
    }

    const updateUniformNames = [
      'uGeom',
      'uTime',
      'uSpeed',
      'uBeatHz',
      'uMusicRipple',
      'uPrevModes',
      'uNextModes',
      'uMorphT',
      'uMorphAgitation',
      'uResonanceSharpness',
      'uScatter',
      'uAgitation',
      'uSeed',
      'uTouchPos',
      'uTouchVel',
      'uTouchForce',
    ] as const;
    const updateUniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of updateUniformNames) {
      updateUniforms[name] = gl.getUniformLocation(updateProgram, name);
    }

    // 2. Link native-resolution fine-grain point-sprite render program
    const renVs = this.compileShader(gl, gl.VERTEX_SHADER, SAND_PARTICLE_RENDER_VS_SRC);
    const renFs = this.compileShader(gl, gl.FRAGMENT_SHADER, SAND_PARTICLE_RENDER_FS_SRC);
    if (!renVs || !renFs) {
      if (renVs) gl.deleteShader(renVs);
      if (renFs) gl.deleteShader(renFs);
      gl.deleteProgram(updateProgram);
      return null;
    }
    const renderProgram = gl.createProgram();
    if (!renderProgram) {
      gl.deleteShader(renVs);
      gl.deleteShader(renFs);
      gl.deleteProgram(updateProgram);
      return null;
    }
    gl.attachShader(renderProgram, renVs);
    gl.attachShader(renderProgram, renFs);
    gl.linkProgram(renderProgram);
    gl.deleteShader(renVs);
    gl.deleteShader(renFs);
    if (!gl.getProgramParameter(renderProgram, gl.LINK_STATUS)) {
      gl.deleteProgram(renderProgram);
      gl.deleteProgram(updateProgram);
      return null;
    }

    const renderUniformNames = [
      'uResolution',
      'uTime',
      'uHue',
      'uSat',
      'uBreath',
      'uBreathActive',
      'uFft',
      'uFade',
      'uPlateFinish',
    ] as const;
    const renderUniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of renderUniformNames) {
      renderUniforms[name] = gl.getUniformLocation(renderProgram, name);
    }

    // 3. Seed 20,000 grains uniformly across initial Circle or Square plate with low-discrepancy ids
    const initialData = new Float32Array(SAND_GRAIN_COUNT * 4);
    const phi1 = 0.7548776662466927;
    const phi2 = 0.5698402909980532;
    for (let i = 0; i < SAND_GRAIN_COUNT; i++) {
      const u = (0.5 + phi1 * (i + 1)) % 1.0;
      const v = (0.5 + phi2 * (i + 1)) % 1.0;
      let px: number;
      let py: number;
      if (geom !== 'square') {
        const r = Math.sqrt(u) * 0.440;
        const ang = v * Math.PI * 2;
        px = Math.cos(ang) * r;
        py = Math.sin(ang) * r;
      } else {
        px = (u * 2 - 1) * 0.430;
        py = (v * 2 - 1) * 0.430;
      }
      const off = i * 4;
      initialData[off] = px;
      initialData[off + 1] = py;
      initialData[off + 2] = (i + 0.5) / SAND_GRAIN_COUNT;
      initialData[off + 3] = 0.5;
    }

    const vbos: WebGLBuffer[] = [];
    const vaos: WebGLVertexArrayObject[] = [];
    for (let i = 0; i < 2; i++) {
      const vbo = gl.createBuffer();
      const vao = gl.createVertexArray();
      if (!vbo || !vao) {
        if (vbo) gl.deleteBuffer(vbo);
        if (vao) gl.deleteVertexArray(vao);
        vbos.forEach((b) => gl.deleteBuffer(b));
        vaos.forEach((a) => gl.deleteVertexArray(a));
        gl.deleteProgram(updateProgram);
        gl.deleteProgram(renderProgram);
        return null;
      }
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, initialData, gl.DYNAMIC_COPY);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      vbos.push(vbo);
      vaos.push(vao);
    }

    this.sandParticles = {
      vaos: [vaos[0], vaos[1]],
      vbos: [vbos[0], vbos[1]],
      readIdx: 0,
      count: SAND_GRAIN_COUNT,
      updateProgram,
      updateUniforms,
      renderProgram,
      renderUniforms,
      lastGeom: geom,
      initialized: false,
      recycleCursor: 0,
    };
    return this.sandParticles;
  }

  private disposeSandParticles(): void {
    if (!this.sandParticles || !this.gl) {
      this.sandParticles = null;
      return;
    }
    const gl = this.gl;
    this.sandParticles.vaos.forEach((a) => gl.deleteVertexArray(a));
    this.sandParticles.vbos.forEach((b) => gl.deleteBuffer(b));
    gl.deleteProgram(this.sandParticles.updateProgram);
    gl.deleteProgram(this.sandParticles.renderProgram);
    this.sandParticles = null;
  }

  /** Step 32,000 Chladni sand particles via WebGL2 Transform Feedback onto smoothly morphed |Psi(p)| = 0 curves. */
  private stepSandParticles(
    state: VisualRenderState,
    shaderTime: number,
    morph: ChladniMorphSnapshot
  ): SandParticleResources | null {
    const sand = this.ensureSandParticles(state.cymaticGeometry);
    if (!sand || !this.gl) return null;
    const gl = this.gl;

    const geomChanged = sand.lastGeom !== state.cymaticGeometry;
    const manualScatter = state.scatterSandNonce !== this.lastScatterNonce;
    this.lastScatterNonce = state.scatterSandNonce;
    sand.lastGeom = state.cymaticGeometry;

    const plateScale = Math.max(0.5, Math.min(6.0, state.cymaticScale || 1.0));
    const toneSig = `${state.toneCount}|${state.toneHz[0].toFixed(1)}|${state.toneHz[1].toFixed(1)}|${state.toneHz[2].toFixed(1)}|${state.toneHz[3].toFixed(1)}`;
    if (this.lastToneSig && this.lastToneSig !== toneSig) {
      this.freqSweepAgitation = Math.min(0.65, this.freqSweepAgitation + 0.35);
    }
    this.lastToneSig = toneSig;
    this.lastCymaticScale = plateScale;

    const rawMusic = state.cymaticMusicRipples && state.isPlaying ? state.musicRippleSample : 0.0;
    this.smoothedMusicDrive = this.smoothedMusicDrive * 0.86 + rawMusic * 0.14;

    const geomInt =
      state.cymaticGeometry === 'square' ? 1 : state.cymaticGeometry === 'polar' ? 2 : 0;
    const speed = flowSpeedToScalar(state.flowSpeed);

    gl.useProgram(sand.updateProgram);
    const uu = sand.updateUniforms;
    gl.uniform1i(uu.uGeom, geomInt);
    gl.uniform1f(uu.uTime, shaderTime);
    gl.uniform1f(uu.uSpeed, speed);
    gl.uniform1f(uu.uBeatHz, state.modHz);
    gl.uniform1f(uu.uMusicRipple, this.smoothedMusicDrive);
    gl.uniform4fv(uu.uPrevModes, morph.prevModes);
    gl.uniform4fv(uu.uNextModes, morph.nextModes);
    gl.uniform1f(uu.uMorphT, morph.morphT);
    gl.uniform1f(uu.uMorphAgitation, morph.morphAgitation);
    gl.uniform1f(uu.uResonanceSharpness, morph.resonanceSharpness);

    const runTfStep = (scatterFlag: number, agitation: number, seed: number) => {
      const writeIdx: 0 | 1 = sand.readIdx === 0 ? 1 : 0;
      gl.uniform1i(uu.uScatter, scatterFlag);
      gl.uniform1f(uu.uAgitation, agitation);
      gl.uniform1f(uu.uSeed, seed);
      gl.uniform2f(uu.uTouchPos, state.touchPlateX ?? 0, state.touchPlateY ?? 0);
      gl.uniform2f(uu.uTouchVel, state.touchVelX ?? 0, state.touchVelY ?? 0);
      gl.uniform1f(uu.uTouchForce, state.touchForce ?? 0);

      gl.bindVertexArray(sand.vaos[sand.readIdx]);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, sand.vbos[writeIdx]);
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, sand.count);
      gl.endTransformFeedback();
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
      gl.bindVertexArray(null);
      sand.readIdx = writeIdx;
    };

    const baseSeed = (shaderTime * 47.3 + state.scatterSandNonce * 11.7) % 997.0;

    if (manualScatter) {
      sand.initialized = true;
      runTfStep(1, 0.0, baseSeed);
    } else if (!sand.initialized || geomChanged) {
      sand.initialized = true;
      runTfStep(1, 0.0, baseSeed);
      for (let k = 0; k < 12; k++) {
        runTfStep(0, 0.0, (baseSeed + k * 7.13) % 997.0);
      }
    }

    runTfStep(0, this.freqSweepAgitation, (baseSeed + 3.17) % 997.0);
    return sand;
  }

  /** Render all 32,000 fine powdery sand grains at full native screen resolution (additive on Obsidian Brass, alpha-etched indigo on Copper/Gold). */
  private renderSandParticles(
    sand: SandParticleResources,
    state: VisualRenderState,
    shaderTime: number,
    fade: number
  ): void {
    if (!this.gl) return;
    const gl = this.gl;
    const isCopperGold = state.cymaticPlateFinish === 'copper-gold';

    gl.enable(gl.BLEND);
    if (isCopperGold) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    }
    gl.useProgram(sand.renderProgram);
    gl.bindVertexArray(sand.vaos[sand.readIdx]);

    const ru = sand.renderUniforms;
    gl.uniform2f(ru.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(ru.uTime, shaderTime);
    gl.uniform1f(ru.uHue, (((state.hueDeg % 360) + 360) % 360) / 360.0);
    gl.uniform1f(ru.uSat, state.saturation01);
    gl.uniform1f(ru.uBreath, Math.max(0, Math.min(1, state.breath01)));
    gl.uniform1i(ru.uBreathActive, state.breathActive ? 1 : 0);
    gl.uniform1f(ru.uFft, state.fftEnergy);
    gl.uniform1f(ru.uFade, fade);
    gl.uniform1i(ru.uPlateFinish, isCopperGold ? 1 : 0);

    gl.drawArrays(gl.POINTS, 0, sand.count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /** Lazily allocate 18,000-photon VBO/VAO + chamber & point-sprite programs ONLY when Quantum Field is active. */
  private ensureQuantumField(): QuantumFieldResources | null {
    if (this.quantumField) return this.quantumField;
    if (!this.gl || !this.vertexShader || this.gl.isContextLost()) return null;

    const gl = this.gl;
    const chamberLinked = this.linkSimpleProgram(gl, QUANTUM_CHAMBER_FS_SRC, [
      'uResolution',
      'uTime',
      'uProgress',
      'uHue',
      'uSat',
      'uVal',
      'uPalette',
      'uCymaticGeom',
      'uYaw',
      'uPitch',
      'uBreath',
      'uBreathActive',
      'uFft',
      'uFade',
    ]);
    if (!chamberLinked) return null;

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, QUANTUM_POINTS_VS_SRC);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, QUANTUM_POINTS_FS_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      gl.deleteProgram(chamberLinked.program);
      return null;
    }

    const pointsProgram = gl.createProgram();
    if (!pointsProgram) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(chamberLinked.program);
      return null;
    }
    gl.attachShader(pointsProgram, vs);
    gl.attachShader(pointsProgram, fs);
    gl.linkProgram(pointsProgram);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(pointsProgram, gl.LINK_STATUS)) {
      gl.deleteProgram(pointsProgram);
      gl.deleteProgram(chamberLinked.program);
      return null;
    }

    const pointUniformNames = [
      'uResolution',
      'uTime',
      'uProgress',
      'uHue',
      'uSat',
      'uVal',
      'uPalette',
      'uCymaticGeom',
      'uScale',
      'uYaw',
      'uPitch',
      'uBreath',
      'uBreathActive',
      'uBeatHz',
      'uSpeed',
      'uFft',
      'uMusicRipple',
      'uFade',
      'uToneHz',
      'uToneAmp',
      'uToneCount',
    ] as const;
    const pointsUniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of pointUniformNames) {
      pointsUniforms[name] = gl.getUniformLocation(pointsProgram, name);
    }

    // Generate 18,000 low-discrepancy R3 plastic-constant 3D photon seeds in [-1, 1]^3
    const seeds = new Float32Array(QUANTUM_PHOTON_COUNT * 4);
    const a1 = 0.8191725133961644;
    const a2 = 0.6710436067037893;
    const a3 = 0.5497004779019703;
    for (let i = 0; i < QUANTUM_PHOTON_COUNT; i++) {
      const n = i + 1;
      const sx = ((0.5 + a1 * n) % 1.0) * 2.0 - 1.0;
      const sy = ((0.5 + a2 * n) % 1.0) * 2.0 - 1.0;
      const sz = ((0.5 + a3 * n) % 1.0) * 2.0 - 1.0;
      const off = i * 4;
      seeds[off] = sx;
      seeds[off + 1] = sy;
      seeds[off + 2] = sz;
      seeds[off + 3] = (i + 0.5) / QUANTUM_PHOTON_COUNT;
    }

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      gl.deleteProgram(pointsProgram);
      gl.deleteProgram(chamberLinked.program);
      return null;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.quantumField = {
      vao,
      vbo,
      pointCount: QUANTUM_PHOTON_COUNT,
      pointsProgram,
      pointsUniforms,
      chamberProgram: chamberLinked.program,
      chamberUniforms: chamberLinked.uniforms,
    };
    return this.quantumField;
  }

  private disposeQuantumField(): void {
    if (!this.quantumField || !this.gl) {
      this.quantumField = null;
      return;
    }
    const gl = this.gl;
    gl.deleteVertexArray(this.quantumField.vao);
    gl.deleteBuffer(this.quantumField.vbo);
    gl.deleteProgram(this.quantumField.pointsProgram);
    gl.deleteProgram(this.quantumField.chamberProgram);
    this.quantumField = null;
  }

  private renderQuantumField(
    state: VisualRenderState,
    shaderTime: number,
    fade: number
  ): void {
    const qf = this.ensureQuantumField();
    if (!qf || !this.gl) return;
    const gl = this.gl;

    const geomInt = state.cymaticGeometry === 'square' ? 1 : 0;
    const hue01 = (((state.hueDeg % 360) + 360) % 360) / 360.0;
    const palIdx = paletteToIndex(state.palette);
    const speed = flowSpeedToScalar(state.flowSpeed);
    const plateScale = Math.max(0.5, Math.min(6.0, state.cymaticScale || 1.0));
    const breath01 = Math.max(0, Math.min(1, state.breath01));
    const breathActiveInt = state.breathActive ? 1 : 0;

    const rawMusic = state.cymaticMusicRipples && state.isPlaying ? state.musicRippleSample : 0.0;
    this.smoothedMusicDrive = this.smoothedMusicDrive * 0.86 + rawMusic * 0.14;

    // Pass 1: Deep obsidian void + subtle dark-glass sphere halo or faint 3D wireframe cube
    gl.disable(gl.BLEND);
    gl.useProgram(qf.chamberProgram);
    gl.bindVertexArray(this.vao);
    const cu = qf.chamberUniforms;
    gl.uniform2f(cu.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(cu.uTime, shaderTime);
    gl.uniform1f(cu.uProgress, Math.max(0, Math.min(1, state.progress01)));
    gl.uniform1f(cu.uHue, hue01);
    gl.uniform1f(cu.uSat, state.saturation01);
    gl.uniform1f(cu.uVal, state.value01);
    gl.uniform1i(cu.uPalette, palIdx);
    gl.uniform1i(cu.uCymaticGeom, geomInt);
    gl.uniform1f(cu.uYaw, state.quantumOrbitYaw);
    gl.uniform1f(cu.uPitch, state.quantumOrbitPitch);
    gl.uniform1f(cu.uBreath, breath01);
    gl.uniform1i(cu.uBreathActive, breathActiveInt);
    gl.uniform1f(cu.uFft, state.fftEnergy);
    gl.uniform1f(cu.uFade, fade);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: 18,000 additive-blended 3D photons suspended on real 3D standing-wave eigenstates
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.useProgram(qf.pointsProgram);
    gl.bindVertexArray(qf.vao);
    const pu = qf.pointsUniforms;
    gl.uniform2f(pu.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(pu.uTime, shaderTime);
    gl.uniform1f(pu.uProgress, Math.max(0, Math.min(1, state.progress01)));
    gl.uniform1f(pu.uHue, hue01);
    gl.uniform1f(pu.uSat, state.saturation01);
    gl.uniform1f(pu.uVal, state.value01);
    gl.uniform1i(pu.uPalette, palIdx);
    gl.uniform1i(pu.uCymaticGeom, geomInt);
    gl.uniform1f(pu.uScale, plateScale);
    gl.uniform1f(pu.uYaw, state.quantumOrbitYaw);
    gl.uniform1f(pu.uPitch, state.quantumOrbitPitch);
    gl.uniform1f(pu.uBreath, breath01);
    gl.uniform1i(pu.uBreathActive, breathActiveInt);
    gl.uniform1f(pu.uBeatHz, state.modHz);
    gl.uniform1f(pu.uSpeed, speed);
    gl.uniform1f(pu.uFft, state.fftEnergy);
    gl.uniform1f(pu.uMusicRipple, this.smoothedMusicDrive);
    gl.uniform1f(pu.uFade, fade);
    const qfDriverTones = this.getEffectiveDriverTones(state);
    const qfHz: [number, number, number, number] = [
      qfDriverTones[0]?.hz ?? state.toneHz[0],
      qfDriverTones[1]?.hz ?? 0,
      qfDriverTones[2]?.hz ?? 0,
      qfDriverTones[3]?.hz ?? 0,
    ];
    const qfAmp: [number, number, number, number] = [
      qfDriverTones[0]?.amp ?? 1.0,
      qfDriverTones[1]?.amp ?? 0,
      qfDriverTones[2]?.amp ?? 0,
      qfDriverTones[3]?.amp ?? 0,
    ];
    gl.uniform1fv(pu.uToneHz, qfHz);
    gl.uniform1fv(pu.uToneAmp, qfAmp);
    gl.uniform1i(pu.uToneCount, Math.max(1, Math.min(4, qfDriverTones.length)));
    gl.drawArrays(gl.POINTS, 0, qf.pointCount);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /**
   * Resolves effective driver tones for Cymatic modes (Chladni Sand, Water Dish, Cymatic Fractal,
   * Quantum Field), incorporating live parabolic-FFT pitch tracking when Music Ripples is enabled.
   */
  private getEffectiveDriverTones(state: VisualRenderState): Array<{ hz: number; amp: number }> {
    const carrierCount = Math.max(1, Math.min(4, state.toneCount));
    const carriers: Array<{ hz: number; amp: number }> = [];
    for (let i = 0; i < carrierCount; i++) {
      carriers.push({ hz: state.toneHz[i], amp: state.toneAmp[i] });
    }
    return resolveCymaticDriverTones(carriers, {
      musicRipples: state.cymaticMusicRipples && state.isPlaying,
      carrierMuted: state.carrierAudible === false,
      trackedPitchHz: state.trackedMusicHz ?? 0,
      pitchConfidence: state.trackedMusicConfidence ?? 0,
      musicEnergy: state.musicEnergy ?? 0,
    });
  }

  private createSingleFbo(gl: WebGL2RenderingContext, width: number, height: number): SingleFbo | null {
    const w = Math.max(16, Math.floor(width));
    const h = Math.max(16, Math.floor(height));
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return { tex, fbo, width: w, height: h };
  }

  private deleteSingleFbo(gl: WebGL2RenderingContext, target: SingleFbo): void {
    gl.deleteTexture(target.tex);
    gl.deleteFramebuffer(target.fbo);
  }

  private disposePostFx(): void {
    if (!this.gl || !this.postFx) return;
    const gl = this.gl;
    this.deleteSingleFbo(gl, this.postFx.sceneA);
    this.deleteSingleFbo(gl, this.postFx.sceneB);
    this.deleteSingleFbo(gl, this.postFx.bloomA);
    this.deleteSingleFbo(gl, this.postFx.bloomB);
    gl.deleteProgram(this.postFx.bloomHProgram);
    gl.deleteProgram(this.postFx.bloomVProgram);
    gl.deleteProgram(this.postFx.compositeProgram);
    this.postFx = null;
  }

  /** Lazily allocate / resize reusable Dual-FBO cross-dissolve + quarter-res Velvet Bloom buffers. */
  private ensurePostFx(width: number, height: number): PostFxResources | null {
    if (!this.gl || !this.vertexShader || this.gl.isContextLost()) return null;
    const gl = this.gl;
    const w = Math.max(32, width);
    const h = Math.max(32, height);
    const bw = Math.max(48, Math.floor(w / 4));
    const bh = Math.max(48, Math.floor(h / 4));

    if (this.postFx) {
      if (this.postFx.sceneA.width === w && this.postFx.sceneA.height === h) {
        return this.postFx;
      }
      // Resize textures cleanly in-place without recompiling shaders
      const resizeTarget = (t: SingleFbo, nw: number, nh: number) => {
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, nw, nh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        t.width = nw;
        t.height = nh;
      };
      resizeTarget(this.postFx.sceneA, w, h);
      resizeTarget(this.postFx.sceneB, w, h);
      resizeTarget(this.postFx.bloomA, bw, bh);
      resizeTarget(this.postFx.bloomB, bw, bh);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return this.postFx;
    }

    const sceneA = this.createSingleFbo(gl, w, h);
    const sceneB = this.createSingleFbo(gl, w, h);
    const bloomA = this.createSingleFbo(gl, bw, bh);
    const bloomB = this.createSingleFbo(gl, bw, bh);
    if (!sceneA || !sceneB || !bloomA || !bloomB) {
      if (sceneA) this.deleteSingleFbo(gl, sceneA);
      if (sceneB) this.deleteSingleFbo(gl, sceneB);
      if (bloomA) this.deleteSingleFbo(gl, bloomA);
      if (bloomB) this.deleteSingleFbo(gl, bloomB);
      return null;
    }

    const bhLinked = this.linkSimpleProgram(gl, POST_BLOOM_H_FS_SRC, [
      'uSceneA',
      'uSceneB',
      'uDissolve',
      'uIsDissolving',
      'uTexel',
    ]);
    const bvLinked = this.linkSimpleProgram(gl, POST_BLOOM_V_FS_SRC, ['uBloomTex', 'uTexel']);
    const compLinked = this.linkSimpleProgram(gl, POST_COMPOSITE_FS_SRC, [
      'uSceneA',
      'uSceneB',
      'uBloomTex',
      'uDissolve',
      'uIsDissolving',
      'uBloomStrength',
    ]);

    if (!bhLinked || !bvLinked || !compLinked) {
      this.deleteSingleFbo(gl, sceneA);
      this.deleteSingleFbo(gl, sceneB);
      this.deleteSingleFbo(gl, bloomA);
      this.deleteSingleFbo(gl, bloomB);
      if (bhLinked) gl.deleteProgram(bhLinked.program);
      if (bvLinked) gl.deleteProgram(bvLinked.program);
      if (compLinked) gl.deleteProgram(compLinked.program);
      return null;
    }

    this.postFx = {
      sceneA,
      sceneB,
      bloomA,
      bloomB,
      bloomHProgram: bhLinked.program,
      bloomHUniforms: bhLinked.uniforms,
      bloomVProgram: bvLinked.program,
      bloomVUniforms: bvLinked.uniforms,
      compositeProgram: compLinked.program,
      compositeUniforms: compLinked.uniforms,
    };
    return this.postFx;
  }

  /** Step the 256x256 GPU 2D Wave PDE (7 CFL-stable substeps). */
  private stepWaveSimulation(state: VisualRenderState): WaveSimResources | null {
    const sim = this.ensureWaveSim(state.cymaticGeometry);
    if (!sim || !this.gl) return null;
    const gl = this.gl;

    // Detect geometry change, frequency wheel sweeps, or Plate Scale adjustments -> auto-agitate sand
    const geomChanged = sim.lastGeom !== state.cymaticGeometry;
    const plateScale = Math.max(0.5, Math.min(6.0, state.cymaticScale || 1.0));
    const toneSig = `${state.toneCount}|${state.toneHz[0].toFixed(1)}|${state.toneHz[1].toFixed(1)}|${state.toneHz[2].toFixed(1)}|${state.toneHz[3].toFixed(1)}`;
    if (this.lastToneSig && this.lastToneSig !== toneSig) {
      this.freqSweepAgitation = Math.min(1.0, this.freqSweepAgitation + 0.68);
    }
    if (Math.abs(plateScale - this.lastCymaticScale) > 0.015) {
      this.freqSweepAgitation = Math.min(1.0, this.freqSweepAgitation + 0.62);
    }
    this.lastToneSig = toneSig;
    this.lastCymaticScale = plateScale;
    sim.lastGeom = state.cymaticGeometry;

    const geomInt = state.cymaticGeometry === 'square' ? 1 : 0;
    const isFloatInt = sim.isFloat ? 1 : 0;
    const texel = 1.0 / sim.gridSize;

    gl.viewport(0, 0, sim.gridSize, sim.gridSize);
    gl.bindVertexArray(this.vao);

    // 1. Optional clear pass on geometry switch or initial allocation
    if (!sim.waveWarmedUp || geomChanged) {
      gl.useProgram(sim.waveProgram);
      const wu = sim.waveUniforms;
      gl.uniform1i(wu.uPrevState, 0);
      gl.uniform2f(wu.uTexel, texel, texel);
      gl.uniform1i(wu.uIsFloat, isFloatInt);
      gl.uniform1i(wu.uGeom, geomInt);
      gl.uniform1f(wu.uDamping, 0.992);
      gl.uniform1f(wu.uDriveCenter, 0.0);
      gl.uniform1f(wu.uDriveRim, 0.0);
      gl.uniform1f(wu.uDriveRing2, 0.0);
      gl.uniform1f(wu.uDriveSym, 6.0);
      gl.uniform1f(wu.uDriveSym2, 4.0);
      gl.uniform1f(wu.uC2, WAVE_PDE_C2);
      gl.uniform1i(wu.uClear, 1);
      gl.uniform2f(wu.uTouchUv, 0.5, 0.5);
      gl.uniform1f(wu.uTouchStrength, 0.0);

      for (let i = 0; i < 2; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, sim.waveFbo.fbos[i]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      sim.waveFbo.readIdx = 0;
    }

    // 2. Run CFL-stable wave PDE substeps (10/frame on 384x384 desktop, 7/frame on 256x256 mobile)
    const isHiRes = sim.gridSize > WAVE_GRID_SIZE;
    const substeps = !sim.waveWarmedUp || geomChanged ? (isHiRes ? 40 : 28) : isHiRes ? 10 : 7;
    sim.waveWarmedUp = true;

    // Scale omega by (256 / gridSize) so physical standing-wave wavelength matches identically on 384 vs 256
    const gridDispersionScale = WAVE_GRID_SIZE / sim.gridSize;
    const driverTones = this.getEffectiveDriverTones(state);
    const count = Math.max(1, Math.min(4, driverTones.length));
    const driverHz0 = driverTones[0]?.hz ?? state.toneHz[0];
    const driverHz1 = driverTones[1]?.hz ?? driverHz0 * 0.5;
    const omegas: [number, number, number, number] = [
      computeWaveSimOmega(driverHz0, plateScale) * gridDispersionScale,
      computeWaveSimOmega(driverTones[1]?.hz ?? 528, plateScale) * gridDispersionScale,
      computeWaveSimOmega(driverTones[2]?.hz ?? 528, plateScale) * gridDispersionScale,
      computeWaveSimOmega(driverTones[3]?.hz ?? 528, plateScale) * gridDispersionScale,
    ];

    // Smooth continuous physical azimuthal symmetry order from active tone frequencies + Plate Scale (0.5x..6.0x)
    const logSpan = Math.log2(963) - Math.log2(100);
    const freqLog1 = Math.max(
      0,
      Math.min(1.65, (Math.log2(Math.max(60, driverHz0)) - Math.log2(100)) / logSpan + Math.log2(plateScale) * 0.28)
    );
    const driveSym = Math.max(3.0, Math.min(16.0, 3.0 + freqLog1 * 7.8));
    const secondaryHz = count > 1 && (driverTones[1]?.amp ?? 0) > 0.02 ? driverHz1 : driverHz0 * 0.5;
    const freqLog2 = Math.max(
      0,
      Math.min(1.55, (Math.log2(Math.max(60, secondaryHz)) - Math.log2(100)) / logSpan + Math.log2(plateScale) * 0.24)
    );
    const driveSym2 = Math.max(3.0, Math.min(12.0, 3.0 + freqLog2 * 6.0));

    const damping = this.freqSweepAgitation > 0.12 ? 0.980 : 0.9925;
    const rawMusic = state.cymaticMusicRipples && state.isPlaying ? state.musicRippleSample : 0.0;
    this.smoothedMusicDrive = this.smoothedMusicDrive * 0.86 + rawMusic * 0.14;
    const musicDrive = this.smoothedMusicDrive * 0.22;
    const touchStrength = Math.max(0, Math.min(1.5, state.touchForce ?? 0));

    gl.useProgram(sim.waveProgram);
    const wu = sim.waveUniforms;
    gl.uniform1i(wu.uPrevState, 0);
    gl.uniform2f(wu.uTexel, texel, texel);
    gl.uniform1i(wu.uIsFloat, isFloatInt);
    gl.uniform1i(wu.uGeom, geomInt);
    gl.uniform1f(wu.uDamping, damping);
    gl.uniform1f(wu.uDriveSym, driveSym);
    gl.uniform1f(wu.uDriveSym2, driveSym2);
    gl.uniform1f(wu.uC2, WAVE_PDE_C2);
    gl.uniform1i(wu.uClear, 0);
    gl.uniform2f(wu.uTouchUv, state.touchUvX ?? 0.5, state.touchUvY ?? 0.5);

    const TWO_PI = Math.PI * 2;
    for (let s = 0; s < substeps; s++) {
      let driveCenter = 0;
      let driveRim = 0;
      let driveRing2 = 0;
      let ampTotal = 0;
      for (let i = 0; i < count; i++) {
        const amp = driverTones[i]?.amp ?? 0;
        if (amp <= 0.002) continue;
        this.tonePhases[i] = (this.tonePhases[i] + omegas[i]) % TWO_PI;
        const sVal = Math.sin(this.tonePhases[i]);
        // Exact in-phase / anti-phase driving (zero quadrature drift -> pure dead-still interior standing-wave nodes!)
        driveCenter += amp * sVal;
        driveRim += amp * sVal;
        driveRing2 -= amp * sVal;
        ampTotal += amp;
      }
      if (ampTotal > 0.001) {
        driveCenter /= ampTotal;
        driveRim /= ampTotal;
        driveRing2 /= ampTotal;
      }
      // Subtle breath breathing on physical driver
      const breathGain = state.breathActive ? 0.84 + 0.30 * state.breath01 : 1.0;
      const totalCenter = (driveCenter * 0.82 + musicDrive) * breathGain;
      const totalRim = (driveRim * 0.90 + musicDrive * 0.45) * breathGain;
      const totalRing2 = driveRing2 * 0.85 * breathGain;

      const writeIdx: 0 | 1 = sim.waveFbo.readIdx === 0 ? 1 : 0;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sim.waveFbo.textures[sim.waveFbo.readIdx]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sim.waveFbo.fbos[writeIdx]);
      gl.uniform1f(wu.uDriveCenter, totalCenter);
      gl.uniform1f(wu.uDriveRim, totalRim);
      gl.uniform1f(wu.uDriveRing2, totalRing2);
      // Inject touch ripple crisply on the first substep of the frame
      gl.uniform1f(wu.uTouchStrength, s === 0 ? touchStrength : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      sim.waveFbo.readIdx = writeIdx;
    }

    // Restore default backbuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return sim;
  }

  /** Lazily compile and cache a dedicated lightweight WebGLProgram for a single visual mode. */
  private getOrCompileProgram(key: FullscreenShaderKey): CachedProgram | null {
    const existing = this.programCache.get(key);
    if (existing) return existing;
    if (!this.gl || !this.vertexShader || this.gl.isContextLost()) return null;

    const gl = this.gl;
    const includeCymaticHelper =
      key === 'cymatic' || key === 'cymatic-fractal' || key === 'fractal';
    const fsSource = includeCymaticHelper
      ? `${COMMON_FS_HEADER}\n${CYMATIC_DISPLAY_HELPER}\n${SHADER_BODIES[key]}`
      : `${COMMON_FS_HEADER}\n${SHADER_BODIES[key]}`;
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    if (!fs) return null;

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const name of UNIFORM_NAMES) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }

    const entry: CachedProgram = { program, uniforms };
    this.programCache.set(key, entry);
    return entry;
  }

  /** Cap WebGL2 DPR (1.5 desktop, 1.25 touch/mobile) & internal render width cleanly for silky 60fps. */
  private syncCanvasSize(isFullscreen: boolean): void {
    const isTouchOrMobile =
      typeof window !== 'undefined' &&
      (window.innerWidth < 768 ||
        (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
        Boolean(window.matchMedia?.('(pointer: coarse)').matches));
    const dpr = computeEffectiveDpr(window.devicePixelRatio || 1, isTouchOrMobile);
    const rect = this.canvas.getBoundingClientRect();
    let w = Math.max(1, Math.floor(rect.width * dpr));
    let h = Math.max(1, Math.floor(rect.height * dpr));

    const maxWidth = isFullscreen ? 1920 : 1280;
    if (w > maxWidth) {
      const scale = maxWidth / w;
      w = maxWidth;
      h = Math.max(1, Math.floor(h * scale));
    }

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private emitDiagnostics(force = false): void {
    if (!this.onDiagnostics) return;
    const now = performance.now();
    if (!force && now - this.lastDiagEmitMs < 600) return;
    this.lastDiagEmitMs = now;
    this.onDiagnostics({
      renderer: this.gl ? 'webgl2' : 'canvas2d',
      estimatedDisplayHz: Math.round(this.estimatedDisplayHz),
      aliasingGuardActive: this.aliasingGuardActive,
      reducedMotionActive: this.reducedMotion,
      contextLost: this.contextLost,
    });
  }

  public isPaused(): boolean {
    return this.renderPaused;
  }

  /**
   * Pause or resume the GPU render loop (0 fps during Bedside Sleep Blackout or hidden/screen-off tab
   * so the GPU never competes with Android Doze while audio plays in the background).
   */
  public setPaused(paused: boolean): void {
    const next = Boolean(paused);
    if (typeof document === 'undefined' || !document.hidden) {
      this.hiddenAutoPaused = false;
    }
    if (this.renderPaused === next) return;
    this.renderPaused = next;
    if (next) {
      this.stopLoop();
      if (typeof document === 'undefined' || !document.hidden) {
        if (this.gl && !this.gl.isContextLost()) {
          this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
          this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
          this.gl.clearColor(0, 0, 0, 1);
          this.gl.clear(this.gl.COLOR_BUFFER_BIT);
        } else if (this.ctx2d) {
          this.ctx2d.fillStyle = '#000000';
          this.ctx2d.fillRect(0, 0, this.canvas.width, this.canvas.height);
        }
      }
      this.emitDiagnostics(true);
    } else {
      this.startLoop();
    }
  }

  public startLoop(): void {
    if (this.rafId !== null || document.hidden || this.contextLost || this.renderPaused) return;
    this.lastRafMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.frame);
  }

  public stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** Renders a single lazily-compiled visual world into the currently bound framebuffer. */
  private renderSingleScene(
    gl: WebGL2RenderingContext,
    key: ShaderKey | 'dark',
    state: VisualRenderState,
    shaderTime: number,
    effectivePhase: number,
    effectivePulse: number,
    sim: WaveSimResources | null,
    sandRes: SandParticleResources | null,
    chladniMorph: ChladniMorphSnapshot | null
  ): void {
    if (key === 'dark') {
      gl.clearColor(0.0, 0.0, 0.0, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    if (key === 'quantum-field') {
      this.renderQuantumField(state, shaderTime, 1.0);
      return;
    }
    const cached = this.getOrCompileProgram(key);
    if (!cached) return;

    gl.useProgram(cached.program);
    gl.bindVertexArray(this.vao);

    const u = cached.uniforms;
    gl.uniform2f(u.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uTime, shaderTime);
    gl.uniform1f(u.uProgress, Math.max(0, Math.min(1, state.progress01)));
    gl.uniform1f(u.uPhase, effectivePhase);
    gl.uniform1f(u.uModHz, state.modHz);
    gl.uniform1f(u.uCarrierHz, state.carrierHz);
    gl.uniform1f(u.uHue, (((state.hueDeg % 360) + 360) % 360) / 360.0);
    gl.uniform1f(u.uSat, state.saturation01);
    gl.uniform1f(u.uVal, state.value01);
    gl.uniform1f(u.uPulseAmp, effectivePulse);
    gl.uniform1f(u.uFft, state.fftEnergy);
    gl.uniform1f(u.uBass, state.bassEnergy);
    gl.uniform1f(u.uMid, state.midEnergy);
    gl.uniform1f(u.uTreble, state.trebleEnergy);
    gl.uniform1f(u.uBreath, Math.max(0, Math.min(1, state.breath01)));
    gl.uniform1i(u.uBreathActive, state.breathActive ? 1 : 0);
    gl.uniform1f(u.uSymmetry, Math.max(4, Math.min(12, state.symmetry)));
    gl.uniform1f(u.uSpeed, flowSpeedToScalar(state.flowSpeed));
    gl.uniform1i(u.uPalette, paletteToIndex(state.palette));
    gl.uniform1f(u.uFade, 1.0);
    gl.uniform1fv(u.uToneHz, state.toneHz);
    gl.uniform1fv(u.uToneAmp, state.toneAmp);
    gl.uniform1i(u.uToneCount, Math.max(1, Math.min(4, state.toneCount)));
    gl.uniform1f(u.uBeatHz, state.modHz);
    gl.uniform1f(u.uCymaticOverlay, Math.max(0, Math.min(1, state.cymaticOverlay)));
    gl.uniform1i(u.uCymaticMedium, state.cymaticMedium === 'sand' ? 1 : 0);
    gl.uniform1i(
      u.uCymaticGeom,
      state.cymaticGeometry === 'square' ? 1 : state.cymaticGeometry === 'polar' ? 2 : 0
    );
    gl.uniform1i(u.uPlateFinish, state.cymaticPlateFinish === 'copper-gold' ? 1 : 0);
    gl.uniform1f(u.uCymaticScale, Math.max(0.5, Math.min(6.0, state.cymaticScale || 1.0)));
    gl.uniform1f(u.uMusicRipple, this.smoothedMusicDrive);
    if (chladniMorph) {
      gl.uniform4fv(u.uPrevModes, chladniMorph.prevModes);
      gl.uniform4fv(u.uNextModes, chladniMorph.nextModes);
      gl.uniform1f(u.uMorphT, chladniMorph.morphT);
      gl.uniform1f(u.uMorphAgitation, chladniMorph.morphAgitation);
      gl.uniform1f(u.uResonanceSharpness, chladniMorph.resonanceSharpness);
    }
    gl.uniform1i(u.uSimIsFloat, sim?.isFloat ? 1 : 0);
    gl.uniform1f(u.uWaveGridSize, sim?.gridSize ?? WAVE_GRID_SIZE);

    if (sim) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sim.waveFbo.textures[sim.waveFbo.readIdx]);
      gl.uniform1i(u.uWaveTex, 0);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Overlay 32,000 crisp native-resolution powdery grains on top of the Chladni plate
    if (key === 'cymatic' && sandRes) {
      this.renderSandParticles(sandRes, state, shaderTime, 1.0);
    }
  }

  private frame = (nowMs: number): void => {
    this.rafId = null;
    if (document.hidden || this.contextLost || this.renderPaused) return;

    const dtMs = nowMs - this.lastRafMs;
    this.lastRafMs = nowMs;
    if (dtMs > 3 && dtMs < 100) {
      const instantHz = 1000 / dtMs;
      this.estimatedDisplayHz = this.estimatedDisplayHz * 0.92 + instantHz * 0.08;
      this.adaptiveBloom = updateAdaptiveBloomState(this.adaptiveBloom, dtMs);
    }

    const state = this.stateProvider();
    this.syncCanvasSize(state.isFullscreen);

    let effectivePulse = state.highContrastOptIn
      ? Math.max(0, Math.min(1, state.pulseDepth))
      : Math.max(0, Math.min(SAFE_PULSE_THRESHOLD, state.pulseDepth));

    let aliasingGuard = false;
    let effectivePhase = state.phaseRad;
    if (this.estimatedDisplayHz < 85 && state.modHz > 20.0) {
      aliasingGuard = true;
      const excess = Math.min(1, (state.modHz - 20.0) / 15.0);
      effectivePulse *= 1.0 - excess * 0.88;
      effectivePhase = state.audioCurrentTime * 2 * Math.PI * 1.25;
    }
    this.aliasingGuardActive = aliasingGuard;

    const shaderTime = this.reducedMotion ? 1.0 : state.audioCurrentTime;
    if (this.reducedMotion) {
      effectivePulse = 0.0;
    }

    const frameDtSec = dtMs > 0 && dtMs < 150 ? dtMs / 1000 : 1 / 60;
    const active = resolveActiveProgram(state, shaderTime);
    const dissolve = this.dissolveTracker.update(active.key, frameDtSec, active.dissolveSec);

    if (this.gl && !this.gl.isContextLost()) {
      const gl = this.gl;

      // Determine whether incoming OR outgoing cross-dissolve scene requires Wave PDE or 32k Chladni Sand
      const keysActive: Array<ShaderKey | 'dark'> = dissolve.isDissolving
        ? [dissolve.fromKey, dissolve.toKey]
        : [dissolve.toKey];

      const runSandParticles =
        state.cymaticMedium === 'sand' && keysActive.includes('cymatic');
      const needsWaveSim =
        (state.cymaticMedium !== 'sand' && keysActive.includes('cymatic')) ||
        keysActive.includes('cymatic-fractal') ||
        (keysActive.includes('fractal') && state.cymaticOverlay > 0.005);
      const sim = needsWaveSim ? this.stepWaveSimulation(state) : null;

      let chladniMorph: ChladniMorphSnapshot | null = null;
      if (runSandParticles) {
        const driverTones = this.getEffectiveDriverTones(state);
        const plateScale = Math.max(0.5, Math.min(6.0, state.cymaticScale || 1.0));
        const rawModal = computeLorentzianPlateModes(state.cymaticGeometry, driverTones, plateScale);
        chladniMorph = this.chladniMorpher.update(rawModal, frameDtSec);
      }
      const sandRes =
        runSandParticles && chladniMorph
          ? this.stepSandParticles(state, shaderTime, chladniMorph)
          : null;

      // Decay frequency-sweep / Plate Scale agitation after sand particles consume it
      this.freqSweepAgitation *= 0.90;
      if (this.freqSweepAgitation < 0.005) this.freqSweepAgitation = 0;

      // Bypass Dual-FBO offscreen scene render pass whenever settled (no active mode cross-dissolve)
      // to eliminate offscreen fill-rate & blit overhead; engage Dual-FBO + adaptive Velvet Bloom
      // strictly during active optical cross-dissolves.
      const useDualFbo = dissolve.isDissolving;
      const post = useDualFbo ? this.ensurePostFx(this.canvas.width, this.canvas.height) : null;

      if (!useDualFbo || !post) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        this.renderSingleScene(
          gl,
          dissolve.toKey,
          state,
          shaderTime,
          effectivePhase,
          effectivePulse,
          sim,
          sandRes,
          chladniMorph
        );
      } else {
        // 1. Render outgoing scene -> sceneA and incoming scene -> sceneB during active cross-dissolve
        gl.viewport(0, 0, post.sceneB.width, post.sceneB.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, post.sceneA.fbo);
        this.renderSingleScene(
          gl,
          dissolve.fromKey,
          state,
          shaderTime,
          effectivePhase,
          effectivePulse,
          sim,
          sandRes,
          chladniMorph
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, post.sceneB.fbo);
        this.renderSingleScene(
          gl,
          dissolve.toKey,
          state,
          shaderTime,
          effectivePhase,
          effectivePulse,
          sim,
          sandRes,
          chladniMorph
        );

        // Adaptive Velvet Bloom strength: automatically dials down / skips passes if rolling frame > 22 ms
        const isMobileViewport = typeof window !== 'undefined' && window.innerWidth < 768;
        const baseBloomStrength = isMobileViewport ? 0.14 : 0.22;
        const bloomStrength = this.adaptiveBloom.skipBloomPasses
          ? 0.0
          : baseBloomStrength * this.adaptiveBloom.bloomScale;

        gl.disable(gl.BLEND);
        gl.bindVertexArray(this.vao);

        if (bloomStrength > 0.01) {
          // 2. Quarter-res Velvet Bloom Pass A (Highlight extract + horizontal 5-tap Gaussian)
          gl.bindFramebuffer(gl.FRAMEBUFFER, post.bloomA.fbo);
          gl.viewport(0, 0, post.bloomA.width, post.bloomA.height);
          gl.useProgram(post.bloomHProgram);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, post.sceneA.tex);
          gl.uniform1i(post.bloomHUniforms.uSceneA, 0);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, post.sceneB.tex);
          gl.uniform1i(post.bloomHUniforms.uSceneB, 1);
          gl.uniform1f(post.bloomHUniforms.uDissolve, dissolve.blend01);
          gl.uniform1i(post.bloomHUniforms.uIsDissolving, 1);
          gl.uniform2f(post.bloomHUniforms.uTexel, 1.0 / post.bloomA.width, 1.0 / post.bloomA.height);
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          // 3. Quarter-res Velvet Bloom Pass B (Vertical 5-tap Gaussian)
          gl.bindFramebuffer(gl.FRAMEBUFFER, post.bloomB.fbo);
          gl.viewport(0, 0, post.bloomB.width, post.bloomB.height);
          gl.useProgram(post.bloomVProgram);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, post.bloomA.tex);
          gl.uniform1i(post.bloomVUniforms.uBloomTex, 0);
          gl.uniform2f(post.bloomVUniforms.uTexel, 1.0 / post.bloomB.width, 1.0 / post.bloomB.height);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }

        // 4. Final Optical Cross-Dissolve + Adaptive Velvet Bloom Composite -> Screen Backbuffer
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(post.compositeProgram);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, post.sceneA.tex);
        gl.uniform1i(post.compositeUniforms.uSceneA, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, post.sceneB.tex);
        gl.uniform1i(post.compositeUniforms.uSceneB, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, post.bloomB.tex);
        gl.uniform1i(post.compositeUniforms.uBloomTex, 2);
        gl.uniform1f(post.compositeUniforms.uDissolve, dissolve.blend01);
        gl.uniform1i(post.compositeUniforms.uIsDissolving, 1);
        gl.uniform1f(post.compositeUniforms.uBloomStrength, bloomStrength);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    } else if (this.ctx2d) {
      this.renderCanvas2DFallback(state, effectivePulse, effectivePhase);
    }

    this.emitDiagnostics(false);
    this.rafId = window.requestAnimationFrame(this.frame);
  };

  private renderCanvas2DFallback(
    state: VisualRenderState,
    effectivePulse: number,
    phase: number
  ): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (state.mode === 'dark') {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);
      return;
    }
    const osc = 0.5 + 0.5 * Math.cos(phase);
    const lum = 18 + (32 * (1 - effectivePulse) + 32 * effectivePulse * osc);
    const sat = Math.round(state.saturation01 * 88);
    const grad = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, Math.max(w, h) * 0.6);
    grad.addColorStop(0, `hsl(${state.hueDeg}, ${sat}%, ${Math.min(92, lum + 18)}%)`);
    grad.addColorStop(1, '#07090f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  public dispose(): void {
    this.stopLoop();
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.reducedMotionMql?.removeEventListener?.('change', this.handleReducedMotionChange);
    if (this.gl) {
      this.disposeWaveSim();
      this.disposeSandParticles();
      this.disposeQuantumField();
      this.disposePostFx();
      for (const entry of this.programCache.values()) {
        this.gl.deleteProgram(entry.program);
      }
      this.programCache.clear();
      if (this.vertexShader) this.gl.deleteShader(this.vertexShader);
      if (this.vao) this.gl.deleteVertexArray(this.vao);
    }
  }
}

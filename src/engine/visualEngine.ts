import type {
  SacredGeometryForm,
  VisualFlowSpeed,
  VisualPaletteId,
  VisualShaderMode,
} from '../data/presets';

export const SAFE_PULSE_THRESHOLD = 0.35;

export interface VisualRenderState {
  mode: VisualShaderMode;
  sacredForm: SacredGeometryForm;
  symmetry: number;          // 4..12
  flowSpeed: VisualFlowSpeed;
  palette: VisualPaletteId;
  autoMorph: boolean;
  isFullscreen: boolean;
  hueDeg: number;            // 0..359
  saturation01: number;      // 0..1 (0 = White)
  value01: number;           // 0..1
  carrierHz: number;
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

const SHADER_BODIES: Record<ShaderKey, string> = {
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
  col *= breath * smoothstep(2.0, 0.18, r);
  fragColor = finishAces(col);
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

  // 4. Cymatic Mandala (standing-wave Chladni radial interference)
  cymatic: `
void main() {
  float breath;
  vec2 p = getUv(breath);
  float t = uTime * uSpeed;
  float r = length(p);
  float a = atan(p.y, p.x);

  float baseOrder = max(4.0, floor(uSymmetry * 0.5) * 2.0) + mod(uCarrierHz * 0.012 + uProgress * 3.0, 6.0);
  float m1 = floor(baseOrder);
  float m2 = m1 + 3.0;
  float m3 = m1 + 6.0;
  float morph = smoothstep(0.0, 1.0, fract(baseOrder));

  float driftA = t * 0.14 + sin(t * 0.012 * PHI) * 1.6;
  float driftB = t * 0.14 / SQRT2 + cos(t * 0.009 * EULER) * 1.4;
  float k1 = 10.5 + uModHz * 0.35 + uBass * 4.5 + 2.0 * sin(uProgress * PI + t * 0.015 * PHI);
  float k2 = 17.5 + uMid * 7.0 + 2.4 * cos(t * 0.011 * SQRT3);

  float waveA = cos(m1 * a + driftA) * sin(k1 * r - t * 0.58);
  float waveB = cos(m2 * a - driftB) * cos(k2 * r + t * 0.44 / PHI);
  float waveC = cos(m3 * a + driftA * 0.5) * sin((k1 + k2) * 0.5 * r - t * 0.32);
  float nodal = mix(waveA * 0.60 + waveB * 0.40, waveB * 0.52 + waveC * 0.48, morph * 0.65);

  float fineLine = exp(-abs(nodal) * 18.0) * 0.95;
  float softHalo = exp(-abs(nodal) * 5.5) * 0.28;
  float ripples = 0.5 + 0.5 * sin(r * (22.0 + 3.0 * sin(uProgress * TAU)) - t * 1.1 + nodal * 2.2);
  float env = exp(-r * r * 1.18);

  vec3 pal = samplePalette(r * 0.52 + nodal * 0.25 + t * 0.018 + uProgress * 0.35, uHue, uSat);
  vec3 core = pal * exp(-r * r * 12.0) * (0.35 + uBass * 0.35);
  vec3 bg = vec3(0.01, 0.014, 0.025);
  vec3 col = bg + pal * ((fineLine + softHalo) + ripples * 0.12 * (0.5 + uFft)) * env + core;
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
] as const;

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

/**
 * Resolve which lightweight cached shader program to draw and its smooth fade opacity (0..1).
 * For Auto-Morph and Sacred Cycle All, smoothly fades down to obsidian and blooms into the next
 * cached program so we never run two heavy shaders simultaneously inside one mega-program.
 */
function resolveActiveProgram(
  state: VisualRenderState,
  shaderTime: number
): { key: ShaderKey | 'dark'; fade: number } {
  if (state.mode === 'dark') return { key: 'dark', fade: 1.0 };
  if (state.mode === 'ganzfeld') return { key: 'ganzfeld', fade: 1.0 };

  if (state.autoMorph) {
    const segDurationSec = 36.0;
    const total = shaderTime / segDurationSec + state.progress01 * 2.0;
    const idx = Math.floor(total) % AUTO_MORPH_WORLDS.length;
    const frac = total - Math.floor(total);
    // Smooth 2.2s fade-in at start of segment & 2.2s fade-out at end of segment
    const fadeEdge = 2.2 / segDurationSec;
    let fade = 1.0;
    if (frac < fadeEdge) fade = frac / fadeEdge;
    else if (frac > 1.0 - fadeEdge) fade = (1.0 - frac) / fadeEdge;
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, fade)));
    return { key: AUTO_MORPH_WORLDS[idx], fade: eased };
  }

  if (state.mode === 'sacred') {
    if (state.sacredForm === 'flower') return { key: 'sacred-flower', fade: 1.0 };
    if (state.sacredForm === 'merkaba') return { key: 'sacred-merkaba', fade: 1.0 };
    if (state.sacredForm === 'tree') return { key: 'sacred-tree', fade: 1.0 };

    // Cycle All: smooth fade transition between Flower of Life -> Spinning Merkaba -> Tree of Life
    const segDurationSec = 28.0;
    const total = shaderTime / segDurationSec + state.progress01 * 1.5;
    const idx = Math.floor(total) % SACRED_CYCLE_FORMS.length;
    const frac = total - Math.floor(total);
    const fadeEdge = 2.0 / segDurationSec;
    let fade = 1.0;
    if (frac < fadeEdge) fade = frac / fadeEdge;
    else if (frac > 1.0 - fadeEdge) fade = (1.0 - frac) / fadeEdge;
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, fade)));
    return { key: SACRED_CYCLE_FORMS[idx], fade: eased };
  }

  return { key: state.mode as ShaderKey, fade: 1.0 };
}

export class HolographicVisualEngine {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private vertexShader: WebGLShader | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private programCache = new Map<ShaderKey, CachedProgram>();
  private contextLost = false;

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
      this.stopLoop();
    } else if (!this.contextLost) {
      this.startLoop();
    }
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.stopLoop();
    this.programCache.clear();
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

  /** Lazily compile and cache a dedicated lightweight WebGLProgram for a single visual mode. */
  private getOrCompileProgram(key: ShaderKey): CachedProgram | null {
    const existing = this.programCache.get(key);
    if (existing) return existing;
    if (!this.gl || !this.vertexShader || this.gl.isContextLost()) return null;

    const gl = this.gl;
    const fsSource = `${COMMON_FS_HEADER}\n${SHADER_BODIES[key]}`;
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

  /** Cap internal GPU render width cleanly (max 1280px embedded, 1920px fullscreen) for silky 60fps. */
  private syncCanvasSize(isFullscreen: boolean): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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

  public startLoop(): void {
    if (this.rafId !== null || document.hidden || this.contextLost) return;
    this.lastRafMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.frame);
  }

  public stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private frame = (nowMs: number): void => {
    this.rafId = null;
    if (document.hidden || this.contextLost) return;

    const dtMs = nowMs - this.lastRafMs;
    this.lastRafMs = nowMs;
    if (dtMs > 3 && dtMs < 100) {
      const instantHz = 1000 / dtMs;
      this.estimatedDisplayHz = this.estimatedDisplayHz * 0.92 + instantHz * 0.08;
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

    const active = resolveActiveProgram(state, shaderTime);

    if (this.gl && !this.gl.isContextLost()) {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      if (active.key === 'dark') {
        gl.clearColor(0.0, 0.0, 0.0, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        const cached = this.getOrCompileProgram(active.key);
        if (cached) {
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
          gl.uniform1f(u.uFade, active.fade);

          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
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
      for (const entry of this.programCache.values()) {
        this.gl.deleteProgram(entry.program);
      }
      this.programCache.clear();
      if (this.vertexShader) this.gl.deleteShader(this.vertexShader);
      if (this.vao) this.gl.deleteVertexArray(this.vao);
    }
  }
}

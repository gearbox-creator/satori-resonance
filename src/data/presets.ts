export type VoicingMode = 'pure' | 'harmonic' | 'sub-octave';
export type EntrainmentMode = 'binaural' | 'isochronic' | 'monaural' | 'off';
export type VisualShaderMode =
  | 'fractal'
  | 'nebula'
  | 'sacred'
  | 'cymatic'
  | 'aurora'
  | 'volumetric'
  | 'ganzfeld'
  | 'dark';
export type VisualFlowSpeed = 'slow' | 'medium' | 'deep';
export type SacredGeometryForm = 'flower' | 'merkaba' | 'tree' | 'cycle';
export type CymaticMedium = 'water' | 'sand' | 'fractal' | 'quantum';
export type CymaticGeometry = 'circle' | 'polar' | 'square';
export type CymaticPlateFinish = 'obsidian-brass' | 'copper-gold';
export type VisualPaletteId =
  | 'sync'
  | 'prism'
  | 'emerald-gold'
  | 'cosmic-violet'
  | 'solar-amber';
export type SpatialOrbitSpeed = 'gentle' | 'hypnotic' | 'deep';
export type BreathPacerMode = 'off' | 'coherence' | 'box' | 'sleep-478';
export type BrainwaveStateId = 'delta' | 'theta' | 'alpha' | 'beta' | 'gamma';
export type ProceduralSceneKind =
  | 'ocean'
  | 'rain'
  | 'bowls'
  | 'space'
  | 'creek'
  | 'hearth'
  | 'pink'
  | 'brown'
  | 'none';

export type IntentionCategoryFilter =
  | 'all'
  | 'my-sessions'
  | 'favorites'
  | 'delta'
  | 'theta'
  | 'alpha'
  | 'beta'
  | 'gamma';

export interface ToneLayer {
  id: string;
  hz: number;       // 20..20000 Hz (Schumann 7.83 maps to 250.56 audible harmonic)
  level: number;    // 0..1 relative mix level
  enabled: boolean;
  label?: string;
}

export interface SecondaryAtmosphereLayer {
  id: string;
  sceneId: string; // e.g. 'scene-rain', 'scene-bowls'
  volume: number;  // 0..1
  enabled: boolean;
}

export interface FrequencyPreset {
  id: string;
  hz: number;
  label: string;
  category: 'solfeggio' | 'cosmic';
  tagline: string;
  hue: number;
  pairedModHz?: number;
}

export interface EntrainmentCurve {
  startHz: number;
  targetHz: number;
  returnHz: number;
  rampInPct: number;
  holdPct: number;
  rampOutPct: number;
}

export interface BrainwaveBandProfile {
  id: BrainwaveStateId;
  label: string;
  range: string;
  minHz: number;
  maxHz: number;
  defaultTarget: number;
  startHz: number;
  returnHz: number;
  driftAmplitudeHz: number;
  hue: number;
  accentHex: string;
  fadeToBlackOnSleep: boolean;
  description: string;
}

export interface SessionConfig {
  id: string;
  name: string;
  durationSec: number;
  carrierHz: number;
  toneLayers: ToneLayer[];
  voicing: VoicingMode;
  keyLockHarmonics: boolean;      // align tones to active R2 suite musical key with ±0.08 Hz analog warmth
  brainwaveState: BrainwaveStateId;
  dynamicDrift: boolean;
  entrainmentMode: EntrainmentMode;
  entrainmentCurve: EntrainmentCurve;
  directTrackModulation: boolean;
  directTrackModDepth: number;
  trackId: string;
  secondaryLayers: SecondaryAtmosphereLayer[];
  spatialOrbitEnabled: boolean;
  spatialOrbitSpeed: SpatialOrbitSpeed;
  breathPacer: BreathPacerMode;
  breathPhaseChime: boolean;
  breathHaptics: boolean;         // eyes-closed Android/mobile vibration cues on breath transitions
  sleepFadeEnabled: boolean;      // silky 3-minute exponential audio sleep fadeout at session end
  carrierVolume: number;
  entrainmentVolume: number;
  ambientVolume: number;
  masterVolume: number;
  visualMode: VisualShaderMode;
  sacredGeometryForm: SacredGeometryForm;
  cymaticMedium: CymaticMedium;
  cymaticGeometry: CymaticGeometry;
  cymaticPlateFinish: CymaticPlateFinish;
  cymaticMusicRipples: boolean;
  cymaticScale: number;           // 0.5..6.0 virtual plate scale / zoom
  cymaticAutoScale: boolean;      // seamless meditative 0.85x..4.2x cosine scale breathing
  visualSymmetry: number;         // 4..12
  visualFlowSpeed: VisualFlowSpeed;
  visualPalette: VisualPaletteId;
  visualAutoMorph: boolean;
  cymaticOverlay: number;         // 0..1 optional standing-wave overlay in Fractal mode
  baseHue: number;
  autoLightJourney: boolean;      // stage-based automatic hue/warmth/luminance journey
  visualPulseDepth: number;
}

export interface GuidedIntention {
  id: string;
  hzBadge: string;
  title: string;
  subtitle: string;
  bandLabel: string;
  categories: BrainwaveStateId[];
  defaultSceneLabel: string;
  accentColor: string;
  config: Partial<SessionConfig>;
}

/** 32 × 7.83 Hz = 250.56 Hz — warm, lush audible 5th-octave harmonic of Schumann Earth resonance. */
export const SCHUMANN_MOD_HZ = 7.83;
export const SCHUMANN_AUDIBLE_CARRIER_HZ = 250.56;

export const INTENTION_FILTERS: ReadonlyArray<{ id: IntentionCategoryFilter; label: string }> = [
  { id: 'all', label: 'All (12)' },
  { id: 'my-sessions', label: 'My Sessions' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'delta', label: 'Sleep / Delta' },
  { id: 'theta', label: 'Meditation / Theta' },
  { id: 'alpha', label: 'Calm / Alpha' },
  { id: 'beta', label: 'Focus / Beta' },
  { id: 'gamma', label: 'Clarity / Gamma' },
];

export const BREATH_PACER_MODES: ReadonlyArray<{
  id: BreathPacerMode;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  { id: 'off', label: 'Off', shortLabel: 'Off', description: 'No guided breath pacer' },
  { id: 'coherence', label: 'Coherence 5.5–5.5', shortLabel: '5.5–5.5', description: 'Heart coherence resonance (5.5s in, 5.5s out)' },
  { id: 'box', label: 'Box 4–4–4–4', shortLabel: '4–4–4–4', description: 'Balanced calm focus (4s in, 4s hold, 4s out, 4s hold)' },
  { id: 'sleep-478', label: 'Sleep 4–7–8', shortLabel: '4–7–8', description: 'Parasympathetic relaxation (4s in, 7s hold, 8s out)' },
];

export interface BreathPacerState {
  active: boolean;
  value01: number; // 0 (exhaled) -> 1 (inhaled), cosine-eased
  phase: 'inhale' | 'hold-in' | 'exhale' | 'hold-out';
  phaseLabel: string;
  phaseIndex: number;
}

/** Smooth cosine-eased breath pacer evaluation driven by AudioContext / session elapsed time. */
export function evaluateBreathPacer(mode: BreathPacerMode, timeSec: number): BreathPacerState {
  if (mode === 'off') {
    return { active: false, value01: 0.5, phase: 'inhale', phaseLabel: '', phaseIndex: 0 };
  }

  const t = Math.max(0, timeSec);
  const ease = (u: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, u)));

  if (mode === 'coherence') {
    const cycle = 11.0; // 5.5s inhale + 5.5s exhale
    const cycleIdx = Math.floor(t / cycle);
    const local = t % cycle;
    if (local < 5.5) {
      return {
        active: true,
        value01: ease(local / 5.5),
        phase: 'inhale',
        phaseLabel: 'Inhale',
        phaseIndex: cycleIdx * 2,
      };
    }
    return {
      active: true,
      value01: 1.0 - ease((local - 5.5) / 5.5),
      phase: 'exhale',
      phaseLabel: 'Exhale',
      phaseIndex: cycleIdx * 2 + 1,
    };
  }

  if (mode === 'box') {
    const cycle = 16.0; // 4-4-4-4
    const cycleIdx = Math.floor(t / cycle);
    const local = t % cycle;
    if (local < 4.0) {
      return { active: true, value01: ease(local / 4.0), phase: 'inhale', phaseLabel: 'Inhale', phaseIndex: cycleIdx * 4 };
    }
    if (local < 8.0) {
      return { active: true, value01: 1.0, phase: 'hold-in', phaseLabel: 'Hold', phaseIndex: cycleIdx * 4 + 1 };
    }
    if (local < 12.0) {
      return { active: true, value01: 1.0 - ease((local - 8.0) / 4.0), phase: 'exhale', phaseLabel: 'Exhale', phaseIndex: cycleIdx * 4 + 2 };
    }
    return { active: true, value01: 0.0, phase: 'hold-out', phaseLabel: 'Hold', phaseIndex: cycleIdx * 4 + 3 };
  }

  // sleep-478: 4s inhale, 7s hold, 8s exhale (19s total)
  const cycle = 19.0;
  const cycleIdx = Math.floor(t / cycle);
  const local = t % cycle;
  if (local < 4.0) {
    return { active: true, value01: ease(local / 4.0), phase: 'inhale', phaseLabel: 'Inhale', phaseIndex: cycleIdx * 3 };
  }
  if (local < 11.0) {
    return { active: true, value01: 1.0, phase: 'hold-in', phaseLabel: 'Hold', phaseIndex: cycleIdx * 3 + 1 };
  }
  return {
    active: true,
    value01: 1.0 - ease((local - 11.0) / 8.0),
    phase: 'exhale',
    phaseLabel: 'Exhale',
    phaseIndex: cycleIdx * 3 + 2,
  };
}

export const FREQUENCY_PRESETS: FrequencyPreset[] = [
  {
    id: 'schumann',
    hz: SCHUMANN_AUDIBLE_CARRIER_HZ,
    pairedModHz: SCHUMANN_MOD_HZ,
    label: '7.83 Hz',
    category: 'cosmic',
    tagline: 'Schumann · 250.56 Hz (32×) carrier',
    hue: 164,
  },
  { id: 'om', hz: 136.1, label: '136.1 Hz', category: 'cosmic', tagline: 'OM · Cosmic Earth Year', hue: 38 },
  { id: 'sol-174', hz: 174, label: '174 Hz', category: 'solfeggio', tagline: 'Deep Grounding & Relief', hue: 14 },
  { id: 'sol-285', hz: 285, label: '285 Hz', category: 'solfeggio', tagline: 'Cellular Restoration', hue: 28 },
  { id: 'sol-396', hz: 396, label: '396 Hz', category: 'solfeggio', tagline: 'Release Tension & Fear', hue: 44 },
  { id: 'sol-417', hz: 417, label: '417 Hz', category: 'solfeggio', tagline: 'Creative Renewal & Flow', hue: 88 },
  { id: 'sol-432', hz: 432, label: '432 Hz', category: 'solfeggio', tagline: 'Deep Stillness & Alignment', hue: 258 },
  { id: 'sol-528', hz: 528, label: '528 Hz', category: 'solfeggio', tagline: 'Heart Coherence & Harmony', hue: 184 },
  { id: 'sol-639', hz: 639, label: '639 Hz', category: 'solfeggio', tagline: 'Connection & Compassion', hue: 208 },
  { id: 'sol-741', hz: 741, label: '741 Hz', category: 'solfeggio', tagline: 'Mental Clarity & Detox', hue: 236 },
  { id: 'sol-852', hz: 852, label: '852 Hz', category: 'solfeggio', tagline: 'Inner Vision & Awakening', hue: 278 },
  { id: 'sol-963', hz: 963, label: '963 Hz', category: 'solfeggio', tagline: 'Gamma Awakening & Synthesis', hue: 308 },
];

export const BRAINWAVE_BANDS: readonly BrainwaveBandProfile[] = [
  {
    id: 'delta',
    label: 'Delta',
    range: '0.5–4 Hz',
    minHz: 0.8,
    maxHz: 4.0,
    defaultTarget: 2.2,
    startHz: 8.5,
    returnHz: 1.4,
    driftAmplitudeHz: 0.9,
    hue: 232,
    accentHex: '#818cf8',
    fadeToBlackOnSleep: true,
    description: 'Deep restorative sleep, stillness & fade-to-black descent',
  },
  {
    id: 'theta',
    label: 'Theta',
    range: '4–8 Hz',
    minHz: 4.2,
    maxHz: 7.8,
    defaultTarget: 5.8,
    startHz: 10.5,
    returnHz: 10.5,
    driftAmplitudeHz: 1.35,
    hue: 268,
    accentHex: '#a78bfa',
    fadeToBlackOnSleep: false,
    description: 'Dreamlike meditation, intuition & deep creative drift',
  },
  {
    id: 'alpha',
    label: 'Alpha',
    range: '8–13 Hz',
    minHz: 8.0,
    maxHz: 12.8,
    defaultTarget: 10.0,
    startHz: 12.2,
    returnHz: 10.8,
    driftAmplitudeHz: 1.4,
    hue: 184,
    accentHex: '#22d3ee',
    fadeToBlackOnSleep: false,
    description: 'Calm flow, relaxed coherence & effortless focus',
  },
  {
    id: 'beta',
    label: 'Beta',
    range: '13–30 Hz',
    minHz: 13.0,
    maxHz: 28.0,
    defaultTarget: 17.5,
    startHz: 11.5,
    returnHz: 11.0,
    driftAmplitudeHz: 3.2,
    hue: 38,
    accentHex: '#f5b44a',
    fadeToBlackOnSleep: false,
    description: 'Alert cognition, creative momentum & energized clarity',
  },
  {
    id: 'gamma',
    label: 'Gamma',
    range: '35–42 Hz',
    minHz: 35.0,
    maxHz: 42.0,
    defaultTarget: 40.0,
    startHz: 14.0,
    returnHz: 11.0,
    driftAmplitudeHz: 2.2,
    hue: 308,
    accentHex: '#e879f9',
    fadeToBlackOnSleep: false,
    description: 'Peak awareness, neural synchrony & lucid insight',
  },
] as const;

export function getBrainwaveBand(id: BrainwaveStateId): BrainwaveBandProfile {
  return BRAINWAVE_BANDS.find((b) => b.id === id) ?? BRAINWAVE_BANDS[2];
}

export function getEffectiveToneLayers(config: Pick<SessionConfig, 'carrierHz' | 'toneLayers'>): ToneLayer[] {
  if (Array.isArray(config.toneLayers) && config.toneLayers.length > 0) {
    return config.toneLayers.slice(0, 4).map((l, i) => ({
      id: l.id || `tone-${i}`,
      hz: Math.max(0.5, Math.min(20000, Number.isFinite(l.hz) ? l.hz : config.carrierHz)),
      level: Math.max(0, Math.min(1, Number.isFinite(l.level) ? l.level : 1)),
      enabled: l.enabled !== false,
      label: l.label,
    }));
  }
  return [
    {
      id: 'tone-0',
      hz: config.carrierHz,
      level: 1.0,
      enabled: true,
    },
  ];
}

export function withSingleCarrierTone(prev: SessionConfig, hz: number, label?: string): Partial<SessionConfig> {
  return {
    carrierHz: hz,
    toneLayers: [
      {
        id: prev.toneLayers?.[0]?.id || 'tone-0',
        hz,
        level: 1.0,
        enabled: true,
        label,
      },
    ],
  };
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  id: 'default-heart-alpha',
  name: '528 Hz Heart Coherence & Harmony',
  durationSec: 1200,
  carrierHz: 528,
  toneLayers: [{ id: 'tone-0', hz: 528, level: 1.0, enabled: true }],
  voicing: 'harmonic',
  keyLockHarmonics: false,
  brainwaveState: 'alpha',
  dynamicDrift: true,
  entrainmentMode: 'isochronic',
  entrainmentCurve: {
    startHz: 12.0,
    targetHz: 9.8,
    returnHz: 10.8,
    rampInPct: 18,
    holdPct: 67,
    rampOutPct: 15,
  },
  directTrackModulation: true,
  directTrackModDepth: 0.25,
  trackId: 'scene-ocean',
  secondaryLayers: [],
  spatialOrbitEnabled: false,
  spatialOrbitSpeed: 'gentle',
  breathPacer: 'off',
  breathPhaseChime: false,
  breathHaptics: false,
  sleepFadeEnabled: false,
  carrierVolume: 0.36,
  entrainmentVolume: 0.3,
  ambientVolume: 0.62,
  masterVolume: 0.82,
  visualMode: 'fractal',
  sacredGeometryForm: 'flower',
  cymaticMedium: 'water',
  cymaticGeometry: 'circle',
  cymaticPlateFinish: 'obsidian-brass',
  cymaticMusicRipples: true,
  cymaticScale: 1.0,
  cymaticAutoScale: false,
  visualSymmetry: 6,
  visualFlowSpeed: 'medium',
  visualPalette: 'sync',
  visualAutoMorph: false,
  cymaticOverlay: 0,
  baseHue: 184,
  autoLightJourney: true,
  visualPulseDepth: 0.22,
};

/** Full 12-Card Healing Frequency Intention Library. */
export const GUIDED_INTENTIONS: GuidedIntention[] = [
  {
    id: 'sol-174-grounding',
    hzBadge: '174 Hz',
    title: 'Deep Grounding & Relief',
    subtitle: 'Soothing sub-octave foundation for physical ease & nervous system calm',
    bandLabel: 'Delta / Theta',
    categories: ['delta', 'theta'],
    defaultSceneLabel: 'Warm Fireside Hearth',
    accentColor: '#fb7185',
    config: {
      name: '174 Hz Deep Grounding & Relief',
      carrierHz: 174,
      voicing: 'sub-octave',
      brainwaveState: 'theta',
      dynamicDrift: true,
      entrainmentMode: 'binaural',
      entrainmentCurve: { startHz: 9.5, targetHz: 4.5, returnHz: 10.5, rampInPct: 20, holdPct: 65, rampOutPct: 15 },
      baseHue: 14,
      visualMode: 'ganzfeld',
      trackId: 'scene-hearth',
    },
  },
  {
    id: 'sol-285-restoration',
    hzBadge: '285 Hz',
    title: 'Cellular Restoration',
    subtitle: 'Warm regenerative Theta waves over an alpine stream & breeze',
    bandLabel: 'Theta · 5.5 Hz',
    categories: ['theta'],
    defaultSceneLabel: 'Mountain Creek & Breeze',
    accentColor: '#fb923c',
    config: {
      name: '285 Hz Cellular Restoration',
      carrierHz: 285,
      voicing: 'harmonic',
      brainwaveState: 'theta',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 10.5, targetHz: 5.5, returnHz: 10.5, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 28,
      visualMode: 'cymatic',
      trackId: 'scene-creek',
    },
  },
  {
    id: 'sol-396-release',
    hzBadge: '396 Hz',
    title: 'Release Tension & Fear',
    subtitle: 'Let go of stored stress inside gentle rain wash & Theta drift',
    bandLabel: 'Theta · 6.0 Hz',
    categories: ['theta'],
    defaultSceneLabel: 'Forest Rain & Canopy',
    accentColor: '#fbbf24',
    config: {
      name: '396 Hz Release Tension & Fear',
      carrierHz: 396,
      voicing: 'harmonic',
      brainwaveState: 'theta',
      dynamicDrift: true,
      entrainmentMode: 'binaural',
      entrainmentCurve: { startHz: 10.5, targetHz: 6.0, returnHz: 10.5, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 44,
      visualMode: 'fractal',
      trackId: 'scene-rain',
    },
  },
  {
    id: 'sol-417-renewal',
    hzBadge: '417 Hz',
    title: 'Creative Renewal & Flow',
    subtitle: 'Vibrant Beta rhythmic momentum paired with sparkling mountain creek',
    bandLabel: 'Beta · 16.5 Hz',
    categories: ['beta'],
    defaultSceneLabel: 'Mountain Creek & Breeze',
    accentColor: '#a3e635',
    config: {
      name: '417 Hz Creative Renewal & Flow',
      carrierHz: 417,
      voicing: 'harmonic',
      brainwaveState: 'beta',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 11.5, targetHz: 16.5, returnHz: 11.0, rampInPct: 16, holdPct: 69, rampOutPct: 15 },
      baseHue: 88,
      visualMode: 'volumetric',
      trackId: 'scene-creek',
    },
  },
  {
    id: 'sol-432-stillness',
    hzBadge: '432 Hz',
    title: 'Deep Stillness & Alignment',
    subtitle: 'Natural 432 Hz resonance bathed in generative Tibetan singing bowls',
    bandLabel: 'Theta · 5.8 Hz',
    categories: ['theta'],
    defaultSceneLabel: 'Tibetan Singing Bowls',
    accentColor: '#a78bfa',
    config: {
      name: '432 Hz Deep Stillness & Alignment',
      carrierHz: 432,
      voicing: 'harmonic',
      brainwaveState: 'theta',
      dynamicDrift: true,
      entrainmentMode: 'binaural',
      entrainmentCurve: { startHz: 10.5, targetHz: 5.8, returnHz: 10.5, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 258,
      visualMode: 'sacred',
      trackId: 'scene-bowls',
    },
  },
  {
    id: 'sol-528-heart',
    hzBadge: '528 Hz',
    title: 'Heart Coherence & Harmony',
    subtitle: 'Luminous 528 Hz Alpha resonance over slow-rolling night ocean surf',
    bandLabel: 'Alpha · 9.8 Hz',
    categories: ['alpha'],
    defaultSceneLabel: 'Night Ocean Surf',
    accentColor: '#22d3ee',
    config: {
      name: '528 Hz Heart Coherence & Harmony',
      carrierHz: 528,
      voicing: 'harmonic',
      brainwaveState: 'alpha',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 12.0, targetHz: 9.8, returnHz: 10.8, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 184,
      visualMode: 'cymatic',
      trackId: 'scene-ocean',
    },
  },
  {
    id: 'sol-639-compassion',
    hzBadge: '639 Hz',
    title: 'Connection & Compassion',
    subtitle: 'Open-hearted Alpha warmth nestled by a glowing fireside hearth',
    bandLabel: 'Alpha · 10.2 Hz',
    categories: ['alpha'],
    defaultSceneLabel: 'Warm Fireside Hearth',
    accentColor: '#38bdf8',
    config: {
      name: '639 Hz Connection & Compassion',
      carrierHz: 639,
      voicing: 'harmonic',
      brainwaveState: 'alpha',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 12.0, targetHz: 10.2, returnHz: 10.8, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 208,
      visualMode: 'cymatic',
      trackId: 'scene-hearth',
    },
  },
  {
    id: 'sol-741-clarity',
    hzBadge: '741 Hz',
    title: 'Mental Clarity & Detox',
    subtitle: 'Crisp Beta/Alpha focus sweep accompanied by forest rain & canopy',
    bandLabel: 'Beta / Alpha',
    categories: ['beta', 'alpha'],
    defaultSceneLabel: 'Forest Rain & Canopy',
    accentColor: '#60a5fa',
    config: {
      name: '741 Hz Mental Clarity & Detox',
      carrierHz: 741,
      voicing: 'pure',
      brainwaveState: 'beta',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 11.5, targetHz: 15.0, returnHz: 10.8, rampInPct: 16, holdPct: 69, rampOutPct: 15 },
      baseHue: 236,
      visualMode: 'volumetric',
      trackId: 'scene-rain',
    },
  },
  {
    id: 'sol-852-vision',
    hzBadge: '852 Hz',
    title: 'Inner Vision & Awakening',
    subtitle: 'Expansive Theta-to-Gamma insight inside a vast deep-space cathedral',
    bandLabel: 'Theta / Gamma',
    categories: ['theta', 'gamma'],
    defaultSceneLabel: 'Deep Space Cathedral',
    accentColor: '#c084fc',
    config: {
      name: '852 Hz Inner Vision & Awakening',
      carrierHz: 852,
      voicing: 'harmonic',
      brainwaveState: 'theta',
      dynamicDrift: true,
      entrainmentMode: 'binaural',
      entrainmentCurve: { startHz: 11.0, targetHz: 6.4, returnHz: 10.8, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 278,
      visualMode: 'nebula',
      trackId: 'scene-space',
    },
  },
  {
    id: 'sol-963-gamma',
    hzBadge: '963 Hz',
    title: 'Gamma Awakening & Synthesis',
    subtitle: '40 Hz lucid neural synchrony layered with cathedral harmonic fifths',
    bandLabel: 'Gamma · 40 Hz',
    categories: ['gamma'],
    defaultSceneLabel: 'Deep Space Cathedral',
    accentColor: '#e879f9',
    config: {
      name: '963 Hz Gamma Awakening & Synthesis',
      carrierHz: 963,
      voicing: 'pure',
      brainwaveState: 'gamma',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 14.0, targetHz: 40.0, returnHz: 11.0, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 308,
      visualMode: 'cymatic',
      trackId: 'scene-space',
    },
  },
  {
    id: 'om-136-sleep',
    hzBadge: '136.1 Hz',
    title: 'OM Restorative Sleep',
    subtitle: 'Cosmic Earth OM sub-octave descending into Delta with Fade-to-Black',
    bandLabel: 'Delta · 2.0 Hz',
    categories: ['delta'],
    defaultSceneLabel: 'Night Ocean Surf',
    accentColor: '#818cf8',
    config: {
      name: '136.1 Hz OM Restorative Sleep',
      carrierHz: 136.1,
      voicing: 'sub-octave',
      brainwaveState: 'delta',
      dynamicDrift: true,
      entrainmentMode: 'binaural',
      entrainmentCurve: { startHz: 8.5, targetHz: 2.0, returnHz: 1.2, rampInPct: 24, holdPct: 61, rampOutPct: 15 },
      baseHue: 232,
      visualMode: 'ganzfeld',
      trackId: 'scene-ocean',
    },
  },
  {
    id: 'schumann-783-earth',
    hzBadge: '7.83 Hz',
    title: 'Schumann Earth Grounding',
    subtitle: '250.56 Hz (32× Schumann) harmonic carrier locked to 7.83 Hz Earth pulse',
    bandLabel: 'Alpha / Theta · 7.83 Hz',
    categories: ['alpha', 'theta'],
    defaultSceneLabel: 'Forest Rain & Canopy',
    accentColor: '#34d399',
    config: {
      name: '7.83 Hz Schumann Earth Grounding',
      carrierHz: SCHUMANN_AUDIBLE_CARRIER_HZ,
      voicing: 'harmonic',
      brainwaveState: 'alpha',
      dynamicDrift: true,
      entrainmentMode: 'isochronic',
      entrainmentCurve: { startHz: 11.0, targetHz: SCHUMANN_MOD_HZ, returnHz: 10.5, rampInPct: 18, holdPct: 67, rampOutPct: 15 },
      baseHue: 164,
      visualMode: 'aurora',
      trackId: 'scene-rain',
    },
  },
];

export interface EvaluateCurveOptions {
  dynamicDrift?: boolean;
  brainwaveState?: BrainwaveStateId;
}

/**
 * Evaluate the multi-stage brainwave entrainment curve at normalized progress [0..1].
 * When `dynamicDrift` is enabled, layers smooth incommensurate golden-ratio undulations
 * inside the chosen brainwave band so 20–30 minute sessions never sit on a flat plateau.
 */
export function evaluateEntrainmentHz(
  curve: EntrainmentCurve,
  progress01: number,
  options: EvaluateCurveOptions = {}
): number {
  const p = Math.max(0, Math.min(1, progress01));
  const totalPct = Math.max(1, curve.rampInPct + curve.holdPct + curve.rampOutPct);
  const rIn = curve.rampInPct / totalPct;
  const holdEnd = (curve.rampInPct + curve.holdPct) / totalPct;

  let baseHz: number;
  let driftWindow = 0;

  if (rIn > 0 && p < rIn) {
    const t = p / rIn;
    const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
    baseHz = curve.startHz + (curve.targetHz - curve.startHz) * smooth;
    driftWindow = smooth * 0.35;
  } else if (p <= holdEnd || holdEnd >= 1) {
    baseHz = curve.targetHz;
    const holdSpan = Math.max(0.001, holdEnd - rIn);
    const u = (p - rIn) / holdSpan;
    const deepeningDip = -Math.sin(Math.PI * Math.pow(u, 1.15)) * 0.45;
    driftWindow = 1.0;
    if (options.dynamicDrift) {
      const band = options.brainwaveState ? getBrainwaveBand(options.brainwaveState) : null;
      const amp = band ? band.driftAmplitudeHz : Math.max(0.6, curve.targetHz * 0.16);
      baseHz += deepeningDip * amp;
    }
  } else {
    const t = (p - holdEnd) / Math.max(0.0001, 1 - holdEnd);
    const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
    baseHz = curve.targetHz + (curve.returnHz - curve.targetHz) * smooth;
    driftWindow = (1 - smooth) * 0.35;
  }

  if (!options.dynamicDrift || driftWindow <= 0.001) {
    return Math.max(0.5, baseHz);
  }

  const band = options.brainwaveState ? getBrainwaveBand(options.brainwaveState) : null;
  const amp = band ? band.driftAmplitudeHz : Math.max(0.6, curve.targetHz * 0.16);

  const phi = 1.61803398875;
  const sqrt2 = 1.41421356237;
  const euler = 2.71828182846;
  const wave =
    0.52 * Math.sin(p * Math.PI * 2 * (3.0 * phi) + 0.4) +
    0.31 * Math.cos(p * Math.PI * 2 * (5.0 * sqrt2) - 1.1) +
    0.17 * Math.sin(p * Math.PI * 2 * (4.0 * euler) + 2.3);

  let drifted = baseHz + wave * amp * driftWindow;

  if (band && p >= rIn && p <= holdEnd) {
    drifted = Math.max(band.minHz, Math.min(band.maxHz, drifted));
  }

  return Math.max(0.5, drifted);
}

export interface AutoLightJourneyFrame {
  hueDeg: number;
  saturation01: number;
  luminance01: number;
  stage: 'ramp-in' | 'hold' | 'return';
  stageLabel: string;
}

function lerpHueShortest(fromDeg: number, toDeg: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const delta = ((toDeg - fromDeg + 540) % 360) - 180;
  return (((fromDeg + delta * clamped) % 360) + 360) % 360;
}

/**
 * Evaluate the Laxman-inspired stage-based Auto Light Journey across a session's
 * Start (Ramp-In) -> Target (Hold) -> Return entrainment curve:
 *   - Ramp-In: warm amber/gold settling (38°) gently cooling into the band's resonance anchor
 *   - Hold: deep resonant palette drift (indigo/violet/emerald/cyan) with slow continuous breathing
 *   - Return: soft radiant sunrise/cyan awakening (or serene Fade-to-Black cooling for Delta/Sleep)
 */
export function evaluateAutoLightJourney(
  curve: EntrainmentCurve,
  progress01: number,
  options: {
    brainwaveState: BrainwaveStateId;
    timeSec?: number;
    breath01?: number;
    breathActive?: boolean;
  }
): AutoLightJourneyFrame {
  const p = Math.max(0, Math.min(1, progress01));
  const totalPct = Math.max(1, curve.rampInPct + curve.holdPct + curve.rampOutPct);
  const rIn = curve.rampInPct / totalPct;
  const holdEnd = (curve.rampInPct + curve.holdPct) / totalPct;
  const timeSec = options.timeSec ?? 0;
  const breathGlow = options.breathActive ? ((options.breath01 ?? 0.5) - 0.5) * 0.08 : 0;

  // Per-brainwave resonant color palettes (arrival warm amber -> hold sanctuary A/B -> return awakening)
  const paletteByBand: Record<
    BrainwaveStateId,
    { settleHue: number; holdHueA: number; holdHueB: number; returnHue: number; sleepFade: boolean }
  > = {
    delta: { settleHue: 34, holdHueA: 244, holdHueB: 268, returnHue: 232, sleepFade: true },
    theta: { settleHue: 38, holdHueA: 268, holdHueB: 174, returnHue: 46, sleepFade: false },
    alpha: { settleHue: 40, holdHueA: 162, holdHueB: 214, returnHue: 192, sleepFade: false },
    beta: { settleHue: 38, holdHueA: 202, holdHueB: 168, returnHue: 44, sleepFade: false },
    gamma: { settleHue: 42, holdHueA: 288, holdHueB: 194, returnHue: 186, sleepFade: false },
  };
  const pal = paletteByBand[options.brainwaveState] ?? paletteByBand.alpha;

  // Slow continuous incommensurate hue drift so visuals feel alive even during steady hold
  const slowDrift =
    8.5 * Math.sin(timeSec * 0.042 + p * Math.PI * 2) +
    4.5 * Math.cos(timeSec * 0.027 * 1.61803398875);

  let hueDeg: number;
  let saturation01: number;
  let luminance01: number;
  let stage: AutoLightJourneyFrame['stage'];
  let stageLabel: string;

  if (rIn > 0 && p < rIn) {
    stage = 'ramp-in';
    stageLabel = 'Ramp-In';
    const t = p / rIn;
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
    hueDeg = lerpHueShortest(pal.settleHue, pal.holdHueA, ease) + slowDrift * 0.45;
    saturation01 = 0.84 + 0.10 * ease;
    luminance01 = 0.92 - 0.06 * ease;
  } else if (p <= holdEnd || holdEnd >= 1) {
    stage = 'hold';
    stageLabel = 'Hold';
    const holdSpan = Math.max(0.001, holdEnd - rIn);
    const u = (p - rIn) / holdSpan;
    const wave = 0.5 - 0.5 * Math.cos(Math.PI * 2 * u * 0.75);
    hueDeg = lerpHueShortest(pal.holdHueA, pal.holdHueB, wave) + slowDrift;
    saturation01 = 0.94;
    luminance01 = 0.86 + 0.06 * Math.sin(u * Math.PI);
  } else {
    stage = 'return';
    stageLabel = pal.sleepFade ? 'Sleep Fade' : 'Return';
    const t = (p - holdEnd) / Math.max(0.0001, 1 - holdEnd);
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
    const holdExitHue = lerpHueShortest(pal.holdHueA, pal.holdHueB, 0.5 - 0.5 * Math.cos(Math.PI * 1.5));
    hueDeg = lerpHueShortest(holdExitHue, pal.returnHue, ease) + slowDrift * (1 - ease * 0.6);
    saturation01 = pal.sleepFade ? 0.86 - 0.16 * ease : 0.90 - 0.06 * ease;
    luminance01 = pal.sleepFade ? 0.84 - 0.48 * ease : 0.88 + 0.12 * ease;
  }

  return {
    hueDeg: ((hueDeg % 360) + 360) % 360,
    saturation01: Math.max(0.55, Math.min(1, saturation01)),
    luminance01: Math.max(0.28, Math.min(1, luminance01 + breathGlow)),
    stage,
    stageLabel,
  };
}

// ============================================================================
// Wave A (v2.2) Helpers: Key-Lock Harmonics, Sleep Sanctuary, Haptic Breath
// ============================================================================

export interface KeyLockAlignment {
  musicalKey: string | null;
  tonicName: string | null;
  referenceA4Hz: number;
  originalHz: number;
  alignedHz: number;
  rootHz: number;
  fifthHz: number;
  subOctaveHz: number;
  intervalLabel: 'Root (1:1)' | 'Perfect 5th (3:2)' | 'Sub-Octave (1:2)' | 'Warm Just Voicing';
  centsOffset: number;
}

const KEY_SEMITONE_MAP: Record<string, number> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
};

/**
 * Aligns a carrier frequency gently to the active R2 suite's musical key using consonant
 * just-intonation intervals (Root 1:1, Perfect Fifth 3:2, or Sub-Octave 1:2) while preserving
 * the octave register of `baseHz`. Falls back to pure warm just-voicing when no key is active.
 */
export function computeKeyLockAlignment(baseHz: number, musicalKey?: string | null): KeyLockAlignment {
  const safeHz = Math.max(20, Math.min(20000, Number.isFinite(baseHz) ? baseHz : 528));
  const refA4 = Math.abs(safeHz - 432) < 1.5 ? 432 : 440;

  if (!musicalKey || !musicalKey.trim()) {
    return {
      musicalKey: null,
      tonicName: null,
      referenceA4Hz: refA4,
      originalHz: safeHz,
      alignedHz: Number(safeHz.toFixed(2)),
      rootHz: Number(safeHz.toFixed(2)),
      fifthHz: Number((safeHz * 1.5).toFixed(2)),
      subOctaveHz: Number((safeHz * 0.5).toFixed(2)),
      intervalLabel: 'Warm Just Voicing',
      centsOffset: 0,
    };
  }

  const m = /^\s*([A-Ga-g][#bB]?)/.exec(musicalKey);
  const rawTonic = m ? m[1].toUpperCase() : null;
  const semitone = rawTonic && rawTonic in KEY_SEMITONE_MAP ? KEY_SEMITONE_MAP[rawTonic] : null;
  if (semitone === null || !rawTonic) {
    return computeKeyLockAlignment(safeHz, null);
  }

  // Compute tonic in octave 4 relative to A4 (semitone 9)
  const tonicOct4 = refA4 * Math.pow(2, (semitone - 9) / 12);

  // Find the closest octave-shifted tonic (root) to safeHz
  const octShift = Math.round(Math.log2(safeHz / tonicOct4));
  const rootHz = tonicOct4 * Math.pow(2, octShift);
  const subOctaveHz = rootHz * 0.5;
  // Just-intonation Perfect Fifth (3:2) in the closest octave to safeHz
  const fifthBase = rootHz * 1.5;
  const fifthLow = fifthBase * 0.5;
  const fifthHz =
    Math.abs(Math.log2(safeHz / fifthBase)) <= Math.abs(Math.log2(safeHz / fifthLow))
      ? fifthBase
      : fifthLow;

  const candidates: Array<{
    hz: number;
    label: KeyLockAlignment['intervalLabel'];
    cents: number;
  }> = [
    { hz: rootHz, label: 'Root (1:1)', cents: 1200 * Math.log2(rootHz / safeHz) },
    { hz: fifthHz, label: 'Perfect 5th (3:2)', cents: 1200 * Math.log2(fifthHz / safeHz) },
    { hz: subOctaveHz, label: 'Sub-Octave (1:2)', cents: 1200 * Math.log2(subOctaveHz / safeHz) },
  ];

  // Pick the closest consonant interval (with slight preference for Root/5th over large octave drops)
  candidates.sort((a, b) => Math.abs(a.cents) - Math.abs(b.cents));
  const best = candidates[0];

  const tonicDisplay = rawTonic.length === 2 && rawTonic[1] === 'B' ? `${rawTonic[0]}b` : rawTonic;
  return {
    musicalKey: musicalKey.trim(),
    tonicName: tonicDisplay,
    referenceA4Hz: refA4,
    originalHz: safeHz,
    alignedHz: Number(best.hz.toFixed(2)),
    rootHz: Number(rootHz.toFixed(2)),
    fifthHz: Number(fifthHz.toFixed(2)),
    subOctaveHz: Number(subOctaveHz.toFixed(2)),
    intervalLabel: best.label,
    centsOffset: Number(best.cents.toFixed(1)),
  };
}

/** Smooth 3-minute exponential perceptual sleep fadeout multiplier in [0.0001..1]. */
export const SLEEP_FADE_WINDOW_SEC = 180;

export function computeSleepFadeGain(
  remainingSec: number,
  fadeWindowSec = SLEEP_FADE_WINDOW_SEC
): number {
  const safeWindow = Math.max(1, fadeWindowSec);
  if (!Number.isFinite(remainingSec) || remainingSec >= safeWindow) return 1.0;
  if (remainingSec <= 0) return 0.0001;
  const u = remainingSec / safeWindow; // 1 -> 0
  // Exponential perceptual loudness glide (~ -60 dB at u = 0)
  const expGain = Math.exp(-4.6 * (1 - u)) * u;
  return Math.max(0.0001, Math.min(1.0, expGain));
}

/**
 * Pure wake-lock policy: hold Screen Wake Lock strictly while a session is actively playing,
 * and always release it cleanly once playback finishes (including in Dark & Sleep Blackout modes).
 */
export function shouldHoldWakeLock(
  isPlaying: boolean,
  _visualMode?: VisualShaderMode,
  _sleepBlackout = false
): boolean {
  return Boolean(isPlaying);
}

/** Distinct, feather-soft Android/mobile vibration patterns synced to Breath Pacer transitions. */
export function getBreathHapticPattern(phase: BreathPacerState['phase']): number[] {
  switch (phase) {
    case 'inhale':
      return [28, 55, 48]; // gentle rising double-pulse
    case 'hold-in':
      return [18]; // feather-light single tap
    case 'exhale':
      return [22]; // calm single release pulse
    case 'hold-out':
      return [14]; // whisper grounding tap
  }
}

export function supportsHapticVibration(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

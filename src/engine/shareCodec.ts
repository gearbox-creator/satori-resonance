import {
  DEFAULT_SESSION_CONFIG,
  getEffectiveToneLayers,
  type BreathPacerMode,
  type BrainwaveStateId,
  type CymaticGeometry,
  type CymaticMedium,
  type CymaticPlateFinish,
  type EntrainmentMode,
  type SacredGeometryForm,
  type SecondaryAtmosphereLayer,
  type SessionConfig,
  type SpatialOrbitSpeed,
  type ToneLayer,
  type VisualFlowSpeed,
  type VisualPaletteId,
  type VisualShaderMode,
  type VoicingMode,
} from '../data/presets';

interface CompactRecipeV1 {
  v: 1;
  n: string;
  d: number;
  c: number;
  tl?: Array<[number, number, boolean]>;
  vo: VoicingMode;
  kl?: boolean;
  st: BrainwaveStateId;
  dr: boolean;
  em: EntrainmentMode;
  ec: [number, number, number, number, number, number];
  dm: boolean;
  dd: number;
  tk: string;
  sl: Array<[string, number, boolean]>;
  so: boolean;
  ss: SpatialOrbitSpeed;
  bp: BreathPacerMode;
  bc: boolean;
  bh?: boolean;
  sf?: boolean;
  vol: [number, number, number, number];
  vm: VisualShaderMode;
  sg?: SacredGeometryForm;
  cm?: CymaticMedium;
  cg?: CymaticGeometry;
  cpf?: CymaticPlateFinish;
  cr?: boolean;
  cs?: number;
  cas?: boolean;
  vs: number;
  vf: VisualFlowSpeed;
  vp: VisualPaletteId;
  va: boolean;
  co?: number;
  hu: number;
  alj?: boolean;
  pd: number;
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * Serialize the active session recipe into a compact `#preset=<base64url>` hash string.
 * Note: local-only trackId `'local'` gracefully maps to `'scene-ocean'` so shared links play immediately for recipients.
 */
export function encodePresetHash(config: SessionConfig): string {
  const tones = getEffectiveToneLayers(config);
  const payload: CompactRecipeV1 = {
    v: 1,
    n: config.name.slice(0, 60),
    d: Math.round(config.durationSec),
    c: Number(config.carrierHz.toFixed(2)),
    ...(tones.length > 1 || Math.abs(tones[0].level - 1) > 0.01
      ? {
          tl: tones
            .slice(0, 4)
            .map((t) => [Number(t.hz.toFixed(2)), Number(t.level.toFixed(2)), t.enabled]),
        }
      : {}),
    vo: config.voicing,
    ...(config.keyLockHarmonics ? { kl: true } : {}),
    st: config.brainwaveState,
    dr: config.dynamicDrift,
    em: config.entrainmentMode,
    ec: [
      config.entrainmentCurve.startHz,
      config.entrainmentCurve.targetHz,
      config.entrainmentCurve.returnHz,
      config.entrainmentCurve.rampInPct,
      config.entrainmentCurve.holdPct,
      config.entrainmentCurve.rampOutPct,
    ],
    dm: config.directTrackModulation,
    dd: Number(config.directTrackModDepth.toFixed(2)),
    tk: config.trackId === 'local' ? 'scene-ocean' : config.trackId,
    sl: config.secondaryLayers.slice(0, 2).map((l) => [l.sceneId, Number(l.volume.toFixed(2)), l.enabled]),
    so: config.spatialOrbitEnabled,
    ss: config.spatialOrbitSpeed,
    bp: config.breathPacer,
    bc: config.breathPhaseChime,
    ...(config.breathHaptics ? { bh: true } : {}),
    ...(config.sleepFadeEnabled ? { sf: true } : {}),
    vol: [
      Number(config.carrierVolume.toFixed(2)),
      Number(config.entrainmentVolume.toFixed(2)),
      Number(config.ambientVolume.toFixed(2)),
      Number(config.masterVolume.toFixed(2)),
    ],
    vm: config.visualMode,
    sg: config.sacredGeometryForm,
    cm: config.cymaticMedium,
    cg: config.cymaticGeometry,
    ...(config.cymaticPlateFinish && config.cymaticPlateFinish !== 'obsidian-brass'
      ? { cpf: config.cymaticPlateFinish }
      : {}),
    cr: config.cymaticMusicRipples,
    cs: Number((config.cymaticScale ?? 1.0).toFixed(2)),
    ...(config.cymaticAutoScale ? { cas: true } : {}),
    vs: config.visualSymmetry,
    vf: config.visualFlowSpeed,
    vp: config.visualPalette,
    va: config.visualAutoMorph,
    ...(config.cymaticOverlay > 0.005 ? { co: Number(config.cymaticOverlay.toFixed(2)) } : {}),
    hu: Math.round(config.baseHue),
    ...(config.autoLightJourney === false ? { alj: false } : {}),
    pd: Number(config.visualPulseDepth.toFixed(2)),
  };

  return `#preset=${toBase64Url(JSON.stringify(payload))}`;
}

/** Decode a `#preset=<base64url>` URL hash back into a validated SessionConfig. */
export function decodePresetHash(hash: string): SessionConfig | null {
  const match = hash.match(/preset=([A-Za-z0-9_-]+)/);
  if (!match) return null;

  try {
    const raw = JSON.parse(fromBase64Url(match[1])) as Partial<CompactRecipeV1>;
    if (!raw || raw.v !== 1 || typeof raw.c !== 'number' || !Array.isArray(raw.ec) || raw.ec.length < 6) {
      return null;
    }

    const secondaryLayers: SecondaryAtmosphereLayer[] = Array.isArray(raw.sl)
      ? raw.sl.slice(0, 2).map((entry, idx) => ({
          id: `shared-layer-${idx}-${Date.now()}`,
          sceneId: typeof entry[0] === 'string' ? entry[0] : 'scene-rain',
          volume: typeof entry[1] === 'number' ? Math.max(0, Math.min(1, entry[1])) : 0.35,
          enabled: Boolean(entry[2]),
        }))
      : [];

    const vol = Array.isArray(raw.vol) && raw.vol.length >= 4 ? raw.vol : [0.36, 0.3, 0.62, 0.82];
    const primaryHz = Math.max(0.5, Math.min(20000, raw.c));
    const toneLayers: ToneLayer[] =
      Array.isArray(raw.tl) && raw.tl.length > 0
        ? raw.tl.slice(0, 4).map((entry, idx) => ({
            id: `tone-${idx}`,
            hz: typeof entry[0] === 'number' ? Math.max(0.5, Math.min(20000, entry[0])) : primaryHz,
            level: typeof entry[1] === 'number' ? Math.max(0, Math.min(1, entry[1])) : 0.8,
            enabled: Boolean(entry[2]),
          }))
        : [{ id: 'tone-0', hz: primaryHz, level: 1.0, enabled: true }];

    return {
      ...DEFAULT_SESSION_CONFIG,
      id: `shared-${Date.now()}`,
      name: typeof raw.n === 'string' && raw.n.trim() ? raw.n.trim().slice(0, 60) : DEFAULT_SESSION_CONFIG.name,
      durationSec: typeof raw.d === 'number' ? Math.max(60, Math.min(7200, Math.round(raw.d))) : DEFAULT_SESSION_CONFIG.durationSec,
      carrierHz: toneLayers[0]?.hz ?? primaryHz,
      toneLayers,
      voicing: raw.vo ?? DEFAULT_SESSION_CONFIG.voicing,
      keyLockHarmonics: Boolean(raw.kl),
      brainwaveState: raw.st ?? DEFAULT_SESSION_CONFIG.brainwaveState,
      dynamicDrift: typeof raw.dr === 'boolean' ? raw.dr : true,
      entrainmentMode: raw.em ?? DEFAULT_SESSION_CONFIG.entrainmentMode,
      entrainmentCurve: {
        startHz: raw.ec[0],
        targetHz: raw.ec[1],
        returnHz: raw.ec[2],
        rampInPct: raw.ec[3],
        holdPct: raw.ec[4],
        rampOutPct: raw.ec[5],
      },
      directTrackModulation: typeof raw.dm === 'boolean' ? raw.dm : true,
      directTrackModDepth: typeof raw.dd === 'number' ? Math.max(0, Math.min(1, raw.dd)) : 0.25,
      trackId: typeof raw.tk === 'string' && raw.tk ? raw.tk : 'scene-ocean',
      secondaryLayers,
      spatialOrbitEnabled: Boolean(raw.so),
      spatialOrbitSpeed: raw.ss ?? 'gentle',
      breathPacer: raw.bp ?? 'off',
      breathPhaseChime: Boolean(raw.bc),
      breathHaptics: Boolean(raw.bh),
      sleepFadeEnabled: Boolean(raw.sf),
      carrierVolume: Math.max(0, Math.min(1, vol[0])),
      entrainmentVolume: Math.max(0, Math.min(1, vol[1])),
      ambientVolume: Math.max(0, Math.min(1, vol[2])),
      masterVolume: Math.max(0, Math.min(1, vol[3])),
      visualMode: raw.vm ?? DEFAULT_SESSION_CONFIG.visualMode,
      sacredGeometryForm: raw.sg ?? DEFAULT_SESSION_CONFIG.sacredGeometryForm,
      cymaticMedium:
        raw.cm === 'water' ||
        raw.cm === 'sand' ||
        raw.cm === 'fractal' ||
        raw.cm === 'quantum'
          ? raw.cm
          : DEFAULT_SESSION_CONFIG.cymaticMedium,
      cymaticGeometry:
        raw.cg === 'circle' || raw.cg === 'polar' || raw.cg === 'square'
          ? raw.cg
          : DEFAULT_SESSION_CONFIG.cymaticGeometry,
      cymaticPlateFinish:
        raw.cpf === 'obsidian-brass' || raw.cpf === 'copper-gold'
          ? raw.cpf
          : DEFAULT_SESSION_CONFIG.cymaticPlateFinish,
      cymaticMusicRipples: typeof raw.cr === 'boolean' ? raw.cr : DEFAULT_SESSION_CONFIG.cymaticMusicRipples,
      cymaticScale:
        typeof raw.cs === 'number'
          ? Math.max(0.5, Math.min(6.0, raw.cs))
          : DEFAULT_SESSION_CONFIG.cymaticScale,
      cymaticAutoScale: Boolean(raw.cas),
      visualSymmetry: typeof raw.vs === 'number' ? Math.max(4, Math.min(12, Math.round(raw.vs))) : 6,
      visualFlowSpeed: raw.vf ?? 'medium',
      visualPalette: raw.vp ?? 'sync',
      visualAutoMorph: Boolean(raw.va),
      cymaticOverlay: typeof raw.co === 'number' ? Math.max(0, Math.min(1, raw.co)) : 0,
      baseHue: typeof raw.hu === 'number' ? ((Math.round(raw.hu) % 360) + 360) % 360 : 184,
      autoLightJourney: typeof raw.alj === 'boolean' ? raw.alj : DEFAULT_SESSION_CONFIG.autoLightJourney,
      visualPulseDepth: typeof raw.pd === 'number' ? Math.max(0, Math.min(1, raw.pd)) : 0.22,
    };
  } catch {
    return null;
  }
}

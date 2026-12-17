import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Cpu,
  Download,
  Edit3,
  Globe,
  Headphones,
  Link2,
  Lock,
  Music,
  Pause,
  Play,
  Save,
  Sliders,
  Sparkles,
  Square,
  Star,
  Sun,
  Trash2,
  Upload,
  Vibrate,
  Waves,
  Wind,
} from 'lucide-react';
import {
  BRAINWAVE_BANDS,
  BREATH_PACER_MODES,
  DEFAULT_SESSION_CONFIG,
  FREQUENCY_PRESETS,
  GUIDED_INTENTIONS,
  INTENTION_FILTERS,
  SCHUMANN_AUDIBLE_CARRIER_HZ,
  SCHUMANN_MOD_HZ,
  computeKeyLockAlignment,
  evaluateAutoLightJourney,
  evaluateEntrainmentHz,
  getBrainwaveBand,
  getEffectiveToneLayers,
  supportsHapticVibration,
  withSingleCarrierTone,
  type BreathPacerMode,
  type BreathPacerState,
  type BrainwaveStateId,
  type EntrainmentMode,
  type IntentionCategoryFilter,
  type SessionConfig,
  type SpatialOrbitSpeed,
  type VoicingMode,
} from '../data/presets';
import type { SavedStitchAlbumMeta } from '../engine/albumStore';
import {
  PREBUILT_SESSIONS,
  PROCEDURAL_SCENES,
  getAudioLabel,
  type GroundingTelemetry,
  type LoadedLocalTrack,
  type LocalTrackClip,
  type PrebuiltSessionItem,
} from '../engine/audioEngine';
import { formatToneStackSummary } from '../engine/cymatics';
import { AccordionSection } from './AccordionSection';
import { AudioLibraryPanel, SuiteMovementBar } from './AudioLibraryPanel';
import { SessionBuilderPanel } from './SessionBuilderPanel';
import { VisualizerCanvas, type ActiveVisualOverride } from './VisualizerCanvas';

export const MY_SESSIONS_STORAGE_KEY = 'satori_studio_saved_presets_v1';

export function loadSavedSessionsFromStorage(): SessionConfig[] {
  try {
    const raw = localStorage.getItem(MY_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      const merged: SessionConfig = {
        ...DEFAULT_SESSION_CONFIG,
        ...(item as Partial<SessionConfig>),
        entrainmentCurve: {
          ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
          ...((item as Partial<SessionConfig>).entrainmentCurve ?? {}),
        },
      };
      return {
        ...merged,
        toneLayers: getEffectiveToneLayers(merged),
      };
    });
  } catch {
    return [];
  }
}

export function saveSessionsToStorage(sessions: SessionConfig[]): void {
  try {
    localStorage.setItem(MY_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // storage full or restricted
  }
}

interface MeditationPlayerTabProps {
  config: SessionConfig;
  onChangeConfig: (updater: (prev: SessionConfig) => SessionConfig) => void;
  isPlaying: boolean;
  elapsedSec: number;
  currentModHz: number;
  grounding: GroundingTelemetry;
  breath: BreathPacerState;
  localClips: LocalTrackClip[];
  localTrack: LoadedLocalTrack | null;
  stitchCrossfadeSec: number;
  onAddLocalFiles: (files: File[]) => Promise<void>;
  onReorderLocalClip: (fromIdx: number, toIdx: number) => void;
  onRemoveLocalClip: (clipId: string) => void;
  onChangeCrossfadeSec: (sec: number) => void;
  savedAlbums: SavedStitchAlbumMeta[];
  activeSavedAlbumName: string | null;
  onSaveStitchAlbum: (name: string) => Promise<void>;
  onLoadSavedAlbum: (albumId: string) => Promise<void>;
  onDeleteSavedAlbum: (albumId: string) => Promise<void>;
  onNewEmptyStitch: () => void;
  onPlayPause: () => void;
  onStop: () => void;
  onGroundNow: () => void;
  activeMovementIndex: number;
  streamStatus: {
    currentTimeSec: number;
    durationSec: number;
    readyState: number;
    paused: boolean;
    ambientRms: number;
  };
  onSelectPrebuiltSuite: (
    suite: PrebuiltSessionItem,
    options: { matchHzAndVisuals: boolean; autoPlay: boolean }
  ) => void;
  onJumpToMovement: (movementIdx: number) => void;
  favoriteIds: string[];
  onToggleFavorite: (id: string) => void;
  onCopyShareLink: (overrideConfig?: SessionConfig) => void;
  onPlayCustomSession: (sessionCfg: SessionConfig) => void;
  avsStudioUnlocked: boolean;
  onSendToAvsStudio: (sessionCfg: SessionConfig) => void;
  playerCardRef?: React.RefObject<HTMLElement | null>;
  highContrastOptIn: boolean;
  onRequestHighContrastOptIn: () => void;
  visualOverride?: ActiveVisualOverride | null;
  isFullscreenVisualizer: boolean;
  onSetFullscreenVisualizer: (next: boolean) => void;
  sleepBlackout: boolean;
  onSetSleepBlackout: (next: boolean) => void;
}

const TIMER_MINUTES = [5, 10, 15, 20, 30, 45, 60];

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const DEFAULT_DRAWER_STATES = {
  library: false,
  audioBed: false,
  builder: false,
  studio: false,
} as const;

export const MeditationPlayerTab: React.FC<MeditationPlayerTabProps> = ({
  config,
  onChangeConfig,
  isPlaying,
  elapsedSec,
  currentModHz,
  grounding,
  breath,
  localClips,
  localTrack,
  stitchCrossfadeSec,
  onAddLocalFiles,
  onReorderLocalClip,
  onRemoveLocalClip,
  onChangeCrossfadeSec,
  savedAlbums,
  activeSavedAlbumName,
  onSaveStitchAlbum,
  onLoadSavedAlbum,
  onDeleteSavedAlbum,
  onNewEmptyStitch,
  onPlayPause,
  onStop,
  onGroundNow,
  activeMovementIndex,
  streamStatus,
  onSelectPrebuiltSuite,
  onJumpToMovement,
  favoriteIds,
  onToggleFavorite,
  onCopyShareLink,
  onPlayCustomSession,
  avsStudioUnlocked,
  onSendToAvsStudio,
  playerCardRef,
  highContrastOptIn,
  onRequestHighContrastOptIn,
  visualOverride,
  isFullscreenVisualizer,
  onSetFullscreenVisualizer,
  sleepBlackout,
  onSetSleepBlackout,
}) => {
  // Clean initial launch: all 4 accordion drawers collapsed by default across desktop & mobile
  const [libraryOpen, setLibraryOpen] = useState<boolean>(DEFAULT_DRAWER_STATES.library);
  const [audioBedOpen, setAudioBedOpen] = useState<boolean>(DEFAULT_DRAWER_STATES.audioBed);
  const [builderOpen, setBuilderOpen] = useState<boolean>(DEFAULT_DRAWER_STATES.builder);
  const [studioOpen, setStudioOpen] = useState<boolean>(DEFAULT_DRAWER_STATES.studio);

  // Smooth 2 Hz animation clock for the Visual Hue swatch & readout while Auto Light Journey is visible
  const [journeyClockSec, setJourneyClockSec] = useState<number>(() => performance.now() / 1000);
  useEffect(() => {
    if (!studioOpen || !config.autoLightJourney) return;
    const id = window.setInterval(() => setJourneyClockSec(performance.now() / 1000), 400);
    return () => window.clearInterval(id);
  }, [studioOpen, config.autoLightJourney]);

  const liveLightJourney = useMemo(() => {
    const progress = config.durationSec > 0 ? Math.min(1, elapsedSec / config.durationSec) : 0;
    return evaluateAutoLightJourney(config.entrainmentCurve, progress, {
      brainwaveState: config.brainwaveState,
      timeSec: isPlaying ? elapsedSec : journeyClockSec,
      breath01: breath.value01,
      breathActive: breath.active,
    });
  }, [
    config.entrainmentCurve,
    config.durationSec,
    config.brainwaveState,
    elapsedSec,
    isPlaying,
    journeyClockSec,
    breath.value01,
    breath.active,
  ]);
  const displayedHueDeg = config.autoLightJourney
    ? Math.round(liveLightJourney.hueDeg)
    : Math.round(config.baseHue);

  const [intentionFilter, setIntentionFilter] = useState<IntentionCategoryFilter>('all');
  const [customHzInput, setCustomHzInput] = useState(String(config.carrierHz));
  const [presetNameInput, setPresetNameInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const builderSectionRef = useRef<HTMLDivElement | null>(null);

  const [savedPresets, setSavedPresets] = useState<SessionConfig[]>(() =>
    loadSavedSessionsFromStorage()
  );

  const persistPresets = (next: SessionConfig[]) => {
    setSavedPresets(next);
    saveSessionsToStorage(next);
  };

  const effectiveTones = getEffectiveToneLayers(config);
  const toneStackLabel = formatToneStackSummary(effectiveTones);

  const applyCustomHz = (val: string) => {
    setCustomHzInput(val);
    const num = Number.parseFloat(val);
    if (Number.isFinite(num) && num >= 0.5 && num <= 20000) {
      const rounded = Number(num.toFixed(2));
      onChangeConfig((prev) => ({
        ...prev,
        ...withSingleCarrierTone(prev, rounded),
      }));
    }
  };

  const handleSelectFrequencyPreset = (hz: number, hue: number, id: string) => {
    if (id === 'schumann') {
      setCustomHzInput(String(SCHUMANN_AUDIBLE_CARRIER_HZ));
      onChangeConfig((prev) => ({
        ...prev,
        ...withSingleCarrierTone(prev, SCHUMANN_AUDIBLE_CARRIER_HZ, '7.83 Hz Schumann (250.56 Hz)'),
        baseHue: hue,
        brainwaveState: 'alpha',
        entrainmentCurve: { ...prev.entrainmentCurve, targetHz: SCHUMANN_MOD_HZ },
      }));
      return;
    }
    setCustomHzInput(String(hz));
    onChangeConfig((prev) => ({
      ...prev,
      ...withSingleCarrierTone(prev, hz),
      baseHue: hue,
    }));
  };

  const handleSelectBrainwaveState = (stateId: BrainwaveStateId) => {
    const band = getBrainwaveBand(stateId);
    onChangeConfig((prev) => ({
      ...prev,
      brainwaveState: stateId,
      baseHue: band.hue,
      entrainmentCurve: {
        ...prev.entrainmentCurve,
        startHz: band.startHz,
        targetHz: band.defaultTarget,
        returnHz: band.returnHz,
      },
    }));
  };

  const handleSaveSessionByName = (rawName: string) => {
    const title = (rawName.trim() || config.name || 'Custom Session').slice(0, 56);
    const entry: SessionConfig = {
      ...config,
      id: `preset-${Date.now()}`,
      name: title,
      toneLayers: getEffectiveToneLayers(config).map((l) => ({ ...l })),
      entrainmentCurve: { ...config.entrainmentCurve },
      secondaryLayers: config.secondaryLayers.map((s) => ({ ...s })),
    };
    persistPresets([entry, ...savedPresets.filter((p) => p.name !== title)]);
    onChangeConfig((p) => ({ ...p, name: title }));
    setStatusMessage(`Saved "${title}" to My Sessions`);
    window.setTimeout(() => setStatusMessage(null), 2800);
  };

  const handleSavePreset = () => {
    handleSaveSessionByName(presetNameInput || config.name);
    setPresetNameInput('');
  };

  const handleExportPresetJson = () => {
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${config.name.replace(/[^a-z0-9_-]+/gi, '_') || 'satori-preset'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportPresetJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<SessionConfig>;
      if (typeof parsed.carrierHz !== 'number' || !parsed.entrainmentCurve) {
        throw new Error('Missing required preset fields');
      }
      onChangeConfig((prev) => {
        const merged: SessionConfig = {
          ...prev,
          ...parsed,
          entrainmentCurve: { ...prev.entrainmentCurve, ...parsed.entrainmentCurve },
        };
        return {
          ...merged,
          toneLayers: getEffectiveToneLayers(merged),
        };
      });
      setCustomHzInput(String(parsed.carrierHz));
      setStatusMessage(`Loaded preset from ${file.name}`);
      window.setTimeout(() => setStatusMessage(null), 2600);
    } catch {
      setStatusMessage('Could not parse preset JSON file.');
      window.setTimeout(() => setStatusMessage(null), 3000);
    }
  };

  const filteredIntentions = useMemo(() => {
    if (intentionFilter === 'all') return GUIDED_INTENTIONS;
    if (intentionFilter === 'my-sessions') return [];
    if (intentionFilter === 'favorites') {
      return GUIDED_INTENTIONS.filter((intent) => favoriteIds.includes(intent.id));
    }
    return GUIDED_INTENTIONS.filter((intent) => intent.categories.includes(intentionFilter));
  }, [intentionFilter, favoriteIds]);

  const curveSvgPath = useMemo(() => {
    const pts: string[] = [];
    const samples: number[] = [];
    for (let i = 0; i <= 72; i++) {
      samples.push(
        evaluateEntrainmentHz(config.entrainmentCurve, i / 72, {
          dynamicDrift: config.dynamicDrift,
          brainwaveState: config.brainwaveState,
        })
      );
    }
    const maxHz = Math.max(16, ...samples) * 1.12;
    for (let i = 0; i <= 72; i++) {
      const x = (i / 72) * 280;
      const y = 64 - (samples[i] / maxHz) * 56;
      pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [config.entrainmentCurve, config.dynamicDrift, config.brainwaveState]);

  const progressPct = grounding.active
    ? grounding.progress01 * 100
    : config.durationSec > 0
      ? Math.min(100, (elapsedSec / config.durationSec) * 100)
      : 0;

  // Live header summary pills for each collapsible accordion card
  const primaryAudioSummary =
    config.trackId === 'local' && activeSavedAlbumName
      ? `Album: ${activeSavedAlbumName}`
      : getAudioLabel(config.trackId, localTrack);
  const activeSecondaryTitles = config.secondaryLayers
    .filter((l) => l.enabled)
    .map((l) => PROCEDURAL_SCENES.find((s) => s.id === l.sceneId)?.title)
    .filter(Boolean);
  const audioBedSummary =
    activeSecondaryTitles.length > 0
      ? `${primaryAudioSummary} + ${activeSecondaryTitles.join(' + ')}`
      : primaryAudioSummary;

  const activeBand = getBrainwaveBand(config.brainwaveState);
  const breathMeta = BREATH_PACER_MODES.find((b) => b.id === config.breathPacer) ?? BREATH_PACER_MODES[0];
  const entrainmentTitle =
    config.entrainmentMode === 'off'
      ? 'Pure Tone'
      : config.entrainmentMode.charAt(0).toUpperCase() + config.entrainmentMode.slice(1);
  const studioSummary = `${entrainmentTitle} · Breath ${breathMeta.shortLabel}`;

  const activeSuiteMeta = useMemo(
    () => PREBUILT_SESSIONS.find((s) => s.id === config.trackId) ?? null,
    [config.trackId]
  );
  const keyLockPreview = useMemo(() => {
    const rawHz = config.carrierHz < 20 ? SCHUMANN_AUDIBLE_CARRIER_HZ : config.carrierHz;
    return computeKeyLockAlignment(rawHz, activeSuiteMeta?.musicalKey ?? null);
  }, [config.carrierHz, activeSuiteMeta?.musicalKey]);
  const hapticSupported = useMemo(() => supportsHapticVibration(), []);

  return (
    <div className="w-full min-w-0 space-y-4 sm:space-y-5">
      {/* Visualizer Canvas */}
      <VisualizerCanvas
        config={config}
        visualOverride={visualOverride}
        highContrastOptIn={highContrastOptIn}
        onRequestHighContrastOptIn={onRequestHighContrastOptIn}
        onUpdateVisualConfig={(patch) => onChangeConfig((p) => ({ ...p, ...patch }))}
        isPlaying={isPlaying}
        grounding={grounding}
        breath={breath}
        onPlayPause={onPlayPause}
        onGroundNow={onGroundNow}
        isFullscreen={isFullscreenVisualizer}
        onSetFullscreen={onSetFullscreenVisualizer}
        sleepBlackout={sleepBlackout}
        onSetSleepBlackout={onSetSleepBlackout}
      />

      {/* Always-Visible Hero: Now Playing + Transport + State of Mind */}
      <section ref={playerCardRef} className="studio-card rounded-2xl p-4 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-amber-300 uppercase">
                Now Playing
              </span>
              <span className="rounded-full bg-cyan-400/10 px-2.5 py-0.5 font-mono text-[11px] text-cyan-300">
                {effectiveTones.length === 1 && Math.abs(config.carrierHz - SCHUMANN_AUDIBLE_CARRIER_HZ) < 0.05
                  ? '250.56 Hz (32× Schumann)'
                  : toneStackLabel}{' '}
                · {currentModHz.toFixed(2)} Hz{' '}
                {config.entrainmentMode !== 'off' ? config.entrainmentMode : 'pure'}
              </span>
              {config.entrainmentMode === 'binaural' && (
                <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] text-cyan-200">
                  <Headphones className="h-3 w-3" />
                  Headphones
                </span>
              )}
              {grounding.active && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[11px] text-amber-200">
                  <Sun className="h-3 w-3" />
                  Grounding Exit · {formatClock(grounding.remainingSec)} → 10.5 Hz Alpha
                </span>
              )}
            </div>
            <h2 className="truncate text-lg font-semibold tracking-tight text-white sm:text-xl">
              {config.name}
            </h2>
            <p className="truncate text-xs text-slate-400">
              {formatClock(elapsedSec)} / {formatClock(config.durationSec)} · {primaryAudioSummary}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPlayPause}
              className="inline-flex min-h-[44px] min-w-[136px] flex-1 items-center justify-center gap-2 rounded-full bg-gradient-to-r from-amber-400 to-amber-300 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-amber-500/20 transition hover:brightness-105 active:scale-[0.98] sm:flex-none"
            >
              {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
              {isPlaying ? 'Pause' : elapsedSec > 0 ? 'Resume' : 'Begin Session'}
            </button>

            {isPlaying && (
              <button
                type="button"
                disabled={grounding.active}
                onClick={onGroundNow}
                className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold transition ${
                  grounding.active
                    ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                    : 'border-amber-400/45 bg-amber-500/12 text-amber-200 hover:bg-amber-500/22'
                }`}
                title="Smoothly ramp to 10.5 Hz Alpha, warm visuals to golden amber, and fade out over 90 seconds"
              >
                <Sun className="h-3.5 w-3.5" />
                {grounding.active
                  ? `Grounding (${formatClock(grounding.remainingSec)})`
                  : 'Ground Now (90s)'}
              </button>
            )}

            <button
              type="button"
              onClick={onStop}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/80 px-4 py-2.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
            >
              <Square className="h-3.5 w-3.5" />
              Reset
            </button>

            <button
              type="button"
              onClick={() => onCopyShareLink()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900/80 px-3.5 py-2.5 text-xs font-medium text-cyan-200 transition hover:border-cyan-400/50 hover:text-cyan-100"
              title="Copy shareable #preset= recipe link"
            >
              <Link2 className="h-3.5 w-3.5" />
              Share
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              grounding.active
                ? 'bg-gradient-to-r from-amber-500 via-amber-300 to-yellow-200'
                : 'bg-gradient-to-r from-cyan-400 via-amber-300 to-amber-400'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* State of Mind (Wrapped Multi-Row Pill Grid + Dynamic Drift Toggle) */}
        <div className="mt-4 flex flex-col gap-2.5 rounded-xl border border-slate-700/60 bg-slate-900/55 p-3 shadow-inner sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2 sm:flex sm:flex-wrap sm:items-center sm:gap-1.5 sm:space-y-0">
            <span className="block shrink-0 text-[10px] font-semibold tracking-wider text-slate-400 uppercase sm:mr-1 sm:inline">
              State of Mind
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {BRAINWAVE_BANDS.map((band) => {
                const active = config.brainwaveState === band.id;
                return (
                  <button
                    key={band.id}
                    type="button"
                    onClick={() => handleSelectBrainwaveState(band.id)}
                    title={`${band.description} (keeps your carrier Hz & soundscape)`}
                    className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-slate-800 text-white ring-1 ring-amber-400/60 shadow-sm'
                        : 'border border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: band.accentHex }} />
                    <span>{band.label}</span>
                    <span className="font-mono text-[10px] text-slate-400">{band.range}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center justify-center gap-2 self-start rounded-full border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-400/40 sm:self-auto">
            <input
              type="checkbox"
              checked={config.dynamicDrift}
              onChange={(e) => onChangeConfig((p) => ({ ...p, dynamicDrift: e.target.checked }))}
              className="accent-cyan-400"
            />
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            <span>Dynamic Drift</span>
          </label>
        </div>
      </section>

      {/* ACCORDION 1: Healing Library & My Sessions (Amber Accent) */}
      <AccordionSection
        id="section-healing-library"
        eyebrow="Library"
        title="Healing Library & My Sessions"
        subtitle="12 curated frequency journeys + your saved custom sessions"
        summary={config.name}
        accent="amber"
        icon={<BookOpen className="h-4 w-4" />}
        open={libraryOpen}
        onToggle={() => setLibraryOpen((v) => !v)}
      >
        <div className="space-y-4">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {INTENTION_FILTERS.map((f) => {
                const active = intentionFilter === f.id;
                const label =
                  f.id === 'my-sessions' ? `My Sessions (${savedPresets.length})` : f.label;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setIntentionFilter(f.id)}
                    className={`min-h-[36px] shrink-0 rounded-full px-3 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-amber-400/20 text-amber-100 ring-1 ring-amber-400/50'
                        : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {TIMER_MINUTES.map((min) => {
                const active = Math.round(config.durationSec / 60) === min;
                return (
                  <button
                    key={min}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, durationSec: min * 60 }))}
                    className={`min-h-[34px] min-w-[38px] rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/40'
                        : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    {min}m
                  </button>
                );
              })}
            </div>
          </div>

          {/* MY SESSIONS VIEW */}
          {intentionFilter === 'my-sessions' ? (
            savedPresets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
                <p>No custom sessions saved yet. Use the 4-step Session Builder below to craft a custom chord stack and save it here.</p>
                <button
                  type="button"
                  onClick={() => {
                    setBuilderOpen(true);
                    builderSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-violet-500/20 px-4 py-2 text-xs font-semibold text-violet-200 ring-1 ring-violet-400/40 transition hover:bg-violet-500/30"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Open Session Builder
                </button>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {savedPresets.map((preset) => {
                  const presetTones = getEffectiveToneLayers(preset);
                  const isFav = favoriteIds.includes(preset.id);
                  const presetBand = getBrainwaveBand(preset.brainwaveState);
                  return (
                    <div
                      key={preset.id}
                      className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-slate-900/75 p-3.5 transition hover:border-amber-400/40"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="truncate text-sm font-semibold text-white">{preset.name}</h4>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                              <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-violet-200">
                                {formatToneStackSummary(presetTones)}
                              </span>
                              <span className="text-cyan-300">{presetBand.label}</span>
                              <span className="text-slate-400">· {Math.round(preset.durationSec / 60)}m</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onToggleFavorite(preset.id)}
                            aria-label={isFav ? 'Unfavorite session' : 'Favorite session'}
                            className={`rounded-full p-1.5 transition ${
                              isFav ? 'text-amber-400' : 'text-slate-600 hover:text-slate-300'
                            }`}
                          >
                            <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
                          </button>
                        </div>
                        <p className="mt-1.5 truncate text-[11px] text-slate-400">
                          {getAudioLabel(preset.trackId, localTrack)} · {preset.visualMode}
                          {preset.cymaticOverlay > 0.05 && preset.visualMode === 'fractal'
                            ? ` + ${Math.round(preset.cymaticOverlay * 100)}% Cymatics`
                            : ''}
                        </p>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 pt-2.5">
                        <button
                          type="button"
                          onClick={() => onPlayCustomSession(preset)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-amber-400 px-3 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-amber-300"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          Play
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomHzInput(String(preset.carrierHz));
                            onChangeConfig(() => ({
                              ...DEFAULT_SESSION_CONFIG,
                              ...preset,
                              toneLayers: getEffectiveToneLayers(preset),
                              entrainmentCurve: {
                                ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
                                ...preset.entrainmentCurve,
                              },
                            }));
                            setBuilderOpen(true);
                            builderSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-violet-400/50 hover:text-violet-200"
                        >
                          <Edit3 className="h-3 w-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => onCopyShareLink(preset)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:border-cyan-400/50"
                          title="Copy shareable #preset= link"
                        >
                          <Link2 className="h-3 w-3" />
                          Share
                        </button>
                        {avsStudioUnlocked && (
                          <button
                            type="button"
                            onClick={() => onSendToAvsStudio(preset)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-cyan-400/35 bg-cyan-500/12 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/22"
                            title="Send this session straight to AVS Studio (.lax)"
                          >
                            <Cpu className="h-3 w-3" />
                            Send to AVS Studio (.lax)
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => persistPresets(savedPresets.filter((p) => p.id !== preset.id))}
                          className="ml-auto inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border border-slate-800 bg-slate-950 text-rose-300 transition hover:border-rose-400/60"
                          title="Delete saved session"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredIntentions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
              No favorites starred yet. Click the <Star className="mx-0.5 inline h-3.5 w-3.5 text-amber-400" /> on any
              healing journey card to save your favorites here.
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredIntentions.map((intent) => {
                const selected = config.name === intent.config.name;
                const isFav = favoriteIds.includes(intent.id);
                return (
                  <div
                    key={intent.id}
                    className={`group relative rounded-xl border p-3.5 transition ${
                      selected
                        ? 'border-amber-400/60 bg-amber-400/10 shadow-md shadow-amber-500/5'
                        : 'border-slate-800/90 bg-slate-900/60 hover:border-slate-600/80 hover:bg-slate-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(intent.id)}
                      aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
                      className={`absolute top-2.5 right-2.5 z-10 rounded-full p-1.5 transition ${
                        isFav
                          ? 'text-amber-400 hover:text-amber-300'
                          : 'text-slate-600 hover:text-slate-300'
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const nextCarrier = intent.config.carrierHz ?? config.carrierHz;
                        setCustomHzInput(String(nextCarrier));
                        onChangeConfig((prev) => ({
                          ...prev,
                          ...intent.config,
                          ...withSingleCarrierTone(
                            prev,
                            nextCarrier,
                            intent.id === 'schumann-783-earth' ? '7.83 Hz Schumann (250.56 Hz)' : undefined
                          ),
                          entrainmentCurve: {
                            ...prev.entrainmentCurve,
                            ...(intent.config.entrainmentCurve ?? {}),
                          },
                        }));
                      }}
                      className="block w-full text-left"
                    >
                      <div className="flex items-center gap-2 pr-6">
                        <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                          {intent.hzBadge}
                        </span>
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: intent.accentColor }}
                        />
                      </div>
                      <div className="mt-1.5 text-sm font-semibold text-slate-100">{intent.title}</div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-400">{intent.subtitle}</p>
                      <div className="mt-2 flex items-center justify-between gap-1 font-mono text-[10px]">
                        <span className="text-cyan-300/90">{intent.bandLabel}</span>
                        <span className="truncate text-slate-500">{intent.defaultSceneLabel}</span>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/60 pt-3 text-[10px] text-slate-500">
            <span>Shortcuts: Space Play/Pause · F Fullscreen · G Ground Now · M Mute · 1–8 Visual Modes</span>
          </div>
        </div>
      </AccordionSection>

      {/* ACCORDION 2: Audio Bed & 3-Layer Blender (Cyan Accent — collapsed by default on mobile) */}
      <AccordionSection
        id="section-audio-bed"
        eyebrow="Soundscape"
        title="Audio Bed & 3-Layer Blender"
        subtitle="8 Curated R2 Suites · 8 Procedural Scenes · Multi-Track Stitcher"
        summary={audioBedSummary}
        accent="cyan"
        icon={<Music className="h-4 w-4" />}
        open={audioBedOpen}
        onToggle={() => setAudioBedOpen((v) => !v)}
        headerSubBar={
          <SuiteMovementBar
            selectedTrackId={config.trackId}
            activeMovementIndex={activeMovementIndex}
            isPlaying={isPlaying}
            streamStatus={streamStatus}
            onJumpToMovement={onJumpToMovement}
          />
        }
      >
        <AudioLibraryPanel
          embedded
          selectedTrackId={config.trackId}
          onSelectTrackId={(trackId) => onChangeConfig((p) => ({ ...p, trackId }))}
          onSelectPrebuiltSuite={onSelectPrebuiltSuite}
          activeMovementIndex={activeMovementIndex}
          streamStatus={streamStatus}
          onJumpToMovement={onJumpToMovement}
          isPlaying={isPlaying}
          secondaryLayers={config.secondaryLayers}
          onChangeSecondaryLayers={(secondaryLayers) =>
            onChangeConfig((p) => ({ ...p, secondaryLayers }))
          }
          localClips={localClips}
          stitchedTrack={localTrack}
          stitchCrossfadeSec={stitchCrossfadeSec}
          onAddLocalFiles={onAddLocalFiles}
          onReorderLocalClip={onReorderLocalClip}
          onRemoveLocalClip={onRemoveLocalClip}
          onChangeCrossfadeSec={onChangeCrossfadeSec}
          savedAlbums={savedAlbums}
          activeSavedAlbumName={activeSavedAlbumName}
          onSaveStitchAlbum={onSaveStitchAlbum}
          onLoadSavedAlbum={onLoadSavedAlbum}
          onDeleteSavedAlbum={onDeleteSavedAlbum}
          onNewEmptyStitch={onNewEmptyStitch}
        />
      </AccordionSection>

      {/* ACCORDION 3: Session Builder & Frequency Wheel (Violet Accent — collapsed by default on mobile) */}
      <div ref={builderSectionRef}>
        <AccordionSection
          id="section-session-builder"
          eyebrow="Creator"
          title="Session Builder & Frequency Wheel"
          subtitle="Layer 1–4 harmonic tones, sweep cymatics live & save to My Sessions"
          summary={`${toneStackLabel} · ${activeBand.label}`}
          accent="violet"
          icon={<Sparkles className="h-4 w-4" />}
          open={builderOpen}
          onToggle={() => setBuilderOpen((v) => !v)}
        >
          <SessionBuilderPanel
            config={config}
            onChangeConfig={onChangeConfig}
            onSelectPrebuiltSuite={onSelectPrebuiltSuite}
            savedAlbums={savedAlbums}
            onLoadSavedAlbum={onLoadSavedAlbum}
            onSaveSession={handleSaveSessionByName}
          />
        </AccordionSection>
      </div>

      {/* ACCORDION 4: Audio Studio & Breath Pacer (Emerald Accent — collapsed by default) */}
      <AccordionSection
        id="section-audio-studio"
        eyebrow="Studio"
        title="Audio Studio & Breath Pacer"
        subtitle="Voicing · Entrainment Curve · 3D HRTF Orbit · Breath Pacer · Mixer & JSON"
        summary={studioSummary}
        accent="emerald"
        icon={<Sliders className="h-4 w-4" />}
        open={studioOpen}
        onToggle={() => setStudioOpen((v) => !v)}
      >
        <div className="space-y-6">
          {/* 0. Quick Fractal-Synced Breath Pacer + Phase Chime */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/20 bg-emerald-950/15 p-3.5">
            <div className="flex items-center gap-2 text-xs">
              <Wind className="h-4 w-4 text-emerald-300" />
              <span className="font-semibold text-white">Fractal-Synced Breath Pacer</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {BREATH_PACER_MODES.map((bm) => (
                <button
                  key={bm.id}
                  type="button"
                  onClick={() => onChangeConfig((p) => ({ ...p, breathPacer: bm.id as BreathPacerMode }))}
                  className={`min-h-[36px] rounded-full px-3 py-1 text-xs font-medium transition ${
                    config.breathPacer === bm.id
                      ? 'bg-emerald-400/20 text-emerald-100 ring-1 ring-emerald-400/50'
                      : 'border border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {bm.label}
                </button>
              ))}
              {config.breathPacer !== 'off' && (
                <>
                  <button
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, breathPhaseChime: !p.breathPhaseChime }))}
                    className={`inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition ${
                      config.breathPhaseChime
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Bell className="h-3.5 w-3.5" />
                    Phase Chime
                  </button>

                  <button
                    type="button"
                    disabled={!hapticSupported}
                    aria-pressed={hapticSupported && config.breathHaptics}
                    title={
                      hapticSupported
                        ? 'Eyes-closed vibration cues: rising double-pulse on Inhale, soft single pulse on Hold/Exhale'
                        : 'Haptic cues require a mobile browser with vibration support (e.g. Android Chrome)'
                    }
                    onClick={() => {
                      const nextVal = !config.breathHaptics;
                      onChangeConfig((p) => ({ ...p, breathHaptics: nextVal }));
                      if (nextVal && supportsHapticVibration()) {
                        try {
                          navigator.vibrate([24]);
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    className={`inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition ${
                      !hapticSupported
                        ? 'cursor-not-allowed border-slate-800 bg-slate-950/50 text-slate-600 opacity-65'
                        : config.breathHaptics
                          ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-100'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Vibrate className="h-3.5 w-3.5" />
                    Haptic Cues
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 1. Healing & Custom Frequencies */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                Resonant Carrier Frequency (Solfeggio, OM, Schumann &amp; Custom Hz)
              </h4>
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-400" htmlFor="custom-hz-input">
                  Custom Hz:
                </label>
                <input
                  id="custom-hz-input"
                  type="number"
                  step="0.01"
                  min="0.5"
                  max="20000"
                  value={customHzInput}
                  onChange={(e) => applyCustomHz(e.target.value)}
                  className="h-9 w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-amber-200 outline-none focus:border-amber-400"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
              {FREQUENCY_PRESETS.map((fp) => {
                const active =
                  fp.id === 'schumann'
                    ? Math.abs(config.carrierHz - SCHUMANN_AUDIBLE_CARRIER_HZ) < 0.05 &&
                      Math.abs(config.entrainmentCurve.targetHz - SCHUMANN_MOD_HZ) < 0.05
                    : Math.abs(config.carrierHz - fp.hz) < 0.05;
                return (
                  <button
                    key={fp.id}
                    type="button"
                    onClick={() => handleSelectFrequencyPreset(fp.hz, fp.hue, fp.id)}
                    className={`min-h-[44px] rounded-lg border px-2.5 py-2 text-left transition ${
                      active
                        ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="font-mono text-xs font-semibold">{fp.label}</div>
                    <div className="truncate text-[10px] text-slate-400">{fp.tagline}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Voicing & Entrainment Mode */}
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-slate-950/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">Resonant Voicing</h4>
                <button
                  type="button"
                  aria-pressed={config.keyLockHarmonics}
                  onClick={() =>
                    onChangeConfig((p) => ({ ...p, keyLockHarmonics: !p.keyLockHarmonics }))
                  }
                  title="Align carrier harmonics to the active suite's musical key with just-intonation 5th/sub-octave shimmer and ±0.08 Hz analog warmth"
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                    config.keyLockHarmonics
                      ? 'border-amber-400/60 bg-amber-400/18 text-amber-100 shadow-sm shadow-amber-500/10'
                      : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <Lock className="h-3 w-3" />
                  Key-Lock
                  {activeSuiteMeta?.musicalKey && (
                    <span className="font-mono text-[10px] opacity-80">· {activeSuiteMeta.musicalKey}</span>
                  )}
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'pure', title: 'Pure Sine', sub: 'Clean fundamental' },
                    { id: 'harmonic', title: 'Warm Harmonic', sub: '2nd/3rd + LPF pad' },
                    { id: 'sub-octave', title: 'Sub-Octave', sub: 'Deep grounding' },
                  ] as Array<{ id: VoicingMode; title: string; sub: string }>
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, voicing: v.id }))}
                    className={`min-h-[48px] rounded-lg border p-2.5 text-left transition ${
                      config.voicing === v.id
                        ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
                        : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="text-xs font-semibold">{v.title}</div>
                    <div className="text-[10px] text-slate-400">{v.sub}</div>
                  </button>
                ))}
              </div>
              {config.keyLockHarmonics && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/20 bg-amber-500/8 px-2.5 py-1.5 text-[11px] text-amber-100/90">
                  <span>
                    {keyLockPreview.musicalKey
                      ? `${keyLockPreview.musicalKey} · ${keyLockPreview.intervalLabel} (${keyLockPreview.alignedHz} Hz)`
                      : 'Warm Just Voicing · Root + 5th + Sub-Octave'}
                  </span>
                  <span className="font-mono text-[10px] text-amber-300/80">±0.08 Hz analog warmth</span>
                </div>
              )}
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-slate-950/50 p-4">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">Entrainment Mode</h4>
                {config.entrainmentMode === 'binaural' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-300">
                    <Headphones className="h-3 w-3" /> Stereo Headphones Required
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { id: 'binaural', title: 'Binaural', sub: 'L/R offset' },
                    { id: 'isochronic', title: 'Isochronic', sub: 'Cosine pulse' },
                    { id: 'monaural', title: 'Monaural', sub: 'Summed beat' },
                    { id: 'off', title: 'Off', sub: 'Drone only' },
                  ] as Array<{ id: EntrainmentMode; title: string; sub: string }>
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, entrainmentMode: m.id }))}
                    className={`min-h-[48px] rounded-lg border p-2 text-left transition ${
                      config.entrainmentMode === m.id
                        ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
                        : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="text-xs font-semibold">{m.title}</div>
                    <div className="text-[10px] text-slate-400">{m.sub}</div>
                  </button>
                ))}
              </div>

              {/* Direct Track Modulation */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={config.directTrackModulation}
                    onChange={(e) =>
                      onChangeConfig((p) => ({ ...p, directTrackModulation: e.target.checked }))
                    }
                    className="rounded border-slate-600 bg-slate-900 accent-cyan-400"
                  />
                  <Waves className="h-3.5 w-3.5 text-cyan-400" />
                  Direct Track Modulation (phase-locked breathing on ambient track)
                </label>
                {config.directTrackModulation && (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-400">Depth</span>
                    <input
                      type="range"
                      min={5}
                      max={100}
                      value={Math.round(config.directTrackModDepth * 100)}
                      onChange={(e) =>
                        onChangeConfig((p) => ({ ...p, directTrackModDepth: Number(e.target.value) / 100 }))
                      }
                      className="w-24"
                    />
                    <span className="w-8 font-mono text-slate-300">
                      {Math.round(config.directTrackModDepth * 100)}%
                    </span>
                  </div>
                )}
              </div>

              {/* 3D Spatial Audio Orbit (HRTF) */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      checked={config.spatialOrbitEnabled}
                      onChange={(e) =>
                        onChangeConfig((p) => ({ ...p, spatialOrbitEnabled: e.target.checked }))
                      }
                      className="rounded border-slate-600 bg-slate-900 accent-amber-400"
                    />
                    <Globe className="h-3.5 w-3.5 text-amber-400" />
                    3D Spatial Audio Orbit (HRTF)
                  </label>
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-800/90 px-2 py-0.5 text-[10px] text-slate-400">
                    <Headphones className="h-2.5 w-2.5" /> Best with Headphones
                  </span>
                </div>

                {config.spatialOrbitEnabled && (
                  <div className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                    {(
                      [
                        { id: 'gentle', label: 'Gentle' },
                        { id: 'hypnotic', label: 'Hypnotic' },
                        { id: 'deep', label: 'Deep' },
                      ] as Array<{ id: SpatialOrbitSpeed; label: string }>
                    ).map((sp) => (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => onChangeConfig((p) => ({ ...p, spatialOrbitSpeed: sp.id }))}
                        className={`rounded-full px-2.5 py-0.5 transition ${
                          config.spatialOrbitSpeed === sp.id
                            ? 'bg-amber-400/20 text-amber-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 3. Multi-Stage Entrainment Curve */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-950/50 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold tracking-wider text-cyan-300 uppercase">
                Multi-Stage Brainwave Entrainment Curve (Start → Target → Hold → Return)
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {BRAINWAVE_BANDS.map((band) => (
                  <button
                    key={band.id}
                    type="button"
                    onClick={() => handleSelectBrainwaveState(band.id)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                      config.brainwaveState === band.id
                        ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
                        : 'border-slate-700/80 bg-slate-900 text-slate-300 hover:border-cyan-400/60 hover:text-cyan-200'
                    }`}
                    title={band.description}
                  >
                    {band.label} ({band.range})
                  </button>
                ))}
              </div>
            </div>

            <div className="grid items-center gap-4 lg:grid-cols-[1fr_290px]">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {[
                  { key: 'startHz' as const, label: 'Start Hz', min: 0.5, max: 45, step: 0.1 },
                  { key: 'targetHz' as const, label: 'Target Hz', min: 0.5, max: 45, step: 0.1 },
                  { key: 'returnHz' as const, label: 'Return Hz', min: 0.5, max: 45, step: 0.1 },
                  { key: 'rampInPct' as const, label: 'Ramp-In %', min: 0, max: 45, step: 5 },
                  { key: 'holdPct' as const, label: 'Hold %', min: 10, max: 90, step: 5 },
                  { key: 'rampOutPct' as const, label: 'Ramp-Out %', min: 0, max: 45, step: 5 },
                ].map((field) => (
                  <label key={field.key} className="space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>{field.label}</span>
                      <span className="font-mono text-slate-200">
                        {config.entrainmentCurve[field.key]}
                        {field.key.endsWith('Hz') ? ' Hz' : '%'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      value={config.entrainmentCurve[field.key]}
                      onChange={(e) =>
                        onChangeConfig((p) => ({
                          ...p,
                          entrainmentCurve: {
                            ...p.entrainmentCurve,
                            [field.key]: Number(e.target.value),
                          },
                        }))
                      }
                      className="w-full"
                    />
                  </label>
                ))}
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <svg viewBox="0 0 280 70" className="h-20 w-full">
                  <defs>
                    <linearGradient id="curveGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#38bdf8" />
                      <stop offset="50%" stopColor="#f5b44a" />
                      <stop offset="100%" stopColor="#a78bfa" />
                    </linearGradient>
                  </defs>
                  <path d={curveSvgPath} fill="none" stroke="url(#curveGrad)" strokeWidth="2.5" strokeLinecap="round" />
                </svg>
                <div className="flex justify-between font-mono text-[10px] text-slate-400">
                  <span>{config.entrainmentCurve.startHz} Hz</span>
                  <span className="text-amber-300">Hold {config.entrainmentCurve.targetHz} Hz</span>
                  <span>{config.entrainmentCurve.returnHz} Hz</span>
                </div>
              </div>
            </div>
          </div>

          {/* 4. Studio Mixer & Visual Color */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { key: 'carrierVolume' as const, label: 'Carrier Tone' },
              { key: 'entrainmentVolume' as const, label: 'Entrainment' },
              { key: 'ambientVolume' as const, label: 'Ambient Bed' },
              { key: 'masterVolume' as const, label: 'Master Level' },
            ].map((s) => (
              <label key={s.key} className="space-y-1.5 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3 text-xs">
                <div className="flex justify-between text-slate-400">
                  <span>{s.label}</span>
                  <span className="font-mono text-slate-200">{Math.round(config[s.key] * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(config[s.key] * 100)}
                  onChange={(e) => onChangeConfig((p) => ({ ...p, [s.key]: Number(e.target.value) / 100 }))}
                  className="w-full"
                />
              </label>
            ))}

            <div className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3 text-xs">
              <div className="flex items-center justify-between gap-2 text-slate-400">
                <span>Visual Hue</span>
                <span className="inline-flex items-center gap-1.5 font-mono text-slate-200">
                  <span
                    className="inline-block h-3 w-3 rounded-full ring-1 ring-white/25 transition-colors duration-300"
                    style={{ backgroundColor: `hsl(${displayedHueDeg}, 90%, 55%)` }}
                  />
                  {displayedHueDeg}°
                </span>
              </div>
              <input
                type="range"
                aria-label="Visual Hue"
                min={0}
                max={359}
                value={displayedHueDeg}
                onChange={(e) =>
                  onChangeConfig((p) => ({
                    ...p,
                    baseHue: Number(e.target.value),
                    autoLightJourney: false,
                  }))
                }
                className="w-full"
              />
              <div className="flex items-center justify-between gap-1.5 pt-0.5">
                <button
                  type="button"
                  aria-pressed={Boolean(config.autoLightJourney)}
                  onClick={() =>
                    onChangeConfig((p) => ({
                      ...p,
                      autoLightJourney: !p.autoLightJourney,
                      baseHue: p.autoLightJourney ? Math.round(liveLightJourney.hueDeg) : p.baseHue,
                    }))
                  }
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold transition ${
                    config.autoLightJourney
                      ? 'bg-gradient-to-r from-amber-400/25 to-cyan-400/25 text-amber-100 ring-1 ring-amber-400/55 shadow-sm shadow-amber-500/10'
                      : 'border border-slate-700/80 bg-slate-900 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                  }`}
                  title="Automatically evolve hue, warmth, and luminance across Ramp-In, Hold, and Return"
                >
                  <Sparkles className="h-2.5 w-2.5 text-amber-300" />
                  Auto Light Journey
                </button>
                {config.autoLightJourney && (
                  <span className="font-mono text-[10px] text-cyan-300/90">
                    {liveLightJourney.stageLabel}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 5. Preset Save / Load (localStorage + JSON) */}
          <div className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-950/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
                Custom Presets (Browser Storage &amp; JSON)
              </h4>
              {statusMessage && <span className="text-xs text-emerald-300">{statusMessage}</span>}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="Preset name (e.g. Evening 528 + 963 Theta)"
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                className="min-h-[40px] min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-400"
              />
              <button
                type="button"
                onClick={handleSavePreset}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-amber-400/20 px-3 py-1.5 text-xs font-medium text-amber-200 ring-1 ring-amber-400/40 transition hover:bg-amber-400/30"
              >
                <Save className="h-3.5 w-3.5" />
                Save Preset
              </button>
              <button
                type="button"
                onClick={() => onCopyShareLink()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                <Link2 className="h-3.5 w-3.5" />
                Copy Share Link
              </button>
              <button
                type="button"
                onClick={handleExportPresetJson}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
              >
                <Download className="h-3.5 w-3.5" />
                Export JSON
              </button>
              <input
                ref={jsonInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleImportPresetJson(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => jsonInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
              >
                <Upload className="h-3.5 w-3.5" />
                Import JSON
              </button>
            </div>

            {savedPresets.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {savedPresets.map((preset) => {
                  const isFav = favoriteIds.includes(preset.id);
                  return (
                    <div
                      key={preset.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900/90 px-3 py-1 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(preset.id)}
                        className={isFav ? 'text-amber-400' : 'text-slate-500 hover:text-slate-300'}
                        title={isFav ? 'Unstar preset' : 'Favorite preset'}
                      >
                        <Star className={`h-3 w-3 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCustomHzInput(String(preset.carrierHz));
                          onChangeConfig(() => ({
                            ...DEFAULT_SESSION_CONFIG,
                            ...preset,
                            toneLayers: getEffectiveToneLayers(preset),
                            entrainmentCurve: {
                              ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
                              ...preset.entrainmentCurve,
                            },
                          }));
                        }}
                        className="text-slate-200 hover:text-amber-300"
                      >
                        {preset.name}{' '}
                        <span className="font-mono text-[10px] text-slate-400">
                          ({formatToneStackSummary(getEffectiveToneLayers(preset))})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => persistPresets(savedPresets.filter((p) => p.id !== preset.id))}
                        className="text-slate-500 hover:text-rose-400"
                        title="Delete preset"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </AccordionSection>
    </div>
  );
};

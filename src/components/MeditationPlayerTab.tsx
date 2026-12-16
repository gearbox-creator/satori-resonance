import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Download,
  Globe,
  Headphones,
  Link2,
  Pause,
  Play,
  Save,
  Sliders,
  Square,
  Star,
  Sun,
  Trash2,
  Upload,
  Waves,
} from 'lucide-react';
import {
  BRAINWAVE_BANDS,
  DEFAULT_SESSION_CONFIG,
  FREQUENCY_PRESETS,
  GUIDED_INTENTIONS,
  INTENTION_FILTERS,
  SCHUMANN_AUDIBLE_CARRIER_HZ,
  SCHUMANN_MOD_HZ,
  type BreathPacerState,
  type BrainwaveStateId,
  type EntrainmentMode,
  type IntentionCategoryFilter,
  type SessionConfig,
  type SpatialOrbitSpeed,
  type VoicingMode,
  evaluateEntrainmentHz,
  getBrainwaveBand,
} from '../data/presets';
import type { SavedStitchAlbumMeta } from '../engine/albumStore';
import {
  getAudioLabel,
  type GroundingTelemetry,
  type LoadedLocalTrack,
  type LocalTrackClip,
  type PrebuiltSessionItem,
} from '../engine/audioEngine';
import { AudioLibraryPanel } from './AudioLibraryPanel';
import { VisualizerCanvas, type ActiveVisualOverride } from './VisualizerCanvas';

const STORAGE_KEY = 'satori_studio_saved_presets_v1';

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
  onCopyShareLink: () => void;
  playerCardRef?: React.RefObject<HTMLElement | null>;
  highContrastOptIn: boolean;
  onRequestHighContrastOptIn: () => void;
  visualOverride?: ActiveVisualOverride | null;
  isFullscreenVisualizer: boolean;
  onSetFullscreenVisualizer: (next: boolean) => void;
}

const TIMER_MINUTES = [5, 10, 15, 20, 30, 45, 60];

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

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
  playerCardRef,
  highContrastOptIn,
  onRequestHighContrastOptIn,
  visualOverride,
  isFullscreenVisualizer,
  onSetFullscreenVisualizer,
}) => {
  const [studioOpen, setStudioOpen] = useState(false);
  const [intentionFilter, setIntentionFilter] = useState<IntentionCategoryFilter>('all');
  const [customHzInput, setCustomHzInput] = useState(String(config.carrierHz));
  const [presetNameInput, setPresetNameInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const [savedPresets, setSavedPresets] = useState<SessionConfig[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SessionConfig[]) : [];
    } catch {
      return [];
    }
  });

  const persistPresets = (next: SessionConfig[]) => {
    setSavedPresets(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage full or restricted
    }
  };

  const applyCustomHz = (val: string) => {
    setCustomHzInput(val);
    const num = Number.parseFloat(val);
    if (Number.isFinite(num) && num >= 0.5 && num <= 20000) {
      onChangeConfig((prev) => ({ ...prev, carrierHz: Number(num.toFixed(2)) }));
    }
  };

  const handleSelectFrequencyPreset = (hz: number, hue: number, id: string) => {
    if (id === 'schumann') {
      setCustomHzInput(String(SCHUMANN_AUDIBLE_CARRIER_HZ));
      onChangeConfig((prev) => ({
        ...prev,
        carrierHz: SCHUMANN_AUDIBLE_CARRIER_HZ,
        baseHue: hue,
        brainwaveState: 'alpha',
        entrainmentCurve: { ...prev.entrainmentCurve, targetHz: SCHUMANN_MOD_HZ },
      }));
      return;
    }
    setCustomHzInput(String(hz));
    onChangeConfig((prev) => ({ ...prev, carrierHz: hz, baseHue: hue }));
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

  const handleSavePreset = () => {
    const title = (presetNameInput.trim() || config.name || 'Custom Session').slice(0, 50);
    const entry: SessionConfig = {
      ...config,
      id: `preset-${Date.now()}`,
      name: title,
      entrainmentCurve: { ...config.entrainmentCurve },
    };
    persistPresets([entry, ...savedPresets.filter((p) => p.name !== title)]);
    setPresetNameInput('');
    setStatusMessage(`Saved preset "${title}"`);
    window.setTimeout(() => setStatusMessage(null), 2600);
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
      onChangeConfig((prev) => ({
        ...prev,
        ...parsed,
        entrainmentCurve: { ...prev.entrainmentCurve, ...parsed.entrainmentCurve },
      }));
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

  return (
    <div className="w-full min-w-0 space-y-6">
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
      />

      {/* Guided Mode Transport & Core Controls */}
      <section ref={playerCardRef} className="studio-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-amber-300 uppercase">
                Guided Session
              </span>
              <span className="rounded-full bg-cyan-400/10 px-2.5 py-0.5 font-mono text-[11px] text-cyan-300">
                {Math.abs(config.carrierHz - SCHUMANN_AUDIBLE_CARRIER_HZ) < 0.05
                  ? `250.56 Hz (32× Schumann)`
                  : `${config.carrierHz.toFixed(config.carrierHz % 1 === 0 ? 0 : 2)} Hz`}{' '}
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
            <h2 className="text-xl font-semibold tracking-tight text-white">{config.name}</h2>
            <p className="text-xs text-slate-400">
              {formatClock(elapsedSec)} / {formatClock(config.durationSec)} ·{' '}
              {getAudioLabel(config.trackId, localTrack)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onPlayPause}
              className="inline-flex min-w-[132px] items-center justify-center gap-2 rounded-full bg-gradient-to-r from-amber-400 to-amber-300 px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-amber-500/20 transition hover:brightness-105 active:scale-[0.98]"
            >
              {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
              {isPlaying ? 'Pause' : elapsedSec > 0 ? 'Resume' : 'Begin Session'}
            </button>

            {isPlaying && (
              <button
                type="button"
                disabled={grounding.active}
                onClick={onGroundNow}
                className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-3 text-xs font-semibold transition ${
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
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/80 px-4 py-3 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
            >
              <Square className="h-3.5 w-3.5" />
              Reset
            </button>

            <button
              type="button"
              onClick={onCopyShareLink}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900/80 px-3.5 py-3 text-xs font-medium text-cyan-200 transition hover:border-cyan-400/50 hover:text-cyan-100"
              title="Copy shareable #preset= recipe link"
            >
              <Link2 className="h-3.5 w-3.5" />
              Share
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              grounding.active
                ? 'bg-gradient-to-r from-amber-500 via-amber-300 to-yellow-200'
                : 'bg-gradient-to-r from-cyan-400 via-amber-300 to-amber-400'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* State of Mind (5 Brainwave Pills + Dynamic Drift Toggle) */}
        <div className="mt-5 flex flex-col gap-3 rounded-xl border border-slate-800/80 bg-slate-950/55 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              State of Mind
            </span>
            {BRAINWAVE_BANDS.map((band) => {
              const active = config.brainwaveState === band.id;
              return (
                <button
                  key={band.id}
                  type="button"
                  onClick={() => handleSelectBrainwaveState(band.id)}
                  title={`${band.description} (keeps your carrier Hz & soundscape)`}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-slate-800 text-white ring-1 ring-amber-400/60 shadow-sm'
                      : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: band.accentHex }} />
                  <span>{band.label}</span>
                  <span className="font-mono text-[10px] text-slate-400">{band.range}</span>
                </button>
              );
            })}
          </div>

          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-400/40">
            <input
              type="checkbox"
              checked={config.dynamicDrift}
              onChange={(e) => onChangeConfig((p) => ({ ...p, dynamicDrift: e.target.checked }))}
              className="accent-cyan-400"
            />
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            <span>Dynamic Drift (Non-Repeating)</span>
          </label>
        </div>

        {/* Organized 3-Tab Audio Library & 3-Layer Soundscape Blender */}
        <div className="mt-4">
          <AudioLibraryPanel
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
        </div>

        {/* 12-Card Healing Frequency Intention Library with Category Filter Pills */}
        <div className="mt-6">
          <div className="mb-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="mr-1 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Healing Library
              </h3>
              {INTENTION_FILTERS.map((f) => {
                const active = intentionFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setIntentionFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-cyan-400/20 text-cyan-100 ring-1 ring-cyan-400/50'
                        : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    {f.label}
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
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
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

          {filteredIntentions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
              No favorites yet — tap the star icon on any Healing Library card to pin it here.
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredIntentions.map((intent) => {
                const selected = config.name === intent.config.name;
                const isFav = favoriteIds.includes(intent.id);
                return (
                  <div
                    key={intent.id}
                    className={`group relative rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? 'border-amber-400/55 bg-amber-400/10 shadow-md shadow-amber-500/10'
                        : 'border-slate-800 bg-slate-900/55 hover:border-slate-600/80 hover:bg-slate-900/90'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(intent.id)}
                      aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
                      className={`absolute top-2.5 right-2.5 z-10 rounded-full p-1 transition ${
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

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/60 pt-3 text-[10px] text-slate-500">
            <span>Shortcuts: Space Play/Pause · F Fullscreen · G Ground Now · M Mute · 1–8 Visual Modes</span>
          </div>
        </div>
      </section>

      {/* Collapsible Power User Studio Drawer */}
      <section className="studio-card overflow-hidden rounded-2xl">
        <button
          type="button"
          onClick={() => setStudioOpen((o) => !o)}
          className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-slate-900/50 sm:px-6"
        >
          <div className="flex items-center gap-2.5">
            <Sliders className="h-4 w-4 text-amber-400" />
            <div>
              <div className="text-sm font-semibold text-white">Power User Studio</div>
              <div className="text-xs text-slate-400">
                Solfeggio &amp; Custom Hz · Harmonic Voicing · Multi-Stage Entrainment Curve · Direct Track Modulation · Presets
              </div>
            </div>
          </div>
          {studioOpen ? (
            <ChevronUp className="h-5 w-5 text-slate-400" />
          ) : (
            <ChevronDown className="h-5 w-5 text-slate-400" />
          )}
        </button>

        {studioOpen && (
          <div className="space-y-6 border-t border-slate-800/80 p-5 sm:p-6">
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
                    className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-amber-200 outline-none focus:border-amber-400"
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
                      className={`rounded-lg border px-2.5 py-2 text-left transition ${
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
                <h4 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">Resonant Voicing</h4>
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
                      className={`rounded-lg border p-2.5 text-left transition ${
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
                      className={`rounded-lg border p-2 text-left transition ${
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

              <label className="space-y-1.5 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3 text-xs">
                <div className="flex items-center justify-between text-slate-400">
                  <span>Visual Hue</span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-slate-200">
                    <span
                      className="inline-block h-3 w-3 rounded-full"
                      style={{ backgroundColor: `hsl(${config.baseHue}, 90%, 55%)` }}
                    />
                    {config.baseHue}°
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={359}
                  value={config.baseHue}
                  onChange={(e) => onChangeConfig((p) => ({ ...p, baseHue: Number(e.target.value) }))}
                  className="w-full"
                />
              </label>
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
                  placeholder="Preset name (e.g. Evening 528 Theta)"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  className="min-w-[220px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleSavePreset}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/20 px-3 py-1.5 text-xs font-medium text-amber-200 ring-1 ring-amber-400/40 transition hover:bg-amber-400/30"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Preset
                </button>
                <button
                  type="button"
                  onClick={onCopyShareLink}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Copy Share Link
                </button>
                <button
                  type="button"
                  onClick={handleExportPresetJson}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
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
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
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
                              entrainmentCurve: {
                                ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
                                ...preset.entrainmentCurve,
                              },
                            }));
                          }}
                          className="text-slate-200 hover:text-amber-300"
                        >
                          {preset.name} ({preset.carrierHz} Hz)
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
        )}
      </section>
    </div>
  );
};

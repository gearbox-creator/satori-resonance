import React, { useState } from 'react';
import {
  Activity,
  Disc3,
  HardDrive,
  Headphones,
  Layers,
  Plus,
  Save,
  Sparkles,
  Sun,
  Trash2,
  Waves,
} from 'lucide-react';
import {
  BRAINWAVE_BANDS,
  FREQUENCY_PRESETS,
  SCHUMANN_AUDIBLE_CARRIER_HZ,
  SCHUMANN_MOD_HZ,
  getBrainwaveBand,
  getEffectiveToneLayers,
  type BrainwaveStateId,
  type EntrainmentMode,
  type SessionConfig,
  type ToneLayer,
  type VisualShaderMode,
} from '../data/presets';
import type { SavedStitchAlbumMeta } from '../engine/albumStore';
import {
  PREBUILT_SESSIONS,
  PROCEDURAL_SCENES,
  sharedAudioEngine,
  type PrebuiltSessionItem,
} from '../engine/audioEngine';
import { computeToneLayerNormalization, formatToneStackSummary } from '../engine/cymatics';
import { FrequencyWheel } from './FrequencyWheel';

interface SessionBuilderPanelProps {
  config: SessionConfig;
  onChangeConfig: (updater: (prev: SessionConfig) => SessionConfig) => void;
  onSelectPrebuiltSuite: (
    suite: PrebuiltSessionItem,
    options: { matchHzAndVisuals: boolean; autoPlay: boolean }
  ) => void;
  savedAlbums: SavedStitchAlbumMeta[];
  onLoadSavedAlbum: (albumId: string) => Promise<void>;
  onSaveSession: (sessionName: string) => void;
}

const STEP_TABS = [
  { id: 1 as const, label: 'Tone Stack' },
  { id: 2 as const, label: 'Brainwave Arc' },
  { id: 3 as const, label: 'Audio Bed' },
  { id: 4 as const, label: 'Visuals & Save' },
];

const VISUAL_MODE_CARDS: Array<{ id: VisualShaderMode; label: string; hint: string }> = [
  { id: 'cymatic', label: 'Resonant Cymatics', hint: 'Chladni-Bessel standing waves' },
  { id: 'fractal', label: 'Holographic Fractal', hint: 'Supports Cymatic Overlay' },
  { id: 'sacred', label: 'Sacred Geometry', hint: 'Flower · Merkaba · Tree' },
  { id: 'nebula', label: '3D Fractal Nebula', hint: 'Volumetric cosmic clouds' },
  { id: 'aurora', label: 'Holographic Aurora', hint: 'Flowing silk light curtains' },
  { id: 'volumetric', label: 'Volumetric Field', hint: '3D prismatic energy torus' },
  { id: 'ganzfeld', label: 'Ganzfeld Wash', hint: 'Closed-eye diffused glow' },
  { id: 'dark', label: 'Dark / Audio-Only', hint: 'Black screen + Wake Lock' },
];

const BUILDER_DURATIONS = [5, 10, 15, 20, 30, 45, 60];

export const SessionBuilderPanel: React.FC<SessionBuilderPanelProps> = ({
  config,
  onChangeConfig,
  onSelectPrebuiltSuite,
  savedAlbums,
  onLoadSavedAlbum,
  onSaveSession,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [selectedLayerIdx, setSelectedLayerIdx] = useState(0);
  const [sessionTitle, setSessionTitle] = useState('');
  const [savedFeedback, setSavedFeedback] = useState<string | null>(null);
  const [loadingAlbumId, setLoadingAlbumId] = useState<string | null>(null);

  const layers = getEffectiveToneLayers(config);
  const safeSelectedIdx = Math.min(selectedLayerIdx, Math.max(0, layers.length - 1));
  const selectedLayer = layers[safeSelectedIdx] ?? layers[0];
  const norm = computeToneLayerNormalization(layers);

  const commitLayers = (nextLayers: ToneLayer[], extraPatch?: Partial<SessionConfig>) => {
    const clean = nextLayers.slice(0, 4);
    const primaryHz = clean[0]?.hz ?? config.carrierHz;
    onChangeConfig((prev) => ({
      ...prev,
      ...(extraPatch ?? {}),
      carrierHz: primaryHz,
      toneLayers: clean,
    }));
  };

  const handleToggleSignatureChip = (hz: number, hue: number, id: string, label?: string) => {
    const targetHz = id === 'schumann' ? SCHUMANN_AUDIBLE_CARRIER_HZ : hz;
    const existingIdx = layers.findIndex((l) => Math.abs(l.hz - targetHz) < 0.2);

    if (existingIdx !== -1) {
      if (layers.length === 1) {
        // Already the sole active layer — select it
        setSelectedLayerIdx(0);
        return;
      }
      // Remove from stack
      const next = layers.filter((_, i) => i !== existingIdx);
      setSelectedLayerIdx(Math.min(safeSelectedIdx, next.length - 1));
      commitLayers(next);
      return;
    }

    if (layers.length < 4) {
      const next: ToneLayer[] = [
        ...layers,
        {
          id: `tone-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          hz: targetHz,
          level: 0.78,
          enabled: true,
          label: id === 'schumann' ? '7.83 Hz Schumann (250.56 Hz)' : label,
        },
      ];
      setSelectedLayerIdx(next.length - 1);
      const extra: Partial<SessionConfig> =
        id === 'schumann'
          ? {
              baseHue: hue,
              entrainmentCurve: { ...config.entrainmentCurve, targetHz: SCHUMANN_MOD_HZ },
            }
          : {};
      commitLayers(next, extra);
    } else {
      // Replace currently selected layer when all 4 slots are full
      const next = layers.map((l, i) =>
        i === safeSelectedIdx
          ? {
              ...l,
              hz: targetHz,
              enabled: true,
              label: id === 'schumann' ? '7.83 Hz Schumann (250.56 Hz)' : label,
            }
          : l
      );
      commitLayers(next);
    }
  };

  const handleAddBlankLayer = () => {
    if (layers.length >= 4) return;
    // Pick a harmonious default interval (e.g., 963 or 432 or 136.1) not already in stack
    const candidates = [963, 432, 136.1, 639, 528];
    const nextHz = candidates.find((c) => !layers.some((l) => Math.abs(l.hz - c) < 1)) ?? 528;
    const next: ToneLayer[] = [
      ...layers,
      {
        id: `tone-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        hz: nextHz,
        level: 0.75,
        enabled: true,
      },
    ];
    setSelectedLayerIdx(next.length - 1);
    commitLayers(next);
  };

  const handleUpdateLayer = (idx: number, patch: Partial<ToneLayer>) => {
    const next = layers.map((l, i) => (i === idx ? { ...l, ...patch } : l));
    commitLayers(next);
  };

  const handleRemoveLayer = (idx: number) => {
    if (layers.length <= 1) return;
    const next = layers.filter((_, i) => i !== idx);
    setSelectedLayerIdx(Math.min(safeSelectedIdx, next.length - 1));
    commitLayers(next);
  };

  const handleSelectBrainwave = (stateId: BrainwaveStateId) => {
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

  const handleSaveClick = () => {
    const fallbackName = `${formatToneStackSummary(layers)} · ${getBrainwaveBand(config.brainwaveState).label}`;
    const finalName = (sessionTitle.trim() || fallbackName).slice(0, 56);
    onSaveSession(finalName);
    setSessionTitle('');
    setSavedFeedback(`Saved "${finalName}" to My Sessions!`);
    window.setTimeout(() => setSavedFeedback(null), 3200);
  };

  const activeBand = getBrainwaveBand(config.brainwaveState);

  return (
    <div className="space-y-4">
      {/* 4 Numbered Mini-Step Pills */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEP_TABS.map((s) => {
          const active = step === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`flex min-h-[44px] items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                active
                  ? 'border-violet-400/60 bg-violet-500/15 text-white shadow-sm'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold ${
                  active ? 'bg-violet-400 text-slate-950' : 'bg-slate-800 text-slate-300'
                }`}
              >
                {s.id}
              </span>
              <span className="truncate">{s.label}</span>
            </button>
          );
        })}
      </div>

      {/* STEP 1: Tone Stack (1–4 Simultaneous Layers) + Tactile Frequency Wheel */}
      {step === 1 && (
        <div className="grid gap-4 lg:grid-cols-[270px_1fr]">
          <FrequencyWheel
            hz={selectedLayer?.hz ?? config.carrierHz}
            layerLabel={`Layer ${safeSelectedIdx + 1}`}
            onLiveGlideHz={(nextHz) => sharedAudioEngine.glideToneLayerHz(safeSelectedIdx, nextHz)}
            onChangeHz={(nextHz) => handleUpdateLayer(safeSelectedIdx, { hz: nextHz, label: undefined })}
          />

          <div className="space-y-3.5">
            {/* Active Tone Stack (1–4 Layers with Equal-Power Headroom Badge) */}
            <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5 text-violet-300" />
                  <span className="text-xs font-semibold text-white">
                    Harmonic Chord Stack ({layers.length}/4 layers)
                  </span>
                  <span
                    className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                    title="Automatic equal-power gain normalization (1 / sqrt(activeLayers))"
                  >
                    1/√{Math.max(1, norm.activeCount)} = {Math.round(norm.normGain * 100)}% norm
                  </span>
                </div>

                <button
                  type="button"
                  disabled={layers.length >= 4}
                  onClick={handleAddBlankLayer}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-violet-400/40 bg-violet-500/15 px-3 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  Add Tone Layer
                </button>
              </div>

              <div className="space-y-2">
                {layers.map((layer, idx) => {
                  const isSelected = idx === safeSelectedIdx;
                  return (
                    <div
                      key={layer.id}
                      onClick={() => setSelectedLayerIdx(idx)}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition cursor-pointer ${
                        isSelected
                          ? 'border-violet-400/60 bg-violet-500/12 text-white'
                          : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={layer.enabled}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleUpdateLayer(idx, { enabled: e.target.checked })}
                          className="h-4 w-4 accent-violet-400"
                          aria-label={`Enable tone layer ${idx + 1}`}
                        />
                        <span className="font-mono text-[10px] text-slate-400">#{idx + 1}</span>
                        <span className="font-mono text-xs font-semibold text-amber-200">
                          {Number.isInteger(layer.hz) ? layer.hz : layer.hz.toFixed(1)} Hz
                        </span>
                        {layer.label && (
                          <span className="hidden text-[10px] text-cyan-300 sm:inline">{layer.label}</span>
                        )}
                        {isSelected && (
                          <span className="rounded bg-violet-400/20 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-violet-200 uppercase">
                            Wheel Active
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={Math.round(layer.level * 100)}
                          onChange={(e) => handleUpdateLayer(idx, { level: Number(e.target.value) / 100 })}
                          className="w-24 cursor-pointer"
                          aria-label={`Tone layer ${idx + 1} level`}
                        />
                        <span className="w-8 text-right font-mono text-[11px] text-slate-200">
                          {Math.round(layer.level * 100)}%
                        </span>
                        <button
                          type="button"
                          disabled={layers.length <= 1}
                          onClick={() => handleRemoveLayer(idx)}
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 text-rose-300 transition hover:border-rose-400/60 disabled:opacity-30"
                          title="Remove tone layer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Tap Signature Frequency Chips to Layer / Toggle (1–4 Tones) */}
            <div>
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                <span>Tap frequency chips to stack or remove up to 4 resonant layers:</span>
                <span className="font-mono text-amber-300">{formatToneStackSummary(layers)}</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
                {FREQUENCY_PRESETS.map((fp) => {
                  const targetHz = fp.id === 'schumann' ? SCHUMANN_AUDIBLE_CARRIER_HZ : fp.hz;
                  const inStack = layers.some((l) => Math.abs(l.hz - targetHz) < 0.2);
                  return (
                    <button
                      key={fp.id}
                      type="button"
                      onClick={() => handleToggleSignatureChip(fp.hz, fp.hue, fp.id, fp.tagline)}
                      className={`min-h-[44px] rounded-xl border px-2 py-1.5 text-left transition ${
                        inStack
                          ? 'border-amber-400/65 bg-amber-400/18 text-amber-100 shadow-sm'
                          : 'border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="font-mono text-xs font-semibold">{fp.label}</div>
                      <div className="truncate text-[10px] text-slate-400">{fp.tagline}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: Brainwave Arc (State of Mind, Dynamic Drift, Entrainment Mode, Grounding Return) */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-5">
            {BRAINWAVE_BANDS.map((band) => {
              const active = config.brainwaveState === band.id;
              return (
                <button
                  key={band.id}
                  type="button"
                  onClick={() => handleSelectBrainwave(band.id)}
                  className={`min-h-[68px] rounded-xl border p-3 text-left transition ${
                    active
                      ? 'border-amber-400/60 bg-amber-400/12 text-white'
                      : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: band.accentHex }} />
                    <span className="text-xs font-semibold">{band.label}</span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-cyan-300">{band.range}</div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-400">{band.description}</div>
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-slate-950/60 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">Entrainment Mode</span>
                {config.entrainmentMode === 'binaural' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-300">
                    <Headphones className="h-3 w-3" /> Headphones
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { id: 'binaural', label: 'Binaural' },
                    { id: 'isochronic', label: 'Isochronic' },
                    { id: 'monaural', label: 'Monaural' },
                    { id: 'off', label: 'Off' },
                  ] as Array<{ id: EntrainmentMode; label: string }>
                ).map((em) => (
                  <button
                    key={em.id}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, entrainmentMode: em.id }))}
                    className={`min-h-[44px] rounded-xl border px-2 py-2 text-xs font-medium transition ${
                      config.entrainmentMode === em.id
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                        : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    {em.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-950/60 p-4 text-xs">
              <label className="flex min-h-[40px] cursor-pointer items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 font-medium text-slate-200">
                  <Activity className="h-4 w-4 text-cyan-400" />
                  Dynamic Drift (Non-Repeating Undulations)
                </span>
                <input
                  type="checkbox"
                  checked={config.dynamicDrift}
                  onChange={(e) => onChangeConfig((p) => ({ ...p, dynamicDrift: e.target.checked }))}
                  className="h-4 w-4 accent-cyan-400"
                />
              </label>

              <div className="flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-500/5 p-2.5 text-[11px] text-slate-300">
                <Sun className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span>
                  <strong className="text-amber-200">
                    {activeBand.fadeToBlackOnSleep ? 'Sleep Fade-to-Black' : 'Grounding Return'}
                  </strong>
                  :{' '}
                  {activeBand.fadeToBlackOnSleep
                    ? `Descends gently to ${config.entrainmentCurve.returnHz} Hz Delta and fades smoothly to silence.`
                    : `Final ${config.entrainmentCurve.rampOutPct}% glides back to ${config.entrainmentCurve.returnHz} Hz Alpha (plus one-tap Ground Now 90s anytime).`}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 3: Audio Bed (8 Curated R2 Suites · 8 Procedural Scenes · Saved Local Stitches) */}
      {step === 3 && (
        <div className="space-y-4">
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
              <Disc3 className="h-3.5 w-3.5" />
              <span>8 Curated R2 Album Suites</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {PREBUILT_SESSIONS.map((suite) => {
                const active = config.trackId === suite.id;
                return (
                  <button
                    key={suite.id}
                    type="button"
                    onClick={() =>
                      onSelectPrebuiltSuite(suite, { matchHzAndVisuals: false, autoPlay: false })
                    }
                    className={`min-h-[58px] rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-white'
                        : 'border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="truncate text-xs font-semibold">{suite.title}</div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      {suite.musicalKey} · ~{Math.round(suite.durationSec / 60)}m
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-300">
              <Waves className="h-3.5 w-3.5" />
              <span>Procedural Soundscapes (100% Offline)</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {PROCEDURAL_SCENES.map((sc) => {
                const active = config.trackId === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, trackId: sc.id }))}
                    className={`min-h-[48px] rounded-xl border px-3 py-2 text-left text-xs transition ${
                      active
                        ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
                        : 'border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="truncate font-semibold">{sc.title}</div>
                    <div className="truncate text-[10px] text-slate-400">{sc.mood}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {savedAlbums.length > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <HardDrive className="h-3.5 w-3.5" />
                <span>Saved Local Stitches on Device ({savedAlbums.length})</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {savedAlbums.map((alb) => (
                  <button
                    key={alb.id}
                    type="button"
                    disabled={Boolean(loadingAlbumId)}
                    onClick={async () => {
                      setLoadingAlbumId(alb.id);
                      try {
                        await onLoadSavedAlbum(alb.id);
                      } finally {
                        setLoadingAlbumId(null);
                      }
                    }}
                    className="min-h-[52px] rounded-xl border border-slate-800 bg-slate-900/70 p-2.5 text-left text-xs text-slate-200 transition hover:border-emerald-400/50 disabled:opacity-50"
                  >
                    <div className="truncate font-semibold">
                      {loadingAlbumId === alb.id ? 'Loading…' : alb.name}
                    </div>
                    <div className="font-mono text-[10px] text-slate-400">
                      {alb.trackCount} tracks · ~{Math.max(1, Math.round(alb.totalDurationSec / 60))}m
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* STEP 4: Visuals, Duration & Save to My Sessions */}
      {step === 4 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {VISUAL_MODE_CARDS.map((vm) => {
              const active = config.visualMode === vm.id;
              return (
                <button
                  key={vm.id}
                  type="button"
                  onClick={() => onChangeConfig((p) => ({ ...p, visualMode: vm.id }))}
                  className={`min-h-[58px] rounded-xl border p-2.5 text-left transition ${
                    active
                      ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
                      : 'border-slate-800 bg-slate-900/65 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="text-xs font-semibold">{vm.label}</div>
                  <div className="mt-0.5 text-[10px] text-slate-400">{vm.hint}</div>
                </button>
              );
            })}
          </div>

          {config.visualMode === 'fractal' && (
            <label className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-400/25 bg-cyan-950/20 px-4 py-3 text-xs">
              <span className="inline-flex items-center gap-2 font-medium text-cyan-200">
                <Sparkles className="h-4 w-4 text-cyan-300" />
                Fractal Cymatic Geometry Overlay
              </span>
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round((config.cymaticOverlay ?? 0) * 100)}
                  onChange={(e) =>
                    onChangeConfig((p) => ({ ...p, cymaticOverlay: Number(e.target.value) / 100 }))
                  }
                  className="w-32 cursor-pointer"
                />
                <span className="w-9 text-right font-mono text-cyan-200">
                  {Math.round((config.cymaticOverlay ?? 0) * 100)}%
                </span>
              </div>
            </label>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5">
            <span className="text-xs font-semibold text-slate-300">Session Duration</span>
            <div className="flex flex-wrap gap-1.5">
              {BUILDER_DURATIONS.map((min) => {
                const active = Math.round(config.durationSec / 60) === min;
                return (
                  <button
                    key={min}
                    type="button"
                    onClick={() => onChangeConfig((p) => ({ ...p, durationSec: min * 60 }))}
                    className={`min-h-[38px] min-w-[44px] rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                        : 'border border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                    }`}
                  >
                    {min}m
                  </button>
                );
              })}
            </div>
          </div>

          {/* Name & Save to My Sessions */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-violet-400/30 bg-violet-950/20 p-3.5">
            <input
              type="text"
              maxLength={56}
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              placeholder={`Session name (e.g. ${formatToneStackSummary(layers)} ${activeBand.label})`}
              className="min-h-[44px] min-w-[210px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-violet-400"
            />
            <button
              type="button"
              onClick={handleSaveClick}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-400 to-amber-300 px-4 py-2 text-xs font-semibold text-slate-950 shadow transition hover:brightness-105"
            >
              <Save className="h-4 w-4" />
              Save to My Sessions
            </button>
          </div>
          {savedFeedback && (
            <p className="text-xs font-medium text-emerald-300">{savedFeedback}</p>
          )}
        </div>
      )}
    </div>
  );
};

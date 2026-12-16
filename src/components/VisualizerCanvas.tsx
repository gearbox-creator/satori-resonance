import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  ShieldAlert,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wind,
} from 'lucide-react';
import {
  BREATH_PACER_MODES,
  type BreathPacerMode,
  type BreathPacerState,
  type SacredGeometryForm,
  type SessionConfig,
  type VisualFlowSpeed,
  type VisualPaletteId,
  type VisualShaderMode,
} from '../data/presets';
import { sharedAudioEngine, type GroundingTelemetry } from '../engine/audioEngine';
import {
  HolographicVisualEngine,
  SAFE_PULSE_THRESHOLD,
  type VisualEngineDiagnostics,
} from '../engine/visualEngine';

export interface ActiveVisualOverride {
  hueDeg?: number;
  saturation01?: number;
  value01?: number;
  modHz?: number;
}

interface VisualizerCanvasProps {
  config: SessionConfig;
  visualOverride?: ActiveVisualOverride | null;
  highContrastOptIn: boolean;
  onRequestHighContrastOptIn: () => void;
  onUpdateVisualConfig: (
    patch: Partial<
      Pick<
        SessionConfig,
        | 'visualMode'
        | 'sacredGeometryForm'
        | 'visualPulseDepth'
        | 'visualSymmetry'
        | 'visualFlowSpeed'
        | 'visualPalette'
        | 'visualAutoMorph'
        | 'breathPacer'
        | 'breathPhaseChime'
      >
    >
  ) => void;
  isPlaying: boolean;
  grounding: GroundingTelemetry;
  breath: BreathPacerState;
  onPlayPause: () => void;
  onGroundNow: () => void;
  isFullscreen?: boolean;
  onSetFullscreen?: (next: boolean) => void;
}

const SACRED_FORMS: Array<{ id: SacredGeometryForm; label: string; shortLabel: string }> = [
  { id: 'flower', label: 'Flower of Life', shortLabel: 'Flower' },
  { id: 'merkaba', label: 'Spinning Merkaba', shortLabel: 'Merkaba' },
  { id: 'tree', label: 'Tree of Life', shortLabel: 'Tree' },
  { id: 'cycle', label: 'Cycle All', shortLabel: 'Cycle' },
];

const BREATH_SHORT_LABELS: Record<BreathPacerMode, string> = {
  off: 'Off',
  coherence: '5.5–5.5',
  box: 'Box 4–4',
  'sleep-478': '4–7–8',
};

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function getNativeFullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function exitNativeFullscreen(): void {
  const doc = document as WebkitDocument;
  if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
    doc.exitFullscreen().catch(() => {});
  } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
    try {
      void doc.webkitExitFullscreen();
    } catch {
      // ignore
    }
  }
}

function requestNativeFullscreen(el: HTMLElement | null): void {
  if (!el) return;
  const wEl = el as WebkitElement;
  if (typeof wEl.requestFullscreen === 'function') {
    wEl.requestFullscreen().catch(() => {});
  } else if (typeof wEl.webkitRequestFullscreen === 'function') {
    try {
      void wEl.webkitRequestFullscreen();
    } catch {
      // ignore
    }
  }
}

const VISUAL_MODES: Array<{ id: VisualShaderMode; label: string; fullTitle: string }> = [
  { id: 'fractal', label: 'Fractal', fullTitle: 'Holographic Fractal (1)' },
  { id: 'nebula', label: 'Nebula', fullTitle: '3D Fractal Nebula (2)' },
  { id: 'sacred', label: 'Sacred', fullTitle: 'Sacred Geometry (3)' },
  { id: 'cymatic', label: 'Cymatic', fullTitle: 'Cymatic Mandala (4)' },
  { id: 'aurora', label: 'Aurora', fullTitle: 'Holographic Aurora (5)' },
  { id: 'volumetric', label: 'Volumetric', fullTitle: 'Volumetric Light Field (6)' },
  { id: 'ganzfeld', label: 'Ganzfeld', fullTitle: 'Ganzfeld Color Wash (7)' },
  { id: 'dark', label: 'Dark', fullTitle: 'Dark / Audio-Only (8)' },
];

const FLOW_SPEEDS: Array<{ id: VisualFlowSpeed; label: string }> = [
  { id: 'slow', label: 'Slow' },
  { id: 'medium', label: 'Medium' },
  { id: 'deep', label: 'Deep' },
];

const COLOR_PALETTES: Array<{ id: VisualPaletteId; label: string }> = [
  { id: 'sync', label: 'Sync to Hz' },
  { id: 'prism', label: 'Iridescent Prism' },
  { id: 'emerald-gold', label: 'Emerald & Gold' },
  { id: 'cosmic-violet', label: 'Cosmic Violet' },
  { id: 'solar-amber', label: 'Solar Amber' },
];

function formatMiniClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const VisualizerCanvas: React.FC<VisualizerCanvasProps> = ({
  config,
  visualOverride,
  highContrastOptIn,
  onRequestHighContrastOptIn,
  onUpdateVisualConfig,
  isPlaying,
  grounding,
  breath,
  onPlayPause,
  onGroundNow,
  isFullscreen = false,
  onSetFullscreen,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestPropsRef = useRef({ config, visualOverride, highContrastOptIn, isFullscreen });
  latestPropsRef.current = { config, visualOverride, highContrastOptIn, isFullscreen };

  // Pure Fullscreen auto-hide cursor (2.0s), floating pill (2.5s), and opt-in breath halo
  const [fsPillVisible, setFsPillVisible] = useState(false);
  const [fsCursorHidden, setFsCursorHidden] = useState(false);
  const [fsShowBreathHalo, setFsShowBreathHalo] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const cursorTimerRef = useRef<number | null>(null);
  const pillTimerRef = useRef<number | null>(null);

  const [diag, setDiag] = useState<VisualEngineDiagnostics>({
    renderer: 'webgl2',
    estimatedDisplayHz: 60,
    aliasingGuardActive: false,
    reducedMotionActive: false,
    contextLost: false,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setDiag((prev) => ({ ...prev, contextLost: true }));
    };
    const onContextRestored = () => {
      setDiag((prev) => ({ ...prev, contextLost: false }));
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);

    const engine = new HolographicVisualEngine(
      canvas,
      () => {
        const {
          config: cfg,
          visualOverride: ov,
          highContrastOptIn: optIn,
          isFullscreen: fs,
        } = latestPropsRef.current;
        const telemetry = sharedAudioEngine.getPlaybackTelemetry(cfg);
        const baseHue = ov?.hueDeg ?? cfg.baseHue;
        let effectiveHue = baseHue;
        let effectivePulseDepth = cfg.visualPulseDepth;

        if (telemetry.grounding.active) {
          const gp = telemetry.grounding.progress01;
          const targetHue = telemetry.grounding.targetHueDeg;
          const deltaHue = ((targetHue - baseHue + 540) % 360) - 180;
          effectiveHue = ((baseHue + deltaHue * Math.min(1, gp * 1.35)) % 360 + 360) % 360;
          effectivePulseDepth = cfg.visualPulseDepth * Math.max(0, 1 - gp * 1.15);
        }

        return {
          mode: cfg.visualMode,
          sacredForm: cfg.sacredGeometryForm,
          symmetry: cfg.visualSymmetry,
          flowSpeed: cfg.visualFlowSpeed,
          palette: cfg.visualPalette,
          autoMorph: cfg.visualAutoMorph,
          isFullscreen: fs,
          hueDeg: effectiveHue,
          saturation01: ov?.saturation01 ?? 1.0,
          value01: telemetry.grounding.active
            ? Math.max(0.06, (ov?.value01 ?? 1.0) * (1 - Math.max(0, (telemetry.grounding.progress01 - 0.65) / 0.35)))
            : ov?.value01 ?? 1.0,
          carrierHz: cfg.carrierHz,
          modHz: ov?.modHz ?? telemetry.currentModHz,
          audioCurrentTime: telemetry.audioCurrentTime,
          progress01: telemetry.progress01,
          phaseRad: telemetry.phaseRad,
          fftEnergy: telemetry.fftEnergy,
          bassEnergy: telemetry.bassEnergy,
          midEnergy: telemetry.midEnergy,
          trebleEnergy: telemetry.trebleEnergy,
          breath01: telemetry.breath.value01,
          breathActive: telemetry.breath.active && !telemetry.grounding.active,
          pulseDepth: effectivePulseDepth,
          highContrastOptIn: optIn,
          isPlaying: telemetry.isPlaying,
        };
      },
      setDiag
    );

    engine.startLoop();
    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      engine.dispose();
    };
  }, []);

  const clearFsTimers = useCallback(() => {
    if (cursorTimerRef.current !== null) {
      window.clearTimeout(cursorTimerRef.current);
      cursorTimerRef.current = null;
    }
    if (pillTimerRef.current !== null) {
      window.clearTimeout(pillTimerRef.current);
      pillTimerRef.current = null;
    }
  }, []);

  const bumpFsActivity = useCallback(() => {
    clearFsTimers();
    setFsCursorHidden(false);
    setFsPillVisible(true);
    cursorTimerRef.current = window.setTimeout(() => setFsCursorHidden(true), 2000);
    pillTimerRef.current = window.setTimeout(() => setFsPillVisible(false), 2500);
  }, [clearFsTimers]);

  // Enter/exit pure zero-overlay fullscreen + native Fullscreen API sync + Escape key
  useEffect(() => {
    if (!isFullscreen) {
      clearFsTimers();
      setFsPillVisible(false);
      setFsCursorHidden(false);
      exitNativeFullscreen();
      return;
    }

    // Immediately start pure zero-overlay (pill hidden, cursor hides after 2s)
    setFsPillVisible(false);
    setFsCursorHidden(false);
    cursorTimerRef.current = window.setTimeout(() => setFsCursorHidden(true), 2000);

    if (!getNativeFullscreenElement()) {
      requestNativeFullscreen(containerRef.current);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitNativeFullscreen();
        onSetFullscreen?.(false);
      }
    };

    const onFsChange = () => {
      if (!getNativeFullscreenElement()) {
        onSetFullscreen?.(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      clearFsTimers();
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, [isFullscreen, onSetFullscreen, clearFsTimers]);

  const handleEnterFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    requestNativeFullscreen(containerRef.current);
    onSetFullscreen?.(true);
  };

  const handleExitFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    exitNativeFullscreen();
    onSetFullscreen?.(false);
  };

  return (
    <div
      ref={containerRef}
      onMouseMove={isFullscreen ? bumpFsActivity : undefined}
      onTouchStart={isFullscreen ? bumpFsActivity : undefined}
      onClick={isFullscreen ? bumpFsActivity : undefined}
      className={
        isFullscreen
          ? `fixed inset-0 z-50 flex h-full w-full flex-col bg-black select-none ${fsCursorHidden ? 'cursor-none' : 'cursor-default'}`
          : 'relative w-full min-w-0 overflow-hidden rounded-2xl border border-slate-700/40 bg-black shadow-2xl'
      }
    >
      <div
        className={
          isFullscreen
            ? 'relative h-full w-full flex-1'
            : 'relative aspect-[16/9] min-h-[260px] w-full sm:min-h-[350px]'
        }
      >
        <canvas ref={canvasRef} className="block h-full w-full" />

        {/* Delicate Translucent Breath Halo / Phase Cue (embedded mode, or opted-in during Fullscreen) */}
        {breath.active &&
          config.visualMode !== 'dark' &&
          (!isFullscreen || fsShowBreathHalo) && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                style={{
                  transform: `scale(${(0.76 + breath.value01 * 0.48).toFixed(3)})`,
                  opacity: Number((0.32 + breath.value01 * 0.45).toFixed(2)),
                }}
                className="flex h-32 w-32 items-center justify-center rounded-full border border-white/25 bg-white/[0.03] shadow-[0_0_45px_rgba(245,180,74,0.18)] backdrop-blur-[1px] transition-transform duration-150"
              >
                <span className="text-[11px] font-medium tracking-[0.22em] text-white/85 uppercase drop-shadow">
                  {breath.phaseLabel}
                </span>
              </div>
            </div>
          )}

        {/* Dark / Audio-Only label (only shown outside fullscreen or when pill wakes) */}
        {config.visualMode === 'dark' && (!isFullscreen || fsPillVisible) && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <EyeOff className="mb-2 h-6 w-6 text-slate-600" />
            <p className="text-xs tracking-widest text-slate-500 uppercase">
              Dark Audio-Only · Screen Wake Lock Active
            </p>
          </div>
        )}

        {/* Embedded mode top overlay badges — completely hidden in Pure Fullscreen */}
        {!isFullscreen && (
          <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-md">
                <Sparkles className="h-3 w-3 text-amber-400" />
                {diag.renderer.toUpperCase()} · {diag.estimatedDisplayHz} Hz
              </span>
              {config.visualAutoMorph && config.visualMode !== 'dark' && config.visualMode !== 'ganzfeld' && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-950/70 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur-md">
                  <Shuffle className="h-3 w-3" />
                  Auto-Morph
                </span>
              )}
              {diag.aliasingGuardActive && (
                <span className="rounded-full border border-cyan-400/30 bg-cyan-950/75 px-2.5 py-1 text-[11px] text-cyan-200 backdrop-blur-md">
                  &gt;20 Hz Anti-Alias Smooth
                </span>
              )}
              {diag.contextLost && (
                <span className="rounded-full border border-amber-400/40 bg-amber-950/80 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur-md">
                  Restoring GPU Context…
                </span>
              )}
              {diag.reducedMotionActive && (
                <span className="rounded-full border border-slate-500/40 bg-slate-900/80 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur-md">
                  Reduced Motion
                </span>
              )}
            </div>
          </div>
        )}

        {/* Pure Fullscreen Minimal Floating Pill (fades in on move/tap, fades to 0 after 2.5s) */}
        {isFullscreen && (
          <div
            className={`fixed inset-x-0 bottom-7 z-50 flex justify-center px-4 pb-[env(safe-area-inset-bottom)] transition-opacity duration-500 ${
              fsPillVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/70 px-3 py-2 text-xs text-slate-100 shadow-2xl backdrop-blur-xl"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPlayPause();
                  bumpFsActivity();
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/90 px-3.5 py-1.5 font-semibold text-slate-950 transition hover:bg-amber-300"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                {isPlaying ? 'Pause' : 'Resume'}
              </button>

              {isPlaying && (
                <button
                  type="button"
                  disabled={grounding.active}
                  onClick={(e) => {
                    e.stopPropagation();
                    onGroundNow();
                    bumpFsActivity();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 font-medium text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-70"
                >
                  <Sun className="h-3.5 w-3.5" />
                  {grounding.active ? `Grounding ${formatMiniClock(grounding.remainingSec)}` : 'Ground Now (90s)'}
                </button>
              )}

              {config.breathPacer !== 'off' && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFsShowBreathHalo((v) => !v);
                    bumpFsActivity();
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 font-medium transition ${
                    fsShowBreathHalo
                      ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200'
                      : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/15'
                  }`}
                >
                  <Wind className="h-3.5 w-3.5" />
                  Breath Cue
                </button>
              )}

              <button
                type="button"
                onClick={handleExitFullscreen}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 font-medium text-slate-200 transition hover:bg-white/15 hover:text-white"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                Exit Fullscreen
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Embedded Chrome: Single Calm Primary Row + Collapsible "Customize Visuals" Drawer */}
      {!isFullscreen && (
        <div className="border-t border-slate-800/80 bg-[#0a0e18]/95 px-4 py-2.5">
          {/* Single Primary Row: Swipeable on mobile (<640px), single line on desktop */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto sm:flex-wrap sm:overflow-visible">
              {VISUAL_MODES.map((m) => {
                const active = config.visualMode === m.id;
                return (
                  <React.Fragment key={m.id}>
                    <button
                      type="button"
                      title={m.fullTitle}
                      onClick={() => onUpdateVisualConfig({ visualMode: m.id })}
                      className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                          : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                      }`}
                    >
                      {m.label}
                    </button>

                    {m.id === 'sacred' && active && (
                      <div
                        role="group"
                        aria-label="Sacred Geometry Form"
                        className="inline-flex shrink-0 items-center rounded-full border border-amber-400/30 bg-amber-950/40 p-0.5 text-[11px]"
                      >
                        {SACRED_FORMS.map((sf) => (
                          <button
                            key={sf.id}
                            type="button"
                            title={sf.label}
                            onClick={() => onUpdateVisualConfig({ sacredGeometryForm: sf.id })}
                            className={`shrink-0 rounded-full px-2 py-0.5 font-medium transition ${
                              config.sacredGeometryForm === sf.id
                                ? 'bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/50'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {sf.shortLabel}
                          </button>
                        ))}
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {config.breathPacer !== 'off' && (
                <button
                  type="button"
                  onClick={() => setCustomizeOpen(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-cyan-400/35 bg-cyan-500/12 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                  title="Active Breath Pacer — click to customize"
                >
                  <Wind className="h-3 w-3" />
                  <span>{BREATH_SHORT_LABELS[config.breathPacer]}</span>
                </button>
              )}

              <button
                type="button"
                aria-expanded={customizeOpen}
                onClick={() => setCustomizeOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  customizeOpen
                    ? 'border-amber-400/45 bg-amber-400/15 text-amber-200'
                    : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-600 hover:text-white'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>Customize</span>
                {(config.visualAutoMorph || config.visualPalette !== 'sync' || config.breathPacer !== 'off') &&
                  !customizeOpen && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
                {customizeOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>

              <button
                type="button"
                onClick={handleEnterFullscreen}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-900/90 px-2.5 py-1 text-[11px] font-medium text-slate-100 transition hover:border-amber-400/50 hover:text-amber-200"
                title="Enter pure edge-to-edge fullscreen (F)"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Fullscreen</span>
              </button>
            </div>
          </div>

          {/* Collapsible "Customize Visuals" Drawer (closed by default) */}
          {customizeOpen && (
            <div className="mt-2.5 space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/70 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
                  Customize Visuals
                </span>
                <span className="text-[11px] text-slate-500">
                  Phase-locked to audio clock · Safe low-contrast default
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {/* Symmetry */}
                <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-2 text-[11px] text-slate-300">
                  <span>Symmetry</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={4}
                      max={12}
                      step={1}
                      value={config.visualSymmetry}
                      onChange={(e) => onUpdateVisualConfig({ visualSymmetry: Number(e.target.value) })}
                      className="w-20 cursor-pointer"
                    />
                    <span className="w-6 text-right font-mono text-slate-100">{config.visualSymmetry}×</span>
                  </div>
                </label>

                {/* Flow Speed */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-1.5 text-[11px] text-slate-300">
                  <span>Flow Speed</span>
                  <div className="inline-flex items-center gap-0.5 rounded-full border border-slate-800 bg-slate-950/90 p-0.5">
                    {FLOW_SPEEDS.map((sp) => (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => onUpdateVisualConfig({ visualFlowSpeed: sp.id })}
                        className={`rounded-full px-2 py-0.5 transition ${
                          config.visualFlowSpeed === sp.id
                            ? 'bg-cyan-400/20 text-cyan-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Color Palette */}
                <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-1.5 text-[11px] text-slate-300">
                  <span>Palette</span>
                  <select
                    aria-label="Color Palette"
                    value={config.visualPalette}
                    onChange={(e) =>
                      onUpdateVisualConfig({ visualPalette: e.target.value as VisualPaletteId })
                    }
                    className="rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-amber-400/60"
                  >
                    {COLOR_PALETTES.map((pal) => (
                      <option key={pal.id} value={pal.id}>
                        {pal.label}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Auto-Morph Journey */}
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-2 text-[11px] text-slate-200 transition hover:border-amber-400/35">
                  <span className="inline-flex items-center gap-1.5">
                    <Shuffle className="h-3.5 w-3.5 text-amber-400" />
                    Auto-Morph Journey
                  </span>
                  <input
                    type="checkbox"
                    checked={config.visualAutoMorph}
                    onChange={(e) => onUpdateVisualConfig({ visualAutoMorph: e.target.checked })}
                    className="accent-amber-400"
                  />
                </label>

                {/* Breath Pacer + Soft Phase Chime */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-1.5 text-[11px] text-slate-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Wind className="h-3.5 w-3.5 text-cyan-400" />
                    Breath
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Breath Pacer"
                      value={config.breathPacer}
                      onChange={(e) =>
                        onUpdateVisualConfig({ breathPacer: e.target.value as BreathPacerMode })
                      }
                      className="rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-cyan-400/60"
                    >
                      {BREATH_PACER_MODES.map((bm) => (
                        <option key={bm.id} value={bm.id}>
                          {bm.label}
                        </option>
                      ))}
                    </select>
                    {config.breathPacer !== 'off' && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateVisualConfig({ breathPhaseChime: !config.breathPhaseChime })
                        }
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                          config.breathPhaseChime
                            ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                            : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                        }`}
                        title="Soft crystalline harmonic chime on Inhale / Hold / Exhale transitions"
                      >
                        <Bell className="h-3 w-3" />
                        Chime
                      </button>
                    )}
                  </div>
                </div>

                {/* Visual Pulse + High-Contrast Safety Unlock */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-1.5 text-[11px] text-slate-300">
                  <span>Pulse</span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="range"
                      min={0}
                      max={highContrastOptIn ? 100 : Math.round(SAFE_PULSE_THRESHOLD * 100)}
                      value={Math.round(
                        Math.min(config.visualPulseDepth, highContrastOptIn ? 1 : SAFE_PULSE_THRESHOLD) * 100
                      )}
                      onChange={(e) => onUpdateVisualConfig({ visualPulseDepth: Number(e.target.value) / 100 })}
                      className="w-16 cursor-pointer"
                    />
                    <span className="w-7 text-right font-mono text-slate-100">
                      {Math.round(
                        Math.min(config.visualPulseDepth, highContrastOptIn ? 1 : SAFE_PULSE_THRESHOLD) * 100
                      )}
                      %
                    </span>
                    {!highContrastOptIn ? (
                      <button
                        type="button"
                        onClick={onRequestHighContrastOptIn}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300 transition hover:bg-amber-500/20"
                      >
                        <ShieldAlert className="h-3 w-3" />
                        &gt;35%
                      </button>
                    ) : (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                        Unlocked
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

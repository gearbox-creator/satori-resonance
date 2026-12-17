import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  Circle,
  Droplets,
  EyeOff,
  Maximize2,
  Minimize2,
  Moon,
  Music,
  Orbit,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Square as SquareIcon,
  Sun,
  Wind,
} from 'lucide-react';
import {
  BREATH_PACER_MODES,
  evaluateAutoLightJourney,
  type BreathPacerMode,
  type BreathPacerState,
  type CymaticGeometry,
  type CymaticMedium,
  type CymaticPlateFinish,
  type SacredGeometryForm,
  type SessionConfig,
  type VisualFlowSpeed,
  type VisualPaletteId,
  type VisualShaderMode,
} from '../data/presets';
import { sharedAudioEngine, type GroundingTelemetry } from '../engine/audioEngine';
import { computeLorentzianPlateModes, mapCanvasPointerToPlate } from '../engine/cymatics';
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
        | 'cymaticMedium'
        | 'cymaticGeometry'
        | 'cymaticPlateFinish'
        | 'cymaticScale'
        | 'cymaticAutoScale'
        | 'cymaticMusicRipples'
        | 'visualPulseDepth'
        | 'visualSymmetry'
        | 'visualFlowSpeed'
        | 'visualPalette'
        | 'visualAutoMorph'
        | 'cymaticOverlay'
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
  sleepBlackout?: boolean;
  onSetSleepBlackout?: (next: boolean) => void;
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

const AUTO_SCALE_MID = 2.525;
const AUTO_SCALE_AMP = 1.675; // seamless cosine breathing between 0.85x and 4.20x
const AUTO_SCALE_PERIOD_SEC = 150.0; // calm meditative ~150s cycle with resonant lock dwell

/** Smooth peak-dwelling wave shaping on c = cos(theta) in [-1, 1] (3.25x flatter near peaks). */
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
  sleepBlackout = false,
  onSetSleepBlackout,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<HolographicVisualEngine | null>(null);
  const [blackoutHintVisible, setBlackoutHintVisible] = useState(false);
  const [scatterSandNonce, setScatterSandNonce] = useState(0);
  const [liveAutoScale, setLiveAutoScale] = useState<number | null>(null);
  const autoScaleRef = useRef({
    wasEnabled: false,
    startTimeMs: 0,
    startRaw: 1.0,
    phase: Math.acos((AUTO_SCALE_MID - 1.0) / AUTO_SCALE_AMP),
    currentScale: 1.0,
    lastUiSyncMs: 0,
  });
  const quantumOrbitRef = useRef({
    yaw: 0.45,
    pitch: 0.28,
    velYaw: 0,
    velPitch: 0,
    dragging: false,
    pointerId: -1,
    lastX: 0,
    lastY: 0,
    autoOrbit: true,
    lastFrameMs: typeof performance !== 'undefined' ? performance.now() : 0,
    lastTapMs: 0,
  });
  const touchPlateRef = useRef({
    active: false,
    pointerId: -1,
    downX: 0,
    downY: 0,
    downMs: 0,
    maxTravelPx: 0,
    uvX: 0.5,
    uvY: 0.5,
    plateX: 0,
    plateY: 0,
    velX: 0,
    velY: 0,
    force: 0,
    insidePlate: false,
  });
  const latestPropsRef = useRef({
    config,
    visualOverride,
    highContrastOptIn,
    isFullscreen,
    scatterSandNonce,
  });
  latestPropsRef.current = {
    config,
    visualOverride,
    highContrastOptIn,
    isFullscreen,
    scatterSandNonce,
  };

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
          scatterSandNonce: scatterNonce,
        } = latestPropsRef.current;
        const telemetry = sharedAudioEngine.getPlaybackTelemetry(cfg);
        let baseHue = ov?.hueDeg ?? cfg.baseHue;
        let baseSat = ov?.saturation01 ?? 1.0;
        let baseVal = ov?.value01 ?? 1.0;

        if (!ov && cfg.autoLightJourney) {
          const journey = evaluateAutoLightJourney(cfg.entrainmentCurve, telemetry.progress01, {
            brainwaveState: cfg.brainwaveState,
            timeSec: telemetry.isPlaying ? telemetry.elapsedSec : telemetry.audioCurrentTime,
            breath01: telemetry.breath.value01,
            breathActive: telemetry.breath.active && !telemetry.grounding.active,
          });
          baseHue = journey.hueDeg;
          baseSat = journey.saturation01;
          baseVal = journey.luminance01;
        }

        let effectiveHue = baseHue;
        let effectivePulseDepth = cfg.visualPulseDepth;

        if (telemetry.grounding.active) {
          const gp = telemetry.grounding.progress01;
          const targetHue = telemetry.grounding.targetHueDeg;
          const deltaHue = ((targetHue - baseHue + 540) % 360) - 180;
          effectiveHue = ((baseHue + deltaHue * Math.min(1, gp * 1.35)) % 360 + 360) % 360;
          effectivePulseDepth = cfg.visualPulseDepth * Math.max(0, 1 - gp * 1.15);
        }

        const activeTones = telemetry.activeTones;
        const toneHz: [number, number, number, number] = [
          activeTones[0]?.hz ?? cfg.carrierHz,
          activeTones[1]?.hz ?? 0,
          activeTones[2]?.hz ?? 0,
          activeTones[3]?.hz ?? 0,
        ];
        const toneAmp: [number, number, number, number] = [
          activeTones[0]?.amp ?? 1,
          activeTones[1]?.amp ?? 0,
          activeTones[2]?.amp ?? 0,
          activeTones[3]?.amp ?? 0,
        ];

        const orb = quantumOrbitRef.current;
        const nowOrbMs = performance.now();
        const dtOrb = Math.min(0.05, Math.max(0.001, (nowOrbMs - orb.lastFrameMs) / 1000));
        orb.lastFrameMs = nowOrbMs;
        if (!orb.dragging) {
          orb.yaw += orb.velYaw;
          orb.pitch = Math.max(-1.25, Math.min(1.25, orb.pitch + orb.velPitch));
          orb.velYaw *= 0.92;
          orb.velPitch *= 0.92;
          if (Math.abs(orb.velYaw) < 0.00005) orb.velYaw = 0;
          if (Math.abs(orb.velPitch) < 0.00005) orb.velPitch = 0;
          if (orb.autoOrbit) {
            orb.yaw += 0.24 * dtOrb;
            const targetPitch = 0.26 + 0.14 * Math.sin(telemetry.audioCurrentTime * 0.18);
            orb.pitch += (targetPitch - orb.pitch) * Math.min(1, dtOrb * 2.2);
          }
        }

        const autoScaleEnabled = Boolean(cfg.cymaticAutoScale);
        const manualScale = cfg.cymaticScale ?? 1.0;
        const as = autoScaleRef.current;
        let effectiveCymaticScale = manualScale;
        if (autoScaleEnabled) {
          if (!as.wasEnabled) {
            as.wasEnabled = true;
            as.startTimeMs = nowOrbMs;
            as.startRaw = manualScale;
            const norm = Math.max(-1, Math.min(1, (AUTO_SCALE_MID - manualScale) / AUTO_SCALE_AMP));
            as.phase = Math.acos(invertDwellCosShape(norm));
            as.currentScale = manualScale;
            as.lastUiSyncMs = 0;
          }

          // Resonant lock dwell: in Chladni Sand, slow smoothly when locked onto a brass-plate
          // eigenfrequency so each mandala dwells gracefully before gliding to the next mode.
          let dwellSpeed = 1.0;
          if (cfg.visualMode === 'cymatic' && (cfg.cymaticMedium ?? 'water') === 'sand') {
            const liveModal = computeLorentzianPlateModes(
              cfg.cymaticGeometry ?? 'circle',
              [{ hz: toneHz[0], amp: 1.0 }],
              as.currentScale
            );
            dwellSpeed = 1.0 - 0.72 * Math.pow(liveModal.resonanceSharpness, 1.45);
          }

          as.phase = (as.phase + ((Math.PI * 2) / AUTO_SCALE_PERIOD_SEC) * dtOrb * dwellSpeed) % (Math.PI * 2);
          const rawCos = Math.cos(as.phase);
          const waveScale = AUTO_SCALE_MID - AUTO_SCALE_AMP * dwellCosShape(rawCos);
          const elapsedSec = Math.max(0, (nowOrbMs - as.startTimeMs) / 1000);
          const entry = Math.min(1, elapsedSec / 2.0);
          const entryEase = 0.5 - 0.5 * Math.cos(Math.PI * entry);
          effectiveCymaticScale = as.startRaw + (waveScale - as.startRaw) * entryEase;
          as.currentScale = effectiveCymaticScale;
          if (nowOrbMs - as.lastUiSyncMs >= 110) {
            as.lastUiSyncMs = nowOrbMs;
            const rounded = Number(effectiveCymaticScale.toFixed(2));
            setLiveAutoScale((prev) => (prev === rounded ? prev : rounded));
          }
        } else {
          if (as.wasEnabled) {
            as.wasEnabled = false;
            setLiveAutoScale(null);
          }
          as.currentScale = manualScale;
        }

        const tp = touchPlateRef.current;
        const touchForceOut = tp.force;
        const touchVelXOut = tp.velX;
        const touchVelYOut = tp.velY;
        if (!tp.active) {
          tp.force *= 0.84;
          if (tp.force < 0.004) tp.force = 0;
        } else {
          tp.force = Math.max(0.75, tp.force * 0.94);
        }
        tp.velX *= 0.72;
        tp.velY *= 0.72;

        return {
          mode: cfg.visualMode,
          sacredForm: cfg.sacredGeometryForm,
          cymaticMedium: cfg.cymaticMedium ?? 'water',
          cymaticGeometry: cfg.cymaticGeometry ?? 'circle',
          cymaticPlateFinish: cfg.cymaticPlateFinish ?? 'obsidian-brass',
          cymaticScale: effectiveCymaticScale,
          cymaticMusicRipples: cfg.cymaticMusicRipples !== false,
          musicRippleSample: telemetry.musicRippleSample,
          trackedMusicHz: telemetry.trackedMusicHz,
          trackedMusicConfidence: telemetry.trackedMusicConfidence,
          musicEnergy: telemetry.musicEnergy,
          carrierAudible: telemetry.carrierAudible,
          touchUvX: tp.uvX,
          touchUvY: tp.uvY,
          touchPlateX: tp.plateX,
          touchPlateY: tp.plateY,
          touchVelX: touchVelXOut,
          touchVelY: touchVelYOut,
          touchForce: touchForceOut,
          scatterSandNonce: scatterNonce,
          quantumOrbitYaw: orb.yaw,
          quantumOrbitPitch: orb.pitch,
          symmetry: cfg.visualSymmetry,
          flowSpeed: cfg.visualFlowSpeed,
          palette: cfg.visualPalette,
          autoMorph: cfg.visualAutoMorph,
          cymaticOverlay: cfg.cymaticOverlay ?? 0,
          isFullscreen: fs,
          hueDeg: effectiveHue,
          saturation01: baseSat,
          value01: telemetry.grounding.active
            ? Math.max(0.06, baseVal * (1 - Math.max(0, (telemetry.grounding.progress01 - 0.65) / 0.35)))
            : baseVal,
          carrierHz: toneHz[0],
          toneHz,
          toneAmp,
          toneCount: Math.max(1, Math.min(4, activeTones.length)),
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

    engineRef.current = engine;
    engine.setPaused(Boolean(sleepBlackout));
    if (!sleepBlackout) {
      engine.startLoop();
    }
    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      engineRef.current = null;
      engine.dispose();
    };
  }, []);

  // Pause GPU loop to true 0 fps during Bedside Sleep Blackout & show 3-second fading wake hint
  useEffect(() => {
    engineRef.current?.setPaused(Boolean(sleepBlackout));
    if (!sleepBlackout) {
      setBlackoutHintVisible(false);
      return;
    }
    setBlackoutHintVisible(true);
    const timer = window.setTimeout(() => setBlackoutHintVisible(false), 3000);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSetSleepBlackout?.(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sleepBlackout, onSetSleepBlackout]);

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

  const isQuantumActive =
    config.visualMode === 'cymatic' && (config.cymaticMedium ?? 'water') === 'quantum';
  const isTouchPlateActive =
    config.visualMode === 'cymatic' && (config.cymaticMedium ?? 'water') !== 'quantum';

  const handleQuantumPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isQuantumActive) {
      const orb = quantumOrbitRef.current;
      const now = performance.now();
      // Double-tap on touch smoothly returns to gentle auto-orbit
      if (e.pointerType === 'touch' && now - orb.lastTapMs < 320) {
        orb.autoOrbit = true;
        orb.velYaw = 0;
        orb.velPitch = 0;
        orb.dragging = false;
        orb.lastTapMs = 0;
        return;
      }
      orb.lastTapMs = now;
      orb.dragging = true;
      orb.autoOrbit = false;
      orb.pointerId = e.pointerId;
      orb.lastX = e.clientX;
      orb.lastY = e.clientY;
      orb.velYaw = 0;
      orb.velPitch = 0;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if capture unsupported
      }
      return;
    }

    if (!isTouchPlateActive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const coords = mapCanvasPointerToPlate(
      e.clientX,
      e.clientY,
      rect,
      config.cymaticGeometry ?? 'circle'
    );
    const tp = touchPlateRef.current;
    tp.active = true;
    tp.pointerId = e.pointerId;
    tp.downX = e.clientX;
    tp.downY = e.clientY;
    tp.downMs = performance.now();
    tp.maxTravelPx = 0;
    tp.uvX = coords.uvX;
    tp.uvY = coords.uvY;
    tp.plateX = coords.plateX;
    tp.plateY = coords.plateY;
    tp.velX = 0;
    tp.velY = 0;
    tp.insidePlate = coords.insidePlate;
    tp.force = coords.insidePlate ? 1.0 : 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
  };

  const handleQuantumPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isQuantumActive) {
      const orb = quantumOrbitRef.current;
      if (!orb.dragging || orb.pointerId !== e.pointerId) return;
      const dx = e.clientX - orb.lastX;
      const dy = e.clientY - orb.lastY;
      orb.lastX = e.clientX;
      orb.lastY = e.clientY;
      orb.yaw += dx * 0.0075;
      orb.pitch = Math.max(-1.25, Math.min(1.25, orb.pitch + dy * 0.0065));
      orb.velYaw = dx * 0.0042;
      orb.velPitch = dy * 0.0036;
      return;
    }

    if (!isTouchPlateActive) return;
    const tp = touchPlateRef.current;
    if (!tp.active || tp.pointerId !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const coords = mapCanvasPointerToPlate(
      e.clientX,
      e.clientY,
      rect,
      config.cymaticGeometry ?? 'circle'
    );
    const travel = Math.hypot(e.clientX - tp.downX, e.clientY - tp.downY);
    if (travel > tp.maxTravelPx) tp.maxTravelPx = travel;

    const dvx = coords.plateX - tp.plateX;
    const dvy = coords.plateY - tp.plateY;
    tp.uvX = coords.uvX;
    tp.uvY = coords.uvY;
    tp.plateX = coords.plateX;
    tp.plateY = coords.plateY;
    tp.velX = Math.max(-0.12, Math.min(0.12, dvx * 2.2));
    tp.velY = Math.max(-0.12, Math.min(0.12, dvy * 2.2));
    tp.insidePlate = coords.insidePlate;
    tp.force = coords.insidePlate ? 1.05 : 0;
  };

  const handleQuantumPointerEnd = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const orb = quantumOrbitRef.current;
    if (orb.dragging && orb.pointerId === e.pointerId) {
      orb.dragging = false;
      orb.pointerId = -1;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      return;
    }

    const tp = touchPlateRef.current;
    if (tp.active && tp.pointerId === e.pointerId) {
      const elapsedMs = performance.now() - tp.downMs;
      const isCleanTap = tp.maxTravelPx < 10 && elapsedMs < 280 && tp.insidePlate;
      tp.active = false;
      tp.pointerId = -1;
      if (isCleanTap && isTouchPlateActive) {
        // Crisp concentric tap pulse + delicate key-matched Tibetan singing bowl ping
        tp.force = 1.25;
        sharedAudioEngine.triggerInteractiveBowlTap(config, tp.plateX * 2.1);
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
  };

  const handleQuantumDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isQuantumActive) return;
    e.stopPropagation();
    const orb = quantumOrbitRef.current;
    orb.autoOrbit = true;
    orb.velYaw = 0;
    orb.velPitch = 0;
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
        <canvas
          ref={canvasRef}
          onPointerDown={handleQuantumPointerDown}
          onPointerMove={handleQuantumPointerMove}
          onPointerUp={handleQuantumPointerEnd}
          onPointerCancel={handleQuantumPointerEnd}
          onDoubleClick={handleQuantumDoubleClick}
          className={`block h-full w-full ${
            isQuantumActive && (!isFullscreen || !fsCursorHidden)
              ? 'touch-none cursor-grab active:cursor-grabbing'
              : isTouchPlateActive && (!isFullscreen || !fsCursorHidden)
                ? 'touch-none cursor-pointer'
                : ''
          }`}
        />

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

        {/* Dark / Audio-Only label + 1-tap Bedside Sleep Blackout pill */}
        {config.visualMode === 'dark' && !sleepBlackout && (!isFullscreen || fsPillVisible) && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
            <EyeOff className="h-6 w-6 text-slate-600" />
            <p className="text-xs tracking-widest text-slate-500 uppercase">
              Dark Audio-Only · {isPlaying ? 'Screen Wake Lock Active' : 'Ready'}
            </p>
            {onSetSleepBlackout && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetSleepBlackout(true);
                }}
                className="pointer-events-auto inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-indigo-400/35 bg-indigo-950/50 px-3.5 py-1.5 text-xs font-medium text-indigo-200 transition hover:border-indigo-300/60 hover:bg-indigo-900/60"
                title="Pure #000000 OLED blackout at 0 fps + 3-minute exponential audio sleep fade"
              >
                <Moon className="h-3.5 w-3.5" />
                Sleep Blackout
              </button>
            )}
          </div>
        )}

        {/* True Pure #000000 OLED Bedside Sleep Blackout Overlay (0 fps GPU pause, tap anywhere to wake) */}
        {sleepBlackout && (
          <div
            role="button"
            tabIndex={0}
            aria-label="Sleep Blackout active. Tap anywhere to wake."
            onClick={(e) => {
              e.stopPropagation();
              onSetSleepBlackout?.(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
                e.preventDefault();
                onSetSleepBlackout?.(false);
              }
            }}
            className="fixed inset-0 z-[100] flex cursor-none flex-col items-center justify-center bg-[#000000] select-none"
          >
            <div
              className={`flex flex-col items-center gap-2 px-6 text-center transition-opacity duration-1000 ${
                blackoutHintVisible ? 'opacity-75' : 'opacity-0'
              }`}
            >
              <Moon className="h-5 w-5 text-slate-500" />
              <p className="text-xs font-medium tracking-widest text-slate-400 uppercase">
                Sleep Blackout · 0 fps OLED · 3-min Audio Sleep Fade
              </p>
              <p className="text-[11px] text-slate-500">Tap anywhere to wake</p>
            </div>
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
            {isQuantumActive && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/25 bg-black/55 px-2.5 py-1 text-[11px] text-indigo-200/90 backdrop-blur-md">
                <Orbit className="h-3 w-3 text-cyan-300" />
                Drag to orbit · Double-click to reset
              </span>
            )}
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

              {onSetSleepBlackout && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSetSleepBlackout(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/40 bg-indigo-500/15 px-3 py-1.5 font-medium text-indigo-200 transition hover:bg-indigo-500/25"
                  title="Pure #000000 OLED blackout at 0 fps + 3-minute exponential audio sleep fade"
                >
                  <Moon className="h-3.5 w-3.5" />
                  Sleep Blackout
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
          {/* Clean Wrapped Visual Mode Pill Grid inside elevated card container (all 8 modes visible on mobile) */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/55 p-1.5 shadow-inner">
              {VISUAL_MODES.map((m) => {
                const active = config.visualMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    title={m.fullTitle}
                    onClick={() => onUpdateVisualConfig({ visualMode: m.id })}
                    className={`min-h-[30px] shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                        : 'border border-slate-800/80 bg-slate-950/60 text-slate-400 hover:border-slate-600 hover:text-slate-200 sm:border-transparent sm:bg-transparent'
                    }`}
                  >
                    {m.label}
                  </button>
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

          {/* Dedicated Wrapped Sacred Geometry Sub-Row (matches Cymatic sub-bar styling & spacing) */}
          {config.visualMode === 'sacred' && (
            <div
              role="group"
              aria-label="Sacred Geometry Form"
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/20 bg-amber-950/20 px-2.5 py-1.5 text-[11px]"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-semibold tracking-wider text-amber-300/90 uppercase">
                  Sacred Form
                </span>
                <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-amber-400/25 bg-slate-950/75 p-0.5">
                  {SACRED_FORMS.map((sf) => (
                    <button
                      key={sf.id}
                      type="button"
                      title={sf.label}
                      onClick={() => onUpdateVisualConfig({ sacredGeometryForm: sf.id })}
                      className={`inline-flex min-h-[26px] shrink-0 items-center rounded-full px-2.5 py-0.5 font-medium transition ${
                        config.sacredGeometryForm === sf.id
                          ? 'bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/50'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {sf.label}
                    </button>
                  ))}
                </div>
              </div>
              <span className="hidden font-mono text-[10px] text-amber-200/70 sm:inline">
                Harmonic WebGL2 Projection
              </span>
            </div>
          )}

          {/* Dedicated Compact Cymatic Sub-Row (keeps primary 8-mode bar cleanly on 1 line) */}
          {config.visualMode === 'cymatic' && (
            <div
              role="group"
              aria-label="Physical Cymatic Controls"
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/20 bg-cyan-950/20 px-2.5 py-1.5 text-[11px]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex flex-wrap items-center rounded-full border border-cyan-400/25 bg-slate-950/75 p-0.5">
                  {(
                    [
                      { id: 'water', label: 'Water Dish' },
                      { id: 'sand', label: 'Chladni Sand' },
                      { id: 'fractal', label: 'Cymatic Fractal' },
                      { id: 'quantum', label: 'Quantum Field' },
                    ] as Array<{ id: CymaticMedium; label: string }>
                  ).map((med) => (
                    <button
                      key={med.id}
                      type="button"
                      onClick={() => onUpdateVisualConfig({ cymaticMedium: med.id })}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition ${
                        (config.cymaticMedium ?? 'water') === med.id
                          ? med.id === 'fractal'
                            ? 'bg-violet-400/25 text-violet-100 ring-1 ring-violet-400/55'
                            : med.id === 'quantum'
                              ? 'bg-indigo-400/25 text-indigo-100 ring-1 ring-indigo-400/55'
                              : 'bg-cyan-400/25 text-cyan-100 ring-1 ring-cyan-400/50'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {med.id === 'water' && <Droplets className="h-2.5 w-2.5" />}
                      {med.id === 'fractal' && <Sparkles className="h-2.5 w-2.5" />}
                      {med.id === 'quantum' && <Orbit className="h-2.5 w-2.5" />}
                      {med.label}
                    </button>
                  ))}
                </div>

                <div className="inline-flex flex-wrap items-center rounded-full border border-amber-400/25 bg-slate-950/75 p-0.5">
                  {(
                    (config.cymaticMedium ?? 'water') === 'sand'
                      ? [
                          { id: 'circle', label: 'Circle' },
                          { id: 'polar', label: 'Pure Polar' },
                          { id: 'square', label: 'Square' },
                        ]
                      : [
                          { id: 'circle', label: 'Circle' },
                          { id: 'square', label: 'Square' },
                        ]
                  ).map((g) => {
                    const currentGeom =
                      (config.cymaticMedium ?? 'water') !== 'sand' && config.cymaticGeometry === 'polar'
                        ? 'circle'
                        : (config.cymaticGeometry ?? 'circle');
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() =>
                          onUpdateVisualConfig({ cymaticGeometry: g.id as CymaticGeometry })
                        }
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition ${
                          currentGeom === g.id
                            ? 'bg-amber-400/25 text-amber-100 ring-1 ring-amber-400/50'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {g.id === 'square' ? (
                          <SquareIcon className="h-2.5 w-2.5" />
                        ) : g.id === 'polar' ? (
                          <Sun className="h-2.5 w-2.5" />
                        ) : (
                          <Circle className="h-2.5 w-2.5" />
                        )}
                        {g.label}
                      </button>
                    );
                  })}
                </div>

                {(config.cymaticMedium ?? 'water') === 'sand' && (
                  <div
                    role="group"
                    aria-label="Chladni Plate Finish"
                    className="inline-flex items-center rounded-full border border-amber-500/30 bg-slate-950/75 p-0.5"
                  >
                    {(
                      [
                        { id: 'obsidian-brass', label: 'Obsidian Brass' },
                        { id: 'copper-gold', label: 'Copper / Gold' },
                      ] as Array<{ id: CymaticPlateFinish; label: string }>
                    ).map((fin) => (
                      <button
                        key={fin.id}
                        type="button"
                        onClick={() => onUpdateVisualConfig({ cymaticPlateFinish: fin.id })}
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition ${
                          (config.cymaticPlateFinish ?? 'obsidian-brass') === fin.id
                            ? fin.id === 'copper-gold'
                              ? 'bg-amber-500/30 text-amber-100 ring-1 ring-amber-400/60'
                              : 'bg-slate-700/80 text-slate-100 ring-1 ring-amber-400/45'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            background:
                              fin.id === 'copper-gold'
                                ? 'linear-gradient(135deg, #e8b872, #9d5c2b)'
                                : 'linear-gradient(135deg, #1e293b, #d4a84e)',
                          }}
                        />
                        {fin.label}
                      </button>
                    ))}
                  </div>
                )}

                <div
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/75 bg-slate-950/75 px-2.5 py-0.5 text-slate-300"
                  title="Virtual plate size / zoom (0.5x bold primary modes to 6.0x ultra-dense fine lattices)"
                >
                  <span className="text-[10px] font-medium tracking-wide text-slate-400 uppercase">
                    Scale
                  </span>
                  <input
                    type="range"
                    aria-label="Plate Scale"
                    min={0.5}
                    max={6.0}
                    step={config.cymaticAutoScale ? 0.01 : 0.05}
                    value={
                      config.cymaticAutoScale
                        ? (liveAutoScale ?? config.cymaticScale ?? 1.0)
                        : (config.cymaticScale ?? 1.0)
                    }
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      autoScaleRef.current.currentScale = nextVal;
                      onUpdateVisualConfig({
                        cymaticScale: nextVal,
                        ...(config.cymaticAutoScale ? { cymaticAutoScale: false } : {}),
                      });
                    }}
                    className="w-20 cursor-pointer accent-cyan-400"
                  />
                  <span className="w-9 text-right font-mono text-[11px] text-cyan-200">
                    {(config.cymaticAutoScale
                      ? (liveAutoScale ?? config.cymaticScale ?? 1.0)
                      : (config.cymaticScale ?? 1.0)
                    )
                      .toFixed(2)
                      .replace(/0$/, '')}
                    ×
                  </span>
                  <button
                    type="button"
                    aria-pressed={Boolean(config.cymaticAutoScale)}
                    onClick={() => {
                      if (config.cymaticAutoScale) {
                        const frozen = Number(autoScaleRef.current.currentScale.toFixed(2));
                        onUpdateVisualConfig({
                          cymaticAutoScale: false,
                          cymaticScale: Math.max(0.5, Math.min(6.0, frozen)),
                        });
                      } else {
                        onUpdateVisualConfig({ cymaticAutoScale: true });
                      }
                    }}
                    title="Seamless meditative ~100s cosine breathing between 0.85× and 4.2×"
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide transition ${
                      config.cymaticAutoScale
                        ? 'bg-cyan-400/25 text-cyan-100 ring-1 ring-cyan-400/60'
                        : 'bg-slate-900/90 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                    }`}
                  >
                    Auto
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateVisualConfig({
                      cymaticMusicRipples: !(config.cymaticMusicRipples !== false),
                    })
                  }
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition ${
                    config.cymaticMusicRipples !== false
                      ? 'bg-emerald-400/20 text-emerald-200 ring-1 ring-emerald-400/45'
                      : 'border border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-white'
                  }`}
                  title="Feed live music & soundscape energy into the physical wave dish"
                >
                  <Music className="h-2.5 w-2.5" />
                  Music Ripples
                </button>

                {(config.cymaticMedium ?? 'water') === 'sand' && (
                  <button
                    type="button"
                    onClick={() => setScatterSandNonce((n) => n + 1)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-200 transition hover:bg-amber-500/25"
                    title="Re-scatter sand grains evenly across the vibrating plate"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    Scatter Sand
                  </button>
                )}
              </div>
            </div>
          )}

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

                {/* Cymatic Geometry Overlay (for Fractal mode) */}
                <label
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/55 px-3 py-2 text-[11px] text-slate-300"
                  title="Layer live resonant standing-wave cymatics softly over Holographic Fractal"
                >
                  <span className="truncate">
                    Cymatic Overlay
                    {config.visualMode !== 'fractal' && (
                      <span className="ml-1 text-[10px] text-slate-500">(Fractal)</span>
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round((config.cymaticOverlay ?? 0) * 100)}
                      onChange={(e) =>
                        onUpdateVisualConfig({ cymaticOverlay: Number(e.target.value) / 100 })
                      }
                      className="w-20 cursor-pointer"
                    />
                    <span className="w-8 text-right font-mono text-cyan-200">
                      {Math.round((config.cymaticOverlay ?? 0) * 100)}%
                    </span>
                  </div>
                </label>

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

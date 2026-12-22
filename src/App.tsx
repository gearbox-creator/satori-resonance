import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Clock,
  Cpu,
  Download,
  Lock,
  RefreshCw,
  Share,
  ShieldAlert,
  Sparkles,
  Unlock,
  Waves,
  X,
} from 'lucide-react';
import {
  DEFAULT_SESSION_CONFIG,
  getBrainwaveBand,
  shouldHoldWakeLock,
  withSingleCarrierTone,
  type BreathPacerState,
  type SessionConfig,
  type VisualShaderMode,
} from './data/presets';
import {
  deleteSavedAlbum,
  getSavedAlbum,
  listSavedAlbums,
  saveStitchAlbum,
  type SavedStitchAlbumMeta,
} from './engine/albumStore';
import {
  PREBUILT_SESSIONS,
  getAudioLabel,
  sharedAudioEngine,
  type GroundingTelemetry,
  type LoadedLocalTrack,
  type LocalTrackClip,
  type PrebuiltSessionItem,
} from './engine/audioEngine';
import { decodePresetHash, encodePresetHash } from './engine/shareCodec';
import { useMediaSession } from './hooks/useMediaSession';
import { usePwaLifecycle } from './hooks/usePwaLifecycle';
import { useWakeLock } from './hooks/useWakeLock';
import { MeditationPlayerTab } from './components/MeditationPlayerTab';
import { StickyMiniPlayer } from './components/StickyMiniPlayer';
import type { ActiveVisualOverride } from './components/VisualizerCanvas';

// Always lazy-loaded as a separate async chunk (0 kB up front for regular Meditation Player users).
// In production (VITE_LAXMAN_STUDIO=false), stays hidden until opt-in unlocked via footer or ?studio=lax.
const DEFAULT_STUDIO_UNLOCKED = import.meta.env.VITE_LAXMAN_STUDIO === 'true';
const AVS_STUDIO_UNLOCK_KEY = 'satori_avs_studio_unlocked';

const LazyLaxmanStudioTab = React.lazy(() => import('./components/LaxmanStudioTab'));

function hasStudioQueryParam(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('studio')?.toLowerCase() === 'lax';
  } catch {
    return false;
  }
}

function readInitialStudioUnlocked(): boolean {
  if (hasStudioQueryParam()) {
    try {
      localStorage.setItem(AVS_STUDIO_UNLOCK_KEY, 'true');
    } catch {
      // ignore storage errors
    }
    return true;
  }
  try {
    const stored = localStorage.getItem(AVS_STUDIO_UNLOCK_KEY);
    if (stored === 'true') return true;
    if (stored === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_STUDIO_UNLOCKED;
}

const MINDFUL_SECONDS_KEY = 'satori_mindful_seconds_v1';
const FAVORITES_KEY = 'satori_favorites_v1';

const VISUAL_MODE_HOTKEYS: readonly VisualShaderMode[] = [
  'fractal',
  'nebula',
  'sacred',
  'cymatic',
  'aurora',
  'volumetric',
  'ganzfeld',
  'dark',
];

const INITIAL_GROUNDING: GroundingTelemetry = {
  active: false,
  durationSec: 90,
  remainingSec: 0,
  progress01: 0,
  targetHueDeg: 38,
};

const INITIAL_BREATH: BreathPacerState = {
  active: false,
  value01: 0.5,
  phase: 'inhale',
  phaseLabel: '',
  phaseIndex: 0,
};

export function App() {
  const [avsStudioUnlocked, setAvsStudioUnlocked] = useState<boolean>(() => readInitialStudioUnlocked());
  const [activeTab, setActiveTab] = useState<'player' | 'studio'>(() =>
    hasStudioQueryParam() ? 'studio' : 'player'
  );
  const [config, setConfig] = useState<SessionConfig>(() => {
    const decoded = decodePresetHash(window.location.hash);
    return decoded ?? DEFAULT_SESSION_CONFIG;
  });
  const [toast, setToast] = useState<string | null>(() => {
    const decoded = decodePresetHash(window.location.hash);
    return decoded ? `Loaded shared recipe: "${decoded.name}"` : null;
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [currentModHz, setCurrentModHz] = useState(config.entrainmentCurve.startHz);
  const [grounding, setGrounding] = useState<GroundingTelemetry>(INITIAL_GROUNDING);
  const [breath, setBreath] = useState<BreathPacerState>(INITIAL_BREATH);
  const [activeMovementIndex, setActiveMovementIndex] = useState(0);
  const [streamStatus, setStreamStatus] = useState({
    currentTimeSec: 0,
    durationSec: 0,
    readyState: 0,
    paused: true,
    ambientRms: 0,
  });

  const [isMuted, setIsMuted] = useState(false);
  const preMuteVolumeRef = useRef(config.masterVolume);

  const [localClips, setLocalClips] = useState<LocalTrackClip[]>([]);
  const [localTrack, setLocalTrack] = useState<LoadedLocalTrack | null>(null);
  const [stitchCrossfadeSec, setStitchCrossfadeSec] = useState(12);
  const [savedAlbums, setSavedAlbums] = useState<SavedStitchAlbumMeta[]>([]);
  const [activeSavedAlbumName, setActiveSavedAlbumName] = useState<string | null>(null);

  const [visualOverride, setVisualOverride] = useState<ActiveVisualOverride | null>(null);
  const [isFullscreenVisualizer, setIsFullscreenVisualizer] = useState(false);

  const [highContrastOptIn, setHighContrastOptIn] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showIosInstallHint, setShowIosInstallHint] = useState(false);
  const [studioImportNonce, setStudioImportNonce] = useState(0);

  // Mindful Minutes local tracking
  const [mindfulSeconds, setMindfulSeconds] = useState<number>(() => {
    try {
      const val = Number(localStorage.getItem(MINDFUL_SECONDS_KEY) || '0');
      return Number.isFinite(val) && val > 0 ? val : 0;
    } catch {
      return 0;
    }
  });
  const mindfulAccRef = useRef(mindfulSeconds);

  // Favorites local persistence (shared across Healing Library & custom presets)
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(FAVORITES_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });

  // Sticky Mini-Player visibility via IntersectionObserver on top Guided Session card
  const playerCardRef = useRef<HTMLElement | null>(null);
  const [playerCardInView, setPlayerCardInView] = useState(true);

  const [sleepBlackout, setSleepBlackout] = useState(false);

  const pwa = usePwaLifecycle();
  useWakeLock(shouldHoldWakeLock(isPlaying, config.visualMode, sleepBlackout));

  const showToast = useCallback((msg: string, ms = 3200) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, ms);
  }, []);

  // Auto-dismiss initial shared-recipe toast
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(id);
  }, []);

  // Also react if user pastes a #preset= URL while app is already open
  useEffect(() => {
    const onHashChange = () => {
      const decoded = decodePresetHash(window.location.hash);
      if (decoded) {
        setConfig(decoded);
        showToast(`Loaded shared recipe: "${decoded.name}"`);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [showToast]);

  // Observe top Guided Session card to toggle Sticky Mini-Player cleanly
  useEffect(() => {
    if (activeTab !== 'player') {
      setPlayerCardInView(false);
      return;
    }
    const el = playerCardRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) setPlayerCardInView(entries[0].isIntersecting);
      },
      { threshold: 0.08 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeTab]);

  // Sync live config updates (with mute applied cleanly) to audio engine
  useEffect(() => {
    sharedAudioEngine.updateLiveConfig({
      ...config,
      masterVolume: isMuted ? 0 : config.masterVolume,
    });
  }, [config, isMuted]);

  // Telemetry poll (5 Hz while visible; paused completely when screen is locked / tab hidden)
  // + Mindful Minutes accumulator
  useEffect(() => {
    let lastStamp = performance.now();
    let persistCounter = 0;
    let pollId: number | null = null;

    const pollOnce = () => {
      const now = performance.now();
      const dtSec = Math.min(2, (now - lastStamp) / 1000);
      lastStamp = now;

      const t = sharedAudioEngine.getPlaybackTelemetry(config);
      setElapsedSec(t.elapsedSec);
      setCurrentModHz(t.currentModHz);
      setGrounding(t.grounding);
      setBreath(t.breath);
      setActiveMovementIndex(t.activeMovementIndex);
      setStreamStatus({
        currentTimeSec: t.streamCurrentTimeSec,
        durationSec: t.streamDurationSec,
        readyState: t.streamReadyState,
        paused: t.streamPaused,
        ambientRms: t.ambientRms,
      });

      if (t.isPlaying) {
        mindfulAccRef.current += dtSec;
        persistCounter++;
        if (persistCounter >= 25) {
          persistCounter = 0;
          const whole = Math.floor(mindfulAccRef.current);
          setMindfulSeconds(whole);
          try {
            localStorage.setItem(MINDFUL_SECONDS_KEY, String(whole));
          } catch {
            // ignore
          }
        }
      }
    };

    const startPolling = () => {
      if (pollId !== null) return;
      lastStamp = performance.now();
      pollId = window.setInterval(pollOnce, 200);
    };

    const stopPolling = () => {
      if (pollId !== null) {
        window.clearInterval(pollId);
        pollId = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopPolling();
        sharedAudioEngine.setBackgroundMode(true);
      } else {
        sharedAudioEngine.setBackgroundMode(false);
        pollOnce();
        startPolling();
      }
    };

    if (!document.hidden) {
      startPolling();
    } else {
      sharedAudioEngine.setBackgroundMode(true);
    }
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibility);
      try {
        localStorage.setItem(MINDFUL_SECONDS_KEY, String(Math.floor(mindfulAccRef.current)));
      } catch {
        // ignore
      }
    };
  }, [config]);

  useEffect(() => {
    sharedAudioEngine.setErrorHandler((msg) => showToast(msg, 5000));
    return () => {
      sharedAudioEngine.setErrorHandler(null);
      sharedAudioEngine.stop(true);
    };
  }, [showToast]);

  useEffect(() => {
    void listSavedAlbums().then(setSavedAlbums);
  }, []);

  const handleStartPlayback = useCallback(() => {
    if (isPlaying) return;
    setIsPlaying(true);
    void sharedAudioEngine.start(
      { ...config, masterVolume: isMuted ? 0 : config.masterVolume },
      elapsedSec,
      () => {
        setIsPlaying(false);
        setElapsedSec(0);
        setGrounding(INITIAL_GROUNDING);
        setSleepBlackout(false);
      }
    );
  }, [isPlaying, config, isMuted, elapsedSec]);

  const handlePausePlayback = useCallback(() => {
    if (!isPlaying) return;
    const pausedAt = sharedAudioEngine.pause();
    setElapsedSec(pausedAt);
    setIsPlaying(false);
    const whole = Math.floor(mindfulAccRef.current);
    setMindfulSeconds(whole);
    try {
      localStorage.setItem(MINDFUL_SECONDS_KEY, String(whole));
    } catch {
      // ignore
    }
  }, [isPlaying]);

  const handlePlayPause = useCallback(() => {
    if (isPlaying) {
      handlePausePlayback();
    } else {
      handleStartPlayback();
    }
  }, [isPlaying, handlePausePlayback, handleStartPlayback]);

  const handleStop = useCallback(() => {
    sharedAudioEngine.stop(true);
    setIsPlaying(false);
    setElapsedSec(0);
    setActiveMovementIndex(0);
    setGrounding(INITIAL_GROUNDING);
    setSleepBlackout(false);
  }, []);

  const handleSetSleepBlackout = useCallback((next: boolean) => {
    setSleepBlackout(next);
    if (next) {
      setConfig((prev) => (prev.sleepFadeEnabled ? prev : { ...prev, sleepFadeEnabled: true }));
    }
  }, []);

  const handleSelectPrebuiltSuite = useCallback(
    (suite: PrebuiltSessionItem, options: { matchHzAndVisuals: boolean; autoPlay: boolean }) => {
      const band = suite.brainwaveState ? getBrainwaveBand(suite.brainwaveState) : null;
      const nextConfig: SessionConfig = {
        ...config,
        name: suite.title,
        trackId: suite.id,
        durationSec: suite.durationSec,
        ...(options.matchHzAndVisuals
          ? {
              ...(suite.carrierHz ? withSingleCarrierTone(config, suite.carrierHz) : {}),
              brainwaveState: suite.brainwaveState ?? config.brainwaveState,
              baseHue: suite.baseHue ?? band?.hue ?? config.baseHue,
              visualMode: suite.visualMode ?? config.visualMode,
              sacredGeometryForm: suite.sacredGeometryForm ?? config.sacredGeometryForm,
              entrainmentCurve: band
                ? {
                    ...config.entrainmentCurve,
                    startHz: band.startHz,
                    targetHz: suite.entrainmentTargetHz ?? band.defaultTarget,
                    returnHz: band.returnHz,
                  }
                : config.entrainmentCurve,
            }
          : {}),
      };

      setConfig(nextConfig);
      setActiveMovementIndex(0);
      sharedAudioEngine.jumpToPrebuiltMovement(0);

      if (options.autoPlay) {
        setElapsedSec(0);
        setIsPlaying(true);
        void sharedAudioEngine.start(
          { ...nextConfig, masterVolume: isMuted ? 0 : nextConfig.masterVolume },
          0,
          () => {
            setIsPlaying(false);
            setElapsedSec(0);
            setGrounding(INITIAL_GROUNDING);
          }
        );
      }
      showToast(`Loaded "${suite.title}" (${suite.tracks?.length ?? 1} movements)`);
    },
    [config, isMuted, showToast]
  );

  const handleJumpToMovement = useCallback(
    (movementIdx: number) => {
      setActiveMovementIndex(movementIdx);
      sharedAudioEngine.jumpToPrebuiltMovement(movementIdx);
      if (!isPlaying) {
        setIsPlaying(true);
        void sharedAudioEngine.start(
          { ...config, masterVolume: isMuted ? 0 : config.masterVolume },
          elapsedSec,
          () => {
            setIsPlaying(false);
            setElapsedSec(0);
            setGrounding(INITIAL_GROUNDING);
          }
        );
      }
    },
    [isPlaying, config, isMuted, elapsedSec]
  );

  const activeSuiteForMedia = PREBUILT_SESSIONS.find((s) => s.id === config.trackId);
  const suiteTrackCount = activeSuiteForMedia?.tracks?.length ?? 0;

  const handleMediaPrevTrack = useCallback(() => {
    if (suiteTrackCount <= 1) return;
    const prevIdx = (activeMovementIndex - 1 + suiteTrackCount) % suiteTrackCount;
    handleJumpToMovement(prevIdx);
  }, [suiteTrackCount, activeMovementIndex, handleJumpToMovement]);

  const handleMediaNextTrack = useCallback(() => {
    if (suiteTrackCount <= 1) return;
    const nextIdx = (activeMovementIndex + 1) % suiteTrackCount;
    handleJumpToMovement(nextIdx);
  }, [suiteTrackCount, activeMovementIndex, handleJumpToMovement]);

  const handleEnsureAudioActive = useCallback(() => {
    sharedAudioEngine.ensureBackgroundPlayback();
  }, []);

  useMediaSession({
    title: activeSavedAlbumName && config.trackId === 'local' ? activeSavedAlbumName : config.name,
    carrierHz: config.carrierHz,
    audioLabel:
      config.trackId === 'local' && activeSavedAlbumName
        ? activeSavedAlbumName
        : getAudioLabel(config.trackId, localTrack),
    isPlaying,
    elapsedSec,
    durationSec: config.durationSec,
    onPlay: handleStartPlayback,
    onPause: handlePausePlayback,
    onStop: handleStop,
    onPreviousTrack: suiteTrackCount > 1 ? handleMediaPrevTrack : undefined,
    onNextTrack: suiteTrackCount > 1 ? handleMediaNextTrack : undefined,
    onEnsureAudioActive: handleEnsureAudioActive,
  });

  const handleGroundNow = useCallback(() => {
    sharedAudioEngine.triggerGroundingExit(90);
  }, []);

  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      if (!prev) {
        preMuteVolumeRef.current = config.masterVolume > 0.01 ? config.masterVolume : 0.82;
        return true;
      }
      if (config.masterVolume <= 0.01) {
        setConfig((c) => ({ ...c, masterVolume: preMuteVolumeRef.current || 0.82 }));
      }
      return false;
    });
  }, [config.masterVolume]);

  const handleToggleFavorite = useCallback((id: string) => {
    setFavoriteIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleCopyShareLink = useCallback(
    (overrideConfig?: SessionConfig) => {
      const target = overrideConfig ?? config;
      const hash = encodePresetHash(target);
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(null, '', hash);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(url)
          .then(() => showToast(`Copied shareable link for "${target.name}"!`))
          .catch(() => showToast('Recipe link updated in browser address bar.'));
      } else {
        showToast('Recipe link updated in browser address bar.');
      }
    },
    [config, showToast]
  );

  const handlePlayCustomSession = useCallback(
    (sessionCfg: SessionConfig) => {
      const normalized: SessionConfig = {
        ...DEFAULT_SESSION_CONFIG,
        ...sessionCfg,
        entrainmentCurve: {
          ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
          ...sessionCfg.entrainmentCurve,
        },
      };
      setConfig(normalized);
      setElapsedSec(0);
      setIsPlaying(true);
      void sharedAudioEngine.start(
        { ...normalized, masterVolume: isMuted ? 0 : normalized.masterVolume },
        0,
        () => {
          setIsPlaying(false);
          setElapsedSec(0);
          setGrounding(INITIAL_GROUNDING);
        }
      );
      showToast(`Playing "${normalized.name}"`);
    },
    [isMuted, showToast]
  );

  const handleSendToAvsStudio = useCallback(
    (sessionCfg: SessionConfig) => {
      if (!avsStudioUnlocked) return;
      const normalized: SessionConfig = {
        ...DEFAULT_SESSION_CONFIG,
        ...sessionCfg,
        entrainmentCurve: {
          ...DEFAULT_SESSION_CONFIG.entrainmentCurve,
          ...sessionCfg.entrainmentCurve,
        },
      };
      setConfig(normalized);
      setStudioImportNonce((n) => n + 1);
      setActiveTab('studio');
      showToast(`Sent "${normalized.name}" to AVS Studio (.lax)`);
    },
    [avsStudioUnlocked, showToast]
  );

  // Global Keyboard Shortcuts (Space, F, G, M, 1–8) — ignored inside inputs/textareas/selects
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handlePlayPause();
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'f') {
        e.preventDefault();
        setActiveTab('player');
        setIsFullscreenVisualizer((v) => !v);
        return;
      }
      if (key === 'g' && isPlaying) {
        e.preventDefault();
        handleGroundNow();
        return;
      }
      if (key === 'm') {
        e.preventDefault();
        handleToggleMute();
        return;
      }
      if (key >= '1' && key <= '8') {
        const idx = Number(key) - 1;
        const mode = VISUAL_MODE_HOTKEYS[idx];
        if (mode) {
          e.preventDefault();
          setConfig((prev) => ({ ...prev, visualMode: mode }));
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePlayPause, handleGroundNow, handleToggleMute, isPlaying]);

  const syncStitchedState = useCallback((stitched: LoadedLocalTrack | null, autoSelect = false) => {
    setLocalClips(sharedAudioEngine.getLocalClips());
    setLocalTrack(stitched);
    if (stitched && autoSelect) {
      setConfig((prev) => ({
        ...prev,
        trackId: 'local',
        durationSec: Math.max(10, Math.round(stitched.durationSec)),
      }));
    } else if (!stitched) {
      setConfig((prev) => (prev.trackId === 'local' ? { ...prev, trackId: 'scene-ocean' } : prev));
    }
  }, []);

  const handleAddLocalFiles = useCallback(
    async (files: File[]) => {
      const stitched = await sharedAudioEngine.addLocalAudioFiles(files);
      setActiveSavedAlbumName(null);
      syncStitchedState(stitched, true);
    },
    [syncStitchedState]
  );

  const handleReorderLocalClip = useCallback(
    (fromIdx: number, toIdx: number) => {
      const stitched = sharedAudioEngine.reorderLocalClip(fromIdx, toIdx);
      syncStitchedState(stitched, false);
    },
    [syncStitchedState]
  );

  const handleRemoveLocalClip = useCallback(
    (clipId: string) => {
      const stitched = sharedAudioEngine.removeLocalClip(clipId);
      if (!stitched) setActiveSavedAlbumName(null);
      syncStitchedState(stitched, false);
    },
    [syncStitchedState]
  );

  const handleChangeCrossfadeSec = useCallback(
    (sec: number) => {
      setStitchCrossfadeSec(sec);
      const stitched = sharedAudioEngine.setStitchCrossfadeSec(sec);
      syncStitchedState(stitched, false);
      if (stitched && config.trackId === 'local') {
        setConfig((prev) => ({ ...prev, durationSec: Math.max(10, Math.round(stitched.durationSec)) }));
      }
    },
    [syncStitchedState, config.trackId]
  );

  const handleSaveStitchAlbum = useCallback(
    async (albumName: string) => {
      const clips = sharedAudioEngine.getLocalClips();
      if (clips.length === 0) return;
      const saved = await saveStitchAlbum({
        name: albumName,
        crossfadeSec: stitchCrossfadeSec,
        tracks: clips.map((c) => ({
          filename: c.filename,
          mimeType: c.blob.type || 'audio/mpeg',
          sizeBytes: c.sizeBytes,
          durationSec: c.durationSec,
          sampleRate: c.sampleRate,
          blob: c.blob,
        })),
      });
      setActiveSavedAlbumName(saved.name);
      const all = await listSavedAlbums();
      setSavedAlbums(all);
      showToast(`Saved album "${saved.name}" to device`);
    },
    [stitchCrossfadeSec, showToast]
  );

  const handleLoadSavedAlbum = useCallback(
    async (albumId: string) => {
      const album = await getSavedAlbum(albumId);
      if (!album) return;
      setStitchCrossfadeSec(album.crossfadeSec);
      const stitched = await sharedAudioEngine.loadSavedAlbumTracks(
        album.tracks.map((t) => ({ filename: t.filename, blob: t.blob })),
        album.crossfadeSec
      );
      setActiveSavedAlbumName(album.name);
      syncStitchedState(stitched, true);
      showToast(`Loaded "${album.name}" (${album.trackCount} tracks)`);
    },
    [syncStitchedState, showToast]
  );

  const handleDeleteSavedAlbum = useCallback(
    async (albumId: string) => {
      await deleteSavedAlbum(albumId);
      const all = await listSavedAlbums();
      setSavedAlbums(all);
    },
    []
  );

  const handleNewEmptyStitch = useCallback(() => {
    sharedAudioEngine.clearLocalStitch();
    setActiveSavedAlbumName(null);
    syncStitchedState(null, false);
  }, [syncStitchedState]);

  const handleUnlockAvsStudio = useCallback(() => {
    try {
      localStorage.setItem(AVS_STUDIO_UNLOCK_KEY, 'true');
    } catch {
      // ignore
    }
    setAvsStudioUnlocked(true);
    setActiveTab('studio');
    showToast('AVS Studio (.lax) unlocked');
  }, [showToast]);

  const handleLockAvsStudio = useCallback(() => {
    try {
      localStorage.setItem(AVS_STUDIO_UNLOCK_KEY, 'false');
    } catch {
      // ignore
    }
    setAvsStudioUnlocked(false);
    setActiveTab('player');
    setVisualOverride(null);
    showToast('AVS Studio (.lax) hidden');
  }, [showToast]);

  const practicedMinutes = Math.floor(mindfulSeconds / 60);
  const showStickyMiniPlayer =
    (isPlaying || elapsedSec > 0) && !playerCardInView && !isFullscreenVisualizer;

  return (
    <div className="min-h-dvh w-full min-w-0 pb-24 text-slate-100">
      {/* Top Studio Header — Standalone Satori Resonance Branding */}
      <header className="sticky top-0 z-30 w-full border-b border-slate-800/80 bg-[#07090f]/85 backdrop-blur-xl">
        <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <img
              src="/icon-192.png"
              alt="Satori Resonance"
              width={40}
              height={40}
              decoding="async"
              className="h-10 w-10 shrink-0 rounded-xl border border-amber-400/35 bg-[#07090f] object-cover shadow-lg shadow-cyan-500/15 ring-1 ring-cyan-400/20"
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-semibold tracking-tight text-white sm:text-base">
                  Satori Resonance
                </h1>
                {practicedMinutes > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                    <Clock className="h-2.5 w-2.5 text-amber-400/80" />
                    {practicedMinutes} min practiced
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Resonant Frequency Audio · Holographic Visual Studio
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {avsStudioUnlocked && (
              <nav className="flex items-center rounded-full border border-slate-800 bg-slate-950/80 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('player');
                    setVisualOverride(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                    activeTab === 'player'
                      ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Waves className="h-3.5 w-3.5" />
                  Meditation Player
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('studio')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                    activeTab === 'studio'
                      ? 'bg-cyan-400/20 text-cyan-200 ring-1 ring-cyan-400/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  AVS Studio (.lax)
                </button>
              </nav>
            )}

            {!pwa.isStandalone && pwa.canInstall && (
              <button
                type="button"
                onClick={() => void pwa.installApp()}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20"
              >
                <Download className="h-3.5 w-3.5" />
                Install App
              </button>
            )}

            {!pwa.isStandalone && pwa.canShowIosInstallHint && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowIosInstallHint((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20"
                >
                  <Download className="h-3.5 w-3.5" />
                  Install App
                </button>
                {showIosInstallHint && (
                  <div className="absolute top-full right-0 z-50 mt-2 w-64 rounded-xl border border-slate-700/80 bg-slate-950/95 p-3 text-[11px] leading-relaxed text-slate-200 shadow-2xl backdrop-blur-xl">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-amber-200">Install on iPhone / iPad</span>
                      <button
                        type="button"
                        aria-label="Close install hint"
                        onClick={() => setShowIosInstallHint(false)}
                        className="rounded p-0.5 text-slate-400 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-1.5 text-slate-300">
                      Tap the <Share className="mx-0.5 inline h-3 w-3 text-cyan-300" /> <strong>Share</strong> button
                      in Safari, then select <strong>Add to Home Screen</strong> for full-screen standalone mode.
                    </p>
                  </div>
                )}
              </div>
            )}

            {pwa.updateReady && (
              <button
                type="button"
                onClick={pwa.applyUpdate}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Update ready — Tap to reload
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Subtle Floating Toast Confirmation (Share Link / Shared Recipe Load) */}
      {toast && (
        <div className="fixed top-16 right-4 z-50 rounded-full border border-cyan-400/40 bg-slate-950/95 px-4 py-2 text-xs font-medium text-cyan-200 shadow-xl backdrop-blur-xl">
          {toast}
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full min-w-0 max-w-6xl px-4 pt-6 sm:px-6">
        {activeTab === 'player' || !avsStudioUnlocked ? (
          <MeditationPlayerTab
            config={config}
            onChangeConfig={setConfig}
            isPlaying={isPlaying}
            elapsedSec={elapsedSec}
            currentModHz={currentModHz}
            grounding={grounding}
            breath={breath}
            localClips={localClips}
            localTrack={localTrack}
            stitchCrossfadeSec={stitchCrossfadeSec}
            onAddLocalFiles={handleAddLocalFiles}
            onReorderLocalClip={handleReorderLocalClip}
            onRemoveLocalClip={handleRemoveLocalClip}
            onChangeCrossfadeSec={handleChangeCrossfadeSec}
            savedAlbums={savedAlbums}
            activeSavedAlbumName={activeSavedAlbumName}
            onSaveStitchAlbum={handleSaveStitchAlbum}
            onLoadSavedAlbum={handleLoadSavedAlbum}
            onDeleteSavedAlbum={handleDeleteSavedAlbum}
            onNewEmptyStitch={handleNewEmptyStitch}
            onPlayPause={handlePlayPause}
            onStop={handleStop}
            onGroundNow={handleGroundNow}
            activeMovementIndex={activeMovementIndex}
            streamStatus={streamStatus}
            onSelectPrebuiltSuite={handleSelectPrebuiltSuite}
            onJumpToMovement={handleJumpToMovement}
            favoriteIds={favoriteIds}
            onToggleFavorite={handleToggleFavorite}
            onCopyShareLink={handleCopyShareLink}
            onPlayCustomSession={handlePlayCustomSession}
            avsStudioUnlocked={avsStudioUnlocked}
            onSendToAvsStudio={handleSendToAvsStudio}
            playerCardRef={playerCardRef}
            highContrastOptIn={highContrastOptIn}
            onRequestHighContrastOptIn={() => setShowSafetyModal(true)}
            visualOverride={visualOverride}
            isFullscreenVisualizer={isFullscreenVisualizer}
            onSetFullscreenVisualizer={setIsFullscreenVisualizer}
            sleepBlackout={sleepBlackout}
            onSetSleepBlackout={handleSetSleepBlackout}
          />
        ) : (
          <Suspense
            fallback={
              <div className="studio-card flex items-center justify-center gap-2 rounded-2xl p-12 text-sm text-slate-400">
                <Sparkles className="h-4 w-4 animate-pulse text-amber-400" />
                Loading Studio…
              </div>
            }
          >
            <LazyLaxmanStudioTab
              config={config}
              importSyncNonce={studioImportNonce}
              localClips={localClips}
              localTrack={localTrack}
              stitchCrossfadeSec={stitchCrossfadeSec}
              onAddLocalFiles={handleAddLocalFiles}
              onReorderLocalClip={handleReorderLocalClip}
              onRemoveLocalClip={handleRemoveLocalClip}
              onChangeCrossfadeSec={handleChangeCrossfadeSec}
              savedAlbums={savedAlbums}
              activeSavedAlbumName={activeSavedAlbumName}
              onSaveStitchAlbum={handleSaveStitchAlbum}
              onLoadSavedAlbum={handleLoadSavedAlbum}
              onDeleteSavedAlbum={handleDeleteSavedAlbum}
              onNewEmptyStitch={handleNewEmptyStitch}
              onPreviewSegmentVisual={(seg) => {
                if (!seg) {
                  setVisualOverride(null);
                  return;
                }
                setVisualOverride({
                  hueDeg: seg.hue,
                  saturation01: seg.saturation / 255,
                  value01: seg.value / 255,
                  modHz: seg.freqDeciHz / 10,
                });
              }}
            />
          </Suspense>
        )}

        {/* Quiet, tasteful bottom footer with opt-in AVS Hardware Studio unlock/hide */}
        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/60 pt-5 text-[11px] text-slate-500">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>Satori Resonance</span>
            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              v2.3.3
            </span>
            <span>· Resonant Frequency Audio &amp; Holographic Visual Studio</span>
          </span>
          {avsStudioUnlocked ? (
            <button
              type="button"
              onClick={handleLockAvsStudio}
              className="inline-flex items-center gap-1.5 text-slate-500 transition hover:text-slate-300"
            >
              <Lock className="h-3 w-3" />
              <span>AVS Hardware Mode · Hide .lax Studio</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleUnlockAvsStudio}
              className="inline-flex items-center gap-1.5 text-slate-500 transition hover:text-cyan-300"
            >
              <Unlock className="h-3 w-3" />
              <span>AVS Hardware Mode · Unlock .lax Studio</span>
            </button>
          )}
        </footer>
      </main>

      {/* Sleek Sticky Bottom Mini-Player when top player scrolls out of view */}
      <StickyMiniPlayer
        visible={showStickyMiniPlayer}
        title={config.name}
        elapsedSec={elapsedSec}
        durationSec={config.durationSec}
        isPlaying={isPlaying}
        grounding={grounding}
        masterVolume={config.masterVolume}
        isMuted={isMuted}
        onPlayPause={handlePlayPause}
        onGroundNow={handleGroundNow}
        onChangeVolume={(v) => {
          setIsMuted(false);
          setConfig((p) => ({ ...p, masterVolume: v }));
        }}
        onToggleMute={handleToggleMute}
        onEnterFullscreen={() => {
          setActiveTab('player');
          setIsFullscreenVisualizer(true);
        }}
      />

      {/* Photosensitive Epilepsy Confirmation Modal */}
      {showSafetyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="studio-card max-w-md rounded-2xl p-6">
            <div className="flex items-center gap-2.5 text-amber-300">
              <ShieldAlert className="h-5 w-5" />
              <h3 className="text-base font-semibold">Visual Frequency Safety Notice</h3>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-300">
              Enabling high-contrast visual pulse depth (&gt;35%) produces stronger rhythmic light modulation synced to
              the active entrainment frequency. Do <strong>not</strong> enable stronger rhythmic flicker if you or a
              family member have a history of photosensitive epilepsy, seizures, or visual-flicker migraines.
            </p>
            <p className="mt-2 text-[11px] text-slate-400">
              Frequencies above 20 Hz are automatically smoothed on 60 Hz displays to prevent choppy beat-aliasing.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowSafetyModal(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Keep Gentle Mode
              </button>
              <button
                type="button"
                onClick={() => {
                  setHighContrastOptIn(true);
                  setShowSafetyModal(false);
                }}
                className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
              >
                I Understand — Unlock
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileAudio,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  BRAINWAVE_BANDS,
  SCHUMANN_AUDIBLE_CARRIER_HZ,
  getEffectiveToneLayers,
  type BrainwaveStateId,
  type SessionConfig,
  getBrainwaveBand,
} from '../data/presets';
import { formatToneStackSummary } from '../engine/cymatics';
import type { SavedStitchAlbumMeta } from '../engine/albumStore';
import {
  PREBUILT_SESSIONS,
  sharedAudioEngine,
  type LoadedLocalTrack,
  type LocalTrackClip,
  type PrebuiltSessionItem,
} from '../engine/audioEngine';
import { AudioLibraryPanel } from './AudioLibraryPanel';
import { AvsGoggleSimulator } from './AvsGoggleSimulator';
import {
  AUDIO_PULSE_LABELS,
  LAX_DEFAULT_MP3_SAMPLE_RATE,
  PITCH_NAMES,
  WHITE_SWATCH,
  autoGenerateLightJourney,
  bakeLiveSessionToLax,
  deciHzToHz,
  formatDeciseconds,
  hsvToHex,
  hzToDeciHz,
  normalizeSessionTimeline,
  parseLaxBinary,
  pctToU8,
  pitchIndexToHz,
  sanitizeLaxmanFilename,
  sanitizeLaxmanTitle,
  serializeLaxBinary,
  u8ToPct,
  type LaxSegment,
  type LaxSession,
} from '../engine/laxFormat';

interface LaxmanStudioTabProps {
  config: SessionConfig;
  importSyncNonce?: number;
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
  onPreviewSegmentVisual: (seg: LaxSegment | null) => void;
}

function triggerBinaryDownload(bytes: Uint8Array | Blob, filename: string, mime = 'application/octet-stream'): void {
  const blob = bytes instanceof Blob ? bytes : new Blob([new Uint8Array(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const LaxmanStudioTab: React.FC<LaxmanStudioTabProps> = ({
  config,
  importSyncNonce = 0,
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
  onPreviewSegmentVisual,
}) => {
  // Export audio configuration (starts from Player config; updated explicitly via "Sync from Player" or State pills)
  const [studioConfig, setStudioConfig] = useState<SessionConfig>(() => ({
    ...config,
    entrainmentCurve: { ...config.entrainmentCurve },
  }));

  const [session, setSession] = useState<LaxSession>(() =>
    autoGenerateLightJourney({
      title: config.name,
      durationSec: localTrack ? Math.round(localTrack.durationSec) : config.durationSec,
      baseHue: config.baseHue,
      curve: config.entrainmentCurve,
      brainwaveState: config.brainwaveState,
      dynamicDrift: config.dynamicDrift,
      rmsEnvelope: localTrack?.rmsEnvelope,
      mp3Filename: localTrack ? localTrack.filename : `${config.name}.mp3`,
    })
  );

  const [viewMode, setViewMode] = useState<'timeline' | 'table'>('timeline');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [isDraggingLax, setIsDraggingLax] = useState(false);
  const [includeWhiteClimax, setIncludeWhiteClimax] = useState(false);
  const [suiteAnalysis, setSuiteAnalysis] = useState<{
    suiteId: string;
    title: string;
    peaks: number[];
    rmsEnvelope: number[];
    durationSec: number;
  } | null>(null);
  const [analyzingSuite, setAnalyzingSuite] = useState(false);
  const [exportState, setExportState] = useState<{
    busy: boolean;
    stage: string;
    progress: number;
    message: string | null;
    error: string | null;
  }>({
    busy: false,
    stage: '',
    progress: 0,
    message: null,
    error: null,
  });

  const laxFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedSeg: LaxSegment | undefined = session.segments[selectedIdx] ?? session.segments[0];

  const updateSession = (updater: (prev: LaxSession) => LaxSession) => {
    setSession((prev) => normalizeSessionTimeline(updater(prev)));
  };

  const updateSegmentAt = (idx: number, patch: Partial<LaxSegment>) => {
    updateSession((prev) => {
      const nextSegs = prev.segments.map((s, i) => (i === idx ? { ...s, ...patch } : s));
      const updated = normalizeSessionTimeline({ ...prev, segments: nextSegs });
      const active = updated.segments[idx];
      if (active && idx === selectedIdx) onPreviewSegmentVisual(active);
      return updated;
    });
  };

  const updateSelectedSegment = (patch: Partial<LaxSegment>) => {
    updateSegmentAt(selectedIdx, patch);
  };

  const handleSelectStateOfMind = (stateId: BrainwaveStateId) => {
    const band = getBrainwaveBand(stateId);
    setStudioConfig((prev) => ({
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

  const handleSyncFromPlayer = () => {
    const synced: SessionConfig = {
      ...config,
      entrainmentCurve: { ...config.entrainmentCurve },
    };
    setStudioConfig(synced);

    const syncedDurationSec = localTrack ? Math.round(localTrack.durationSec) : synced.durationSec;
    const syncedMp3Name = localTrack ? localTrack.filename : `${synced.name}.mp3`;
    const generated = autoGenerateLightJourney({
      title: synced.name,
      durationSec: syncedDurationSec,
      baseHue: synced.baseHue,
      curve: synced.entrainmentCurve,
      brainwaveState: synced.brainwaveState,
      dynamicDrift: synced.dynamicDrift,
      rmsEnvelope: localTrack?.rmsEnvelope,
      mp3Filename: syncedMp3Name,
      includeWhiteClimax,
    });
    setSession(generated);
    setSelectedIdx(0);
    if (generated.segments[0]) onPreviewSegmentVisual(generated.segments[0]);

    const band = getBrainwaveBand(synced.brainwaveState);
    setExportState({
      busy: false,
      stage: '',
      progress: 0,
      message: `Synced from Player: ${synced.carrierHz} Hz · ${band.label} (${synced.dynamicDrift ? 'Dynamic Drift' : 'Steady'}) · ${generated.segments.length} segments${localTrack ? ` · Audio-Reactive (${localTrack.filename})` : ''}.`,
      error: null,
    });
  };

  const lastImportNonceRef = useRef(0);
  useEffect(() => {
    if (importSyncNonce > 0 && importSyncNonce !== lastImportNonceRef.current) {
      lastImportNonceRef.current = importSyncNonce;
      handleSyncFromPlayer();
    }
  }, [importSyncNonce]);

  const handleImportLaxFile = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseLaxBinary(buf);
      setSession(parsed);
      setSelectedIdx(0);
      if (parsed.segments[0]) onPreviewSegmentVisual(parsed.segments[0]);
      setExportState({
        busy: false,
        stage: '',
        progress: 0,
        message: `Imported ${file.name} (${parsed.segments.length} segments, v${parsed.version}, ${formatDeciseconds(parsed.totalDurationDs)})`,
        error: null,
      });
    } catch (err) {
      setExportState({
        busy: false,
        stage: '',
        progress: 0,
        message: null,
        error: err instanceof Error ? err.message : 'Failed to parse .lax/.rax file',
      });
    }
  };

  const activeSuiteInStudio = PREBUILT_SESSIONS.find((s) => s.id === studioConfig.trackId) ?? null;

  const handleSelectSuiteInStudio = (
    suite: PrebuiltSessionItem,
    options: { matchHzAndVisuals: boolean; autoPlay: boolean }
  ) => {
    const band = suite.brainwaveState ? getBrainwaveBand(suite.brainwaveState) : null;
    const nextCfg: SessionConfig = {
      ...studioConfig,
      name: suite.title,
      trackId: suite.id,
      durationSec: suite.durationSec,
      ...(options.matchHzAndVisuals
        ? {
            carrierHz: suite.carrierHz ?? studioConfig.carrierHz,
            brainwaveState: suite.brainwaveState ?? studioConfig.brainwaveState,
            baseHue: suite.baseHue ?? band?.hue ?? studioConfig.baseHue,
            entrainmentCurve: band
              ? {
                  ...studioConfig.entrainmentCurve,
                  startHz: band.startHz,
                  targetHz: suite.entrainmentTargetHz ?? band.defaultTarget,
                  returnHz: band.returnHz,
                }
              : studioConfig.entrainmentCurve,
          }
        : {}),
    };
    setStudioConfig(nextCfg);
    const mp3Name = `${sanitizeLaxmanFilename(suite.title, '.mp3')}`;
    const generated = autoGenerateLightJourney({
      title: suite.title,
      durationSec: suite.durationSec,
      baseHue: nextCfg.baseHue,
      curve: nextCfg.entrainmentCurve,
      brainwaveState: nextCfg.brainwaveState,
      dynamicDrift: nextCfg.dynamicDrift,
      rmsEnvelope: suiteAnalysis?.suiteId === suite.id ? suiteAnalysis.rmsEnvelope : undefined,
      mp3Filename: mp3Name,
      includeWhiteClimax,
    });
    setSession(generated);
    setSelectedIdx(0);
    if (generated.segments[0]) onPreviewSegmentVisual(generated.segments[0]);
    setExportState({
      busy: false,
      stage: '',
      progress: 0,
      message: `Selected "${suite.title}" (${suite.tracks?.length ?? 1} movements · ${Math.round(suite.durationSec / 60)} min) for Laxman authoring.`,
      error: null,
    });
  };

  const handleAnalyzeSuiteInStudio = async () => {
    if (!activeSuiteInStudio || analyzingSuite) return;
    setAnalyzingSuite(true);
    try {
      const analyzed = await sharedAudioEngine.analyzePrebuiltSuite(activeSuiteInStudio.id);
      if (analyzed) {
        setSuiteAnalysis({
          suiteId: activeSuiteInStudio.id,
          title: activeSuiteInStudio.title,
          ...analyzed,
        });
        const generated = autoGenerateLightJourney({
          title: activeSuiteInStudio.title,
          durationSec: Math.round(analyzed.durationSec),
          baseHue: studioConfig.baseHue,
          curve: studioConfig.entrainmentCurve,
          brainwaveState: studioConfig.brainwaveState,
          dynamicDrift: studioConfig.dynamicDrift,
          rmsEnvelope: analyzed.rmsEnvelope,
          mp3Filename: sanitizeLaxmanFilename(activeSuiteInStudio.title, '.mp3'),
          includeWhiteClimax,
        });
        setSession(generated);
        setSelectedIdx(0);
        setExportState({
          busy: false,
          stage: '',
          progress: 0,
          message: `Analyzed "${activeSuiteInStudio.title}" RMS envelope and choreographed ${generated.segments.length} audio-reactive segments.`,
          error: null,
        });
      }
    } catch {
      setExportState({
        busy: false,
        stage: '',
        progress: 0,
        message: null,
        error: 'Could not decode suite audio for waveform analysis.',
      });
    } finally {
      setAnalyzingSuite(false);
    }
  };

  const handleAutoGenerate = () => {
    const activeRms =
      studioConfig.trackId === 'local'
        ? localTrack?.rmsEnvelope
        : activeSuiteInStudio && suiteAnalysis?.suiteId === activeSuiteInStudio.id
          ? suiteAnalysis.rmsEnvelope
          : undefined;
    const durationSec =
      studioConfig.trackId === 'local' && localTrack
        ? Math.round(localTrack.durationSec)
        : activeSuiteInStudio && suiteAnalysis?.suiteId === activeSuiteInStudio.id
          ? Math.round(suiteAnalysis.durationSec)
          : studioConfig.durationSec;
    const mp3Name =
      studioConfig.trackId === 'local' && localTrack
        ? localTrack.filename
        : `${session.title || studioConfig.name}.mp3`;
    const band = getBrainwaveBand(studioConfig.brainwaveState);
    const generated = autoGenerateLightJourney({
      title: session.title || studioConfig.name,
      durationSec,
      baseHue: studioConfig.baseHue,
      curve: studioConfig.entrainmentCurve,
      brainwaveState: studioConfig.brainwaveState,
      dynamicDrift: studioConfig.dynamicDrift,
      rmsEnvelope: activeRms,
      mp3Filename: mp3Name,
      includeWhiteClimax,
    });
    setSession(generated);
    setSelectedIdx(0);
    if (generated.segments[0]) onPreviewSegmentVisual(generated.segments[0]);
    setExportState({
      busy: false,
      stage: '',
      progress: 0,
      message: `Generated ${generated.segments.length} non-repeating ${band.label} segments (${formatDeciseconds(generated.totalDurationDs)})${activeRms ? ' aligned to RMS audio swells & quiet breaks' : ''}${band.fadeToBlackOnSleep ? ' with Fade-to-Black sleep ending' : ''}.`,
      error: null,
    });
  };

  const handleInsertSegmentAfter = (idx: number, duplicate = false) => {
    const template = session.segments[idx] ?? session.segments[session.segments.length - 1];
    const newSeg: LaxSegment = {
      ...template,
      durationDs: duplicate ? template.durationDs : 600,
      startEditable: true,
    };
    const insertAt = Math.min(session.segments.length, idx + 1);
    updateSession((prev) => {
      const copy = [...prev.segments];
      copy.splice(insertAt, 0, newSeg);
      return { ...prev, segments: copy };
    });
    setSelectedIdx(insertAt);
  };

  const handleDeleteSegmentAt = (idx: number) => {
    if (session.segments.length <= 1 || idx === 0) return;
    updateSession((prev) => ({
      ...prev,
      segments: prev.segments.filter((_, i) => i !== idx),
    }));
    setSelectedIdx((cur) => Math.max(0, cur >= idx ? cur - 1 : cur));
  };

  const safeLaxName = sanitizeLaxmanFilename(session.title || 'LaxmanSession', '.lax');
  const safeMp3Name = sanitizeLaxmanFilename(session.mp3Filename || session.title || 'LaxmanSession', '.mp3');

  const handleExportStandaloneLax = () => {
    const clean: LaxSession = normalizeSessionTimeline({
      ...session,
      title: sanitizeLaxmanTitle(session.title),
      mp3Filename: session.mp3Filename ? sanitizeLaxmanFilename(session.mp3Filename, '.mp3') : '',
    });
    const bytes = serializeLaxBinary(clean);
    triggerBinaryDownload(bytes, safeLaxName, 'application/octet-stream');
    setExportState({
      busy: false,
      stage: '',
      progress: 0,
      message: `Exported ${safeLaxName} (${bytes.byteLength} bytes, verified v0.42 binary).`,
      error: null,
    });
  };

  const handleBakeLiveMixPair = async () => {
    try {
      const liveSnapshot: SessionConfig = {
        ...config,
        toneLayers: getEffectiveToneLayers(config).map((t) => ({ ...t })),
        secondaryLayers: config.secondaryLayers.map((l) => ({ ...l })),
        entrainmentCurve: { ...config.entrainmentCurve },
      };
      setStudioConfig(liveSnapshot);

      const activeRms =
        liveSnapshot.trackId === 'local'
          ? localTrack?.rmsEnvelope
          : suiteAnalysis?.suiteId === liveSnapshot.trackId
            ? suiteAnalysis.rmsEnvelope
            : undefined;
      const targetDurationSec = Math.max(
        5,
        Math.round(
          liveSnapshot.trackId === 'local' && localTrack
            ? localTrack.durationSec
            : liveSnapshot.durationSec
        )
      );
      const bakedMp3Name = sanitizeLaxmanFilename(`${liveSnapshot.name || 'Satori_Live_Mix'}.mp3`, '.mp3');
      const bakedLaxName = sanitizeLaxmanFilename(liveSnapshot.name || 'Satori_Live_Mix', '.lax');

      const bakedLax = bakeLiveSessionToLax(liveSnapshot, {
        durationSec: targetDurationSec,
        mp3Filename: bakedMp3Name,
        rmsEnvelope: activeRms,
        includeWhiteClimax,
      });
      setSession(bakedLax);
      setSelectedIdx(0);
      if (bakedLax.segments[0]) onPreviewSegmentVisual(bakedLax.segments[0]);

      const toneSummary = formatToneStackSummary(liveSnapshot.toneLayers);
      const activeLayerCount = liveSnapshot.secondaryLayers.filter(
        (l) => l.enabled && l.sceneId && l.sceneId !== 'scene-none' && l.volume > 0.001
      ).length;

      setExportState({
        busy: true,
        stage: `Baking live mix (${toneSummary}${activeLayerCount > 0 ? ` + ${activeLayerCount} layer${activeLayerCount > 1 ? 's' : ''}` : ''})…`,
        progress: 6,
        message: null,
        error: null,
      });

      const mp3 = await sharedAudioEngine.renderOfflineMp3(liveSnapshot, {
        durationSecOverride: targetDurationSec,
        kbps: 192,
        onStage: (stage, pct) => {
          setExportState({
            busy: true,
            stage:
              stage === 'rendering'
                ? `Baking 44.1 kHz live mix (${toneSummary})…`
                : `Encoding 44.1 kHz CBR MP3 (${pct}%)…`,
            progress: stage === 'rendering' ? Math.round(pct * 0.4) : 40 + Math.round(pct * 0.6),
            message: null,
            error: null,
          });
        },
      });

      let finalized = normalizeSessionTimeline({
        ...bakedLax,
        mp3Filename: bakedMp3Name,
        mp3Reserved0: 0,
        mp3DurationDs: mp3.durationDs,
        mp3SampleRate: LAX_DEFAULT_MP3_SAMPLE_RATE,
      });

      const deltaDs = mp3.durationDs - finalized.totalDurationDs;
      if (deltaDs !== 0 && finalized.segments.length > 0) {
        const lastIdx = finalized.segments.length - 1;
        finalized.segments[lastIdx] = {
          ...finalized.segments[lastIdx],
          durationDs: Math.max(10, finalized.segments[lastIdx].durationDs + deltaDs),
        };
        finalized = normalizeSessionTimeline(finalized);
        finalized.mp3DurationDs = mp3.durationDs;
        finalized.mp3SampleRate = LAX_DEFAULT_MP3_SAMPLE_RATE;
      }

      setSession(finalized);
      const laxBytes = serializeLaxBinary(finalized);
      triggerBinaryDownload(mp3.blob, bakedMp3Name, 'audio/mpeg');
      window.setTimeout(() => {
        triggerBinaryDownload(laxBytes, bakedLaxName, 'application/octet-stream');
      }, 350);

      setExportState({
        busy: false,
        stage: '',
        progress: 100,
        message: `Baked Live Mix: ${bakedMp3Name} (${(mp3.bytes.byteLength / 1024 / 1024).toFixed(2)} MB, ${toneSummary}${liveSnapshot.keyLockHarmonics ? ' · Key-Lock' : ''}) + ${bakedLaxName} (${finalized.segments.length} segments, ${liveSnapshot.autoLightJourney ? 'Auto Light Journey' : 'Static Hue'}).`,
        error: null,
      });
    } catch (err) {
      setExportState({
        busy: false,
        stage: '',
        progress: 0,
        message: null,
        error: err instanceof Error ? err.message : 'Failed to bake live session pair',
      });
    }
  };

  const handleExportMatchedPair = async () => {
    try {
      setExportState({ busy: true, stage: 'Rendering 44.1 kHz audio mix…', progress: 5, message: null, error: null });
      const targetDurationSec = Math.max(5, Math.round(session.totalDurationDs / 10));

      const mp3 = await sharedAudioEngine.renderOfflineMp3(studioConfig, {
        durationSecOverride: targetDurationSec,
        kbps: 192,
        onStage: (stage, pct) => {
          setExportState({
            busy: true,
            stage: stage === 'rendering' ? 'Rendering 44.1 kHz stereo mix…' : `Encoding 44.1 kHz CBR MP3 (${pct}%)…`,
            progress: stage === 'rendering' ? Math.round(pct * 0.4) : 40 + Math.round(pct * 0.6),
            message: null,
            error: null,
          });
        },
      });

      const scaledSegments = session.segments.map((s) => ({
        ...s,
        audioPulse: 0 as const,
      }));
      let normalized = normalizeSessionTimeline({
        ...session,
        title: sanitizeLaxmanTitle(session.title),
        mp3Filename: safeMp3Name,
        segments: scaledSegments,
        mp3Reserved0: 0,
        mp3DurationDs: mp3.durationDs,
        mp3SampleRate: LAX_DEFAULT_MP3_SAMPLE_RATE,
      });

      const deltaDs = mp3.durationDs - normalized.totalDurationDs;
      if (deltaDs !== 0 && normalized.segments.length > 0) {
        const lastIdx = normalized.segments.length - 1;
        const nextLastDur = Math.max(10, normalized.segments[lastIdx].durationDs + deltaDs);
        normalized.segments[lastIdx] = { ...normalized.segments[lastIdx], durationDs: nextLastDur };
        normalized = normalizeSessionTimeline(normalized);
        normalized.mp3DurationDs = mp3.durationDs;
        normalized.mp3SampleRate = LAX_DEFAULT_MP3_SAMPLE_RATE;
      }

      setSession(normalized);
      const laxBytes = serializeLaxBinary(normalized);

      triggerBinaryDownload(mp3.blob, safeMp3Name, 'audio/mpeg');
      window.setTimeout(() => {
        triggerBinaryDownload(laxBytes, safeLaxName, 'application/octet-stream');
      }, 350);

      setExportState({
        busy: false,
        stage: '',
        progress: 100,
        message: `Exported matched pair: ${safeMp3Name} (${(mp3.bytes.byteLength / 1024 / 1024).toFixed(2)} MB, 44.1 kHz) + ${safeLaxName} (${laxBytes.byteLength} B, trailer: ${mp3.durationDs} ds @ 44100 Hz).`,
        error: null,
      });
    } catch (err) {
      setExportState({
        busy: false,
        stage: '',
        progress: 0,
        message: null,
        error: err instanceof Error ? err.message : 'Failed to render/export matched pair',
      });
    }
  };

  const freqPolyline = useMemo(() => {
    const total = Math.max(1, session.totalDurationDs);
    const maxHz = Math.max(16, ...session.segments.map((s) => deciHzToHz(s.freqDeciHz))) * 1.15;
    const pts: string[] = [];
    for (const seg of session.segments) {
      const hz = deciHzToHz(seg.freqDeciHz);
      const x1 = (seg.startDs / total) * 1000;
      const x2 = ((seg.startDs + seg.durationDs) / total) * 1000;
      const y = 92 - (hz / maxHz) * 82;
      pts.push(`${x1.toFixed(1)},${y.toFixed(1)}`, `${x2.toFixed(1)},${y.toFixed(1)}`);
    }
    return { points: pts.join(' '), maxHz };
  }, [session.segments, session.totalDurationDs]);

  const activeBand = getBrainwaveBand(studioConfig.brainwaveState);

  return (
    <div className="space-y-6">
      {/* Top Import / State-of-Mind / Auto-Generate / Export Command Bar */}
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingLax(true);
        }}
        onDragLeave={() => setIsDraggingLax(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingLax(false);
          const f = e.dataTransfer.files?.[0];
          if (!f) return;
          if (/\.(lax|rax)$/i.test(f.name)) {
            void handleImportLaxFile(f);
          } else if (/\.(mp3|wav)$/i.test(f.name)) {
            void onAddLocalFiles([f]);
          }
        }}
        className={`studio-card rounded-2xl p-5 transition sm:p-6 ${
          isDraggingLax ? 'ring-2 ring-amber-400' : ''
        }`}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Cpu className="h-4 w-4 text-amber-400" />
              <span className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                AVS Studio (.lax) · Verified Format v{session.version}
              </span>
              <span className="rounded-full bg-slate-800/90 px-2.5 py-0.5 font-mono text-[10px] text-cyan-300">
                Export Mix:{' '}
                {Math.abs(studioConfig.carrierHz - SCHUMANN_AUDIBLE_CARRIER_HZ) < 0.05
                  ? '250.56 Hz (32× Schumann)'
                  : `${studioConfig.carrierHz} Hz`}{' '}
                · {activeBand.label}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Independent v0.42 .lax session authoring tool (compatible with Laxman hardware; not affiliated with
              Neurotronics GmbH).
            </p>
            <h2 className="mt-1 text-xl font-semibold text-white">
              {session.title || 'Untitled Session'}
            </h2>
            <p className="mt-0.5 font-mono text-xs text-slate-400">
              Duration: {formatDeciseconds(session.totalDurationDs)} ({session.totalDurationDs} ds) ·{' '}
              {session.segments.length} segments · Trailer: ({session.mp3Reserved0}, {session.mp3DurationDs},{' '}
              {session.mp3SampleRate} Hz)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={laxFileInputRef}
              type="file"
              accept=".lax,.rax"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportLaxFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => laxFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-amber-400/50 hover:text-amber-200"
            >
              <Upload className="h-3.5 w-3.5" />
              Import .lax / .rax
            </button>

            <input
              ref={audioFileInputRef}
              type="file"
              multiple
              accept="audio/mpeg,audio/mp3,audio/wav,audio/*"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) void onAddLocalFiles(files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => audioFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-400/50 hover:text-cyan-200"
            >
              <FileAudio className="h-3.5 w-3.5" />
              {localTrack
                ? localTrack.clipCount > 1
                  ? `Stitched (${localTrack.clipCount}x · ${localTrack.crossfadeSec}s xfade)`
                  : `Waveform: ${localTrack.filename}`
                : 'Load / Stitch MP3s'}
            </button>

            <button
              type="button"
              onClick={handleSyncFromPlayer}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20"
              title="Pull carrier Hz, State of Mind, entrainment curve, and loaded audio file from Meditation Player"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync from Player
            </button>

            <button
              type="button"
              disabled={exportState.busy}
              onClick={() => void handleBakeLiveMixPair()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-400 via-amber-300 to-cyan-300 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-md transition hover:brightness-105 disabled:opacity-50"
              title={`One-click bake of live Player 4-tone chord (${formatToneStackSummary(getEffectiveToneLayers(config))}), 3-layer soundscape, and Auto Light Journey hue curve into verified v0.42 .lax + 44.1 kHz .mp3`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Bake Live Mix → .lax + .mp3
            </button>
          </div>
        </div>

        {/* 5 State-of-Mind Pills + Dynamic Drift + Auto-Generate Light Journey */}
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              State of Mind
            </span>
            {BRAINWAVE_BANDS.map((band) => {
              const active = studioConfig.brainwaveState === band.id;
              return (
                <button
                  key={band.id}
                  type="button"
                  onClick={() => handleSelectStateOfMind(band.id)}
                  title={band.description}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-slate-800 text-white ring-1 ring-cyan-400/60 shadow-sm'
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

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={studioConfig.dynamicDrift}
                onChange={(e) => setStudioConfig((p) => ({ ...p, dynamicDrift: e.target.checked }))}
                className="accent-cyan-400"
              />
              <Activity className="h-3.5 w-3.5 text-cyan-400" />
              <span>Dynamic Drift</span>
            </label>

            <button
              type="button"
              onClick={handleAutoGenerate}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/50 bg-cyan-500/20 px-4 py-1.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30"
            >
              <Wand2 className="h-3.5 w-3.5" />
              Auto-Generate Light Journey
            </button>
          </div>
        </div>

        {/* Compact Audio Library & 3-Layer Blender for .mp3 + .lax Export */}
        <div className="mt-4 space-y-2">
          <AudioLibraryPanel
            selectedTrackId={studioConfig.trackId}
            onSelectTrackId={(trackId) => setStudioConfig((p) => ({ ...p, trackId }))}
            onSelectPrebuiltSuite={handleSelectSuiteInStudio}
            playButtonLabel="Use Suite in Studio"
            secondaryLayers={studioConfig.secondaryLayers}
            onChangeSecondaryLayers={(secondaryLayers) =>
              setStudioConfig((p) => ({ ...p, secondaryLayers }))
            }
            localClips={localClips}
            stitchedTrack={localTrack}
            stitchCrossfadeSec={stitchCrossfadeSec}
            onAddLocalFiles={async (files) => {
              await onAddLocalFiles(files);
              setStudioConfig((p) => ({ ...p, trackId: 'local' }));
            }}
            onReorderLocalClip={onReorderLocalClip}
            onRemoveLocalClip={onRemoveLocalClip}
            onChangeCrossfadeSec={onChangeCrossfadeSec}
            savedAlbums={savedAlbums}
            activeSavedAlbumName={activeSavedAlbumName}
            onSaveStitchAlbum={onSaveStitchAlbum}
            onLoadSavedAlbum={async (albumId) => {
              await onLoadSavedAlbum(albumId);
              setStudioConfig((p) => ({ ...p, trackId: 'local' }));
            }}
            onDeleteSavedAlbum={onDeleteSavedAlbum}
            onNewEmptyStitch={onNewEmptyStitch}
          />
          {activeSuiteInStudio && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/25 bg-cyan-950/20 px-3 py-2 text-xs">
              <span className="text-slate-300">
                Active Suite: <strong className="text-cyan-200">{activeSuiteInStudio.title}</strong> (
                {activeSuiteInStudio.tracks?.length ?? 1} movements · {Math.round(activeSuiteInStudio.durationSec / 60)}m)
                {suiteAnalysis?.suiteId === activeSuiteInStudio.id && (
                  <span className="ml-2 text-emerald-300">· RMS Waveform Analyzed</span>
                )}
              </span>
              <button
                type="button"
                disabled={analyzingSuite}
                onClick={() => void handleAnalyzeSuiteInStudio()}
                className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-3 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Activity className="h-3 w-3" />
                {analyzingSuite ? 'Analyzing 6 Movements…' : 'Analyze Suite Waveform (Audio-Reactive)'}
              </button>
            </div>
          )}
        </div>

        {/* Metadata & SD-Card Export Row */}
        <div className="mt-4 grid gap-4 border-t border-slate-800/80 pt-4 lg:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="text-slate-400">Session Display Title (ISO-8859-1, max 50 chars)</span>
            <input
              type="text"
              maxLength={50}
              value={session.title}
              onChange={(e) => setSession((p) => ({ ...p, title: e.target.value.slice(0, 50) }))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-amber-400"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="text-slate-400">Linked MP3 Basename (leave empty for Pulse/Visual-Only)</span>
            <input
              type="text"
              value={session.mp3Filename}
              placeholder="e.g. Heart_Coherence_528.mp3"
              onChange={(e) => {
                const mp3Filename = e.target.value;
                setSession((p) => ({
                  ...p,
                  mp3Filename,
                  mp3DurationDs: mp3Filename.trim() ? p.mp3DurationDs || p.totalDurationDs : 0,
                  mp3SampleRate: mp3Filename.trim() ? p.mp3SampleRate || LAX_DEFAULT_MP3_SAMPLE_RATE : 0,
                }));
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-cyan-200 outline-none focus:border-cyan-400"
            />
          </label>

          <div className="flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>
                SD-safe: <code className="text-amber-300">{safeLaxName}</code>
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={includeWhiteClimax}
                  onChange={(e) => setIncludeWhiteClimax(e.target.checked)}
                  className="accent-amber-400"
                />
                White Climax
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportState.busy}
                onClick={handleExportStandaloneLax}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-400/25 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export .lax Only
              </button>
              <button
                type="button"
                disabled={exportState.busy}
                onClick={() => void handleExportMatchedPair()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-400 to-cyan-300 px-3 py-2 text-xs font-semibold text-slate-950 shadow-md transition hover:brightness-105 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Export .lax + 44.1k MP3
              </button>
            </div>
          </div>
        </div>

        {/* Export Progress / Feedback */}
        {exportState.busy && (
          <div className="mt-4 space-y-1.5 rounded-xl border border-cyan-500/30 bg-cyan-950/30 p-3">
            <div className="flex justify-between text-xs text-cyan-200">
              <span>{exportState.stage}</span>
              <span className="font-mono">{exportState.progress}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-amber-300 transition-all"
                style={{ width: `${exportState.progress}%` }}
              />
            </div>
          </div>
        )}

        {exportState.message && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{exportState.message}</span>
          </div>
        )}

        {exportState.error && (
          <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200">
            {exportState.error}
          </div>
        )}
      </section>

      {/* Closed-Eye Ganzfeld LED Diffuser Simulator (lazy-bundled strictly inside AVS Studio) */}
      <AvsGoggleSimulator
        session={session}
        selectedSegmentIdx={selectedIdx}
        onSelectSegment={(idx) => {
          setSelectedIdx(idx);
          const seg = session.segments[idx];
          if (seg) onPreviewSegmentVisual(seg);
        }}
      />

      {/* Interactive Timeline / Resizable Table Editor */}
      <section className="studio-card rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-white">
                {viewMode === 'timeline'
                  ? 'Visual Timeline, 0.1 Hz Strobe Curve & Audio Waveform'
                  : 'Segment Table Editor (Resizable)'}
              </h3>
              {localTrack && (
                <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-200">
                  Audio-Reactive RMS Ready
                </span>
              )}
              {activeBand.fadeToBlackOnSleep ? (
                <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] text-indigo-200">
                  Outro: Delta Fade-to-Black
                </span>
              ) : (
                <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200">
                  Outro: Grounding Return (10–11.5 Hz Amber · Final 15%)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {viewMode === 'timeline'
                ? 'Click any segment block to inspect HSV color, strobe Hz, intensity, contrast, crossfade, and pulse mode.'
                : 'Edit segments inline; contiguous start times and total duration recalculate automatically. Drag bottom-right corner to resize.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Timeline / Table View Switcher */}
            <div className="flex items-center rounded-lg border border-slate-700/80 bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('timeline')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'timeline'
                    ? 'bg-amber-400/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                Timeline
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'table'
                    ? 'bg-cyan-400/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                Table View
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleInsertSegmentAfter(selectedIdx, false)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Segment
            </button>
            <button
              type="button"
              onClick={() => handleInsertSegmentAfter(selectedIdx, true)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400/50"
              title="Duplicate selected segment"
            >
              <Copy className="h-3.5 w-3.5" />
              Duplicate
            </button>
            <button
              type="button"
              disabled={selectedIdx === 0 || session.segments.length <= 1}
              onClick={() => handleDeleteSegmentAt(selectedIdx)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-rose-300 hover:border-rose-400/50 disabled:opacity-40"
              title={selectedIdx === 0 ? 'Segment 0 cannot be deleted (LaxEdit hardware rule)' : 'Delete segment'}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove
            </button>
          </div>
        </div>

        {viewMode === 'timeline' ? (
          <>
            {/* Strobe Curve & Waveform Overlay Canvas */}
            <div className="relative mb-2 h-28 w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950/90">
              <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-full w-full">
                <line x1="0" y1="25" x2="1000" y2="25" stroke="rgba(148,163,184,0.12)" strokeDasharray="4 4" />
                <line x1="0" y1="50" x2="1000" y2="50" stroke="rgba(148,163,184,0.12)" strokeDasharray="4 4" />
                <line x1="0" y1="75" x2="1000" y2="75" stroke="rgba(148,163,184,0.12)" strokeDasharray="4 4" />

                {localTrack &&
                  localTrack.peaks.map((pk, idx) => {
                    const x = (idx / localTrack.peaks.length) * 1000;
                    const h = Math.max(2, pk * 68);
                    return (
                      <rect
                        key={idx}
                        x={x}
                        y={50 - h / 2}
                        width={Math.max(1.5, 1000 / localTrack.peaks.length - 0.8)}
                        height={h}
                        fill="rgba(56, 189, 248, 0.28)"
                      />
                    );
                  })}

                <polyline
                  points={freqPolyline.points}
                  fill="none"
                  stroke="#f5b44a"
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
              </svg>
              <div className="pointer-events-none absolute top-1.5 left-2.5 font-mono text-[10px] text-amber-300">
                Strobe Hz (max {freqPolyline.maxHz.toFixed(1)} Hz)
              </div>
              <div className="pointer-events-none absolute top-1.5 right-2.5 font-mono text-[10px] text-cyan-300">
                {localTrack ? `Waveform: ${localTrack.filename}` : 'No audio waveform loaded'}
              </div>
            </div>

            {/* Proportional HSV Color Segment Strip */}
            <div className="flex h-14 w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
              {session.segments.map((seg, idx) => {
                const widthPct = Math.max(1.2, (seg.durationDs / Math.max(1, session.totalDurationDs)) * 100);
                const hex = hsvToHex(seg.hue, seg.saturation, seg.value);
                const isSelected = idx === selectedIdx;
                const lightPct = u8ToPct(seg.lightIntensityRaw);
                const isGroundingOutro =
                  !activeBand.fadeToBlackOnSleep &&
                  (seg.startDs + seg.durationDs * 0.5) / Math.max(1, session.totalDurationDs) >= 0.85;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSelectedIdx(idx);
                      onPreviewSegmentVisual(seg);
                    }}
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: hex,
                      opacity: Math.max(0.28, lightPct / 100),
                    }}
                    className={`relative flex h-full flex-col items-center justify-center overflow-hidden border-r border-black/40 px-0.5 text-[10px] font-semibold transition ${
                      isSelected ? 'z-10 ring-2 ring-white ring-inset' : 'hover:brightness-110'
                    }`}
                    title={`Seg #${idx + 1}${isGroundingOutro ? ' [Grounding Return]' : ''} · ${formatDeciseconds(seg.startDs)} (${(seg.durationDs / 10).toFixed(1)}s) · ${deciHzToHz(seg.freqDeciHz).toFixed(1)} Hz · ${hex}`}
                  >
                    <span className="rounded bg-black/55 px-1 font-mono text-[9px] text-white">
                      {deciHzToHz(seg.freqDeciHz).toFixed(1)}
                    </span>
                    {isGroundingOutro ? (
                      <span className="mt-0.5 rounded bg-amber-950/80 px-1 text-[7px] font-bold tracking-tight text-amber-200 uppercase">
                        GRD
                      </span>
                    ) : seg.crossfade ? (
                      <span className="mt-0.5 text-[8px] font-bold text-black/80 drop-shadow">XF</span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Selected Segment Inspector */}
            {selectedSeg && (
              <div className="mt-5 grid gap-5 rounded-xl border border-slate-800 bg-slate-950/60 p-4 lg:grid-cols-3">
                {/* Color & White Swatch */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Segment #{selectedIdx + 1} Color (HSV)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedSegment({
                          hue: WHITE_SWATCH.hue,
                          saturation: WHITE_SWATCH.saturation,
                          value: WHITE_SWATCH.value,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-600 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 transition hover:bg-slate-200"
                    >
                      White Swatch (S=0)
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    <div
                      className="h-12 w-12 shrink-0 rounded-xl border border-white/20 shadow-inner"
                      style={{ backgroundColor: hsvToHex(selectedSeg.hue, selectedSeg.saturation, selectedSeg.value) }}
                    />
                    <div className="font-mono text-xs text-slate-300">
                      <div>{hsvToHex(selectedSeg.hue, selectedSeg.saturation, selectedSeg.value)}</div>
                      <div className="text-[11px] text-slate-400">
                        H:{selectedSeg.hue}° S:{selectedSeg.saturation} V:{selectedSeg.value}
                      </div>
                    </div>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Hue (0–359°)</span>
                      <span className="font-mono text-slate-200">{selectedSeg.hue}°</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={359}
                      value={selectedSeg.hue}
                      onChange={(e) =>
                        updateSelectedSegment({
                          hue: Number(e.target.value),
                          saturation: selectedSeg.saturation === 0 ? 255 : selectedSeg.saturation,
                        })
                      }
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Saturation (0 = White, 255 = Pure)</span>
                      <span className="font-mono text-slate-200">{selectedSeg.saturation}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={255}
                      value={selectedSeg.saturation}
                      onChange={(e) => updateSelectedSegment({ saturation: Number(e.target.value) })}
                      className="w-full"
                    />
                  </label>
                </div>

                {/* Frequency, Duration, Light Intensity & Contrast */}
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-white">Timing &amp; Light Modulation</div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1 text-xs">
                      <span className="text-slate-400">Strobe Hz (0.1 step)</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        max="60"
                        value={deciHzToHz(selectedSeg.freqDeciHz).toFixed(1)}
                        onChange={(e) => {
                          const val = Number.parseFloat(e.target.value);
                          if (Number.isFinite(val) && val >= 0.1) {
                            updateSelectedSegment({ freqDeciHz: hzToDeciHz(val) });
                          }
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-amber-200"
                      />
                    </label>

                    <label className="space-y-1 text-xs">
                      <span className="text-slate-400">Duration (sec)</span>
                      <input
                        type="number"
                        step="0.5"
                        min="1"
                        max="7200"
                        value={(selectedSeg.durationDs / 10).toFixed(1)}
                        onChange={(e) => {
                          const sec = Number.parseFloat(e.target.value);
                          if (Number.isFinite(sec) && sec >= 1) {
                            updateSelectedSegment({ durationDs: Math.round(sec * 10) });
                          }
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Light Intensity</span>
                      <span className="font-mono text-slate-200">
                        {u8ToPct(selectedSeg.lightIntensityRaw)}% (0x
                        {selectedSeg.lightIntensityRaw.toString(16).padStart(2, '0').toUpperCase()})
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={u8ToPct(selectedSeg.lightIntensityRaw)}
                      onChange={(e) => updateSelectedSegment({ lightIntensityRaw: pctToU8(Number(e.target.value)) })}
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Light Contrast</span>
                      <span className="font-mono text-slate-200">
                        {u8ToPct(selectedSeg.lightContrastRaw)}% (0x
                        {selectedSeg.lightContrastRaw.toString(16).padStart(2, '0').toUpperCase()})
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={u8ToPct(selectedSeg.lightContrastRaw)}
                      onChange={(e) => updateSelectedSegment({ lightContrastRaw: pctToU8(Number(e.target.value)) })}
                      className="w-full"
                    />
                  </label>
                </div>

                {/* Hardware Synth Pulse, Pitch & Crossfade */}
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-white">Laxman Audio &amp; Transition</div>

                  <label className="block space-y-1 text-xs">
                    <span className="text-slate-400">Hardware Audio Pulse</span>
                    <select
                      value={selectedSeg.audioPulse}
                      onChange={(e) =>
                        updateSelectedSegment({ audioPulse: Number(e.target.value) as 0 | 1 | 2 | 3 })
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      {[0, 1, 2, 3].map((k) => (
                        <option key={k} value={k}>
                          {k} — {AUDIO_PULSE_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="text-slate-400">Synth Pitch (49-note Helmholtz table)</span>
                    <select
                      value={selectedSeg.pitchIndex}
                      onChange={(e) => updateSelectedSegment({ pitchIndex: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                    >
                      {PITCH_NAMES.map((name, idx) => (
                        <option key={idx} value={idx}>
                          #{idx.toString().padStart(2, '0')} · {name} ({pitchIndexToHz(idx).toFixed(1)} Hz)
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1 text-xs">
                    <div className="flex justify-between text-slate-400">
                      <span>Sound Intensity</span>
                      <span className="font-mono text-slate-200">{u8ToPct(selectedSeg.soundIntensityRaw)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={u8ToPct(selectedSeg.soundIntensityRaw)}
                      onChange={(e) => updateSelectedSegment({ soundIntensityRaw: pctToU8(Number(e.target.value)) })}
                      className="w-full"
                    />
                  </label>

                  <div className="flex items-center justify-between pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                      <input
                        type="checkbox"
                        checked={selectedSeg.crossfade}
                        onChange={(e) => updateSelectedSegment({ crossfade: e.target.checked })}
                        className="accent-amber-400"
                      />
                      Crossfade into next segment
                    </label>
                    <span className="font-mono text-[10px] text-slate-500">
                      Start: {formatDeciseconds(selectedSeg.startDs)} {selectedSeg.startEditable ? '' : '(locked)'}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          /* Resizable Dark-Mode Spreadsheet Table Editor View */
          <div className="resize-y overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 min-h-[280px] h-[440px] max-h-[760px]">
            <table className="w-full min-w-[980px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-800 bg-[#0c111e] text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                <tr>
                  <th className="px-2.5 py-2.5 text-center">#</th>
                  <th className="px-2.5 py-2.5">Start</th>
                  <th className="px-2.5 py-2.5">Duration (s)</th>
                  <th className="px-2.5 py-2.5">Color / Hue / White</th>
                  <th className="px-2.5 py-2.5">Strobe Hz</th>
                  <th className="px-2.5 py-2.5">Light %</th>
                  <th className="px-2.5 py-2.5">Contrast %</th>
                  <th className="px-2.5 py-2.5">Sound %</th>
                  <th className="px-2.5 py-2.5 text-center">XFade</th>
                  <th className="px-2.5 py-2.5">Audio Pulse</th>
                  <th className="px-2.5 py-2.5">Pitch</th>
                  <th className="px-2.5 py-2.5 text-right">Row</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {session.segments.map((seg, idx) => {
                  const hex = hsvToHex(seg.hue, seg.saturation, seg.value);
                  const isWhite = seg.saturation === 0;
                  const isSelected = idx === selectedIdx;
                  return (
                    <tr
                      key={idx}
                      onClick={() => {
                        setSelectedIdx(idx);
                        onPreviewSegmentVisual(seg);
                      }}
                      className={`transition ${
                        isSelected ? 'bg-amber-400/10' : 'hover:bg-slate-900/70'
                      }`}
                    >
                      <td className="px-2.5 py-1.5 text-center font-mono text-[11px] text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
                        {formatDeciseconds(seg.startDs)}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="number"
                          step="0.5"
                          min="1"
                          max="7200"
                          value={(seg.durationDs / 10).toFixed(1)}
                          onChange={(e) => {
                            const sec = Number.parseFloat(e.target.value);
                            if (Number.isFinite(sec) && sec >= 1) {
                              updateSegmentAt(idx, { durationDs: Math.round(sec * 10) });
                            }
                          }}
                          className="w-20 rounded border border-slate-700/80 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-5 w-5 shrink-0 rounded border border-white/25"
                            style={{ backgroundColor: hex }}
                            title={hex}
                          />
                          <input
                            type="number"
                            min={0}
                            max={359}
                            value={seg.hue}
                            onChange={(e) => {
                              const h = Number.parseInt(e.target.value, 10);
                              if (Number.isFinite(h)) {
                                updateSegmentAt(idx, {
                                  hue: ((h % 360) + 360) % 360,
                                  saturation: seg.saturation === 0 ? 255 : seg.saturation,
                                });
                              }
                            }}
                            className="w-16 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-amber-400"
                            title="Hue (0..359°)"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              updateSegmentAt(
                                idx,
                                isWhite
                                  ? { saturation: 255, value: 255 }
                                  : {
                                      hue: WHITE_SWATCH.hue,
                                      saturation: WHITE_SWATCH.saturation,
                                      value: WHITE_SWATCH.value,
                                    }
                              );
                            }}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                              isWhite
                                ? 'bg-white text-slate-950'
                                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:border-white/60'
                            }`}
                            title="Toggle White Swatch (S=0, V=255)"
                          >
                            W
                          </button>
                        </div>
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="number"
                          step="0.1"
                          min="0.1"
                          max="60"
                          value={deciHzToHz(seg.freqDeciHz).toFixed(1)}
                          onChange={(e) => {
                            const val = Number.parseFloat(e.target.value);
                            if (Number.isFinite(val) && val >= 0.1) {
                              updateSegmentAt(idx, { freqDeciHz: hzToDeciHz(val) });
                            }
                          }}
                          className="w-18 rounded border border-slate-700/80 bg-slate-900 px-2 py-1 font-mono text-xs text-amber-200 outline-none focus:border-amber-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={u8ToPct(seg.lightIntensityRaw)}
                          onChange={(e) => {
                            const pct = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(pct)) {
                              updateSegmentAt(idx, { lightIntensityRaw: pctToU8(pct) });
                            }
                          }}
                          className="w-16 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-cyan-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={u8ToPct(seg.lightContrastRaw)}
                          onChange={(e) => {
                            const pct = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(pct)) {
                              updateSegmentAt(idx, { lightContrastRaw: pctToU8(pct) });
                            }
                          }}
                          className="w-16 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-cyan-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={u8ToPct(seg.soundIntensityRaw)}
                          onChange={(e) => {
                            const pct = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(pct)) {
                              updateSegmentAt(idx, { soundIntensityRaw: pctToU8(pct) });
                            }
                          }}
                          className="w-16 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 font-mono text-xs text-slate-100 outline-none focus:border-cyan-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={seg.crossfade}
                          onChange={(e) => updateSegmentAt(idx, { crossfade: e.target.checked })}
                          className="accent-amber-400"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <select
                          value={seg.audioPulse}
                          onChange={(e) =>
                            updateSegmentAt(idx, { audioPulse: Number(e.target.value) as 0 | 1 | 2 | 3 })
                          }
                          className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-200 outline-none focus:border-amber-400"
                        >
                          {[0, 1, 2, 3].map((k) => (
                            <option key={k} value={k}>
                              {AUDIO_PULSE_LABELS[k]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-1.5">
                        <select
                          value={seg.pitchIndex}
                          onChange={(e) => updateSegmentAt(idx, { pitchIndex: Number(e.target.value) })}
                          className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-1 font-mono text-[11px] text-slate-200 outline-none focus:border-amber-400"
                        >
                          {PITCH_NAMES.map((name, pIdx) => (
                            <option key={pIdx} value={pIdx}>
                              {name} ({pitchIndexToHz(pIdx).toFixed(0)}Hz)
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2.5 py-1.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleInsertSegmentAfter(idx, false);
                            }}
                            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
                            title="Add segment below"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleInsertSegmentAfter(idx, true);
                            }}
                            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-cyan-400/60 hover:text-cyan-200"
                            title="Duplicate row"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0 || session.segments.length <= 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSegmentAt(idx);
                            }}
                            className="rounded border border-slate-700 bg-slate-900 p-1 text-rose-300 hover:border-rose-400/60 disabled:opacity-30"
                            title={idx === 0 ? 'Segment 0 is locked' : 'Remove row'}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="text-center text-[11px] text-slate-500">
        Independent v0.42 .lax session authoring tool (compatible with Laxman hardware; not affiliated with Neurotronics
        GmbH).
      </p>
    </div>
  );
};

export default LaxmanStudioTab;

import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Disc3,
  Download,
  FolderOpen,
  HardDrive,
  Layers,
  Music,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SecondaryAtmosphereLayer } from '../data/presets';
import type { SavedStitchAlbumMeta } from '../engine/albumStore';
import {
  MAX_LOCAL_STITCH_TRACKS,
  PREBUILT_SESSIONS,
  PROCEDURAL_SCENES,
  getAudioLabel,
  getPrebuiltTrackUrls,
  type LoadedLocalTrack,
  type LocalTrackClip,
  type PrebuiltSessionItem,
} from '../engine/audioEngine';
import {
  isAlbumCachedOffline,
  isOfflineCacheSupported,
  removeAlbumOffline,
  saveAlbumOffline,
} from '../engine/r2OfflineCache';

interface AudioLibraryPanelProps {
  selectedTrackId: string;
  onSelectTrackId: (trackId: string) => void;
  onSelectPrebuiltSuite?: (suite: PrebuiltSessionItem, options: { matchHzAndVisuals: boolean; autoPlay: boolean }) => void;
  activeMovementIndex?: number;
  streamStatus?: {
    currentTimeSec: number;
    durationSec: number;
    readyState: number;
    paused: boolean;
    ambientRms: number;
  };
  onJumpToMovement?: (movementIdx: number) => void;
  isPlaying?: boolean;
  secondaryLayers: SecondaryAtmosphereLayer[];
  onChangeSecondaryLayers: (next: SecondaryAtmosphereLayer[]) => void;
  localClips: LocalTrackClip[];
  stitchedTrack: LoadedLocalTrack | null;
  stitchCrossfadeSec: number;
  onAddLocalFiles: (files: File[]) => Promise<void>;
  onReorderLocalClip: (fromIdx: number, toIdx: number) => void;
  onRemoveLocalClip: (clipId: string) => void;
  onChangeCrossfadeSec: (sec: number) => void;
  savedAlbums?: SavedStitchAlbumMeta[];
  activeSavedAlbumName?: string | null;
  onSaveStitchAlbum?: (name: string) => Promise<void>;
  onLoadSavedAlbum?: (albumId: string) => Promise<void>;
  onDeleteSavedAlbum?: (albumId: string) => Promise<void>;
  onNewEmptyStitch?: () => void;
  playButtonLabel?: string;
  defaultOpen?: boolean;
  /** Render inner panel directly without its own outer accordion header (used inside AccordionSection). */
  embedded?: boolean;
}

export interface SuiteStreamStatus {
  currentTimeSec: number;
  durationSec: number;
  readyState: number;
  paused: boolean;
  ambientRms: number;
}

export const SuiteMovementBar: React.FC<{
  selectedTrackId: string;
  activeMovementIndex: number;
  isPlaying: boolean;
  streamStatus?: SuiteStreamStatus;
  onJumpToMovement?: (movementIdx: number) => void;
}> = ({ selectedTrackId, activeMovementIndex, isPlaying, streamStatus, onJumpToMovement }) => {
  const activeSuite = PREBUILT_SESSIONS.find((s) => s.id === selectedTrackId) ?? null;
  if (!activeSuite || !activeSuite.tracks || activeSuite.tracks.length <= 1 || !onJumpToMovement) {
    return null;
  }

  return (
    <div
      data-stream-ready={streamStatus?.readyState ?? 0}
      data-stream-paused={String(streamStatus?.paused ?? true)}
      data-stream-time={(streamStatus?.currentTimeSec ?? 0).toFixed(2)}
      data-ambient-rms={(streamStatus?.ambientRms ?? 0).toFixed(4)}
      className="border-t border-slate-800/70 bg-slate-950/80 px-4 py-2.5 pl-5 sm:px-6"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-amber-300/90 uppercase">
          <Disc3 className={`h-3 w-3 ${isPlaying ? 'animate-spin' : ''}`} style={{ animationDuration: '9s' }} />
          {activeSuite.title}
        </span>
        {activeSuite.tracks.map((tr, idx) => {
          const isCurrent = idx === activeMovementIndex;
          const liveTime =
            isCurrent && streamStatus && streamStatus.durationSec > 0
              ? `${formatDuration(streamStatus.currentTimeSec)} / ${formatDuration(streamStatus.durationSec)}`
              : null;
          return (
            <button
              key={`${activeSuite.id}-m-${idx}`}
              type="button"
              onClick={() => onJumpToMovement(idx)}
              className={`inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                isCurrent
                  ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50'
                  : 'border border-slate-800 bg-slate-900/70 text-slate-400 hover:border-cyan-400/40 hover:text-slate-100'
              }`}
              title={`Jump to Movement ${idx + 1}: ${tr.title}${tr.durationSec ? ` (${formatDuration(tr.durationSec)})` : ''}`}
            >
              {isCurrent && streamStatus && !streamStatus.paused && streamStatus.ambientRms > 0.0005 && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="MP3 audio active" />
              )}
              <span className="font-mono text-[10px] opacity-75">{idx + 1}.</span>
              <span>{tr.title}</span>
              {liveTime && <span className="ml-0.5 font-mono text-[10px] text-cyan-200/90">· {liveTime}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
};

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatApproxMinutes(sec: number): string {
  return `~${Math.max(1, Math.round(sec / 60))}m`;
}

function formatMb(bytes: number): string {
  return `${Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AudioLibraryPanel: React.FC<AudioLibraryPanelProps> = ({
  selectedTrackId,
  onSelectTrackId,
  onSelectPrebuiltSuite,
  activeMovementIndex = 0,
  streamStatus,
  onJumpToMovement,
  isPlaying = false,
  secondaryLayers,
  onChangeSecondaryLayers,
  localClips,
  stitchedTrack,
  stitchCrossfadeSec,
  onAddLocalFiles,
  onReorderLocalClip,
  onRemoveLocalClip,
  onChangeCrossfadeSec,
  savedAlbums = [],
  activeSavedAlbumName = null,
  onSaveStitchAlbum,
  onLoadSavedAlbum,
  onDeleteSavedAlbum,
  onNewEmptyStitch,
  playButtonLabel = 'Play Suite',
  defaultOpen = false,
  embedded = false,
}) => {
  const [open, setOpen] = useState(defaultOpen || embedded);
  const [activeSubTab, setActiveSubTab] = useState<'prebuilt' | 'scenes' | 'local'>('prebuilt');
  const [matchHzAndVisuals, setMatchHzAndVisuals] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [albumNameInput, setAlbumNameInput] = useState('');
  const [savingAlbum, setSavingAlbum] = useState(false);
  const [loadingAlbumId, setLoadingAlbumId] = useState<string | null>(null);
  const [albumNotice, setAlbumNotice] = useState<string | null>(null);

  // Per-album Cache Storage offline status for ready R2 Prebuilt Sessions
  const [offlineCachedIds, setOfflineCachedIds] = useState<Record<string, boolean>>({});
  const [offlineBusyId, setOfflineBusyId] = useState<string | null>(null);
  const [offlineProgressText, setOfflineProgressText] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isPanelVisible = embedded || open;

  useEffect(() => {
    if (!isPanelVisible || activeSubTab !== 'prebuilt' || !isOfflineCacheSupported()) return;
    let cancelled = false;
    const checkAll = async () => {
      const next: Record<string, boolean> = {};
      for (const item of PREBUILT_SESSIONS) {
        const urls = getPrebuiltTrackUrls(item);
        if (urls.length > 0) {
          next[item.id] = await isAlbumCachedOffline(urls);
        }
      }
      if (!cancelled) setOfflineCachedIds(next);
    };
    void checkAll();
    return () => {
      cancelled = true;
    };
  }, [isPanelVisible, activeSubTab]);

  const handleToggleOfflineCache = async (itemId: string, urls: string[]) => {
    if (urls.length === 0 || offlineBusyId) return;
    const alreadyCached = Boolean(offlineCachedIds[itemId]);
    setOfflineBusyId(itemId);
    setOfflineProgressText(alreadyCached ? 'Removing…' : `0/${urls.length}`);
    try {
      if (alreadyCached) {
        await removeAlbumOffline(urls);
        setOfflineCachedIds((prev) => ({ ...prev, [itemId]: false }));
      } else {
        await saveAlbumOffline(urls, (done, total) => setOfflineProgressText(`${done}/${total}`));
        setOfflineCachedIds((prev) => ({ ...prev, [itemId]: true }));
      }
    } catch {
      // ignore network error; status remains accurate
    } finally {
      setOfflineBusyId(null);
      setOfflineProgressText('');
    }
  };

  const handleSaveAlbumClick = async () => {
    if (!onSaveStitchAlbum || localClips.length === 0 || savingAlbum) return;
    setSavingAlbum(true);
    setAlbumNotice(null);
    try {
      const suggested =
        albumNameInput.trim() ||
        activeSavedAlbumName ||
        localClips[0].filename.replace(/\.(mp3|wav|m4a|ogg)$/i, '');
      await onSaveStitchAlbum(suggested);
      setAlbumNameInput('');
      setAlbumNotice(`Saved "${suggested}" to device`);
      window.setTimeout(() => setAlbumNotice(null), 2600);
    } catch {
      setAlbumNotice('Could not save album to IndexedDB.');
    } finally {
      setSavingAlbum(false);
    }
  };

  const handleLoadAlbumClick = async (albumId: string, albumName: string) => {
    if (!onLoadSavedAlbum || loadingAlbumId) return;
    setLoadingAlbumId(albumId);
    setAlbumNotice(null);
    try {
      await onLoadSavedAlbum(albumId);
      setAlbumNotice(`Loaded "${albumName}"`);
      window.setTimeout(() => setAlbumNotice(null), 2400);
    } catch {
      setAlbumNotice('Could not decode saved album.');
    } finally {
      setLoadingAlbumId(null);
    }
  };

  const proceduralOptions = PROCEDURAL_SCENES.filter((s) => s.sceneKind !== 'none');
  const activeSecondaryLabels = secondaryLayers
    .filter((l) => l.enabled)
    .map((l) => PROCEDURAL_SCENES.find((s) => s.id === l.sceneId)?.title)
    .filter(Boolean);
  const primaryLabel =
    selectedTrackId === 'local' && activeSavedAlbumName
      ? `Album: ${activeSavedAlbumName}`
      : getAudioLabel(selectedTrackId, stitchedTrack);
  const activeLabel =
    activeSecondaryLabels.length > 0
      ? `${primaryLabel} + ${activeSecondaryLabels.join(' + ')}`
      : primaryLabel;

  const handleAddLayer = () => {
    if (secondaryLayers.length >= 2) return;
    const usedIds = new Set([selectedTrackId, ...secondaryLayers.map((l) => l.sceneId)]);
    const defaultPick =
      proceduralOptions.find((s) => !usedIds.has(s.id) && (s.id === 'scene-rain' || s.id === 'scene-bowls')) ??
      proceduralOptions.find((s) => !usedIds.has(s.id)) ??
      proceduralOptions[0];
    onChangeSecondaryLayers([
      ...secondaryLayers,
      {
        id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sceneId: defaultPick.id,
        volume: 0.38,
        enabled: true,
      },
    ]);
  };

  const handleUpdateLayer = (id: string, patch: Partial<SecondaryAtmosphereLayer>) => {
    onChangeSecondaryLayers(secondaryLayers.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const handleRemoveLayer = (id: string) => {
    onChangeSecondaryLayers(secondaryLayers.filter((l) => l.id !== id));
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setLoadingFiles(true);
    try {
      await onAddLocalFiles(Array.from(fileList));
      setActiveSubTab('local');
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleChooseSuite = (suite: PrebuiltSessionItem, autoPlay: boolean) => {
    if (onSelectPrebuiltSuite) {
      onSelectPrebuiltSuite(suite, { matchHzAndVisuals, autoPlay });
    } else {
      onSelectTrackId(suite.id);
    }
  };

  return (
    <div className={embedded ? 'space-y-4' : 'rounded-xl border border-slate-800/80 bg-slate-950/55 overflow-hidden'}>
      {!embedded && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <Music className="h-4 w-4 shrink-0 text-cyan-400" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-white">Audio Library &amp; 3-Layer Blender</span>
                  <span className="max-w-[340px] truncate rounded-full bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] text-cyan-200">
                    {activeLabel}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  {PREBUILT_SESSIONS.length} Curated Album Suites · 8 Dynamic Scenes · Blend up to 3 layers · Local Stitcher
                </p>
              </div>
            </div>
            {open ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
            )}
          </button>

          <SuiteMovementBar
            selectedTrackId={selectedTrackId}
            activeMovementIndex={activeMovementIndex}
            isPlaying={isPlaying}
            streamStatus={streamStatus}
            onJumpToMovement={onJumpToMovement}
          />
        </>
      )}

      {isPanelVisible && (
        <div className={embedded ? 'space-y-4' : 'space-y-4 border-t border-slate-800/80 p-4'}>
          {/* Multi-Layer Soundscape Blender Bar (Primary + up to 2 Secondary Atmosphere Layers) */}
          <div className="space-y-2 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Layers className="h-3.5 w-3.5 text-amber-400" />
                <span className="font-semibold text-slate-100">
                  Soundscape Blender ({1 + secondaryLayers.filter((l) => l.enabled).length}/3 active)
                </span>
                <span className="hidden text-[11px] text-slate-400 sm:inline">
                  Primary: <span className="text-cyan-300">{primaryLabel}</span>
                </span>
              </div>
              <button
                type="button"
                disabled={secondaryLayers.length >= 2}
                onClick={handleAddLayer}
                className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-400/20 disabled:opacity-40"
              >
                <Plus className="h-3 w-3" />
                {secondaryLayers.length >= 2 ? 'Max 2 Secondary Layers' : 'Add Atmosphere Layer'}
              </button>
            </div>

            {secondaryLayers.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {secondaryLayers.map((layer, idx) => (
                  <div
                    key={layer.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={layer.enabled}
                        onChange={(e) => handleUpdateLayer(layer.id, { enabled: e.target.checked })}
                        className="accent-cyan-400"
                        title="Enable/mute atmosphere layer (1.5s smooth fade)"
                      />
                      <span className="font-mono text-[10px] text-slate-400">Layer {idx + 2}</span>
                      <select
                        value={layer.sceneId}
                        onChange={(e) => handleUpdateLayer(layer.id, { sceneId: e.target.value })}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-cyan-400"
                      >
                        {proceduralOptions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(layer.volume * 100)}
                        onChange={(e) => handleUpdateLayer(layer.id, { volume: Number(e.target.value) / 100 })}
                        className="w-24 cursor-pointer"
                      />
                      <span className="w-8 text-right font-mono text-[11px] text-slate-200">
                        {Math.round(layer.volume * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveLayer(layer.id)}
                        className="rounded border border-slate-700 bg-slate-900 p-1 text-rose-300 hover:border-rose-400/60"
                        title="Remove layer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3-Tab Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 p-1">
              <button
                type="button"
                onClick={() => setActiveSubTab('prebuilt')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition ${
                  activeSubTab === 'prebuilt'
                    ? 'bg-cyan-400/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Disc3 className="h-3.5 w-3.5" />
                Prebuilt Suites ({PREBUILT_SESSIONS.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('scenes')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition ${
                  activeSubTab === 'scenes'
                    ? 'bg-amber-400/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Dynamic Scenes (8)
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('local')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition ${
                  activeSubTab === 'local'
                    ? 'bg-emerald-400/20 text-emerald-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Local &amp; Stitcher ({localClips.length}/{MAX_LOCAL_STITCH_TRACKS})
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="audio/mpeg,audio/mp3,audio/wav,audio/*"
              className="hidden"
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={loadingFiles || localClips.length >= MAX_LOCAL_STITCH_TRACKS}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-45"
            >
              <Upload className="h-3.5 w-3.5" />
              {loadingFiles
                ? 'Decoding…'
                : localClips.length >= MAX_LOCAL_STITCH_TRACKS
                  ? `Max ${MAX_LOCAL_STITCH_TRACKS} Tracks Loaded`
                  : 'Add Local MP3 / WAV'}
            </button>
          </div>

          {/* Sub-Tab 1: 8 Dynamic Procedural Scenes */}
          {activeSubTab === 'scenes' && (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {PROCEDURAL_SCENES.map((scene) => {
                const selected = selectedTrackId === scene.id;
                return (
                  <button
                    key={scene.id}
                    type="button"
                    onClick={() => onSelectTrackId(scene.id)}
                    className={`rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-amber-400/60 bg-amber-400/12 text-white shadow-sm'
                        : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{scene.title}</span>
                      <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-[10px] text-cyan-300">
                        {scene.mood}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-400">{scene.subtitle}</p>
                  </button>
                );
              })}
            </div>
          )}

          {/* Sub-Tab 2: Curated Prebuilt Suites (8 Six-Movement Album Journeys) */}
          {activeSubTab === 'prebuilt' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-400">
                  Eight curated 6-movement journeys with seamless 12s equal-power crossfades and offline caching.
                </p>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-[11px] font-medium text-slate-200 transition hover:border-amber-400/40">
                  <input
                    type="checkbox"
                    checked={matchHzAndVisuals}
                    onChange={(e) => setMatchHzAndVisuals(e.target.checked)}
                    className="accent-amber-400"
                  />
                  <span>Match Hz &amp; Visuals</span>
                </label>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {PREBUILT_SESSIONS.map((item) => {
                  const urls = getPrebuiltTrackUrls(item);
                  const selected = selectedTrackId === item.id;
                  const cachedOffline = Boolean(offlineCachedIds[item.id]);
                  const isBusy = offlineBusyId === item.id;
                  const movementCount = item.tracks?.length ?? 1;

                  return (
                    <div
                      key={item.id}
                      className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition ${
                        selected
                          ? 'border-amber-400/60 bg-gradient-to-br from-amber-500/12 via-slate-900/90 to-cyan-500/10 text-white shadow-md shadow-amber-500/5'
                          : 'border-slate-800/90 bg-slate-900/60 text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="truncate text-sm font-semibold text-white">{item.title}</h4>
                            <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                              {item.subtitle ?? item.mood}
                            </p>
                          </div>
                          {item.frequencyLabel && (
                            <span className="shrink-0 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-200">
                              {item.frequencyLabel}
                            </span>
                          )}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                          <span className="font-mono text-slate-300">
                            {movementCount} {movementCount === 1 ? 'movement' : 'movements'} ·{' '}
                            {formatApproxMinutes(item.durationSec)}
                          </span>
                          <span>·</span>
                          <span>{item.musicalKey}</span>
                          {cachedOffline && (
                            <>
                              <span>·</span>
                              <span className="text-emerald-300">Offline Ready</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleChooseSuite(item, true)}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition ${
                            selected
                              ? 'bg-amber-400 text-slate-950 shadow-sm hover:bg-amber-300'
                              : 'bg-amber-400/15 text-amber-200 ring-1 ring-amber-400/40 hover:bg-amber-400/25'
                          }`}
                        >
                          <Play className="h-3 w-3 fill-current" />
                          {selected && isPlaying ? 'Playing Suite' : playButtonLabel}
                        </button>

                        {isOfflineCacheSupported() && urls.length > 0 && (
                          <button
                            type="button"
                            disabled={Boolean(offlineBusyId)}
                            onClick={() => void handleToggleOfflineCache(item.id, urls)}
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                              cachedOffline
                                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:border-rose-400/45 hover:bg-rose-500/10 hover:text-rose-200'
                                : 'border-slate-700 bg-slate-950/80 text-slate-300 hover:border-cyan-400/45 hover:text-cyan-200'
                            }`}
                          >
                            {isBusy ? (
                              <span>{offlineProgressText || 'Saving…'}</span>
                            ) : cachedOffline ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                Saved Offline
                              </>
                            ) : (
                              <>
                                <Download className="h-3 w-3" />
                                Save Offline
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Sub-Tab 3: Local Files, Multi-Track Stitcher & Saved Albums on Device (IndexedDB) */}
          {activeSubTab === 'local' && (
            <div className="space-y-3">
              {/* Saved Albums on Device (IndexedDB) */}
              {onLoadSavedAlbum && (
                <div className="space-y-2 rounded-xl border border-slate-800/90 bg-slate-900/45 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <HardDrive className="h-3.5 w-3.5 text-amber-400" />
                      <span className="font-semibold text-slate-100">
                        Saved Albums on Device ({savedAlbums.length})
                      </span>
                      {albumNotice && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          {albumNotice}
                        </span>
                      )}
                    </div>
                    {onNewEmptyStitch && localClips.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          onNewEmptyStitch();
                          setAlbumNameInput('');
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200"
                      >
                        <RotateCcw className="h-3 w-3" />
                        New Empty Stitch
                      </button>
                    )}
                  </div>

                  {savedAlbums.length === 0 ? (
                    <p className="text-[11px] text-slate-400">
                      No saved stitched albums yet. Drop 1–{MAX_LOCAL_STITCH_TRACKS} MP3/WAV tracks below and click{' '}
                      <strong className="text-slate-200">Save Stitch to Device</strong> to keep them stored offline in
                      IndexedDB.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {savedAlbums.map((alb) => {
                        const isLoading = loadingAlbumId === alb.id;
                        return (
                          <div
                            key={alb.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-slate-100">{alb.name}</div>
                              <div className="font-mono text-[10px] text-slate-400">
                                {alb.trackCount} {alb.trackCount === 1 ? 'track' : 'tracks'} ·{' '}
                                {formatDuration(alb.totalDurationSec)} · {formatMb(alb.totalBytes)} ·{' '}
                                {alb.crossfadeSec}s xfade
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={Boolean(loadingAlbumId)}
                                onClick={() => void handleLoadAlbumClick(alb.id, alb.name)}
                                className="inline-flex items-center gap-1 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
                              >
                                <FolderOpen className="h-3 w-3" />
                                {isLoading ? 'Loading…' : 'Load'}
                              </button>
                              {onDeleteSavedAlbum && (
                                <button
                                  type="button"
                                  disabled={Boolean(loadingAlbumId)}
                                  onClick={() => void onDeleteSavedAlbum(alb.id)}
                                  className="rounded-full border border-slate-700 bg-slate-900 p-1.5 text-rose-300 transition hover:border-rose-400/60"
                                  title="Delete saved album"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {localClips.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-900/40 p-5 text-center">
                  <p className="text-xs text-slate-300">
                    Load 1 to {MAX_LOCAL_STITCH_TRACKS} local MP3/WAV tracks (e.g., a complete 6–10 track meditation
                    album) to stitch them into one seamless 25–45 min equal-power crossfaded audio bed.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500/30"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Choose MP3 / WAV Files
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    {localClips.map((clip, idx) => (
                      <div
                        key={clip.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-amber-300">#{idx + 1}</span>
                            <span className="truncate font-medium text-slate-100">{clip.filename}</span>
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">
                            {formatDuration(clip.durationSec)} · {clip.sampleRate} Hz · {formatMb(clip.sizeBytes)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onReorderLocalClip(idx, idx - 1)}
                            className="rounded border border-slate-700 bg-slate-950 p-1 text-slate-300 hover:border-cyan-400/60 disabled:opacity-30"
                            title="Move up"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === localClips.length - 1}
                            onClick={() => onReorderLocalClip(idx, idx + 1)}
                            className="rounded border border-slate-700 bg-slate-950 p-1 text-slate-300 hover:border-cyan-400/60 disabled:opacity-30"
                            title="Move down"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveLocalClip(clip.id)}
                            className="rounded border border-slate-700 bg-slate-950 p-1 text-rose-300 hover:border-rose-400/60"
                            title="Remove clip"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Save Current Stitch to IndexedDB Row */}
                  {onSaveStitchAlbum && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-950/15 px-3 py-2 text-xs">
                      <input
                        type="text"
                        maxLength={64}
                        value={albumNameInput}
                        onChange={(e) => setAlbumNameInput(e.target.value)}
                        placeholder={
                          activeSavedAlbumName
                            ? `Album title (default: ${activeSavedAlbumName})`
                            : 'Name this stitched album (e.g. Evening Theta Suite)…'
                        }
                        className="min-w-[180px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-400"
                      />
                      <button
                        type="button"
                        disabled={savingAlbum}
                        onClick={() => void handleSaveAlbumClick()}
                        className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-3 py-1.5 text-xs font-semibold text-amber-200 ring-1 ring-amber-400/45 transition hover:bg-amber-400/30 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingAlbum ? 'Saving…' : 'Save Stitch to Device'}
                      </button>
                    </div>
                  )}

                  {/* Crossfade Slider + Combined Summary */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/90 bg-slate-900/60 px-3.5 py-2.5 text-xs">
                    <label className="flex items-center gap-2.5">
                      <span className="text-slate-300">Equal-Power Crossfade</span>
                      <input
                        type="range"
                        min={4}
                        max={20}
                        step={1}
                        value={stitchCrossfadeSec}
                        onChange={(e) => onChangeCrossfadeSec(Number(e.target.value))}
                        className="w-28"
                      />
                      <span className="w-8 font-mono text-amber-300">{stitchCrossfadeSec}s</span>
                    </label>

                    <div className="flex items-center gap-3">
                      {stitchedTrack && (
                        <span className="font-mono text-[11px] text-cyan-300">
                          Combined: {formatDuration(stitchedTrack.durationSec)}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectTrackId('local')}
                        className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                          selectedTrackId === 'local'
                            ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                            : 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500/30'
                        }`}
                      >
                        {selectedTrackId === 'local' ? 'Active Audio Bed' : 'Use Stitched Mix'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

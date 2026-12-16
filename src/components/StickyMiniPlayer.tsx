import React from 'react';
import { Maximize2, Pause, Play, Sun, Volume2, VolumeX } from 'lucide-react';
import type { GroundingTelemetry } from '../engine/audioEngine';

interface StickyMiniPlayerProps {
  visible: boolean;
  title: string;
  elapsedSec: number;
  durationSec: number;
  isPlaying: boolean;
  grounding: GroundingTelemetry;
  masterVolume: number;
  isMuted: boolean;
  onPlayPause: () => void;
  onGroundNow: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
  onEnterFullscreen: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const StickyMiniPlayer: React.FC<StickyMiniPlayerProps> = ({
  visible,
  title,
  elapsedSec,
  durationSec,
  isPlaying,
  grounding,
  masterVolume,
  isMuted,
  onPlayPause,
  onGroundNow,
  onChangeVolume,
  onToggleMute,
  onEnterFullscreen,
}) => {
  return (
    <div
      className={`fixed inset-x-3 bottom-3 z-40 mx-auto max-w-4xl pb-[env(safe-area-inset-bottom)] transition-all duration-300 sm:inset-x-6 sm:bottom-5 ${
        visible
          ? 'translate-y-0 opacity-100'
          : 'pointer-events-none translate-y-6 opacity-0'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-700/60 bg-[#0b101d]/90 px-4 py-2.5 shadow-2xl shadow-black/60 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onPlayPause}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-amber-400 to-amber-300 text-slate-950 shadow transition hover:brightness-105"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
          </button>

          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-white">{title}</div>
            <div className="font-mono text-[11px] text-slate-400">
              {formatClock(elapsedSec)} / {formatClock(durationSec)}
              {grounding.active && (
                <span className="ml-2 text-amber-300">
                  · Grounding {formatClock(grounding.remainingSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isPlaying && (
            <button
              type="button"
              disabled={grounding.active}
              onClick={onGroundNow}
              className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/12 px-3 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/22 disabled:opacity-65"
            >
              <Sun className="h-3.5 w-3.5" />
              {grounding.active ? formatClock(grounding.remainingSec) : 'Ground Now (90s)'}
            </button>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleMute}
              className="rounded-full p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white"
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              title="Mute / Unmute (M)"
            >
              {isMuted || masterVolume <= 0.001 ? (
                <VolumeX className="h-4 w-4 text-rose-300" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={isMuted ? 0 : Math.round(masterVolume * 100)}
              onChange={(e) => onChangeVolume(Number(e.target.value) / 100)}
              className="w-20 cursor-pointer"
              aria-label="Master Volume"
            />
          </div>

          <button
            type="button"
            onClick={onEnterFullscreen}
            className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-amber-400/50 hover:text-amber-200"
            title="Fullscreen Visualizer (F)"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Fullscreen</span>
          </button>
        </div>
      </div>
    </div>
  );
};

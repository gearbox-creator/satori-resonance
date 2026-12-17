import React, { useCallback, useMemo, useRef } from 'react';
import { Minus, Plus, Sparkles } from 'lucide-react';
import {
  SIGNATURE_FREQUENCIES,
  SIGNATURE_FREQUENCY_LABELS,
  applyMagneticSnap,
  mapFrequencyToCymaticMode,
} from '../engine/cymatics';

interface FrequencyWheelProps {
  hz: number;
  layerLabel: string;
  onChangeHz: (nextHz: number) => void;
  onLiveGlideHz?: (nextHz: number) => void;
}

const MIN_HZ = 100;
const MAX_HZ = 963;
const LOG_MIN = Math.log2(MIN_HZ);
const LOG_MAX = Math.log2(MAX_HZ);

// 270-degree open Vernier arc: starts at bottom-left (135 deg) -> sweeps clockwise to bottom-right (405 deg)
const START_ANGLE_DEG = 135;
const SWEEP_DEG = 270;

function hzToNorm01(hz: number): number {
  const clamped = Math.max(MIN_HZ, Math.min(MAX_HZ, hz));
  return (Math.log2(clamped) - LOG_MIN) / (LOG_MAX - LOG_MIN);
}

function norm01ToHz(u: number): number {
  const clamped = Math.max(0, Math.min(1, u));
  return Math.pow(2, LOG_MIN + clamped * (LOG_MAX - LOG_MIN));
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export const FrequencyWheel: React.FC<FrequencyWheelProps> = ({
  hz,
  layerLabel,
  onChangeHz,
  onLiveGlideHz,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const lastSnapRef = useRef<number | null>(null);

  const clampedDisplayHz = Math.max(20, Math.min(20000, hz));
  const norm = hzToNorm01(clampedDisplayHz);
  const currentAngle = START_ANGLE_DEG + norm * SWEEP_DEG;
  const cymMode = useMemo(() => mapFrequencyToCymaticMode(clampedDisplayHz), [clampedDisplayHz]);
  const isLocked = cymMode.resonanceLock >= 0.85;
  const lockLabel =
    isLocked && cymMode.nearestLandmarkHz === 250.56
      ? 'Schumann 32× Harmonic'
      : isLocked
        ? SIGNATURE_FREQUENCY_LABELS[cymMode.nearestLandmarkHz] ?? 'Harmonic Lock'
        : 'Wave Interference Sweep';

  const commitPointerAngle = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const dx = clientX - cx;
      const dy = clientY - cy;

      // Angle in degrees [0..360), with 0 at 3 o'clock, increasing clockwise
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (deg < 0) deg += 360;

      // Map relative to START_ANGLE_DEG (135 deg) across the 270 deg clockwise arc
      let rel = (deg - START_ANGLE_DEG + 360) % 360;
      if (rel > SWEEP_DEG) {
        // Dead zone at bottom (45 deg either side of 90 deg): clamp to nearest end
        rel = rel > SWEEP_DEG + (360 - SWEEP_DEG) * 0.5 ? 0 : SWEEP_DEG;
      }

      const rawHz = norm01ToHz(rel / SWEEP_DEG);
      const snapped = applyMagneticSnap(rawHz);

      if (snapped.snappedTo !== null && snapped.snappedTo !== lastSnapRef.current) {
        lastSnapRef.current = snapped.snappedTo;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(6);
          } catch {
            // ignore
          }
        }
      } else if (snapped.snappedTo === null) {
        lastSnapRef.current = null;
      }

      onLiveGlideHz?.(snapped.hz);
      onChangeHz(snapped.hz);
    },
    [onChangeHz, onLiveGlideHz]
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    commitPointerAngle(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    commitPointerAngle(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    draggingRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const handleNudge = (delta: number) => {
    const next = Number(Math.max(20, Math.min(20000, clampedDisplayHz + delta)).toFixed(1));
    onLiveGlideHz?.(next);
    onChangeHz(next);
  };

  const cx = 120;
  const cy = 120;
  const radius = 88;
  const trackPath = describeArc(cx, cy, radius, START_ANGLE_DEG, START_ANGLE_DEG + SWEEP_DEG);
  const activePath =
    norm > 0.002 ? describeArc(cx, cy, radius, START_ANGLE_DEG, Math.min(START_ANGLE_DEG + SWEEP_DEG, currentAngle)) : '';
  const thumb = polarToCartesian(cx, cy, radius, currentAngle);

  return (
    <div className="flex flex-col items-center rounded-2xl border border-slate-800/90 bg-slate-950/75 p-4">
      <div className="flex w-full items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold tracking-wider text-violet-300 uppercase">
          Frequency Wheel · {layerLabel}
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition ${
            isLocked
              ? 'border border-amber-400/50 bg-amber-400/15 text-amber-200'
              : 'border border-cyan-400/30 bg-cyan-500/10 text-cyan-200'
          }`}
        >
          <Sparkles className="h-2.5 w-2.5" />
          {isLocked ? 'Resonance Lock' : 'Sweeping'}
        </span>
      </div>

      {/* Interactive Vernier SVG Dial (touch-none so dragging never scrolls mobile viewport) */}
      <svg
        ref={svgRef}
        viewBox="0 0 240 225"
        role="slider"
        aria-label="Frequency Wheel Vernier Dial"
        aria-valuemin={MIN_HZ}
        aria-valuemax={MAX_HZ}
        aria-valuenow={Number(clampedDisplayHz.toFixed(1))}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            handleNudge(1);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            handleNudge(-1);
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="mt-1 h-52 w-56 cursor-grab touch-none select-none active:cursor-grabbing"
      >
        <defs>
          <linearGradient id="freqWheelArc" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#818cf8" />
            <stop offset="50%" stopColor="#22d3ee" />
            <stop offset="100%" stopColor="#f5b44a" />
          </linearGradient>
          <filter id="freqThumbGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Subtle inner resonance halo */}
        <circle
          cx={cx}
          cy={cy}
          r={64}
          fill="rgba(15, 23, 42, 0.72)"
          stroke={isLocked ? 'rgba(245, 180, 74, 0.55)' : 'rgba(56, 189, 248, 0.22)'}
          strokeWidth={isLocked ? 2 : 1}
        />

        {/* Background track */}
        <path
          d={trackPath}
          fill="none"
          stroke="rgba(51, 65, 85, 0.55)"
          strokeWidth={10}
          strokeLinecap="round"
        />

        {/* Active illuminated arc */}
        {activePath && (
          <path
            d={activePath}
            fill="none"
            stroke="url(#freqWheelArc)"
            strokeWidth={10}
            strokeLinecap="round"
          />
        )}

        {/* Magnetic Detent Ticks for all 11 signature landmarks */}
        {SIGNATURE_FREQUENCIES.map((lm) => {
          const u = hzToNorm01(lm);
          const ang = START_ANGLE_DEG + u * SWEEP_DEG;
          const inner = polarToCartesian(cx, cy, radius - 14, ang);
          const outer = polarToCartesian(cx, cy, radius - 7, ang);
          const labelPt = polarToCartesian(cx, cy, radius + 17, ang);
          const activeTick = Math.abs(clampedDisplayHz - lm) < 2.0;
          const showNum = lm === 136.1 || lm === 285 || lm === 432 || lm === 528 || lm === 741 || lm === 963;
          return (
            <g key={lm}>
              <line
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                stroke={activeTick ? '#fbbf24' : 'rgba(148, 163, 184, 0.65)'}
                strokeWidth={activeTick ? 2.5 : 1.4}
                strokeLinecap="round"
              />
              {showNum && (
                <text
                  x={labelPt.x}
                  y={labelPt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={activeTick ? '#fde68a' : '#64748b'}
                  fontSize="8.5"
                  fontFamily="ui-monospace, monospace"
                >
                  {lm === 136.1 ? '136' : lm}
                </text>
              )}
            </g>
          );
        })}

        {/* Rotating Thumb Handle */}
        <circle
          cx={thumb.x}
          cy={thumb.y}
          r={11}
          fill={isLocked ? '#fbbf24' : '#38bdf8'}
          stroke="#07090f"
          strokeWidth={2.5}
          filter="url(#freqThumbGlow)"
        />
        <circle cx={thumb.x} cy={thumb.y} r={3.5} fill="#07090f" />

        {/* Center Readout */}
        <text
          x={cx}
          y={cy - 10}
          textAnchor="middle"
          fill="#ffffff"
          fontSize="22"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
        >
          {Number.isInteger(clampedDisplayHz) ? clampedDisplayHz : clampedDisplayHz.toFixed(1)}
        </text>
        <text
          x={cx}
          y={cy + 8}
          textAnchor="middle"
          fill="#94a3b8"
          fontSize="10"
          fontFamily="ui-monospace, monospace"
        >
          Hz · Mode ({Math.round(cymMode.angularOrder)}, {Math.round(cymMode.radialOrder)})
        </text>
        <text
          x={cx}
          y={cy + 25}
          textAnchor="middle"
          fill={isLocked ? '#fcd34d' : '#67e8f9'}
          fontSize="9.5"
          fontWeight="600"
        >
          {lockLabel}
        </text>
      </svg>

      {/* Tactile Fine-Tune Nudge + Direct Numeric Entry */}
      <div className="mt-1 flex w-full items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => handleNudge(-1)}
          className="inline-flex h-10 min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/50 hover:text-white"
          title="Decrease 1 Hz"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          type="number"
          step="0.1"
          min="20"
          max="20000"
          aria-label="Active Tone Frequency Hz"
          value={Number(clampedDisplayHz.toFixed(1))}
          onChange={(e) => {
            const v = Number.parseFloat(e.target.value);
            if (Number.isFinite(v) && v >= 20 && v <= 20000) {
              onLiveGlideHz?.(v);
              onChangeHz(Number(v.toFixed(2)));
            }
          }}
          className="h-10 w-28 rounded-xl border border-slate-700 bg-slate-900 px-3 text-center font-mono text-sm font-semibold text-amber-200 outline-none focus:border-amber-400"
        />
        <button
          type="button"
          onClick={() => handleNudge(1)}
          className="inline-flex h-10 min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/50 hover:text-white"
          title="Increase 1 Hz"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};

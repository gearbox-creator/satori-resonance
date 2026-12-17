import React, { useEffect, useRef, useState } from 'react';
import { Eye, Pause, Play, RotateCcw, ShieldCheck } from 'lucide-react';
import {
  evaluateLaxGoggleFrame,
  formatDeciseconds,
  type LaxSession,
} from '../engine/laxFormat';

interface AvsGoggleSimulatorProps {
  session: LaxSession;
  selectedSegmentIdx: number;
  onSelectSegment: (idx: number) => void;
}

function hsvToRgbTuple(hDeg: number, s: number, v: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * Closed-Eye Ganzfeld LED Diffuser Simulator (lazy-bundled strictly inside AVS Studio).
 * Simulates real closed-eyelid optics across Laxman's dual LED eyecups with warm dermal scatter,
 * HSV segment crossfade, and photosensitivity-safe soft diffuser modulation.
 */
export const AvsGoggleSimulator: React.FC<AvsGoggleSimulatorProps> = ({
  session,
  selectedSegmentIdx,
  onSelectSegment,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [simPlaying, setSimPlaying] = useState(false);
  const [simSpeed, setSimSpeed] = useState<1 | 4 | 12>(4);
  const [softDiffuser, setSoftDiffuser] = useState(true);
  const [simTimeSec, setSimTimeSec] = useState(0);

  const totalSec = Math.max(0.5, session.totalDurationDs / 10);
  const simTimeRef = useRef(0);
  const lastSegSyncRef = useRef(selectedSegmentIdx);

  // When user clicks a segment in the timeline/table while simulator is paused, snap simulator to it
  useEffect(() => {
    if (simPlaying) return;
    const seg = session.segments[selectedSegmentIdx];
    if (!seg) return;
    const startSec = seg.startDs / 10;
    simTimeRef.current = startSec;
    setSimTimeSec(startSec);
    lastSegSyncRef.current = selectedSegmentIdx;
  }, [selectedSegmentIdx, session.segments, simPlaying]);

  // Draw one closed-eyelid dual-LED diffuser frame
  const drawFrame = (tSec: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width * dpr));
    const h = Math.max(110, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const frame = evaluateLaxGoggleFrame(session, tSec, softDiffuser);
    const [r, g, b] = hsvToRgbTuple(frame.hueDeg, frame.saturation01, 1.0);
    // Warm sub-dermal closed-eyelid scatter blend (subtle organic amber/rose translucency)
    const eyeR = Math.min(255, Math.round(r * 0.88 + 38 * frame.brightness01));
    const eyeG = Math.min(255, Math.round(g * 0.85 + 14 * frame.brightness01));
    const eyeB = Math.min(255, Math.round(b * 0.86 + 10 * frame.brightness01));

    ctx.fillStyle = '#04060c';
    ctx.fillRect(0, 0, w, h);

    // Dual binocular closed-eyecup Ganzfeld optical diffusers
    const centers = [
      { x: w * 0.31, y: h * 0.5 },
      { x: w * 0.69, y: h * 0.5 },
    ];
    const radius = Math.min(w * 0.34, h * 0.82);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const c of centers) {
      // Wide outer closed-eyelid bloom halo
      const outer = ctx.createRadialGradient(c.x, c.y, radius * 0.04, c.x, c.y, radius * 1.15);
      outer.addColorStop(0, `rgba(${eyeR}, ${eyeG}, ${eyeB}, ${(0.72 * frame.brightness01).toFixed(3)})`);
      outer.addColorStop(0.42, `rgba(${eyeR}, ${eyeG}, ${eyeB}, ${(0.34 * frame.brightness01).toFixed(3)})`);
      outer.addColorStop(0.78, `rgba(${r}, ${g}, ${b}, ${(0.08 * frame.brightness01).toFixed(3)})`);
      outer.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = outer;
      ctx.fillRect(0, 0, w, h);

      // Soft inner LED diffuser core
      const inner = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, radius * 0.48);
      inner.addColorStop(0, `rgba(255, 252, 245, ${(0.28 * frame.brightness01).toFixed(3)})`);
      inner.addColorStop(0.55, `rgba(${eyeR}, ${eyeG}, ${eyeB}, ${(0.22 * frame.brightness01).toFixed(3)})`);
      inner.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = inner;
      ctx.beginPath();
      ctx.arc(c.x, c.y, radius * 0.48, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Subtle binocular visor vignette & nose-bridge shadow mask
    const bridgeGrad = ctx.createLinearGradient(w * 0.45, 0, w * 0.55, 0);
    bridgeGrad.addColorStop(0, 'rgba(4,6,12,0)');
    bridgeGrad.addColorStop(0.5, 'rgba(4,6,12,0.58)');
    bridgeGrad.addColorStop(1, 'rgba(4,6,12,0)');
    ctx.fillStyle = bridgeGrad;
    ctx.fillRect(w * 0.44, 0, w * 0.12, h);

    // Soft glass visor outline arcs
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = Math.max(1, dpr);
    for (const c of centers) {
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, radius * 0.68, radius * 0.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  };

  // Animation loop while playing, or instant single redraw when scrubbed/updated
  useEffect(() => {
    if (!simPlaying) {
      drawFrame(simTimeRef.current);
      return;
    }

    let rafId = 0;
    let lastMs = performance.now();
    let lastUiSyncMs = lastMs;

    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.1, (nowMs - lastMs) / 1000);
      lastMs = nowMs;

      let nextT = simTimeRef.current + dtSec * simSpeed;
      if (nextT >= totalSec) {
        nextT = 0;
      }
      simTimeRef.current = nextT;
      drawFrame(nextT);

      if (nowMs - lastUiSyncMs >= 100) {
        lastUiSyncMs = nowMs;
        setSimTimeSec(nextT);
        const frame = evaluateLaxGoggleFrame(session, nextT, softDiffuser);
        if (frame.segmentIndex !== lastSegSyncRef.current) {
          lastSegSyncRef.current = frame.segmentIndex;
          onSelectSegment(frame.segmentIndex);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [simPlaying, simSpeed, session, softDiffuser, totalSec, onSelectSegment]);

  const activeFrame = evaluateLaxGoggleFrame(session, simTimeSec, softDiffuser);

  return (
    <section className="studio-card rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Eye className="h-4 w-4 text-amber-400" />
          <h3 className="text-xs font-semibold tracking-wider text-amber-200 uppercase">
            Closed-Eye Ganzfeld LED Diffuser Simulator
          </h3>
          <span className="rounded-full bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
            Seg #{activeFrame.segmentIndex + 1} · {activeFrame.strobeHz.toFixed(1)} Hz ·{' '}
            {Math.round(activeFrame.intensity01 * 100)}% Int
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSimPlaying((v) => !v)}
            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-amber-400/20 px-3 py-1 text-xs font-semibold text-amber-100 ring-1 ring-amber-400/45 transition hover:bg-amber-400/30"
          >
            {simPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {simPlaying ? 'Pause Goggles' : 'Preview Goggles'}
          </button>

          <button
            type="button"
            onClick={() => {
              simTimeRef.current = 0;
              setSimTimeSec(0);
              onSelectSegment(0);
            }}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:text-white"
            title="Restart goggle preview at 0:00"
          >
            <RotateCcw className="h-3 w-3" />
          </button>

          <div className="inline-flex items-center rounded-full border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
            {([1, 4, 12] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setSimSpeed(spd)}
                className={`rounded-full px-2 py-0.5 font-mono transition ${
                  simSpeed === spd
                    ? 'bg-cyan-500/25 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {spd}×
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={softDiffuser}
            onClick={() => setSoftDiffuser((v) => !v)}
            title="Caps strobe contrast depth for comfortable open-eye screen preview"
            className={`inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              softDiffuser
                ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                : 'border-amber-400/40 bg-amber-500/10 text-amber-200'
            }`}
          >
            <ShieldCheck className="h-3 w-3" />
            {softDiffuser ? 'Soft Diffuser' : 'Full Contrast'}
          </button>
        </div>
      </div>

      <div className="mt-3 overflow-hidden rounded-xl border border-slate-800/90 bg-[#04060c]">
        <canvas
          ref={canvasRef}
          aria-label="Closed-eye Ganzfeld LED diffuser goggle preview"
          className="block h-[132px] w-full sm:h-[156px]"
        />
      </div>

      <div className="mt-2.5 flex items-center gap-3 text-[11px] text-slate-400">
        <span className="font-mono text-slate-300">{formatDeciseconds(Math.round(simTimeSec * 10))}</span>
        <input
          type="range"
          min={0}
          max={totalSec}
          step={0.5}
          value={simTimeSec}
          aria-label="Scrub AVS goggle simulator timeline"
          onChange={(e) => {
            const val = Number(e.target.value);
            simTimeRef.current = val;
            setSimTimeSec(val);
            const f = evaluateLaxGoggleFrame(session, val, softDiffuser);
            if (f.segmentIndex !== lastSegSyncRef.current) {
              lastSegSyncRef.current = f.segmentIndex;
              onSelectSegment(f.segmentIndex);
            }
          }}
          className="h-1.5 flex-1 cursor-pointer accent-amber-400"
        />
        <span className="font-mono text-slate-500">{formatDeciseconds(session.totalDurationDs)}</span>
      </div>
    </section>
  );
};

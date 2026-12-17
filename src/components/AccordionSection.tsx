import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export type AccordionAccent = 'amber' | 'cyan' | 'violet' | 'emerald';

interface AccordionSectionProps {
  id?: string;
  eyebrow: string;
  title: string;
  summary: string;
  subtitle?: string;
  accent: AccordionAccent;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  /** Optional persistent strip shown directly under the header even when collapsed (e.g., Movement 1–6 bar). */
  headerSubBar?: React.ReactNode;
  children: React.ReactNode;
}

const ACCENT_STYLES: Record<
  AccordionAccent,
  {
    rail: string;
    eyebrow: string;
    pill: string;
    iconBox: string;
  }
> = {
  amber: {
    rail: 'before:bg-gradient-to-b before:from-amber-400 before:to-amber-500/40',
    eyebrow: 'text-amber-300/90',
    pill: 'border-amber-400/30 bg-amber-500/12 text-amber-200',
    iconBox: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
  },
  cyan: {
    rail: 'before:bg-gradient-to-b before:from-cyan-400 before:to-sky-500/40',
    eyebrow: 'text-cyan-300/90',
    pill: 'border-cyan-400/30 bg-cyan-500/12 text-cyan-200',
    iconBox: 'border-cyan-400/30 bg-cyan-400/10 text-cyan-300',
  },
  violet: {
    rail: 'before:bg-gradient-to-b before:from-violet-400 before:to-fuchsia-500/40',
    eyebrow: 'text-violet-300/90',
    pill: 'border-violet-400/30 bg-violet-500/12 text-violet-200',
    iconBox: 'border-violet-400/30 bg-violet-400/10 text-violet-300',
  },
  emerald: {
    rail: 'before:bg-gradient-to-b before:from-emerald-400 before:to-teal-500/40',
    eyebrow: 'text-emerald-300/90',
    pill: 'border-emerald-400/30 bg-emerald-500/12 text-emerald-200',
    iconBox: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
  },
};

export const AccordionSection: React.FC<AccordionSectionProps> = ({
  id,
  eyebrow,
  title,
  summary,
  subtitle,
  accent,
  icon,
  open,
  onToggle,
  headerSubBar,
  children,
}) => {
  const styles = ACCENT_STYLES[accent];

  return (
    <section
      id={id}
      className={`studio-section-card relative overflow-hidden rounded-2xl before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-1 ${styles.rail}`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-[60px] w-full items-center justify-between gap-3 px-4 py-3.5 pl-5 text-left transition hover:bg-white/[0.025] sm:px-6 sm:py-4"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${styles.iconBox}`}
          >
            {icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className={`text-[10px] font-semibold tracking-[0.14em] uppercase ${styles.eyebrow}`}>
                {eyebrow}
              </span>
              <span
                className={`max-w-[240px] truncate rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium sm:max-w-[340px] ${styles.pill}`}
              >
                {summary}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
              <h3 className="text-sm font-semibold text-white sm:text-[15px]">{title}</h3>
              {subtitle && <span className="hidden text-xs text-slate-400 md:inline">{subtitle}</span>}
            </div>
          </div>
        </div>

        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-800 bg-slate-900/70 text-slate-400">
          {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </span>
      </button>

      {headerSubBar}

      {open && (
        <div className="border-t border-slate-800/80 px-4 py-4 pl-5 sm:px-6 sm:py-5">{children}</div>
      )}
    </section>
  );
};

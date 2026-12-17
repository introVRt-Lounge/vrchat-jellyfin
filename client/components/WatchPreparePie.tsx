import React from 'react';

export type PreparePieModel = {
  stage: string;
  percent: number;
  label: string;
  joinReady?: boolean;
  error?: string;
};

type Props = {
  prepare: PreparePieModel;
  title?: string;
};

const STAGES = [
  { id: 'queued', label: 'Queued' },
  { id: 'baking', label: 'Encoding' },
  { id: 'playable', label: 'Playable' },
  { id: 'ready', label: 'Ready' },
] as const;

function stageIndex(stage: string): number {
  const i = STAGES.findIndex((s) => s.id === stage);
  return i >= 0 ? i : stage === 'failed' ? -1 : 0;
}

/**
 * Full-bleed prepare overlay for the Watch Together video well.
 * Pie fill tracks bake stages from queued → ready.
 */
export default function WatchPreparePie({ prepare, title }: Props) {
  const pct = Math.max(0, Math.min(100, Number(prepare.percent) || 0));
  const r = 54;
  const c = 2 * Math.PI * r;
  const dash = (pct / 100) * c;
  const failed = prepare.stage === 'failed';
  const active = stageIndex(prepare.stage);

  return (
    <div
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 bg-zinc-950 px-6 text-center"
      role="status"
      aria-live="polite"
      aria-label={prepare.label}
    >
      <div className="relative h-40 w-40">
        <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90" aria-hidden>
          <circle
            cx="64"
            cy="64"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            className="text-zinc-800"
          />
          <circle
            cx="64"
            cy="64"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={`${dash} ${c - dash}`}
            className={failed ? 'text-red-500' : 'text-violet-400'}
            style={{ transition: 'stroke-dasharray 0.6s ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex rotate-0 flex-col items-center justify-center">
          <span className={`text-2xl font-semibold tabular-nums ${failed ? 'text-red-300' : 'text-white'}`}>
            {failed ? '!' : `${Math.round(pct)}%`}
          </span>
        </div>
      </div>

      {title ? (
        <p className="max-w-md truncate text-sm text-zinc-400">{title}</p>
      ) : null}

      <p className={`max-w-lg text-base font-medium ${failed ? 'text-red-300' : 'text-zinc-100'}`}>
        {prepare.label}
      </p>

      {!failed && (
        <ol className="flex flex-wrap items-center justify-center gap-2 text-xs">
          {STAGES.map((s, i) => {
            const done = active > i || prepare.stage === 'ready';
            const current = active === i;
            return (
              <li
                key={s.id}
                className={[
                  'rounded-full px-2.5 py-1',
                  done || current
                    ? 'bg-violet-500/20 text-violet-200'
                    : 'bg-zinc-800 text-zinc-500',
                  current ? 'ring-1 ring-violet-400/60' : '',
                ].join(' ')}
              >
                {s.label}
              </li>
            );
          })}
        </ol>
      )}

      {prepare.error && prepare.error !== prepare.label ? (
        <p className="max-w-lg text-sm text-red-400/90 break-words">{prepare.error}</p>
      ) : null}
    </div>
  );
}

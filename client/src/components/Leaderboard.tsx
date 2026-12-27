import { useState } from 'react';
import type { LeaderboardEntry } from '../types';

interface LeaderboardProps {
  entries: LeaderboardEntry[];
  cycleEntries?: LeaderboardEntry[];
  allTimeEntries: LeaderboardEntry[];
  currentUserId?: string;
  loading: boolean;
}

export function Leaderboard({
  entries,
  cycleEntries,
  allTimeEntries,
  currentUserId,
  loading,
}: LeaderboardProps) {
  // Default to persistent Match Total (retained cycles) so points earned on
  // Innings 2 Over 5 NEVER vanish 3 seconds later when the demo rolls to cycle + 1.
  const [scope, setScope] = useState<'match' | 'cycle'>('match');
  const matchRows = entries.length > 0 ? entries : allTimeEntries;
  const rows = scope === 'match' ? matchRows : (cycleEntries ?? []);

  return (
    <article
      aria-label="Prediction leaderboard"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-outline bg-white/15 p-3"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-outline-variant pb-1.5">
        <h2 className="font-headline text-[13px] font-semibold uppercase tracking-wider text-on-surface">
          Live Leaderboard
        </h2>
        <div className="flex items-center gap-0.5 rounded-full border border-outline bg-white/15 p-0.5 text-[10.5px]">
          <button
            type="button"
            onClick={() => setScope('match')}
            className={`rounded-full px-2 py-0.5 font-label font-medium transition-colors duration-150 ${
              scope === 'match'
                ? 'border border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container'
                : 'border border-transparent text-muted-meta hover:text-on-surface'
            }`}
          >
            Match Total
          </button>
          <button
            type="button"
            onClick={() => setScope('cycle')}
            className={`rounded-full px-2 py-0.5 font-label font-medium transition-colors duration-150 ${
              scope === 'cycle'
                ? 'border border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container'
                : 'border border-transparent text-muted-meta hover:text-on-surface'
            }`}
          >
            This Cycle
          </button>
        </div>
      </header>

      {loading ? (
        <div className="space-y-2 py-1">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-7 animate-pulse rounded bg-outline-variant/50" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-outline px-3 py-4 text-center font-body text-[12px] text-muted-meta">
          No scored predictions yet. Lock an over prediction to claim #1!
        </p>
      ) : (
        <ol className="hairline-scroll flex min-h-0 flex-1 flex-col divide-y divide-outline-variant/60 overflow-y-auto pr-0.5">
          {rows.slice(0, 10).map((entry, idx) => {
            const isMe = currentUserId && entry.userId === currentUserId;
            const rankStr = String(idx + 1).padStart(2, '0');
            return (
              <li
                key={entry.userId}
                data-testid={`leaderboard-row-${entry.userId}`}
                className={`flex items-center justify-between gap-2 py-1.5 ${
                  isMe ? 'rounded bg-vermilion-tint/50 px-1.5' : 'px-0.5'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`font-mono text-[12px] font-bold tabular-nums ${
                      idx === 0 ? 'text-vermilion-deep' : 'text-muted-meta'
                    }`}
                  >
                    {rankStr}
                  </span>
                  <span className="truncate font-body text-[12px] font-medium text-body-ink">
                    {entry.userName}
                  </span>
                  {isMe && (
                    <span className="rounded-full border border-sunset-vermilion/50 bg-vermilion-tint px-1.5 text-[9.5px] font-bold text-on-primary-container">
                      You
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="font-mono text-[11px] text-muted-meta tabular-nums">
                    {entry.correctCount} exact · {entry.totalPredictions} picks
                  </span>
                  <span className="font-mono text-[12px] font-bold text-on-surface tabular-nums">
                    {entry.totalPoints} pts
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </article>
  );
}

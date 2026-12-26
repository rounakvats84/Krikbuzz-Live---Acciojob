import { useState } from 'react';
import { Trophy } from 'lucide-react';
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
  // Default to persistent Match Total (entries / retained cycles) so points earned on
  // Innings 2 Over 5 NEVER vanish 3 seconds later when the demo rolls to cycle + 1.
  const [scope, setScope] = useState<'match' | 'cycle'>('match');
  const matchRows = entries.length > 0 ? entries : allTimeEntries;
  const rows = scope === 'match' ? matchRows : (cycleEntries ?? []);

  return (
    <section
      aria-label="Prediction leaderboard"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-white">
          <Trophy className="h-4 w-4 text-amber-400" />
          Leaderboard
        </h2>
        <div className="flex rounded-lg bg-slate-950 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setScope('match')}
            className={`rounded-md px-2 py-1 font-medium transition ${
              scope === 'match' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Match Total
          </button>
          <button
            type="button"
            onClick={() => setScope('cycle')}
            className={`rounded-md px-2 py-1 font-medium transition ${
              scope === 'cycle' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            This Cycle
          </button>
        </div>
      </div>

      {loading ? (
        <div className="mt-3 space-y-2">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-9 animate-pulse rounded-lg bg-slate-800/70" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-400">
          No scored predictions yet. Lock an over prediction to claim #1!
        </p>
      ) : (
        <ol className="mt-3 space-y-1.5">
          {rows.slice(0, 10).map((entry, idx) => {
            const isMe = currentUserId && entry.userId === currentUserId;
            return (
              <li
                key={entry.userId}
                data-testid={`leaderboard-row-${entry.userId}`}
                className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                  isMe
                    ? 'border-emerald-500/50 bg-emerald-500/10'
                    : 'border-slate-800/80 bg-slate-950/60'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-black ${
                      idx === 0
                        ? 'bg-amber-400 text-slate-950'
                        : idx === 1
                          ? 'bg-slate-300 text-slate-950'
                          : idx === 2
                            ? 'bg-amber-700 text-white'
                            : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="truncate">
                    <span className="font-semibold text-white">{entry.userName}</span>
                    {isMe && (
                      <span className="ml-1.5 rounded bg-emerald-500/20 px-1 py-0.5 text-[10px] text-emerald-300">
                        You
                      </span>
                    )}
                    <p className="text-[10px] text-slate-400">
                      {entry.correctCount} exact · {entry.nearCount} next-up ·{' '}
                      {entry.totalPredictions} picks
                    </p>
                  </div>
                </div>
                <span className="font-mono text-sm font-black text-emerald-300">
                  {entry.totalPoints} pts
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

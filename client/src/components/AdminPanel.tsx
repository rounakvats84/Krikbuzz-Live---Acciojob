import { useEffect, useState } from 'react';
import { Shield, Zap } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ExtrasType, MatchItem } from '../types';

interface AdminPanelProps {
  matches: MatchItem[];
  activeMatchId: string;
  isOffline?: boolean;
  onSelectMatch: (matchId: string) => void;
}

interface QuickAction {
  label: string;
  runs: number;
  extrasType?: ExtrasType | null;
  isWicket?: boolean;
  wicketType?: string;
  style: string;
}

const QUICK_DELIVERIES: QuickAction[] = [
  { label: 'Dot (0)', runs: 0, style: 'border-slate-700 bg-slate-800 text-slate-200' },
  { label: '1 Run', runs: 1, style: 'border-slate-700 bg-slate-800 text-slate-100' },
  { label: '2 Runs', runs: 2, style: 'border-slate-700 bg-slate-800 text-slate-100' },
  { label: 'FOUR (4)', runs: 4, style: 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200' },
  { label: 'SIX (6)', runs: 6, style: 'border-amber-500/60 bg-amber-500/20 text-amber-200' },
  {
    label: 'Wide (+1)',
    runs: 0,
    extrasType: 'wide',
    style: 'border-sky-500/60 bg-sky-500/20 text-sky-200',
  },
  {
    label: 'No-Ball (+1)',
    runs: 0,
    extrasType: 'no_ball',
    style: 'border-orange-500/60 bg-orange-500/20 text-orange-200',
  },
  {
    label: 'NB + 4',
    runs: 4,
    extrasType: 'no_ball',
    style: 'border-orange-500/60 bg-orange-500/20 text-orange-200',
  },
  {
    label: 'Wicket (Caught)',
    runs: 0,
    isWicket: true,
    wicketType: 'caught',
    style: 'border-rose-500/60 bg-rose-500/20 text-rose-200',
  },
  {
    label: 'Wicket (Bowled)',
    runs: 0,
    isWicket: true,
    wicketType: 'bowled',
    style: 'border-rose-500/60 bg-rose-500/20 text-rose-200',
  },
];

export function AdminPanel({
  matches,
  activeMatchId,
  isOffline = false,
  onSelectMatch,
}: AdminPanelProps) {
  const [targetMatchId, setTargetMatchId] = useState(activeMatchId);
  const [batter, setBatter] = useState('');
  const [bowler, setBowler] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setTargetMatchId(activeMatchId);
  }, [activeMatchId]);

  async function pushDelivery(action: QuickAction) {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await api.simulateDelivery(targetMatchId, {
        runs: action.runs,
        extrasType: action.extrasType ?? null,
        isWicket: Boolean(action.isWicket),
        wicketType: action.wicketType ?? null,
        ...(batter.trim() ? { batter: batter.trim() } : {}),
        ...(bowler.trim() ? { bowler: bowler.trim() } : {}),
      });
      setStatusMsg(
        `Simulated ${action.label} on "${targetMatchId}" → Seq #${res.ball.seq} (${res.match.runs}/${res.match.wickets} in ${res.match.oversDisplay} ov)`
      );
    } catch (err) {
      setStatusMsg(err instanceof ApiError ? `Error: ${err.message}` : 'Simulation failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Admin Match Simulation Panel"
      className="rounded-2xl border border-amber-500/40 bg-amber-950/20 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-bold text-amber-200">Admin Match Simulator</h2>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="admin-match-select" className="text-slate-400">
            Target match:
          </label>
          <select
            id="admin-match-select"
            name="adminTargetMatch"
            value={targetMatchId}
            disabled={isOffline}
            onChange={(e) => {
              setTargetMatchId(e.target.value);
              onSelectMatch(e.target.value);
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-white focus:border-amber-400 focus:outline-none disabled:opacity-60"
          >
            {matches.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} — {m.teamA} vs {m.teamB}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <input
          id="admin-batter-override"
          name="adminBatter"
          type="text"
          autoComplete="off"
          disabled={isOffline}
          value={batter}
          onChange={(e) => setBatter(e.target.value)}
          placeholder="Optional batter override (e.g. V. Kohli)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-60"
        />
        <input
          id="admin-bowler-override"
          name="adminBowler"
          type="text"
          autoComplete="off"
          disabled={isOffline}
          value={bowler}
          onChange={(e) => setBowler(e.target.value)}
          placeholder="Optional bowler override (e.g. M. Starc)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-60"
        />
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {QUICK_DELIVERIES.map((action) => (
          <button
            key={action.label}
            type="button"
            disabled={busy || isOffline}
            onClick={() => void pushDelivery(action)}
            className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 ${action.style}`}
          >
            <Zap className="h-3 w-3" />
            {action.label}
          </button>
        ))}
      </div>

      {isOffline && (
        <p className="mt-2.5 text-xs text-amber-300">
          Requires internet connection — Admin simulation is disabled while offline.
        </p>
      )}

      {statusMsg && (
        <p role="status" className="mt-2.5 text-xs text-amber-200/90">
          {statusMsg}
        </p>
      )}
    </section>
  );
}

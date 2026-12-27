import { useEffect, useState } from 'react';
import { Shield, X, Zap } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ExtrasType, MatchItem } from '../types';

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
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
  { label: 'Dot (0)', runs: 0, style: 'border-outline bg-white/25 text-on-surface hover:border-on-surface' },
  { label: '1 Run', runs: 1, style: 'border-outline bg-white/25 text-on-surface hover:border-on-surface' },
  { label: '2 Runs', runs: 2, style: 'border-outline bg-white/25 text-on-surface hover:border-on-surface' },
  { label: 'FOUR (4)', runs: 4, style: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container hover:bg-sunset-vermilion/20' },
  { label: 'SIX (6)', runs: 6, style: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container hover:bg-sunset-vermilion/20' },
  {
    label: 'Wide (+1)',
    runs: 0,
    extrasType: 'wide',
    style: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0] hover:bg-[#6D5BD0]/20',
  },
  {
    label: 'No-Ball (+1)',
    runs: 0,
    extrasType: 'no_ball',
    style: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0] hover:bg-[#6D5BD0]/20',
  },
  {
    label: 'NB + 4',
    runs: 4,
    extrasType: 'no_ball',
    style: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0] hover:bg-[#6D5BD0]/20',
  },
  {
    label: 'Wicket (Caught)',
    runs: 0,
    isWicket: true,
    wicketType: 'caught',
    style: 'border-wicket-crimson bg-error-container text-on-error-container hover:bg-wicket-crimson/20',
  },
  {
    label: 'Wicket (Bowled)',
    runs: 0,
    isWicket: true,
    wicketType: 'bowled',
    style: 'border-wicket-crimson bg-error-container text-on-error-container hover:bg-wicket-crimson/20',
  },
];

export function AdminPanel({
  open,
  onClose,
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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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
    <div
      className="fixed inset-0 z-50 flex justify-end bg-ink-charcoal/30"
      role="dialog"
      aria-modal="true"
      aria-label="Admin Match Simulation Drawer"
    >
      <div className="flex-1" onClick={onClose} aria-hidden="true" />
      <section className="silver-canvas flex h-full w-full max-w-md flex-col gap-4 border-l border-outline p-5 shadow-xl">
        <header className="flex items-center justify-between border-b border-outline-variant pb-3">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-vermilion-deep" strokeWidth={1.5} />
            <div>
              <h2 className="font-headline text-[15px] font-semibold text-on-surface">
                Admin Match Simulator
              </h2>
              <p className="font-mono text-[10.5px] text-muted-meta">
                POST /api/matches/:id/simulate · Single-writer lock
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close admin simulator drawer"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-outline bg-transparent text-on-surface hover:border-sunset-vermilion hover:text-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </header>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="admin-match-select" className="font-label text-[11.5px] font-medium text-muted-meta">
              Target match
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
              className="rounded-lg border border-outline bg-white/40 px-3 py-2 font-mono text-[12px] text-on-surface focus:border-sunset-vermilion focus:outline-none disabled:opacity-60"
            >
              {matches.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} — {m.teamA} vs {m.teamB}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="admin-batter-override" className="font-label text-[11px] text-muted-meta">
                Batter override
              </label>
              <input
                id="admin-batter-override"
                name="adminBatterOverride"
                type="text"
                autoComplete="off"
                value={batter}
                disabled={isOffline}
                onChange={(e) => setBatter(e.target.value)}
                placeholder="Optional (e.g. V. Kohli)"
                className="rounded-lg border border-outline bg-white/40 px-2.5 py-1.5 font-body text-[12px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none disabled:opacity-60"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="admin-bowler-override" className="font-label text-[11px] text-muted-meta">
                Bowler override
              </label>
              <input
                id="admin-bowler-override"
                name="adminBowlerOverride"
                type="text"
                autoComplete="off"
                value={bowler}
                disabled={isOffline}
                onChange={(e) => setBowler(e.target.value)}
                placeholder="Optional (e.g. J. Bumrah)"
                className="rounded-lg border border-outline bg-white/40 px-2.5 py-1.5 font-body text-[12px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          <div className="pt-1">
            <p className="mb-2 font-label text-[11.5px] font-medium text-muted-meta">
              Push delivery (commits to Neon + Redis Pub/Sub + Web Push):
            </p>
            <div className="grid grid-cols-2 gap-2">
              {QUICK_DELIVERIES.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  disabled={busy || isOffline}
                  onClick={() => void pushDelivery(action)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 font-mono text-[11.5px] font-bold transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-50 ${action.style}`}
                >
                  <Zap className="h-3 w-3" strokeWidth={1.5} />
                  {action.label}
                </button>
              ))}
            </div>
          </div>

          {isOffline && (
            <p className="rounded-lg border border-sunset-vermilion/40 bg-vermilion-tint px-3 py-2 font-body text-[11.5px] text-on-primary-container">
              Requires internet connection — Admin simulation is disabled while offline.
            </p>
          )}

          {statusMsg && (
            <p
              role="status"
              className="rounded-lg border border-outline bg-white/40 px-3 py-2 font-mono text-[11.5px] text-on-surface"
            >
              {statusMsg}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

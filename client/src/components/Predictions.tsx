import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Lock, Target } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AuthUser, MatchItem, PredictionBucket, PredictionItem } from '../types';

interface PredictionsProps {
  match: MatchItem | null;
  user: AuthUser | null;
  predictions: PredictionItem[];
  isOffline?: boolean;
  onPredictionCreated: (pred: PredictionItem) => void;
  onOpenAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; desc: string }> = [
  { value: '0-5', label: '0–5 Runs', desc: 'Tight over' },
  { value: '6-10', label: '6–10 Runs', desc: 'Balanced over' },
  { value: '11+', label: '11+ Runs', desc: 'Big over' },
];

export function Predictions({
  match,
  user,
  predictions,
  isOffline = false,
  onPredictionCreated,
  onOpenAuth,
}: PredictionsProps) {
  const [selectedOver, setSelectedOver] = useState<number>(2);
  const [submittingBucket, setSubmittingBucket] = useState<PredictionBucket | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Compute next unlocked over for the active innings
  const activeInnings = match?.status === 'innings_break' ? 2 : (match?.innings ?? 1);
  const firstOpenOver = !match
    ? 1
    : match.status === 'innings_break'
      ? 1
      : match.overStarted
        ? match.currentOver + 1
        : match.currentOver;

  useEffect(() => {
    if (!match) return;
    if (selectedOver < firstOpenOver || selectedOver > match.oversPerInnings) {
      setSelectedOver(Math.min(firstOpenOver, match.oversPerInnings));
    }
  }, [firstOpenOver, match, selectedOver]);

  const oversRange = match
    ? Array.from({ length: match.oversPerInnings }, (_, i) => i + 1)
    : [1, 2, 3, 4, 5];

  const isOverLocked = (overNum: number): boolean => {
    if (!match || match.status === 'completed') return true;
    if (match.status === 'innings_break') return false;
    if (overNum < match.currentOver) return true;
    if (overNum === match.currentOver && match.overStarted) return true;
    return false;
  };

  const existingForSelected = predictions.find(
    (p) => p.innings === activeInnings && p.over === selectedOver
  );

  async function handlePredict(bucket: PredictionBucket) {
    if (!match) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    setFeedback(null);
    setSubmittingBucket(bucket);
    try {
      const res = await api.submitPrediction(match.id, {
        over: selectedOver,
        bucket,
        innings: activeInnings,
      });
      onPredictionCreated(res.prediction);
      setFeedback({
        type: 'success',
        text: `Locked "${bucket}" for Innings ${activeInnings}, Over ${selectedOver}!`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not submit prediction',
      });
    } finally {
      setSubmittingBucket(null);
    }
  }

  const canPredictSelected =
    Boolean(match) &&
    match!.status !== 'completed' &&
    !isOverLocked(selectedOver) &&
    !existingForSelected;

  return (
    <section
      aria-label="Over predictions"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-white">
            <Target className="h-4 w-4 text-emerald-400" />
            Over Predictions
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Predict total runs in an upcoming over · Exact +10 · Next-Up +3
          </p>
        </div>
        {match && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
            Inn {activeInnings}
          </span>
        )}
      </div>

      {/* Over Selector Pills */}
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Select over to predict">
        {oversRange.map((ov) => {
          const locked = isOverLocked(ov);
          const predicted = predictions.find((p) => p.innings === activeInnings && p.over === ov);
          const isSelected = selectedOver === ov;

          return (
            <button
              key={ov}
              type="button"
              onClick={() => {
                setSelectedOver(ov);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                isSelected
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : locked
                    ? 'border-slate-800 bg-slate-950/60 text-slate-500'
                    : 'border-slate-700 bg-slate-800/60 text-slate-200 hover:border-slate-500'
              }`}
            >
              {locked && <Lock className="h-3 w-3" />}
              Over {ov}
              {predicted && (
                <span className="ml-0.5 rounded bg-emerald-500/25 px-1 text-[10px] text-emerald-300">
                  {predicted.bucket}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Status Notice */}
      <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        {isOffline ? (
          <p className="text-xs text-amber-300">
            Requires internet connection — Over Predictions reopen once you are back online.
          </p>
        ) : !user ? (
          <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
            <span>Sign in to lock predictions and climb the live leaderboard.</span>
            <button
              type="button"
              onClick={onOpenAuth}
              className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              Log In
            </button>
          </div>
        ) : match?.status === 'completed' ? (
          <p className="text-xs text-slate-400">
            Match completed. Predictions reopen as soon as the next match starts.
          </p>
        ) : isOverLocked(selectedOver) ? (
          <p className="flex items-center gap-1.5 text-xs text-amber-300">
            <Lock className="h-3.5 w-3.5" />
            Over {selectedOver} is locked (locks immediately on the first delivery, including wides &
            no-balls). Pick an upcoming over!
          </p>
        ) : existingForSelected ? (
          <p className="flex items-center gap-1.5 text-xs text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            You picked <strong>{existingForSelected.bucket}</strong> for Over {selectedOver} (
            {existingForSelected.status === 'scored'
              ? `+${existingForSelected.pointsAwarded} pts`
              : 'pending settlement'}
            ).
          </p>
        ) : (
          <div>
            <p className="text-xs font-medium text-slate-300">
              Pick run bucket for <strong className="text-white">Innings {activeInnings}, Over {selectedOver}</strong>:
            </p>
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {BUCKETS.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  disabled={!canPredictSelected || submittingBucket !== null}
                  onClick={() => void handlePredict(b.value)}
                  className="flex flex-col items-center rounded-xl border border-slate-700 bg-slate-900 px-2 py-2.5 text-center transition hover:border-emerald-400 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                >
                  <span className="text-sm font-bold text-white">{b.label}</span>
                  <span className="mt-0.5 text-[10px] text-slate-400">{b.desc}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {feedback && (
          <p
            role="status"
            className={`mt-2.5 text-xs font-medium ${
              feedback.type === 'success' ? 'text-emerald-300' : 'text-rose-300'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </div>

      {/* User's Current-Cycle Predictions */}
      {user && predictions.length > 0 && (
        <div className="mt-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Your Picks (Cycle #{match?.cycle ?? 1})
          </h3>
          <div className="mt-1.5 space-y-1.5">
            {predictions.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs"
              >
                <span className="text-slate-300">
                  Inn {p.innings} · Over {p.over} →{' '}
                  <strong className="text-white">{p.bucket}</strong>
                </span>
                {p.status === 'scored' ? (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      p.pointsAwarded === 10
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : p.pointsAwarded === 3
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    +{p.pointsAwarded} pts
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
                    <Clock className="h-3 w-3" />
                    Pending
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

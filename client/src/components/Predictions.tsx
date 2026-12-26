import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Lock, Sparkles, Target } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AuthUser, MatchItem, PredictionBucket, PredictionItem } from '../types';
import {
  buildPredictionSelectorTabs,
  formatPredictionTargetLabel,
  getNextPredictableTarget,
  isPredictionTargetOpen,
  isSameTarget,
  type PredictionTarget,
} from '../utils/predictionWindow';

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
  const [selectedTarget, setSelectedTarget] = useState<PredictionTarget | null>(null);
  const [submittingBucket, setSubmittingBucket] = useState<PredictionBucket | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Authoritative server-derived open target and tab list (NEVER relies on unscoped balls!)
  const nextOpenTarget = useMemo(
    () => (match ? getNextPredictableTarget(match) : null),
    [match]
  );

  const selectorTabs = useMemo(
    () => (match ? buildPredictionSelectorTabs(match) : []),
    [match]
  );

  // Clear stale confirmation/error banners cleanly when switching matches, innings, or cycles
  useEffect(() => {
    setFeedback(null);
  }, [match?.id, match?.cycle, match?.innings]);

  // Reset cleanly when switching matches
  useEffect(() => {
    if (!match) {
      setSelectedTarget(null);
      return;
    }
    setSelectedTarget(getNextPredictableTarget(match));
  }, [match?.id]);

  // Auto-advance whenever the match state updates and the currently selected target becomes
  // locked or belongs to a completed innings/cycle — NEVER stay stuck on locked Over 5!
  const matchStateKey = match
    ? `${match.id}:${match.cycle}:${match.innings}:${match.currentOver}:${match.overStarted}:${match.legalBallsInOver}:${match.status}`
    : '';

  useEffect(() => {
    if (!match || !nextOpenTarget) return;

    setSelectedTarget((prev) => {
      if (!prev) return nextOpenTarget;
      const prevOpen = isPredictionTargetOpen(match, prev).open;
      const inCurrentTabs = selectorTabs.some((t) => isSameTarget(t, prev));
      if (!prevOpen || !inCurrentTabs) {
        return nextOpenTarget;
      }
      // Refresh label in case Inn 2 · Over 1 transitioned from lookahead -> live innings_break
      const refreshed = selectorTabs.find((t) => isSameTarget(t, prev));
      return refreshed ?? prev;
    });
  }, [matchStateKey, match, nextOpenTarget, selectorTabs]);

  const effectiveTarget = selectedTarget ?? nextOpenTarget;

  const targetOpenCheck =
    match && effectiveTarget
      ? isPredictionTargetOpen(match, effectiveTarget)
      : { open: false, reason: 'Waiting for match data' };

  const existingForSelected = effectiveTarget
    ? predictions.find(
        (p) =>
          p.cycle === effectiveTarget.cycle &&
          p.innings === effectiveTarget.innings &&
          p.over === effectiveTarget.over
      )
    : undefined;

  async function handlePredict(bucket: PredictionBucket) {
    if (!match || !effectiveTarget) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    setFeedback(null);
    setSubmittingBucket(bucket);
    try {
      const res = await api.submitPrediction(match.id, {
        cycle: effectiveTarget.cycle,
        innings: effectiveTarget.innings,
        over: effectiveTarget.over,
        bucket,
      });
      onPredictionCreated(res.prediction);
      const label = formatPredictionTargetLabel(match, effectiveTarget);
      setFeedback({
        type: 'success',
        text: `Locked "${bucket}" for ${label}!`,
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
    Boolean(effectiveTarget) &&
    !isOffline &&
    targetOpenCheck.open &&
    !existingForSelected;

  const activeInnings = match?.status === 'innings_break' ? 2 : (match?.innings ?? 1);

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
        {match && nextOpenTarget && (
          <div className="flex flex-col items-end gap-1">
            <span
              data-testid="open-prediction-badge"
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300"
            >
              {nextOpenTarget.isLookahead && <Sparkles className="h-3 w-3" />}
              Open: {nextOpenTarget.label}
            </span>
            <span className="text-[10px] text-slate-500">
              Cycle #{match.cycle} · Inn {activeInnings}
            </span>
          </div>
        )}
      </div>

      {/* Over & Lookahead Target Selector Pills */}
      <div
        className="mt-3 flex flex-wrap gap-1.5"
        role="group"
        aria-label="Select over to predict"
      >
        {selectorTabs.map((tab) => {
          const tabOpen = match ? isPredictionTargetOpen(match, tab).open : false;
          const locked = !tabOpen;
          const predicted = predictions.find(
            (p) => p.cycle === tab.cycle && p.innings === tab.innings && p.over === tab.over
          );
          const isSelected = isSameTarget(effectiveTarget, tab);
          const tabKey = `${tab.cycle}-${tab.innings}-${tab.over}`;

          return (
            <button
              key={tabKey}
              type="button"
              data-testid={`pred-tab-${tab.cycle}-${tab.innings}-${tab.over}`}
              data-target-open={tabOpen ? 'true' : 'false'}
              onClick={() => {
                setSelectedTarget(tab);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                isSelected
                  ? tab.isLookahead
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                    : 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : locked
                    ? 'border-slate-800 bg-slate-950/60 text-slate-500 hover:border-slate-700'
                    : tab.isLookahead
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-200 hover:border-sky-400'
                      : 'border-slate-700 bg-slate-800/60 text-slate-200 hover:border-slate-500'
              }`}
            >
              {locked ? (
                <Lock className="h-3 w-3" />
              ) : tab.isLookahead ? (
                <Sparkles className="h-3 w-3 text-sky-300" />
              ) : null}
              {tab.label}
              {predicted && (
                <span
                  className={`ml-0.5 rounded px-1 text-[10px] ${
                    predicted.status === 'scored'
                      ? predicted.pointsAwarded === 10
                        ? 'bg-emerald-500/30 text-emerald-200'
                        : predicted.pointsAwarded === 3
                          ? 'bg-amber-500/30 text-amber-200'
                          : 'bg-slate-700 text-slate-300'
                      : 'bg-emerald-500/25 text-emerald-300'
                  }`}
                >
                  {predicted.bucket}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Status & Bucket Action Box */}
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
        ) : !effectiveTarget || !match ? (
          <p className="text-xs text-slate-400">Loading live over window...</p>
        ) : !targetOpenCheck.open ? (
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs text-amber-300">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>
                {effectiveTarget.label} is locked (locks on the first delivery, including wides &
                no-balls).
              </span>
            </p>
            {existingForSelected && (
              <p className="text-xs text-slate-300">
                Your pick: <strong className="text-white">{existingForSelected.bucket}</strong> ·{' '}
                {existingForSelected.status === 'scored' ? (
                  <strong className="text-emerald-300">
                    {existingForSelected.pointsAwarded === 10
                      ? 'Won +10'
                      : existingForSelected.pointsAwarded === 3
                        ? 'Close +3'
                        : '0 pts'}
                    {existingForSelected.actualRuns !== undefined
                      ? ` (${existingForSelected.actualRuns} runs)`
                      : ''}
                  </strong>
                ) : (
                  <span className="text-slate-400">Pending settlement</span>
                )}
              </p>
            )}
            {nextOpenTarget && !isSameTarget(effectiveTarget, nextOpenTarget) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedTarget(nextOpenTarget);
                  setFeedback(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
              >
                Jump to {nextOpenTarget.label} →
              </button>
            )}
          </div>
        ) : existingForSelected ? (
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>
                Locked <strong>{existingForSelected.bucket}</strong> for{' '}
                <strong>{effectiveTarget.label}</strong> (
                {existingForSelected.status === 'scored'
                  ? existingForSelected.pointsAwarded === 10
                    ? 'Won +10'
                    : existingForSelected.pointsAwarded === 3
                      ? 'Close +3'
                      : '0 pts'
                  : 'Pending'}
                ).
              </span>
            </p>
            {effectiveTarget.isLookahead && (
              <p className="text-[11px] text-sky-300/90">
                Pre-predicted ahead of time! Your pick stays active automatically once{' '}
                {effectiveTarget.cycle > match.cycle ? 'the next match' : 'Innings 2'} begins.
              </p>
            )}
          </div>
        ) : (
          <div>
            {effectiveTarget.isLookahead && (
              <p className="mb-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                <Sparkles className="mr-1 inline h-3 w-3 text-sky-300" />
                Final over is live — pre-predict{' '}
                <strong>{effectiveTarget.label}</strong> now before Ball 1 locks it!
              </p>
            )}
            <p className="text-xs font-medium text-slate-300">
              Pick run bucket for{' '}
              <strong className="text-white">
                {effectiveTarget.cycle > match.cycle
                  ? `Next Match (Cycle #${effectiveTarget.cycle}) · Inn 1, Over 1`
                  : `Innings ${effectiveTarget.innings}, Over ${effectiveTarget.over}`}
              </strong>
              :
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

      {/* User's Current & Pre-Submitted Next-Cycle Predictions */}
      {user && predictions.length > 0 && (
        <div className="mt-3">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Your Picks (Cycle #{match?.cycle ?? 1}
            {match && predictions.some((p) => p.cycle > match.cycle)
              ? ` + Next Match #${match.cycle + 1}`
              : ''}
            )
          </h3>
          <div className="mt-1.5 space-y-1.5">
            {predictions.map((p) => {
              const isNextCycle = Boolean(match && p.cycle > match.cycle);
              return (
                <div
                  key={p.id}
                  data-testid={`pred-row-${p.cycle}-${p.innings}-${p.over}`}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs"
                >
                  <span className="text-slate-300">
                    {isNextCycle ? (
                      <span className="mr-1 rounded bg-sky-500/20 px-1 py-0.5 text-[10px] font-semibold text-sky-300">
                        Next Match
                      </span>
                    ) : null}
                    Inn {p.innings} · Over {p.over} →{' '}
                    <strong className="text-white">{p.bucket}</strong>
                    {p.status === 'scored' && p.actualRuns !== undefined && (
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        ({p.actualRuns} runs)
                      </span>
                    )}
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
                      {p.pointsAwarded === 10
                        ? 'Won +10'
                        : p.pointsAwarded === 3
                          ? 'Close +3'
                          : '0 pts'}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
                      <Clock className="h-3 w-3" />
                      Pending
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

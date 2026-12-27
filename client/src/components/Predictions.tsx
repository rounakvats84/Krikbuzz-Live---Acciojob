import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Lock, Sparkles } from 'lucide-react';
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

const BUCKETS: Array<{ value: PredictionBucket; label: string }> = [
  { value: '0-5', label: '0–5' },
  { value: '6-10', label: '6–10' },
  { value: '11+', label: '11+' },
];

function compactTabLabel(tab: PredictionTarget): string {
  if (tab.label.startsWith('Next Match')) return `Next · Ov ${tab.over}`;
  if (tab.label.startsWith('Inn 2')) return `Inn 2 · Ov ${tab.over}`;
  return `Ov ${tab.over}`;
}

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

  // Auto-advance whenever match state updates and the currently selected target becomes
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

  const recentPicks = [...predictions].slice(-3).reverse();

  return (
    <article
      aria-label="Over predictions"
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-outline bg-white/15 p-3"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-headline text-[13px] font-semibold uppercase tracking-wider text-on-surface">
          Over Predictions
        </h2>
        {match && nextOpenTarget && (
          <span
            data-testid="open-prediction-badge"
            className="inline-flex items-center gap-1 rounded-full border border-sunset-vermilion/60 bg-vermilion-tint px-2 py-0.5 font-mono text-[11px] font-bold text-on-primary-container tabular-nums"
          >
            {nextOpenTarget.isLookahead && <Sparkles className="h-3 w-3 text-vermilion-deep" />}
            Open: {nextOpenTarget.label}
          </span>
        )}
      </header>

      {/* Slim Over-Selector Strip */}
      <div
        className="hairline-scroll flex items-center gap-1 overflow-x-auto pb-0.5"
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
              className={`inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-1.5 py-0.5 font-mono text-[11px] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion ${
                isSelected
                  ? 'border-sunset-vermilion bg-vermilion-tint font-bold text-on-primary-container'
                  : locked
                    ? 'border-outline-variant/80 bg-transparent text-muted-meta hover:border-outline'
                    : 'border-outline bg-white/25 text-on-surface hover:border-sunset-vermilion'
              }`}
            >
              {locked && <Lock className="h-2.5 w-2.5" strokeWidth={1.5} />}
              <span>{compactTabLabel(tab)}</span>
              {predicted && (
                <span className="rounded bg-sunset-vermilion/15 px-1 text-[9.5px] font-bold text-vermilion-deep">
                  {predicted.bucket}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Interactive Action Area */}
      {isOffline ? (
        <p className="rounded-[6px] border border-sunset-vermilion/40 bg-vermilion-tint/60 px-2.5 py-2 font-body text-[11.5px] text-on-primary-container">
          Requires internet connection — Over Predictions reopen once you are back online.
        </p>
      ) : !user ? (
        <div className="flex items-center justify-between gap-2 rounded-[6px] border border-outline-variant bg-white/15 px-2.5 py-2">
          <span className="font-body text-[11.5px] text-body-ink">
            Sign in to predict overs (+10 exact / +3 next-up).
          </span>
          <button
            type="button"
            onClick={onOpenAuth}
            className="shrink-0 rounded-full border border-sunset-vermilion bg-vermilion-tint px-3 py-1 font-label text-[11px] font-semibold text-on-primary-container transition hover:bg-sunset-vermilion/20"
          >
            Log In
          </button>
        </div>
      ) : !effectiveTarget || !match ? (
        <p className="font-body text-[11.5px] text-muted-meta">Loading live over window...</p>
      ) : !targetOpenCheck.open ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-outline-variant bg-white/15 px-2.5 py-2">
          <span className="inline-flex items-center gap-1 font-body text-[11.5px] text-muted-meta">
            <Lock className="h-3 w-3 shrink-0" />
            {effectiveTarget.label} is locked.
          </span>
          {nextOpenTarget && !isSameTarget(effectiveTarget, nextOpenTarget) && (
            <button
              type="button"
              onClick={() => {
                setSelectedTarget(nextOpenTarget);
                setFeedback(null);
              }}
              className="rounded-full border border-sunset-vermilion/60 bg-vermilion-tint px-2.5 py-0.5 font-mono text-[11px] font-bold text-on-primary-container hover:border-sunset-vermilion"
            >
              Jump to {nextOpenTarget.label} →
            </button>
          )}
        </div>
      ) : existingForSelected ? (
        <div className="flex flex-col gap-1 rounded-[6px] border border-success/40 bg-success-container/60 px-2.5 py-2">
          <p className="flex items-center gap-1.5 font-label text-[11.5px] font-medium text-on-success-container">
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
              )
            </span>
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-1 font-label text-[11px] text-muted-meta">
            <span>
              Pick runs for{' '}
              <strong className="text-on-surface">
                {effectiveTarget.cycle > match.cycle
                  ? `Next Match (Cycle #${effectiveTarget.cycle}) · Inn 1, Over 1`
                  : `Innings ${effectiveTarget.innings}, Over ${effectiveTarget.over}`}
              </strong>
            </span>
            <span className="font-mono text-[10px]">+10 exact · +3 next-up</span>
          </div>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Predict runs in over">
            {BUCKETS.map((b) => (
              <button
                key={b.value}
                type="button"
                disabled={!canPredictSelected || submittingBucket !== null}
                onClick={() => void handlePredict(b.value)}
                className="rounded-[6px] border border-outline bg-transparent py-2 font-mono text-[12px] font-bold text-on-surface transition-colors duration-150 hover:border-sunset-vermilion hover:bg-vermilion-tint hover:text-on-primary-container focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submittingBucket === b.value ? '...' : b.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {feedback && (
        <p
          role="status"
          className={`font-label text-[11px] font-medium ${
            feedback.type === 'success' ? 'text-success' : 'text-error'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* Compact Recent Picks Status Strip */}
      {user && recentPicks.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-outline-variant pt-1.5">
          {recentPicks.map((p) => {
            const isNextCycle = Boolean(match && p.cycle > match.cycle);
            const prefix = isNextCycle ? 'Next · Ov 1' : `Inn ${p.innings} · Ov ${p.over}`;
            return (
              <span
                key={p.id}
                data-testid={`pred-row-${p.cycle}-${p.innings}-${p.over}`}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-label text-[11px] ${
                  p.status === 'scored'
                    ? p.pointsAwarded === 10
                      ? 'border-success bg-success-container text-on-success-container'
                      : p.pointsAwarded === 3
                        ? 'border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container'
                        : 'border-outline bg-transparent text-muted-meta'
                    : 'border-outline bg-white/25 text-body-ink'
                }`}
              >
                {p.status === 'pending' && <Clock className="h-2.5 w-2.5 text-muted-meta" />}
                <span>
                  {prefix} · <strong>{p.bucket}</strong>
                  {p.status === 'scored' && p.actualRuns !== undefined
                    ? ` (${p.actualRuns}r)`
                    : ''}
                </span>
                <span className="font-mono text-[10px] font-bold">
                  [
                  {p.status === 'scored'
                    ? p.pointsAwarded === 10
                      ? 'Won +10'
                      : p.pointsAwarded === 3
                        ? 'Close +3'
                        : '0 pts'
                    : 'Pending'}
                  ]
                </span>
              </span>
            );
          })}
        </div>
      )}
    </article>
  );
}

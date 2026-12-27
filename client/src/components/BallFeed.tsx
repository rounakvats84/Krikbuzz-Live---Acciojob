import { useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import type { BallItem, MatchItem } from '../types';
import { formatBallCitationLabel, formatBallCode } from '../utils/ballLabel';

interface BallFeedProps {
  balls: BallItem[];
  match: MatchItem | null;
  highlightedSeq: number | null;
  loading: boolean;
  onCitationClick?: (seq: number) => void;
  showMobileRecap?: boolean;
}

function getOutcomePill(ball: BallItem): { text: string; classes: string; codeAccent: string } {
  if (ball.isWicket) {
    return {
      text: 'W',
      classes: 'border-wicket-crimson bg-error-container text-on-error-container font-bold',
      codeAccent: 'text-on-error-container font-bold',
    };
  }
  if (ball.extrasType === 'wide') {
    return {
      text: `${ball.extrasRuns}w`,
      classes: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0] font-bold',
      codeAccent: 'text-muted-meta',
    };
  }
  if (ball.extrasType === 'no_ball') {
    return {
      text: ball.runsOffBat > 0 ? `nb+${ball.runsOffBat}` : 'nb',
      classes: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0] font-bold',
      codeAccent: 'text-muted-meta',
    };
  }
  if (ball.extrasType === 'bye') {
    return {
      text: `${ball.extrasRuns}b`,
      classes: 'border-calm-slate bg-transparent text-body-ink',
      codeAccent: 'text-muted-meta',
    };
  }
  if (ball.extrasType === 'leg_bye') {
    return {
      text: `${ball.extrasRuns}lb`,
      classes: 'border-calm-slate bg-transparent text-body-ink',
      codeAccent: 'text-muted-meta',
    };
  }
  if (ball.runsOffBat === 6) {
    return {
      text: '6',
      classes: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container font-bold',
      codeAccent: 'text-on-surface',
    };
  }
  if (ball.runsOffBat === 4) {
    return {
      text: '4',
      classes: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container font-bold',
      codeAccent: 'text-on-surface',
    };
  }
  if (ball.totalRuns === 0) {
    return {
      text: '•',
      classes: 'border-calm-slate bg-transparent text-body-ink',
      codeAccent: 'text-on-surface',
    };
  }
  return {
    text: String(ball.totalRuns),
    classes: 'border-calm-slate bg-transparent text-body-ink',
    codeAccent: 'text-on-surface',
  };
}

function formatRowOverTag(ball: BallItem): string {
  const code = formatBallCode(ball);
  if (ball.isWicket) return `${code} (W)`;
  if (!ball.isLegal && ball.extrasType === 'wide') return `${code} (WD)`;
  if (!ball.isLegal && ball.extrasType === 'no_ball') return `${code} (NB)`;
  return code;
}

export function BallFeed({
  balls,
  match,
  highlightedSeq,
  loading,
  onCitationClick,
  showMobileRecap = false,
}: BallFeedProps) {
  useEffect(() => {
    if (highlightedSeq === null) return;
    const el = document.getElementById(`ball-seq-${highlightedSeq}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedSeq]);

  const currentInningsBalls = match
    ? balls.filter((b) => b.innings === match.innings)
    : balls;

  const latestBall = currentInningsBalls[currentInningsBalls.length - 1];
  const activeOverNum = latestBall ? latestBall.over : 1;
  const activeOverBalls = currentInningsBalls.filter((b) => b.over === activeOverNum);
  const activeOverRuns = activeOverBalls.reduce((sum, b) => sum + b.totalRuns, 0);

  const reversed = [...balls].reverse();

  const mobileRecapSummary = match?.innings2Summary ?? match?.innings1Summary ?? null;
  const mobileRecapHighlights =
    (match?.innings2Summary ? match.innings2Highlights : match?.innings1Highlights) ?? [];

  return (
    <article
      aria-label="Ball-by-ball commentary feed"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-outline bg-white/15 p-3.5"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant pb-2">
        <h2 className="font-headline text-[13px] font-semibold uppercase tracking-wider text-on-surface">
          Live Ball Feed
        </h2>
        <span className="font-mono text-[11px] text-muted-meta tabular-nums">
          {match ? `Inn ${match.innings}` : 'Live'} · Over {activeOverNum} ({activeOverRuns} runs) ·{' '}
          {balls.length} balls
        </span>
      </header>

      {/* Mobile G2 Innings AI Recap Strip inside Feed tab */}
      {showMobileRecap && mobileRecapSummary && (
        <div className="shrink-0 rounded-lg border border-sunset-vermilion/40 bg-white/20 p-2.5">
          <div className="flex items-center gap-1.5 font-headline text-[12px] font-semibold text-on-surface">
            <Sparkles className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
            Innings AI Recap (3 Highlights)
          </div>
          <p className="mt-1 font-body text-[11.5px] leading-snug text-body-ink">
            {mobileRecapSummary}
          </p>
          {mobileRecapHighlights.length > 0 && (
            <div className="mt-2 flex flex-col gap-1.5 border-t border-outline-variant/60 pt-1.5">
              {mobileRecapHighlights.slice(0, 3).map((h, idx) => (
                <div key={`${h.seq}-${idx}`} className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-headline text-[11px] font-semibold text-on-surface">
                      {h.title}:{' '}
                    </span>
                    <span className="font-body text-[11px] text-body-ink">{h.detail}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCitationClick?.(h.seq)}
                    className="shrink-0 rounded-full border border-sunset-vermilion/60 bg-vermilion-tint px-1.5 py-0.5 font-mono text-[10px] text-on-primary-container"
                  >
                    {h.ballLabel}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="hairline-scroll flex min-h-0 flex-1 flex-col divide-y divide-outline-variant/70 overflow-y-auto pr-1">
        {loading ? (
          <div className="space-y-2.5 py-2">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-12 animate-pulse rounded-lg bg-outline-variant/50" />
            ))}
          </div>
        ) : reversed.length === 0 ? (
          <div className="py-10 text-center font-body text-[12px] text-muted-meta">
            Waiting for the first ball of the match...
          </div>
        ) : (
          reversed.map((ball) => {
            const pill = getOutcomePill(ball);
            const isHighlighted = highlightedSeq === ball.seq;
            return (
              <div
                key={ball.seq}
                id={`ball-seq-${ball.seq}`}
                className={`flex items-start gap-2.5 py-2 transition-colors duration-150 ${
                  isHighlighted
                    ? 'ball-citation-highlight rounded-md border-l-2 border-sunset-vermilion bg-vermilion-tint/80 px-2'
                    : 'px-0.5 hover:bg-white/20'
                }`}
              >
                <div className="flex w-[62px] shrink-0 flex-col">
                  <span
                    title={formatBallCitationLabel(ball)}
                    className={`font-mono text-[12px] leading-[16px] tabular-nums ${pill.codeAccent}`}
                  >
                    {formatRowOverTag(ball)}
                  </span>
                  <span className="font-mono text-[10px] text-muted-slate tabular-nums">
                    #{ball.seq}
                  </span>
                </div>

                <span
                  className={`inline-flex h-6 min-w-[28px] shrink-0 items-center justify-center rounded-full border px-1.5 font-mono text-[11px] tabular-nums ${pill.classes}`}
                >
                  {pill.text}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-label text-[11.5px] font-medium text-muted-meta">
                      Inn {ball.innings} · {ball.bowler} to {ball.batter}
                    </span>
                    <span className="font-mono text-[11px] text-muted-meta tabular-nums">
                      {ball.scoreAfter.runs}/{ball.scoreAfter.wickets} ({ball.scoreAfter.oversDisplay})
                    </span>
                  </div>
                  <p className="mt-0.5 font-body text-[12px] leading-[17px] text-body-ink">
                    {ball.commentary ? (
                      ball.commentary
                    ) : (
                      <span className="inline-flex items-center gap-1 italic text-muted-slate">
                        <Sparkles className="h-3 w-3 animate-pulse text-sunset-vermilion" />
                        Generating commentary...
                      </span>
                    )}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </article>
  );
}

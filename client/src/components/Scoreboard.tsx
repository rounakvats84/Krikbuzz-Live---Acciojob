import { useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { BallItem, ConnectionStatus, InningsHighlight, MatchItem } from '../types';
import { formatBallCode } from '../utils/ballLabel';
import { BatterClip } from './BatterClip';

interface ScoreboardProps {
  match: MatchItem | null;
  balls?: BallItem[];
  latestBall: BallItem | null;
  connectionStatus: ConnectionStatus;
  loading: boolean;
  variant?: 'desktop' | 'mobile';
  onCitationClick?: (seq: number) => void;
}

function getShortTeamCode(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0]!.slice(0, 3).toUpperCase();
  if (words[0]!.toUpperCase() === 'INDIA') return 'IND';
  if (words[0]!.toUpperCase() === 'AUSTRALIA') return 'AUS';
  if (words[0]!.toUpperCase() === 'BENGALURU') return 'BLR';
  if (words[0]!.toUpperCase() === 'KOLKATA') return 'KKR';
  if (words[0]!.toUpperCase() === 'MUMBAI') return 'MUM';
  if (words[0]!.toUpperCase() === 'CHENNAI') return 'CSK';
  if (words[0]!.toUpperCase() === 'DELHI') return 'DEL';
  if (words[0]!.toUpperCase() === 'HYDERABAD') return 'HYD';
  return words
    .map((w) => w[0])
    .join('')
    .slice(0, 3)
    .toUpperCase();
}

function getLatestDeliveryPill(ball: BallItem | null): {
  text: string;
  classes: string;
} {
  if (!ball) {
    return {
      text: 'Awaiting ball',
      classes: 'border-outline bg-transparent text-muted-meta',
    };
  }
  const code = formatBallCode(ball);
  if (ball.isWicket) {
    return {
      text: `Ov ${code} · W`,
      classes: 'border-wicket-crimson bg-error-container text-on-error-container',
    };
  }
  if (ball.extrasType === 'wide') {
    return {
      text: `Ov ${code} · WD`,
      classes: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0]',
    };
  }
  if (ball.extrasType === 'no_ball') {
    return {
      text: `Ov ${code} · NB`,
      classes: 'border-extra-violet bg-[#6D5BD0]/10 text-[#4C3AB0]',
    };
  }
  if (ball.runsOffBat === 6) {
    return {
      text: `Ov ${code} · SIX`,
      classes: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container',
    };
  }
  if (ball.runsOffBat === 4) {
    return {
      text: `Ov ${code} · FOUR`,
      classes: 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container',
    };
  }
  if (ball.totalRuns === 0) {
    return {
      text: `Ov ${code} · DOT`,
      classes: 'border-calm-slate bg-transparent text-body-ink',
    };
  }
  return {
    text: `Ov ${code} · ${ball.totalRuns} ${ball.totalRuns === 1 ? 'RUN' : 'RUNS'}`,
    classes: 'border-calm-slate bg-transparent text-body-ink',
  };
}

export function Scoreboard({
  match,
  balls = [],
  latestBall,
  loading,
  variant = 'desktop',
  onCitationClick,
}: ScoreboardProps) {
  const [recapExpanded, setRecapExpanded] = useState(true);
  const [recapInningsPref, setRecapInningsPref] = useState<1 | 2 | null>(null);

  // Compute live striker & active bowler stats from current innings balls
  const liveStats = useMemo(() => {
    if (!match || !latestBall) {
      return { battersLine: null, bowlerLine: null };
    }
    const innBalls = balls.filter(
      (b) => b.cycle === match.cycle && b.innings === match.innings
    );
    if (innBalls.length === 0) {
      return {
        battersLine: latestBall.batter,
        bowlerLine: latestBall.bowler,
      };
    }

    const batterMap = new Map<string, { runs: number; balls: number; out: boolean }>();
    for (const b of innBalls) {
      const cur = batterMap.get(b.batter) ?? { runs: 0, balls: 0, out: false };
      cur.runs += b.runsOffBat;
      if (b.extrasType !== 'wide') cur.balls += 1;
      if (b.isWicket) cur.out = true;
      batterMap.set(b.batter, cur);
    }

    const activeBatters: Array<{ name: string; runs: number; balls: number; isStriker: boolean }> =
      [];
    const notOutEntries = [...batterMap.entries()].filter(([, s]) => !s.out);
    for (const [name, s] of notOutEntries.slice(-2)) {
      activeBatters.push({
        name,
        runs: s.runs,
        balls: s.balls,
        isStriker: name === latestBall.batter,
      });
    }
    if (activeBatters.length === 0) {
      const last = batterMap.get(latestBall.batter);
      if (last) {
        activeBatters.push({
          name: latestBall.batter,
          runs: last.runs,
          balls: last.balls,
          isStriker: true,
        });
      }
    }

    const battersLine = activeBatters
      .map((b) => `${b.name} ${b.runs}${b.isStriker ? '*' : ''} (${b.balls})`)
      .join(' · ');

    // Active bowler spell figures
    let bwLegal = 0;
    let bwRuns = 0;
    let bwWkts = 0;
    for (const b of innBalls) {
      if (b.bowler !== latestBall.bowler) continue;
      if (b.isLegal) bwLegal += 1;
      if (b.extrasType !== 'bye' && b.extrasType !== 'leg_bye') {
        bwRuns += b.totalRuns;
      }
      if (b.isWicket && b.wicketType !== 'run_out') bwWkts += 1;
    }
    const bwOvers = `${Math.floor(bwLegal / 6)}.${bwLegal % 6}`;
    const bowlerLine = `${latestBall.bowler} ${bwOvers}-${bwRuns}-${bwWkts}`;

    return { battersLine, bowlerLine };
  }, [balls, latestBall, match]);

  if (loading || !match) {
    return (
      <section
        aria-label="Live scoreboard loading"
        className="vermilion-hero-frame animate-pulse rounded-xl bg-white/15 p-3.5"
      >
        <div className="h-4 w-48 rounded bg-outline-variant/60" />
        <div className="mt-3 flex items-center justify-between gap-4">
          <div className="h-11 w-36 rounded bg-outline-variant/60" />
          <div className="h-20 w-36 rounded bg-outline-variant/50" />
        </div>
      </section>
    );
  }

  const completedBalls = Math.max(0, match.currentOver - 1) * 6 + match.legalBallsInOver;
  const totalInningsBalls = match.oversPerInnings * 6;
  const ballsRemaining = Math.max(0, totalInningsBalls - completedBalls);
  const crr = completedBalls > 0 ? ((match.runs / completedBalls) * 6).toFixed(2) : '0.00';
  const runsNeeded =
    match.innings === 2 && match.target !== null
      ? Math.max(0, match.target - match.runs)
      : null;
  const pill = getLatestDeliveryPill(latestBall);

  const hasInn1Recap = Boolean(match.innings1Summary);
  const hasInn2Recap = Boolean(match.innings2Summary);
  const activeRecapInnings: 1 | 2 | null =
    recapInningsPref === 1 && hasInn1Recap
      ? 1
      : recapInningsPref === 2 && hasInn2Recap
        ? 2
        : hasInn2Recap
          ? 2
          : hasInn1Recap
            ? 1
            : null;
  const activeRecapSummary =
    activeRecapInnings === 2 ? match.innings2Summary : match.innings1Summary;
  const activeRecapHighlights: InningsHighlight[] =
    (activeRecapInnings === 2 ? match.innings2Highlights : match.innings1Highlights) ?? [];

  const cleanMatchHeading = `${match.teamA} vs ${match.teamB}`;

  // MOBILE COMPACT STICKY HERO (390×844)
  if (variant === 'mobile') {
    return (
      <article
        aria-label="Live match scoreboard"
        aria-live="polite"
        className="vermilion-hero-frame flex flex-col gap-1.5 rounded-xl bg-white/15 p-2.5"
      >
        <div className="grid grid-cols-[1fr_108px] items-center gap-2.5">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-1.5 truncate font-label text-[11px] font-medium text-on-surface-variant">
              <span>
                {getShortTeamCode(match.teamA)} vs {getShortTeamCode(match.teamB)} · Inn{' '}
                {match.innings}
              </span>
              {match.status === 'innings_break' && (
                <span className="rounded-full border border-sunset-vermilion/60 bg-vermilion-tint px-1.5 text-[10px] text-on-primary-container">
                  BREAK
                </span>
              )}
              {match.status === 'completed' && (
                <span className="rounded-full border border-success bg-success-container px-1.5 text-[10px] text-on-success-container">
                  FINAL
                </span>
              )}
            </div>

            <div className="flex items-baseline gap-2">
              <span className="font-display text-[32px] font-bold leading-[34px] tracking-[-1px] text-on-surface tabular-nums">
                {match.runs}/{match.wickets}
              </span>
              <span className="font-mono text-[12px] font-bold text-on-surface tabular-nums">
                {match.oversDisplay}/{match.oversPerInnings}.0
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                CRR {crr}
                {match.target !== null ? ` · T ${match.target}` : ''}
              </span>
              <span
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${pill.classes}`}
              >
                {pill.text}
              </span>
            </div>
          </div>

          <BatterClip compact />
        </div>

        {match.status === 'innings_break' && (
          <p role="status" className="border-t border-outline-variant pt-1 font-label text-[11px] text-vermilion-deep">
            Innings Break · {match.teamB} needs{' '}
            <strong>{match.target ?? match.runs + 1}</strong> to win
          </p>
        )}
        {match.status === 'completed' && (
          <p role="status" className="border-t border-outline-variant pt-1 font-label text-[11px] text-success">
            Match Completed · Next match starting shortly...
          </p>
        )}
      </article>
    );
  }

  // DESKTOP EDITORIAL HERO FRAME (1440×900)
  return (
    <article
      aria-label="Live match scoreboard"
      aria-live="polite"
      className="vermilion-hero-frame flex shrink-0 flex-col gap-2.5 rounded-xl bg-white/15 p-3.5"
    >
      <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-[1fr_236px]">
        {/* Hero Score & Batter/Bowler Line */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate font-headline text-[21px] font-semibold leading-[26px] tracking-[-0.4px] text-on-surface">
                {cleanMatchHeading}
              </h1>
              <span className="shrink-0 font-mono text-[11px] text-muted-meta tabular-nums">
                Inn {match.innings} · Cycle #{match.cycle} · Seq #{match.lastSeq}
              </span>
            </div>

            <span
              role="status"
              className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${pill.classes}`}
            >
              {pill.text}
            </span>
          </div>

          <div className="flex flex-wrap items-baseline gap-4">
            <span className="font-display text-[44px] font-bold leading-[48px] tracking-[-1.5px] text-on-surface tabular-nums">
              {match.runs}/{match.wickets}
            </span>
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="font-mono text-[14px] font-bold text-on-surface tabular-nums">
                {match.oversDisplay} / {match.oversPerInnings}.0 ov
              </span>
              <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                CRR {crr}
                {match.target !== null ? ` · Target ${match.target}` : ''}
                {match.innings === 2 && runsNeeded !== null && match.status === 'live'
                  ? ` · Need ${runsNeeded} off ${ballsRemaining}b`
                  : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-outline-variant pt-1.5">
            <div className="flex items-center gap-1.5">
              <span className="font-label text-[11px] font-medium text-on-surface-variant">
                Bat:
              </span>
              <span className="font-mono text-[12px] text-on-surface tabular-nums">
                {liveStats.battersLine ?? `${match.innings === 1 ? match.teamA : match.teamB}`}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-label text-[11px] font-medium text-on-surface-variant">
                Bowl:
              </span>
              <span className="font-mono text-[12px] text-on-surface tabular-nums">
                {liveStats.bowlerLine ?? `${match.innings === 1 ? match.teamB : match.teamA}`}
              </span>
            </div>
          </div>
        </div>

        {/* 16:9 Looping 3.0s Cover-Drive Batter Clip */}
        <BatterClip />
      </div>

      {/* Compact Innings Break / Match Completed Strip */}
      {match.status === 'innings_break' && (
        <div
          role="status"
          className="border-t border-sunset-vermilion/30 pt-1.5 font-label text-[12px] font-medium text-vermilion-deep"
        >
          INNINGS BREAK · {match.teamB} needs{' '}
          <strong className="font-mono">{match.target ?? match.runs + 1}</strong> to win · Innings 2
          starting shortly
        </div>
      )}

      {match.status === 'completed' && (
        <div
          role="status"
          className="border-t border-success/35 pt-1.5 font-label text-[12px] font-medium text-success"
        >
          MATCH COMPLETED ·{' '}
          {match.target !== null && match.runs >= match.target
            ? `${match.teamB} chased down ${match.target}!`
            : match.target !== null && match.runs === match.target - 1
              ? 'Match Tied!'
              : `${match.teamA} defended ${match.target ? match.target - 1 : match.runs}!`}{' '}
          Next match starting shortly...
        </div>
      )}

      {/* Refined 3-Column G2 Innings AI Recap Strip */}
      {activeRecapSummary && (
        <div className="border-t border-outline-variant pt-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={recapExpanded}
              onClick={() => setRecapExpanded((v) => !v)}
              className="flex items-center gap-1.5 text-left transition-colors duration-150 hover:text-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion"
            >
              <Sparkles className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
              <span className="font-headline text-[12px] font-semibold text-on-surface">
                Innings {activeRecapInnings} AI Recap (3 Highlights)
              </span>
            </button>

            <div className="flex items-center gap-2">
              {hasInn1Recap && hasInn2Recap && (
                <div className="flex items-center gap-1 rounded-full border border-outline p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setRecapInningsPref(1)}
                    className={`rounded-full px-2 py-0.5 font-mono transition ${
                      activeRecapInnings === 1
                        ? 'bg-vermilion-tint text-on-primary-container'
                        : 'text-muted-meta hover:text-on-surface'
                    }`}
                  >
                    Inn 1
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecapInningsPref(2)}
                    className={`rounded-full px-2 py-0.5 font-mono transition ${
                      activeRecapInnings === 2
                        ? 'bg-vermilion-tint text-on-primary-container'
                        : 'text-muted-meta hover:text-on-surface'
                    }`}
                  >
                    Inn 2
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setRecapExpanded((v) => !v)}
                className="font-mono text-[11px] text-muted-meta hover:text-vermilion-deep"
              >
                {recapExpanded ? 'Hide' : 'Expand'}
              </button>
            </div>
          </div>

          {recapExpanded && (
            <div className="mt-1.5 space-y-1.5 border-t border-outline-variant/60 pt-1.5">
              <p className="line-clamp-1 font-body text-[11.5px] text-body-ink">
                {activeRecapSummary}
              </p>
              {activeRecapHighlights.length > 0 && (
                <ol
                  aria-label={`Innings ${activeRecapInnings} top 3 highlights`}
                  className="grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-0 md:divide-x md:divide-outline-variant"
                >
                  {activeRecapHighlights.slice(0, 3).map((h, idx) => (
                    <li
                      key={`${h.seq}-${idx}`}
                      className={`flex flex-col gap-0.5 ${
                        idx === 0
                          ? 'md:pr-3'
                          : idx === 1
                            ? 'md:px-3'
                            : 'md:pl-3'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-headline text-[12px] font-semibold text-on-surface">
                          {h.title}
                        </span>
                        <button
                          type="button"
                          onClick={() => onCitationClick?.(h.seq)}
                          className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[10px] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion ${
                            idx === 0
                              ? 'border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container hover:border-sunset-vermilion'
                              : 'border-outline bg-transparent text-muted-meta hover:border-sunset-vermilion hover:text-vermilion-deep'
                          }`}
                        >
                          {h.ballLabel}
                        </button>
                      </div>
                      <p className="line-clamp-2 font-body text-[11px] leading-[15px] text-body-ink">
                        {h.detail}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

import { Activity, Radio, Sparkles, Wifi, WifiOff } from 'lucide-react';
import type { BallItem, ConnectionStatus, MatchItem } from '../types';
import { formatBallCitationLabel } from '../utils/ballLabel';

interface ScoreboardProps {
  match: MatchItem | null;
  latestBall: BallItem | null;
  connectionStatus: ConnectionStatus;
  loading: boolean;
  onCitationClick?: (seq: number) => void;
}

function getOutcomeBadge(ball: BallItem | null): {
  label: string;
  subtext: string;
  classes: string;
} {
  if (!ball) {
    return {
      label: '•',
      subtext: 'READY',
      classes: 'border-slate-700 bg-slate-800/90 text-slate-300',
    };
  }
  if (ball.isWicket) {
    return {
      label: 'W',
      subtext: (ball.wicketType ?? 'OUT').replace('_', ' ').toUpperCase(),
      classes: 'border-rose-500/70 bg-rose-600/25 text-rose-300 shadow-rose-500/20',
    };
  }
  if (ball.extrasType === 'wide') {
    return {
      label: 'WD',
      subtext: `+${ball.extrasRuns} EXTRA`,
      classes: 'border-sky-500/60 bg-sky-500/20 text-sky-300',
    };
  }
  if (ball.extrasType === 'no_ball') {
    return {
      label: 'NB',
      subtext: `+${ball.totalRuns} RUNS`,
      classes: 'border-orange-500/60 bg-orange-500/20 text-orange-300',
    };
  }
  if (ball.runsOffBat === 6) {
    return {
      label: '6',
      subtext: 'MAXIMUM!',
      classes: 'border-amber-400/80 bg-amber-500/25 text-amber-300 shadow-amber-500/20',
    };
  }
  if (ball.runsOffBat === 4) {
    return {
      label: '4',
      subtext: 'BOUNDARY',
      classes: 'border-emerald-400/80 bg-emerald-500/25 text-emerald-300 shadow-emerald-500/20',
    };
  }
  if (ball.totalRuns === 0) {
    return {
      label: '•',
      subtext: 'DOT BALL',
      classes: 'border-slate-700 bg-slate-800/90 text-slate-300',
    };
  }
  return {
    label: String(ball.totalRuns),
    subtext: ball.totalRuns === 1 ? 'SINGLE' : `${ball.totalRuns} RUNS`,
    classes: 'border-indigo-500/60 bg-indigo-500/20 text-indigo-200',
  };
}

export function Scoreboard({
  match,
  latestBall,
  connectionStatus,
  loading,
  onCitationClick,
}: ScoreboardProps) {
  if (loading || !match) {
    return (
      <section
        aria-label="Live scoreboard loading"
        className="animate-pulse rounded-2xl border border-slate-800 bg-slate-900/90 p-5"
      >
        <div className="h-4 w-48 rounded bg-slate-800" />
        <div className="mt-4 flex items-center justify-between">
          <div className="h-12 w-40 rounded bg-slate-800" />
          <div className="h-16 w-28 rounded-xl bg-slate-800" />
        </div>
        <div className="mt-4 h-3 w-72 rounded bg-slate-800" />
      </section>
    );
  }

  const battingTeam = match.innings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = match.innings === 1 ? match.teamB : match.teamA;
  const completedBalls = Math.max(0, match.currentOver - 1) * 6 + match.legalBallsInOver;
  const totalInningsBalls = match.oversPerInnings * 6;
  const ballsRemaining = Math.max(0, totalInningsBalls - completedBalls);
  const crr = completedBalls > 0 ? ((match.runs / completedBalls) * 6).toFixed(2) : '0.00';
  const runsNeeded =
    match.innings === 2 && match.target !== null
      ? Math.max(0, match.target - match.runs)
      : null;
  const rrr =
    runsNeeded !== null && ballsRemaining > 0
      ? ((runsNeeded / ballsRemaining) * 6).toFixed(2)
      : null;

  const badge = getOutcomeBadge(latestBall);

  return (
    <section
      aria-label="Live match scoreboard"
      aria-live="polite"
      className="overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/35 shadow-xl"
    >
      {/* Top Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/50 px-4 py-2.5 sm:px-5">
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
            <Radio className="h-3 w-3 animate-pulse" />
            {match.status === 'live'
              ? 'LIVE'
              : match.status === 'innings_break'
                ? 'INNINGS BREAK'
                : 'COMPLETED'}
          </span>
          <span className="font-medium text-slate-200">{match.title}</span>
          <span className="hidden text-slate-500 sm:inline">
            · Cycle #{match.cycle} · Seq #{match.lastSeq}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-xs">
          {connectionStatus === 'live' ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-300">
              <Wifi className="h-3 w-3" />
              Live Stream
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 font-medium text-amber-300">
              <WifiOff className="h-3 w-3 animate-pulse" />
              {connectionStatus === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}
            </span>
          )}
        </div>
      </div>

      {/* Main Scoreboard Body */}
      <div className="grid gap-4 p-4 sm:grid-cols-[1fr_auto] sm:items-center sm:p-5">
        <div>
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Innings {match.innings} · Batting
            </span>
            <span className="text-xs text-slate-400">vs {bowlingTeam}</span>
          </div>

          <h1 className="mt-1 text-xl font-bold tracking-tight text-white sm:text-2xl">
            {battingTeam}
          </h1>

          <div className="mt-2 flex flex-wrap items-baseline gap-3">
            <span className="text-4xl font-black tabular-nums tracking-tight text-white sm:text-5xl">
              {match.runs}/{match.wickets}
            </span>
            <span className="text-base font-semibold tabular-nums text-slate-300 sm:text-lg">
              ({match.oversDisplay} / {match.oversPerInnings}.0 ov)
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
            <span className="inline-flex items-center gap-1">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              CRR: <strong className="font-semibold text-white">{crr}</strong>
            </span>

            {match.target !== null && (
              <>
                <span>
                  Target: <strong className="font-semibold text-amber-300">{match.target}</strong>
                </span>
                {match.innings === 2 && runsNeeded !== null && match.status === 'live' && (
                  <span>
                    Need <strong className="font-semibold text-white">{runsNeeded}</strong> off{' '}
                    <strong className="font-semibold text-white">{ballsRemaining}</strong> balls
                    {rrr ? ` (RRR ${rrr})` : ''}
                  </span>
                )}
              </>
            )}
          </div>

          {latestBall && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>
                Striker: <strong className="text-slate-200">{latestBall.batter}</strong>
              </span>
              <span>·</span>
              <span>
                Bowler: <strong className="text-slate-200">{latestBall.bowler}</strong>
              </span>
            </div>
          )}
        </div>

        {/* Reserved Visual Header Slot (Iteration 2: 3s looping batter clip placeholder) */}
        <div
          data-slot="batter-clip-placeholder"
          aria-label="Latest delivery outcome visual"
          className="flex flex-col items-center justify-center rounded-2xl border border-slate-700/70 bg-slate-950/75 px-5 py-4 sm:min-w-[148px]"
        >
          <div
            className={`flex h-16 w-16 items-center justify-center rounded-2xl border-2 text-3xl font-black shadow-lg transition-all duration-300 ${badge.classes}`}
          >
            {badge.label}
          </div>
          <span className="mt-2 text-[11px] font-bold tracking-widest text-slate-300">
            {badge.subtext}
          </span>
          <span className="mt-0.5 text-[10px] text-slate-500">
            {latestBall ? formatBallCitationLabel(latestBall) : 'Awaiting ball'}
          </span>
        </div>
      </div>

      {/* Scenario C: Status Banners for Innings Break & Match Completed */}
      {match.status === 'innings_break' && (
        <div
          role="status"
          className="border-t border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200 sm:px-5"
        >
          Innings Break · {match.teamB} needs{' '}
          <strong className="text-white">{match.target ?? match.runs + 1}</strong> to win · Innings 2
          starting shortly!
        </div>
      )}

      {match.status === 'completed' && (
        <div
          role="status"
          className="border-t border-emerald-500/30 bg-emerald-500/15 px-4 py-2.5 text-xs font-medium text-emerald-200 sm:px-5"
        >
          Match Completed ·{' '}
          {match.target !== null && match.runs >= match.target
            ? `${match.teamB} chased down ${match.target}!`
            : match.target !== null && match.runs === match.target - 1
              ? 'Match Tied!'
              : `${match.teamA} defended ${match.target ? match.target - 1 : match.runs}!`}{' '}
          Next match starting shortly...
        </div>
      )}

      {/* G2 Auto Innings Summaries + 3 Grounded Highlights */}
      {(match.innings1Summary || match.innings2Summary) && (
        <div className="space-y-3 border-t border-slate-800/80 bg-slate-950/60 px-4 py-3.5 sm:px-5">
          {match.innings1Summary && (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-3">
              <div className="flex items-start gap-2 text-xs text-slate-200">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <div>
                  <span className="font-semibold text-emerald-300">Innings 1 AI Recap: </span>
                  {match.innings1Summary}
                </div>
              </div>
              {match.innings1Highlights && match.innings1Highlights.length > 0 && (
                <ol
                  aria-label="Innings 1 top 3 highlights"
                  className="mt-2.5 grid gap-2 sm:grid-cols-3"
                >
                  {match.innings1Highlights.slice(0, 3).map((h, idx) => (
                    <li
                      key={`${h.seq}-${idx}`}
                      className="flex flex-col justify-between rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 text-[11px]"
                    >
                      <div>
                        <span className="font-bold text-emerald-300">
                          {idx + 1}. {h.title}
                        </span>
                        <p className="mt-1 leading-snug text-slate-300">{h.detail}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onCitationClick?.(h.seq)}
                        className="mt-2 self-start rounded-md border border-emerald-400/50 bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                      >
                        {h.ballLabel}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {match.innings2Summary && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-950/20 p-3">
              <div className="flex items-start gap-2 text-xs text-slate-200">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <div>
                  <span className="font-semibold text-amber-300">Innings 2 AI Recap: </span>
                  {match.innings2Summary}
                </div>
              </div>
              {match.innings2Highlights && match.innings2Highlights.length > 0 && (
                <ol
                  aria-label="Innings 2 top 3 highlights"
                  className="mt-2.5 grid gap-2 sm:grid-cols-3"
                >
                  {match.innings2Highlights.slice(0, 3).map((h, idx) => (
                    <li
                      key={`${h.seq}-${idx}`}
                      className="flex flex-col justify-between rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 text-[11px]"
                    >
                      <div>
                        <span className="font-bold text-amber-300">
                          {idx + 1}. {h.title}
                        </span>
                        <p className="mt-1 leading-snug text-slate-300">{h.detail}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onCitationClick?.(h.seq)}
                        className="mt-2 self-start rounded-md border border-amber-400/50 bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 transition hover:bg-amber-500/20 focus:outline-none focus:ring-2 focus:ring-amber-400"
                      >
                        {h.ballLabel}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

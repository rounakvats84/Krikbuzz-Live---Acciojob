import { useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import type { BallItem, MatchItem } from '../types';
import { formatBallCitationLabel, formatBallCode } from '../utils/ballLabel';

interface BallFeedProps {
  balls: BallItem[];
  match: MatchItem | null;
  highlightedSeq: number | null;
  loading: boolean;
}

function chipLabel(ball: BallItem): { text: string; style: string } {
  if (ball.isWicket) return { text: 'W', style: 'bg-rose-600 text-white border-rose-400' };
  if (ball.extrasType === 'wide')
    return {
      text: ball.extrasRuns > 1 ? `${ball.extrasRuns}wd` : 'WD',
      style: 'bg-sky-600/30 text-sky-200 border-sky-500/60',
    };
  if (ball.extrasType === 'no_ball')
    return {
      text: ball.runsOffBat > 0 ? `NB+${ball.runsOffBat}` : 'NB',
      style: 'bg-orange-600/30 text-orange-200 border-orange-500/60',
    };
  if (ball.extrasType === 'bye')
    return { text: `${ball.extrasRuns}b`, style: 'bg-slate-700 text-slate-200 border-slate-500' };
  if (ball.extrasType === 'leg_bye')
    return { text: `${ball.extrasRuns}lb`, style: 'bg-slate-700 text-slate-200 border-slate-500' };
  if (ball.runsOffBat === 6)
    return { text: '6', style: 'bg-amber-500 text-slate-950 font-black border-amber-300' };
  if (ball.runsOffBat === 4)
    return { text: '4', style: 'bg-emerald-500 text-slate-950 font-black border-emerald-300' };
  if (ball.totalRuns === 0)
    return { text: '•', style: 'bg-slate-800 text-slate-400 border-slate-700' };
  return { text: String(ball.totalRuns), style: 'bg-slate-800 text-slate-100 border-slate-600' };
}

export function BallFeed({ balls, match, highlightedSeq, loading }: BallFeedProps) {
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

  // Group recent over balls for quick visual over summary strip
  const latestBall = currentInningsBalls[currentInningsBalls.length - 1];
  const activeOverNum = latestBall ? latestBall.over : 1;
  const activeOverBalls = currentInningsBalls.filter((b) => b.over === activeOverNum);
  const activeOverRuns = activeOverBalls.reduce((sum, b) => sum + b.totalRuns, 0);

  const reversed = [...balls].reverse();

  return (
    <section
      aria-label="Ball-by-ball commentary feed"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-white">Ball-by-Ball Commentary</h2>
          <p className="text-[11px] text-slate-400">
            Live deliveries with async grounded AI commentary
          </p>
        </div>

        {activeOverBalls.length > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-400">
              Over {activeOverNum} ({activeOverRuns} runs):
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {activeOverBalls.map((b) => {
                const chip = chipLabel(b);
                return (
                  <span
                    key={b.seq}
                    title={formatBallCitationLabel(b)}
                    className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full border px-1.5 text-[11px] font-bold ${chip.style}`}
                  >
                    {chip.text}
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="max-h-[440px] divide-y divide-slate-800/70 overflow-y-auto">
        {loading ? (
          <div className="space-y-3 p-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-slate-800/70" />
            ))}
          </div>
        ) : reversed.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            Waiting for the first ball of the match...
          </div>
        ) : (
          reversed.map((ball) => {
            const chip = chipLabel(ball);
            const isHighlighted = highlightedSeq === ball.seq;
            return (
              <article
                key={ball.seq}
                id={`ball-seq-${ball.seq}`}
                className={`flex items-start gap-3 px-4 py-3 transition ${
                  isHighlighted
                    ? 'ball-citation-highlight border-l-4 border-emerald-400 bg-emerald-500/15'
                    : 'hover:bg-slate-800/40'
                }`}
              >
                <div className="flex flex-col items-center gap-1 pt-0.5">
                  <span
                    className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-1.5 text-xs font-extrabold ${chip.style}`}
                  >
                    {chip.text}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">#{ball.seq}</span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex flex-wrap items-center gap-1.5 font-semibold text-slate-200">
                      <span>Inn {ball.innings}</span>
                      <span>·</span>
                      <span className="font-mono font-bold text-emerald-300">
                        {formatBallCode(ball)}
                      </span>
                      {!ball.isLegal && ball.extrasType === 'wide' && (
                        <span className="rounded bg-sky-500/20 px-1 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                          WD
                        </span>
                      )}
                      {!ball.isLegal && ball.extrasType === 'no_ball' && (
                        <span className="rounded bg-orange-500/20 px-1 py-0.5 font-mono text-[10px] font-bold text-orange-300">
                          NB
                        </span>
                      )}
                      <span className="font-normal text-slate-400">
                        ({ball.bowler} to {ball.batter})
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {ball.scoreAfter.runs}/{ball.scoreAfter.wickets} ({ball.scoreAfter.oversDisplay})
                    </span>
                  </div>

                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    {ball.commentary ? (
                      ball.commentary
                    ) : (
                      <span className="inline-flex items-center gap-1 text-slate-500 italic">
                        <Sparkles className="h-3 w-3 animate-pulse" />
                        Generating commentary...
                      </span>
                    )}
                  </p>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}

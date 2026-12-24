import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Search, Sparkles } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AskMatchResult } from '../types';

interface AskMatchProps {
  matchId: string;
  onCitationClick: (seq: number) => void;
}

const SAMPLE_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer so far?',
  'How many boundaries have been hit?',
  'Who will win this match?',
];

export function AskMatch({ matchId, onCitationClick }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AskMatchResult | null>(null);

  async function submitQuestion(qText: string) {
    const trimmed = qText.trim();
    if (!trimmed || loading) return;

    setLoading(true);
    setError(null);
    try {
      const res = await api.askMatch(matchId, trimmed);
      setResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to query match analyst');
    } finally {
      setLoading(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitQuestion(question);
  }

  return (
    <section
      aria-label="Ask the Match AI Analyst"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-white">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            Ask the Match
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            4-stage verified match analyst · Click any citation chip to jump to that ball
          </p>
        </div>
        {result && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
            as of #{result.asOfSeq}
          </span>
        )}
      </div>

      {/* Quick Prompt Chips */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {SAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => {
              setQuestion(q);
              void submitQuestion(q);
            }}
            className="rounded-full border border-slate-700/80 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-200 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <form onSubmit={handleFormSubmit} className="mt-3 flex gap-2">
        <input
          type="text"
          aria-label="Ask a factual question about the current match"
          maxLength={300}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about score, batters, overs, wickets..."
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
        />
        <button
          type="submit"
          disabled={loading || question.trim().length < 2}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Search className="h-3.5 w-3.5" />
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      {result && (
        <div
          className={`mt-3 rounded-xl border p-3 ${
            result.status === 'answered'
              ? 'border-emerald-500/30 bg-emerald-500/10'
              : 'border-amber-500/35 bg-amber-500/10'
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
            {result.status === 'answered' ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-300">Verified Match Answer</span>
              </>
            ) : (
              <>
                <AlertCircle className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-amber-300">Insufficient Match Evidence</span>
              </>
            )}
          </div>

          <p className="mt-1.5 text-xs leading-relaxed text-slate-100">{result.answer}</p>

          {result.citations.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                Citations:
              </span>
              {result.citations.map((cite) => (
                <button
                  key={cite.seq}
                  type="button"
                  title={cite.summary}
                  onClick={() => onCitationClick(cite.seq)}
                  className="rounded-md border border-emerald-400/50 bg-slate-950/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                >
                  {cite.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

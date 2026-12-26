import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Mic,
  MicOff,
  Search,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AskMatchResult } from '../types';

interface AskMatchProps {
  matchId: string;
  isOffline?: boolean;
  onCitationClick: (seq: number) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const SAMPLE_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer so far?',
  'How many boundaries have been hit?',
  'Who will win this match?',
];

export function AskMatch({ matchId, isOffline = false, onCitationClick }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AskMatchResult | null>(null);

  // Bonus 3: Voice input & Speech Synthesis readback state
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [readAloud, setReadAloud] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const speechSynthesisSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const stopSpeaking = useCallback(() => {
    if (speechSynthesisSupported) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, [speechSynthesisSupported]);

  const speakText = useCallback(
    (text: string) => {
      if (!speechSynthesisSupported || !text.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = navigator.language || 'en-IN';
        utterance.rate = 1.02;
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => setSpeaking(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        setSpeaking(false);
      }
    },
    [speechSynthesisSupported]
  );

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      stopSpeaking();
    };
  }, [stopSpeaking]);

  const submitQuestion = useCallback(
    async (qText: string, options: { fromVoice?: boolean } = {}) => {
      const trimmed = qText.trim();
      if (!trimmed || loading || isOffline) return;

      setLoading(true);
      setError(null);
      try {
        const res = await api.askMatch(matchId, trimmed);
        setResult(res);
        if ((options.fromVoice || readAloud) && res.answer) {
          speakText(res.answer);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to query match analyst');
      } finally {
        setLoading(false);
      }
    },
    [isOffline, loading, matchId, readAloud, speakText]
  );

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitQuestion(question);
  }

  function handleMicToggle() {
    setVoiceNote(null);

    if (isOffline) {
      setVoiceNote('Voice Ask requires an internet connection.');
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceNote(
        'Voice input is not supported in this browser. You can still type your question below.'
      );
      return;
    }

    stopSpeaking();

    try {
      const recognition = new Ctor();
      recognition.lang = navigator.language || 'en-IN';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognitionRef.current = recognition;

      let latestTranscript = '';

      recognition.onstart = () => {
        setListening(true);
        setVoiceNote(null);
      };

      recognition.onresult = (event) => {
        let combined = '';
        let hasFinal = false;
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          if (res?.[0]?.transcript) {
            combined += res[0].transcript;
          }
          if (res?.isFinal) {
            hasFinal = true;
          }
        }
        latestTranscript = combined.trim();
        setQuestion(latestTranscript);

        if (hasFinal && latestTranscript.length >= 2) {
          setListening(false);
          void submitQuestion(latestTranscript, { fromVoice: true });
        }
      };

      recognition.onerror = (event) => {
        setListening(false);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setVoiceNote('Microphone permission denied — allow mic access or type your question.');
        } else if (event.error === 'no-speech') {
          setVoiceNote('No speech detected. Tap the microphone and try again.');
        } else {
          setVoiceNote(`Voice recognition unavailable (${event.error}). Type your question instead.`);
        }
      };

      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };

      recognition.start();
    } catch {
      setListening(false);
      setVoiceNote('Could not start voice recognition. Please type your question below.');
    }
  }

  return (
    <section
      aria-label="Ask the Match AI Analyst"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-white">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            Ask the Match
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            4-stage verified match analyst · Voice or text · Click any citation chip to jump
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {speechSynthesisSupported && (
            <>
              <button
                type="button"
                onClick={() => {
                  const next = !readAloud;
                  setReadAloud(next);
                  if (!next) stopSpeaking();
                }}
                aria-pressed={readAloud}
                aria-label="Read answer aloud"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  readAloud
                    ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-700 bg-slate-950/70 text-slate-400 hover:text-slate-200'
                }`}
              >
                {readAloud ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                Read aloud
              </button>
              {speaking && (
                <button
                  type="button"
                  onClick={stopSpeaking}
                  aria-label="Stop speaking"
                  className="inline-flex items-center gap-1 rounded-full border border-rose-500/60 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  Stop
                </button>
              )}
            </>
          )}
          {result && (
            <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
              as of #{result.asOfSeq}
            </span>
          )}
        </div>
      </div>

      {/* Quick Prompt Chips */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {SAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading || isOffline}
            onClick={() => {
              setQuestion(q);
              void submitQuestion(q);
            }}
            className="rounded-full border border-slate-700/80 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <form onSubmit={handleFormSubmit} className="mt-3 flex gap-2">
        <input
          id="ask-match-question"
          name="askMatchQuestion"
          type="text"
          autoComplete="off"
          aria-label="Ask a factual question about the current match"
          maxLength={300}
          value={question}
          disabled={isOffline}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={
            isOffline
              ? 'Requires internet connection...'
              : listening
                ? 'Listening... speak your match question'
                : 'Ask about score, batters, overs, wickets...'
          }
          className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60"
        />

        <button
          type="button"
          disabled={loading || isOffline}
          onClick={handleMicToggle}
          aria-label={listening ? 'Stop voice listening' : 'Ask by voice'}
          aria-pressed={listening}
          title={listening ? 'Stop listening' : 'Ask by voice'}
          className={`inline-flex items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 ${
            listening
              ? 'animate-pulse border-rose-400 bg-rose-600 text-white shadow-lg shadow-rose-500/30'
              : 'border-slate-700 bg-slate-800/90 text-slate-200 hover:border-emerald-500/60 hover:text-emerald-200'
          }`}
        >
          {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
        </button>

        <button
          type="submit"
          disabled={loading || isOffline || question.trim().length < 2}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Search className="h-3.5 w-3.5" />
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>

      {isOffline && (
        <p className="mt-2 text-[11px] text-amber-300/90">
          Requires internet connection — Ask the Match resumes automatically once back online.
        </p>
      )}

      {listening && (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-rose-300">
          <span className="h-2 w-2 animate-ping rounded-full bg-rose-400" />
          Listening... speak your match question
        </p>
      )}

      {voiceNote && (
        <p role="status" className="mt-2 text-[11px] text-amber-300">
          {voiceNote}
        </p>
      )}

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
          <div className="flex items-center justify-between gap-2">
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
            {speechSynthesisSupported && (
              <button
                type="button"
                onClick={() => (speaking ? stopSpeaking() : speakText(result.answer))}
                aria-label={speaking ? 'Stop reading answer' : 'Speak verified answer'}
                className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-300 hover:text-white"
              >
                {speaking ? <Square className="h-2.5 w-2.5" /> : <Volume2 className="h-3 w-3" />}
                {speaking ? 'Stop' : 'Speak'}
              </button>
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

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  Mic,
  MicOff,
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

const QUICK_PROMPTS: Array<{ label: string; query: string }> = [
  { label: 'Score now?', query: 'What is the current score, wickets, and overs right now?' },
  { label: 'Top scorer?', query: 'Who is the top scorer so far?' },
  { label: 'Last wicket?', query: 'Have any wickets fallen yet? Who got out on the last wicket?' },
];

export function AskMatch({ matchId, isOffline = false, onCitationClick }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AskMatchResult | null>(null);
  const [latencySec, setLatencySec] = useState<string | null>(null);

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
      const t0 = performance.now();
      try {
        const res = await api.askMatch(matchId, trimmed);
        setResult(res);
        setLatencySec(`${((performance.now() - t0) / 1000).toFixed(1)}s`);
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
        'Voice input is not supported in this browser. You can still type your question.'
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
      setVoiceNote('Could not start voice recognition. Please type your question.');
    }
  }

  return (
    <article
      aria-label="Ask the Match AI Analyst"
      className="flex min-h-0 flex-col gap-2 overflow-hidden rounded-xl border border-outline bg-white/15 p-3.5 lg:h-[43%]"
    >
      <header className="flex shrink-0 items-center justify-between gap-2">
        <h2 className="font-headline text-[13px] font-semibold uppercase tracking-wider text-on-surface">
          Ask the Match
        </h2>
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
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-label text-[11px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion ${
                  readAloud
                    ? 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
                    : 'border-outline bg-transparent text-muted-meta hover:border-sunset-vermilion hover:text-on-surface'
                }`}
              >
                {readAloud ? (
                  <Volume2 className="h-3 w-3" strokeWidth={1.5} />
                ) : (
                  <VolumeX className="h-3 w-3" strokeWidth={1.5} />
                )}
                <span>Read aloud</span>
              </button>
              {speaking && (
                <button
                  type="button"
                  onClick={stopSpeaking}
                  aria-label="Stop speaking"
                  className="inline-flex items-center gap-1 rounded-full border border-wicket-crimson bg-error-container px-2 py-0.5 font-label text-[11px] font-semibold text-on-error-container"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  Stop
                </button>
              )}
            </>
          )}
        </div>
      </header>

      <form onSubmit={handleFormSubmit} className="flex shrink-0 flex-col gap-1.5">
        <div className="flex items-center gap-1 rounded-full border border-outline bg-white/25 py-1 pl-3 pr-1 focus-within:border-sunset-vermilion">
          <label htmlFor="ask-match-question" className="sr-only">
            Ask a factual question about the current match
          </label>
          <input
            id="ask-match-question"
            name="askMatchQuestion"
            type="text"
            autoComplete="off"
            maxLength={300}
            value={question}
            disabled={isOffline}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              isOffline
                ? 'Requires internet connection...'
                : listening
                  ? 'Listening... speak your match question'
                  : 'Ask about wickets, strike rates, or turning points...'
            }
            className="min-w-0 flex-1 border-0 bg-transparent p-0 font-body text-[12px] text-on-surface placeholder:text-muted-meta focus:outline-none focus:ring-0 disabled:opacity-60"
          />

          <button
            type="button"
            disabled={loading || isOffline}
            onClick={handleMicToggle}
            aria-label={listening ? 'Stop voice listening' : 'Ask by voice'}
            aria-pressed={listening}
            title={listening ? 'Stop listening' : 'Ask by voice'}
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-50 ${
              listening
                ? 'animate-pulse border-wicket-crimson bg-wicket-crimson text-white'
                : 'border-outline bg-transparent text-on-surface hover:border-sunset-vermilion hover:text-vermilion-deep'
            }`}
          >
            {listening ? (
              <MicOff className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <Mic className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
          </button>

          <button
            type="submit"
            disabled={loading || isOffline || question.trim().length < 2}
            aria-label="Submit match question"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary bg-primary text-on-primary transition-colors duration-150 hover:bg-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>

        {/* Quick-Prompt Hairline Chips */}
        <div className="flex flex-wrap items-center gap-1">
          {QUICK_PROMPTS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={loading || isOffline}
              onClick={() => {
                setQuestion(chip.query);
                void submitQuestion(chip.query);
              }}
              className="rounded-full border border-outline bg-transparent px-2.5 py-0.5 font-label text-[11px] font-medium text-body-ink transition-colors duration-150 hover:border-sunset-vermilion hover:text-vermilion-deep disabled:cursor-not-allowed disabled:opacity-50"
            >
              {chip.label}
            </button>
          ))}
        </div>
      </form>

      {isOffline && (
        <p className="shrink-0 font-body text-[11px] text-vermilion-deep">
          Requires internet connection — Ask the Match resumes automatically once back online.
        </p>
      )}

      {listening && (
        <p
          role="status"
          className="flex shrink-0 items-center gap-1.5 font-label text-[11px] font-medium text-wicket-crimson"
        >
          <span className="h-2 w-2 animate-ping rounded-full bg-wicket-crimson" />
          Listening... speak your match question
        </p>
      )}

      {voiceNote && (
        <p role="status" className="shrink-0 font-body text-[11px] text-vermilion-deep">
          {voiceNote}
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-error bg-error-container px-2.5 py-1.5 font-body text-[11.5px] text-on-error-container"
        >
          {error}
        </div>
      )}

      {/* Verified Answer Display Box (internally scrollable) */}
      <div className="hairline-scroll flex min-h-0 flex-1 flex-col justify-start gap-2 overflow-y-auto rounded-[6px] border border-outline-variant bg-white/15 p-2.5">
        {loading ? (
          <div className="space-y-2 py-1">
            <div className="h-4 w-32 animate-pulse rounded-full bg-outline-variant/60" />
            <div className="h-3 w-full animate-pulse rounded bg-outline-variant/50" />
            <div className="h-3 w-3/4 animate-pulse rounded bg-outline-variant/50" />
          </div>
        ) : result ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-label text-[11px] font-medium ${
                  result.status === 'answered'
                    ? 'border-success bg-success-container text-on-success-container'
                    : 'border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container'
                }`}
              >
                {result.status === 'answered' ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" />
                    Verified Match Answer
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3 w-3" />
                    Insufficient Match Evidence
                  </>
                )}
              </span>

              <div className="flex items-center gap-2">
                {speechSynthesisSupported && (
                  <button
                    type="button"
                    onClick={() => (speaking ? stopSpeaking() : speakText(result.answer))}
                    aria-label={speaking ? 'Stop reading answer' : 'Speak verified answer'}
                    className="inline-flex items-center gap-1 font-label text-[10.5px] font-medium text-muted-meta hover:text-on-surface"
                  >
                    {speaking ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Volume2 className="h-3 w-3" />
                    )}
                    {speaking ? 'Stop' : 'Speak'}
                  </button>
                )}
                <span className="font-mono text-[10.5px] text-muted-meta tabular-nums">
                  #{result.asOfSeq}
                  {latencySec ? ` · ${latencySec}` : ''}
                </span>
              </div>
            </div>

            <p className="font-body text-[12px] leading-[17px] text-body-ink">{result.answer}</p>

            {result.citations.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {result.citations.map((cite, idx) => (
                  <button
                    key={cite.seq}
                    type="button"
                    title={cite.summary}
                    onClick={() => onCitationClick(cite.seq)}
                    className={`rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion ${
                      idx === 0
                        ? 'border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container hover:border-sunset-vermilion'
                        : 'border-outline bg-transparent text-muted-meta hover:border-sunset-vermilion hover:text-vermilion-deep'
                    }`}
                  >
                    {cite.label}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="font-body text-[12px] leading-[17px] text-muted-meta">
            Ask by voice or text — every stat is verified against live Neon match records with
            clickable <span className="font-mono text-on-surface">Ov X.Y · #seq</span> citations.
          </p>
        )}
      </div>
    </article>
  );
}

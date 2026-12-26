import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AuthUser, ChatMessageItem } from '../types';

interface ChatProps {
  matchId: string;
  user: AuthUser | null;
  messages: ChatMessageItem[];
  loading: boolean;
  isOffline?: boolean;
  onOpenAuth: () => void;
}

export function Chat({
  matchId,
  user,
  messages,
  loading,
  isOffline = false,
  onOpenAuth,
}: ChatProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [inlineNotice, setInlineNotice] = useState<{
    kind: 'rate_limit' | 'moderation' | 'error';
    text: string;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          setInlineNotice((cur) => (cur?.kind === 'rate_limit' ? null : cur));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldown]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || sending || cooldown > 0) return;

    setSending(true);
    setInlineNotice(null);
    try {
      await api.sendChat(matchId, trimmed);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          const secs = err.retryAfterSeconds ?? 5;
          setCooldown(secs);
          setInlineNotice({
            kind: 'rate_limit',
            text: `Slow down! Max 5 messages / 10s. Try again in ${secs}s.`,
          });
        } else if (err.status === 422) {
          setInlineNotice({
            kind: 'moderation',
            text: 'Message blocked by fail-closed moderation and was not posted.',
          });
        } else {
          setInlineNotice({ kind: 'error', text: err.message });
        }
      } else {
        setInlineNotice({ kind: 'error', text: 'Failed to send message' });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-label="Live fan chat"
      className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/90 shadow-lg"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-white">
            <MessageSquare className="h-4 w-4 text-sky-400" />
            Live Fan Chat
          </h2>
          <p className="text-[11px] text-slate-400">
            Moderated · 5 msgs / 10s rate limit
          </p>
        </div>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
          {messages.length} msgs
        </span>
      </div>

      <div className="h-64 space-y-2 overflow-y-auto px-4 py-3">
        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 animate-pulse rounded-lg bg-slate-800/70" />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center text-xs text-slate-500">
            No messages yet. Start cheering for your side!
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = user && msg.userId === user.id;
            return (
              <div
                key={msg.id}
                className={`rounded-xl px-3 py-2 text-xs ${
                  isMine
                    ? 'border border-emerald-500/30 bg-emerald-500/10'
                    : 'border border-slate-800/80 bg-slate-950/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-300">{msg.userName}</span>
                  <span className="text-[10px] text-slate-500">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="mt-0.5 break-words text-slate-200">{msg.text}</p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-slate-800 p-3">
        {inlineNotice && (
          <div
            role="alert"
            className={`mb-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-2 text-xs ${
              inlineNotice.kind === 'rate_limit'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            {inlineNotice.kind === 'rate_limit' ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>
              {inlineNotice.kind === 'rate_limit' && cooldown > 0
                ? `Rate limit reached — retry in ${cooldown}s`
                : inlineNotice.text}
            </span>
          </div>
        )}

        {isOffline ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Requires internet connection — Live Fan Chat resumes automatically once back online.
          </div>
        ) : !user ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
            <span>Read-only mode · Sign in to chat live</span>
            <button
              type="button"
              onClick={onOpenAuth}
              className="rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white transition hover:bg-emerald-500"
            >
              Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              id="fan-chat-input"
              name="chatMessage"
              type="text"
              autoComplete="off"
              aria-label="Write a fan chat message"
              maxLength={300}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Cheer on the match (max 300 chars)..."
              disabled={cooldown > 0 || isOffline}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || cooldown > 0 || isOffline || text.trim().length === 0}
              aria-label="Send chat message"
              className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {cooldown > 0 ? `${cooldown}s` : 'Send'}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

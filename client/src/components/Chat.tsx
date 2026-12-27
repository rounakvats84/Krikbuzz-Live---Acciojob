import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Send, ShieldAlert } from 'lucide-react';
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
            text: `Rate limit reached — max 5 msgs / 10s. Retry in ${secs}s.`,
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
    <article
      aria-label="Live fan chat"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-outline bg-white/15 p-3.5"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-outline-variant pb-1.5">
        <h2 className="font-headline text-[13px] font-semibold uppercase tracking-wider text-on-surface">
          Live Fan Chat
        </h2>
        <span className="font-mono text-[11px] text-muted-meta tabular-nums">
          {messages.length} msgs
        </span>
      </header>

      <div className="hairline-scroll flex min-h-[180px] flex-1 flex-col gap-2 overflow-y-auto pr-1 lg:min-h-0">
        {loading ? (
          <div className="space-y-2 py-1">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-9 animate-pulse rounded bg-outline-variant/50" />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-6 text-center font-body text-[12px] text-muted-meta">
            No messages yet. Start cheering for your side!
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = Boolean(user && msg.userId === user.id);
            return (
              <div key={msg.id} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`font-label text-[11.5px] font-medium ${
                      isMine ? 'text-vermilion-deep' : 'text-muted-meta'
                    }`}
                  >
                    {msg.userName}
                  </span>
                  <span className="font-mono text-[10.5px] text-muted-slate tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="break-words font-body text-[12px] leading-[17px] text-body-ink">
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Pinned Bottom Input Bar + Inline Moderation/Rate-Limit Alert Slot */}
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-outline-variant pt-2">
        {inlineNotice && (
          <div
            role="alert"
            className={`flex items-start gap-1.5 rounded-[6px] border px-2.5 py-1.5 font-body text-[11px] leading-snug ${
              inlineNotice.kind === 'rate_limit'
                ? 'border-sunset-vermilion/60 bg-vermilion-tint text-on-primary-container'
                : 'border-error bg-error-container text-on-error-container'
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
          <div className="rounded-[6px] border border-sunset-vermilion/40 bg-vermilion-tint/60 px-2.5 py-1.5 font-body text-[11.5px] text-on-primary-container">
            Requires internet connection — Live Fan Chat resumes automatically once back online.
          </div>
        ) : !user ? (
          <div className="flex items-center justify-between gap-2 rounded-full border border-outline bg-white/20 py-1 pl-3 pr-1">
            <span className="font-body text-[11.5px] text-muted-meta">
              Read-only · Sign in to chat live
            </span>
            <button
              type="button"
              onClick={onOpenAuth}
              className="shrink-0 rounded-full border border-sunset-vermilion bg-vermilion-tint px-3 py-1 font-label text-[11px] font-semibold text-on-primary-container transition hover:bg-sunset-vermilion/20"
            >
              Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
            <label htmlFor="fan-chat-input" className="sr-only">
              Write a fan chat message
            </label>
            <input
              id="fan-chat-input"
              name="chatMessage"
              type="text"
              autoComplete="off"
              maxLength={300}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Say something to the stand..."
              disabled={cooldown > 0 || isOffline}
              className="min-w-0 flex-1 rounded-full border border-outline bg-white/25 px-3 py-1.5 font-body text-[12px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none focus:ring-0 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || cooldown > 0 || isOffline || text.trim().length === 0}
              aria-label="Send chat message"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary bg-primary text-on-primary transition-colors duration-150 hover:bg-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-45"
            >
              {cooldown > 0 ? (
                <span className="font-mono text-[10px] font-bold">{cooldown}</span>
              ) : (
                <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
            </button>
          </form>
        )}

        <span className="font-mono text-[10.5px] text-muted-meta">
          Rate limit: 5 msgs / 10s · Auto-moderated
        </span>
      </div>
    </article>
  );
}

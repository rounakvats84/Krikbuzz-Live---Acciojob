import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, LogIn, LogOut, Radio, RefreshCw, Shield, User } from 'lucide-react';
import {
  api,
  clearAuthSession,
  getStoredToken,
  getStoredUser,
  saveAuthSession,
} from './api/client';
import { MatchWsManager } from './api/wsManager';
import { AdminPanel } from './components/AdminPanel';
import { AskMatch } from './components/AskMatch';
import { AuthModal } from './components/AuthModal';
import { BallFeed } from './components/BallFeed';
import { Chat } from './components/Chat';
import { Leaderboard } from './components/Leaderboard';
import { Predictions } from './components/Predictions';
import { Scoreboard } from './components/Scoreboard';
import type {
  AuthUser,
  BallItem,
  ChatMessageItem,
  ConnectionStatus,
  LeaderboardEntry,
  MatchItem,
  PredictionItem,
  WsFrame,
} from './types';

interface ToastBanner {
  id: number;
  text: string;
  tone: 'emerald' | 'amber';
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(() =>
    getStoredToken() ? getStoredUser() : null
  );
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState<string>('demo');
  const [activeMatch, setActiveMatch] = useState<MatchItem | null>(null);
  const [balls, setBalls] = useState<BallItem[]>([]);
  const [predictions, setPredictions] = useState<PredictionItem[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [allTimeLeaderboard, setAllTimeLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // Refs for race-free WebSocket sequence & cycle guards
  const lastSeqRef = useRef<number>(0);
  const activeCycleRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const activeMatchRef = useRef<MatchItem | null>(null);
  activeMatchRef.current = activeMatch;

  const showToast = useCallback((text: string, tone: 'emerald' | 'amber' = 'emerald') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  const refreshPredictions = useCallback(async (matchId: string) => {
    if (!getStoredToken()) {
      setPredictions([]);
      return;
    }
    try {
      const res = await api.getPredictions(matchId);
      setPredictions(res.predictions);
    } catch {
      // Ignore if unauthenticated
    }
  }, []);

  const refreshLeaderboard = useCallback(async (matchId: string) => {
    try {
      const res = await api.getLeaderboard(matchId);
      setLeaderboard(res.entries);
      setAllTimeLeaderboard(res.allTimeEntries);
    } catch {
      // Ignore transient error
    }
  }, []);

  const loadMatchSnapshot = useCallback(
    async (matchId: string, opts: { showSpinner?: boolean } = {}) => {
      if (opts.showSpinner) {
        setLoading(true);
      }
      try {
        const [matchListRes, ballsRes, lbRes, chatRes] = await Promise.all([
          api.listMatches(),
          api.getMatchBalls(matchId, 0),
          api.getLeaderboard(matchId),
          api.getChat(matchId),
        ]);

        setLoadError(null);
        setMatches(matchListRes.matches);
        setActiveMatch(ballsRes.match);
        setBalls(ballsRes.balls);
        activeCycleRef.current = ballsRes.cycle;
        const maxSeq =
          ballsRes.balls.length > 0
            ? ballsRes.balls[ballsRes.balls.length - 1]!.seq
            : ballsRes.lastSeq;
        lastSeqRef.current = Math.max(lastSeqRef.current, maxSeq);

        setLeaderboard(lbRes.entries);
        setAllTimeLeaderboard(lbRes.allTimeEntries);
        setChatMessages(chatRes.messages);

        if (getStoredToken()) {
          await refreshPredictions(matchId);
        }
        return true;
      } catch (err) {
        console.error('[app] Initial load failed:', err);
        setLoadError(
          'Unable to reach the Krikbuzz Live backend (http://localhost:4000). Retrying automatically...'
        );
        return false;
      } finally {
        setLoading(false);
      }
    },
    [refreshPredictions]
  );

  // Load initial match list & active match snapshot (zero-login instant view)
  useEffect(() => {
    lastSeqRef.current = 0;
    activeCycleRef.current = 0;
    setActiveMatch(null);
    setBalls([]);
    setChatMessages([]);
    setHighlightedSeq(null);
    setLoadError(null);

    void loadMatchSnapshot(selectedMatchId, { showSpinner: true });
  }, [selectedMatchId, loadMatchSnapshot]);

  // Auto-retry initial load every 3s if backend/network was unreachable, and immediately on 'online'
  useEffect(() => {
    if (!loadError) return;

    const retryId = window.setInterval(() => {
      if (!activeMatchRef.current) {
        void loadMatchSnapshot(selectedMatchId, { showSpinner: false });
      }
    }, 3000);

    const onOnline = () => {
      void loadMatchSnapshot(selectedMatchId, { showSpinner: false });
    };
    window.addEventListener('online', onOnline);

    return () => {
      window.clearInterval(retryId);
      window.removeEventListener('online', onOnline);
    };
  }, [loadError, selectedMatchId, loadMatchSnapshot]);

  // Reload predictions when auth user changes
  useEffect(() => {
    if (user) {
      void refreshPredictions(selectedMatchId);
    } else {
      setPredictions([]);
    }
  }, [user, selectedMatchId, refreshPredictions]);

  // Connect raw WebSocket manager with catch-up replay + rollover guards
  useEffect(() => {
    const manager = new MatchWsManager({
      matchId: selectedMatchId,
      getLastSeq: () => lastSeqRef.current,
      onStatusChange: setConnectionStatus,
      onConnected: () => {
        // If initial HTTP load failed while offline, hydrate full match list/chat/leaderboard immediately
        if (!activeMatchRef.current) {
          void loadMatchSnapshot(selectedMatchId, { showSpinner: false });
        }
      },
      onReconnectedSyncComplete: (syncedCount) => {
        showToast(
          `Back online · ${syncedCount} ball${syncedCount === 1 ? '' : 's'} synced`,
          'emerald'
        );
      },
      onFrame: (frame: WsFrame) => {
        if (frame.matchId !== selectedMatchId) return;

        switch (frame.type) {
          case 'match_state': {
            setLoadError(null);
            setLoading(false);
            setActiveMatch(frame.match);
            setMatches((prev) =>
              prev.length === 0
                ? [frame.match]
                : prev.map((m) => (m.id === frame.match.id ? frame.match : m))
            );
            if (activeCycleRef.current === 0) {
              activeCycleRef.current = frame.match.cycle;
            }
            break;
          }

          case 'cycle_reset': {
            activeCycleRef.current = frame.cycle;
            lastSeqRef.current = 0;
            setBalls([]);
            setPredictions([]);
            showToast(frame.message || 'New match in progress', 'amber');
            void refreshLeaderboard(selectedMatchId);
            break;
          }

          case 'ball': {
            // Defensive duplicate guard: ignore any ball with seq <= lastSeq
            if (frame.ball.seq <= lastSeqRef.current) {
              return;
            }

            // Scenario A: Detect mid-stream or mid-reconnect match cycle rollover
            const prevCycle = activeCycleRef.current;
            const rolledOver = prevCycle > 0 && frame.ball.cycle !== prevCycle;

            lastSeqRef.current = frame.ball.seq;
            activeCycleRef.current = frame.ball.cycle;

            setActiveMatch(frame.match);
            setMatches((prev) =>
              prev.map((m) => (m.id === frame.match.id ? frame.match : m))
            );

            if (rolledOver) {
              showToast('Previous match finished · New match started', 'amber');
              setBalls([frame.ball]);
              setPredictions([]);
              void refreshLeaderboard(selectedMatchId);
            } else {
              setBalls((prev) => {
                if (prev.some((b) => b.seq === frame.ball.seq)) return prev;
                return [...prev, frame.ball];
              });
            }
            break;
          }

          case 'commentary_update': {
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === frame.seq ? { ...b, commentary: frame.commentary } : b
              )
            );
            break;
          }

          case 'chat': {
            setChatMessages((prev) => {
              if (prev.some((m) => m.id === frame.message.id)) return prev;
              return [...prev.slice(-99), frame.message];
            });
            break;
          }

          case 'leaderboard_update': {
            setLeaderboard(frame.entries);
            void refreshLeaderboard(selectedMatchId);
            if (getStoredToken()) {
              void refreshPredictions(selectedMatchId);
            }
            break;
          }

          case 'innings_summary': {
            setActiveMatch((prev) => {
              if (!prev || prev.cycle !== frame.cycle) return prev;
              return frame.innings === 1
                ? { ...prev, innings1Summary: frame.summary }
                : { ...prev, innings2Summary: frame.summary };
            });
            break;
          }
        }
      },
    });

    manager.connect();
    return () => {
      manager.disconnect();
    };
  }, [selectedMatchId, loadMatchSnapshot, refreshLeaderboard, refreshPredictions, showToast]);

  function handleAuthenticated(token: string, nextUser: AuthUser) {
    saveAuthSession(token, nextUser);
    setUser(nextUser);
    showToast(`Signed in as ${nextUser.name} (${nextUser.role})`, 'emerald');
  }

  function handleLogout() {
    clearAuthSession();
    setUser(null);
    setPredictions([]);
    showToast('Signed out · Continuing in guest live view', 'amber');
  }

  function handleCitationClick(seq: number) {
    setHighlightedSeq(null);
    window.setTimeout(() => {
      setHighlightedSeq(seq);
    }, 10);
  }

  const latestBall = balls.length > 0 ? balls[balls.length - 1]! : null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-slate-950 shadow-lg shadow-emerald-500/20">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-black tracking-tight text-white">
                  Krikbuzz Live
                </span>
                <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  AI Cricket
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Real-time ball stream · Predictions · Grounded AI Analyst
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Match Switcher */}
            {matches.length > 1 && (
              <div className="flex rounded-xl border border-slate-800 bg-slate-900 p-0.5 text-xs">
                {matches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMatchId(m.id)}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      selectedMatchId === m.id
                        ? 'bg-emerald-600 text-white shadow'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {m.id === 'demo' ? 'Live Demo' : m.teamA.split(' ')[0] + ' vs ' + m.teamB.split(' ')[0]}
                  </button>
                ))}
              </div>
            )}

            {/* Auth Controls */}
            {user ? (
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200">
                  {user.role === 'admin' ? (
                    <Shield className="h-3.5 w-3.5 text-amber-400" />
                  ) : (
                    <User className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  {user.name}
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                    {user.role}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Sign out"
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow transition hover:bg-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign In / Join
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Auto-Dismissing Live Sync / Rollover Toast */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50"
        >
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold shadow-2xl backdrop-blur-md ${
              toast.tone === 'emerald'
                ? 'border-emerald-400/50 bg-emerald-950/90 text-emerald-200'
                : 'border-amber-400/50 bg-amber-950/90 text-amber-200'
            }`}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {toast.text}
          </div>
        </div>
      )}

      {/* Main Responsive Content Grid */}
      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5">
        {loadError && !activeMatch && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadMatchSnapshot(selectedMatchId, { showSpinner: true })}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-amber-400"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Now
            </button>
          </div>
        )}

        <Scoreboard
          match={activeMatch}
          latestBall={latestBall}
          connectionStatus={connectionStatus}
          loading={loading}
        />

        {user?.role === 'admin' && (
          <AdminPanel
            matches={matches}
            activeMatchId={selectedMatchId}
            onSelectMatch={(id) => setSelectedMatchId(id)}
          />
        )}

        <div className="grid gap-5 lg:grid-cols-12">
          {/* Primary Column: Ball Feed + Ask the Match */}
          <div className="space-y-5 lg:col-span-7">
            <AskMatch matchId={selectedMatchId} onCitationClick={handleCitationClick} />
            <BallFeed
              balls={balls}
              match={activeMatch}
              highlightedSeq={highlightedSeq}
              loading={loading}
            />
          </div>

          {/* Interactive Fan Column: Predictions + Leaderboard + Chat */}
          <div className="space-y-5 lg:col-span-5">
            <Predictions
              match={activeMatch}
              user={user}
              predictions={predictions}
              onPredictionCreated={(pred) =>
                setPredictions((prev) => [...prev, pred])
              }
              onOpenAuth={() => setAuthModalOpen(true)}
            />
            <Leaderboard
              entries={leaderboard}
              allTimeEntries={allTimeLeaderboard}
              currentUserId={user?.id}
              loading={loading}
            />
            <Chat
              matchId={selectedMatchId}
              user={user}
              messages={chatMessages}
              loading={loading}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          </div>
        </div>
      </main>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}

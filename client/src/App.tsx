import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  LogIn,
  LogOut,
  Radio,
  RefreshCw,
  Shield,
  User,
  WifiOff,
} from 'lucide-react';
import {
  api,
  clearAuthSession,
  getApiBaseUrl,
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
import { WicketAlertsButton } from './components/WicketAlertsButton';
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
import { formatBallCode } from './utils/ballLabel';
import { loadOfflineSnapshot, saveOfflineSnapshot } from './utils/offlineCache';

interface ToastBanner {
  id: number;
  text: string;
  tone: 'emerald' | 'amber' | 'rose';
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function playSubtleWicketChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Ignore autoplay restriction cleanly
  }
}

function getInitialMatchIdFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('matchId')?.trim() || 'demo';
  } catch {
    return 'demo';
  }
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(() =>
    getStoredToken() ? getStoredUser() : null
  );
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [selectedMatchId, setSelectedMatchId] = useState<string>(getInitialMatchIdFromUrl);
  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [activeMatch, setActiveMatch] = useState<MatchItem | null>(null);
  const [balls, setBalls] = useState<BallItem[]>([]);
  const [predictions, setPredictions] = useState<PredictionItem[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [cycleLeaderboard, setCycleLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [allTimeLeaderboard, setAllTimeLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [lastSyncedMeta, setLastSyncedMeta] = useState<{
    ballCode: string | null;
    at: string | null;
  }>({ ballCode: null, at: null });

  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(() => {
    try {
      const seqParam = new URLSearchParams(window.location.search).get('seq');
      const parsed = seqParam ? Number.parseInt(seqParam, 10) : NaN;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  });
  const [toast, setToast] = useState<ToastBanner | null>(null);
  const [inTabAlertsEnabled, setInTabAlertsEnabled] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Refs for race-free WebSocket sequence, cycle, and live state guards
  const lastSeqRef = useRef<number>(0);
  const liveWsSeqRef = useRef<number>(0);
  const activeCycleRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const activeMatchRef = useRef<MatchItem | null>(null);
  const inTabAlertsRef = useRef<boolean>(false);
  activeMatchRef.current = activeMatch;
  inTabAlertsRef.current = inTabAlertsEnabled;

  const showToast = useCallback(
    (text: string, tone: 'emerald' | 'amber' | 'rose' = 'emerald') => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ id: Date.now(), text, tone });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 4500);
    },
    []
  );

  // Track reactive browser offline/online state
  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // Capture PWA beforeinstallprompt event
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // Handle Service Worker notification click deep-link messages
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICK' && typeof event.data.url === 'string') {
        try {
          const url = new URL(event.data.url, window.location.origin);
          const mId = url.searchParams.get('matchId');
          const seqVal = Number.parseInt(url.searchParams.get('seq') ?? '', 10);
          if (mId) setSelectedMatchId(mId);
          if (Number.isFinite(seqVal) && seqVal > 0) {
            setHighlightedSeq(seqVal);
          }
        } catch {
          // ignore
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  const refreshPredictions = useCallback(async (matchId: string) => {
    if (!getStoredToken()) {
      setPredictions([]);
      return;
    }
    try {
      const res = await api.getPredictions(matchId);
      setPredictions((prev) => {
        const prevRunsById = new Map(
          prev.filter((p) => p.actualRuns !== undefined).map((p) => [p.id, p.actualRuns!])
        );
        return res.predictions.map((p) =>
          prevRunsById.has(p.id) ? { ...p, actualRuns: prevRunsById.get(p.id) } : p
        );
      });
    } catch {
      // Ignore if unauthenticated or offline
    }
  }, []);

  const refreshLeaderboard = useCallback(async (matchId: string) => {
    try {
      const res = await api.getLeaderboard(matchId);
      const primary = res.leaderboard ?? res.entries;
      setLeaderboard(primary);
      setCycleLeaderboard(res.cycleEntries ?? []);
      setAllTimeLeaderboard(res.allTimeEntries ?? primary);
    } catch {
      // Ignore transient error
    }
  }, []);

  const hydrateFromOfflineSnapshot = useCallback((matchId: string): boolean => {
    const snap = loadOfflineSnapshot(matchId);
    if (!snap || snap.match.id !== matchId) return false;

    const cleanBalls = snap.balls.filter((b) => b.matchId === matchId);
    const maxBallSeq =
      cleanBalls.length > 0 ? cleanBalls[cleanBalls.length - 1]!.seq : snap.match.lastSeq;
    const safeLastSeq = Math.min(snap.lastSeq, Math.max(maxBallSeq, snap.match.lastSeq));

    setActiveMatch(snap.match);
    setMatches(snap.matches);
    setBalls(cleanBalls);
    setLeaderboard(snap.leaderboard);
    setAllTimeLeaderboard(snap.allTimeLeaderboard);
    activeCycleRef.current = snap.match.cycle;
    lastSeqRef.current = safeLastSeq;
    setLastSyncedMeta({
      ballCode: snap.lastBallCode ?? snap.match.oversDisplay,
      at: snap.lastSyncedAt,
    });
    setLoading(false);
    return true;
  }, []);

  const loadMatchSnapshot = useCallback(
    async (matchId: string, opts: { showSpinner?: boolean } = {}) => {
      // Immediately render cached offline snapshot if available (zero blank screen on offline reload!)
      const hasCached = hydrateFromOfflineSnapshot(matchId);
      if (opts.showSpinner && !hasCached) {
        setLoading(true);
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setIsOffline(true);
        setLoading(false);
        return hasCached;
      }

      // Probe uncached /api/health to detect true network-offline reloads even when
      // Service Worker serves cached /api/matches* responses or navigator.onLine stays true.
      const healthProbePromise = fetch(`${getApiBaseUrl()}/api/health`, {
        cache: 'no-store',
      })
        .then((r) => r.ok)
        .catch(() => false);

      try {
        const [matchListRes, ballsRes, lbRes, chatRes, isReachable] = await Promise.all([
          api.listMatches(),
          api.getMatchBalls(matchId, 0),
          api.getLeaderboard(matchId),
          api.getChat(matchId),
          healthProbePromise,
        ]);

        setLoadError(null);
        const primaryLb = lbRes.leaderboard ?? lbRes.entries;
        setLeaderboard(primaryLb);
        setCycleLeaderboard(lbRes.cycleEntries ?? []);
        setAllTimeLeaderboard(lbRes.allTimeEntries ?? primaryLb);
        setChatMessages(chatRes.messages);

        // Guard against slow HTTP snapshots overwriting newer live WebSocket balls/match state
        const isStaleSnapshot =
          liveWsSeqRef.current > 0 && ballsRes.lastSeq < liveWsSeqRef.current;

        if (!isStaleSnapshot) {
          setMatches(matchListRes.matches);
          setActiveMatch(ballsRes.match);
          setBalls(ballsRes.balls);
          activeCycleRef.current = ballsRes.cycle;
          const maxSeq =
            ballsRes.balls.length > 0
              ? ballsRes.balls[ballsRes.balls.length - 1]!.seq
              : ballsRes.lastSeq;
          const authoritativeSeq = Math.max(maxSeq, liveWsSeqRef.current);
          lastSeqRef.current = authoritativeSeq;

          if (!isReachable) {
            setIsOffline(true);
          } else {
            setIsOffline(false);
            const saved = saveOfflineSnapshot(matchId, {
              match: ballsRes.match,
              matches: matchListRes.matches,
              balls: ballsRes.balls,
              leaderboard: primaryLb,
              allTimeLeaderboard: lbRes.allTimeEntries ?? primaryLb,
              lastSeq: authoritativeSeq,
            });
            setLastSyncedMeta({ ballCode: saved.lastBallCode, at: saved.lastSyncedAt });
          }
        } else if (!isReachable) {
          setIsOffline(true);
        } else {
          setIsOffline(false);
        }

        if (isReachable && getStoredToken()) {
          await refreshPredictions(matchId);
        }
        return true;
      } catch (err) {
        console.error('[app] Initial load failed:', err);
        if (hasCached) {
          setIsOffline(true);
        } else {
          setLoadError(
            'Unable to reach the Krikbuzz Live backend (http://localhost:4000). Retrying automatically...'
          );
        }
        return false;
      } finally {
        setLoading(false);
      }
    },
    [hydrateFromOfflineSnapshot, refreshPredictions]
  );

  // Load initial match list & active match snapshot (zero-login instant view + offline snapshot fallback)
  useEffect(() => {
    lastSeqRef.current = 0;
    liveWsSeqRef.current = 0;
    activeCycleRef.current = 0;
    setActiveMatch(null);
    setBalls([]);
    setChatMessages([]);
    setLoadError(null);

    void loadMatchSnapshot(selectedMatchId, { showSpinner: true });
  }, [selectedMatchId, loadMatchSnapshot]);

  // Persist compact offline snapshot whenever live match/balls/leaderboard advance
  useEffect(() => {
    if (!activeMatch || activeMatch.id !== selectedMatchId || isOffline) return;
    const matchingBalls = balls.filter((b) => b.matchId === selectedMatchId);
    const saved = saveOfflineSnapshot(selectedMatchId, {
      match: activeMatch,
      matches,
      balls: matchingBalls,
      leaderboard,
      allTimeLeaderboard,
      lastSeq: lastSeqRef.current,
    });
    setLastSyncedMeta({ ballCode: saved.lastBallCode, at: saved.lastSyncedAt });
  }, [activeMatch, matches, balls, leaderboard, allTimeLeaderboard, selectedMatchId, isOffline]);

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
    if (user && !isOffline) {
      void refreshPredictions(selectedMatchId);
    } else if (!user) {
      setPredictions([]);
    }
  }, [user, selectedMatchId, isOffline, refreshPredictions]);

  // Connect raw WebSocket manager with catch-up replay + rollover guards
  useEffect(() => {
    const manager = new MatchWsManager({
      matchId: selectedMatchId,
      getLastSeq: () => lastSeqRef.current,
      onStatusChange: setConnectionStatus,
      onConnected: () => {
        setIsOffline(false);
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
      onFrame: (frame: WsFrame, meta) => {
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
            liveWsSeqRef.current = 0;
            setBalls([]);
            // Preserve pre-submitted predictions for the newly active cycle (never wipe lookahead picks!)
            setPredictions((prev) => prev.filter((p) => p.cycle >= frame.cycle));
            showToast(frame.message || 'New match in progress', 'amber');
            void refreshLeaderboard(selectedMatchId);
            if (getStoredToken()) {
              void refreshPredictions(selectedMatchId);
            }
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
            liveWsSeqRef.current = frame.ball.seq;
            activeCycleRef.current = frame.ball.cycle;

            setActiveMatch(frame.match);
            setMatches((prev) =>
              prev.map((m) => (m.id === frame.match.id ? frame.match : m))
            );

            // In-Tab Wicket Alert Fallback (Bonus 1)
            if (frame.ball.isWicket && inTabAlertsRef.current && !meta.isReconnectReplay) {
              const code = formatBallCode(frame.ball);
              const mode = (frame.ball.wicketType ?? 'out').replace(/_/g, ' ');
              showToast(
                `WICKET! ${frame.ball.batter} ${mode} (${frame.ball.scoreAfter.runs}/${frame.ball.scoreAfter.wickets}, Ov ${code})`,
                'rose'
              );
              playSubtleWicketChime();
            }

            if (rolledOver) {
              showToast('Previous match finished · New match started', 'amber');
              setBalls([frame.ball]);
              // Keep pre-submitted predictions for the new cycle seamlessly — zero reload flicker!
              setPredictions((prev) => prev.filter((p) => p.cycle >= frame.ball.cycle));
              if (getStoredToken()) {
                void refreshPredictions(selectedMatchId);
              }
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

          case 'predictions_scored': {
            const byId = new Map(frame.results.map((r) => [r.predictionId, r]));
            setPredictions((prev) =>
              prev.map((p) => {
                const scored = byId.get(p.id);
                if (scored) {
                  return {
                    ...p,
                    status: 'scored',
                    pointsAwarded: scored.pointsAwarded,
                    scoredAt: new Date().toISOString(),
                    actualRuns: frame.actualRuns,
                  };
                }
                return p;
              })
            );
            break;
          }

          case 'leaderboard_update': {
            const primary = frame.leaderboard ?? frame.entries;
            setLeaderboard(primary);
            setAllTimeLeaderboard(primary);
            if (frame.cycleEntries) {
              setCycleLeaderboard(frame.cycleEntries);
            }
            break;
          }

          case 'innings_summary': {
            setActiveMatch((prev) => {
              if (!prev || prev.cycle !== frame.cycle) return prev;
              return frame.innings === 1
                ? {
                    ...prev,
                    innings1Summary: frame.summary,
                    innings1Highlights: frame.highlights ?? prev.innings1Highlights ?? null,
                  }
                : {
                    ...prev,
                    innings2Summary: frame.summary,
                    innings2Highlights: frame.highlights ?? prev.innings2Highlights ?? null,
                  };
            });
            break;
          }

          case 'error': {
            if (frame.retryable) {
              setConnectionStatus('reconnecting');
            }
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

  async function handleInstallApp() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      showToast('Krikbuzz Live installed!', 'emerald');
    }
    setInstallPrompt(null);
  }

  const latestBall = balls.length > 0 ? balls[balls.length - 1]! : null;
  const formattedSyncTime = lastSyncedMeta.at
    ? new Date(lastSyncedMeta.at).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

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
                    {m.id === 'demo'
                      ? 'Live Demo'
                      : m.teamA.split(' ')[0] + ' vs ' + m.teamB.split(' ')[0]}
                  </button>
                ))}
              </div>
            )}

            {/* Bonus 2: PWA Install App Button (appears when beforeinstallprompt fires) */}
            {installPrompt && (
              <button
                type="button"
                onClick={() => void handleInstallApp()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                Install App
              </button>
            )}

            {/* Bonus 1: Wicket Push Alerts Toggle */}
            <WicketAlertsButton
              matchId={selectedMatchId}
              isOffline={isOffline}
              inTabAlertsEnabled={inTabAlertsEnabled}
              onToggleInTabAlerts={setInTabAlertsEnabled}
              onNotice={showToast}
            />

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

      {/* Auto-Dismissing Live Sync / Rollover / Wicket Alert Toast */}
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
                : toast.tone === 'rose'
                  ? 'border-rose-400/60 bg-rose-950/95 text-rose-200'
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
        {/* Bonus 2: Persistent Offline PWA Cached Scorecard Banner */}
        {isOffline && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/50 bg-amber-500/15 px-4 py-3 text-xs font-medium text-amber-100"
          >
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-amber-300" />
              <span>
                <strong>Offline Mode</strong> · Showing cached scorecard
                {lastSyncedMeta.ballCode
                  ? ` (Last synced at Ov ${lastSyncedMeta.ballCode}${formattedSyncTime ? ` · ${formattedSyncTime}` : ''})`
                  : ''}
              </span>
            </div>
            <span className="text-[11px] text-amber-200/80">
              Live actions resume automatically when online
            </span>
          </div>
        )}

        {loadError && !activeMatch && !isOffline && (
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
          connectionStatus={isOffline ? 'reconnecting' : connectionStatus}
          loading={loading}
          onCitationClick={handleCitationClick}
        />

        {user?.role === 'admin' && (
          <AdminPanel
            matches={matches}
            activeMatchId={selectedMatchId}
            isOffline={isOffline}
            onSelectMatch={(id) => setSelectedMatchId(id)}
          />
        )}

        <div className="grid gap-5 lg:grid-cols-12">
          {/* Primary Column: Ask the Match + Ball Feed */}
          <div className="space-y-5 lg:col-span-7">
            <AskMatch
              matchId={selectedMatchId}
              isOffline={isOffline}
              onCitationClick={handleCitationClick}
            />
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
              isOffline={isOffline}
              onPredictionCreated={(pred) =>
                setPredictions((prev) => {
                  const filtered = prev.filter((p) => p.id !== pred.id);
                  return [...filtered, pred].sort(
                    (a, b) => a.cycle - b.cycle || a.innings - b.innings || a.over - b.over
                  );
                })
              }
              onOpenAuth={() => setAuthModalOpen(true)}
            />
            <Leaderboard
              entries={leaderboard}
              cycleEntries={cycleLeaderboard}
              allTimeEntries={allTimeLeaderboard}
              currentUserId={user?.id}
              loading={loading}
            />
            <Chat
              matchId={selectedMatchId}
              user={user}
              messages={chatMessages}
              loading={loading}
              isOffline={isOffline}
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

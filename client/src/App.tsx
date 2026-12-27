import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  LogIn,
  LogOut,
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

type MobileTab = 'feed' | 'predict' | 'chat' | 'ask';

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

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    setIsDesktop(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

function matchChipLabel(m: MatchItem): string {
  if (m.id === 'demo') return 'Demo T5';
  if (m.id === 'ind-aus-t20') return 'IND vs AUS';
  return `${m.teamA.split(' ')[0]} vs ${m.teamB.split(' ')[0]}`;
}

export default function App() {
  const isDesktop = useIsDesktop();
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');
  const [adminDrawerOpen, setAdminDrawerOpen] = useState(false);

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
            setMobileTab('feed');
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
      const hasCached = hydrateFromOfflineSnapshot(matchId);
      if (opts.showSpinner && !hasCached) {
        setLoading(true);
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setIsOffline(true);
        setLoading(false);
        return hasCached;
      }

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
      setAdminDrawerOpen(false);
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
            setPredictions((prev) => prev.filter((p) => p.cycle >= frame.cycle));
            showToast(frame.message || 'New match in progress', 'amber');
            void refreshLeaderboard(selectedMatchId);
            if (getStoredToken()) {
              void refreshPredictions(selectedMatchId);
            }
            break;
          }

          case 'ball': {
            if (frame.ball.seq <= lastSeqRef.current) {
              return;
            }

            const prevCycle = activeCycleRef.current;
            const rolledOver = prevCycle > 0 && frame.ball.cycle !== prevCycle;

            lastSeqRef.current = frame.ball.seq;
            liveWsSeqRef.current = frame.ball.seq;
            activeCycleRef.current = frame.ball.cycle;

            setActiveMatch(frame.match);
            setMatches((prev) =>
              prev.map((m) => (m.id === frame.match.id ? frame.match : m))
            );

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
    setAdminDrawerOpen(false);
    showToast('Signed out · Continuing in guest live view', 'amber');
  }

  function handleCitationClick(seq: number) {
    // On mobile, automatically jump to the Feed tab before scrolling/highlighting #ball-seq-<seq>
    if (!isDesktop) {
      setMobileTab('feed');
    }
    setHighlightedSeq(null);
    window.setTimeout(() => {
      setHighlightedSeq(seq);
    }, isDesktop ? 15 : 65);
  }

  function handlePredictionCreated(pred: PredictionItem) {
    setPredictions((prev) => {
      const filtered = prev.filter((p) => p.id !== pred.id);
      return [...filtered, pred].sort(
        (a, b) => a.cycle - b.cycle || a.innings - b.innings || a.over - b.over
      );
    });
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

  const effectiveConnectionStatus: ConnectionStatus = isOffline ? 'reconnecting' : connectionStatus;

  const offlineBanner = isOffline ? (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-sunset-vermilion/40 bg-vermilion-tint/90 px-4 py-1.5 font-body text-[11.5px] font-medium text-on-primary-container"
    >
      <div className="flex items-center gap-1.5">
        <WifiOff className="h-3.5 w-3.5 shrink-0 text-vermilion-deep" />
        <span>
          <strong>Offline Mode</strong> · Showing cached scorecard
          {lastSyncedMeta.ballCode
            ? ` (Last synced at Ov ${lastSyncedMeta.ballCode}${formattedSyncTime ? ` · ${formattedSyncTime}` : ''})`
            : ''}
        </span>
      </div>
      <span className="font-mono text-[10.5px] text-vermilion-deep">
        Live actions resume automatically when online
      </span>
    </div>
  ) : null;

  const loadErrorBanner =
    loadError && !activeMatch && !isOffline ? (
      <div
        role="alert"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-error/40 bg-error-container px-4 py-1.5 font-body text-[11.5px] text-on-error-container"
      >
        <div className="flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{loadError}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadMatchSnapshot(selectedMatchId, { showSpinner: true })}
          className="inline-flex items-center gap-1 rounded-full border border-error bg-white/60 px-2.5 py-0.5 font-label text-[11px] font-semibold text-on-error-container"
        >
          <RefreshCw className="h-3 w-3" />
          Retry
        </button>
      </div>
    ) : null;

  return (
    <div className="silver-canvas text-on-surface font-body antialiased">
      {isDesktop ? (
        /* ================= DESKTOP 1440×900 SINGLE-VIEWPORT 100vh LAYOUT ================= */
        <div className="flex h-screen flex-col overflow-hidden">
          {/* SLIM TOP BAR (52px) */}
          <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-outline bg-white/15 px-5">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <span
                  role="status"
                  aria-label="Live broadcast active"
                  className="inline-block h-2 w-2 animate-pulse rounded-full bg-sunset-vermilion"
                />
                <span className="font-headline text-[16px] font-semibold tracking-tight text-on-surface">
                  KRIKBUZZ LIVE
                </span>
              </div>

              {matches.length > 1 && (
                <div
                  className="flex items-center gap-1 rounded-full border border-outline bg-white/15 p-0.5"
                  role="group"
                  aria-label="Match Switcher"
                >
                  {matches.map((m) => {
                    const active = selectedMatchId === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedMatchId(m.id)}
                        className={`rounded-full border px-3 py-0.5 font-label text-[12px] font-medium transition-colors duration-150 ${
                          active
                            ? 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
                            : 'border-transparent text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        {matchChipLabel(m)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-outline bg-transparent px-3 py-1 font-mono text-[11.5px] text-on-surface-variant">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    effectiveConnectionStatus === 'live'
                      ? 'bg-success'
                      : 'animate-pulse bg-sunset-vermilion'
                  }`}
                />
                <span>
                  {effectiveConnectionStatus === 'live'
                    ? 'Live Stream'
                    : effectiveConnectionStatus === 'reconnecting'
                      ? 'Reconnecting...'
                      : 'Connecting...'}
                </span>
              </span>

              <WicketAlertsButton
                matchId={selectedMatchId}
                isOffline={isOffline}
                inTabAlertsEnabled={inTabAlertsEnabled}
                onToggleInTabAlerts={setInTabAlertsEnabled}
                onNotice={showToast}
              />

              {installPrompt && (
                <button
                  type="button"
                  onClick={() => void handleInstallApp()}
                  className="inline-flex items-center gap-1 rounded-full border border-outline bg-transparent px-3 py-1 font-label text-[12px] font-medium text-on-surface transition-colors duration-150 hover:border-sunset-vermilion hover:text-vermilion-deep"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.35} />
                  <span>Install</span>
                </button>
              )}

              {user?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => setAdminDrawerOpen(true)}
                  aria-label="Open Admin Match Simulator"
                  className="inline-flex items-center gap-1.5 rounded-full border border-sunset-vermilion bg-vermilion-tint px-3 py-1 font-label text-[12px] font-semibold text-on-primary-container transition-colors duration-150 hover:bg-sunset-vermilion/20"
                >
                  <Shield className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Admin Sim</span>
                </button>
              )}

              {user ? (
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-outline bg-white/25 px-3 py-1 font-label text-[12px] font-medium text-on-surface">
                    {user.role === 'admin' ? (
                      <Shield className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
                    ) : (
                      <User className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
                    )}
                    <span>{user.name}</span>
                    <span className="rounded-full border border-outline px-1.5 font-mono text-[9.5px] uppercase text-muted-meta">
                      {user.role}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleLogout}
                    aria-label="Sign out"
                    className="inline-flex items-center gap-1 rounded-full border border-outline bg-transparent px-2.5 py-1 font-label text-[12px] font-medium text-muted-meta transition-colors duration-150 hover:border-sunset-vermilion hover:text-vermilion-deep"
                  >
                    <LogOut className="h-3.5 w-3.5" strokeWidth={1.35} />
                    <span>Sign Out</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-sunset-vermilion/70 bg-sunset-vermilion/10 px-4 py-1 font-label text-[12px] font-semibold text-vermilion-deep transition-colors duration-150 hover:border-sunset-vermilion hover:bg-sunset-vermilion/20"
                >
                  <LogIn className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Sign In / Join</span>
                </button>
              )}
            </div>
          </header>

          {offlineBanner}
          {loadErrorBanner}

          {/* MAIN 64% / 36% BROADCAST VIEWPORT */}
          <main className="grid min-h-0 flex-1 grid-cols-[64fr_36fr] overflow-hidden">
            {/* LEFT + CENTER BROADCAST ZONE (64%) */}
            <section className="flex min-h-0 flex-col gap-3 overflow-hidden p-3.5">
              <Scoreboard
                variant="desktop"
                match={activeMatch}
                balls={balls}
                latestBall={latestBall}
                connectionStatus={effectiveConnectionStatus}
                loading={loading}
                onCitationClick={handleCitationClick}
              />

              {/* BOTTOM SPLIT ROW (55% Feed / 45% Predictions + Leaderboard) */}
              <div className="grid min-h-0 flex-1 grid-cols-[55fr_45fr] gap-3 overflow-hidden">
                <BallFeed
                  balls={balls}
                  match={activeMatch}
                  highlightedSeq={highlightedSeq}
                  loading={loading}
                />

                <div className="flex min-h-0 flex-col gap-3 overflow-hidden">
                  <Predictions
                    match={activeMatch}
                    user={user}
                    predictions={predictions}
                    isOffline={isOffline}
                    onPredictionCreated={handlePredictionCreated}
                    onOpenAuth={() => setAuthModalOpen(true)}
                  />
                  <Leaderboard
                    entries={leaderboard}
                    cycleEntries={cycleLeaderboard}
                    allTimeEntries={allTimeLeaderboard}
                    currentUserId={user?.id}
                    loading={loading}
                  />
                </div>
              </div>
            </section>

            {/* RIGHT LIVE INTERACTION RAIL (36%): Ask AI + Live Fan Chat */}
            <aside className="flex min-h-0 flex-col gap-3 overflow-hidden border-l border-outline bg-white/10 p-3.5">
              <AskMatch
                matchId={selectedMatchId}
                isOffline={isOffline}
                onCitationClick={handleCitationClick}
              />
              <Chat
                matchId={selectedMatchId}
                user={user}
                messages={chatMessages}
                loading={loading}
                isOffline={isOffline}
                onOpenAuth={() => setAuthModalOpen(true)}
              />
            </aside>
          </main>
        </div>
      ) : (
        /* ================= MOBILE 390×844 STICKY SCOREBOARD + 4-TAB LAYOUT ================= */
        <div className="mx-auto flex min-h-screen w-full max-w-[480px] flex-col overflow-x-clip">
          {/* STICKY TOP BAR + COMPACT SCOREBOARD + 4-TAB PILL SWITCHER */}
          <div className="silver-canvas sticky top-0 z-30 flex flex-col gap-2 border-b border-outline px-3 pb-2.5 pt-2">
            <header className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <span
                  role="status"
                  aria-label="Live broadcast active"
                  className="inline-block h-2 w-2 animate-pulse rounded-full bg-sunset-vermilion"
                />
                <span className="font-headline text-[13px] font-semibold tracking-tight text-on-surface">
                  KRIKBUZZ LIVE
                </span>
              </div>

              <div className="flex items-center gap-1">
                {matches.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const idx = matches.findIndex((m) => m.id === selectedMatchId);
                      const next = matches[(idx + 1) % matches.length];
                      if (next) setSelectedMatchId(next.id);
                    }}
                    className="rounded-full border border-sunset-vermilion bg-vermilion-tint px-2 py-0.5 font-label text-[11px] font-medium text-on-primary-container"
                  >
                    {activeMatch ? matchChipLabel(activeMatch) : 'Demo T5'}
                  </button>
                )}

                <WicketAlertsButton
                  matchId={selectedMatchId}
                  isOffline={isOffline}
                  inTabAlertsEnabled={inTabAlertsEnabled}
                  compact
                  onToggleInTabAlerts={setInTabAlertsEnabled}
                  onNotice={showToast}
                />

                {user?.role === 'admin' && (
                  <button
                    type="button"
                    onClick={() => setAdminDrawerOpen(true)}
                    aria-label="Open Admin Match Simulator"
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-sunset-vermilion bg-vermilion-tint px-2 font-label text-[11px] font-semibold text-on-primary-container"
                  >
                    <Shield className="h-3 w-3" />
                    Sim
                  </button>
                )}

                {user ? (
                  <button
                    type="button"
                    onClick={handleLogout}
                    aria-label="Sign out"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-outline bg-transparent text-on-surface"
                  >
                    <LogOut className="h-3.5 w-3.5" strokeWidth={1.35} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    aria-label="Sign In or Join"
                    className="inline-flex h-7 items-center rounded-full border border-sunset-vermilion/70 bg-sunset-vermilion/10 px-2.5 font-label text-[11px] font-semibold text-vermilion-deep"
                  >
                    Sign In
                  </button>
                )}
              </div>
            </header>

            {isOffline && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-1.5 rounded-lg border border-sunset-vermilion/50 bg-vermilion-tint px-2.5 py-1 font-body text-[11px] font-medium text-on-primary-container"
              >
                <WifiOff className="h-3.5 w-3.5 shrink-0 text-vermilion-deep" />
                <span className="truncate">
                  <strong>Offline Mode</strong> · Cached scorecard
                  {lastSyncedMeta.ballCode ? ` (Ov ${lastSyncedMeta.ballCode})` : ''}
                </span>
              </div>
            )}

            <Scoreboard
              variant="mobile"
              match={activeMatch}
              balls={balls}
              latestBall={latestBall}
              connectionStatus={effectiveConnectionStatus}
              loading={loading}
              onCitationClick={handleCitationClick}
            />

            {/* 4-Tab Pill Switcher (Feed, Predict, Chat, Ask AI) */}
            <div
              role="tablist"
              aria-label="Mobile match views"
              className="grid grid-cols-4 gap-1 rounded-full border border-outline bg-white/15 p-1"
            >
              {(
                [
                  { id: 'feed', label: 'Feed' },
                  { id: 'predict', label: 'Predict' },
                  { id: 'chat', label: 'Chat' },
                  { id: 'ask', label: 'Ask AI' },
                ] as const
              ).map((tab) => {
                const active = mobileTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`m-tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls={`m-panel-${tab.id}`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setMobileTab(tab.id)}
                    className={`rounded-full border py-1 font-label text-[12px] font-medium transition-colors duration-150 ${
                      active
                        ? 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
                        : 'border-transparent text-muted-meta hover:text-on-surface'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {loadErrorBanner}

          {/* MOBILE ACTIVE TAB PANEL */}
          <main className="flex flex-1 flex-col gap-3 p-3">
            {mobileTab === 'feed' && (
              <section
                id="m-panel-feed"
                role="tabpanel"
                aria-labelledby="m-tab-feed"
                className="flex flex-1 flex-col gap-3"
              >
                <BallFeed
                  balls={balls}
                  match={activeMatch}
                  highlightedSeq={highlightedSeq}
                  loading={loading}
                  onCitationClick={handleCitationClick}
                  showMobileRecap
                />
              </section>
            )}

            {mobileTab === 'predict' && (
              <section
                id="m-panel-predict"
                role="tabpanel"
                aria-labelledby="m-tab-predict"
                className="flex flex-col gap-3"
              >
                <Predictions
                  match={activeMatch}
                  user={user}
                  predictions={predictions}
                  isOffline={isOffline}
                  onPredictionCreated={handlePredictionCreated}
                  onOpenAuth={() => setAuthModalOpen(true)}
                />
                <Leaderboard
                  entries={leaderboard}
                  cycleEntries={cycleLeaderboard}
                  allTimeEntries={allTimeLeaderboard}
                  currentUserId={user?.id}
                  loading={loading}
                />
              </section>
            )}

            {mobileTab === 'chat' && (
              <section
                id="m-panel-chat"
                role="tabpanel"
                aria-labelledby="m-tab-chat"
                className="flex flex-1 flex-col"
              >
                <Chat
                  matchId={selectedMatchId}
                  user={user}
                  messages={chatMessages}
                  loading={loading}
                  isOffline={isOffline}
                  onOpenAuth={() => setAuthModalOpen(true)}
                />
              </section>
            )}

            {mobileTab === 'ask' && (
              <section
                id="m-panel-ask"
                role="tabpanel"
                aria-labelledby="m-tab-ask"
                className="flex flex-1 flex-col"
              >
                <AskMatch
                  matchId={selectedMatchId}
                  isOffline={isOffline}
                  onCitationClick={handleCitationClick}
                />
              </section>
            )}
          </main>
        </div>
      )}

      {/* Auto-Dismissing Live Sync / Rollover / Wicket Alert Toast */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50"
        >
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 font-label text-[12px] font-semibold shadow-lg ${
              toast.tone === 'emerald'
                ? 'border-success bg-success-container text-on-success-container'
                : toast.tone === 'rose'
                  ? 'border-wicket-crimson bg-error-container text-on-error-container'
                  : 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
            }`}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {toast.text}
          </div>
        </div>
      )}

      {/* Admin Slide-Over Drawer (Admins Only) */}
      {user?.role === 'admin' && (
        <AdminPanel
          open={adminDrawerOpen}
          onClose={() => setAdminDrawerOpen(false)}
          matches={matches}
          activeMatchId={selectedMatchId}
          isOffline={isOffline}
          onSelectMatch={(id) => setSelectedMatchId(id)}
        />
      )}

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}

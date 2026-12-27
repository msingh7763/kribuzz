import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  ClipboardList,
  Download,
  LogOut,
  MessageSquare,
  Radio,
  Shield,
  Sparkles,
  Target,
  User as UserIcon,
  WifiOff,
} from 'lucide-react';
import type {
  BallEvent,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchScoreboard,
  PredictionRecord,
  User,
} from '../shared/types.ts';
import {
  api,
  cacheMatchSnapshot,
  clearAuth,
  getStoredUser,
  loadCachedMatchSnapshot,
  type MatchListItem,
} from './api.ts';
import { useMatchSocket } from './useMatchSocket.ts';
import { enableWicketNotifications, isNotificationsSupported, triggerWicketAlert } from './pwa.ts';
import { Scoreboard } from './components/Scoreboard.tsx';
import { BallFeed } from './components/BallFeed.tsx';
import { Predictions } from './components/Predictions.tsx';
import { FanChat } from './components/FanChat.tsx';
import { AskMatch } from './components/AskMatch.tsx';
import { Scorecard } from './components/Scorecard.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { AdminPanel } from './components/AdminPanel.tsx';

type LeftTab = 'commentary' | 'scorecard' | 'admin';
type RightTab = 'predict' | 'chat' | 'ask';
type MobileTab = 'live' | 'predict' | 'chat' | 'ask' | 'card';

export default function App() {
  const [matches, setMatches] = useState<MatchListItem[]>([]);
  const [activeMatchId, setActiveMatchId] = useState('demo');
  const [scoreboard, setScoreboard] = useState<MatchScoreboard | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [initialSeq, setInitialSeq] = useState(0);
  const [loadedMatchId, setLoadedMatchId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offlineCachedAt, setOfflineCachedAt] = useState<string | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [user, setUser] = useState<User | null>(() => getStoredUser());
  const [showAuth, setShowAuth] = useState(false);

  const [leftTab, setLeftTab] = useState<LeftTab>('commentary');
  const [rightTab, setRightTab] = useState<RightTab>('predict');
  const [mobileTab, setMobileTab] = useState<MobileTab>('live');

  const [toast, setToast] = useState<{ kind: 'w' | 'six' | 'four'; text: string } | null>(null);
  const [notifEnabled, setNotifEnabled] = useState<boolean>(
    () => isNotificationsSupported() && Notification.permission === 'granted'
  );
  const [installPrompt, setInstallPrompt] = useState<{ prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as unknown as { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> });
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    setInstallPrompt(null);
  };

  const showEventToast = useCallback((kind: 'w' | 'six' | 'four', text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  // Load match list & validate stored auth token
  useEffect(() => {
    api
      .matches()
      .then((res) => setMatches(res.matches))
      .catch(() => undefined);

    if (user) {
      api.me().then((res) => setUser(res.user)).catch(() => {
        clearAuth();
        setUser(null);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load selected match detail, chat, leaderboard
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setOfflineCachedAt(null);

    Promise.all([
      api.matchDetail(activeMatchId),
      api.chatHistory(activeMatchId).catch(() => ({ messages: [] as ChatMessage[] })),
      api.leaderboard(activeMatchId).catch(() => ({ leaderboard: [] as LeaderboardEntry[] })),
    ])
      .then(([detail, chatRes, lbRes]) => {
        if (cancelled) return;
        setScoreboard(detail.scoreboard);
        setBalls(detail.recentBalls);
        setInitialSeq(detail.latestSeq);
        setChatMessages(chatRes.messages);
        setLeaderboard(lbRes.leaderboard);
        setLoadedMatchId(activeMatchId);
        cacheMatchSnapshot(activeMatchId, detail.scoreboard, detail.recentBalls);
      })
      .catch(() => {
        if (cancelled) return;
        const cached = loadCachedMatchSnapshot(activeMatchId);
        if (cached) {
          setScoreboard(cached.scoreboard);
          setBalls(cached.balls);
          setOfflineCachedAt(cached.cachedAt);
          setLoadedMatchId(activeMatchId);
        } else {
          setLoadError('Unable to reach Krikbuzz Live server. Please retry.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeMatchId]);

  // Load user's predictions when signed in or match changes
  useEffect(() => {
    if (!user) {
      setPredictions([]);
      return;
    }
    api
      .myPredictions(activeMatchId)
      .then((res) => setPredictions(res.predictions))
      .catch(() => undefined);
  }, [user, activeMatchId]);

  // WebSocket live connection with automatic reconnect & seq replay
  const { status: wsStatus, lastSeq, replayedCount } = useMatchSocket({
    matchId: activeMatchId,
    initialSeq,
    enabled: loadedMatchId === activeMatchId,
    onBall: (ball, isReplay) => {
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        const next = [...prev, ball].sort((a, b) => a.seq - b.seq).slice(-80);
        return next;
      });
      if (!isReplay) {
        if (ball.isWicket) {
          showEventToast('w', `WICKET! ${ball.dismissedBatter || ball.batter} OUT`);
          if (notifEnabled) {
            void triggerWicketAlert(
              `WICKET · ${ball.battingTeam} ${ball.scoreRuns}/${ball.scoreWickets}`,
              `${ball.bowler} gets ${ball.dismissedBatter || ball.batter} (${ball.wicketType || 'out'}) at ${ball.displayOver}`
            );
          }
        } else if (ball.runsBatter === 6) {
          showEventToast('six', `SIX! ${ball.batter}`);
        } else if (ball.runsBatter === 4) {
          showEventToast('four', `FOUR! ${ball.batter}`);
        }
      }
    },
    onCommentary: (seq, commentary, source) => {
      setBalls((prev) =>
        prev.map((b) => (b.seq === seq ? { ...b, commentary, commentarySource: source } : b))
      );
    },
    onScoreboard: (sb) => {
      setScoreboard(sb);
      setOfflineCachedAt(null);
      setBalls((prev) => {
        cacheMatchSnapshot(activeMatchId, sb, prev);
        return prev;
      });
      setMatches((prev) =>
        prev.map((m) =>
          m.id === sb.match.id
            ? {
                ...m,
                status: sb.match.status,
                statusText: sb.statusText,
                latestSeq: sb.latestSeq,
                summary: sb.inningsScores.map((s) => ({
                  innings: s.innings,
                  battingTeam: s.battingTeam,
                  runs: s.runs,
                  wickets: s.wickets,
                  oversDisplay: s.oversDisplay,
                  runRate: s.runRate,
                })),
              }
            : m
        )
      );
    },
    onChat: (msg) => {
      setChatMessages((prev) =>
        prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-79), msg]
      );
    },
    onInningsSummary: (summary: InningsSummary) => {
      setScoreboard((prev) => {
        if (!prev) return prev;
        const others = prev.inningsSummaries.filter((s) => s.innings !== summary.innings);
        return { ...prev, inningsSummaries: [...others, summary].sort((a, b) => a.innings - b.innings) };
      });
    },
    onPredictionScored: (data) => {
      setLeaderboard(data.leaderboard);
      if (user) {
        api
          .myPredictions(activeMatchId)
          .then((res) => setPredictions(res.predictions))
          .catch(() => undefined);
      }
    },
    onMatchReset: (_cycle, sb) => {
      setBalls([]);
      setScoreboard(sb);
    },
  });

  const handleLogout = () => {
    clearAuth();
    setUser(null);
    setPredictions([]);
    if (leftTab === 'admin') setLeftTab('commentary');
  };

  const handleToggleNotifications = async () => {
    const perm = await enableWicketNotifications(activeMatchId);
    setNotifEnabled(perm === 'granted');
  };

  const statusLabel =
    wsStatus === 'live'
      ? `LIVE · #${lastSeq}`
      : wsStatus === 'reconnecting'
        ? 'Reconnecting...'
        : wsStatus === 'offline'
          ? 'Offline'
          : 'Connecting...';

  return (
    <div className="app-shell">
      {/* Top Sticky Navigation */}
      <header className="topbar">
        <div className="brand">
          <img src="/icon.svg" alt="" className="brand-mark" />
          <div>
            <div className="brand-title">
              Krikbuzz <span>Live</span>
            </div>
            <div className="brand-sub">AI Cricket Match Centre · Realtime WS Replay</div>
          </div>
        </div>

        <div className="topbar-actions">
          <span
            className={`status-pill ${wsStatus}`}
            role="status"
            aria-live="polite"
            title={
              replayedCount > 0
                ? `Replayed ${replayedCount} missed ball(s) seamlessly on reconnect`
                : 'Live WebSocket connection status'
            }
          >
            <span className="pulse-dot" />
            <span className="tabular">{statusLabel}</span>
          </span>

          {installPrompt && (
            <button
              type="button"
              className="btn btn-icon btn-sm"
              onClick={handleInstallPwa}
              aria-label="Install Krikbuzz Live app"
              title="Install PWA for offline scorecard"
            >
              <Download size={15} color="#10b981" />
            </button>
          )}

          {isNotificationsSupported() && (
            <button
              type="button"
              className="btn btn-icon btn-sm"
              onClick={handleToggleNotifications}
              aria-label={notifEnabled ? 'Wicket alerts enabled' : 'Enable wicket alerts'}
              title={notifEnabled ? 'Wicket push alerts ON' : 'Enable wicket push alerts'}
            >
              {notifEnabled ? <Bell size={15} color="#10b981" /> : <BellOff size={15} />}
            </button>
          )}

          {user ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="btn btn-sm" style={{ cursor: 'default' }}>
                {user.role === 'admin' ? <Shield size={13} color="#f59e0b" /> : <UserIcon size={13} />}
                <span style={{ maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {user.name.split(' ')[0]}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-icon btn-sm"
                onClick={handleLogout}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut size={14} />
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowAuth(true)}>
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Match Switcher Strip */}
      {matches.length > 0 && (
        <nav className="match-strip" aria-label="Live matches">
          {matches.map((m) => {
            const active = m.id === activeMatchId;
            const latestSum = m.summary?.[m.summary.length - 1];
            return (
              <button
                key={m.id}
                type="button"
                className={`match-chip ${active ? 'active' : ''}`}
                onClick={() => setActiveMatchId(m.id)}
              >
                <span className="match-chip-top">
                  <span>{m.shortTitle}</span>
                  <span style={{ color: '#10b981' }}>{m.id === 'demo' ? '● LIVE' : m.status.toUpperCase()}</span>
                </span>
                <span className="match-chip-score tabular">
                  {latestSum
                    ? `${latestSum.runs}/${latestSum.wickets} (${latestSum.oversDisplay})`
                    : 'Starting soon'}
                </span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Offline PWA Banner */}
      {(wsStatus === 'offline' || offlineCachedAt) && (
        <div className="offline-banner" role="alert">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <WifiOff size={15} />
            Offline mode — displaying cached scorecard
            {offlineCachedAt ? ` (saved ${new Date(offlineCachedAt).toLocaleTimeString()})` : ''}
          </span>
        </div>
      )}

      {/* Event Celebration Toast */}
      {toast && (
        <div className={`event-toast ${toast.kind}`} role="status" aria-live="assertive">
          {toast.text}
        </div>
      )}

      {/* Main Content */}
      {loading && !scoreboard ? (
        <div className="card">
          <div className="empty-state" style={{ padding: '48px 16px' }}>
            Connecting to Krikbuzz Live feed...
          </div>
        </div>
      ) : loadError ? (
        <div className="card">
          <div className="empty-state" style={{ padding: '40px 16px' }}>
            <p style={{ color: '#fca5a5', marginTop: 0 }}>{loadError}</p>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              Retry Connection
            </button>
          </div>
        </div>
      ) : scoreboard ? (
        <main>
          <Scoreboard scoreboard={scoreboard} />

          {/* Desktop 2-Column Broadcast Layout */}
          <div className="workspace-grid">
            {/* Primary Left Column */}
            <div>
              <div className="tabs desktop-only" role="tablist" aria-label="Match views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'commentary'}
                  className={`tab-btn ${leftTab === 'commentary' ? 'active' : ''}`}
                  onClick={() => setLeftTab('commentary')}
                >
                  <Radio size={14} /> Commentary
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'scorecard'}
                  className={`tab-btn ${leftTab === 'scorecard' ? 'active' : ''}`}
                  onClick={() => setLeftTab('scorecard')}
                >
                  <ClipboardList size={14} /> Full Scorecard
                </button>
                {user?.role === 'admin' && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === 'admin'}
                    className={`tab-btn ${leftTab === 'admin' ? 'active' : ''}`}
                    onClick={() => setLeftTab('admin')}
                  >
                    <Shield size={14} /> Admin Sim
                  </button>
                )}
              </div>

              <div className="desktop-only">
                {leftTab === 'commentary' && <BallFeed balls={balls} />}
                {leftTab === 'scorecard' && <Scorecard scoreboard={scoreboard} />}
                {leftTab === 'admin' && user?.role === 'admin' && (
                  <AdminPanel matchId={activeMatchId} isPaused={scoreboard.simulatorPaused} />
                )}
              </div>

              {/* Mobile Active View */}
              <div className="mobile-only stack-sm">
                {mobileTab === 'live' && (
                  <>
                    <BallFeed balls={balls} />
                    {user?.role === 'admin' && (
                      <AdminPanel matchId={activeMatchId} isPaused={scoreboard.simulatorPaused} />
                    )}
                  </>
                )}
                {mobileTab === 'predict' && (
                  <Predictions
                    matchId={activeMatchId}
                    scoreboard={scoreboard}
                    user={user}
                    predictions={predictions}
                    leaderboard={leaderboard}
                    onRequireAuth={() => setShowAuth(true)}
                    onPredicted={(p) => setPredictions((prev) => [p, ...prev])}
                  />
                )}
                {mobileTab === 'chat' && (
                  <FanChat
                    matchId={activeMatchId}
                    messages={chatMessages}
                    user={user}
                    onRequireAuth={() => setShowAuth(true)}
                  />
                )}
                {mobileTab === 'ask' && <AskMatch matchId={activeMatchId} />}
                {mobileTab === 'card' && <Scorecard scoreboard={scoreboard} />}
              </div>
            </div>

            {/* Right Interactive Rail (Desktop) */}
            <aside className="desktop-only" aria-label="Interactive match tools">
              <div className="tabs" role="tablist" aria-label="Fan engagement">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'predict'}
                  className={`tab-btn ${rightTab === 'predict' ? 'active' : ''}`}
                  onClick={() => setRightTab('predict')}
                >
                  <Target size={14} /> Predict
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'chat'}
                  className={`tab-btn ${rightTab === 'chat' ? 'active' : ''}`}
                  onClick={() => setRightTab('chat')}
                >
                  <MessageSquare size={14} /> Chat
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'ask'}
                  className={`tab-btn ${rightTab === 'ask' ? 'active' : ''}`}
                  onClick={() => setRightTab('ask')}
                >
                  <Sparkles size={14} /> Ask AI
                </button>
              </div>

              {rightTab === 'predict' && (
                <Predictions
                  matchId={activeMatchId}
                  scoreboard={scoreboard}
                  user={user}
                  predictions={predictions}
                  leaderboard={leaderboard}
                  onRequireAuth={() => setShowAuth(true)}
                  onPredicted={(p) => setPredictions((prev) => [p, ...prev])}
                />
              )}
              {rightTab === 'chat' && (
                <FanChat
                  matchId={activeMatchId}
                  messages={chatMessages}
                  user={user}
                  onRequireAuth={() => setShowAuth(true)}
                />
              )}
              {rightTab === 'ask' && <AskMatch matchId={activeMatchId} />}
            </aside>
          </div>
        </main>
      ) : null}

      {/* Mobile Bottom Tab Navigation */}
      <nav className="bottom-nav mobile-only" aria-label="Mobile navigation">
        {(
          [
            ['live', 'Live', Radio],
            ['predict', 'Predict', Target],
            ['chat', 'Chat', MessageSquare],
            ['ask', 'Ask AI', Sparkles],
            ['card', 'Scorecard', ClipboardList],
          ] as Array<[MobileTab, string, typeof Radio]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            className={`bottom-nav-btn ${mobileTab === id ? 'active' : ''}`}
            onClick={() => setMobileTab(id)}
          >
            <Icon size={18} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {showAuth && (
        <AuthModal onClose={() => setShowAuth(false)} onAuthenticated={(u) => setUser(u)} />
      )}
    </div>
  );
}

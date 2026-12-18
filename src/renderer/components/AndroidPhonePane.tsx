import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowLeft,
  Circle,
  Download,
  ExternalLink,
  Home,
  Info,
  Loader2,
  Play,
  Power,
  RefreshCw,
  Send,
  ShoppingBag,
  Smartphone,
  Square,
  Unlock,
} from 'lucide-react';
import type {
  AndroidAppInfo,
  AndroidPhoneStatus,
  AndroidScreenFrame,
} from '../../shared/types';

interface AndroidPhonePaneProps {
  status: AndroidPhoneStatus | null;
  active: boolean;
  onStatusChange?: (status: AndroidPhoneStatus) => void;
}

interface TapRipple {
  id: number;
  xPct: number;
  yPct: number;
}

const STATE_LABEL: Record<string, { text: string; badgeClass: string }> = {
  running: { text: 'Actief', badgeClass: 'green' },
  starting: { text: 'Opstarten…', badgeClass: 'warn' },
  installing: { text: 'Installeren…', badgeClass: 'warn' },
  stopped: { text: 'Uitgeschakeld', badgeClass: '' },
  not_installed: { text: 'Nog niet ingesteld', badgeClass: '' },
  error: { text: 'Fout', badgeClass: 'red' },
};

function cleanIpcError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '');
}

export const AndroidPhonePane: React.FC<AndroidPhonePaneProps> = ({
  status,
  active,
  onStatusChange,
}) => {
  const [frame, setFrame] = useState<AndroidScreenFrame | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [typeText, setTypeText] = useState('');
  const [appsOpen, setAppsOpen] = useState(false);
  const [apps, setApps] = useState<AndroidAppInfo[]>([]);
  const [ripples, setRipples] = useState<TapRipple[]>([]);
  const [showPlayTip, setShowPlayTip] = useState(true);
  const [kbdFocused, setKbdFocused] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const bezelRef = useRef<HTMLDivElement | null>(null);
  const frameInFlightRef = useRef(false);
  const swipeStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastWheelAtRef = useRef(0);
  const lastInteractionAtRef = useRef(0);
  const inputQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingCharsRef = useRef('');
  const flushTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const st = await window.kora.android.getStatus();
      onStatusChange?.(st);
    } catch {
      // ignore initial status race
    }
  }, [onStatusChange]);

  const fetchFrame = useCallback(async () => {
    if (frameInFlightRef.current) return;
    frameInFlightRef.current = true;
    try {
      const next = await window.kora.android.screenshot();
      if (next) {
        setFrame(next);
      }
    } catch {
      // ignore transient frame error during boot/shutdown
    } finally {
      frameInFlightRef.current = false;
    }
  }, []);

  const markInteraction = useCallback(() => {
    lastInteractionAtRef.current = Date.now();
  }, []);

  const enqueueInput = useCallback(
    (fn: () => Promise<void>) => {
      const next = inputQueueRef.current.then(async () => {
        try {
          setActionError(null);
          await fn();
          window.setTimeout(() => void fetchFrame(), 50);
        } catch (err) {
          setActionError(cleanIpcError(err));
        }
      });
      inputQueueRef.current = next.catch(() => undefined);
    },
    [fetchFrame]
  );

  const flushPendingText = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const chunk = pendingCharsRef.current;
    if (!chunk) return;
    pendingCharsRef.current = '';
    enqueueInput(() => window.kora.android.type(chunk, { pressEnter: false }));
  }, [enqueueInput]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!active || !status?.running) return;
    let cancelled = false;
    let timer: number | null = null;
    const loop = async () => {
      await fetchFrame();
      if (cancelled) return;
      const delay = Date.now() - lastInteractionAtRef.current < 2500 ? 130 : 380;
      timer = window.setTimeout(() => void loop(), delay);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [active, status?.running, fetchFrame]);

  const runAction = async (label: string, fn: () => Promise<unknown>) => {
    setActionError(null);
    setBusyAction(label);
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'state' in res) {
        onStatusChange?.(res as AndroidPhoneStatus);
      }
    } catch (err) {
      setActionError(cleanIpcError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const mapClientToPhoneCoords = (
    clientX: number,
    clientY: number
  ): { x: number; y: number; xPct: number; yPct: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const nativeW = frame?.width || status?.screenWidth || 1080;
    const nativeH = frame?.height || status?.screenHeight || 2400;
    return {
      x: Math.round(rx * nativeW),
      y: Math.round(ry * nativeH),
      xPct: rx * 100,
      yPct: ry * 100,
    };
  };

  const triggerRipple = (xPct: number, yPct: number) => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-4), { id, xPct, yPct }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 450);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!status?.running || e.button !== 0) return;
    bezelRef.current?.focus({ preventScroll: true });
    markInteraction();
    e.currentTarget.setPointerCapture(e.pointerId);
    swipeStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
  };

  const handleBezelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!status?.running || e.nativeEvent.isComposing) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      if (e.altKey) return;
      const lower = e.key.toLowerCase();
      if (lower === 'v') {
        e.preventDefault();
        markInteraction();
        flushPendingText();
        enqueueInput(async () => {
          const clip = await navigator.clipboard.readText();
          if (clip) {
            await window.kora.android.type(clip, { pressEnter: false });
          }
        });
      } else if (lower === 'a') {
        e.preventDefault();
        markInteraction();
        flushPendingText();
        enqueueInput(() => window.kora.android.pressKey('SELECT_ALL'));
      } else if (lower === 'c') {
        e.preventDefault();
        markInteraction();
        flushPendingText();
        enqueueInput(() => window.kora.android.pressKey('COPY'));
      } else if (lower === 'x') {
        e.preventDefault();
        markInteraction();
        flushPendingText();
        enqueueInput(() => window.kora.android.pressKey('CUT'));
      }
      return;
    }

    const specialKeyMap: Record<string, string> = {
      Backspace: 'DEL',
      Delete: 'DELETE',
      Enter: 'ENTER',
      Tab: 'TAB',
      Escape: 'BACK',
      ArrowUp: 'UP',
      ArrowDown: 'DOWN',
      ArrowLeft: 'LEFT',
      ArrowRight: 'RIGHT',
      Home: 'MOVE_HOME',
      End: 'MOVE_END',
    };
    const mapped = specialKeyMap[e.key];
    if (mapped) {
      e.preventDefault();
      markInteraction();
      flushPendingText();
      enqueueInput(() => window.kora.android.pressKey(mapped));
      return;
    }

    if (e.key.length === 1 && !e.altKey) {
      e.preventDefault();
      markInteraction();
      pendingCharsRef.current += e.key;
      if (pendingCharsRef.current.length >= 24) {
        flushPendingText();
      } else if (flushTimerRef.current === null) {
        flushTimerRef.current = window.setTimeout(flushPendingText, 55);
      }
    }
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || !status?.running) return;
    const p1 = mapClientToPhoneCoords(start.x, start.y);
    const p2 = mapClientToPhoneCoords(e.clientX, e.clientY);
    if (!p1 || !p2) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dist = Math.hypot(dx, dy);

    markInteraction();
    try {
      setActionError(null);
      if (dist < 8) {
        triggerRipple(p2.xPct, p2.yPct);
        await window.kora.android.tap(p2.x, p2.y);
      } else {
        const dur = Math.max(120, Math.min(900, Date.now() - start.time));
        await window.kora.android.swipe(p1.x, p1.y, p2.x, p2.y, dur);
      }
      window.setTimeout(() => void fetchFrame(), 50);
    } catch (err) {
      setActionError(cleanIpcError(err));
    }
  };

  const handleWheel = async (e: React.WheelEvent<HTMLDivElement>) => {
    if (!status?.running) return;
    const now = Date.now();
    if (now - lastWheelAtRef.current < 220) return;
    lastWheelAtRef.current = now;
    markInteraction();
    const w = frame?.width || status.screenWidth || 1080;
    const h = frame?.height || status.screenHeight || 2400;
    const cx = Math.round(w * 0.5);
    const scrollingDown = e.deltaY > 0;
    const y1 = Math.round(h * (scrollingDown ? 0.68 : 0.34));
    const y2 = Math.round(h * (scrollingDown ? 0.34 : 0.68));
    try {
      await window.kora.android.swipe(cx, y1, cx, y2, 260);
      window.setTimeout(() => void fetchFrame(), 50);
    } catch {
      // ignore transient wheel swipe failure
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = typeText;
    if (!val || !status?.running) return;
    setTypeText('');
    markInteraction();
    try {
      setActionError(null);
      await window.kora.android.type(val, { pressEnter: true });
      window.setTimeout(() => void fetchFrame(), 50);
    } catch (err) {
      setActionError(cleanIpcError(err));
    }
  };

  const handleToggleApps = async () => {
    if (appsOpen) {
      setAppsOpen(false);
      return;
    }
    setAppsOpen(true);
    try {
      const list = await window.kora.android.listApps();
      setApps(list);
    } catch (err) {
      setActionError(cleanIpcError(err));
    }
  };

  const stateInfo = STATE_LABEL[status?.state ?? 'not_installed'] ?? STATE_LABEL.not_installed;
  const nativeW = frame?.width || status?.screenWidth || 1080;
  const nativeH = frame?.height || status?.screenHeight || 2400;
  const hasLease = Boolean(status?.leaseOwnerAgentId);

  return (
    <div className="phone-pane">
      <div className="phone-toolbar">
        <div className="phone-toolbar-left">
          <Smartphone size={14} />
          <span className="phone-title">Gedeelde Telefoon</span>
          <span className={`badge-soft ${stateInfo.badgeClass}`}>{stateInfo.text}</span>
          {status?.currentPackage && status.running && (
            <span className="phone-pkg-chip" title={status.currentPackage}>
              {status.currentPackage}
            </span>
          )}
          {kbdFocused && status?.running && (
            <span className="badge-soft green" title="Toetsenbord van je laptop typt direct op de telefoon">
              Toetsenbord actief
            </span>
          )}
        </div>

        <div className="phone-toolbar-actions">
          <button
            type="button"
            className={`icon-btn phone-pill-btn ${status?.showWindow ? 'active' : ''}`}
            disabled={!status?.installed || busyAction !== null}
            onClick={() =>
              void runAction('window', () =>
                window.kora.android.setShowWindow(!(status?.showWindow ?? false))
              )
            }
            title="Toon of verberg het losse telefoonvenster"
          >
            <ExternalLink size={13} />
            <span>Los venster</span>
          </button>

          {status?.running || status?.state === 'starting' ? (
            <button
              type="button"
              className="icon-btn phone-pill-btn danger"
              disabled={busyAction !== null && busyAction !== 'start'}
              onClick={() => void runAction('stop', () => window.kora.android.stop())}
              title="Telefoon uitschakelen"
            >
              <Power size={13} />
              <span>Stop</span>
            </button>
          ) : status?.installed ? (
            <button
              type="button"
              className="icon-btn phone-pill-btn primary"
              disabled={busyAction !== null}
              onClick={() => void runAction('start', () => window.kora.android.start())}
              title="Gedeelde telefoon aanzetten"
            >
              {busyAction === 'start' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Play size={13} />
              )}
              <span>Start</span>
            </button>
          ) : null}
        </div>
      </div>

      {hasLease && (
        <div className="phone-lease-banner">
          <div className="phone-lease-info">
            <span className="status-dot running" />
            <span>
              In gebruik door <strong>{status?.leaseOwnerAgentName ?? status?.leaseOwnerAgentId}</strong>
              {status?.leaseReason ? ` · ${status.leaseReason}` : ''}
              {status && status.queueLength > 0 ? ` (+${status.queueLength} wachtend)` : ''}
            </span>
          </div>
          <button
            type="button"
            className="preset-pill"
            onClick={() => void runAction('release', () => window.kora.android.releaseLease())}
            title="Geef telefoon direct vrij voor andere agents"
          >
            <Unlock size={12} style={{ marginRight: 4, verticalAlign: '-2px' }} />
            Vrijgeven
          </button>
        </div>
      )}

      {(actionError || status?.lastError) && (
        <div className="phone-error-banner">
          <span>{actionError || status?.lastError}</span>
        </div>
      )}

      {status?.running && (
        <div className="phone-quick-bar">
          <button
            type="button"
            className="preset-pill"
            onClick={() =>
              void runAction('play', () => window.kora.android.openPlayStore()).then(() =>
                void fetchFrame()
              )
            }
          >
            <ShoppingBag size={12} style={{ marginRight: 5, verticalAlign: '-2px' }} />
            Play Store
          </button>
          <button
            type="button"
            className="preset-pill"
            onClick={() =>
              void runAction('pawns', () => window.kora.android.openApp('Pawns.app')).then(() =>
                void fetchFrame()
              )
            }
          >
            Pawns.app
          </button>
          <button
            type="button"
            className={`preset-pill ${appsOpen ? 'active-pill' : ''}`}
            onClick={() => void handleToggleApps()}
          >
            <AppWindow size={12} style={{ marginRight: 5, verticalAlign: '-2px' }} />
            Apps
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ marginLeft: 'auto' }}
            onClick={() => void fetchFrame()}
            title="Scherm nu verversen"
          >
            <RefreshCw size={13} />
          </button>
        </div>
      )}

      {appsOpen && status?.running && (
        <div className="phone-apps-drawer">
          {apps.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Geen apps geladen…</span>
          ) : (
            apps.map((app) => (
              <button
                key={app.packageName}
                type="button"
                className="preset-pill"
                onClick={() => {
                  setAppsOpen(false);
                  void runAction('open-app', () => window.kora.android.openApp(app.packageName)).then(
                    () => void fetchFrame()
                  );
                }}
                title={app.packageName}
              >
                {app.label || app.packageName}
              </button>
            ))
          )}
        </div>
      )}

      <div className="phone-stage">
        {!status?.installed || status.state === 'installing' || status.state === 'not_installed' ? (
          <div className="phone-setup-card">
            <div className="phone-setup-icon">
              {status?.state === 'installing' ? (
                <Loader2 size={28} className="spin" />
              ) : (
                <Smartphone size={28} />
              )}
            </div>
            <h3>Gedeelde Kora Telefoon</h3>
            <p>
              Eén gedeelde virtuele Android telefoon met gecertificeerde Google Play Store. Alle
              agents delen automatisch deze telefoon voor apps zoals Pawns.app, WhatsApp en
              Instagram.
            </p>

            {status?.state === 'installing' ? (
              <div className="phone-setup-progress">
                <div className="phone-progress-bar">
                  <div
                    className="phone-progress-fill"
                    style={{ width: `${Math.max(5, status.setupPercent ?? 10)}%` }}
                  />
                </div>
                <span className="phone-setup-msg">
                  {status.setupMessage || 'Telefoon voorbereiden…'}{' '}
                  {typeof status.setupPercent === 'number' ? `(${status.setupPercent}%)` : ''}
                </span>
              </div>
            ) : (
              <button
                type="button"
                className="btn-primary phone-setup-btn"
                disabled={busyAction !== null}
                onClick={() => void runAction('setup', () => window.kora.android.setup())}
              >
                <Download size={15} />
                <span>Telefoon instellen (1 klik)</span>
              </button>
            )}
          </div>
        ) : !status.running ? (
          <div className="phone-setup-card">
            <div className="phone-setup-icon">
              {status.state === 'starting' ? (
                <Loader2 size={28} className="spin" />
              ) : (
                <Smartphone size={28} />
              )}
            </div>
            <h3>
              {status.state === 'starting'
                ? 'Telefoon wordt opgestart…'
                : 'Gedeelde telefoon staat uit'}
            </h3>
            <p>
              {status.state === 'starting'
                ? status.setupMessage ||
                  'Een ogenblik geduld terwijl het Android-systeem en Play Services opstarten.'
                : 'Klik op Start of laat een agent een telefoon-opdracht uitvoeren om automatisch op te starten.'}
            </p>
            {status.state !== 'starting' && (
              <button
                type="button"
                className="btn-primary phone-setup-btn"
                disabled={busyAction !== null}
                onClick={() => void runAction('start', () => window.kora.android.start())}
              >
                <Play size={15} />
                <span>Telefoon starten</span>
              </button>
            )}
          </div>
        ) : (
          <div className="phone-live-wrapper">
            {showPlayTip && (
              <div className="phone-tip-banner">
                <Info size={13} />
                <span>
                  Klik op het scherm om direct met je laptop-toetsenbord te typen (incl. Ctrl+V,
                  Enter, Backspace), of open &ldquo;Los venster&rdquo; voor 60 FPS.
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowPlayTip(false)}
                  title="Verberg tip"
                >
                  ×
                </button>
              </div>
            )}

            <div
              ref={bezelRef}
              tabIndex={status?.running ? 0 : -1}
              className={`phone-bezel${kbdFocused ? ' kbd-focused' : ''}`}
              style={{ aspectRatio: `${nativeW} / ${nativeH}` }}
              onFocus={() => setKbdFocused(true)}
              onBlur={() => {
                flushPendingText();
                setKbdFocused(false);
              }}
              onKeyDown={handleBezelKeyDown}
              onPointerDown={handlePointerDown}
              onPointerUp={(e) => void handlePointerUp(e)}
              onWheel={(e) => void handleWheel(e)}
            >
              {frame ? (
                <img
                  ref={imgRef}
                  src={frame.dataUrl}
                  alt="Gedeeld Android scherm"
                  className="phone-screen-img"
                  draggable={false}
                />
              ) : (
                <div className="phone-frame-loading">
                  <Loader2 size={22} className="spin" />
                  <span>Scherm laden…</span>
                </div>
              )}

              {ripples.map((r) => (
                <span
                  key={r.id}
                  className="phone-tap-ripple"
                  style={{ left: `${r.xPct}%`, top: `${r.yPct}%` }}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {status?.running && (
        <div className="phone-bottom-controls">
          <form className="phone-type-form" onSubmit={(e) => void handleSendText(e)}>
            <input
              type="text"
              className="phone-type-input"
              value={typeText}
              onChange={(e) => setTypeText(e.target.value)}
              placeholder="Typ tekst naar actief invoerveld op telefoon…"
            />
            <button type="submit" className="icon-btn" title="Verstuur tekst + Enter">
              <Send size={13} />
            </button>
          </form>

          <div className="phone-nav-keys">
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                markInteraction();
                void window.kora.android.pressKey('back').then(() => window.setTimeout(() => void fetchFrame(), 50));
              }}
              title="Terug"
            >
              <ArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                markInteraction();
                void window.kora.android.pressKey('home').then(() => window.setTimeout(() => void fetchFrame(), 50));
              }}
              title="Home"
            >
              <Home size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                markInteraction();
                void window.kora.android.pressKey('recents').then(() => window.setTimeout(() => void fetchFrame(), 50));
              }}
              title="Recente apps"
            >
              <Square size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                markInteraction();
                void window.kora.android.pressKey('enter').then(() => window.setTimeout(() => void fetchFrame(), 50));
              }}
              title="Enter"
            >
              <Circle size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

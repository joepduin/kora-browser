import crypto from 'node:crypto';
import {
  BrowserWindow,
  WebContentsView,
  type BrowserWindowConstructorOptions,
  type HandlerDetails,
  type WebContents,
} from 'electron';
import type { BrowserBounds, TabInfo, TabsChangedEvent } from '../../shared/types';
import { CdpDriver } from './CdpDriver';

type CreateWindowOptions = BrowserWindowConstructorOptions & {
  webContents?: WebContents;
};

interface TabEntry {
  id: string;
  view: WebContentsView;
  driver: CdpDriver;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  createdAt: number;
  isPopup: boolean;
  openerTabId?: string;
}

interface AgentBrowserSession {
  agentId: string;
  partition: string;
  tabs: TabEntry[];
  activeTabId: string | null;
}

function isBlankUrl(raw?: string | null): boolean {
  if (!raw) return true;
  const trimmed = raw.trim().toLowerCase();
  return trimmed === '' || trimmed === 'about:blank' || trimmed === 'about:blank#blocked';
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'about:blank') return 'about:blank';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.startsWith('data:')) {
    return trimmed;
  }
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[^\s]+\.[^\s]+/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}

export class AgentBrowserManager {
  private readonly mainWindow: BrowserWindow;
  private readonly sessions = new Map<string, AgentBrowserSession>();
  private readonly onTabsChanged: (event: TabsChangedEvent) => void;

  private displayedAgentId: string | null = null;
  private viewportBounds: BrowserBounds = { x: 0, y: 0, width: 900, height: 700 };
  private browserPaneVisible = true;
  private overlayHidden = false;

  constructor(
    mainWindow: BrowserWindow,
    onTabsChanged: (event: TabsChangedEvent) => void
  ) {
    this.mainWindow = mainWindow;
    this.onTabsChanged = onTabsChanged;
  }

  private getDefaultWebPreferences(
    partition: string
  ): NonNullable<BrowserWindowConstructorOptions['webPreferences']> {
    return {
      partition,
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    };
  }

  private getHiddenBounds(): BrowserBounds {
    const w = Math.max(1024, Math.round(this.viewportBounds.width) || 1024);
    const h = Math.max(700, Math.round(this.viewportBounds.height) || 700);
    return { x: 0, y: 0, width: w, height: h };
  }

  private pruneDestroyedTabs(session: AgentBrowserSession): boolean {
    let changed = false;
    for (let i = session.tabs.length - 1; i >= 0; i--) {
      const tab = session.tabs[i];
      if (tab.view.webContents.isDestroyed()) {
        session.tabs.splice(i, 1);
        try {
          if (!this.mainWindow.isDestroyed()) {
            this.mainWindow.contentView.removeChildView(tab.view);
          }
        } catch {
          // ignore cleanup error
        }
        changed = true;
      }
    }
    if (
      session.activeTabId &&
      !session.tabs.some((t) => t.id === session.activeTabId)
    ) {
      session.activeTabId = session.tabs[0]?.id ?? null;
      changed = true;
    }
    return changed;
  }

  private syncAllViewVisibility(): void {
    if (this.mainWindow.isDestroyed()) return;

    const showActive =
      this.browserPaneVisible &&
      !this.overlayHidden &&
      Boolean(this.displayedAgentId) &&
      this.viewportBounds.width > 10 &&
      this.viewportBounds.height > 10;

    const visibleBounds: BrowserBounds = {
      x: Math.round(this.viewportBounds.x),
      y: Math.round(this.viewportBounds.y),
      width: Math.max(100, Math.round(this.viewportBounds.width)),
      height: Math.max(100, Math.round(this.viewportBounds.height)),
    };
    const hiddenBounds = this.getHiddenBounds();

    for (const session of this.sessions.values()) {
      for (const tab of session.tabs) {
        if (tab.view.webContents.isDestroyed()) continue;
        const shouldShow =
          showActive &&
          session.agentId === this.displayedAgentId &&
          tab.id === session.activeTabId;

        if (shouldShow) {
          // Bring visible view to top of contentView z-order cleanly
          try {
            this.mainWindow.contentView.addChildView(tab.view);
          } catch {
            // already child
          }
          tab.view.setBounds(visibleBounds);
          tab.view.setVisible(true);
        } else {
          tab.view.setBounds(hiddenBounds);
          tab.view.setVisible(false);
        }
      }
    }
  }

  setDisplayState(state: {
    displayedAgentId: string | null;
    bounds: BrowserBounds;
    visible: boolean;
    overlayHidden: boolean;
  }): void {
    this.displayedAgentId = state.displayedAgentId;
    this.viewportBounds = state.bounds;
    this.browserPaneVisible = state.visible;
    this.overlayHidden = state.overlayHidden;
    this.syncAllViewVisibility();
  }

  private buildTabInfoList(session: AgentBrowserSession): TabInfo[] {
    return session.tabs.map((tab) => {
      const wc = tab.view.webContents;
      const alive = !wc.isDestroyed();
      const history = alive ? wc.navigationHistory : null;
      return {
        id: tab.id,
        title: tab.title || 'Nieuw tabblad',
        url: tab.url || 'about:blank',
        favicon: tab.favicon,
        loading: tab.loading,
        canGoBack: history ? history.canGoBack() : false,
        canGoForward: history ? history.canGoForward() : false,
      };
    });
  }

  private emitTabs(session: AgentBrowserSession): void {
    this.onTabsChanged({
      agentId: session.agentId,
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    });
  }

  ensureSession(agentId: string, startupUrl = 'about:blank'): {
    tabs: TabInfo[];
    activeTabId: string | null;
  } {
    let session = this.sessions.get(agentId);
    if (!session) {
      session = {
        agentId,
        partition: `persist:agent-${agentId}`,
        tabs: [],
        activeTabId: null,
      };
      this.sessions.set(agentId, session);
    } else {
      this.pruneDestroyedTabs(session);
    }

    if (session.tabs.length === 0) {
      return this.openTabSync(agentId, startupUrl);
    }

    return {
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    };
  }

  private attachTabView(
    session: AgentBrowserSession,
    view: WebContentsView,
    opts: {
      initialUrl: string;
      activate: boolean;
      openerTabId?: string;
      isPopup: boolean;
      loadInitialUrl: boolean;
      fallbackReferrer?: HandlerDetails['referrer'];
      hasPostBody?: boolean;
    }
  ): TabEntry {
    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.contentView.addChildView(view);
    }
    view.setBackgroundColor('#ffffff');
    view.setBounds(this.getHiddenBounds());
    view.setVisible(false);

    const wc = view.webContents;
    const tabId = `tab-${crypto.randomUUID().slice(0, 8)}`;
    const normalized = normalizeUrl(opts.initialUrl);
    const currentWcUrl = !wc.isDestroyed() ? wc.getURL() : '';
    const effectiveUrl = !isBlankUrl(currentWcUrl) ? currentWcUrl : normalized;

    const entry: TabEntry = {
      id: tabId,
      view,
      driver: new CdpDriver(wc),
      title: isBlankUrl(effectiveUrl) ? 'Nieuw tabblad' : effectiveUrl,
      url: effectiveUrl,
      loading: !isBlankUrl(effectiveUrl) || (!wc.isDestroyed() && wc.isLoading()),
      createdAt: Date.now(),
      isPopup: opts.isPopup,
      openerTabId: opts.openerTabId,
    };

    let hasSeenNavigation = !isBlankUrl(currentWcUrl);
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    wc.setWindowOpenHandler((details: HandlerDetails) => {
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: this.getDefaultWebPreferences(session.partition),
        },
        createWindow: (options) => {
          const optsWithWc = options as CreateWindowOptions;
          const adoptedWc = optsWithWc.webContents;
          const childView =
            adoptedWc && !adoptedWc.isDestroyed()
              ? new WebContentsView({ webContents: adoptedWc })
              : new WebContentsView({
                  webPreferences: {
                    ...(options.webPreferences ?? {}),
                    ...this.getDefaultWebPreferences(session.partition),
                  },
                });
          const childUrl = details.url ? normalizeUrl(details.url) : 'about:blank';
          const activate = details.disposition !== 'background-tab';
          this.attachTabView(session, childView, {
            initialUrl: childUrl,
            activate,
            openerTabId: entry.id,
            isPopup: true,
            loadInitialUrl: false,
            fallbackReferrer: details.referrer,
            hasPostBody: Boolean(details.postBody),
          });
          return childView.webContents;
        },
      };
    });

    wc.on('will-prevent-unload', (e) => {
      e.preventDefault();
    });

    wc.on('did-start-navigation', (details, legacyUrl, _isInPlace, legacyIsMainFrame) => {
      const navUrl = details?.url || legacyUrl;
      const isMain =
        typeof details?.isMainFrame === 'boolean'
          ? details.isMainFrame
          : legacyIsMainFrame !== false;
      const isSameDoc = Boolean(details?.isSameDocument);
      if (isMain && navUrl) {
        if (!isBlankUrl(navUrl)) {
          hasSeenNavigation = true;
          entry.url = navUrl;
        } else if (!hasSeenNavigation && isBlankUrl(entry.url)) {
          entry.url = navUrl;
        }
        if (!isSameDoc) {
          entry.loading = true;
        }
        this.emitTabs(session);
      }
    });

    wc.on('did-redirect-navigation', (details, legacyUrl, _isInPlace, legacyIsMainFrame) => {
      const navUrl = details?.url || legacyUrl;
      const isMain =
        typeof details?.isMainFrame === 'boolean'
          ? details.isMainFrame
          : legacyIsMainFrame !== false;
      if (isMain && navUrl) {
        if (!isBlankUrl(navUrl)) {
          hasSeenNavigation = true;
        }
        entry.url = navUrl;
        this.emitTabs(session);
      }
    });

    wc.on('did-start-loading', () => {
      if (!wc.isDestroyed() && !isBlankUrl(wc.getURL())) {
        hasSeenNavigation = true;
      }
      entry.loading = true;
      this.emitTabs(session);
    });

    wc.on('did-stop-loading', () => {
      entry.loading = false;
      if (!wc.isDestroyed()) {
        entry.url = wc.getURL() || entry.url;
        entry.title = wc.getTitle() || entry.url || 'Nieuw tabblad';
      }
      this.emitTabs(session);
    });

    wc.on('page-title-updated', (_e, title) => {
      entry.title = title || entry.url || 'Nieuw tabblad';
      this.emitTabs(session);
    });

    wc.on('did-navigate', (_e, navUrl) => {
      if (!isBlankUrl(navUrl)) {
        hasSeenNavigation = true;
      }
      entry.url = navUrl;
      this.emitTabs(session);
    });

    wc.on('did-navigate-in-page', (_e, navUrl) => {
      entry.url = navUrl;
      this.emitTabs(session);
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      if (favicons.length > 0) {
        entry.favicon = favicons[0];
        this.emitTabs(session);
      }
    });

    wc.on('destroyed', () => {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (this.sessions.get(session.agentId) !== session) return;
      const idx = session.tabs.findIndex((t) => t.id === entry.id);
      if (idx === -1) return;
      session.tabs.splice(idx, 1);
      try {
        if (!this.mainWindow.isDestroyed()) {
          this.mainWindow.contentView.removeChildView(entry.view);
        }
      } catch {
        // ignore cleanup errors
      }

      if (session.activeTabId === entry.id) {
        const openerTab = entry.openerTabId
          ? session.tabs.find(
              (t) => t.id === entry.openerTabId && !t.view.webContents.isDestroyed()
            )
          : undefined;
        const fallbackTab = session.tabs[Math.min(idx, session.tabs.length - 1)];
        session.activeTabId = (openerTab ?? fallbackTab)?.id ?? null;
      }

      if (session.tabs.length === 0) {
        this.openTabSync(session.agentId, 'about:blank');
        return;
      }

      this.syncAllViewVisibility();
      this.emitTabs(session);
    });

    session.tabs.push(entry);
    if (opts.activate || !session.activeTabId) {
      session.activeTabId = tabId;
    }

    if (opts.loadInitialUrl) {
      void wc.loadURL(normalized !== 'about:blank' ? normalized : 'about:blank').catch(() => undefined);
    } else if (opts.isPopup && !isBlankUrl(normalized) && !opts.hasPostBody) {
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (
          !wc.isDestroyed() &&
          !hasSeenNavigation &&
          !wc.isLoading() &&
          isBlankUrl(wc.getURL())
        ) {
          const loadOpts = opts.fallbackReferrer?.url
            ? { httpReferrer: opts.fallbackReferrer }
            : undefined;
          void wc.loadURL(normalized, loadOpts).catch(() => undefined);
        }
      }, 250);
    }

    this.syncAllViewVisibility();
    this.emitTabs(session);
    return entry;
  }

  private openTabSync(
    agentId: string,
    url = 'about:blank'
  ): { tabs: TabInfo[]; activeTabId: string | null } {
    let session = this.sessions.get(agentId);
    if (!session) {
      session = {
        agentId,
        partition: `persist:agent-${agentId}`,
        tabs: [],
        activeTabId: null,
      };
      this.sessions.set(agentId, session);
    }

    const view = new WebContentsView({
      webPreferences: this.getDefaultWebPreferences(session.partition),
    });

    this.attachTabView(session, view, {
      initialUrl: url,
      activate: true,
      isPopup: false,
      loadInitialUrl: true,
    });

    return {
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    };
  }

  async openTab(
    agentId: string,
    url = 'about:blank'
  ): Promise<{ tabs: TabInfo[]; activeTabId: string | null }> {
    const res = this.openTabSync(agentId, url);
    if (url && url !== 'about:blank') {
      await this.waitForLoad(agentId, res.activeTabId ?? undefined, 8000);
    }
    return {
      tabs: this.listTabs(agentId),
      activeTabId: this.getActiveTabId(agentId),
    };
  }

  switchTab(
    agentId: string,
    tabId: string
  ): { tabs: TabInfo[]; activeTabId: string | null } {
    const session = this.sessions.get(agentId);
    if (!session) throw new Error('Browser-sessie niet gevonden.');
    this.pruneDestroyedTabs(session);
    if (!session.tabs.some((t) => t.id === tabId)) {
      throw new Error(`Tabblad ${tabId} niet gevonden.`);
    }
    session.activeTabId = tabId;
    this.syncAllViewVisibility();
    this.emitTabs(session);
    return {
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    };
  }

  closeTab(
    agentId: string,
    tabId: string
  ): { tabs: TabInfo[]; activeTabId: string | null } {
    const session = this.sessions.get(agentId);
    if (!session) return { tabs: [], activeTabId: null };
    this.pruneDestroyedTabs(session);
    const idx = session.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) {
      return {
        tabs: this.buildTabInfoList(session),
        activeTabId: session.activeTabId,
      };
    }

    const [removed] = session.tabs.splice(idx, 1);
    try {
      if (!this.mainWindow.isDestroyed()) {
        this.mainWindow.contentView.removeChildView(removed.view);
      }
      if (!removed.view.webContents.isDestroyed()) {
        removed.view.webContents.close();
      }
    } catch {
      // ignore cleanup errors
    }

    if (session.activeTabId === tabId) {
      const openerTab = removed.openerTabId
        ? session.tabs.find(
            (t) => t.id === removed.openerTabId && !t.view.webContents.isDestroyed()
          )
        : undefined;
      const nextTab = session.tabs[Math.min(idx, session.tabs.length - 1)];
      session.activeTabId = (openerTab ?? nextTab)?.id ?? null;
    }

    if (session.tabs.length === 0) {
      return this.openTabSync(agentId, 'about:blank');
    }

    this.syncAllViewVisibility();
    this.emitTabs(session);
    return {
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    };
  }

  private getTabEntry(agentId: string, tabId?: string): TabEntry {
    let session = this.sessions.get(agentId);
    if (session) {
      const pruned = this.pruneDestroyedTabs(session);
      if (pruned && session.tabs.length > 0) {
        this.syncAllViewVisibility();
        this.emitTabs(session);
      }
    }
    if (!session || session.tabs.length === 0) {
      this.ensureSession(agentId);
      session = this.sessions.get(agentId)!;
    }
    const targetId = tabId ?? session.activeTabId ?? session.tabs[0]?.id;
    const entry = session.tabs.find((t) => t.id === targetId) ?? session.tabs[0];
    if (!entry) throw new Error('Geen actief tabblad gevonden.');
    return entry;
  }

  getActiveTabId(agentId: string): string | null {
    return this.sessions.get(agentId)?.activeTabId ?? null;
  }

  listTabs(agentId: string): TabInfo[] {
    const session = this.sessions.get(agentId);
    if (!session) return [];
    const pruned = this.pruneDestroyedTabs(session);
    if (pruned) {
      this.syncAllViewVisibility();
      this.emitTabs(session);
    }
    return this.buildTabInfoList(session);
  }

  getCurrentUrl(agentId: string, tabId?: string): string {
    const session = this.sessions.get(agentId);
    if (!session) return 'about:blank';
    this.pruneDestroyedTabs(session);
    if (session.tabs.length === 0) return 'about:blank';
    const entry = this.getTabEntry(agentId, tabId);
    if (entry.view.webContents.isDestroyed()) return entry.url;
    return entry.view.webContents.getURL() || entry.url;
  }

  getCdpDriver(agentId: string, tabId?: string): CdpDriver {
    this.ensureSession(agentId);
    const entry = this.getTabEntry(agentId, tabId);
    return entry.driver;
  }

  private waitUntilStopLoading(wc: WebContents, maxMs: number): Promise<void> {
    if (wc.isDestroyed() || !wc.isLoading() || maxMs <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        wc.removeListener('did-stop-loading', finish);
        wc.removeListener('did-fail-load', finish);
        wc.removeListener('destroyed', finish);
        resolve();
      };
      const timer = setTimeout(finish, maxMs);
      wc.once('did-stop-loading', finish);
      wc.once('did-fail-load', finish);
      wc.once('destroyed', finish);
    });
  }

  private waitForPopupNavigationStart(wc: WebContents, maxMs: number): Promise<void> {
    if (wc.isDestroyed() || wc.isLoading() || !isBlankUrl(wc.getURL()) || maxMs <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      let checkingDom = false;

      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(pollTimer);
        wc.removeListener('did-start-loading', onStartLoading);
        wc.removeListener('did-start-navigation', onStartNav);
        wc.removeListener('did-redirect-navigation', onStartNav);
        wc.removeListener('did-navigate', onNavigate);
        wc.removeListener('destroyed', onDestroyed);
        resolve();
      };

      const onStartLoading = () => finish();
      const onStartNav = (
        details: { url?: string; isMainFrame?: boolean },
        legacyUrl?: string,
        _inPlace?: boolean,
        legacyMain?: boolean
      ) => {
        const navUrl = details?.url || legacyUrl;
        const isMain =
          typeof details?.isMainFrame === 'boolean'
            ? details.isMainFrame
            : legacyMain !== false;
        if (isMain && !isBlankUrl(navUrl)) {
          finish();
        }
      };
      const onNavigate = (_e: unknown, navUrl: string) => {
        if (!isBlankUrl(navUrl)) {
          finish();
        }
      };
      const onDestroyed = () => finish();

      const timer = setTimeout(finish, maxMs);
      const pollTimer = setInterval(() => {
        if (done) return;
        if (wc.isDestroyed() || wc.isLoading() || !isBlankUrl(wc.getURL())) {
          finish();
          return;
        }
        if (!checkingDom && typeof wc.executeJavaScript === 'function') {
          checkingDom = true;
          void wc
            .executeJavaScript(
              "Boolean(document.body && (document.body.innerText.trim().length > 0 || document.querySelector('form,input,button,a,iframe')))"
            )
            .then((hasDom) => {
              checkingDom = false;
              if (hasDom) finish();
            })
            .catch(() => {
              checkingDom = false;
            });
        }
      }, 200);

      wc.on('did-start-loading', onStartLoading);
      wc.on('did-start-navigation', onStartNav);
      wc.on('did-redirect-navigation', onStartNav);
      wc.on('did-navigate', onNavigate);
      wc.on('destroyed', onDestroyed);
    });
  }

  async waitForLoad(agentId: string, tabId?: string, timeoutMs = 8000): Promise<void> {
    const entry = this.getTabEntry(agentId, tabId);
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) return;

    const deadline = Date.now() + timeoutMs;

    // Phase 1: Wait for deferred SPA navigation on freshly opened about:blank popups
    if (
      !wc.isLoading() &&
      isBlankUrl(wc.getURL()) &&
      entry.isPopup &&
      Date.now() - entry.createdAt < 10_000
    ) {
      const waitMs = Math.min(Math.max(100, deadline - Date.now()), 4500);
      await this.waitForPopupNavigationStart(wc, waitMs);
    }

    if (wc.isDestroyed()) return;

    // Phase 2: Wait for active loading to complete
    if (wc.isLoading() && deadline > Date.now()) {
      await this.waitUntilStopLoading(wc, deadline - Date.now());
    }

    // Phase 3: Follow immediate chained client-side redirect hops on popups/blank tabs
    if (
      !wc.isDestroyed() &&
      ((entry.isPopup && Date.now() - entry.createdAt < 30_000) || isBlankUrl(wc.getURL()))
    ) {
      for (let hop = 0; hop < 3; hop++) {
        const remaining = deadline - Date.now();
        if (wc.isDestroyed() || remaining <= 200) break;

        const startedRedirect = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (started: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            wc.removeListener('did-start-loading', onLoad);
            wc.removeListener('did-start-navigation', onNav);
            wc.removeListener('destroyed', onDestroyed);
            resolve(started);
          };
          const onLoad = () => finish(true);
          const onNav = (
            details: { isMainFrame?: boolean; isSameDocument?: boolean },
            _legacyUrl?: string,
            _inPlace?: boolean,
            legacyMain?: boolean
          ) => {
            const isMain =
              typeof details?.isMainFrame === 'boolean'
                ? details.isMainFrame
                : legacyMain !== false;
            if (isMain && !details?.isSameDocument) {
              finish(true);
            }
          };
          const onDestroyed = () => finish(false);

          const timer = setTimeout(() => {
            finish(!wc.isDestroyed() && wc.isLoading());
          }, Math.min(150, remaining));

          wc.on('did-start-loading', onLoad);
          wc.on('did-start-navigation', onNav);
          wc.on('destroyed', onDestroyed);
        });

        if (!startedRedirect || wc.isDestroyed()) break;
        const leftAfterRedirect = deadline - Date.now();
        if (leftAfterRedirect > 0 && wc.isLoading()) {
          await this.waitUntilStopLoading(wc, leftAfterRedirect);
        }
      }
    }
  }

  async navigate(agentId: string, rawUrl: string, tabId?: string): Promise<string> {
    this.ensureSession(agentId);
    const entry = this.getTabEntry(agentId, tabId);
    const targetUrl = normalizeUrl(rawUrl);
    entry.url = targetUrl;
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) throw new Error('Tabblad is gesloten.');
    try {
      await wc.loadURL(targetUrl);
    } catch (err) {
      // Ignore ERR_ABORTED when redirected cleanly
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('ERR_ABORTED')) {
        throw err;
      }
    }
    await this.waitForLoad(agentId, entry.id, 6000);
    return wc.getURL() || targetUrl;
  }

  goBack(agentId: string): void {
    const entry = this.getTabEntry(agentId);
    if (entry.view.webContents.isDestroyed()) return;
    const nav = entry.view.webContents.navigationHistory;
    if (nav.canGoBack()) nav.goBack();
  }

  goForward(agentId: string): void {
    const entry = this.getTabEntry(agentId);
    if (entry.view.webContents.isDestroyed()) return;
    const nav = entry.view.webContents.navigationHistory;
    if (nav.canGoForward()) nav.goForward();
  }

  reload(agentId: string): void {
    const entry = this.getTabEntry(agentId);
    if (entry.view.webContents.isDestroyed()) return;
    entry.view.webContents.reload();
  }

  async hideAllCursors(agentId: string): Promise<void> {
    const session = this.sessions.get(agentId);
    if (!session) return;
    await Promise.all(
      session.tabs
        .filter((t) => !t.view.webContents.isDestroyed())
        .map((t) => t.driver.hideCursorOverlay())
    );
  }

  destroyAgentSession(agentId: string): void {
    const session = this.sessions.get(agentId);
    if (!session) return;
    const tabsToClose = session.tabs.splice(0);
    session.activeTabId = null;
    this.sessions.delete(agentId);
    for (const tab of tabsToClose) {
      try {
        if (!this.mainWindow.isDestroyed()) {
          this.mainWindow.contentView.removeChildView(tab.view);
        }
        if (!tab.view.webContents.isDestroyed()) {
          tab.view.webContents.close();
        }
      } catch {
        // ignore
      }
    }
  }

  destroyAll(): void {
    for (const agentId of Array.from(this.sessions.keys())) {
      this.destroyAgentSession(agentId);
    }
  }
}

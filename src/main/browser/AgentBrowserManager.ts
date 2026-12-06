import crypto from 'node:crypto';
import { BrowserWindow, WebContentsView } from 'electron';
import type { BrowserBounds, TabInfo, TabsChangedEvent } from '../../shared/types';
import { CdpDriver } from './CdpDriver';

interface TabEntry {
  id: string;
  view: WebContentsView;
  driver: CdpDriver;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
}

interface AgentBrowserSession {
  agentId: string;
  partition: string;
  tabs: TabEntry[];
  activeTabId: string | null;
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

  private getHiddenBounds(): BrowserBounds {
    const w = Math.max(1024, Math.round(this.viewportBounds.width) || 1024);
    const h = Math.max(700, Math.round(this.viewportBounds.height) || 700);
    return { x: 0, y: 0, width: w, height: h };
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
    }

    if (session.tabs.length === 0) {
      return this.openTabSync(agentId, startupUrl);
    }

    return {
      tabs: this.buildTabInfoList(session),
      activeTabId: session.activeTabId,
    };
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
      webPreferences: {
        partition: session.partition,
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.contentView.addChildView(view);
    }
    view.setBackgroundColor('#ffffff');
    view.setBounds(this.getHiddenBounds());
    view.setVisible(false);

    const tabId = `tab-${crypto.randomUUID().slice(0, 8)}`;
    const normalized = normalizeUrl(url);
    const entry: TabEntry = {
      id: tabId,
      view,
      driver: new CdpDriver(view.webContents),
      title: normalized === 'about:blank' ? 'Nieuw tabblad' : normalized,
      url: normalized,
      loading: normalized !== 'about:blank',
    };

    const wc = view.webContents;
    wc.setWindowOpenHandler((details) => {
      if (details.url) {
        this.openTabSync(agentId, details.url);
      }
      return { action: 'deny' };
    });
    wc.on('will-prevent-unload', (e) => {
      e.preventDefault();
    });

    wc.on('did-start-loading', () => {
      entry.loading = true;
      this.emitTabs(session!);
    });
    wc.on('did-stop-loading', () => {
      entry.loading = false;
      entry.url = wc.getURL() || entry.url;
      entry.title = wc.getTitle() || entry.url || 'Nieuw tabblad';
      this.emitTabs(session!);
    });
    wc.on('page-title-updated', (_e, title) => {
      entry.title = title || entry.url;
      this.emitTabs(session!);
    });
    wc.on('did-navigate', (_e, navUrl) => {
      entry.url = navUrl;
      this.emitTabs(session!);
    });
    wc.on('did-navigate-in-page', (_e, navUrl) => {
      entry.url = navUrl;
      this.emitTabs(session!);
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      if (favicons.length > 0) {
        entry.favicon = favicons[0];
        this.emitTabs(session!);
      }
    });

    session.tabs.push(entry);
    session.activeTabId = tabId;

    if (normalized !== 'about:blank') {
      void wc.loadURL(normalized).catch(() => undefined);
    } else {
      void wc.loadURL('about:blank').catch(() => undefined);
    }

    this.syncAllViewVisibility();
    this.emitTabs(session);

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
      const nextTab = session.tabs[Math.min(idx, session.tabs.length - 1)];
      session.activeTabId = nextTab?.id ?? null;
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
    const session = this.sessions.get(agentId);
    if (!session || session.tabs.length === 0) {
      this.ensureSession(agentId);
    }
    const s = this.sessions.get(agentId)!;
    const targetId = tabId ?? s.activeTabId ?? s.tabs[0]?.id;
    const entry = s.tabs.find((t) => t.id === targetId) ?? s.tabs[0];
    if (!entry) throw new Error('Geen actief tabblad gevonden.');
    return entry;
  }

  getActiveTabId(agentId: string): string | null {
    return this.sessions.get(agentId)?.activeTabId ?? null;
  }

  listTabs(agentId: string): TabInfo[] {
    const session = this.sessions.get(agentId);
    if (!session) return [];
    return this.buildTabInfoList(session);
  }

  getCurrentUrl(agentId: string, tabId?: string): string {
    const session = this.sessions.get(agentId);
    if (!session || session.tabs.length === 0) return 'about:blank';
    const entry = this.getTabEntry(agentId, tabId);
    if (entry.view.webContents.isDestroyed()) return entry.url;
    return entry.view.webContents.getURL() || entry.url;
  }

  getCdpDriver(agentId: string, tabId?: string): CdpDriver {
    this.ensureSession(agentId);
    const entry = this.getTabEntry(agentId, tabId);
    return entry.driver;
  }

  async waitForLoad(agentId: string, tabId?: string, timeoutMs = 8000): Promise<void> {
    const entry = this.getTabEntry(agentId, tabId);
    const wc = entry.view.webContents;
    if (wc.isDestroyed() || !wc.isLoading()) return;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        wc.removeListener('did-stop-loading', finish);
        wc.removeListener('did-fail-load', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      wc.once('did-stop-loading', finish);
      wc.once('did-fail-load', finish);
    });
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
    const nav = entry.view.webContents.navigationHistory;
    if (nav.canGoBack()) nav.goBack();
  }

  goForward(agentId: string): void {
    const entry = this.getTabEntry(agentId);
    const nav = entry.view.webContents.navigationHistory;
    if (nav.canGoForward()) nav.goForward();
  }

  reload(agentId: string): void {
    const entry = this.getTabEntry(agentId);
    entry.view.webContents.reload();
  }

  async hideAllCursors(agentId: string): Promise<void> {
    const session = this.sessions.get(agentId);
    if (!session) return;
    await Promise.all(session.tabs.map((t) => t.driver.hideCursorOverlay()));
  }

  destroyAgentSession(agentId: string): void {
    const session = this.sessions.get(agentId);
    if (!session) return;
    for (const tab of session.tabs) {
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
    this.sessions.delete(agentId);
  }

  destroyAll(): void {
    for (const agentId of Array.from(this.sessions.keys())) {
      this.destroyAgentSession(agentId);
    }
  }
}

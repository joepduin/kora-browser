import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandlerDetails, WindowOpenHandlerResponse } from 'electron';

const electronMocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  class MiniEmitter {
    private listeners = new Map<string, Set<Listener>>();

    on(event: string, fn: Listener): this {
      let set = this.listeners.get(event);
      if (!set) {
        set = new Set();
        this.listeners.set(event, set);
      }
      set.add(fn);
      return this;
    }

    addListener(event: string, fn: Listener): this {
      return this.on(event, fn);
    }

    once(event: string, fn: Listener): this {
      const wrapped: Listener = (...args) => {
        this.removeListener(event, wrapped);
        fn(...args);
      };
      return this.on(event, wrapped);
    }

    removeListener(event: string, fn: Listener): this {
      this.listeners.get(event)?.delete(fn);
      return this;
    }

    off(event: string, fn: Listener): this {
      return this.removeListener(event, fn);
    }

    emit(event: string, ...args: unknown[]): boolean {
      const set = this.listeners.get(event);
      if (!set || set.size === 0) return false;
      for (const fn of Array.from(set)) {
        fn(...args);
      }
      return true;
    }
  }

  class FakeWebContents extends MiniEmitter {
    destroyed = false;
    loading = false;
    url = 'about:blank';
    title = '';
    domHasContent = false;
    webPreferences: Record<string, unknown> | undefined;
    loadCalls: Array<{ url: string; options?: unknown }> = [];
    windowOpenHandler: ((details: HandlerDetails) => WindowOpenHandlerResponse) | null = null;
    closeCount = 0;

    navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: () => {},
      goForward: () => {},
    };

    debugger = {
      isAttached: () => false,
      attach: () => {},
      on: () => {},
    };

    constructor(webPreferences?: Record<string, unknown>) {
      super();
      this.webPreferences = webPreferences;
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    isLoading(): boolean {
      return this.loading;
    }

    getURL(): string {
      return this.url;
    }

    getTitle(): string {
      return this.title;
    }

    loadURL(url: string, options?: unknown): Promise<void> {
      this.loadCalls.push({ url, options });
      this.url = url;
      if (url !== 'about:blank') {
        this.loading = true;
      }
      return Promise.resolve();
    }

    reload(): void {}

    close(): void {
      this.closeCount++;
      if (!this.destroyed) {
        this.destroyed = true;
        this.loading = false;
        this.emit('destroyed');
      }
    }

    setWindowOpenHandler(
      handler: (details: HandlerDetails) => WindowOpenHandlerResponse
    ): void {
      this.windowOpenHandler = handler;
    }

    executeJavaScript(_code: string): Promise<unknown> {
      return Promise.resolve(this.domHasContent);
    }

    finishLoad(nextUrl: string, nextTitle: string): void {
      this.url = nextUrl;
      this.title = nextTitle;
      this.loading = false;
      this.emit('did-navigate', {}, nextUrl);
      this.emit('page-title-updated', {}, nextTitle);
      this.emit('did-stop-loading');
    }

    startNavigation(nextUrl: string, opts?: { isMainFrame?: boolean; isSameDocument?: boolean }): void {
      const isMainFrame = opts?.isMainFrame ?? true;
      const isSameDocument = opts?.isSameDocument ?? false;
      if (isMainFrame) {
        this.url = nextUrl;
      }
      if (!isSameDocument) {
        this.loading = true;
        this.emit('did-start-loading');
      }
      this.emit(
        'did-start-navigation',
        { url: nextUrl, isMainFrame, isSameDocument },
        nextUrl,
        isSameDocument,
        isMainFrame
      );
    }
  }

  class FakeWebContentsView {
    webContents: FakeWebContents;
    options: Record<string, unknown>;
    visible = false;
    bounds: Record<string, number> | null = null;
    bgColor = '';

    constructor(options: { webContents?: FakeWebContents; webPreferences?: Record<string, unknown> } = {}) {
      this.options = options;
      this.webContents = options.webContents ?? new FakeWebContents(options.webPreferences);
      createdViews.push(this);
    }

    setBackgroundColor(c: string): void {
      this.bgColor = c;
    }

    setBounds(b: Record<string, number>): void {
      this.bounds = b;
    }

    setVisible(v: boolean): void {
      this.visible = v;
    }
  }

  const createdViews: FakeWebContentsView[] = [];

  return { FakeWebContents, FakeWebContentsView, createdViews };
});

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: electronMocks.FakeWebContentsView,
}));

import { AgentBrowserManager } from '../src/main/browser/AgentBrowserManager';
import type { TabsChangedEvent } from '../src/shared/types';

function makeFakeWindow() {
  const childViews: unknown[] = [];
  const removedViews: unknown[] = [];
  return {
    childViews,
    removedViews,
    window: {
      isDestroyed: () => false,
      contentView: {
        addChildView: (v: unknown) => {
          if (!childViews.includes(v)) childViews.push(v);
        },
        removeChildView: (v: unknown) => {
          removedViews.push(v);
          const idx = childViews.indexOf(v);
          if (idx >= 0) childViews.splice(idx, 1);
        },
      },
    } as unknown as import('electron').BrowserWindow,
  };
}

function getViewForTabIndex(idx: number) {
  return electronMocks.createdViews[idx];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe('AgentBrowserManager multi-tab & popup handling', () => {
  afterEach(() => {
    electronMocks.createdViews.length = 0;
  });

  it('adopts SPA window.open("about:blank") popup WebContents, preserves opener reference, and tracks async navigation', async () => {
    const fakeWin = makeFakeWindow();
    const events: TabsChangedEvent[] = [];
    const manager = new AgentBrowserManager(fakeWin.window, (ev) => events.push(ev));

    const init = manager.ensureSession('agent-1', 'https://panel.example/dashboard');
    expect(init.tabs).toHaveLength(1);
    const tab1View = getViewForTabIndex(0);
    tab1View.webContents.finishLoad('https://panel.example/dashboard', 'Onderzoekspaneel');

    const handler = tab1View.webContents.windowOpenHandler;
    expect(handler).toBeTypeOf('function');

    const preCreatedPopupWc = new electronMocks.FakeWebContents();
    preCreatedPopupWc.url = 'about:blank';

    const response = handler!({
      url: 'about:blank',
      frameName: '_blank',
      features: '',
      disposition: 'foreground-tab',
      referrer: { url: 'https://panel.example/dashboard', policy: 'strict-origin-when-cross-origin' },
    });

    expect(response.action).toBe('allow');
    expect(response.outlivesOpener).toBe(true);
    expect(response.createWindow).toBeTypeOf('function');

    const returnedWc = response.createWindow!({
      ...(response.overrideBrowserWindowOptions ?? {}),
      webContents: preCreatedPopupWc,
    } as unknown as import('electron').BrowserWindowConstructorOptions);

    expect(returnedWc).toBe(preCreatedPopupWc);
    // Must NEVER overwrite opener-controlled about:blank popup synchronously with loadURL
    expect(preCreatedPopupWc.loadCalls).toHaveLength(0);

    const tabsAfterOpen = manager.listTabs('agent-1');
    expect(tabsAfterOpen).toHaveLength(2);
    expect(manager.getActiveTabId('agent-1')).toBe(tabsAfterOpen[1].id);
    expect(tabsAfterOpen[1].url).toBe('about:blank');

    // Simulate SPA setting win.location.href = launchUrl after async fetch
    preCreatedPopupWc.startNavigation('https://survey.example/launch?token=abc');
    expect(manager.getCurrentUrl('agent-1')).toBe('https://survey.example/launch?token=abc');

    preCreatedPopupWc.finishLoad('https://survey.example/q1', 'Enquête Vraag 1');
    const tabsFinal = manager.listTabs('agent-1');
    expect(tabsFinal[1].url).toBe('https://survey.example/q1');
    expect(tabsFinal[1].title).toBe('Enquête Vraag 1');
    expect(tabsFinal[1].loading).toBe(false);
    expect(events[events.length - 1].activeTabId).toBe(tabsFinal[1].id);

    manager.destroyAll();
  });

  it('handles undefined options.webContents, preserves background-tab focus, and uses deferred loadURL fallback only when needed', async () => {
    const fakeWin = makeFakeWindow();
    const manager = new AgentBrowserManager(fakeWin.window, () => {});
    const init = manager.ensureSession('agent-bg', 'https://portal.example');
    const tab1Id = init.activeTabId!;
    const tab1View = getViewForTabIndex(0);
    tab1View.webContents.finishLoad('https://portal.example', 'Portal');

    // Case A: background-tab with undefined options.webContents and no Electron-driven load -> triggers 250ms fallback
    const respBg = tab1View.webContents.windowOpenHandler!({
      url: 'https://survey-bg.example/entry',
      frameName: '_blank',
      features: '',
      disposition: 'background-tab',
      referrer: { url: 'https://portal.example', policy: 'origin' },
    });
    expect(respBg.action).toBe('allow');
    const bgWc = respBg.createWindow!({
      ...(respBg.overrideBrowserWindowOptions ?? {}),
    }) as unknown as InstanceType<typeof electronMocks.FakeWebContents>;

    expect(manager.getActiveTabId('agent-bg')).toBe(tab1Id);
    expect(bgWc.webPreferences?.partition).toBe('persist:agent-agent-bg');
    expect(bgWc.loadCalls).toHaveLength(0);

    await sleep(320);
    expect(bgWc.loadCalls).toHaveLength(1);
    expect(bgWc.loadCalls[0].url).toBe('https://survey-bg.example/entry');

    // Case B: undefined options.webContents where Chromium DOES start navigation within 50ms -> no duplicate fallback loadURL
    const respFg = tab1View.webContents.windowOpenHandler!({
      url: 'https://survey-auto.example/start',
      frameName: '_blank',
      features: '',
      disposition: 'foreground-tab',
      referrer: { url: 'https://portal.example', policy: 'origin' },
    });
    const fgWc = respFg.createWindow!({
      ...(respFg.overrideBrowserWindowOptions ?? {}),
    }) as unknown as InstanceType<typeof electronMocks.FakeWebContents>;

    setTimeout(() => {
      fgWc.startNavigation('https://survey-auto.example/start');
      fgWc.finishLoad('https://survey-auto.example/start', 'Auto Survey');
    }, 40);

    await sleep(320);
    expect(fgWc.loadCalls).toHaveLength(0);
    expect(manager.getCurrentUrl('agent-bg')).toBe('https://survey-auto.example/start');

    manager.destroyAll();
  });

  it('waits on fresh about:blank popups for delayed SPA redirect and chained router hops while keeping loaded non-popup tabs instant', async () => {
    const fakeWin = makeFakeWindow();
    const manager = new AgentBrowserManager(fakeWin.window, () => {});
    const init = manager.ensureSession('agent-wait', 'https://panel.example');
    const tab1View = getViewForTabIndex(0);
    tab1View.webContents.finishLoad('https://panel.example', 'Panel');

    // Normal non-popup already loaded tab should return immediately (< 50ms)
    const t0 = Date.now();
    await manager.waitForLoad('agent-wait', init.activeTabId!, 4000);
    expect(Date.now() - t0).toBeLessThan(60);

    // Open SPA about:blank popup
    const resp = tab1View.webContents.windowOpenHandler!({
      url: 'about:blank',
      frameName: '_blank',
      features: '',
      disposition: 'new-window',
      referrer: { url: 'https://panel.example', policy: 'origin' },
    });
    const popupWc = new electronMocks.FakeWebContents();
    popupWc.url = 'about:blank';
    resp.createWindow!({
      ...(resp.overrideBrowserWindowOptions ?? {}),
      webContents: popupWc,
    } as unknown as import('electron').BrowserWindowConstructorOptions);

    // Simulate: 90ms opener fetch finishes -> router.example loads at 130ms -> chained redirect to final Q1 at 190ms..240ms
    setTimeout(() => popupWc.startNavigation('https://router.example/hop1'), 90);
    setTimeout(() => popupWc.finishLoad('https://router.example/hop1', 'Doorsturen…'), 130);
    setTimeout(() => popupWc.startNavigation('https://survey-final.example/q1'), 190);
    setTimeout(() => popupWc.finishLoad('https://survey-final.example/q1', 'Vraag 1'), 240);

    await manager.waitForLoad('agent-wait', undefined, 5000);
    expect(manager.getCurrentUrl('agent-wait')).toBe('https://survey-final.example/q1');

    // Also verify document.write on about:blank popup resolves quickly without hitting timeout
    const respDocWrite = tab1View.webContents.windowOpenHandler!({
      url: 'about:blank',
      frameName: '_blank',
      features: '',
      disposition: 'foreground-tab',
      referrer: { url: 'https://panel.example', policy: 'origin' },
    });
    const docWriteWc = new electronMocks.FakeWebContents();
    docWriteWc.url = 'about:blank';
    respDocWrite.createWindow!({
      ...(respDocWrite.overrideBrowserWindowOptions ?? {}),
      webContents: docWriteWc,
    } as unknown as import('electron').BrowserWindowConstructorOptions);

    setTimeout(() => {
      docWriteWc.domHasContent = true;
    }, 60);

    const docStart = Date.now();
    await manager.waitForLoad('agent-wait', undefined, 4500);
    expect(Date.now() - docStart).toBeLessThan(800);

    manager.destroyAll();
  });

  it('restores opener focus across recursive 3-tab chains on window.close() and destroys sessions cleanly', () => {
    const fakeWin = makeFakeWindow();
    const manager = new AgentBrowserManager(fakeWin.window, () => {});
    const init = manager.ensureSession('agent-chain', 'https://panel.example');
    const tab1Id = init.activeTabId!;
    const tab1View = getViewForTabIndex(0);
    tab1View.webContents.finishLoad('https://panel.example', 'Panel');

    // Tab 1 -> Tab 2
    const r2 = tab1View.webContents.windowOpenHandler!({
      url: 'about:blank',
      frameName: '_blank',
      features: '',
      disposition: 'foreground-tab',
      referrer: { url: 'https://panel.example', policy: 'origin' },
    });
    const wc2 = new electronMocks.FakeWebContents();
    r2.createWindow!({
      ...(r2.overrideBrowserWindowOptions ?? {}),
      webContents: wc2,
    } as unknown as import('electron').BrowserWindowConstructorOptions);
    wc2.finishLoad('https://router.example', 'Router');
    const tab2Id = manager.getActiveTabId('agent-chain')!;
    expect(tab2Id).not.toBe(tab1Id);

    // Tab 2 -> Tab 3 (recursive windowOpenHandler wired on child tab)
    expect(wc2.windowOpenHandler).toBeTypeOf('function');
    const r3 = wc2.windowOpenHandler!({
      url: 'about:blank',
      frameName: '_blank',
      features: '',
      disposition: 'foreground-tab',
      referrer: { url: 'https://router.example', policy: 'origin' },
    });
    const wc3 = new electronMocks.FakeWebContents();
    r3.createWindow!({
      ...(r3.overrideBrowserWindowOptions ?? {}),
      webContents: wc3,
    } as unknown as import('electron').BrowserWindowConstructorOptions);
    wc3.finishLoad('https://survey.example/q1', 'Survey Q1');
    const tab3Id = manager.getActiveTabId('agent-chain')!;
    expect(manager.listTabs('agent-chain')).toHaveLength(3);
    expect(tab3Id).not.toBe(tab2Id);

    // Tab 3 calls window.close() -> active tab returns to opener Tab 2
    wc3.close();
    expect(manager.listTabs('agent-chain')).toHaveLength(2);
    expect(manager.getActiveTabId('agent-chain')).toBe(tab2Id);

    // Tab 2 calls window.close() -> active tab returns to opener Tab 1
    wc2.close();
    expect(manager.listTabs('agent-chain')).toHaveLength(1);
    expect(manager.getActiveTabId('agent-chain')).toBe(tab1Id);

    // destroyAgentSession closes remaining view cleanly without recreating a ghost about:blank tab
    manager.destroyAgentSession('agent-chain');
    expect(manager.listTabs('agent-chain')).toHaveLength(0);
    expect(manager.getActiveTabId('agent-chain')).toBeNull();
    expect(tab1View.webContents.isDestroyed()).toBe(true);
  });
});

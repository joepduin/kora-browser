import type { WebContents, WebFrameMain } from 'electron';
import type { AgentSpeedMode } from '../../shared/types';
import {
  buildDistillFrameScript,
  buildSomOverlayScript,
  mergeCrossOriginFrameSnapshots,
  REMOVE_SOM_OVERLAY_SCRIPT,
  type DomSnapshot,
} from './DomDistiller';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout (${ms}ms) tijdens ${label}`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const FIND_KORA_EL_HELPER = `
  function findKoraElement(id) {
    const targetAttr = String(id);
    function searchRoot(root, ox, oy) {
      const direct = root.querySelector ? root.querySelector('[data-kora-id="' + targetAttr + '"]') : null;
      if (direct) return { el: direct, ox, oy };
      const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const node of all) {
        if (node.shadowRoot) {
          const hit = searchRoot(node.shadowRoot, ox, oy);
          if (hit) return hit;
        }
        if (node.tagName === 'IFRAME') {
          try {
            const iDoc = node.contentDocument;
            if (iDoc) {
              const ir = node.getBoundingClientRect();
              const hit = searchRoot(iDoc, ox + ir.left, oy + ir.top);
              if (hit) return hit;
            }
          } catch {}
        }
      }
      return null;
    }
    return searchRoot(document, 0, 0);
  }
`;

const CURSOR_OVERLAY_SCRIPT = `(() => {
  if (window.__koraCursor) return;
  const host = document.createElement('div');
  host.id = '__kora_cursor_root';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = \`
    <style>
      .kora-box {
        position: fixed;
        border: 1.5px solid #ffffff;
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
        background: rgba(255, 255, 255, 0.08);
        border-radius: 6px;
        pointer-events: none;
        opacity: 0;
        transition: all 120ms ease-out;
      }
      .kora-cursor {
        position: fixed;
        left: 0;
        top: 0;
        transform: translate3d(-100px, -100px, 0);
        pointer-events: none;
        display: flex;
        align-items: flex-start;
        gap: 6px;
        opacity: 0;
        transition: opacity 140ms ease;
      }
      .kora-label {
        margin-top: 14px;
        background: rgba(12, 12, 14, 0.94);
        color: #f5f5f7;
        border: 1px solid rgba(255, 255, 255, 0.22);
        font: 500 11px/1.2 system-ui, -apple-system, sans-serif;
        padding: 3px 8px;
        border-radius: 999px;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(0,0,0,0.45);
      }
      .kora-ripple {
        position: fixed;
        width: 18px;
        height: 18px;
        margin-left: -9px;
        margin-top: -9px;
        border-radius: 50%;
        border: 2px solid #ffffff;
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
        pointer-events: none;
        opacity: 0;
      }
      @keyframes koraRipple {
        0% { transform: scale(0.5); opacity: 0.95; }
        100% { transform: scale(2.1); opacity: 0; }
      }
    </style>
    <div class="kora-box" id="box"></div>
    <div class="kora-ripple" id="ripple"></div>
    <div class="kora-cursor" id="cursor">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M4 3L19.5 11.2L12.6 13.5L9.8 20.5L4 3Z" fill="#111113" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
      </svg>
      <div class="kora-label" id="label" style="display:none;"></div>
    </div>
  \`;
  document.documentElement.appendChild(host);

  const cursorEl = shadow.getElementById('cursor');
  const labelEl = shadow.getElementById('label');
  const boxEl = shadow.getElementById('box');
  const rippleEl = shadow.getElementById('ripple');

  window.__koraCursor = {
    move(x, y, text) {
      cursorEl.style.opacity = '1';
      cursorEl.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      if (text) {
        labelEl.textContent = text;
        labelEl.style.display = 'block';
      } else {
        labelEl.style.display = 'none';
      }
    },
    highlight(rect) {
      if (!rect) {
        boxEl.style.opacity = '0';
        return;
      }
      boxEl.style.left = Math.round(rect.left) + 'px';
      boxEl.style.top = Math.round(rect.top) + 'px';
      boxEl.style.width = Math.round(rect.width) + 'px';
      boxEl.style.height = Math.round(rect.height) + 'px';
      boxEl.style.opacity = '1';
    },
    pulse(x, y) {
      rippleEl.style.left = Math.round(x) + 'px';
      rippleEl.style.top = Math.round(y) + 'px';
      rippleEl.style.animation = 'none';
      void rippleEl.offsetWidth;
      rippleEl.style.animation = 'koraRipple 340ms ease-out forwards';
    },
    hide() {
      cursorEl.style.opacity = '0';
      boxEl.style.opacity = '0';
      labelEl.style.display = 'none';
    }
  };
})()`;

const HIT_TEST_HELPERS = `
  function deepElementFromPoint(px, py) {
    let curDoc = document;
    let curX = px;
    let curY = py;
    let top = curDoc.elementFromPoint(curX, curY);
    while (top) {
      if (top.tagName === 'IFRAME') {
        try {
          if (!top.contentDocument) break;
          const ir = top.getBoundingClientRect();
          curX -= ir.left;
          curY -= ir.top;
          curDoc = top.contentDocument;
          const inside = curDoc.elementFromPoint(curX, curY);
          if (!inside) break;
          top = inside;
          continue;
        } catch {
          break;
        }
      }
      if (top.shadowRoot && top.shadowRoot.elementFromPoint) {
        const shadowHit = top.shadowRoot.elementFromPoint(curX, curY);
        if (!shadowHit || shadowHit === top) break;
        top = shadowHit;
        continue;
      }
      break;
    }
    return top;
  }

  function isHitForTarget(topEl, target) {
    if (!topEl || !target) return false;
    if (topEl === target || target.contains(topEl) || topEl.contains(target)) return true;
    if (target.tagName === 'INPUT' && target.id) {
      const lbl = topEl.closest && topEl.closest('label');
      if (lbl && lbl.getAttribute('for') === target.id) return true;
    }
    if (target.tagName === 'LABEL') {
      const forId = target.getAttribute('for');
      const doc = target.ownerDocument || document;
      const ctrl = (forId ? doc.getElementById(forId) : null) || target.querySelector('input,select,textarea');
      if (ctrl && (topEl === ctrl || ctrl.contains(topEl) || topEl.contains(ctrl))) return true;
    }
    return false;
  }

  function testInteractiveOcclusion(topEl) {
    if (!topEl) return { interactive: false, label: '' };
    const win = (topEl.ownerDocument && topEl.ownerDocument.defaultView) || window;
    const style = win.getComputedStyle(topEl);
    const interactiveNode = topEl.closest
      ? topEl.closest('a,button,input,select,textarea,[role="button"],[role="link"],[role="option"],[role="tab"],[onclick]')
      : null;
    const inDialog = topEl.closest ? topEl.closest('[role="dialog"],[aria-modal="true"],dialog') : null;
    const interactive = Boolean(interactiveNode || style.cursor === 'pointer' || inDialog);
    const ref = interactiveNode || topEl;
    const label = ((ref.innerText || ref.getAttribute?.('aria-label') || ref.value || ref.tagName || '') + '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    return { interactive, label };
  }
`;

interface ElementGeometry {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  localX: number;
  localY: number;
  frameOx: number;
  frameOy: number;
  tag: string;
  type?: string;
  occluded: boolean;
  occludedByInteractive: boolean;
  occludedByLabel: string;
}

const KEY_CODE_MAP: Record<string, { key: string; code: string; windowsVirtualKeyCode: number }> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
};

const SKIP_SUBFRAME_REGEX =
  /doubleclick\.net|googlesyndication|googletagmanager|google-analytics|facebook\.com\/tr|recaptcha|hcaptcha|turnstile|stripe\.com|adyen\.com|clarity\.ms|hotjar\.com/i;

export class CdpDriver {
  private readonly webContents: WebContents;
  private attached = false;
  private cursorX = 120;
  private cursorY = 120;
  private elementFrameMap = new Map<number, WebFrameMain>();
  private crossOriginFrames: WebFrameMain[] = [];
  private lastSnapshot: DomSnapshot | null = null;

  constructor(webContents: WebContents) {
    this.webContents = webContents;
    this.webContents.on('destroyed', () => {
      this.attached = false;
      this.elementFrameMap.clear();
      this.crossOriginFrames = [];
    });
  }

  private ensureAttached(): void {
    if (this.webContents.isDestroyed()) {
      throw new Error('Tabblad is gesloten.');
    }
    if (!this.attached && !this.webContents.debugger.isAttached()) {
      this.webContents.debugger.attach('1.3');
      this.attached = true;
      this.webContents.debugger.on('detach', () => {
        this.attached = false;
      });
    } else if (this.webContents.debugger.isAttached()) {
      this.attached = true;
    }
  }

  private async evalJs<T = unknown>(script: string, label = 'executeJavaScript'): Promise<T> {
    if (this.webContents.isDestroyed()) {
      throw new Error('Tabblad is gesloten.');
    }
    return (await withTimeout(
      this.webContents.executeJavaScript(script, true),
      12_000,
      label
    )) as T;
  }

  private getMainFrame(): WebFrameMain | null {
    if (this.webContents.isDestroyed()) return null;
    try {
      return this.webContents.mainFrame ?? null;
    } catch {
      return null;
    }
  }

  private getTargetFrame(elementId?: number): WebFrameMain | null {
    if (typeof elementId === 'number') {
      const mapped = this.elementFrameMap.get(elementId);
      if (mapped && !mapped.isDestroyed() && !mapped.detached) {
        return mapped;
      }
    }
    return this.getMainFrame();
  }

  private async evalInFrame<T = unknown>(
    frame: WebFrameMain | null,
    script: string,
    label = 'evalInFrame',
    timeoutMs = 12_000
  ): Promise<T> {
    if (!frame) {
      return await this.evalJs<T>(script, label);
    }
    if (this.webContents.isDestroyed() || frame.isDestroyed() || frame.detached) {
      throw new Error('Frame of tabblad is gesloten.');
    }
    return (await withTimeout(
      frame.executeJavaScript(script, true),
      timeoutMs,
      label
    )) as T;
  }

  private async resolveFrameViewportOffset(
    frame: WebFrameMain | null,
    ensureInView = false
  ): Promise<{ ox: number; oy: number; width: number; height: number } | null> {
    const mainFrame = this.getMainFrame();
    if (!frame || !mainFrame || frame === mainFrame) {
      return { ox: 0, oy: 0, width: 0, height: 0 };
    }
    if (frame.isDestroyed() || frame.detached) return null;

    const hops: Array<{ parent: WebFrameMain; child: WebFrameMain }> = [];
    let cur: WebFrameMain | null = frame;
    let safety = 0;
    while (cur && cur.parent && cur !== mainFrame && safety++ < 8) {
      hops.unshift({ parent: cur.parent, child: cur });
      cur = cur.parent;
    }
    if (cur !== mainFrame || hops.length === 0) return null;

    let ox = 0;
    let oy = 0;
    let lastW = 0;
    let lastH = 0;

    for (const hop of hops) {
      if (
        hop.parent.isDestroyed() ||
        hop.parent.detached ||
        hop.child.isDestroyed() ||
        hop.child.detached
      ) {
        return null;
      }
      const childUrl = hop.child.url || '';
      const childName = hop.child.name || '';
      const childOrigin = hop.child.origin || '';
      const hopRect = await this.evalInFrame<{
        left: number;
        top: number;
        width: number;
        height: number;
      } | null>(
        hop.parent,
        `(() => {
          const childUrl = ${JSON.stringify(childUrl)};
          const childName = ${JSON.stringify(childName)};
          const childOrigin = ${JSON.stringify(childOrigin)};
          const ensureView = ${JSON.stringify(ensureInView)};
          const norm = (u) => (u && u.endsWith('/') ? u.slice(0, -1) : (u || ''));
          const frames = [];
          function gather(root) {
            const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const node of all) {
              if (node.tagName === 'IFRAME') {
                const st = window.getComputedStyle(node);
                const r = node.getBoundingClientRect();
                if (
                  st.display !== 'none' &&
                  st.visibility !== 'hidden' &&
                  parseFloat(st.opacity) > 0 &&
                  r.width >= 40 &&
                  r.height >= 40
                ) {
                  let resolvedSrc = '';
                  try {
                    const rawSrc = node.getAttribute('src') || '';
                    resolvedSrc = rawSrc ? new URL(rawSrc, location.href).href : (node.src || '');
                  } catch {
                    resolvedSrc = node.getAttribute('src') || node.src || '';
                  }
                  frames.push({ node, resolvedSrc, name: node.getAttribute('name') || node.name || '' });
                }
              }
              if (node.shadowRoot) gather(node.shadowRoot);
            }
          }
          gather(document);
          if (frames.length === 0) return null;

          let chosen = null;
          if (childUrl) {
            chosen = frames.find((f) => norm(f.resolvedSrc) === norm(childUrl));
          }
          if (!chosen && childName) {
            chosen = frames.find((f) => f.name === childName);
          }
          if (!chosen && childUrl) {
            try {
              const cu = new URL(childUrl);
              chosen = frames.find((f) => {
                try {
                  const fu = new URL(f.resolvedSrc);
                  return fu.origin === cu.origin && fu.pathname === cu.pathname;
                } catch {
                  return false;
                }
              });
            } catch {}
          }
          if (!chosen && childOrigin && childOrigin !== 'null') {
            chosen = frames.find((f) => {
              try {
                return new URL(f.resolvedSrc).origin === childOrigin;
              } catch {
                return false;
              }
            });
          }
          if (!chosen && frames.length === 1) {
            chosen = frames[0];
          }
          if (!chosen) return null;

          if (ensureView) {
            const pre = chosen.node.getBoundingClientRect();
            if (pre.top < 0 || pre.bottom > window.innerHeight) {
              chosen.node.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
            }
          }
          const r = chosen.node.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return null;
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`,
        'resolveFrameOffset',
        4_000
      ).catch(() => null);

      if (!hopRect) return null;
      ox += hopRect.left;
      oy += hopRect.top;
      lastW = hopRect.width;
      lastH = hopRect.height;
    }

    return { ox, oy, width: lastW, height: lastH };
  }

  private async cdp<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.ensureAttached();
    return (await withTimeout(
      this.webContents.debugger.sendCommand(method, params),
      12_000,
      `CDP ${method}`
    )) as T;
  }

  private async ensureCursorOverlay(): Promise<void> {
    try {
      await this.evalJs(CURSOR_OVERLAY_SCRIPT, 'cursorOverlay');
    } catch {
      // page might be navigating
    }
  }

  async hideCursorOverlay(): Promise<void> {
    if (this.webContents.isDestroyed()) return;
    try {
      await this.evalJs('window.__koraCursor?.hide()', 'hideCursor');
    } catch {
      // ignore
    }
  }

  private async moveCursorVisualAndCdp(
    targetX: number,
    targetY: number,
    speedMode: AgentSpeedMode,
    label?: string,
    highlightRect?: { left: number; top: number; width: number; height: number } | null
  ): Promise<void> {
    await this.ensureCursorOverlay();
    const steps = speedMode === 'fast' ? 5 : 14;
    const totalMs = speedMode === 'fast' ? 90 : 300;
    const stepDelay = Math.max(8, Math.round(totalMs / steps));

    const startX = this.cursorX;
    const startY = this.cursorY;

    if (highlightRect !== undefined) {
      await this.evalJs(
        `window.__koraCursor?.highlight(${JSON.stringify(highlightRect)})`,
        'cursorHighlight'
      ).catch(() => undefined);
    }

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const eased = 1 - Math.pow(1 - t, 3);
      const x = Math.round(startX + (targetX - startX) * eased);
      const y = Math.round(startY + (targetY - startY) * eased);
      if (!this.webContents.isDestroyed()) {
        this.webContents.sendInputEvent({
          type: 'mouseMove',
          x,
          y,
        });
      }
      await this.evalJs(
        `window.__koraCursor?.move(${x}, ${y}, ${JSON.stringify(label ?? '')})`,
        'cursorMove'
      ).catch(() => undefined);
      if (i < steps) await sleep(stepDelay);
    }

    this.cursorX = Math.round(targetX);
    this.cursorY = Math.round(targetY);
  }

  async captureSnapshot(): Promise<DomSnapshot> {
    if (this.webContents.isDestroyed()) {
      throw new Error('Tabblad is gesloten.');
    }

    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const runId = `kora-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const mainFrame = this.getMainFrame();
        const mainScript = buildDistillFrameScript({
          startId: 1,
          runId,
          offsetX: 0,
          offsetY: 0,
          maxElements: 160,
        });

        const mainSnap = await this.evalInFrame<DomSnapshot>(
          mainFrame,
          mainScript,
          'captureSnapshot'
        );

        this.elementFrameMap.clear();
        this.crossOriginFrames = [];

        if (mainFrame) {
          for (const el of mainSnap.elements) {
            this.elementFrameMap.set(el.id, mainFrame);
          }

          const subtree = mainFrame.framesInSubtree ?? [];
          const childSnaps: DomSnapshot[] = [];
          let nextId = mainSnap.elements.reduce((mx, e) => Math.max(mx, e.id), 0) + 1;

          for (const frame of subtree) {
            if (nextId > 180) break;
            if (frame === mainFrame || frame.isDestroyed() || frame.detached) continue;
            const frameUrl = frame.url || '';
            if (!frameUrl || frameUrl.startsWith('about:') || SKIP_SUBFRAME_REGEX.test(frameUrl)) {
              continue;
            }
            const off = await this.resolveFrameViewportOffset(frame, false).catch(() => null);
            if (!off) continue;

            const remaining = Math.max(10, 180 - nextId + 1);
            const childScript = buildDistillFrameScript({
              startId: nextId,
              runId,
              offsetX: off.ox,
              offsetY: off.oy,
              maxElements: remaining,
            });
            const res = await this.evalInFrame<
              (DomSnapshot & { alreadyCrawled?: boolean }) | { alreadyCrawled: true } | null
            >(frame, childScript, 'captureChildFrame', 5_000).catch(() => null);

            if (!res || ('alreadyCrawled' in res && res.alreadyCrawled)) continue;
            const childSnap = res as DomSnapshot;
            if (
              childSnap.elements.length === 0 &&
              childSnap.headings.length === 0 &&
              childSnap.textBlocks.length === 0
            ) {
              continue;
            }

            this.crossOriginFrames.push(frame);
            for (const el of childSnap.elements) {
              this.elementFrameMap.set(el.id, frame);
              if (el.id >= nextId) nextId = el.id + 1;
            }
            childSnaps.push(childSnap);
          }

          const merged = mergeCrossOriginFrameSnapshots(mainSnap, childSnaps);
          this.lastSnapshot = merged;
          return merged;
        }

        this.lastSnapshot = mainSnap;
        return mainSnap;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await sleep(250);
        }
      }
    }
    throw lastErr;
  }

  async hasPageTransitioned(opts: {
    previousElementId?: number;
    nextElementId?: number;
    prevPromptSnippet?: string;
  }): Promise<boolean> {
    if (this.webContents.isDestroyed() || this.webContents.isLoading()) {
      return true;
    }
    try {
      const checkElementAlive = async (elId?: number): Promise<boolean> => {
        if (typeof elId !== 'number' || elId < 0) return true;
        const targetFrame = this.getTargetFrame(elId);
        return await this.evalInFrame<boolean>(
          targetFrame,
          `(() => {
            if (document.readyState !== 'complete') return false;
            ${FIND_KORA_EL_HELPER}
            const hit = findKoraElement(${elId});
            if (!hit || !hit.el || !hit.el.isConnected) return false;
            const win = (hit.el.ownerDocument && hit.el.ownerDocument.defaultView) || window;
            const st = win.getComputedStyle(hit.el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) {
              return false;
            }
            const r = hit.el.getBoundingClientRect();
            return r.width >= 2 && r.height >= 2;
          })()`,
          'checkElAlive',
          4_000
        );
      };

      if (typeof opts.nextElementId === 'number') {
        const alive = await checkElementAlive(opts.nextElementId);
        if (!alive) return true;
      }
      if (typeof opts.previousElementId === 'number') {
        const alive = await checkElementAlive(opts.previousElementId);
        if (!alive) return true;
      }

      const snippet = opts.prevPromptSnippet ?? '';
      if (snippet.length >= 12) {
        const framesToCheck: Array<WebFrameMain | null> = [
          this.getMainFrame(),
          ...this.crossOriginFrames.filter((f) => !f.isDestroyed() && !f.detached),
        ];
        const allTextChunks: string[] = [];
        for (const f of framesToCheck) {
          if (!f && framesToCheck.length > 1) continue;
          const chunk = await this.evalInFrame<string>(
            f,
            `(() => {
              const chunks = [];
              const gatherText = (docOrRoot) => {
                try {
                  const body = docOrRoot.body || docOrRoot;
                  if (body && typeof body.innerText === 'string') {
                    chunks.push(body.innerText);
                  } else if (docOrRoot.textContent) {
                    chunks.push(docOrRoot.textContent);
                  }
                  const nodes = docOrRoot.querySelectorAll ? docOrRoot.querySelectorAll('*') : [];
                  for (const n of nodes) {
                    if (n.shadowRoot) gatherText(n.shadowRoot);
                    if (n.tagName === 'IFRAME') {
                      try {
                        const ir = n.getBoundingClientRect();
                        if (ir.width >= 2 && ir.height >= 2 && n.contentDocument && n.contentDocument.body) {
                          gatherText(n.contentDocument.body);
                        }
                      } catch {}
                    }
                  }
                } catch {}
              };
              gatherText(document);
              return chunks.join(' ');
            })()`,
            'gatherTransitionText',
            4_000
          ).catch(() => '');
          if (chunk) allTextChunks.push(chunk);
        }
        const norm = allTextChunks.join(' ').replace(/\s+/g, ' ').trim();
        if (norm.length > 0 && !norm.includes(snippet)) {
          return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  private async resolveElementGeometry(elementId: number): Promise<ElementGeometry> {
    const mainFrame = this.getMainFrame();
    const targetFrame = this.getTargetFrame(elementId);
    const isChildFrame = Boolean(targetFrame && mainFrame && targetFrame !== mainFrame);

    if (isChildFrame) {
      await this.resolveFrameViewportOffset(targetFrame, true).catch(() => null);
    }

    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        if (!hit) return false;
        hit.el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        return true;
      })()`,
      'scrollIntoView'
    );
    await sleep(40);

    const runHitTest = async (): Promise<(ElementGeometry & { needsScrollAdjust?: number }) | null> => {
      const localGeom = await this.evalInFrame<{
        localX: number;
        localY: number;
        localLeft: number;
        localTop: number;
        width: number;
        height: number;
        tag: string;
        type?: string;
        occluded: boolean;
        occludedByInteractive: boolean;
        occludedByLabel: string;
        needsScrollAdjust: number;
      } | null>(
        targetFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          ${HIT_TEST_HELPERS}
          const hit = findKoraElement(${elementId});
          if (!hit) return null;
          const r = hit.el.getBoundingClientRect();
          const left = Math.round(hit.ox + r.left);
          const top = Math.round(hit.oy + r.top);
          const pts = [
            [0.5, 0.5],
            [0.25, 0.5],
            [0.75, 0.5],
            [0.5, 0.25],
            [0.5, 0.75],
          ];
          let chosenX = Math.round(left + r.width / 2);
          let chosenY = Math.round(top + r.height / 2);
          let unoccluded = false;
          for (const [fx, fy] of pts) {
            const cx = Math.round(hit.ox + r.left + r.width * fx);
            const cy = Math.round(hit.oy + r.top + r.height * fy);
            if (cx < 0 || cy < 0 || cx >= window.innerWidth || cy >= window.innerHeight) continue;
            const topEl = deepElementFromPoint(cx, cy);
            if (isHitForTarget(topEl, hit.el)) {
              chosenX = cx;
              chosenY = cy;
              unoccluded = true;
              break;
            }
          }

          let occludedByInteractive = false;
          let occludedByLabel = '';
          let needsScrollAdjust = 0;
          if (!unoccluded) {
            const cTopEl = deepElementFromPoint(
              Math.max(0, Math.min(window.innerWidth - 1, chosenX)),
              Math.max(0, Math.min(window.innerHeight - 1, chosenY))
            );
            const info = testInteractiveOcclusion(cTopEl);
            occludedByInteractive = info.interactive;
            occludedByLabel = info.label;
            if (top < 140) needsScrollAdjust = -120;
            else if (top + r.height > window.innerHeight - 120) needsScrollAdjust = 120;
          }

          return {
            localX: chosenX,
            localY: chosenY,
            localLeft: left,
            localTop: top,
            width: Math.round(r.width),
            height: Math.round(r.height),
            tag: hit.el.tagName.toLowerCase(),
            type: hit.el.getAttribute('type') || undefined,
            occluded: !unoccluded,
            occludedByInteractive,
            occludedByLabel,
            needsScrollAdjust,
          };
        })()`,
        'resolveElementGeometry'
      );

      if (!localGeom) return null;

      let frameOx = 0;
      let frameOy = 0;
      if (isChildFrame) {
        const off = await this.resolveFrameViewportOffset(targetFrame, false);
        if (!off) {
          throw new Error(`Element [${elementId}] bevindt zich in een verborgen of ververst frame.`);
        }
        frameOx = off.ox;
        frameOy = off.oy;
      }

      const x = Math.round(frameOx + localGeom.localX);
      const y = Math.round(frameOy + localGeom.localY);
      const left = Math.round(frameOx + localGeom.localLeft);
      const top = Math.round(frameOy + localGeom.localTop);

      let occluded = localGeom.occluded;
      let occludedByInteractive = localGeom.occludedByInteractive;
      let occludedByLabel = localGeom.occludedByLabel;

      if (isChildFrame && !occluded) {
        const topLevelBlock = await this.evalJs<{ interactive: boolean; label: string } | null>(
          `(() => {
            ${HIT_TEST_HELPERS}
            const cx = Math.max(0, Math.min(window.innerWidth - 1, ${x}));
            const cy = Math.max(0, Math.min(window.innerHeight - 1, ${y}));
            const topEl = document.elementFromPoint(cx, cy);
            if (!topEl || topEl.tagName === 'IFRAME') return null;
            return testInteractiveOcclusion(topEl);
          })()`,
          'checkParentIframeOcclusion'
        ).catch(() => null);

        if (topLevelBlock?.interactive) {
          occluded = true;
          occludedByInteractive = true;
          occludedByLabel = topLevelBlock.label;
        }
      }

      return {
        x,
        y,
        left,
        top,
        width: localGeom.width,
        height: localGeom.height,
        localX: localGeom.localX,
        localY: localGeom.localY,
        frameOx,
        frameOy,
        tag: localGeom.tag,
        type: localGeom.type,
        occluded,
        occludedByInteractive,
        occludedByLabel,
        needsScrollAdjust: localGeom.needsScrollAdjust,
      };
    };

    let geom = await runHitTest();
    if (!geom) {
      throw new Error(`Element [${elementId}] niet gevonden op de huidige pagina.`);
    }

    if (geom.occluded && geom.needsScrollAdjust) {
      await this.evalInFrame(
        targetFrame,
        `window.scrollBy(0, ${geom.needsScrollAdjust})`,
        'nudgeScroll'
      ).catch(() => undefined);
      await sleep(50);
      const retried = await runHitTest();
      if (retried) geom = retried;
    }

    return geom;
  }

  async clickElement(
    elementId: number,
    speedMode: AgentSpeedMode = 'fast',
    label = 'Klikken'
  ): Promise<void> {
    const targetFrame = this.getTargetFrame(elementId);
    const geom = await this.resolveElementGeometry(elementId);

    if (geom.occluded && geom.occludedByInteractive) {
      throw new Error(
        `Element [${elementId}] wordt bedekt door een overlay/popup ("${geom.occludedByLabel || 'interactief element'}"). Sluit eerst de popup of klik het zichtbare element.`
      );
    }

    if (geom.occluded && !geom.occludedByInteractive) {
      await this.moveCursorVisualAndCdp(geom.x, geom.y, speedMode, label, geom);
      await this.evalJs(`window.__koraCursor?.pulse(${geom.x}, ${geom.y})`, 'cursorPulse').catch(
        () => undefined
      );
      await this.evalInFrame(
        targetFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${elementId});
          if (!hit) return;
          if (typeof hit.el.focus === 'function') hit.el.focus();
          if (typeof hit.el.click === 'function') hit.el.click();
        })()`,
        'occludedDomClick'
      );
      await sleep(speedMode === 'fast' ? 35 : 90);
      return;
    }

    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        window.__koraClickFired = false;
        const hit = findKoraElement(${elementId});
        if (!hit) return;
        const mark = () => { window.__koraClickFired = true; };
        hit.el.addEventListener('click', mark, { capture: true, once: true });
        hit.el.addEventListener('mousedown', mark, { capture: true, once: true });
      })()`,
      'armClickListener'
    ).catch(() => undefined);

    await this.clickCoords(geom.x, geom.y, speedMode, label, geom);

    try {
      const fired = await this.evalInFrame<boolean>(
        targetFrame,
        'window.__koraClickFired === true',
        'checkClickFired'
      );
      if (!fired) {
        await this.evalInFrame(
          targetFrame,
          `(() => {
            ${FIND_KORA_EL_HELPER}
            const hit = findKoraElement(${elementId});
            if (!hit) return;
            if (typeof hit.el.focus === 'function') hit.el.focus();
            if (typeof hit.el.click === 'function') hit.el.click();
          })()`,
          'fallbackClick'
        );
      }
    } catch {
      // Page likely already started navigating due to click — treat as succeeded
    }
  }

  async clickByText(
    text: string,
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<string> {
    const framesToSearch: Array<WebFrameMain | null> = [
      this.getMainFrame(),
      ...this.crossOriginFrames.filter((f) => !f.isDestroyed() && !f.detached),
    ];

    interface TextCandidateHit {
      id?: number;
      localX: number;
      localY: number;
      label: string;
      score: number;
      occluded: boolean;
      occludedByInteractive: boolean;
      occludedByLabel: string;
    }

    let bestMatch: { hit: TextCandidateHit; frame: WebFrameMain | null; ox: number; oy: number } | null = null;

    for (const frame of framesToSearch) {
      if (!frame && framesToSearch.length > 1) continue;
      const off =
        frame && frame !== this.getMainFrame()
          ? await this.resolveFrameViewportOffset(frame, false).catch(() => null)
          : { ox: 0, oy: 0, width: 0, height: 0 };
      if (!off) continue;

      const hit = await this.evalInFrame<TextCandidateHit | null>(
        frame,
        `(() => {
          ${HIT_TEST_HELPERS}
          const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
          const needle = clean(${JSON.stringify(text)}).toLowerCase();
          if (!needle) return null;
          const escapedNeedle = needle.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
          const wholeWordRx = new RegExp('(^|\\\\b|\\\\s)' + escapedNeedle + '($|\\\\b|\\\\s)', 'i');

          function isVisibleNode(el) {
            const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
            const style = win.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
            if (el.getAttribute('aria-hidden') === 'true') return false;
            const r = el.getBoundingClientRect();
            return r.width >= 4 && r.height >= 4;
          }

          function collect(root, ox = 0, oy = 0, out = []) {
            const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const el of nodes) {
              const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
              const style = win.getComputedStyle(el);
              if (!el.disabled && el.getAttribute('aria-disabled') !== 'true' && isVisibleNode(el)) {
                const isClickable =
                  el.matches('a,button,label,summary,[role="button"],[role="link"],[role="option"],[role="tab"],[role="radio"],[role="checkbox"],input[type="submit"],input[type="button"]') ||
                  style.cursor === 'pointer';
                if (isClickable) {
                  const lbl = clean(el.innerText || el.getAttribute('aria-label') || el.value || '');
                  const lower = lbl.toLowerCase();
                  if (lbl && lbl.length <= 160 && (lower === needle || lower.includes(needle))) {
                    let score = 0;
                    if (lower === needle) score += 100;
                    else if (wholeWordRx.test(lbl)) score += 60;
                    else score += Math.max(-15, 25 - Math.min(40, lbl.length - needle.length));

                    const hasMatchingChild = Array.from(
                      el.querySelectorAll('a,button,label,li,td,summary,[role="button"],[role="link"],[role="option"],[role="tab"],[role="radio"],[role="checkbox"],input[type="submit"],input[type="button"],div,span')
                    ).some((ch) => {
                      if (ch === el || !isVisibleNode(ch)) return false;
                      const chWin = (ch.ownerDocument && ch.ownerDocument.defaultView) || window;
                      const chStyle = chWin.getComputedStyle(ch);
                      const chClickable =
                        ch.matches('a,button,label,li,td,summary,[role="button"],[role="link"],[role="option"],[role="tab"],[role="radio"],[role="checkbox"],input[type="submit"],input[type="button"]') ||
                        chStyle.cursor === 'pointer';
                      if (!chClickable) return false;
                      const chLbl = clean(ch.innerText || ch.getAttribute('aria-label') || ch.value || '').toLowerCase();
                      return Boolean(chLbl && (chLbl === needle || chLbl.includes(needle)));
                    });
                    if (hasMatchingChild) score -= 55;

                    if (el.matches('button,[role="button"],input[type="submit"],input[type="button"],label')) score += 25;
                    if (el.closest('[role="dialog"],[aria-modal="true"],dialog')) score += 35;
                    else if (el.closest('main,form,article')) score += 20;
                    else if (el.closest('nav,header,footer,[role="navigation"]')) score -= 25;

                    const r = el.getBoundingClientRect();
                    if (r.height > 200 && lbl.length > needle.length * 3) score -= 40;
                    const cx = ox + r.left + r.width / 2;
                    const cy = oy + r.top + r.height / 2;
                    if (r.bottom >= 0 && r.top <= window.innerHeight && cx >= 0 && cy >= 0 && cx < window.innerWidth && cy < window.innerHeight) {
                      const topEl = deepElementFromPoint(cx, cy);
                      if (isHitForTarget(topEl, el)) score += 20;
                    }

                    out.push({ el, lbl, ox, oy, score });
                  }
                }
              }
              if (el.shadowRoot) collect(el.shadowRoot, ox, oy, out);
              if (el.tagName === 'IFRAME') {
                try {
                  if (el.contentDocument) {
                    const ir = el.getBoundingClientRect();
                    collect(el.contentDocument, ox + ir.left, oy + ir.top, out);
                  }
                } catch {}
              }
            }
            return out;
          }

          const items = collect(document);
          if (items.length === 0) return null;
          items.sort((a, b) => b.score - a.score);
          const best = items[0];

          best.el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
          const r2 = best.el.getBoundingClientRect();
          const koraId = best.el.getAttribute('data-kora-id');
          if (!koraId) {
            document.querySelectorAll('[data-kora-tmp-text]').forEach((n) => n.removeAttribute('data-kora-tmp-text'));
            best.el.setAttribute('data-kora-tmp-text', '1');
          }
          const tx = Math.round(best.ox + r2.left + r2.width / 2);
          const ty = Math.round(best.oy + r2.top + r2.height / 2);
          const topEl = deepElementFromPoint(
            Math.max(0, Math.min(window.innerWidth - 1, tx)),
            Math.max(0, Math.min(window.innerHeight - 1, ty))
          );
          const unoccluded = isHitForTarget(topEl, best.el);
          const occInfo = unoccluded ? { interactive: false, label: '' } : testInteractiveOcclusion(topEl);

          return {
            id: koraId ? Number(koraId) : undefined,
            localX: tx,
            localY: ty,
            label: best.lbl.slice(0, 80),
            score: best.score,
            occluded: !unoccluded,
            occludedByInteractive: occInfo.interactive,
            occludedByLabel: occInfo.label,
          };
        })()`,
        'findByText',
        6_000
      ).catch(() => null);

      if (hit && (!bestMatch || hit.score > bestMatch.hit.score)) {
        bestMatch = { hit, frame, ox: off.ox, oy: off.oy };
      }
    }

    if (!bestMatch) {
      throw new Error(`Geen klikbaar element gevonden met tekst "${text}".`);
    }

    const { hit: match, frame: matchFrame, ox, oy } = bestMatch;

    if (typeof match.id === 'number') {
      await this.clickElement(match.id, speedMode, `Klik "${match.label.slice(0, 20)}"`);
    } else {
      const clickX = Math.round(ox + match.localX);
      const clickY = Math.round(oy + match.localY);
      if (match.occluded && match.occludedByInteractive) {
        throw new Error(
          `Element "${match.label}" wordt bedekt door een overlay/popup ("${match.occludedByLabel || 'interactief element'}").`
        );
      }
      if (match.occluded) {
        await this.moveCursorVisualAndCdp(clickX, clickY, speedMode, `Klik "${match.label.slice(0, 20)}"`);
        await this.evalInFrame(
          matchFrame,
          `(() => {
            const el = document.querySelector('[data-kora-tmp-text="1"]');
            if (el) { el.focus?.(); el.click?.(); el.removeAttribute('data-kora-tmp-text'); }
          })()`,
          'occludedTextClick'
        );
      } else {
        await this.evalInFrame(
          matchFrame,
          `(() => {
            window.__koraTextFired = false;
            const el = document.querySelector('[data-kora-tmp-text="1"]');
            if (el) el.addEventListener('click', () => { window.__koraTextFired = true; }, { capture: true, once: true });
          })()`,
          'armTextClick'
        ).catch(() => undefined);
        await this.clickCoords(clickX, clickY, speedMode, `Klik "${match.label.slice(0, 20)}"`);
        try {
          const fired = await this.evalInFrame<boolean>(
            matchFrame,
            'window.__koraTextFired === true',
            'checkTextClick'
          );
          if (!fired) {
            await this.evalInFrame(
              matchFrame,
              `(() => {
                const el = document.querySelector('[data-kora-tmp-text="1"]');
                if (el) { el.focus?.(); el.click?.(); el.removeAttribute('data-kora-tmp-text'); }
              })()`,
              'fallbackTextClick'
            );
          }
        } catch {
          // navigated
        }
      }
    }
    return match.label;
  }

  async clickCoords(
    x: number,
    y: number,
    speedMode: AgentSpeedMode = 'fast',
    label = 'Klikken',
    highlightRect?: { left: number; top: number; width: number; height: number } | null
  ): Promise<void> {
    await this.moveCursorVisualAndCdp(x, y, speedMode, label, highlightRect ?? null);
    await this.evalJs(`window.__koraCursor?.pulse(${x}, ${y})`, 'cursorPulse').catch(
      () => undefined
    );

    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(speedMode === 'fast' ? 22 : 55);
    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(speedMode === 'fast' ? 35 : 90);
  }

  async hoverElement(elementId: number, speedMode: AgentSpeedMode = 'fast'): Promise<void> {
    const geom = await this.resolveElementGeometry(elementId);
    await this.moveCursorVisualAndCdp(geom.x, geom.y, speedMode, 'Aanwijzen', geom);
  }

  private async ensureInputValueSet(elementId: number, expectedText: string, clear: boolean): Promise<void> {
    const targetFrame = this.getTargetFrame(elementId);
    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        if (!hit) return;
        const el = hit.el;
        const expected = ${JSON.stringify(expectedText)};
        const shouldClear = ${JSON.stringify(clear)};
        if ('value' in el) {
          const cur = String(el.value || '');
          const matches = shouldClear ? cur === expected : cur.endsWith(expected);
          if (!matches) {
            const nextVal = shouldClear ? expected : (cur + expected);
            el.focus();
            const proto = el.tagName === 'TEXTAREA'
              ? (el.ownerDocument.defaultView?.HTMLTextAreaElement || HTMLTextAreaElement).prototype
              : (el.ownerDocument.defaultView?.HTMLInputElement || HTMLInputElement).prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, nextVal);
            else el.value = nextVal;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: expected }));
          }
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (el.isContentEditable) {
          const cur = String(el.textContent || '');
          if (shouldClear ? cur !== expected : !cur.endsWith(expected)) {
            el.focus();
            el.textContent = shouldClear ? expected : (cur + expected);
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: expected }));
          }
        }
      })()`,
      'verifyTypedValue'
    );
  }

  async typeElement(
    elementId: number,
    text: string,
    opts: {
      clear?: boolean;
      pressEnter?: boolean;
      speedMode?: AgentSpeedMode;
      visualLabel?: string;
    } = {}
  ): Promise<void> {
    const speedMode = opts.speedMode ?? 'fast';
    const clear = opts.clear ?? true;
    const targetFrame = this.getTargetFrame(elementId);
    const geom = await this.resolveElementGeometry(elementId);
    await this.clickCoords(geom.x, geom.y, speedMode, opts.visualLabel ?? 'Typen…', geom);

    // Ensure DOM focus inside target frame regardless of UI composer focus
    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        if (!hit) return;
        const el = hit.el;
        el.focus();
        if (${JSON.stringify(clear)}) {
          if ('value' in el) {
            const proto = el.tagName === 'TEXTAREA'
              ? (el.ownerDocument.defaultView?.HTMLTextAreaElement || HTMLTextAreaElement).prototype
              : (el.ownerDocument.defaultView?.HTMLInputElement || HTMLInputElement).prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      })()`,
      'focusAndClearInput'
    );

    if (speedMode === 'fast') {
      const chunkSize = 12;
      for (let i = 0; i < text.length; i += chunkSize) {
        const chunk = text.slice(i, i + chunkSize);
        await this.cdp('Input.insertText', { text: chunk });
        if (i + chunkSize < text.length) await sleep(14);
      }
    } else {
      for (const ch of text) {
        await this.cdp('Input.insertText', { text: ch });
        await sleep(24 + Math.floor(Math.random() * 26));
      }
    }

    // Verify typed value actually landed in DOM
    await this.ensureInputValueSet(elementId, text, clear);

    if (opts.pressEnter) {
      await this.pressKey('Enter');
    }
    await sleep(speedMode === 'fast' ? 25 : 65);
  }

  async selectOption(
    elementId: number,
    optionTextOrValue: string,
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<string> {
    const targetFrame = this.getTargetFrame(elementId);
    const geom = await this.resolveElementGeometry(elementId);
    await this.moveCursorVisualAndCdp(geom.x, geom.y, speedMode, 'Kiezen…', geom);

    if (geom.tag === 'select') {
      const selected = await this.evalInFrame<{ ok: boolean; label?: string; available?: string[] } | null>(
        targetFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${elementId});
          const el = hit?.el;
          if (!el || el.tagName !== 'SELECT') return null;
          const target = ${JSON.stringify(optionTextOrValue.toLowerCase().trim())};
          const opts = Array.from(el.options);
          let match = opts.find((o) => o.value.toLowerCase() === target || o.text.trim().toLowerCase() === target);
          if (!match) {
            match = opts.find((o) => o.text.toLowerCase().includes(target) || o.value.toLowerCase().includes(target));
          }
          if (!match) return { ok: false, available: opts.map((o) => o.text.trim()).slice(0, 12) };
          el.focus();
          el.value = match.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, label: match.text.trim() || match.value };
        })()`,
        'selectNativeOption'
      );

      if (!selected?.ok) {
        throw new Error(
          `Optie "${optionTextOrValue}" niet gevonden in select [${elementId}]. Beschikbaar: ${(selected?.available ?? []).join(', ')}`
        );
      }
      await this.evalJs(`window.__koraCursor?.pulse(${geom.x}, ${geom.y})`, 'cursorPulse').catch(
        () => undefined
      );
      return selected.label || optionTextOrValue;
    }

    // Custom ARIA combobox/dropdown fallback: click to open, then find matching option
    await this.clickCoords(geom.x, geom.y, speedMode, 'Open menu', geom);
    await sleep(180);
    const optionHit = await this.evalInFrame<{ localX: number; localY: number; text: string } | null>(
      targetFrame,
      `(() => {
        const target = ${JSON.stringify(optionTextOrValue.toLowerCase().trim())};
        const candidates = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], li, button'));
        const visible = candidates.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width >= 4 && r.height >= 4;
        });
        let hit = visible.find((c) => (c.innerText || '').trim().toLowerCase() === target);
        if (!hit) {
          hit = visible.find((c) => (c.innerText || '').trim().toLowerCase().includes(target));
        }
        if (!hit) return null;
        hit.setAttribute('data-kora-tmp-opt', '1');
        const r = hit.getBoundingClientRect();
        return { localX: Math.round(r.left + r.width / 2), localY: Math.round(r.top + r.height / 2), text: hit.innerText.trim() };
      })()`,
      'findDropdownOption'
    );

    if (!optionHit) {
      throw new Error(`Optie "${optionTextOrValue}" niet gevonden in dropdown [${elementId}].`);
    }
    await this.clickCoords(
      Math.round(geom.frameOx + optionHit.localX),
      Math.round(geom.frameOy + optionHit.localY),
      speedMode,
      'Optie kiezen'
    );
    return optionHit.text;
  }

  async setChecked(
    elementId: number,
    desired: boolean,
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<void> {
    const targetFrame = this.getTargetFrame(elementId);
    const state = await this.evalInFrame<{ checked: boolean } | null>(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        const el = hit?.el;
        if (!el) return null;
        if (typeof el.checked === 'boolean') return { checked: el.checked };
        if (el.tagName === 'LABEL') {
          const doc = el.ownerDocument || document;
          const forId = el.getAttribute('for');
          const inp = (forId ? doc.getElementById(forId) : null) || el.querySelector('input[type="radio"],input[type="checkbox"]');
          if (inp && typeof inp.checked === 'boolean') return { checked: inp.checked };
        }
        const ac = el.getAttribute('aria-checked');
        if (ac === 'true' || ac === 'false') return { checked: ac === 'true' };
        if (['DIV', 'LI', 'TD', 'SPAN', 'ARTICLE', 'SECTION'].includes(el.tagName)) {
          const nested = el.querySelector('input[type="radio"],input[type="checkbox"]');
          if (nested && typeof nested.checked === 'boolean') return { checked: nested.checked };
        }
        return { checked: false };
      })()`,
      'getCheckedState'
    );

    if (!state) {
      throw new Error(`Element [${elementId}] niet gevonden.`);
    }
    if (state.checked !== desired) {
      await this.clickElement(elementId, speedMode, desired ? 'Aanvinken' : 'Uitvinken');
    }
  }

  async setSliderValue(
    elementId: number,
    value: number,
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<void> {
    const targetFrame = this.getTargetFrame(elementId);
    const geom = await this.resolveElementGeometry(elementId);
    const meta = await this.evalInFrame<{
      isRangeInput: boolean;
      min: number;
      max: number;
      step: number;
      currentVal?: number;
      trackLeft: number;
      trackTop: number;
      trackWidth: number;
      trackHeight: number;
    } | null>(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        const el = hit?.el;
        if (!el) return null;
        const isRangeInput = el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'range';
        const min = parseFloat(el.getAttribute('min') ?? el.getAttribute('aria-valuemin') ?? '0');
        const max = parseFloat(el.getAttribute('max') ?? el.getAttribute('aria-valuemax') ?? '100');
        const step = parseFloat(el.getAttribute('step') ?? '1') || 1;
        const rawCur = isRangeInput ? el.value : (el.getAttribute('aria-valuenow') ?? el.getAttribute('value'));
        const currentVal = rawCur !== null && rawCur !== '' && !isNaN(parseFloat(rawCur)) ? parseFloat(rawCur) : undefined;

        let trackEl = el;
        let r = el.getBoundingClientRect();
        if (!isRangeInput && r.width < 48) {
          const ancestorTrack =
            (el.parentElement && el.parentElement.getBoundingClientRect().width >= 80 ? el.parentElement : null) ||
            el.closest('[class*="slider" i], [class*="track" i], [class*="rail" i]');
          if (ancestorTrack) {
            const ar = ancestorTrack.getBoundingClientRect();
            if (ar.width >= 80 && ar.height <= 90) {
              trackEl = ancestorTrack;
              r = ar;
            }
          }
        }

        return {
          isRangeInput,
          min: isNaN(min) ? 0 : min,
          max: isNaN(max) ? 100 : max,
          step,
          currentVal,
          trackLeft: hit.ox + r.left,
          trackTop: hit.oy + r.top,
          trackWidth: r.width,
          trackHeight: r.height,
        };
      })()`,
      'getSliderRange'
    );

    const min = meta?.min ?? 0;
    const max = meta?.max ?? 100;
    const trackLeft = geom.frameOx + (meta?.trackLeft ?? geom.localX - geom.width / 2);
    const trackWidth = Math.max(8, meta?.trackWidth ?? geom.width);
    const trackY = meta
      ? Math.round(geom.frameOy + meta.trackTop + meta.trackHeight / 2)
      : geom.y;
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0.5;
    const targetX = Math.round(trackLeft + Math.max(4, Math.min(trackWidth - 4, trackWidth * ratio)));

    await this.clickCoords(targetX, trackY, speedMode, `Waarde ${value}`, geom);

    if (!meta || meta.isRangeInput) {
      await this.evalInFrame(
        targetFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${elementId});
          const el = hit?.el;
          if (!el) return;
          const proto = (el.ownerDocument.defaultView?.HTMLInputElement || HTMLInputElement).prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, String(${value}));
          else el.value = String(${value});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
        'setSliderDomValue'
      );
      return;
    }

    // Custom ARIA role="slider": verify aria-valuenow; pierce OOPIFs & dispatch fallbacks if needed
    const readAriaNow = async (): Promise<number | null> =>
      await this.evalInFrame<number | null>(
        targetFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${elementId});
          const raw = hit?.el?.getAttribute('aria-valuenow');
          const parsed = raw !== null && raw !== undefined ? parseFloat(raw) : NaN;
          return isNaN(parsed) ? null : parsed;
        })()`,
        'readAriaValuenow'
      ).catch(() => null);

    let nowVal = await readAriaNow();
    if (nowVal !== null && Math.abs(nowVal - value) < 0.001) return;

    const isChildOopif = Boolean(targetFrame && targetFrame !== this.getMainFrame());
    if (isChildOopif) {
      this.webContents.sendInputEvent({
        type: 'mouseDown',
        x: targetX,
        y: trackY,
        button: 'left',
        clickCount: 1,
      });
      await sleep(20);
      this.webContents.sendInputEvent({
        type: 'mouseUp',
        x: targetX,
        y: trackY,
        button: 'left',
        clickCount: 1,
      });
      await sleep(30);
      nowVal = await readAriaNow();
      if (nowVal !== null && Math.abs(nowVal - value) < 0.001) return;
    }

    // Fallback 1: Dispatch MouseEvent proportional click inside targetFrame
    const localTargetX = Math.round(targetX - geom.frameOx);
    const localTrackY = Math.round(trackY - geom.frameOy);
    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        const el = hit?.el;
        if (!el) return;
        el.focus?.();
        const opts = {
          bubbles: true,
          cancelable: true,
          view: el.ownerDocument.defaultView || window,
          clientX: ${localTargetX},
          clientY: ${localTrackY},
          button: 0,
        };
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.dispatchEvent(new MouseEvent('click', opts));
      })()`,
      'domSliderTrackClick'
    ).catch(() => undefined);
    await sleep(25);

    nowVal = await readAriaNow();
    if (nowVal !== null && Math.abs(nowVal - value) < 0.001) return;

    // Fallback 2: Focus and step with ArrowRight / ArrowLeft keys (+ KeyboardEvent fallback inside frame)
    await this.evalInFrame(
      targetFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        const hit = findKoraElement(${elementId});
        hit?.el?.focus?.();
      })()`,
      'focusAriaSlider'
    ).catch(() => undefined);

    if (nowVal !== null && nowVal !== value) {
      const key = value > nowVal ? 'ArrowRight' : 'ArrowLeft';
      const sendKey = isChildOopif ? (value > nowVal ? 'Right' : 'Left') : null;
      let staleCount = 0;
      for (let i = 0; i < 35; i++) {
        if (sendKey) {
          this.webContents.sendInputEvent({ type: 'keyDown', keyCode: sendKey });
          this.webContents.sendInputEvent({ type: 'keyUp', keyCode: sendKey });
        } else {
          await this.pressKey(key);
        }
        await sleep(18);
        let nextVal = await readAriaNow();
        if (nextVal === nowVal) {
          await this.evalInFrame(
            targetFrame,
            `(() => {
              ${FIND_KORA_EL_HELPER}
              const hit = findKoraElement(${elementId});
              const el = hit?.el;
              if (!el) return;
              el.focus?.();
              const k = ${JSON.stringify(key)};
              el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
              el.dispatchEvent(new KeyboardEvent('keyup', { key: k, code: k, bubbles: true, cancelable: true }));
            })()`,
            'domSliderKeyStep'
          ).catch(() => undefined);
          await sleep(12);
          nextVal = await readAriaNow();
        }
        if (nextVal === null) break;
        if (Math.abs(nextVal - value) < 0.001) break;
        if ((key === 'ArrowRight' && nextVal >= value) || (key === 'ArrowLeft' && nextVal <= value)) break;
        if (nextVal === nowVal) {
          staleCount++;
          if (staleCount >= 2) break;
        } else {
          staleCount = 0;
        }
        nowVal = nextVal;
      }
    }
  }

  async dragAndDrop(
    fromElementId: number,
    target: { toElementId?: number; offsetX?: number; offsetY?: number },
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<void> {
    const fromFrame = this.getTargetFrame(fromElementId);
    const fromGeom = await this.resolveElementGeometry(fromElementId);
    let toX = fromGeom.x + (target.offsetX ?? 0);
    let toY = fromGeom.y + (target.offsetY ?? 0);

    if (typeof target.toElementId === 'number') {
      const toGeom = await this.resolveElementGeometry(target.toElementId);
      toX = toGeom.x;
      toY = toGeom.y;
    }

    const isHtml5Draggable = await this.evalInFrame<boolean>(
      fromFrame,
      `(() => {
        ${FIND_KORA_EL_HELPER}
        window.__koraNativeDropFired = false;
        window.addEventListener('drop', () => { window.__koraNativeDropFired = true; }, { capture: true, once: true });
        const hit = findKoraElement(${fromElementId});
        const el = hit?.el;
        if (!el) return false;
        return Boolean(el.getAttribute('draggable') === 'true' || (el.closest && el.closest('[draggable="true"]')));
      })()`,
      'armHtml5DropCheck'
    ).catch(() => false);

    await this.moveCursorVisualAndCdp(fromGeom.x, fromGeom.y, speedMode, 'Vastpakken…', fromGeom);
    this.webContents.sendInputEvent({
      type: 'mouseDown',
      x: fromGeom.x,
      y: fromGeom.y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(speedMode === 'fast' ? 40 : 90);

    const steps = speedMode === 'fast' ? 10 : 20;
    const totalMs = speedMode === 'fast' ? 160 : 420;
    const stepMs = Math.max(10, Math.round(totalMs / steps));

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = Math.round(fromGeom.x + (toX - fromGeom.x) * t);
      const y = Math.round(fromGeom.y + (toY - fromGeom.y) * t);
      this.webContents.sendInputEvent({
        type: 'mouseMove',
        x,
        y,
        modifiers: ['leftButtonDown'],
      });
      await this.evalJs(`window.__koraCursor?.move(${x}, ${y}, 'Slepen…')`, 'dragCursorMove').catch(
        () => undefined
      );
      await sleep(stepMs);
    }

    this.webContents.sendInputEvent({
      type: 'mouseUp',
      x: toX,
      y: toY,
      button: 'left',
      clickCount: 1,
    });
    await this.evalJs(`window.__koraCursor?.pulse(${toX}, ${toY})`, 'dragPulse').catch(
      () => undefined
    );
    this.cursorX = toX;
    this.cursorY = toY;
    await sleep(30);

    if (isHtml5Draggable) {
      const localFromX = fromGeom.localX;
      const localFromY = fromGeom.localY;
      const localToX = Math.round(toX - fromGeom.frameOx);
      const localToY = Math.round(toY - fromGeom.frameOy);
      const toIdArg = typeof target.toElementId === 'number' ? target.toElementId : null;

      await this.evalInFrame(
        fromFrame,
        `(() => {
          if (window.__koraNativeDropFired) return;
          ${FIND_KORA_EL_HELPER}
          ${HIT_TEST_HELPERS}
          const srcHit = findKoraElement(${fromElementId});
          const rawSrc = srcHit?.el;
          if (!rawSrc) return;
          const src = rawSrc.getAttribute('draggable') === 'true'
            ? rawSrc
            : (rawSrc.closest ? rawSrc.closest('[draggable="true"]') : null) || rawSrc;

          const toId = ${JSON.stringify(toIdArg)};
          const dstHit = toId !== null ? findKoraElement(toId) : null;
          const lx = Math.max(0, Math.min(window.innerWidth - 1, ${localToX}));
          const ly = Math.max(0, Math.min(window.innerHeight - 1, ${localToY}));
          let dst = dstHit?.el || deepElementFromPoint(lx, ly);
          if (!dst) dst = document.body;

          const dt = new DataTransfer();
          src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: ${localFromX}, clientY: ${localFromY} }));
          dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: lx, clientY: ly }));
          dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: lx, clientY: ly }));
          dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: lx, clientY: ly }));
          src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: lx, clientY: ly }));
        })()`,
        'dispatchHtml5DragDrop'
      ).catch(() => undefined);
    }

    await sleep(speedMode === 'fast' ? 45 : 100);
  }

  async pressKey(key: string): Promise<void> {
    const info = KEY_CODE_MAP[key] ?? {
      key,
      code: key,
      windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
    };

    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: info.key,
      code: info.code,
      windowsVirtualKeyCode: info.windowsVirtualKeyCode,
      nativeVirtualKeyCode: info.windowsVirtualKeyCode,
    });
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: info.key,
      code: info.code,
      windowsVirtualKeyCode: info.windowsVirtualKeyCode,
      nativeVirtualKeyCode: info.windowsVirtualKeyCode,
    });
  }

  async scroll(direction: 'up' | 'down' | 'top' | 'bottom', amount = 450): Promise<void> {
    const canMainScroll = await this.evalJs<boolean>(
      `(() => {
        const scrollable = document.documentElement.scrollHeight > window.innerHeight + 10;
        if (${JSON.stringify(direction)} === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
        else if (${JSON.stringify(direction)} === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        else if (${JSON.stringify(direction)} === 'up') window.scrollBy({ top: -${Math.abs(amount)}, behavior: 'smooth' });
        else window.scrollBy({ top: ${Math.abs(amount)}, behavior: 'smooth' });
        return scrollable;
      })()`,
      'scrollPage'
    ).catch(() => true);

    if (!canMainScroll && this.crossOriginFrames.length > 0) {
      for (const frame of this.crossOriginFrames) {
        if (frame.isDestroyed() || frame.detached) continue;
        await this.evalInFrame(
          frame,
          `(() => {
            if (${JSON.stringify(direction)} === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
            else if (${JSON.stringify(direction)} === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
            else if (${JSON.stringify(direction)} === 'up') window.scrollBy({ top: -${Math.abs(amount)}, behavior: 'smooth' });
            else window.scrollBy({ top: ${Math.abs(amount)}, behavior: 'smooth' });
          })()`,
          'scrollSubframe'
        ).catch(() => undefined);
      }
    }
    await sleep(220);
  }

  private async detectLoginElementIds(): Promise<{
    usernameId?: number;
    passwordId?: number;
    submitId?: number;
  }> {
    const frames: Array<WebFrameMain | null> = [
      this.getMainFrame(),
      ...this.crossOriginFrames.filter((f) => !f.isDestroyed() && !f.detached),
    ];

    let best: { usernameId?: number; passwordId?: number; submitId?: number } = {};

    for (const frame of frames) {
      if (!frame && frames.length > 1) continue;
      const res = await this.evalInFrame<{
        usernameId?: number;
        passwordId?: number;
        submitId?: number;
      }>(
        frame,
        `(() => {
          function collectTagged(root, out = []) {
            const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const el of nodes) {
              if (el.hasAttribute && el.hasAttribute('data-kora-id')) out.push(el);
              if (el.shadowRoot) collectTagged(el.shadowRoot, out);
              if (el.tagName === 'IFRAME') {
                try {
                  if (el.contentDocument) collectTagged(el.contentDocument, out);
                } catch {}
              }
            }
            return out;
          }
          const els = collectTagged(document);
          let passwordEl = els.find((el) => el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'password');
          let usernameEl = els.find((el) => {
            if (el.tagName !== 'INPUT') return false;
            const t = (el.type || 'text').toLowerCase();
            if (t === 'email') return true;
            if (t !== 'text' && t !== 'tel') return false;
            const meta = [
              el.getAttribute('autocomplete') || '',
              el.name || '',
              el.id || '',
              el.placeholder || '',
              el.getAttribute('aria-label') || ''
            ].join(' ').toLowerCase();
            return /email|e-mail|user|login|inlog|account|naam/.test(meta);
          });
          if (!usernameEl && passwordEl) {
            usernameEl = els.find((el) => el.tagName === 'INPUT' && (el.type || 'text').toLowerCase() === 'text');
          }

          function findSubmitIn(pool) {
            let btn = pool.find((el) => {
              if (el.tagName === 'BUTTON' && (el.type || '').toLowerCase() === 'submit') return true;
              if (el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'submit') return true;
              return false;
            });
            if (!btn) {
              btn = pool.find((el) => {
                if (el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button') return false;
                const txt = (el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
                return /log\\s*in|sign\\s*in|inloggen|aanmelden|verder|volgende|continue|next|submit/.test(txt);
              });
            }
            return btn;
          }

          let submitEl = null;
          const anchor = passwordEl || usernameEl;
          const scope = anchor && anchor.closest ? anchor.closest('form, [role="dialog"], [aria-modal="true"], dialog') : null;
          if (scope) {
            submitEl = findSubmitIn(els.filter((el) => scope.contains(el)));
          }
          if (!submitEl) {
            submitEl = findSubmitIn(els);
          }

          return {
            usernameId: usernameEl ? Number(usernameEl.getAttribute('data-kora-id')) : undefined,
            passwordId: passwordEl ? Number(passwordEl.getAttribute('data-kora-id')) : undefined,
            submitId: submitEl ? Number(submitEl.getAttribute('data-kora-id')) : undefined,
          };
        })()`,
        'detectLoginElementIds'
      ).catch(() => ({} as { usernameId?: number; passwordId?: number; submitId?: number }));

      if (res.passwordId !== undefined) return res;
      if (best.usernameId === undefined && res.usernameId !== undefined) best = res;
    }

    return best;
  }

  /**
   * STRICT ZERO-LEAK credential injection:
   * Fills username & password directly inside the page via CDP (with focus-proof local setter fallback)
   * without ever returning or logging the password. Supports auto-detecting fields when IDs are omitted.
   */
  async fillCredentialLocally(opts: {
    usernameElementId?: number;
    passwordElementId?: number;
    submitElementId?: number;
    username: string;
    password: string;
    speedMode?: AgentSpeedMode;
  }): Promise<{ filledUsername: boolean; filledPassword: boolean; submitted: boolean }> {
    const speedMode = opts.speedMode ?? 'fast';
    let usernameElId = opts.usernameElementId;
    let passwordElId = opts.passwordElementId;
    let submitElId = opts.submitElementId;

    if (usernameElId === undefined || passwordElId === undefined || submitElId === undefined) {
      const detected = await this.detectLoginElementIds();
      if (usernameElId === undefined) usernameElId = detected.usernameId;
      if (passwordElId === undefined) passwordElId = detected.passwordId;
      if (submitElId === undefined) submitElId = detected.submitId;
    }

    let filledUsername = false;
    let filledPassword = false;
    let submitted = false;

    if (typeof usernameElId === 'number') {
      await this.typeElement(usernameElId, opts.username, {
        clear: true,
        speedMode,
        visualLabel: 'Gebruikersnaam invullen',
      });
      filledUsername = true;
    }

    if (typeof passwordElId === 'number') {
      const pwFrame = this.getTargetFrame(passwordElId);
      const geom = await this.resolveElementGeometry(passwordElId);
      await this.clickCoords(geom.x, geom.y, speedMode, 'Wachtwoord invullen (Vault)', geom);

      await this.evalInFrame(
        pwFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${passwordElId});
          if (!hit) return;
          const el = hit.el;
          el.focus();
          const proto = (el.ownerDocument.defaultView?.HTMLInputElement || HTMLInputElement).prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, '');
          else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
        'focusAndClearPassword'
      );
      await this.cdp('Input.insertText', { text: opts.password });

      // Verify length > 0 locally without ever returning the plaintext password!
      const pwEmpty = await this.evalInFrame<boolean>(
        pwFrame,
        `(() => {
          ${FIND_KORA_EL_HELPER}
          const hit = findKoraElement(${passwordElId});
          return Boolean(hit && (!hit.el.value || hit.el.value.length === 0));
        })()`,
        'checkPasswordPopulated'
      );

      if (pwEmpty) {
        await this.evalInFrame(
          pwFrame,
          `(() => {
            ${FIND_KORA_EL_HELPER}
            const hit = findKoraElement(${passwordElId});
            if (!hit) return;
            const el = hit.el;
            el.focus();
            const pw = ${JSON.stringify(opts.password)};
            const proto = (el.ownerDocument.defaultView?.HTMLInputElement || HTMLInputElement).prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, pw);
            else el.value = pw;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: pw }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
          })()`,
          'fallbackSetPasswordLocally'
        );
      } else {
        await this.evalInFrame(
          pwFrame,
          `(() => {
            ${FIND_KORA_EL_HELPER}
            const hit = findKoraElement(${passwordElId});
            if (!hit) return;
            hit.el.dispatchEvent(new Event('change', { bubbles: true }));
            hit.el.dispatchEvent(new Event('blur', { bubbles: true }));
          })()`,
          'dispatchPasswordChange'
        );
      }
      filledPassword = true;
    }

    if (typeof submitElId === 'number') {
      await sleep(60);
      await this.clickElement(submitElId, speedMode, 'Inloggen');
      submitted = true;
    }

    return { filledUsername, filledPassword, submitted };
  }

  async captureScreenshot(withSom = false, quality = 55): Promise<string> {
    if (this.webContents.isDestroyed()) {
      throw new Error('Tabblad is gesloten.');
    }
    try {
      if (withSom) {
        const mainFrame = this.getMainFrame();
        const extraBoxes =
          this.lastSnapshot?.elements
            .filter((el) => {
              const mapped = this.elementFrameMap.get(el.id);
              return mapped && mainFrame && mapped !== mainFrame;
            })
            .map((el) => ({
              id: el.id,
              left: Math.round(el.rect.x - el.rect.w / 2),
              top: Math.round(el.rect.y - el.rect.h / 2),
              width: el.rect.w,
              height: el.rect.h,
            })) ?? [];
        await this.evalJs(buildSomOverlayScript(extraBoxes), 'addSomOverlay').catch(
          () => undefined
        );
        await sleep(30);
      }
      try {
        const res = await this.cdp<{ data: string }>('Page.captureScreenshot', {
          format: 'jpeg',
          quality,
        });
        return res.data;
      } catch {
        const image = await withTimeout(
          this.webContents.capturePage(),
          10_000,
          'capturePage'
        );
        return image.toJPEG(quality).toString('base64');
      }
    } finally {
      if (withSom) {
        await this.evalJs(REMOVE_SOM_OVERLAY_SCRIPT, 'removeSomOverlay').catch(
          () => undefined
        );
      }
    }
  }
}

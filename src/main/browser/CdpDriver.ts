import type { WebContents } from 'electron';
import type { AgentSpeedMode } from '../../shared/types';
import {
  DISTILL_PAGE_SCRIPT,
  REMOVE_SOM_OVERLAY_SCRIPT,
  SOM_OVERLAY_SCRIPT,
  type DomSnapshot,
} from './DomDistiller';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
        border: 1.5px solid #10A37F;
        background: rgba(16, 163, 127, 0.08);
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
        background: rgba(18, 19, 22, 0.92);
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.16);
        font: 500 11px/1.2 system-ui, -apple-system, sans-serif;
        padding: 3px 7px;
        border-radius: 999px;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(0,0,0,0.35);
      }
      .kora-ripple {
        position: fixed;
        width: 18px;
        height: 18px;
        margin-left: -9px;
        margin-top: -9px;
        border-radius: 50%;
        border: 2px solid #10A37F;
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
        <path d="M4 3L19.5 11.2L12.6 13.5L9.8 20.5L4 3Z" fill="#10A37F" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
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

interface ElementGeometry {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  tag: string;
  type?: string;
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

export class CdpDriver {
  private readonly webContents: WebContents;
  private attached = false;
  private cursorX = 120;
  private cursorY = 120;

  constructor(webContents: WebContents) {
    this.webContents = webContents;
    this.webContents.on('destroyed', () => {
      this.attached = false;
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

  private async cdp<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.ensureAttached();
    return (await this.webContents.debugger.sendCommand(method, params)) as T;
  }

  private async ensureCursorOverlay(): Promise<void> {
    try {
      await this.webContents.executeJavaScript(CURSOR_OVERLAY_SCRIPT, true);
    } catch {
      // page might be navigating
    }
  }

  async hideCursorOverlay(): Promise<void> {
    if (this.webContents.isDestroyed()) return;
    try {
      await this.webContents.executeJavaScript('window.__koraCursor?.hide()', true);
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
    const totalMs = speedMode === 'fast' ? 95 : 320;
    const stepDelay = Math.max(8, Math.round(totalMs / steps));

    const startX = this.cursorX;
    const startY = this.cursorY;

    if (highlightRect !== undefined) {
      await this.webContents
        .executeJavaScript(
          `window.__koraCursor?.highlight(${JSON.stringify(highlightRect)})`,
          true
        )
        .catch(() => undefined);
    }

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      // Ease out cubic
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
      await this.webContents
        .executeJavaScript(
          `window.__koraCursor?.move(${x}, ${y}, ${JSON.stringify(label ?? '')})`,
          true
        )
        .catch(() => undefined);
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
        return (await this.webContents.executeJavaScript(
          DISTILL_PAGE_SCRIPT,
          true
        )) as DomSnapshot;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await sleep(250);
        }
      }
    }
    throw lastErr;
  }

  private async resolveElementGeometry(elementId: number): Promise<ElementGeometry> {
    const geom = (await this.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-kora-id="${elementId}"]');
        if (!el) return null;
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          left: Math.round(r.left),
          top: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || undefined
        };
      })()`,
      true
    )) as ElementGeometry | null;

    if (!geom) {
      throw new Error(`Element [${elementId}] niet gevonden op de huidige pagina.`);
    }
    return geom;
  }

  async clickElement(
    elementId: number,
    speedMode: AgentSpeedMode = 'fast',
    label = 'Klikken'
  ): Promise<void> {
    const geom = await this.resolveElementGeometry(elementId);
    await this.webContents
      .executeJavaScript(
        `(() => {
          window.__koraClickFired = false;
          const el = document.querySelector('[data-kora-id="${elementId}"]');
          if (!el) return;
          el.addEventListener('click', () => { window.__koraClickFired = true; }, { capture: true, once: true });
        })()`,
        true
      )
      .catch(() => undefined);

    await this.clickCoords(geom.x, geom.y, speedMode, label, geom);

    try {
      const fired = (await this.webContents.executeJavaScript(
        'window.__koraClickFired === true',
        true
      )) as boolean;
      if (!fired) {
        await this.webContents.executeJavaScript(
          `(() => {
            const el = document.querySelector('[data-kora-id="${elementId}"]');
            if (!el) return;
            if (typeof el.focus === 'function') el.focus();
            if (typeof el.click === 'function') el.click();
          })()`,
          true
        );
      }
    } catch {
      // Page likely already started navigating due to click — treat as succeeded
    }
  }

  async clickCoords(
    x: number,
    y: number,
    speedMode: AgentSpeedMode = 'fast',
    label = 'Klikken',
    highlightRect?: { left: number; top: number; width: number; height: number } | null
  ): Promise<void> {
    await this.moveCursorVisualAndCdp(x, y, speedMode, label, highlightRect ?? null);
    await this.webContents
      .executeJavaScript(`window.__koraCursor?.pulse(${x}, ${y})`, true)
      .catch(() => undefined);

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
    const geom = await this.resolveElementGeometry(elementId);
    await this.clickCoords(geom.x, geom.y, speedMode, opts.visualLabel ?? 'Typen…', geom);

    if (clear) {
      await this.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-kora-id="${elementId}"]');
          if (!el) return;
          el.focus();
          if ('value' in el) {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()`,
        true
      );
    }

    if (speedMode === 'fast') {
      // Chunked insertText + small delay keeps survey filling super fast yet visibly animated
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
    const geom = await this.resolveElementGeometry(elementId);
    await this.moveCursorVisualAndCdp(geom.x, geom.y, speedMode, 'Kiezen…', geom);

    if (geom.tag === 'select') {
      const selected = (await this.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-kora-id="${elementId}"]');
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
        true
      )) as { ok: boolean; label?: string; available?: string[] } | null;

      if (!selected?.ok) {
        throw new Error(
          `Optie "${optionTextOrValue}" niet gevonden in select [${elementId}]. Beschikbaar: ${(selected?.available ?? []).join(', ')}`
        );
      }
      await this.webContents
        .executeJavaScript(`window.__koraCursor?.pulse(${geom.x}, ${geom.y})`, true)
        .catch(() => undefined);
      return selected.label || optionTextOrValue;
    }

    // Custom ARIA combobox/dropdown fallback: click to open, then find matching option
    await this.clickCoords(geom.x, geom.y, speedMode, 'Open menu', geom);
    await sleep(160);
    const optionId = (await this.webContents.executeJavaScript(
      `(() => {
        const target = ${JSON.stringify(optionTextOrValue.toLowerCase().trim())};
        const candidates = Array.from(document.querySelectorAll('[role="option"], li, button'));
        const hit = candidates.find((c) => {
          const r = c.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          const txt = (c.innerText || '').trim().toLowerCase();
          return txt === target || txt.includes(target);
        });
        if (!hit) return null;
        hit.setAttribute('data-kora-tmp-opt', '1');
        const r = hit.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text: hit.innerText.trim() };
      })()`,
      true
    )) as { x: number; y: number; text: string } | null;

    if (!optionId) {
      throw new Error(`Optie "${optionTextOrValue}" niet gevonden in dropdown [${elementId}].`);
    }
    await this.clickCoords(optionId.x, optionId.y, speedMode, 'Optie kiezen');
    return optionId.text;
  }

  async setChecked(
    elementId: number,
    desired: boolean,
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<void> {
    const state = (await this.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-kora-id="${elementId}"]');
        if (!el) return null;
        if (typeof el.checked === 'boolean') return { checked: el.checked };
        const ac = el.getAttribute('aria-checked');
        return { checked: ac === 'true' };
      })()`,
      true
    )) as { checked: boolean } | null;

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
    const geom = await this.resolveElementGeometry(elementId);
    const meta = (await this.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-kora-id="${elementId}"]');
        if (!el) return null;
        const min = parseFloat(el.getAttribute('min') ?? '0');
        const max = parseFloat(el.getAttribute('max') ?? '100');
        return { min, max };
      })()`,
      true
    )) as { min: number; max: number } | null;

    const min = meta?.min ?? 0;
    const max = meta?.max ?? 100;
    const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0.5;
    const targetX = Math.round(geom.left + Math.max(4, Math.min(geom.width - 4, geom.width * ratio)));

    await this.clickCoords(targetX, geom.y, speedMode, `Waarde ${value}`, geom);

    await this.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector('[data-kora-id="${elementId}"]');
        if (!el) return;
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (desc && desc.set) desc.set.call(el, String(${value}));
        else el.value = String(${value});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`,
      true
    );
  }

  async dragAndDrop(
    fromElementId: number,
    target: { toElementId?: number; offsetX?: number; offsetY?: number },
    speedMode: AgentSpeedMode = 'fast'
  ): Promise<void> {
    const fromGeom = await this.resolveElementGeometry(fromElementId);
    let toX = fromGeom.x + (target.offsetX ?? 0);
    let toY = fromGeom.y + (target.offsetY ?? 0);
    let toGeom: ElementGeometry | null = null;

    if (typeof target.toElementId === 'number') {
      toGeom = await this.resolveElementGeometry(target.toElementId);
      toX = toGeom.x;
      toY = toGeom.y;
    }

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
      await this.webContents
        .executeJavaScript(`window.__koraCursor?.move(${x}, ${y}, 'Slepen…')`, true)
        .catch(() => undefined);
      await sleep(stepMs);
    }

    this.webContents.sendInputEvent({
      type: 'mouseUp',
      x: toX,
      y: toY,
      button: 'left',
      clickCount: 1,
    });
    await this.webContents
      .executeJavaScript(`window.__koraCursor?.pulse(${toX}, ${toY})`, true)
      .catch(() => undefined);
    this.cursorX = toX;
    this.cursorY = toY;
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
    await this.webContents.executeJavaScript(
      `(() => {
        if (${JSON.stringify(direction)} === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
        else if (${JSON.stringify(direction)} === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        else if (${JSON.stringify(direction)} === 'up') window.scrollBy({ top: -${Math.abs(amount)}, behavior: 'smooth' });
        else window.scrollBy({ top: ${Math.abs(amount)}, behavior: 'smooth' });
      })()`,
      true
    );
    await sleep(220);
  }

  /**
   * STRICT ZERO-LEAK credential injection:
   * Fills username & password directly inside the page via CDP without ever returning or logging the password.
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
    let filledUsername = false;
    let filledPassword = false;
    let submitted = false;

    if (typeof opts.usernameElementId === 'number') {
      await this.typeElement(opts.usernameElementId, opts.username, {
        clear: true,
        speedMode,
        visualLabel: 'Gebruikersnaam invullen',
      });
      filledUsername = true;
    }

    if (typeof opts.passwordElementId === 'number') {
      const geom = await this.resolveElementGeometry(opts.passwordElementId);
      await this.clickCoords(geom.x, geom.y, speedMode, 'Wachtwoord invullen (Vault)', geom);

      await this.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-kora-id="${opts.passwordElementId}"]');
          if (!el) return;
          el.focus();
          const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          if (desc && desc.set) desc.set.call(el, '');
          else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
        true
      );
      await this.cdp('Input.insertText', { text: opts.password });
      filledPassword = true;
    }

    if (typeof opts.submitElementId === 'number') {
      await this.clickElement(opts.submitElementId, speedMode, 'Inloggen');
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
        await this.webContents.executeJavaScript(SOM_OVERLAY_SCRIPT, true);
        await sleep(30);
      }
      try {
        const res = await this.cdp<{ data: string }>('Page.captureScreenshot', {
          format: 'jpeg',
          quality,
        });
        return res.data;
      } catch {
        const image = await this.webContents.capturePage();
        return image.toJPEG(quality).toString('base64');
      }
    } finally {
      if (withSom) {
        await this.webContents
          .executeJavaScript(REMOVE_SOM_OVERLAY_SCRIPT, true)
          .catch(() => undefined);
      }
    }
  }
}

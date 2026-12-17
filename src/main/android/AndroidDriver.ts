import { execFile } from 'node:child_process';
import type { AgentSpeedMode, AndroidAppInfo } from '../../shared/types';
import {
  parseAndroidUiXml,
  type AndroidUiElement,
  type AndroidUiSnapshot,
} from './AndroidUiDistiller';

const APP_PACKAGE_ALIASES: Record<string, { packageName: string; label: string }> = {
  'play store': { packageName: 'com.android.vending', label: 'Google Play Store' },
  playstore: { packageName: 'com.android.vending', label: 'Google Play Store' },
  'google play': { packageName: 'com.android.vending', label: 'Google Play Store' },
  'google play store': { packageName: 'com.android.vending', label: 'Google Play Store' },
  pawns: { packageName: 'com.iproyal.android', label: 'Pawns.app' },
  'pawns.app': { packageName: 'com.iproyal.android', label: 'Pawns.app' },
  'pawns app': { packageName: 'com.iproyal.android', label: 'Pawns.app' },
  iproyal: { packageName: 'com.iproyal.android', label: 'Pawns.app' },
  whatsapp: { packageName: 'com.whatsapp', label: 'WhatsApp' },
  instagram: { packageName: 'com.instagram.android', label: 'Instagram' },
  chrome: { packageName: 'com.android.chrome', label: 'Chrome' },
  settings: { packageName: 'com.android.settings', label: 'Instellingen' },
  instellingen: { packageName: 'com.android.settings', label: 'Instellingen' },
  gmail: { packageName: 'com.google.android.gm', label: 'Gmail' },
  youtube: { packageName: 'com.google.android.youtube', label: 'YouTube' },
  tiktok: { packageName: 'com.zhiliaoapp.musically', label: 'TikTok' },
  facebook: { packageName: 'com.facebook.katana', label: 'Facebook' },
};

const KNOWN_LABELS_BY_PKG = new Map<string, string>(
  Object.values(APP_PACKAGE_ALIASES).map((entry) => [entry.packageName, entry.label])
);

const KEYCODE_MAP: Record<string, string> = {
  BACK: 'KEYCODE_BACK',
  HOME: 'KEYCODE_HOME',
  RECENTS: 'KEYCODE_APP_SWITCH',
  APP_SWITCH: 'KEYCODE_APP_SWITCH',
  ENTER: 'KEYCODE_ENTER',
  RETURN: 'KEYCODE_ENTER',
  TAB: 'KEYCODE_TAB',
  ESCAPE: 'KEYCODE_ESCAPE',
  ESC: 'KEYCODE_ESCAPE',
  BACKSPACE: 'KEYCODE_DEL',
  DEL: 'KEYCODE_DEL',
  DELETE: 'KEYCODE_FORWARD_DEL',
  SPACE: 'KEYCODE_SPACE',
  UP: 'KEYCODE_DPAD_UP',
  DOWN: 'KEYCODE_DPAD_DOWN',
  LEFT: 'KEYCODE_DPAD_LEFT',
  RIGHT: 'KEYCODE_DPAD_RIGHT',
  VOLUME_UP: 'KEYCODE_VOLUME_UP',
  VOLUME_DOWN: 'KEYCODE_VOLUME_DOWN',
  POWER: 'KEYCODE_POWER',
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function resolveAndroidAppPackage(appOrAlias: string): string {
  const trimmed = appOrAlias.trim();
  if (!trimmed) return 'com.android.vending';
  const alias = APP_PACKAGE_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias.packageName;
  return trimmed;
}

export function escapeAdbInputText(raw: string): string {
  const normalized = raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\r?\n/g, ' ');

  let out = '';
  for (const ch of normalized) {
    if (ch === ' ' || ch === '\t') {
      out += '%s';
    } else if (/^[a-zA-Z0-9._,@:+/-]$/.test(ch)) {
      out += ch;
    } else if (/[\\&;()<>$`"'\s*?~!#{}[\]^|]/.test(ch)) {
      out += `\\${ch}`;
    } else if (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126) {
      out += ch;
    }
  }
  return out;
}

export function parseNotificationsDump(
  raw: string,
  limit = 10
): Array<{ pkg: string; title: string; text: string }> {
  const results: Array<{ pkg: string; title: string; text: string }> = [];
  const seen = new Set<string>();
  const blocks = raw.split(/NotificationRecord\(/g).slice(1);

  for (const block of blocks) {
    if (results.length >= limit) break;
    const pkgMatch = block.match(/\bpkg=([^\s)]+)/);
    const pkg = pkgMatch?.[1]?.trim() ?? '';
    if (!pkg || pkg === 'android' || pkg === 'com.android.systemui') continue;

    const titleMatch = block.match(/android\.title=String\s*\(([^)]*)\)/);
    const textMatch = block.match(/android\.text=String\s*\(([^)]*)\)/);
    const bigTextMatch = block.match(/android\.bigText=String\s*\(([^)]*)\)/);

    const title = (titleMatch?.[1] ?? '').trim();
    const text = (bigTextMatch?.[1] ?? textMatch?.[1] ?? '').trim();
    if (!title && !text) continue;

    const dedupe = `${pkg}|${title}|${text}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    results.push({ pkg, title: title.slice(0, 120), text: text.slice(0, 240) });
  }

  return results;
}

export interface AndroidDriverOptions {
  adbPath: string;
  serial: string;
  env?: NodeJS.ProcessEnv;
}

export class AndroidDriver {
  private readonly adbPath: string;
  readonly serial: string;
  private readonly env?: NodeJS.ProcessEnv;
  private cachedSize: { width: number; height: number } | null = null;
  private cmdQueue: Promise<unknown> = Promise.resolve();

  constructor(opts: AndroidDriverOptions) {
    this.adbPath = opts.adbPath;
    this.serial = opts.serial;
    this.env = opts.env;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.cmdQueue.then(fn, fn);
    this.cmdQueue = run.catch(() => undefined);
    return run;
  }

  private execAdbText(args: string[], timeoutMs = 15_000): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        ['-s', this.serial, ...args],
        {
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024 * 8,
          env: this.env,
        },
        (err, stdout, stderr) => {
          if (err) {
            const msg = String(stderr || err.message || err).trim();
            reject(new Error(`ADB-fout (${args[0] ?? ''}): ${msg}`));
            return;
          }
          resolve(String(stdout));
        }
      );
    });
  }

  private execAdbBuffer(args: string[], timeoutMs = 15_000): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        ['-s', this.serial, ...args],
        {
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024 * 24,
          encoding: 'buffer',
          env: this.env,
        },
        (err, stdout, stderr) => {
          if (err) {
            const msg = Buffer.isBuffer(stderr)
              ? stderr.toString('utf8')
              : String(stderr || err.message);
            reject(new Error(`ADB-fout (${args[0] ?? ''}): ${msg.trim()}`));
            return;
          }
          resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
        }
      );
    });
  }

  async getScreenSize(refresh = false): Promise<{ width: number; height: number }> {
    if (this.cachedSize && !refresh) return this.cachedSize;
    try {
      const out = await this.execAdbText(['shell', 'wm', 'size'], 6000);
      const overrideMatch = out.match(/Override size:\s*(\d+)x(\d+)/i);
      const physicalMatch = out.match(/Physical size:\s*(\d+)x(\d+)/i);
      const match = overrideMatch ?? physicalMatch;
      if (match) {
        this.cachedSize = {
          width: Number.parseInt(match[1], 10) || 1080,
          height: Number.parseInt(match[2], 10) || 2400,
        };
        return this.cachedSize;
      }
    } catch {
      // fall back to default pixel profile
    }
    this.cachedSize = { width: 1080, height: 2400 };
    return this.cachedSize;
  }

  async getForegroundApp(): Promise<{ packageName: string; activityName?: string }> {
    try {
      const out = await this.execAdbText(
        ['shell', 'dumpsys', 'activity', 'activities'],
        7000
      );
      const focusMatch = out.match(
        /(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\/([a-zA-Z0-9_.]+)/
      );
      if (focusMatch) {
        return {
          packageName: focusMatch[1],
          activityName: focusMatch[2],
        };
      }
    } catch {
      // try window dump fallback
    }

    try {
      const winOut = await this.execAdbText(['shell', 'dumpsys', 'window'], 6000);
      const focusMatch = winOut.match(
        /mCurrentFocus=Window\{[^\}]*\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\/([^\s}]+)\}/
      );
      if (focusMatch) {
        return {
          packageName: focusMatch[1],
          activityName: focusMatch[2],
        };
      }
    } catch {
      // ignore
    }
    return { packageName: 'unknown' };
  }

  async captureScreenshot(opts?: {
    maxWidth?: number;
    quality?: number;
  }): Promise<{
    base64: string;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
  }> {
    return this.enqueue(async () => {
      const pngBuffer = await this.execAdbBuffer(['exec-out', 'screencap', '-p'], 12_000);
      const size = await this.getScreenSize();

      if (typeof process.versions.electron === 'string') {
        try {
          const electronMod = await import('electron');
          const nativeImage =
            electronMod.nativeImage ??
            (electronMod as unknown as { default?: typeof electronMod }).default?.nativeImage;
          if (nativeImage) {
            let img = nativeImage.createFromBuffer(pngBuffer);
            if (!img.isEmpty()) {
              const targetWidth = opts?.maxWidth ?? 540;
              const imgSize = img.getSize();
              if (targetWidth > 0 && imgSize.width > targetWidth) {
                img = img.resize({ width: targetWidth, quality: 'better' });
              }
              const jpegBuf = img.toJPEG(opts?.quality ?? 72);
              const finalSize = img.getSize();
              return {
                base64: jpegBuf.toString('base64'),
                mimeType: 'image/jpeg',
                width: finalSize.width || size.width,
                height: finalSize.height || size.height,
              };
            }
          }
        } catch {
          // fallback to raw PNG below
        }
      }

      return {
        base64: pngBuffer.toString('base64'),
        mimeType: 'image/png',
        width: size.width,
        height: size.height,
      };
    });
  }

  async captureUiSnapshot(): Promise<AndroidUiSnapshot> {
    return this.enqueue(async () => {
      const [size, fg] = await Promise.all([
        this.getScreenSize(),
        this.getForegroundApp(),
      ]);

      let xml = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.execAdbText(
            ['shell', 'uiautomator', 'dump', '/sdcard/kora_ui.xml'],
            12_000
          );
          const dumped = await this.execAdbText(
            ['exec-out', 'cat', '/sdcard/kora_ui.xml'],
            8000
          );
          if (dumped.includes('<hierarchy')) {
            xml = dumped;
            break;
          }
        } catch {
          if (attempt === 0) {
            await sleep(350);
          }
        }
      }

      if (!xml.includes('<hierarchy')) {
        return {
          packageName: fg.packageName,
          activityName: fg.activityName,
          screenWidth: size.width,
          screenHeight: size.height,
          elements: [],
          textBlocks: [],
          hasScrollable: true,
          hasWebView: false,
          visualOnly: true,
          fingerprint: `empty-${fg.packageName}-${Date.now()}`,
          capturedAt: Date.now(),
        };
      }

      return parseAndroidUiXml(xml, {
        width: size.width,
        height: size.height,
        packageName: fg.packageName !== 'unknown' ? fg.packageName : undefined,
        activityName: fg.activityName,
      });
    });
  }

  async tap(x: number, y: number, _speedMode?: AgentSpeedMode): Promise<void> {
    const px = Math.max(0, Math.round(x));
    const py = Math.max(0, Math.round(y));
    await this.enqueue(() =>
      this.execAdbText(['shell', 'input', 'tap', String(px), String(py)], 8000)
    );
  }

  async longPress(x: number, y: number, durationMs = 650): Promise<void> {
    const px = Math.max(0, Math.round(x));
    const py = Math.max(0, Math.round(y));
    const dur = Math.max(300, Math.min(3000, Math.round(durationMs)));
    await this.enqueue(() =>
      this.execAdbText(
        ['shell', 'input', 'swipe', String(px), String(py), String(px), String(py), String(dur)],
        10_000
      )
    );
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs = 300
  ): Promise<void> {
    const dur = Math.max(80, Math.min(2500, Math.round(durationMs)));
    await this.enqueue(() =>
      this.execAdbText(
        [
          'shell',
          'input',
          'swipe',
          String(Math.round(x1)),
          String(Math.round(y1)),
          String(Math.round(x2)),
          String(Math.round(y2)),
          String(dur),
        ],
        10_000
      )
    );
  }

  async scroll(
    direction: 'up' | 'down' | 'left' | 'right',
    fraction = 0.52
  ): Promise<void> {
    const { width, height } = await this.getScreenSize();
    const frac = Math.max(0.15, Math.min(0.85, fraction));
    const midX = Math.round(width * 0.5);
    const midY = Math.round(height * 0.5);
    const dy = Math.round(height * frac * 0.5);
    const dx = Math.round(width * frac * 0.5);

    if (direction === 'down') {
      await this.swipe(midX, Math.min(height - 120, midY + dy), midX, Math.max(140, midY - dy), 320);
    } else if (direction === 'up') {
      await this.swipe(midX, Math.max(140, midY - dy), midX, Math.min(height - 120, midY + dy), 320);
    } else if (direction === 'right') {
      await this.swipe(Math.min(width - 80, midX + dx), midY, Math.max(80, midX - dx), midY, 280);
    } else {
      await this.swipe(Math.max(80, midX - dx), midY, Math.min(width - 80, midX + dx), midY, 280);
    }
  }

  async typeText(
    text: string,
    opts?: { clear?: boolean; pressEnter?: boolean }
  ): Promise<void> {
    if (opts?.clear) {
      await this.enqueue(async () => {
        // Move cursor to end, select all (Ctrl+A via keycombination on API 34), then delete
        await this.execAdbText(['shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'], 5000).catch(
          () => undefined
        );
        await this.execAdbText(['shell', 'input', 'keycombination', '113', '29'], 5000).catch(
          () => undefined
        );
        await this.execAdbText(['shell', 'input', 'keyevent', 'KEYCODE_DEL'], 5000).catch(
          () => undefined
        );
      });
    }

    const escaped = escapeAdbInputText(text);
    if (escaped) {
      await this.enqueue(() =>
        this.execAdbText(['shell', 'input', 'text', escaped], 12_000)
      );
    }

    if (opts?.pressEnter) {
      await this.pressKey('ENTER');
    }
  }

  async pressKey(key: string): Promise<void> {
    const upper = key.trim().toUpperCase();
    const mapped =
      KEYCODE_MAP[upper] ??
      (upper.startsWith('KEYCODE_') || /^\d+$/.test(upper) ? upper : 'KEYCODE_ENTER');
    await this.enqueue(() =>
      this.execAdbText(['shell', 'input', 'keyevent', mapped], 6000)
    );
  }

  async isPackageInstalled(packageName: string): Promise<boolean> {
    try {
      const out = await this.execAdbText(['shell', 'pm', 'path', packageName], 6000);
      return out.trim().startsWith('package:');
    } catch {
      return false;
    }
  }

  async openPlayStore(queryOrPackage?: string): Promise<void> {
    const trimmed = (queryOrPackage ?? '').trim();
    if (!trimmed) {
      await this.enqueue(() =>
        this.execAdbText(
          ['shell', 'monkey', '-p', 'com.android.vending', '-c', 'android.intent.category.LAUNCHER', '1'],
          10_000
        )
      );
      return;
    }

    const resolved = resolveAndroidAppPackage(trimmed);
    const isExactPkg =
      resolved !== 'com.android.vending' &&
      /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(resolved);

    const uri = isExactPkg
      ? `market://details?id=${resolved}`
      : `market://search?q=${encodeURIComponent(trimmed)}&c=apps`;

    await this.enqueue(() =>
      this.execAdbText(
        ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', uri],
        10_000
      )
    );
  }

  async openApp(
    appOrPackage: string
  ): Promise<{ packageName: string; openedPlayStore?: boolean }> {
    const pkg = resolveAndroidAppPackage(appOrPackage);
    const installed = await this.isPackageInstalled(pkg);
    if (installed) {
      await this.enqueue(() =>
        this.execAdbText(
          ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'],
          10_000
        )
      );
      return { packageName: pkg, openedPlayStore: false };
    }

    // Open app listing directly in Play Store so agent or user can install immediately
    const uri =
      pkg.includes('.') && pkg !== 'com.android.vending'
        ? `market://details?id=${pkg}`
        : `market://search?q=${encodeURIComponent(appOrPackage)}&c=apps`;
    await this.enqueue(() =>
      this.execAdbText(
        ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', uri],
        10_000
      )
    );
    return { packageName: pkg, openedPlayStore: true };
  }

  async openUrl(url: string): Promise<void> {
    const clean = url.trim();
    if (!clean) return;
    await this.enqueue(() =>
      this.execAdbText(
        ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', clean],
        10_000
      )
    );
  }

  async listInstalledApps(): Promise<AndroidAppInfo[]> {
    const [thirdPartyOut, systemOut] = await Promise.all([
      this.execAdbText(['shell', 'pm', 'list', 'packages', '-3'], 10_000).catch(() => ''),
      this.execAdbText(['shell', 'pm', 'list', 'packages', '-s'], 10_000).catch(() => ''),
    ]);

    const pkgs = new Set<string>();
    for (const line of thirdPartyOut.split(/\r?\n/)) {
      const m = line.trim().match(/^package:(.+)$/);
      if (m?.[1]) pkgs.add(m[1].trim());
    }
    for (const core of [
      'com.android.vending',
      'com.android.chrome',
      'com.android.settings',
      'com.google.android.gm',
      'com.google.android.youtube',
    ]) {
      if (systemOut.includes(`package:${core}`)) {
        pkgs.add(core);
      }
    }

    return Array.from(pkgs)
      .sort()
      .map((packageName) => ({
        packageName,
        label: KNOWN_LABELS_BY_PKG.get(packageName),
      }));
  }

  async readNotifications(): Promise<
    Array<{ pkg: string; title: string; text: string }>
  > {
    const out = await this.execAdbText(
      ['shell', 'dumpsys', 'notification', '--noredact'],
      10_000
    ).catch(() => '');
    return parseNotificationsDump(out, 10);
  }

  async fillCredentialLocally(opts: {
    username: string;
    password: string;
    usernameElementId?: number;
    passwordElementId?: number;
    submitElementId?: number;
    snapshot?: AndroidUiSnapshot;
  }): Promise<{ filledUsername: boolean; filledPassword: boolean; submitted: boolean }> {
    const snap = opts.snapshot ?? (await this.captureUiSnapshot());

    let userEl: AndroidUiElement | undefined =
      opts.usernameElementId !== undefined
        ? snap.elements.find((e) => e.id === opts.usernameElementId)
        : undefined;
    let passEl: AndroidUiElement | undefined =
      opts.passwordElementId !== undefined
        ? snap.elements.find((e) => e.id === opts.passwordElementId)
        : undefined;
    let submitEl: AndroidUiElement | undefined =
      opts.submitElementId !== undefined
        ? snap.elements.find((e) => e.id === opts.submitElementId)
        : undefined;

    if (!userEl) {
      userEl =
        snap.elements.find(
          (e) =>
            e.role === 'input' &&
            !/wachtwoord|password|pin/i.test(`${e.label} ${e.resourceId}`)
        ) ?? snap.elements.find((e) => e.role === 'input');
    }

    if (!passEl) {
      passEl =
        snap.elements.find((e) => e.role === 'password' || e.isPassword) ??
        snap.elements.find(
          (e) =>
            e.role === 'input' &&
            /wachtwoord|password|pass/i.test(`${e.label} ${e.resourceId}`)
        );
    }

    if (!submitEl) {
      submitEl = snap.elements.find(
        (e) =>
          e.role === 'button' &&
          /^(inloggen|log\s*in|sign\s*in|aanmelden|continue|doorgaan|verder|next|submit)$/i.test(
            e.label.trim()
          )
      );
    }

    let filledUsername = false;
    let filledPassword = false;
    let submitted = false;

    if (userEl && opts.username) {
      await this.tap(userEl.bounds.cx, userEl.bounds.cy);
      await sleep(180);
      await this.typeText(opts.username, { clear: true });
      filledUsername = true;
      await sleep(160);
    }

    if (passEl && opts.password) {
      await this.tap(passEl.bounds.cx, passEl.bounds.cy);
      await sleep(180);
      await this.typeText(opts.password, { clear: true });
      filledPassword = true;
      await sleep(160);
    }

    if (submitEl && (filledUsername || filledPassword)) {
      await this.tap(submitEl.bounds.cx, submitEl.bounds.cy);
      submitted = true;
    }

    return { filledUsername, filledPassword, submitted };
  }
}

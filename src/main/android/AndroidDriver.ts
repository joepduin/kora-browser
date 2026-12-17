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
  telegram: { packageName: 'org.telegram.messenger', label: 'Telegram' },
  discord: { packageName: 'com.discord', label: 'Discord' },
  twitter: { packageName: 'com.twitter.android', label: 'X (Twitter)' },
  x: { packageName: 'com.twitter.android', label: 'X (Twitter)' },
  reddit: { packageName: 'com.reddit.frontpage', label: 'Reddit' },
  spotify: { packageName: 'com.spotify.music', label: 'Spotify' },
  snapchat: { packageName: 'com.snapchat.android', label: 'Snapchat' },
  attapoll: { packageName: 'com.requapp.attapoll', label: 'AttaPoll' },
  'poll pay': { packageName: 'net.bitburst.pollpay', label: 'Poll Pay' },
  pollpay: { packageName: 'net.bitburst.pollpay', label: 'Poll Pay' },
  swagbucks: { packageName: 'com.prodege.swagbucksmobile', label: 'Swagbucks' },
  freecash: { packageName: 'com.freecash.app2', label: 'Freecash' },
  paypal: { packageName: 'com.paypal.android.p2pmobile', label: 'PayPal' },
  'play games': { packageName: 'com.google.android.play.games', label: 'Google Play Games' },
  files: { packageName: 'com.google.android.documentsui', label: 'Bestanden' },
  bestanden: { packageName: 'com.google.android.documentsui', label: 'Bestanden' },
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
  WAKEUP: 'KEYCODE_WAKEUP',
  PASTE: 'KEYCODE_PASTE',
  COPY: 'KEYCODE_COPY',
  CUT: 'KEYCODE_CUT',
  SEARCH: 'KEYCODE_SEARCH',
  MEDIA_PLAY_PAUSE: 'KEYCODE_MEDIA_PLAY_PAUSE',
  CLEAR: 'KEYCODE_CLEAR',
  PAGE_UP: 'KEYCODE_PAGE_UP',
  PAGE_DOWN: 'KEYCODE_PAGE_DOWN',
  MOVE_HOME: 'KEYCODE_MOVE_HOME',
  MOVE_END: 'KEYCODE_MOVE_END',
};

const DEFAULT_RUNTIME_PERMISSIONS = [
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function shellSingleQuote(raw: string): string {
  return `'${raw.replace(/'/g, "'\\''")}'`;
}

export function resolveAndroidAppPackage(appOrAlias: string): string {
  const trimmed = appOrAlias.trim();
  if (!trimmed) return 'com.android.vending';
  const alias = APP_PACKAGE_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias.packageName;
  return trimmed;
}

export function resolveSettingsIntent(section?: string): string {
  const key = (section ?? '').trim().toLowerCase();
  const map: Record<string, string> = {
    wifi: 'android.settings.WIFI_SETTINGS',
    'wi-fi': 'android.settings.WIFI_SETTINGS',
    network: 'android.settings.WIRELESS_SETTINGS',
    internet: 'android.settings.WIRELESS_SETTINGS',
    apps: 'android.settings.APPLICATION_SETTINGS',
    accounts: 'android.settings.SYNC_SETTINGS',
    battery: 'android.settings.BATTERY_SAVER_SETTINGS',
    notifications: 'android.settings.ALL_APPS_NOTIFICATION_SETTINGS',
    display: 'android.settings.DISPLAY_SETTINGS',
    date: 'android.settings.DATE_SETTINGS',
    location: 'android.settings.LOCATION_SOURCE_SETTINGS',
    privacy: 'android.settings.PRIVACY_SETTINGS',
  };
  return map[key] ?? 'android.settings.SETTINGS';
}

export function parseWifiStatus(dumpsysWifiOut: string): {
  wifiConnected: boolean;
  ssid?: string;
} {
  const text = dumpsysWifiOut ?? '';
  const disabled = /Wi-Fi is disabled/i.test(text);
  const hasConnectedState =
    /CONNECTED\/CONNECTED/i.test(text) ||
    /mNetworkInfo\s*\[[^\]]*state:\s*CONNECTED\/CONNECTED/i.test(text) ||
    /CurState=ConnectedState/i.test(text) ||
    (/Wi-Fi is enabled/i.test(text) && /mWifiInfo\s+SSID:\s*["']?(?!<unknown ssid>)[^"',\r\n]+/i.test(text));

  const ssidMatch =
    text.match(/mWifiInfo\s+SSID:\s*"?([^",\r\n]+)"?/i) ??
    text.match(/\bSSID:\s*"?([^",\r\n]+)"?/i);
  let ssid = ssidMatch?.[1]?.trim();
  if (!ssid || /<unknown\s*ssid>|none|null/i.test(ssid)) {
    ssid = undefined;
  }

  return {
    wifiConnected: !disabled && hasConnectedState,
    ssid,
  };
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
  limit = 50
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
    results.push({ pkg, title: title.slice(0, 160), text: text.slice(0, 320) });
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
    const dur = Math.max(60, Math.min(5000, Math.round(durationMs)));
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
        12_000
      )
    );
  }

  async scroll(
    direction: 'up' | 'down' | 'left' | 'right',
    fraction = 0.55,
    durationMs = 320
  ): Promise<void> {
    const { width, height } = await this.getScreenSize();
    const frac = Math.max(0.15, Math.min(0.95, fraction));
    const midX = Math.round(width * 0.5);
    const midY = Math.round(height * 0.5);
    const dy = Math.round(height * frac * 0.5);
    const dx = Math.round(width * frac * 0.5);
    const dur = Math.max(80, Math.min(3000, Math.round(durationMs)));

    if (direction === 'down') {
      await this.swipe(midX, Math.min(height - 90, midY + dy), midX, Math.max(110, midY - dy), dur);
    } else if (direction === 'up') {
      await this.swipe(midX, Math.max(110, midY - dy), midX, Math.min(height - 90, midY + dy), dur);
    } else if (direction === 'right') {
      await this.swipe(Math.min(width - 60, midX + dx), midY, Math.max(60, midX - dx), midY, dur);
    } else {
      await this.swipe(Math.max(60, midX - dx), midY, Math.min(width - 60, midX + dx), midY, dur);
    }
  }

  async typeText(
    text: string,
    opts?: { clear?: boolean; pressEnter?: boolean; hideKeyboard?: boolean }
  ): Promise<void> {
    if (opts?.clear) {
      await this.enqueue(async () => {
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

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 0) {
        const needsClipboardPaste = /[^\x20-\x7e]/.test(line);
        let pasted = false;
        if (needsClipboardPaste) {
          try {
            await this.setClipboard(line);
            await this.pressKey('PASTE');
            pasted = true;
          } catch {
            pasted = false;
          }
        }
        if (!pasted) {
          const escaped = escapeAdbInputText(line);
          if (escaped) {
            await this.enqueue(() =>
              this.execAdbText(['shell', 'input', 'text', escaped], 15_000)
            );
          }
        }
      }
      if (i < lines.length - 1) {
        await this.pressKey('ENTER');
      }
    }

    if (opts?.pressEnter) {
      await this.pressKey('ENTER');
    }

    if (opts?.hideKeyboard) {
      await this.hideKeyboard().catch(() => undefined);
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
      this.execAdbText(['shell', 'pm', 'list', 'packages', '-3'], 12_000).catch(() => ''),
      this.execAdbText(['shell', 'pm', 'list', 'packages', '-s'], 12_000).catch(() => ''),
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
      'com.google.android.documentsui',
      'com.google.android.apps.photos',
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

  async readNotifications(limit = 50): Promise<
    Array<{ pkg: string; title: string; text: string }>
  > {
    const out = await this.execAdbText(
      ['shell', 'dumpsys', 'notification', '--noredact'],
      12_000
    ).catch(() => '');
    return parseNotificationsDump(out, limit);
  }

  async doubleTap(x: number, y: number): Promise<void> {
    const px = Math.max(0, Math.round(x));
    const py = Math.max(0, Math.round(y));
    await this.enqueue(async () => {
      await this.execAdbText(['shell', 'input', 'tap', String(px), String(py)], 6000);
      await sleep(70);
      await this.execAdbText(['shell', 'input', 'tap', String(px), String(py)], 6000);
    });
  }

  async drag(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs = 600
  ): Promise<void> {
    await this.swipe(x1, y1, x2, y2, Math.max(250, durationMs));
  }

  async hideKeyboard(): Promise<void> {
    await this.enqueue(async () => {
      const imOut = await this.execAdbText(['shell', 'dumpsys', 'input_method'], 5000).catch(
        () => ''
      );
      if (/mInputShown\s*=\s*true/i.test(imOut)) {
        await this.execAdbText(['shell', 'input', 'keyevent', 'KEYCODE_ESCAPE'], 5000).catch(
          () => undefined
        );
      }
    });
  }

  async setClipboard(text: string): Promise<void> {
    await this.enqueue(() =>
      this.execAdbText(['shell', 'cmd', 'clipboard', 'set', 'text', shellSingleQuote(text)], 6000)
    );
  }

  async getClipboard(): Promise<string> {
    return this.enqueue(async () => {
      const out = await this.execAdbText(['shell', 'cmd', 'clipboard', 'get'], 6000).catch(
        () => ''
      );
      return out.trim();
    });
  }

  async closeApp(appOrPackage: string): Promise<string> {
    const pkg = resolveAndroidAppPackage(appOrPackage);
    if (!/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/.test(pkg)) {
      throw new Error(`Ongeldige app/package voor sluiten: "${appOrPackage}"`);
    }
    await this.enqueue(() =>
      this.execAdbText(['shell', 'am', 'force-stop', pkg], 8000)
    );
    return pkg;
  }

  async grantPermissions(
    appOrPackage: string,
    permissions?: string[]
  ): Promise<{ packageName: string; granted: string[] }> {
    const pkg = resolveAndroidAppPackage(appOrPackage);
    if (!/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/.test(pkg)) {
      throw new Error(`Ongeldige package voor permissies: "${appOrPackage}"`);
    }
    const candidates =
      permissions && permissions.length > 0 ? permissions : DEFAULT_RUNTIME_PERMISSIONS;
    const valid = candidates.filter((p) => /^android\.permission\.[A-Z0-9_]+$/.test(p.trim()));
    const granted: string[] = [];

    await this.enqueue(async () => {
      for (const perm of valid) {
        try {
          await this.execAdbText(['shell', 'pm', 'grant', pkg, perm.trim()], 4000);
          granted.push(perm.trim());
        } catch {
          // Ignore permissions not declared in the app manifest
        }
      }
    });

    return { packageName: pkg, granted };
  }

  async openSettings(section?: string): Promise<string> {
    const action = resolveSettingsIntent(section);
    await this.enqueue(() =>
      this.execAdbText(['shell', 'am', 'start', '-a', action], 8000)
    );
    return action;
  }

  async setNotificationShade(open: boolean): Promise<void> {
    await this.enqueue(() =>
      this.execAdbText(
        ['shell', 'cmd', 'statusbar', open ? 'expand-notifications' : 'collapse'],
        6000
      )
    );
  }

  async setOrientation(mode: 'portrait' | 'landscape' | 'auto'): Promise<void> {
    await this.enqueue(async () => {
      if (mode === 'auto') {
        await this.execAdbText(
          ['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1'],
          5000
        );
      } else {
        await this.execAdbText(
          ['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'],
          5000
        );
        await this.execAdbText(
          ['shell', 'settings', 'put', 'system', 'user_rotation', mode === 'landscape' ? '1' : '0'],
          5000
        );
      }
      this.cachedSize = null;
    });
  }

  async getConnectivityStatus(): Promise<{
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
  }> {
    const [wifiDump, connDump] = await Promise.all([
      this.execAdbText(['shell', 'dumpsys', 'wifi'], 6000).catch(() => ''),
      this.execAdbText(['shell', 'dumpsys', 'connectivity'], 6000).catch(() => ''),
    ]);

    const parsedWifi = parseWifiStatus(wifiDump);
    let internetConnected =
      /\bVALIDATED\b/i.test(connDump) ||
      /NetworkAgentInfo\{[^\}]*CONNECTED[^\}]*VALIDATED/i.test(connDump) ||
      (parsedWifi.wifiConnected && /type:\s*WIFI[^\n]*state:\s*CONNECTED\/CONNECTED/i.test(connDump));

    if (!internetConnected) {
      try {
        await this.execAdbText(['shell', 'ping', '-c', '1', '-W', '2', '8.8.8.8'], 4500);
        internetConnected = true;
      } catch {
        internetConnected = false;
      }
    }

    return {
      wifiConnected: parsedWifi.wifiConnected,
      internetConnected,
      wifiSsid: parsedWifi.ssid,
    };
  }

  async ensureConnectivityAndAwake(): Promise<{
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
  }> {
    const cmds: string[][] = [
      ['shell', 'settings', 'put', 'global', 'airplane_mode_on', '0'],
      ['shell', 'am', 'broadcast', '-a', 'android.intent.action.AIRPLANE_MODE', '--ez', 'state', 'false'],
      ['shell', 'svc', 'wifi', 'enable'],
      ['shell', 'svc', 'data', 'enable'],
      ['shell', 'cmd', 'wifi', 'set-wifi-enabled', 'enabled'],
      ['shell', 'cmd', 'wifi', 'connect-network', 'AndroidWifi', 'open'],
      ['shell', 'settings', 'put', 'global', 'wifi_sleep_policy', '2'],
      ['shell', 'settings', 'put', 'global', 'wifi_scan_always_enabled', '1'],
      ['shell', 'settings', 'put', 'global', 'captive_portal_mode', '0'],
      ['shell', 'settings', 'put', 'global', 'captive_portal_detection_enabled', '0'],
      ['shell', 'svc', 'power', 'stayon', 'true'],
      ['shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', '7'],
      ['shell', 'settings', 'put', 'system', 'screen_off_timeout', '2147483647'],
      ['shell', 'dumpsys', 'battery', 'set', 'ac', '1'],
      ['shell', 'dumpsys', 'battery', 'set', 'usb', '1'],
      ['shell', 'dumpsys', 'battery', 'set', 'status', '2'],
      ['shell', 'dumpsys', 'battery', 'set', 'level', '100'],
      ['shell', 'dumpsys', 'deviceidle', 'disable'],
      ['shell', 'locksettings', 'set-disabled', 'true'],
      ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'],
      ['shell', 'wm', 'dismiss-keyguard'],
      ['shell', 'settings', 'put', 'global', 'window_animation_scale', '0'],
      ['shell', 'settings', 'put', 'global', 'transition_animation_scale', '0'],
      ['shell', 'settings', 'put', 'global', 'animator_duration_scale', '0'],
    ];

    for (const args of cmds) {
      await this.execAdbText(args, 4000).catch(() => undefined);
    }

    return this.getConnectivityStatus();
  }

  async getDeviceInfo(): Promise<{
    packageName: string;
    activityName?: string;
    screenWidth: number;
    screenHeight: number;
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
    playStoreInstalled: boolean;
  }> {
    const [fg, size, conn, playStoreInstalled] = await Promise.all([
      this.getForegroundApp(),
      this.getScreenSize(true),
      this.getConnectivityStatus(),
      this.isPackageInstalled('com.android.vending'),
    ]);
    return {
      packageName: fg.packageName,
      activityName: fg.activityName,
      screenWidth: size.width,
      screenHeight: size.height,
      wifiConnected: conn.wifiConnected,
      internetConnected: conn.internetConnected,
      wifiSsid: conn.wifiSsid,
      playStoreInstalled,
    };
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

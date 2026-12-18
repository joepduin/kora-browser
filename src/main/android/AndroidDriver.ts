import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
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
  MOVE_HOME: 'KEYCODE_MOVE_HOME',
  MOVE_END: 'KEYCODE_MOVE_END',
};

const KEY_COMBO_MAP: Record<string, [number, number]> = {
  SELECT_ALL: [113, 29], // Ctrl + A
  COPY: [113, 31], // Ctrl + C
  PASTE: [113, 50], // Ctrl + V
  CUT: [113, 52], // Ctrl + X
};

export type ResolvedAndroidKeyCommand =
  | { kind: 'keyevent'; keycode: string }
  | { kind: 'keycombination'; codes: [number, number] };

export function resolveAndroidKeyCommand(key: string): ResolvedAndroidKeyCommand {
  const upper = key.trim().toUpperCase();
  const combo = KEY_COMBO_MAP[upper];
  if (combo) {
    return { kind: 'keycombination', codes: combo };
  }
  const keycode =
    KEYCODE_MAP[upper] ??
    (upper.startsWith('KEYCODE_') || /^\d+$/.test(upper) ? upper : 'KEYCODE_ENTER');
  return { kind: 'keyevent', keycode };
}

export const DEFAULT_ANDROID_LOCATION = {
  label: 'Aan de Kromme Sloot 50, 1911 LT Uitgeest',
  latitude: 52.512812,
  longitude: 4.705896,
  altitudeMeters: 1,
  satellites: 12,
} as const;

export function formatEmulatorGeoFixCommand(
  lat: number,
  lon: number,
  altitudeMeters = DEFAULT_ANDROID_LOCATION.altitudeMeters,
  satellites = DEFAULT_ANDROID_LOCATION.satellites
): string {
  // Emulator console expects longitude first, latitude second.
  return `geo fix ${lon.toFixed(6)} ${lat.toFixed(6)} ${Math.round(altitudeMeters)} ${Math.round(satellites)}`;
}

export function parseEmulatorConsolePort(serial: string): number | null {
  const m = serial.trim().match(/^emulator-(\d+)$/);
  if (!m) return null;
  const port = Number.parseInt(m[1], 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

class EmulatorConsoleClient {
  private readonly port: number;
  private readonly tmpPngPath: string;
  private socket: net.Socket | null = null;
  private authenticated = false;
  private queue: Promise<unknown> = Promise.resolve();
  private disabled = false;

  constructor(port: number) {
    this.port = port;
    this.tmpPngPath = path.join(os.tmpdir(), `kora-emu-screen-${port}.png`);
  }

  private resetSocket(): void {
    this.authenticated = false;
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }

  private readConsoleReply(sock: net.Socket, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Emulator console timeout'));
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        if (/(?:^|\r?\n)(OK|KO:[^\r\n]*)\r?\n/.test(buf)) {
          cleanup();
          resolve(buf);
        }
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('Emulator console closed'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        sock.off('data', onData);
        sock.off('error', onError);
        sock.off('close', onClose);
      };

      sock.on('data', onData);
      sock.on('error', onError);
      sock.on('close', onClose);
    });
  }

  private async ensureConnected(): Promise<net.Socket | null> {
    if (this.disabled) return null;
    if (this.socket && !this.socket.destroyed && this.authenticated) {
      return this.socket;
    }

    this.resetSocket();
    const tokenPath = path.join(os.homedir(), '.emulator_console_auth_token');
    let token = '';
    try {
      token = fs.readFileSync(tokenPath, 'utf8').trim();
    } catch {
      this.disabled = true;
      return null;
    }

    const sock = net.createConnection(this.port, '127.0.0.1');
    sock.setNoDelay(true);
    try {
      const greeting = await this.readConsoleReply(sock, 2500);
      if (!/(?:^|\r?\n)OK\r?\n/.test(greeting)) {
        sock.destroy();
        return null;
      }
      if (token) {
        const authPromise = this.readConsoleReply(sock, 2500);
        sock.write(`auth ${token}\r\n`);
        const authReply = await authPromise;
        if (!/(?:^|\r?\n)OK\r?\n/.test(authReply)) {
          sock.destroy();
          this.disabled = true;
          return null;
        }
      }
      sock.on('error', () => {
        if (this.socket === sock) this.resetSocket();
      });
      sock.on('close', () => {
        if (this.socket === sock) this.resetSocket();
      });
      this.socket = sock;
      this.authenticated = true;
      return sock;
    } catch {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      return null;
    }
  }

  private runSerialized<T>(
    command: string,
    timeoutMs: number,
    onOk: () => Promise<T> | T,
    fallback: T
  ): Promise<T> {
    const run = this.queue.then(async () => {
      try {
        const sock = await this.ensureConnected();
        if (!sock) return fallback;
        const replyPromise = this.readConsoleReply(sock, timeoutMs);
        sock.write(`${command}\r\n`);
        const reply = await replyPromise;
        if (!/(?:^|\r?\n)OK\r?\n/.test(reply)) {
          return fallback;
        }
        return await onOk();
      } catch {
        this.resetSocket();
        return fallback;
      }
    });
    this.queue = run.catch(() => fallback);
    return run;
  }

  sendCommand(command: string, timeoutMs = 3000): Promise<boolean> {
    return this.runSerialized(command, timeoutMs, () => true, false);
  }

  captureScreenshotPng(timeoutMs = 4000): Promise<Buffer | null> {
    const safePath = this.tmpPngPath.includes(' ')
      ? `"${this.tmpPngPath}"`
      : this.tmpPngPath;
    return this.runSerialized(
      `screenrecord screenshot ${safePath}`,
      timeoutMs,
      async () => {
        const buf = await fs.promises.readFile(this.tmpPngPath);
        return buf.length > 0 ? buf : null;
      },
      null
    );
  }

  dispose(): void {
    this.resetSocket();
    try {
      if (fs.existsSync(this.tmpPngPath)) {
        fs.unlinkSync(this.tmpPngPath);
      }
    } catch {
      // ignore
    }
  }
}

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
  private consoleClient: EmulatorConsoleClient | null = null;
  private shellProc: ChildProcessWithoutNullStreams | null = null;
  private shellSeq = 0;
  private screenshotInFlight: Promise<{
    base64: string;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
  }> | null = null;
  private cachedNativeImage: typeof import('electron').nativeImage | null | undefined = undefined;

  constructor(opts: AndroidDriverOptions) {
    this.adbPath = opts.adbPath;
    this.serial = opts.serial;
    this.env = opts.env;
    const consolePort = parseEmulatorConsolePort(opts.serial);
    if (consolePort !== null) {
      this.consoleClient = new EmulatorConsoleClient(consolePort);
    }
  }

  dispose(): void {
    this.consoleClient?.dispose();
    this.closeFastInputShell();
  }

  private closeFastInputShell(): void {
    if (this.shellProc) {
      try {
        this.shellProc.kill();
      } catch {
        // ignore
      }
      this.shellProc = null;
    }
  }

  private ensureFastInputShell(): ChildProcessWithoutNullStreams {
    if (
      this.shellProc &&
      this.shellProc.exitCode === null &&
      this.shellProc.signalCode === null &&
      !this.shellProc.killed &&
      this.shellProc.stdin.writable
    ) {
      return this.shellProc;
    }
    this.closeFastInputShell();
    const proc = spawn(this.adbPath, ['-s', this.serial, 'shell'], {
      windowsHide: true,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc.on('exit', () => {
      if (this.shellProc === proc) {
        this.shellProc = null;
      }
    });
    proc.on('error', () => {
      if (this.shellProc === proc) {
        this.shellProc = null;
      }
    });
    this.shellProc = proc;
    return proc;
  }

  private runFastInputShell(shellCmd: string, timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = this.ensureFastInputShell();
      } catch (err) {
        reject(err);
        return;
      }

      const seq = ++this.shellSeq;
      const marker = `__KORA_SH_${seq}__`;
      const markerRe = new RegExp(`${marker}(\\d+)`);
      let outBuf = '';
      let errBuf = '';

      const timer = setTimeout(() => {
        cleanup();
        this.closeFastInputShell();
        reject(new Error(`Persistent adb shell timeout (${shellCmd.slice(0, 48)})`));
      }, timeoutMs);

      const onStdout = (chunk: Buffer) => {
        outBuf += chunk.toString('utf8');
        const m = outBuf.match(markerRe);
        if (m) {
          cleanup();
          const exitCode = Number.parseInt(m[1], 10);
          if (exitCode === 0) {
            resolve();
          } else {
            reject(
              new Error(
                `cmd input afgesloten met code ${exitCode}: ${errBuf.trim() || outBuf.trim()}`
              )
            );
          }
        }
      };
      const onStderr = (chunk: Buffer) => {
        errBuf += chunk.toString('utf8');
      };
      const onExit = () => {
        cleanup();
        if (this.shellProc === proc) this.shellProc = null;
        reject(new Error('Persistent adb shell afgesloten'));
      };
      const onError = (err: Error) => {
        cleanup();
        if (this.shellProc === proc) this.shellProc = null;
        reject(err);
      };
      const cleanup = () => {
        clearTimeout(timer);
        proc.stdout.off('data', onStdout);
        proc.stderr.off('data', onStderr);
        proc.off('exit', onExit);
        proc.off('error', onError);
      };

      proc.stdout.on('data', onStdout);
      proc.stderr.on('data', onStderr);
      proc.on('exit', onExit);
      proc.on('error', onError);

      try {
        proc.stdin.write(`${shellCmd}; echo ${marker}$?\n`);
      } catch (writeErr) {
        cleanup();
        this.closeFastInputShell();
        reject(writeErr);
      }
    });
  }

  private async runInputCommand(
    fastShellCmd: string,
    fallbackArgs: string[],
    timeoutMs = 8000
  ): Promise<void> {
    try {
      await this.runFastInputShell(fastShellCmd, timeoutMs);
    } catch {
      await this.execAdbText(fallbackArgs, timeoutMs);
    }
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
    if (this.screenshotInFlight) {
      return this.screenshotInFlight;
    }

    const capturePromise = (async () => {
      let pngBuffer = this.consoleClient
        ? await this.consoleClient.captureScreenshotPng(4000)
        : null;
      if (!pngBuffer) {
        pngBuffer = await this.execAdbBuffer(['exec-out', 'screencap', '-p'], 12_000);
      }
      const size = await this.getScreenSize();

      if (typeof process.versions.electron === 'string') {
        try {
          if (this.cachedNativeImage === undefined) {
            const electronMod = await import('electron');
            this.cachedNativeImage =
              electronMod.nativeImage ??
              (electronMod as unknown as { default?: typeof electronMod }).default?.nativeImage ??
              null;
          }
          const nativeImage = this.cachedNativeImage;
          if (nativeImage) {
            let img = nativeImage.createFromBuffer(pngBuffer);
            if (!img.isEmpty()) {
              const targetWidth = opts?.maxWidth ?? 540;
              const imgSize = img.getSize();
              if (targetWidth > 0 && imgSize.width > targetWidth) {
                img = img.resize({ width: targetWidth, quality: 'good' });
              }
              const jpegBuf = img.toJPEG(opts?.quality ?? 72);
              const finalSize = img.getSize();
              return {
                base64: jpegBuf.toString('base64'),
                mimeType: 'image/jpeg' as const,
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
        mimeType: 'image/png' as const,
        width: size.width,
        height: size.height,
      };
    })();

    this.screenshotInFlight = capturePromise;
    try {
      return await capturePromise;
    } finally {
      if (this.screenshotInFlight === capturePromise) {
        this.screenshotInFlight = null;
      }
    }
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
      this.runInputCommand(
        `cmd input tap ${px} ${py}`,
        ['shell', 'input', 'tap', String(px), String(py)],
        8000
      )
    );
  }

  async longPress(x: number, y: number, durationMs = 650): Promise<void> {
    const px = Math.max(0, Math.round(x));
    const py = Math.max(0, Math.round(y));
    const dur = Math.max(300, Math.min(3000, Math.round(durationMs)));
    await this.enqueue(() =>
      this.runInputCommand(
        `cmd input swipe ${px} ${py} ${px} ${py} ${dur}`,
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
    const sx1 = Math.round(x1);
    const sy1 = Math.round(y1);
    const sx2 = Math.round(x2);
    const sy2 = Math.round(y2);
    const dur = Math.max(80, Math.min(2500, Math.round(durationMs)));
    await this.enqueue(() =>
      this.runInputCommand(
        `cmd input swipe ${sx1} ${sy1} ${sx2} ${sy2} ${dur}`,
        ['shell', 'input', 'swipe', String(sx1), String(sy1), String(sx2), String(sy2), String(dur)],
        10_000
      )
    );
  }

  async scroll(
    direction: 'up' | 'down' | 'left' | 'right',
    fraction = 0.68,
    steps = 1
  ): Promise<void> {
    const { width, height } = await this.getScreenSize();
    const frac = Math.max(0.15, Math.min(0.85, fraction));
    const count = Math.max(1, Math.min(4, Math.round(steps || 1)));
    const midX = Math.round(width * 0.5);
    const midY = Math.round(height * 0.5);
    const dy = Math.round(height * frac * 0.5);
    const dx = Math.round(width * frac * 0.5);

    for (let i = 0; i < count; i++) {
      if (direction === 'down') {
        await this.swipe(midX, Math.min(height - 120, midY + dy), midX, Math.max(140, midY - dy), 260);
      } else if (direction === 'up') {
        await this.swipe(midX, Math.max(140, midY - dy), midX, Math.min(height - 120, midY + dy), 260);
      } else if (direction === 'right') {
        await this.swipe(Math.min(width - 80, midX + dx), midY, Math.max(80, midX - dx), midY, 240);
      } else {
        await this.swipe(Math.max(80, midX - dx), midY, Math.min(width - 80, midX + dx), midY, 240);
      }
      if (i < count - 1) {
        await sleep(80);
      }
    }
  }

  async typeText(
    text: string,
    opts?: { clear?: boolean; pressEnter?: boolean }
  ): Promise<void> {
    if (opts?.clear) {
      const delBurst = Array.from({ length: 16 }, () => 'KEYCODE_DEL').join(' ');
      const clearFastCmd = `cmd input keyevent KEYCODE_MOVE_END; cmd input keycombination 113 29; cmd input keyevent KEYCODE_DEL ${delBurst}`;
      await this.enqueue(async () => {
        try {
          await this.runFastInputShell(clearFastCmd, 6000);
        } catch {
          // Fallback to one-shot ADB calls if persistent shell fails
          await this.execAdbText(['shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'], 5000).catch(
            () => undefined
          );
          await this.execAdbText(['shell', 'input', 'keycombination', '113', '29'], 5000).catch(
            () => undefined
          );
          await this.execAdbText(
            ['shell', 'input', 'keyevent', 'KEYCODE_DEL', ...Array.from({ length: 16 }, () => 'KEYCODE_DEL')],
            6000
          ).catch(() => undefined);
        }
      });
    }

    if (/^[ ]+$/.test(text)) {
      const spaceKeys = Array.from({ length: Math.min(text.length, 32) }, () => 'KEYCODE_SPACE');
      await this.enqueue(() =>
        this.runInputCommand(
          `cmd input keyevent ${spaceKeys.join(' ')}`,
          ['shell', 'input', 'keyevent', ...spaceKeys],
          8000
        )
      );
    } else {
      const escaped = escapeAdbInputText(text);
      if (escaped) {
        const leadingDashesMatch = escaped.match(/^(-+)/);
        if (leadingDashesMatch) {
          const dashCount = leadingDashesMatch[1].length;
          const rest = escaped.slice(dashCount);
          const minusKeys = Array.from({ length: dashCount }, () => 'KEYCODE_MINUS');
          const fastCmd = rest
            ? `cmd input keyevent ${minusKeys.join(' ')}; cmd input text ${rest}`
            : `cmd input keyevent ${minusKeys.join(' ')}`;
          await this.enqueue(async () => {
            try {
              await this.runFastInputShell(fastCmd, 12_000);
            } catch {
              await this.execAdbText(['shell', 'input', 'keyevent', ...minusKeys], 8000);
              if (rest) {
                await this.execAdbText(['shell', 'input', 'text', rest], 12_000);
              }
            }
          });
        } else {
          await this.enqueue(() =>
            this.runInputCommand(
              `cmd input text ${escaped}`,
              ['shell', 'input', 'text', escaped],
              12_000
            )
          );
        }
      }
    }

    if (opts?.pressEnter) {
      await this.pressKey('ENTER');
    }
  }

  async pressKey(key: string): Promise<void> {
    const cmd = resolveAndroidKeyCommand(key);
    await this.enqueue(() => {
      if (cmd.kind === 'keycombination') {
        const [a, b] = cmd.codes;
        return this.runInputCommand(
          `cmd input keycombination ${a} ${b}`,
          ['shell', 'input', 'keycombination', String(a), String(b)],
          6000
        );
      }
      return this.runInputCommand(
        `cmd input keyevent ${cmd.keycode}`,
        ['shell', 'input', 'keyevent', cmd.keycode],
        6000
      );
    });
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

  async setGeoLocation(
    lat = DEFAULT_ANDROID_LOCATION.latitude,
    lon = DEFAULT_ANDROID_LOCATION.longitude,
    altitudeMeters = DEFAULT_ANDROID_LOCATION.altitudeMeters,
    satellites = DEFAULT_ANDROID_LOCATION.satellites
  ): Promise<boolean> {
    const cmd = formatEmulatorGeoFixCommand(lat, lon, altitudeMeters, satellites);
    if (this.consoleClient) {
      const ok = await this.consoleClient.sendCommand(cmd, 3000);
      if (ok) return true;
    }
    try {
      await this.execAdbText(
        [
          'emu',
          'geo',
          'fix',
          lon.toFixed(6),
          lat.toFixed(6),
          String(Math.round(altitudeMeters)),
          String(Math.round(satellites)),
        ],
        5000
      );
      return true;
    } catch {
      return false;
    }
  }

  async grantLocationPermissions(packageName: string): Promise<void> {
    const pkg = packageName.trim();
    if (!/^[a-zA-Z0-9_.]+$/.test(pkg)) return;
    await this.execAdbText(
      [
        'shell',
        `pm grant ${pkg} android.permission.ACCESS_FINE_LOCATION 2>/dev/null; pm grant ${pkg} android.permission.ACCESS_COARSE_LOCATION 2>/dev/null; true`,
      ],
      4000
    ).catch(() => undefined);
  }

  async openApp(
    appOrPackage: string
  ): Promise<{ packageName: string; openedPlayStore?: boolean }> {
    const pkg = resolveAndroidAppPackage(appOrPackage);
    const installed = await this.isPackageInstalled(pkg);
    if (installed) {
      await this.grantLocationPermissions(pkg).catch(() => undefined);
      await this.setGeoLocation().catch(() => undefined);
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
    await this.setGeoLocation().catch(() => undefined);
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

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AndroidAppInfo,
  AndroidPhoneState,
  AndroidPhoneStatus,
  AndroidScreenFrame,
  AndroidSetupStage,
} from '../../shared/types';
import { AndroidDriver } from './AndroidDriver';
import {
  AndroidProvisioner,
  SHARED_AVD_NAME,
} from './AndroidProvisioner';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function execFileOutput(
  exe: string,
  args: string[],
  timeoutMs = 8000,
  env?: NodeJS.ProcessEnv
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(String(stderr || err.message)));
          return;
        }
        resolve(String(stdout));
      }
    );
  });
}

function parseAdbDevicesOutput(stdout: string): Array<{ serial: string; state: string }> {
  const devices: Array<{ serial: string; state: string }> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      devices.push({ serial: parts[0], state: parts[1] });
    }
  }
  return devices;
}

function formatEmulatorBootError(raw: string): string {
  if (/hypervisor|whpx|haxm|kvm|vt-x|amd-v|svm|virtualization|x86 emulation/i.test(raw)) {
    return 'Virtuele telefoon kon niet starten omdat hardware-virtualisatie uitstaat. Schakel op Windows "Windows Hypervisor Platform" (of VT-x/AMD-V in BIOS) in en probeer opnieuw.';
  }
  if (/disk space|not enough space|no space left/i.test(raw)) {
    return 'Onvoldoende vrije schijfruimte om de gedeelde Android telefoon te starten.';
  }
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean
    ? `Virtuele telefoon kon niet worden gestart: ${clean.slice(0, 260)}`
    : 'Virtuele telefoon kon niet worden gestart.';
}

interface LeaseWaiter {
  agentId: string;
  agentName: string;
  reason: string;
  resolve: () => void;
  reject: (err: Error) => void;
  cleanupAbort?: () => void;
}

export interface SharedAndroidManagerOptions {
  dataDir: string;
  initialShowWindow?: boolean;
  onStatusChanged?: (status: AndroidPhoneStatus) => void;
  onShowWindowChanged?: (showWindow: boolean) => void;
  /** Internal test hook: inject driver without spawning OS processes */
  mockDriver?: AndroidDriver;
}

export class SharedAndroidManager {
  private readonly provisioner: AndroidProvisioner;
  private readonly onStatusChanged?: (status: AndroidPhoneStatus) => void;
  private readonly onShowWindowChanged?: (showWindow: boolean) => void;

  private state: AndroidPhoneState;
  private setupStage: AndroidSetupStage = 'idle';
  private setupPercent?: number;
  private setupMessage?: string;
  private lastError?: string;

  private showWindow: boolean;
  private emulatorProc: ChildProcess | null = null;
  private deviceSerial: string | null = null;
  private driver: AndroidDriver | null = null;
  private booted = false;
  private externalDeviceConnected = false;
  private screenWidth = 1080;
  private screenHeight = 2400;
  private currentPackage?: string;
  private playStoreReady = false;
  private wifiConnected = false;
  private internetConnected = false;
  private wifiSsid?: string;
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  private setupPromise: Promise<AndroidPhoneStatus> | null = null;
  private startPromise: Promise<AndroidPhoneStatus> | null = null;

  private leaseOwnerAgentId: string | null = null;
  private leaseOwnerAgentName: string | null = null;
  private leaseReason?: string;
  private waitQueue: LeaseWaiter[] = [];
  private leaseWatchdog: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: SharedAndroidManagerOptions) {
    this.provisioner = new AndroidProvisioner(opts.dataDir);
    this.showWindow = opts.initialShowWindow ?? false;
    this.onStatusChanged = opts.onStatusChanged;
    this.onShowWindowChanged = opts.onShowWindowChanged;

    if (opts.mockDriver) {
      this.driver = opts.mockDriver;
      this.deviceSerial = opts.mockDriver.serial;
      this.state = 'running';
      this.booted = true;
      this.playStoreReady = true;
      this.wifiConnected = true;
      this.internetConnected = true;
      this.wifiSsid = 'AndroidWifi';
    } else {
      const paths = this.provisioner.inspectInstallation();
      this.state = paths.installed ? 'stopped' : 'not_installed';
    }
  }

  getStatus(): AndroidPhoneStatus {
    const paths = this.provisioner.inspectInstallation();
    const installed = paths.installed || Boolean(this.driver);
    const running = this.state === 'running' && this.booted;
    if (
      !installed &&
      this.state !== 'installing' &&
      this.state !== 'starting' &&
      this.state !== 'running' &&
      this.state !== 'error'
    ) {
      this.state = 'not_installed';
    }

    return {
      state: this.state,
      installed,
      running,
      booted: this.booted,
      deviceSerial: this.deviceSerial,
      avdName: SHARED_AVD_NAME,
      showWindow: this.showWindow,
      screenWidth: this.screenWidth,
      screenHeight: this.screenHeight,
      currentPackage: this.currentPackage,
      playStoreReady: this.playStoreReady,
      wifiConnected: running ? this.wifiConnected : false,
      internetConnected: running ? this.internetConnected : false,
      wifiSsid: running ? this.wifiSsid : undefined,
      leaseOwnerAgentId: this.leaseOwnerAgentId,
      leaseOwnerAgentName: this.leaseOwnerAgentName,
      leaseReason: this.leaseReason,
      queueLength: this.waitQueue.length,
      setupStage: this.setupStage,
      setupPercent: this.setupPercent,
      setupMessage: this.setupMessage,
      lastError: this.lastError,
      managedSdkDir: paths.rootDir,
      externalDeviceConnected: this.externalDeviceConnected,
    };
  }

  private emitStatus(): void {
    this.onStatusChanged?.(this.getStatus());
  }

  private resolveAdbBinary(): string | null {
    const paths = this.provisioner.inspectInstallation();
    if (paths.adbPath) return paths.adbPath;

    const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
    const envSdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
    if (envSdk) {
      const p = path.join(envSdk, 'platform-tools', exe);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  private async detectRunningAdbDevice(adbPath: string): Promise<string | null> {
    try {
      const paths = this.provisioner.inspectInstallation();
      const out = await execFileOutput(
        adbPath,
        ['devices'],
        6000,
        this.provisioner.buildSdkEnv(paths.javaHome)
      );
      const list = parseAdbDevicesOutput(out).filter((d) => d.state === 'device');
      const emu = list.find((d) => d.serial.startsWith('emulator-'));
      return (emu ?? list[0])?.serial ?? null;
    } catch {
      return null;
    }
  }

  async setupManagedPhone(): Promise<AndroidPhoneStatus> {
    if (this.setupPromise) return this.setupPromise;

    this.setupPromise = (async () => {
      this.state = 'installing';
      this.lastError = undefined;
      this.setupStage = 'checking';
      this.setupPercent = 2;
      this.setupMessage = 'Installatie van gedeelde Android telefoon starten…';
      this.emitStatus();

      try {
        await this.provisioner.installManagedPhone((stage, percent, message) => {
          this.setupStage = stage;
          this.setupPercent = percent;
          this.setupMessage = message;
          this.emitStatus();
        });
        this.state = 'stopped';
        this.setupStage = 'ready';
        this.setupPercent = 100;
        this.setupMessage = 'Gedeelde Android telefoon met Google Play Store geïnstalleerd.';
        this.emitStatus();
        return this.getStatus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.state = 'error';
        this.setupStage = 'error';
        this.lastError = msg;
        this.setupMessage = msg;
        this.emitStatus();
        throw err;
      } finally {
        this.setupPromise = null;
      }
    })();

    return this.setupPromise;
  }

  async startPhone(opts?: { showWindow?: boolean }): Promise<AndroidPhoneStatus> {
    if (opts?.showWindow !== undefined && opts.showWindow !== this.showWindow) {
      this.showWindow = opts.showWindow;
      this.onShowWindowChanged?.(this.showWindow);
    }

    if (this.startPromise) return this.startPromise;

    if (this.state === 'running' && this.driver && this.booted) {
      if (!this.emulatorProc) {
        return this.getStatus();
      }
      const adbPath = this.resolveAdbBinary();
      if (adbPath && this.deviceSerial) {
        const live = await this.detectRunningAdbDevice(adbPath);
        if (live) return this.getStatus();
      }
    }

    this.startPromise = (async () => {
      this.lastError = undefined;
      this.state = 'starting';
      this.booted = false;
      this.emitStatus();

      try {
        const paths = this.provisioner.inspectInstallation();
        const env = this.provisioner.buildSdkEnv(paths.javaHome);
        const adbPath = this.resolveAdbBinary();

        // Check if an ADB emulator/device is already active first
        if (adbPath) {
          const existingSerial = await this.detectRunningAdbDevice(adbPath);
          if (existingSerial) {
            const drv = new AndroidDriver({ adbPath, serial: existingSerial, env });
            this.driver = drv;
            this.deviceSerial = existingSerial;
            this.externalDeviceConnected = !this.emulatorProc;
            await this.configureBootedDevice(drv);
            this.state = 'running';
            this.booted = true;
            this.emitStatus();
            return this.getStatus();
          }
        }

        if (!paths.installed || !paths.emulatorPath || !paths.adbPath) {
          this.state = 'not_installed';
          this.emitStatus();
          throw new Error(
            'De gedeelde Android telefoon is nog niet ingesteld. Open het tabblad Telefoon en klik op "Telefoon instellen".'
          );
        }

        const beforeOut = await execFileOutput(paths.adbPath, ['devices'], 6000, env).catch(
          () => ''
        );
        const beforeSerials = new Set(parseAdbDevicesOutput(beforeOut).map((d) => d.serial));

        const emuArgs = [
          '-avd',
          paths.avdName,
          '-gpu',
          'auto',
          '-no-boot-anim',
          '-no-audio',
          '-dns-server',
          '8.8.8.8,1.1.1.1',
          '-netspeed',
          'full',
          '-netdelay',
          'none',
          ...(this.showWindow ? [] : ['-no-window']),
        ];

        let earlyExitError: string | null = null;
        let stderrBuffer = '';

        const child = spawn(paths.emulatorPath, emuArgs, {
          env,
          windowsHide: !this.showWindow,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.emulatorProc = child;
        this.externalDeviceConnected = false;

        child.stdout.on('data', (d: Buffer) => {
          stderrBuffer = (stderrBuffer + d.toString('utf8')).slice(-2500);
        });
        child.stderr.on('data', (d: Buffer) => {
          stderrBuffer = (stderrBuffer + d.toString('utf8')).slice(-2500);
        });
        child.on('exit', (code) => {
          const wasRunning = this.state === 'running';
          this.emulatorProc = null;
          this.stopHealthWatchdog();
          if (this.state === 'starting') {
            earlyExitError = formatEmulatorBootError(stderrBuffer || `exit code ${code ?? -1}`);
          } else if (wasRunning) {
            this.driver = null;
            this.deviceSerial = null;
            this.booted = false;
            this.wifiConnected = false;
            this.internetConnected = false;
            this.wifiSsid = undefined;
            this.state = 'stopped';
            this.releaseLease();
            this.emitStatus();
          }
        });

        const deadline = Date.now() + 120_000;
        let serial: string | null = null;

        while (Date.now() < deadline) {
          if (earlyExitError) {
            throw new Error(earlyExitError);
          }
          const devOut = await execFileOutput(paths.adbPath, ['devices'], 5000, env).catch(
            () => ''
          );
          const list = parseAdbDevicesOutput(devOut).filter((d) => d.state === 'device');
          const newlyAppeared = list.find(
            (d) => d.serial.startsWith('emulator-') && !beforeSerials.has(d.serial)
          );
          const anyEmu = list.find((d) => d.serial.startsWith('emulator-'));
          if (newlyAppeared || anyEmu) {
            serial = (newlyAppeared ?? anyEmu)!.serial;
            break;
          }
          await sleep(800);
        }

        if (!serial) {
          throw new Error('Time-out tijdens opstarten van de virtuele Android telefoon.');
        }

        while (Date.now() < deadline) {
          if (earlyExitError) {
            throw new Error(earlyExitError);
          }
          const bootProp = await execFileOutput(
            paths.adbPath,
            ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'],
            5000,
            env
          ).catch(() => '');
          if (bootProp.trim() === '1') {
            break;
          }
          await sleep(800);
        }

        const drv = new AndroidDriver({ adbPath: paths.adbPath, serial, env });
        this.driver = drv;
        this.deviceSerial = serial;
        await this.configureBootedDevice(drv);

        this.state = 'running';
        this.booted = true;
        this.emitStatus();
        return this.getStatus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.emulatorProc) {
          try {
            this.emulatorProc.kill();
          } catch {
            // ignore
          }
          this.emulatorProc = null;
        }
        this.stopHealthWatchdog();
        this.driver = null;
        this.deviceSerial = null;
        this.booted = false;
        this.wifiConnected = false;
        this.internetConnected = false;
        this.wifiSsid = undefined;
        this.state = 'error';
        this.lastError = msg;
        this.emitStatus();
        throw err;
      } finally {
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  private async configureBootedDevice(drv: AndroidDriver): Promise<void> {
    const conn = await drv.ensureConnectivityAndAwake().catch(() => ({
      wifiConnected: false,
      internetConnected: false,
      wifiSsid: undefined,
    }));

    const [size, fg, playReady] = await Promise.all([
      drv.getScreenSize(true),
      drv.getForegroundApp(),
      drv.isPackageInstalled('com.android.vending'),
    ]);

    this.screenWidth = size.width;
    this.screenHeight = size.height;
    this.currentPackage = fg.packageName;
    this.playStoreReady = playReady;
    this.wifiConnected = conn.wifiConnected;
    this.internetConnected = conn.internetConnected;
    this.wifiSsid = conn.wifiSsid;
    this.startHealthWatchdog();
  }

  private startHealthWatchdog(): void {
    this.stopHealthWatchdog();
    this.healthTimer = setInterval(() => {
      if (!this.driver || this.state !== 'running' || !this.resolveAdbBinary()) {
        return;
      }
      const drv = this.driver;
      void (async () => {
        try {
          let conn = await drv.getConnectivityStatus();
          if (!conn.wifiConnected || !conn.internetConnected) {
            conn = await drv.ensureConnectivityAndAwake();
          }
          const changed =
            conn.wifiConnected !== this.wifiConnected ||
            conn.internetConnected !== this.internetConnected ||
            conn.wifiSsid !== this.wifiSsid;
          this.wifiConnected = conn.wifiConnected;
          this.internetConnected = conn.internetConnected;
          this.wifiSsid = conn.wifiSsid;
          if (changed) {
            this.emitStatus();
          }
        } catch {
          // ignore transient health probe failure
        }
      })();
    }, 45_000);
    this.healthTimer.unref?.();
  }

  private stopHealthWatchdog(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  async ensureWifi(): Promise<AndroidPhoneStatus> {
    const drv = this.requireRunningDriver();
    const conn = await drv.ensureConnectivityAndAwake();
    this.wifiConnected = conn.wifiConnected;
    this.internetConnected = conn.internetConnected;
    this.wifiSsid = conn.wifiSsid;
    this.emitStatus();
    return this.getStatus();
  }

  async stopPhone(): Promise<AndroidPhoneStatus> {
    this.stopHealthWatchdog();
    const adbPath = this.resolveAdbBinary();
    const paths = this.provisioner.inspectInstallation();
    const env = this.provisioner.buildSdkEnv(paths.javaHome);

    if (adbPath && this.deviceSerial && this.emulatorProc) {
      await execFileOutput(adbPath, ['-s', this.deviceSerial, 'emu', 'kill'], 6000, env).catch(
        () => undefined
      );
      const waitUntil = Date.now() + 8000;
      while (this.emulatorProc && Date.now() < waitUntil) {
        await sleep(200);
      }
    }

    if (this.emulatorProc) {
      try {
        this.emulatorProc.kill();
      } catch {
        // ignore
      }
      this.emulatorProc = null;
    }

    this.driver = null;
    this.deviceSerial = null;
    this.booted = false;
    this.wifiConnected = false;
    this.internetConnected = false;
    this.wifiSsid = undefined;
    this.externalDeviceConnected = false;
    this.state = paths.installed ? 'stopped' : 'not_installed';
    this.releaseAllLeasesOnStop();
    this.emitStatus();
    return this.getStatus();
  }

  async setShowWindow(showWindow: boolean): Promise<AndroidPhoneStatus> {
    const changed = this.showWindow !== showWindow;
    this.showWindow = showWindow;
    this.onShowWindowChanged?.(showWindow);

    if (changed && this.state === 'running' && this.emulatorProc) {
      await this.stopPhone();
      return this.startPhone({ showWindow });
    }

    this.emitStatus();
    return this.getStatus();
  }

  touchLease(agentId: string): void {
    if (this.leaseOwnerAgentId === agentId) {
      this.touchLeaseWatchdog();
    }
  }

  private touchLeaseWatchdog(): void {
    if (this.leaseWatchdog) {
      clearTimeout(this.leaseWatchdog);
      this.leaseWatchdog = null;
    }
    if (!this.leaseOwnerAgentId) return;
    const ownerId = this.leaseOwnerAgentId;
    // Orphan safety timeout only after 15 minutes of complete inactivity
    const timeoutMs = 15 * 60_000;
    this.leaseWatchdog = setTimeout(() => {
      if (this.leaseOwnerAgentId === ownerId) {
        this.releaseLease(ownerId);
      }
    }, timeoutMs);
    this.leaseWatchdog.unref?.();
  }

  async acquireLease(
    agentId: string,
    agentName: string,
    reason: string,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) {
      throw new Error('Toegang tot gedeelde telefoon geannuleerd.');
    }

    if (this.leaseOwnerAgentId === null || this.leaseOwnerAgentId === agentId) {
      this.leaseOwnerAgentId = agentId;
      this.leaseOwnerAgentName = agentName;
      this.leaseReason = reason;
      this.touchLeaseWatchdog();
      this.emitStatus();
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: LeaseWaiter = {
        agentId,
        agentName,
        reason,
        resolve,
        reject,
      };

      if (signal) {
        const onAbort = () => {
          const idx = this.waitQueue.indexOf(waiter);
          if (idx >= 0) {
            this.waitQueue.splice(idx, 1);
            this.emitStatus();
          }
          reject(new Error('Wachten op gedeelde telefoon geannuleerd.'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.waitQueue.push(waiter);
      this.touchLeaseWatchdog();
      this.emitStatus();
    });
  }

  releaseLease(agentId?: string): void {
    if (agentId && this.leaseOwnerAgentId && this.leaseOwnerAgentId !== agentId) {
      // Only cancel queued waiters owned by this agent without stealing another agent's lease
      let removedAny = false;
      for (let i = this.waitQueue.length - 1; i >= 0; i--) {
        if (this.waitQueue[i].agentId === agentId) {
          const [w] = this.waitQueue.splice(i, 1);
          w.cleanupAbort?.();
          w.reject(new Error('Wachtrij voor telefoon geannuleerd.'));
          removedAny = true;
        }
      }
      if (removedAny) this.emitStatus();
      return;
    }

    if (this.leaseWatchdog) {
      clearTimeout(this.leaseWatchdog);
      this.leaseWatchdog = null;
    }

    const nextWaiter = this.waitQueue.shift();
    if (nextWaiter) {
      nextWaiter.cleanupAbort?.();
      this.leaseOwnerAgentId = nextWaiter.agentId;
      this.leaseOwnerAgentName = nextWaiter.agentName;
      this.leaseReason = nextWaiter.reason;
      this.touchLeaseWatchdog();
      this.emitStatus();
      nextWaiter.resolve();
      return;
    }

    this.leaseOwnerAgentId = null;
    this.leaseOwnerAgentName = null;
    this.leaseReason = undefined;
    this.emitStatus();
  }

  private releaseAllLeasesOnStop(): void {
    if (this.leaseWatchdog) {
      clearTimeout(this.leaseWatchdog);
      this.leaseWatchdog = null;
    }
    this.leaseOwnerAgentId = null;
    this.leaseOwnerAgentName = null;
    this.leaseReason = undefined;
    while (this.waitQueue.length > 0) {
      const w = this.waitQueue.shift()!;
      w.cleanupAbort?.();
      w.reject(new Error('De gedeelde telefoon is uitgezet.'));
    }
  }

  async ensureRunningForAgent(
    agentId: string,
    agentName: string,
    reason: string,
    signal?: AbortSignal
  ): Promise<AndroidDriver> {
    await this.acquireLease(agentId, agentName, reason, signal);
    try {
      if (!this.driver || !this.booted || this.state !== 'running') {
        await this.startPhone();
      }
      if (!this.driver) {
        throw new Error('Gedeelde Android telefoon is niet verbonden.');
      }
      this.touchLeaseWatchdog();
      return this.driver;
    } catch (err) {
      this.releaseLease(agentId);
      throw err;
    }
  }

  // ---- Direct UI interactions for user inspection/takeover ----

  private requireRunningDriver(): AndroidDriver {
    if (!this.driver || this.state !== 'running') {
      throw new Error('Zet eerst de gedeelde telefoon aan.');
    }
    return this.driver;
  }

  async captureScreenFrame(): Promise<AndroidScreenFrame | null> {
    if (!this.driver || this.state !== 'running') return null;
    const [shot, size] = await Promise.all([
      this.driver.captureScreenshot({ maxWidth: 480, quality: 68 }),
      this.driver.getScreenSize(),
    ]);
    this.screenWidth = size.width;
    this.screenHeight = size.height;
    return {
      dataUrl: `data:${shot.mimeType};base64,${shot.base64}`,
      width: size.width,
      height: size.height,
      timestamp: Date.now(),
    };
  }

  async userTap(x: number, y: number): Promise<void> {
    await this.requireRunningDriver().tap(x, y);
  }

  async userSwipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs?: number
  ): Promise<void> {
    await this.requireRunningDriver().swipe(x1, y1, x2, y2, durationMs);
  }

  async userType(
    text: string,
    opts?: { clear?: boolean; pressEnter?: boolean }
  ): Promise<void> {
    await this.requireRunningDriver().typeText(text, opts);
  }

  async userPressKey(key: string): Promise<void> {
    await this.requireRunningDriver().pressKey(key);
  }

  async userOpenPlayStore(queryOrPackage?: string): Promise<void> {
    const drv = this.requireRunningDriver();
    await drv.openPlayStore(queryOrPackage);
    const fg = await drv.getForegroundApp().catch(() => null);
    if (fg?.packageName && fg.packageName !== 'unknown') {
      this.currentPackage = fg.packageName;
      this.emitStatus();
    }
  }

  async userOpenApp(
    appOrPackage: string
  ): Promise<{ packageName: string; openedPlayStore?: boolean }> {
    const drv = this.requireRunningDriver();
    const res = await drv.openApp(appOrPackage);
    this.currentPackage = res.openedPlayStore ? 'com.android.vending' : res.packageName;
    this.emitStatus();
    return res;
  }

  async userOpenUrl(url: string): Promise<void> {
    await this.requireRunningDriver().openUrl(url);
  }

  async userListApps(): Promise<AndroidAppInfo[]> {
    return this.requireRunningDriver().listInstalledApps();
  }

  destroy(): void {
    this.stopHealthWatchdog();
    this.releaseAllLeasesOnStop();
    if (this.emulatorProc) {
      const adbPath = this.resolveAdbBinary();
      if (adbPath && this.deviceSerial) {
        execFile(
          adbPath,
          ['-s', this.deviceSerial, 'emu', 'kill'],
          { windowsHide: true, timeout: 3000 },
          () => undefined
        );
      }
      try {
        this.emulatorProc.kill();
      } catch {
        // ignore
      }
      this.emulatorProc = null;
    }
  }
}

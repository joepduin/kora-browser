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

function execFileCombinedOutput(
  exe: string,
  args: string[],
  timeoutMs = 8000,
  env?: NodeJS.ProcessEnv
): Promise<{ code: number | null; stdout: string; stderr: string; combined: string }> {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env },
      (err, stdout, stderr) => {
        const outStr = String(stdout ?? '');
        const errStr = String(stderr ?? (err ? err.message : ''));
        const combined = [outStr, errStr].filter(Boolean).join('\n');
        const code =
          err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? ((err as unknown as { code: number }).code)
            : err
              ? 1
              : 0;
        resolve({ code, stdout: outStr, stderr: errStr, combined });
      }
    );
  });
}

export interface AccelCheckResult {
  recognized: boolean;
  usable: boolean;
  detail: string;
}

export function parseAccelCheckOutput(raw: string): AccelCheckResult {
  const recognized =
    /\baccel:\s*-?\d+/i.test(raw) ||
    /\b(whpx|aehd|haxm|kvm|hypervisor\.framework)\b/i.test(raw);
  const usable =
    /\baccel:\s*0\b/i.test(raw) ||
    /\b(is installed and usable|accelerator is operational)\b/i.test(raw);
  const detail = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^accel:\s*$/i.test(l))
    .slice(0, 6)
    .join(' | ')
    .slice(0, 280);
  return { recognized, usable, detail };
}

export function extractEmulatorErrorDetail(raw: string): string {
  const rawLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length === 0) return '';

  const nonBenign = rawLines.filter(
    (l) =>
      !/^INFO\s*\|.*(WHPX on Windows|Windows Hypervisor Platform accelerator is operational|Storing crashdata|Android emulator version|Found AVD|Duplicate loglines|Checking for updates|Boot completed)/i.test(
        l
      )
  );
  const pool = nonBenign.length > 0 ? nonBenign : rawLines;
  const criticalLines = pool.filter((l) =>
    /\b(ERROR|FATAL|PANIC|CRITICAL|FAIL(?:ED)?|ABORT|cannot|could not|unable to|missing|not found|not installed|requires hardware acceleration|no accelerator|invalid|denied|out of memory|not enough|broken avd)\b/i.test(
      l
    )
  );
  const selected = criticalLines.length > 0 ? criticalLines.slice(-4) : pool.slice(-4);
  return selected.join(' | ').slice(0, 320);
}

export function isVirtualizationBootError(
  raw: string,
  accelCheck?: AccelCheckResult | null
): boolean {
  const explicitFailureRe =
    /x86(?:_64)?\s+emulation\s+currently\s+requires\s+hardware\s+acceleration|whpx\s*:\s*(?:no accelerator|failed|cannot|error|not installed)|failed\s+to\s+(?:initialize|open|setup|start)\s+(?:whpx|haxm|aehd|kvm|hypervisor)|please\s+ensure[\s\S]{0,80}(?:windows\s+hypervisor|whpx|aehd|haxm|vt-x|amd-v|kvm|virtualization)|(?:vt-x|amd-v|svm|virtualization)\s+is\s+disabled|no\s+accelerator\s+found|hypervisor\s+is\s+not\s+(?:installed|enabled|running|present)|does\s+not\s+support\s+vt-x|cannot\s+start\s+whpx/i;
  if (explicitFailureRe.test(raw)) return true;
  if (accelCheck?.recognized && !accelCheck.usable) return true;
  return false;
}

export function formatEmulatorBootError(
  raw: string,
  accelCheck?: AccelCheckResult | null
): string {
  const detail = extractEmulatorErrorDetail(raw) || accelCheck?.detail || '';
  if (/disk space|not enough space|no space left/i.test(raw)) {
    return `Onvoldoende vrije schijfruimte om de gedeelde Android telefoon te starten.${detail ? ` (Details: ${detail})` : ''}`;
  }
  if (/not enough memory|out of memory|ERROR_NOT_ENOUGH_MEMORY|0x8007000e/i.test(raw)) {
    return `Onvoldoende vrij werkgeheugen (RAM) om de virtuele telefoon te starten. Sluit zware apps en probeer opnieuw.${detail ? ` (Details: ${detail})` : ''}`;
  }
  if (isVirtualizationBootError(raw, accelCheck)) {
    return `Virtuele telefoon kon niet starten omdat de Windows-hypervisor nog niet actief is. Vink in Windows-onderdelen (Win+R → optionalfeatures) zowel "Windows Hypervisor-platform" als "Platform voor virtuele machines" aan, controleer of Virtualisatie in BIOS/Taakbeheer aanstaat, voer zo nodig "bcdedit /set hypervisorlaunchtype auto" uit als Administrator en herstart je pc.${detail ? ` (Details: ${detail})` : ''}`;
  }
  return detail
    ? `Virtuele telefoon kon niet worden gestart: ${detail}`
    : 'Virtuele telefoon kon niet worden gestart.';
}

export function buildEmulatorLaunchProfiles(
  avdName: string,
  showWindow: boolean
): Array<{ name: string; args: string[] }> {
  const base = [
    '-avd',
    avdName,
    '-no-boot-anim',
    '-no-audio',
    '-netfast',
    ...(showWindow ? [] : ['-no-window']),
  ];
  return [
    { name: 'gpu-auto', args: [...base, '-gpu', 'auto'] },
    { name: 'gpu-software', args: [...base, '-gpu', 'software', '-no-snapshot-load'] },
    { name: 'gpu-swiftshader', args: [...base, '-gpu', 'swiftshader_indirect', '-no-snapshot-load'] },
  ];
}

function cleanStaleAvdLocks(avdDir: string, avdName: string): void {
  try {
    const dir = path.join(avdDir, `${avdName}.avd`);
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith('.lock')) {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // best-effort stale lock cleanup
  }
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

        const accelOut = await execFileCombinedOutput(
          paths.emulatorPath,
          ['-accel-check'],
          8000,
          env
        );
        const accelCheck = parseAccelCheckOutput(accelOut.combined);
        if (accelCheck.recognized && !accelCheck.usable) {
          throw new Error(formatEmulatorBootError(accelOut.combined, accelCheck));
        }

        const deadline = Date.now() + 120_000;
        const profiles = buildEmulatorLaunchProfiles(paths.avdName, this.showWindow);
        let serial: string | null = null;
        let lastExitRaw = '';

        for (let pIdx = 0; pIdx < profiles.length; pIdx++) {
          const profile = profiles[pIdx];
          cleanStaleAvdLocks(paths.avdDir, paths.avdName);

          const beforeOut = await execFileOutput(paths.adbPath, ['devices'], 6000, env).catch(
            () => ''
          );
          const beforeSerials = new Set(parseAdbDevicesOutput(beforeOut).map((d) => d.serial));

          let earlyExitRaw: string | null = null;
          let outputBuffer = '';

          const child = spawn(paths.emulatorPath, profile.args, {
            env,
            windowsHide: !this.showWindow,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          this.emulatorProc = child;
          this.externalDeviceConnected = false;

          child.on('error', (spawnErr) => {
            this.emulatorProc = null;
            if (this.state === 'starting') {
              earlyExitRaw = spawnErr.message;
            }
          });
          child.stdout.on('data', (d: Buffer) => {
            outputBuffer = (outputBuffer + d.toString('utf8')).slice(-6000);
          });
          child.stderr.on('data', (d: Buffer) => {
            outputBuffer = (outputBuffer + d.toString('utf8')).slice(-6000);
          });
          child.on('exit', (code) => {
            const wasRunning = this.state === 'running';
            this.emulatorProc = null;
            if (this.state === 'starting') {
              earlyExitRaw = outputBuffer || `exit code ${code ?? -1}`;
            } else if (wasRunning) {
              this.driver = null;
              this.deviceSerial = null;
              this.booted = false;
              this.state = 'stopped';
              this.releaseLease();
              this.emitStatus();
            }
          });

          let bootedSerial: string | null = null;
          while (Date.now() < deadline) {
            if (earlyExitRaw) break;
            const devOut = await execFileOutput(paths.adbPath, ['devices'], 5000, env).catch(
              () => ''
            );
            const list = parseAdbDevicesOutput(devOut).filter((d) => d.state === 'device');
            const newlyAppeared = list.find(
              (d) => d.serial.startsWith('emulator-') && !beforeSerials.has(d.serial)
            );
            const anyEmu = list.find((d) => d.serial.startsWith('emulator-'));
            if (newlyAppeared || anyEmu) {
              bootedSerial = (newlyAppeared ?? anyEmu)!.serial;
              break;
            }
            await sleep(800);
          }

          if (!earlyExitRaw && !bootedSerial) {
            throw new Error('Time-out tijdens opstarten van de virtuele Android telefoon.');
          }

          if (!earlyExitRaw && bootedSerial) {
            while (Date.now() < deadline) {
              if (earlyExitRaw) break;
              const bootProp = await execFileOutput(
                paths.adbPath,
                ['-s', bootedSerial, 'shell', 'getprop', 'sys.boot_completed'],
                5000,
                env
              ).catch(() => '');
              if (bootProp.trim() === '1') {
                serial = bootedSerial;
                break;
              }
              await sleep(800);
            }
            if (!earlyExitRaw && !serial) {
              throw new Error('Time-out tijdens opstarten van de virtuele Android telefoon.');
            }
          }

          if (serial) {
            break;
          }

          if (this.emulatorProc) {
            try {
              this.emulatorProc.kill();
            } catch {
              // ignore
            }
            this.emulatorProc = null;
          }
          cleanStaleAvdLocks(paths.avdDir, paths.avdName);

          lastExitRaw = earlyExitRaw || outputBuffer;
          const isFatalNonGpu =
            isVirtualizationBootError(lastExitRaw, accelCheck) ||
            /disk space|not enough space|no space left|not enough memory|out of memory|ERROR_NOT_ENOUGH_MEMORY|0x8007000e/i.test(
              lastExitRaw
            );
          if (isFatalNonGpu || pIdx === profiles.length - 1 || Date.now() >= deadline) {
            throw new Error(formatEmulatorBootError(lastExitRaw, accelCheck));
          }
        }

        if (!serial) {
          throw new Error(
            lastExitRaw
              ? formatEmulatorBootError(lastExitRaw, accelCheck)
              : 'Virtuele telefoon kon niet worden gestart.'
          );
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
        this.driver = null;
        this.deviceSerial = null;
        this.booted = false;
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
    const adbPath = this.resolveAdbBinary();
    const paths = this.provisioner.inspectInstallation();
    const env = this.provisioner.buildSdkEnv(paths.javaHome);

    if (adbPath && this.deviceSerial) {
      await execFileOutput(
        adbPath,
        ['-s', this.deviceSerial, 'shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', '7'],
        5000,
        env
      ).catch(() => undefined);
      await execFileOutput(
        adbPath,
        ['-s', this.deviceSerial, 'shell', 'wm', 'dismiss-keyguard'],
        5000,
        env
      ).catch(() => undefined);
    }

    const [size, fg, playReady] = await Promise.all([
      drv.getScreenSize(true),
      drv.getForegroundApp(),
      drv.isPackageInstalled('com.android.vending'),
    ]);

    this.screenWidth = size.width;
    this.screenHeight = size.height;
    this.currentPackage = fg.packageName;
    this.playStoreReady = playReady;
  }

  async stopPhone(): Promise<AndroidPhoneStatus> {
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

  private touchLeaseWatchdog(): void {
    if (this.leaseWatchdog) {
      clearTimeout(this.leaseWatchdog);
      this.leaseWatchdog = null;
    }
    if (!this.leaseOwnerAgentId) return;
    const ownerId = this.leaseOwnerAgentId;
    const timeoutMs = this.waitQueue.length > 0 ? 90_000 : 180_000;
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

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
  buildCleanPathValue,
  getInheritedPathValue,
  SHARED_AVD_NAME,
  stripPathKeys,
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
  env?: NodeJS.ProcessEnv,
  cwd?: string
): Promise<{ code: number | null; stdout: string; stderr: string; combined: string }> {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env, cwd },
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

export function resolveEmulatorSpawnCwd(emulatorPath: string): string {
  return /^[A-Za-z]:\\/.test(emulatorPath)
    ? path.win32.dirname(emulatorPath)
    : path.dirname(emulatorPath);
}

export function sanitizeEmulatorEnv(
  env: NodeJS.ProcessEnv,
  opts?: {
    platform?: NodeJS.Platform;
    execPath?: string;
    currentCwd?: string;
    isElectron?: boolean;
  }
): NodeJS.ProcessEnv {
  const platform = opts?.platform ?? process.platform;
  const pathSep = platform === 'win32' ? ';' : ':';
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const execPath = opts?.execPath ?? process.execPath;
  const currentCwd = opts?.currentCwd ?? process.cwd();
  const isElectron = opts?.isElectron ?? Boolean(process.versions.electron);

  const excludeDirs: string[] = [];
  if (platform === 'win32') {
    const execDir = execPath ? pathMod.dirname(execPath) : '';
    if ((opts?.execPath || isElectron) && execDir) {
      excludeDirs.push(execDir);
    }
    if (currentCwd) {
      const sameAsExecDir =
        Boolean(execDir) && currentCwd.toLowerCase() === execDir.toLowerCase();
      const hasElectronGlesDlls =
        fs.existsSync(pathMod.join(currentCwd, 'libEGL.dll')) ||
        fs.existsSync(pathMod.join(currentCwd, 'libGLESv2.dll'));
      if (sameAsExecDir || hasElectronGlesDlls) {
        excludeDirs.push(currentCwd);
      }
    }
  }

  const inheritedPath = getInheritedPathValue(env, pathSep);
  return {
    ...stripPathKeys(env),
    PATH: buildCleanPathValue([], inheritedPath, {
      platform,
      excludeDirs,
      pathSep,
    }),
  };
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

export interface EmulatorLogCapture {
  append(chunk: string): void;
  getText(): string;
}

const QUERY_CONFIGS_SPAM_RE = /^INFO\s*\|\s*queryConfigs:\s*Host EGL config\b/i;

export function createEmulatorLogCapture(
  headLimit = 6_000,
  tailLimit = 48_000
): EmulatorLogCapture {
  let head = '';
  let tail = '';
  let overflowed = false;
  let remainder = '';
  let suppressedQueryConfigLines = 0;

  const isSpamLine = (line: string): boolean => QUERY_CONFIGS_SPAM_RE.test(line);

  const pushLine = (rawLine: string): void => {
    const line = rawLine.replace(/\r$/, '');
    if (isSpamLine(line.trim())) {
      suppressedQueryConfigLines += 1;
      return;
    }

    const lineWithNl = `${line}\n`;
    if (!overflowed && head.length + lineWithNl.length <= headLimit) {
      head += lineWithNl;
      return;
    }

    overflowed = true;
    tail += lineWithNl;
    if (tail.length > tailLimit) {
      const sliced = tail.slice(-tailLimit);
      const firstNl = sliced.indexOf('\n');
      tail =
        firstNl >= 0 && firstNl + 1 < sliced.length
          ? sliced.slice(firstNl + 1)
          : sliced;
    }
  };

  return {
    append(chunk: string): void {
      if (!chunk) return;
      const parts = (remainder + chunk).split('\n');
      remainder = parts.pop() ?? '';
      for (const part of parts) {
        pushLine(part);
      }
    },
    getText(): string {
      let text = head;
      if (overflowed) {
        if (text.length > 0 && !text.endsWith('\n')) {
          text += '\n';
        }
        text += '[... middle log truncated ...]\n';
        if (tail.length > 0) {
          text += tail;
        }
      }

      const trailing = remainder.replace(/\r$/, '');
      const trailingIsSpam = Boolean(trailing && isSpamLine(trailing.trim()));
      if (trailing && !trailingIsSpam) {
        text += trailing;
      } else {
        text = text.replace(/\n$/, '');
      }

      const omittedCount = suppressedQueryConfigLines + (trailingIsSpam ? 1 : 0);
      if (omittedCount > 0) {
        const note = `[... ${omittedCount} queryConfigs lines omitted ...]`;
        text = text ? `${text}\n${note}` : note;
      }
      return text;
    },
  };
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
      ) &&
      !/^INFO\s*\|\s*(?:Checking:|Ok:\s*(?:Hypervisor|System|Hardware GPU|Disk space)|IPv4 server found|Ignore IPv6 address|Feature '|Graphics backend:|Found systemPath|Guest GLES Driver:|emuglConfig_init:|Initializing|startOpenglesRendererImpl:|GPU #|Disabling |initIcdPaths:|Setting ICD|SharedLibrary::open|Added library:|Selecting Vulkan|Using Vulkan|Graphics Adapter|Graphics API|Graphics Device|Sending adb public key)/i.test(
        l
      ) &&
      !/^\[\s*[\d.]+\]\s*servicemanager:\s*(?:Found|Could not find)\s+android\./i.test(l) &&
      !/^\[\s*[\d.]+\]\s*init:\s*(?:Could not open file '\/d\/mmc0|Could not create socket 'pdx\/|Command '[^']+'\s+action=.*took \d+ms and failed:|Could not start service 'goldfish-logcat'|Service 'exec \d+ \([^)]*otapreopt_slot\)' exited)/i.test(
        l
      ) &&
      !/^\[\s*[\d.]+\]\s*healthd:\s*battery.*not found/i.test(l) &&
      !/^\[\s*[\d.]+\]\s*selinux:\s*SELinux:\s*(?:Could not stat|Skipping restorecon)/i.test(
        l
      ) &&
      !/^\[\s*[\d.]+\]\s*type=1400\s+audit\(/i.test(l) &&
      !QUERY_CONFIGS_SPAM_RE.test(l) &&
      !/^netsim\s+I\b/i.test(l) &&
      !/^(?:Args|WifiConfig)\s*\{$/.test(l) &&
      !/^[\}\]),]+$/.test(l) &&
      !/^(?:fd_startup_str|connector_instance|instance|logtostderr|dev|no_cli_ui|no_web_ui|http_proxy|no_shutdown|idle_shutdown_timeout|startup_timeout|pcap|disable_address_reuse|verbose|version|grpc_port|http_port|hci_port|tcp_port|ws_port|host_dns|forward_host_mdns|test_beacons|no_test_beacons|slirp_native|no_slirp_native|wifi|wifi_ssid|wifi_password|wifi_channel|wifi_beacon_interval|wifi_mode)\s*:/i.test(
        l
      ) &&
      !/^"[^"]+",?$/.test(l) &&
      !/^\[\.\.\.\s*(?:middle log truncated|\d+\s+queryConfigs)/i.test(l) &&
      !/^#+$/.test(l) &&
      !/^##(?:\s|$)/i.test(l) &&
      !/(?:-no-metrics|help-metrics-collection|metrics-to-file|anonymized usage data|metrics collection)/i.test(
        l
      )
  );
  const pool = nonBenign.length > 0 ? nonBenign : rawLines;
  const criticalLines = pool.filter((l) =>
    /\b(ERROR|FATAL|PANIC|CRITICAL|FAIL(?:ED)?|ABORT|cannot|could not|unable to|missing|not found|not installed|requires hardware acceleration|no accelerator|invalid|denied|out of memory|not enough|broken avd)\b|(?:Kernel panic|Bad FPU state|Call Trace|Unable to mount|fs_mgr|e2fsck|ext4.*error|init:\s+.*(?:failed|fatal|critical|crash|reboot)|adbd.*(?:error|fail|exit|crash)|segfault|general protection fault|traps:)/i.test(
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

export function isDiskSpaceBootError(raw: string): boolean {
  return /(?:not enough (?:disk )?space|insufficient (?:disk )?space|no space left on device|not enough space to create userdata|ERROR_DISK_FULL|0x80070070|disk full|failed[^\n]*disk space)/i.test(
    raw
  );
}

export function isOutOfMemoryBootError(raw: string): boolean {
  return /(?:not enough memory|insufficient ram|ERROR_NOT_ENOUGH_MEMORY|0x8007000e|(?:FATAL|ERROR|qemu)[^\n]*out of memory)/i.test(
    raw
  );
}

export function formatEmulatorBootError(
  raw: string,
  accelCheck?: AccelCheckResult | null,
  logFilePath?: string
): string {
  const detail = extractEmulatorErrorDetail(raw) || accelCheck?.detail || '';
  const suffixParts: string[] = [];
  if (detail) {
    suffixParts.push(`Details: ${detail}`);
  }
  if (logFilePath) {
    suffixParts.push(`Logbestand: ${logFilePath}`);
  }
  const suffix = suffixParts.length > 0 ? ` (${suffixParts.join(' · ')})` : '';

  if (isDiskSpaceBootError(raw)) {
    return `Onvoldoende vrije schijfruimte om de gedeelde Android telefoon te starten.${suffix}`;
  }
  if (isOutOfMemoryBootError(raw)) {
    return `Onvoldoende vrij werkgeheugen (RAM) om de virtuele telefoon te starten. Sluit zware apps en probeer opnieuw.${suffix}`;
  }
  if (isVirtualizationBootError(raw, accelCheck)) {
    return `Virtuele telefoon kon niet starten omdat de Windows-hypervisor nog niet actief is. Vink in Windows-onderdelen (Win+R → optionalfeatures) zowel "Windows Hypervisor-platform" als "Platform voor virtuele machines" aan, controleer of Virtualisatie in BIOS/Taakbeheer aanstaat, voer zo nodig "bcdedit /set hypervisorlaunchtype auto" uit als Administrator en herstart je pc.${suffix}`;
  }
  if (detail || logFilePath) {
    const infoParts = [detail, logFilePath ? `Logbestand: ${logFilePath}` : ''].filter(
      Boolean
    );
    return `Virtuele telefoon kon niet worden gestart: ${infoParts.join(' · ')}`;
  }
  return 'Virtuele telefoon kon niet worden gestart.';
}

export interface EmulatorLaunchProfile {
  name: string;
  label: string;
  args: string[];
  adbAttachTimeoutMs: number;
  adbOnlineTimeoutMs: number;
  bootCompleteTimeoutMs: number;
}

export type EmulatorTimeoutStage = 'adb_attach' | 'adb_offline' | 'boot_completed';

export interface EmulatorBootTimeoutContext {
  stage: EmulatorTimeoutStage;
  attemptedProfiles: string[];
  lastOutput?: string;
  adbState?: string;
  adbError?: string;
  logFilePath?: string;
}

export function formatEmulatorTimeoutError(ctx: EmulatorBootTimeoutContext): string {
  const headline =
    ctx.stage === 'adb_attach'
      ? 'Time-out tijdens opstarten van de virtuele Android telefoon: de emulator meldde zich niet aan bij ADB.'
      : ctx.stage === 'adb_offline'
        ? 'Time-out tijdens opstarten van de virtuele Android telefoon: de emulator bleef offline in ADB.'
        : 'Time-out tijdens opstarten van de virtuele Android telefoon: Android rondde het opstarten niet op tijd af.';

  const parts: string[] = [];
  if (ctx.attemptedProfiles.length > 0) {
    parts.push(`Geprobeerd: ${ctx.attemptedProfiles.join(' → ')}`);
  }
  if (ctx.adbState) {
    parts.push(`ADB: ${ctx.adbState}`);
  }
  if (ctx.adbError && ctx.adbError.trim()) {
    parts.push(`ADB-fout: ${ctx.adbError.trim().slice(0, 160)}`);
  }
  const logDetail = ctx.lastOutput ? extractEmulatorErrorDetail(ctx.lastOutput) : '';
  if (logDetail) {
    parts.push(`Log: ${logDetail}`);
  }
  if (ctx.logFilePath) {
    parts.push(`Logbestand: ${ctx.logFilePath}`);
  }

  return parts.length > 0 ? `${headline} (${parts.join(' · ')})` : headline;
}

export interface BuildEmulatorLaunchProfilesOptions {
  hasBootedOnce?: boolean;
}

export function buildEmulatorLaunchProfiles(
  avdName: string,
  showWindow: boolean,
  platform: NodeJS.Platform = process.platform,
  options: BuildEmulatorLaunchProfilesOptions = {}
): EmulatorLaunchProfile[] {
  const neverBooted = options.hasBootedOnce === false;
  const base = [
    '-avd',
    avdName,
    '-no-boot-anim',
    '-no-audio',
    '-no-metrics',
    '-netfast',
    '-show-kernel',
    ...(showWindow ? [] : ['-no-window']),
  ];

  if (platform === 'win32' && !showWindow) {
    return [
      {
        name: 'gpu-host',
        label: neverBooted ? 'hardware GPU (koud)' : 'hardware GPU',
        args: [
          ...base,
          '-gpu',
          'host',
          '-feature',
          '-WiFiPacketStream',
          ...(neverBooted ? ['-no-snapshot-load'] : []),
        ],
        adbAttachTimeoutMs: 35_000,
        adbOnlineTimeoutMs: neverBooted ? 90_000 : 65_000,
        bootCompleteTimeoutMs: 150_000,
      },
      {
        name: 'gpu-swangle',
        label: neverBooted ? 'swangle (koud)' : 'swangle',
        args: [
          ...base,
          '-gpu',
          'swangle',
          '-feature',
          '-WiFiPacketStream',
          ...(neverBooted ? ['-no-snapshot-load'] : []),
        ],
        adbAttachTimeoutMs: 45_000,
        adbOnlineTimeoutMs: neverBooted ? 105_000 : 85_000,
        bootCompleteTimeoutMs: 180_000,
      },
      {
        name: 'gpu-auto-no-vulkan',
        label: neverBooted
          ? 'auto (koud, reset /data, zonder Vulkan, 2 cores)'
          : 'auto (koud, zonder Vulkan, 2 cores)',
        args: [
          ...base,
          '-gpu',
          'auto',
          '-no-snapshot-load',
          ...(neverBooted ? ['-wipe-data'] : []),
          '-cores',
          '2',
          '-feature',
          '-WiFiPacketStream,-Vulkan',
        ],
        adbAttachTimeoutMs: 50_000,
        adbOnlineTimeoutMs: 120_000,
        bootCompleteTimeoutMs: 210_000,
      },
      {
        name: 'gpu-lavapipe-cold',
        label: neverBooted
          ? 'lavapipe (koud, reset /data, 2 cores)'
          : 'lavapipe (koud, 2 cores)',
        args: [
          ...base,
          '-gpu',
          'lavapipe',
          '-no-snapshot-load',
          ...(neverBooted ? ['-wipe-data'] : []),
          '-cores',
          '2',
          '-feature',
          '-WiFiPacketStream',
        ],
        adbAttachTimeoutMs: 50_000,
        adbOnlineTimeoutMs: 120_000,
        bootCompleteTimeoutMs: 210_000,
      },
      {
        name: 'gpu-guest-cold',
        label: neverBooted
          ? 'guest-software (koud, reset /data, 2 cores)'
          : 'guest-software (koud, 2 cores)',
        args: [
          ...base,
          '-gpu',
          'guest',
          '-no-snapshot-load',
          ...(neverBooted ? ['-wipe-data'] : []),
          '-cores',
          '2',
          '-feature',
          '-WiFiPacketStream,-Vulkan',
        ],
        adbAttachTimeoutMs: 50_000,
        adbOnlineTimeoutMs: 135_000,
        bootCompleteTimeoutMs: 240_000,
      },
    ];
  }

  return [
    {
      name: 'gpu-auto',
      label: neverBooted ? 'auto (koud)' : 'auto',
      args: [
        ...base,
        '-gpu',
        'auto',
        '-feature',
        '-WiFiPacketStream',
        ...(neverBooted ? ['-no-snapshot-load'] : []),
      ],
      adbAttachTimeoutMs: 45_000,
      adbOnlineTimeoutMs: neverBooted ? 105_000 : 85_000,
      bootCompleteTimeoutMs: 150_000,
    },
    {
      name: 'gpu-swangle-cold',
      label: neverBooted
        ? 'swangle (koud, reset /data, 2 cores)'
        : 'swangle (koud, 2 cores)',
      args: [
        ...base,
        '-gpu',
        'swangle',
        '-no-snapshot-load',
        ...(neverBooted ? ['-wipe-data'] : []),
        '-cores',
        '2',
        '-feature',
        '-WiFiPacketStream',
      ],
      adbAttachTimeoutMs: 50_000,
      adbOnlineTimeoutMs: 120_000,
      bootCompleteTimeoutMs: 210_000,
    },
    {
      name: 'gpu-lavapipe-cold',
      label: neverBooted
        ? 'lavapipe (koud, reset /data, 2 cores)'
        : 'lavapipe (koud, 2 cores)',
      args: [
        ...base,
        '-gpu',
        'lavapipe',
        '-no-snapshot-load',
        ...(neverBooted ? ['-wipe-data'] : []),
        '-cores',
        '2',
        '-feature',
        '-WiFiPacketStream',
      ],
      adbAttachTimeoutMs: 50_000,
      adbOnlineTimeoutMs: 120_000,
      bootCompleteTimeoutMs: 210_000,
    },
  ];
}

const BOOTED_ONCE_MARKER = '.kora-booted-once';

export function getAvdBootedOnceMarkerPath(avdDir: string, avdName: string): string {
  return path.join(avdDir, `${avdName}.avd`, BOOTED_ONCE_MARKER);
}

export function hasAvdBootedOnce(avdDir: string, avdName: string): boolean {
  return fs.existsSync(getAvdBootedOnceMarkerPath(avdDir, avdName));
}

function markAvdBootedOnce(avdDir: string, avdName: string): void {
  try {
    const avdFolder = path.join(avdDir, `${avdName}.avd`);
    if (!fs.existsSync(avdFolder)) return;
    fs.writeFileSync(
      getAvdBootedOnceMarkerPath(avdDir, avdName),
      `${new Date().toISOString()}\n`,
      'utf8'
    );
  } catch {
    // best-effort marker write
  }
}

function cleanCorruptAvdSnapshots(avdDir: string, avdName: string): void {
  try {
    const snapshotsDir = path.join(avdDir, `${avdName}.avd`, 'snapshots');
    if (fs.existsSync(snapshotsDir)) {
      fs.rmSync(snapshotsDir, { recursive: true, force: true });
    }
  } catch {
    // best-effort snapshot cleanup
  }
}

function cleanStaleAvdLocks(
  avdDir: string,
  avdName: string
): { locked: boolean; lockedFiles: string[] } {
  const lockedFiles: string[] = [];
  try {
    const dir = path.join(avdDir, `${avdName}.avd`);
    if (!fs.existsSync(dir)) return { locked: false, lockedFiles };
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith('.lock')) {
        const lockPath = path.join(dir, entry);
        try {
          fs.rmSync(lockPath, { recursive: true, force: true });
        } catch {
          lockedFiles.push(entry);
        }
      }
    }
  } catch {
    // best-effort stale lock cleanup
  }
  return { locked: lockedFiles.length > 0, lockedFiles };
}

async function killOrphanedAvdQemuProcesses(avdName: string): Promise<void> {
  if (process.platform !== 'win32') return;
  if (!/^[A-Za-z0-9_.-]+$/.test(avdName)) return;
  const cmd = `Get-CimInstance Win32_Process -Filter "Name LIKE 'qemu-system-%'" | Where-Object { $_.CommandLine -like '*${avdName}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  await execFileCombinedOutput(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', cmd],
    8000
  ).catch(() => undefined);
}

async function killProcessTree(
  child: ChildProcess | null,
  adbPath: string | null,
  serial: string | null,
  env?: NodeJS.ProcessEnv,
  gracefulWaitMs = 2000
): Promise<void> {
  if (adbPath && serial) {
    await execFileCombinedOutput(adbPath, ['-s', serial, 'emu', 'kill'], 4000, env).catch(
      () => undefined
    );
  }
  if (child) {
    const waitUntil = Date.now() + gracefulWaitMs;
    while (
      child.exitCode === null &&
      child.signalCode === null &&
      Date.now() < waitUntil
    ) {
      await sleep(200);
    }
  }
  if (process.platform === 'win32' && child?.pid) {
    await execFileCombinedOutput(
      'taskkill',
      ['/PID', String(child.pid), '/T', '/F'],
      6000
    ).catch(() => undefined);
  }
  try {
    child?.kill();
  } catch {
    // ignore
  }
}

function disableWindowsQemuPowerThrottling(): void {
  if (process.platform !== 'win32') return;
  const script = `
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class KoraWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_POWER_THROTTLING_STATE {
    public uint Version;
    public uint ControlMask;
    public uint StateMask;
  }
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetProcessInformation(IntPtr hProcess, int infoClass, ref PROCESS_POWER_THROTTLING_STATE info, int size);
  [DllImport("kernel32.dll")]
  public static extern bool CloseHandle(IntPtr h);
}
"@ -ErrorAction SilentlyContinue
  Get-Process -Name 'qemu-system-*' -ErrorAction SilentlyContinue | ForEach-Object {
    $h = [KoraWin32]::OpenProcess(0x0200, $false, $_.Id)
    if ($h -ne [IntPtr]::Zero) {
      $s = New-Object KoraWin32+PROCESS_POWER_THROTTLING_STATE
      $s.Version = 1
      $s.ControlMask = 5
      $s.StateMask = 0
      [void][KoraWin32]::SetProcessInformation($h, 4, [ref]$s, 12)
      [void][KoraWin32]::CloseHandle($h)
    }
  }
} catch {}
`.trim();
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
    { windowsHide: true, timeout: 8000 },
    () => undefined
  );
}

class StartCancelledError extends Error {
  constructor() {
    super('Starten van virtuele telefoon geannuleerd.');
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
  onStatusChanged?: (status: AndroidPhoneStatus) => void;
  /** Internal test hook: inject driver without spawning OS processes */
  mockDriver?: AndroidDriver;
}

export class SharedAndroidManager {
  private readonly provisioner: AndroidProvisioner;
  private readonly onStatusChanged?: (status: AndroidPhoneStatus) => void;

  private state: AndroidPhoneState;
  private setupStage: AndroidSetupStage = 'idle';
  private setupPercent?: number;
  private setupMessage?: string;
  private lastError?: string;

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
  private preferredProfileName: string | null = null;
  private startCancelled = false;

  private leaseOwnerAgentId: string | null = null;
  private leaseOwnerAgentName: string | null = null;
  private leaseReason?: string;
  private waitQueue: LeaseWaiter[] = [];
  private leaseWatchdog: ReturnType<typeof setTimeout> | null = null;
  private locationHeartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(opts: SharedAndroidManagerOptions) {
    this.provisioner = new AndroidProvisioner(opts.dataDir);
    this.onStatusChanged = opts.onStatusChanged;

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

  private stopLocationHeartbeat(): void {
    if (this.locationHeartbeat) {
      clearInterval(this.locationHeartbeat);
      this.locationHeartbeat = null;
    }
  }

  private startLocationHeartbeat(drv: AndroidDriver): void {
    this.stopLocationHeartbeat();
    this.locationHeartbeat = setInterval(() => {
      if (this.driver === drv && this.booted) {
        void drv.setGeoLocation?.().catch(() => undefined);
      }
    }, 45_000);
    this.locationHeartbeat.unref?.();
  }

  private clearDriver(): void {
    this.stopLocationHeartbeat();
    try {
      this.driver?.dispose?.();
    } catch {
      // ignore driver cleanup error
    }
    this.driver = null;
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

  private async listAdbDevices(
    adbPath: string,
    env?: NodeJS.ProcessEnv
  ): Promise<{ devices: Array<{ serial: string; state: string }>; error?: string }> {
    const resolvedEnv = env ?? this.provisioner.buildSdkEnv(this.provisioner.inspectInstallation().javaHome);
    const res = await execFileCombinedOutput(adbPath, ['devices'], 8000, resolvedEnv);
    const devices = parseAdbDevicesOutput(res.stdout || res.combined);
    const error = res.code !== 0 ? (res.stderr || res.combined).trim() : undefined;
    return { devices, error };
  }

  private async detectRunningAdbDevice(adbPath: string): Promise<string | null> {
    try {
      const { devices } = await this.listAdbDevices(adbPath);
      const list = devices.filter((d) => d.state === 'device');
      const emu = list.find((d) => d.serial.startsWith('emulator-'));
      return (emu ?? list[0])?.serial ?? null;
    } catch {
      return null;
    }
  }

  private async waitForBootCompleted(
    adbPath: string,
    serial: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
    shouldStop: () => boolean,
    onElapsedSec?: (elapsedSec: number) => void
  ): Promise<{ booted: boolean; lastError?: string }> {
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    let lastReportedBucket = 0;
    let lastError: string | undefined;

    while (Date.now() < deadline) {
      if (shouldStop()) return { booted: false, lastError };
      const res = await execFileCombinedOutput(
        adbPath,
        ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'],
        8000,
        env
      );
      if (res.code === 0 && res.stdout.trim() === '1') {
        return { booted: true };
      }
      if (res.code !== 0 && res.combined.trim()) {
        lastError = res.combined.trim();
      }
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      const bucket = Math.floor(elapsedSec / 15) * 15;
      if (bucket >= 15 && bucket > lastReportedBucket) {
        lastReportedBucket = bucket;
        onElapsedSec?.(bucket);
      }
      if (shouldStop() || Date.now() >= deadline) break;
      await sleep(1200);
    }

    return { booted: false, lastError };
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

  async startPhone(): Promise<AndroidPhoneStatus> {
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
      this.startCancelled = false;
      this.lastError = undefined;
      this.state = 'starting';
      this.booted = false;
      this.setupMessage = 'ADB-server voorbereiden…';
      this.emitStatus();

      let activeEnv: NodeJS.ProcessEnv | undefined;
      try {
        const paths = this.provisioner.inspectInstallation();
        const env = this.provisioner.buildSdkEnv(paths.javaHome);
        activeEnv = env;
        const adbPath = this.resolveAdbBinary();
        let lastAdbError: string | undefined;

        if (adbPath) {
          const startSrv = await execFileCombinedOutput(
            adbPath,
            ['start-server'],
            15_000,
            env
          );
          if (startSrv.code !== 0 && startSrv.combined.trim()) {
            lastAdbError = startSrv.combined.trim();
          }

          if (this.startCancelled) {
            throw new StartCancelledError();
          }

          // Check if an ADB emulator/device is already active first
          const initialList = await this.listAdbDevices(adbPath, env);
          if (initialList.error) lastAdbError = initialList.error;
          const onlineDevices = initialList.devices.filter((d) => d.state === 'device');
          let candidateOnline =
            onlineDevices.find((d) => d.serial.startsWith('emulator-')) ??
            onlineDevices[0] ??
            null;

          if (!candidateOnline) {
            const offlineEmu = initialList.devices.find(
              (d) => d.serial.startsWith('emulator-') && d.state === 'offline'
            );
            if (offlineEmu) {
              this.setupMessage = `Bestaande emulator (${offlineEmu.serial}) wordt online verwacht…`;
              this.emitStatus();
              const offlineWaitUntil = Date.now() + 6000;
              while (Date.now() < offlineWaitUntil && !this.startCancelled) {
                await sleep(1000);
                const recheck = await this.listAdbDevices(adbPath, env);
                if (recheck.error) lastAdbError = recheck.error;
                const nowOnline = recheck.devices.find(
                  (d) => d.serial === offlineEmu.serial && d.state === 'device'
                );
                if (nowOnline) {
                  candidateOnline = nowOnline;
                  break;
                }
              }
              if (!candidateOnline && !this.startCancelled) {
                await execFileCombinedOutput(
                  adbPath,
                  ['-s', offlineEmu.serial, 'emu', 'kill'],
                  4000,
                  env
                ).catch(() => undefined);
                await sleep(1500);
              }
            }
          }

          if (this.startCancelled) {
            throw new StartCancelledError();
          }

          if (candidateOnline) {
            const bootCheck = await execFileCombinedOutput(
              adbPath,
              ['-s', candidateOnline.serial, 'shell', 'getprop', 'sys.boot_completed'],
              8000,
              env
            );
            let isBooted = bootCheck.code === 0 && bootCheck.stdout.trim() === '1';
            if (!isBooted) {
              this.setupMessage = 'Bestaande virtuele telefoon rondt opstarten af…';
              this.emitStatus();
              const bootRes = await this.waitForBootCompleted(
                adbPath,
                candidateOnline.serial,
                env,
                90_000,
                () => this.startCancelled,
                (elapsedSec) => {
                  this.setupMessage = `Bestaande virtuele telefoon rondt opstarten af (${elapsedSec}s)…`;
                  this.emitStatus();
                }
              );
              isBooted = bootRes.booted;
              if (bootRes.lastError) lastAdbError = bootRes.lastError;
            }
            if (this.startCancelled) {
              throw new StartCancelledError();
            }
            if (isBooted) {
              const drv = new AndroidDriver({ adbPath, serial: candidateOnline.serial, env });
              this.driver = drv;
              this.deviceSerial = candidateOnline.serial;
              this.externalDeviceConnected = !this.emulatorProc;
              await this.configureBootedDevice(drv);
              if (candidateOnline.serial.startsWith('emulator-')) {
                markAvdBootedOnce(paths.avdDir, paths.avdName);
              }
              this.state = 'running';
              this.booted = true;
              this.setupMessage = undefined;
              this.emitStatus();
              return this.getStatus();
            }
            if (candidateOnline.serial.startsWith('emulator-')) {
              await execFileCombinedOutput(
                adbPath,
                ['-s', candidateOnline.serial, 'emu', 'kill'],
                4000,
                env
              ).catch(() => undefined);
              await sleep(1500);
            }
          }
        }

        if (!paths.installed || !paths.emulatorPath || !paths.adbPath) {
          this.state = 'not_installed';
          this.setupMessage = undefined;
          this.emitStatus();
          throw new Error(
            'De gedeelde Android telefoon is nog niet ingesteld. Open het tabblad Telefoon en klik op "Telefoon instellen".'
          );
        }

        const emulatorCwd = resolveEmulatorSpawnCwd(paths.emulatorPath);
        const emulatorEnv = sanitizeEmulatorEnv(env);

        const accelOut = await execFileCombinedOutput(
          paths.emulatorPath,
          ['-accel-check'],
          8000,
          emulatorEnv,
          emulatorCwd
        );
        const accelCheck = parseAccelCheckOutput(accelOut.combined);
        if (accelCheck.recognized && !accelCheck.usable) {
          throw new Error(formatEmulatorBootError(accelOut.combined, accelCheck));
        }

        const hasBootedOnce = hasAvdBootedOnce(paths.avdDir, paths.avdName);
        let profiles = buildEmulatorLaunchProfiles(
          paths.avdName,
          false,
          process.platform,
          { hasBootedOnce }
        );
        if (this.preferredProfileName) {
          const idx = profiles.findIndex((p) => p.name === this.preferredProfileName);
          if (idx > 0) {
            const [preferred] = profiles.splice(idx, 1);
            profiles = [preferred, ...profiles];
          }
        }

        let serial: string | null = null;
        let lastExitRaw = '';
        let lastOutput = '';
        let lastAdbState = '';
        let lastTimeoutStage: EmulatorTimeoutStage | null = null;
        const attemptedProfiles: string[] = [];
        const attemptLogs: string[] = [];
        const logFilePath = path.join(paths.rootDir, 'last-emulator-boot.log');

        for (let pIdx = 0; pIdx < profiles.length; pIdx++) {
          if (this.startCancelled) {
            throw new StartCancelledError();
          }

          const profile = profiles[pIdx];
          const lockRes = cleanStaleAvdLocks(paths.avdDir, paths.avdName);
          if (lockRes.locked) {
            await killOrphanedAvdQemuProcesses(paths.avdName);
            await sleep(800);
            cleanStaleAvdLocks(paths.avdDir, paths.avdName);
          }

          if (!hasBootedOnce && profile.args.includes('-wipe-data')) {
            cleanCorruptAvdSnapshots(paths.avdDir, paths.avdName);
          }

          this.setupMessage = `Virtuele telefoon starten (${pIdx + 1}/${profiles.length}: ${profile.label})…`;
          this.emitStatus();

          const beforeRes = await this.listAdbDevices(paths.adbPath, env);
          if (beforeRes.error) lastAdbError = beforeRes.error;
          const beforeSerials = new Set(beforeRes.devices.map((d) => d.serial));

          let earlyExitRaw: string | null = null;
          let earlyExitCode: number | null = null;
          let earlyExitSignal: NodeJS.Signals | null = null;
          const logCapture = createEmulatorLogCapture();

          const child = spawn(paths.emulatorPath, profile.args, {
            cwd: emulatorCwd,
            env: emulatorEnv,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          this.emulatorProc = child;
          this.externalDeviceConnected = false;

          const throttleTimer = setTimeout(() => {
            if (this.emulatorProc === child && !this.startCancelled) {
              disableWindowsQemuPowerThrottling();
            }
          }, 3500);
          throttleTimer.unref?.();

          child.on('error', (spawnErr) => {
            clearTimeout(throttleTimer);
            const isCurrent = this.emulatorProc === child;
            if (isCurrent) {
              this.emulatorProc = null;
            }
            if (this.state === 'starting' && isCurrent) {
              earlyExitRaw = spawnErr.message;
            }
          });
          child.stdout.on('data', (d: Buffer) => {
            logCapture.append(d.toString('utf8'));
          });
          child.stderr.on('data', (d: Buffer) => {
            logCapture.append(d.toString('utf8'));
          });
          child.on('exit', (code, signal) => {
            clearTimeout(throttleTimer);
            const isCurrent = this.emulatorProc === child;
            const wasRunning = this.state === 'running';
            if (isCurrent) {
              this.emulatorProc = null;
            }
            if (this.state === 'starting' && isCurrent) {
              earlyExitCode = code;
              earlyExitSignal = signal;
              earlyExitRaw = logCapture.getText() || `exit code ${code ?? -1}`;
            } else if (wasRunning && isCurrent) {
              this.clearDriver();
              this.deviceSerial = null;
              this.booted = false;
              this.state = 'stopped';
              this.releaseLease();
              this.emitStatus();
            }
          });

          let bootedSerial: string | null = null;
          let seenOfflineSerial: string | null = null;
          let timeoutStage: EmulatorTimeoutStage | null = null;

          try {
            const attachDeadline = Date.now() + profile.adbAttachTimeoutMs;
            let onlineDeadline: number | null = null;
            let offlineSince: number | null = null;
            let offlineReconnectCount = 0;
            let lastOfflineReportBucket = 0;

            while (!earlyExitRaw && !this.startCancelled) {
              const devRes = await this.listAdbDevices(paths.adbPath, env);
              if (devRes.error) lastAdbError = devRes.error;
              lastAdbState =
                devRes.devices.map((d) => `${d.serial}:${d.state}`).join(', ') ||
                'geen apparaten';

              const emuMatches = devRes.devices.filter((d) => d.serial.startsWith('emulator-'));
              const candidate =
                emuMatches.find((d) => !beforeSerials.has(d.serial) && d.state === 'device') ??
                emuMatches.find((d) => d.state === 'device') ??
                emuMatches.find((d) => !beforeSerials.has(d.serial)) ??
                emuMatches[0];

              if (candidate?.state === 'device') {
                bootedSerial = candidate.serial;
                break;
              }

              if (candidate?.state === 'offline') {
                if (seenOfflineSerial !== candidate.serial) {
                  seenOfflineSerial = candidate.serial;
                  this.setupMessage = `Emulator gestart (${seenOfflineSerial}), wachten op ADB-verbinding…`;
                  this.emitStatus();
                }
                if (onlineDeadline === null) {
                  onlineDeadline = Date.now() + profile.adbOnlineTimeoutMs;
                }
                if (offlineSince === null) {
                  offlineSince = Date.now();
                }
                const offlineSec = Math.floor((Date.now() - offlineSince) / 1000);
                const offlineBucket = Math.floor(offlineSec / 15) * 15;
                if (offlineBucket >= 15 && offlineBucket > lastOfflineReportBucket) {
                  lastOfflineReportBucket = offlineBucket;
                  this.setupMessage = `Emulator gestart (${seenOfflineSerial}), Android-kernel laadt (${offlineSec}s)…`;
                  this.emitStatus();
                }
                if (
                  (offlineSec >= 25 && offlineReconnectCount === 0) ||
                  (offlineSec >= 60 && offlineReconnectCount === 1)
                ) {
                  offlineReconnectCount += 1;
                  await execFileCombinedOutput(
                    paths.adbPath,
                    ['reconnect', 'offline'],
                    5000,
                    env
                  ).catch(() => undefined);
                }
                if (Date.now() >= onlineDeadline) {
                  timeoutStage = 'adb_offline';
                  break;
                }
              } else if (Date.now() >= attachDeadline) {
                timeoutStage = 'adb_attach';
                break;
              }

              await sleep(1000);
            }

            if (!earlyExitRaw && !this.startCancelled && bootedSerial) {
              this.setupMessage =
                'Android-systeem en Google Play Services laden (eerste keer kan 1–3 min duren)…';
              this.emitStatus();

              const bootRes = await this.waitForBootCompleted(
                paths.adbPath,
                bootedSerial,
                env,
                profile.bootCompleteTimeoutMs,
                () => Boolean(earlyExitRaw) || this.startCancelled,
                (elapsedSec) => {
                  this.setupMessage = `Android-systeem en Play Services opstarten (${elapsedSec}s)…`;
                  this.emitStatus();
                }
              );

              if (bootRes.booted) {
                serial = bootedSerial;
                this.preferredProfileName = profile.name;
              } else {
                if (bootRes.lastError) lastAdbError = bootRes.lastError;
                if (!earlyExitRaw && !this.startCancelled) {
                  timeoutStage = 'boot_completed';
                }
              }
            }
          } finally {
            clearTimeout(throttleTimer);
          }

          if (serial) {
            break;
          }

          const capturedOutput = logCapture.getText();
          const attemptLog = [
            `Timestamp: ${new Date().toISOString()}`,
            `Profile: ${profile.name} (${profile.label})`,
            `CWD: ${emulatorCwd}`,
            `Args: ${profile.args.join(' ')}`,
            `Stage/Exit: ${
              timeoutStage ??
              (earlyExitRaw
                ? `early_exit (code=${earlyExitCode ?? 'null'}, signal=${earlyExitSignal ?? 'none'})`
                : 'cancelled')
            }`,
            `ADB state: ${lastAdbState || 'unknown'}`,
            `ADB error: ${lastAdbError || 'none'}`,
            '--- Emulator output ---',
            capturedOutput || earlyExitRaw || '(no output)',
          ].join('\n');
          attemptLogs.push(attemptLog);

          try {
            fs.mkdirSync(paths.rootDir, { recursive: true });
            fs.writeFileSync(
              logFilePath,
              attemptLogs.join('\n\n========================================\n\n'),
              'utf8'
            );
          } catch {
            // best-effort boot log write
          }

          await killProcessTree(child, paths.adbPath, bootedSerial ?? seenOfflineSerial, env, 2000);
          if (this.emulatorProc === child) {
            this.emulatorProc = null;
          }
          const afterLockRes = cleanStaleAvdLocks(paths.avdDir, paths.avdName);
          if (afterLockRes.locked) {
            await killOrphanedAvdQemuProcesses(paths.avdName);
            await sleep(500);
            cleanStaleAvdLocks(paths.avdDir, paths.avdName);
          }

          if (this.startCancelled) {
            throw new StartCancelledError();
          }

          attemptedProfiles.push(profile.name);
          lastOutput = capturedOutput || earlyExitRaw || lastOutput;
          if (timeoutStage) {
            lastTimeoutStage = timeoutStage;
          }

          if (earlyExitRaw) {
            lastExitRaw = earlyExitRaw;
            const isFatalNonGpu =
              isVirtualizationBootError(lastExitRaw, accelCheck) ||
              isDiskSpaceBootError(lastExitRaw) ||
              isOutOfMemoryBootError(lastExitRaw);
            if (isFatalNonGpu) {
              throw new Error(formatEmulatorBootError(lastExitRaw, accelCheck, logFilePath));
            }
          }

          if (pIdx < profiles.length - 1) {
            if (
              timeoutStage === 'adb_offline' ||
              timeoutStage === 'adb_attach' ||
              Boolean(seenOfflineSerial) ||
              /adb protocol fault/i.test(lastOutput)
            ) {
              const killSrv = await execFileCombinedOutput(
                paths.adbPath,
                ['kill-server'],
                6000,
                env
              );
              if (killSrv.code !== 0 && killSrv.combined.trim()) {
                lastAdbError = killSrv.combined.trim();
              }
              await sleep(600);
              if (this.startCancelled) {
                throw new StartCancelledError();
              }
              const restartSrv = await execFileCombinedOutput(
                paths.adbPath,
                ['start-server'],
                15_000,
                env
              );
              if (restartSrv.code !== 0 && restartSrv.combined.trim()) {
                lastAdbError = restartSrv.combined.trim();
              }
            }
            this.setupMessage = `Profiel ${profile.label} mislukt — opnieuw proberen met ${profiles[pIdx + 1].label}…`;
            this.emitStatus();
            continue;
          }

          if (earlyExitRaw && !timeoutStage) {
            throw new Error(formatEmulatorBootError(lastExitRaw, accelCheck, logFilePath));
          }

          throw new Error(
            formatEmulatorTimeoutError({
              stage: lastTimeoutStage ?? 'adb_attach',
              attemptedProfiles,
              lastOutput,
              adbState: lastAdbState,
              adbError: lastAdbError,
              logFilePath,
            })
          );
        }

        if (!serial) {
          throw new Error(
            lastExitRaw
              ? formatEmulatorBootError(lastExitRaw, accelCheck, logFilePath)
              : 'Virtuele telefoon kon niet worden gestart.'
          );
        }

        const drv = new AndroidDriver({ adbPath: paths.adbPath, serial, env });
        this.driver = drv;
        this.deviceSerial = serial;
        await this.configureBootedDevice(drv);
        markAvdBootedOnce(paths.avdDir, paths.avdName);

        this.state = 'running';
        this.booted = true;
        this.setupMessage = undefined;
        this.emitStatus();
        return this.getStatus();
      } catch (err) {
        await killProcessTree(
          this.emulatorProc,
          this.resolveAdbBinary(),
          this.deviceSerial,
          activeEnv,
          2000
        );
        this.emulatorProc = null;
        this.clearDriver();
        this.deviceSerial = null;
        this.booted = false;
        this.setupMessage = undefined;

        if (err instanceof StartCancelledError) {
          const currentPaths = this.provisioner.inspectInstallation();
          this.state = currentPaths.installed ? 'stopped' : 'not_installed';
          this.lastError = undefined;
          this.emitStatus();
          return this.getStatus();
        }

        const msg = err instanceof Error ? err.message : String(err);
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
        [
          '-s',
          this.deviceSerial,
          'shell',
          [
            'settings put global stay_on_while_plugged_in 7',
            'settings put global window_animation_scale 0',
            'settings put global transition_animation_scale 0',
            'settings put global animator_duration_scale 0',
            'cmd location set-location-enabled true',
            'settings put secure location_mode 3',
            'settings put global assisted_gps_enabled 1',
            'wm dismiss-keyguard',
            'for pkg in com.android.chrome $(pm list packages -3 2>/dev/null | cut -d: -f2); do pm grant "$pkg" android.permission.ACCESS_FINE_LOCATION 2>/dev/null; pm grant "$pkg" android.permission.ACCESS_COARSE_LOCATION 2>/dev/null; done',
            'true',
          ].join('; '),
        ],
        8000,
        env
      ).catch(() => undefined);
    }

    await drv.setGeoLocation?.().catch(() => undefined);
    this.startLocationHeartbeat(drv);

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
    this.startCancelled = true;
    const adbPath = this.resolveAdbBinary();
    const paths = this.provisioner.inspectInstallation();
    const env = this.provisioner.buildSdkEnv(paths.javaHome);

    const proc = this.emulatorProc;
    const serial = this.deviceSerial;
    await killProcessTree(proc, adbPath, serial, env, 8000);
    if (this.emulatorProc === proc) {
      this.emulatorProc = null;
    }

    this.clearDriver();
    this.deviceSerial = null;
    this.booted = false;
    this.externalDeviceConnected = false;
    this.setupMessage = undefined;
    this.lastError = undefined;
    this.state = paths.installed ? 'stopped' : 'not_installed';
    this.releaseAllLeasesOnStop();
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
    this.startCancelled = true;
    this.releaseAllLeasesOnStop();
    this.clearDriver();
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
      if (process.platform === 'win32' && this.emulatorProc.pid) {
        execFile(
          'taskkill',
          ['/PID', String(this.emulatorProc.pid), '/T', '/F'],
          { windowsHide: true, timeout: 4000 },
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

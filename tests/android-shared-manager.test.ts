import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AndroidDriver } from '../src/main/android/AndroidDriver';
import {
  AndroidProvisioner,
  buildCleanPathValue,
} from '../src/main/android/AndroidProvisioner';
import {
  buildEmulatorLaunchProfiles,
  createEmulatorLogCapture,
  extractEmulatorErrorDetail,
  formatEmulatorBootError,
  formatEmulatorTimeoutError,
  getAvdBootedOnceMarkerPath,
  hasAvdBootedOnce,
  isDiskSpaceBootError,
  isOutOfMemoryBootError,
  isVirtualizationBootError,
  parseAccelCheckOutput,
  resolveEmulatorSpawnCwd,
  sanitizeEmulatorEnv,
  SharedAndroidManager,
} from '../src/main/android/SharedAndroidManager';
import type { AndroidPhoneStatus } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-shared-android-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeStubDriver(): AndroidDriver {
  return {
    serial: 'emulator-5554',
    async getScreenSize() {
      return { width: 1080, height: 2400 };
    },
    async captureScreenshot() {
      // Simulate downscaled JPEG preview while native screen size remains 1080x2400
      return {
        base64: Buffer.from('stub-jpeg').toString('base64'),
        mimeType: 'image/jpeg' as const,
        width: 480,
        height: 1066,
      };
    },
  } as unknown as AndroidDriver;
}

describe('SharedAndroidManager', () => {
  it('serializes 3 concurrent agents in strict FIFO order and tracks queueLength', async () => {
    const dir = makeTempDir();
    const statuses: AndroidPhoneStatus[] = [];
    const manager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver: makeStubDriver(),
      onStatusChanged: (st) => statuses.push(st),
    });

    const events: string[] = [];

    await manager.acquireLease('agent-1', 'Agent 1', 'Pawns taak 1');
    events.push('acquired:agent-1');
    expect(manager.getStatus().leaseOwnerAgentId).toBe('agent-1');
    expect(manager.getStatus().queueLength).toBe(0);

    const p2 = manager
      .acquireLease('agent-2', 'Agent 2', 'Pawns taak 2')
      .then(() => {
        events.push('acquired:agent-2');
      });

    const p3 = manager
      .acquireLease('agent-3', 'Agent 3', 'WhatsApp check')
      .then(() => {
        events.push('acquired:agent-3');
      });

    await Promise.resolve();
    expect(manager.getStatus().queueLength).toBe(2);

    manager.releaseLease('agent-1');
    await p2;
    expect(manager.getStatus().leaseOwnerAgentId).toBe('agent-2');
    expect(manager.getStatus().queueLength).toBe(1);

    manager.releaseLease('agent-2');
    await p3;
    expect(manager.getStatus().leaseOwnerAgentId).toBe('agent-3');
    expect(manager.getStatus().queueLength).toBe(0);

    manager.releaseLease();
    expect(manager.getStatus().leaseOwnerAgentId).toBeNull();
    expect(events).toEqual(['acquired:agent-1', 'acquired:agent-2', 'acquired:agent-3']);
    expect(statuses.some((s) => s.queueLength === 2)).toBe(true);
    manager.destroy();
  });

  it('removes an aborted queued waiter without disrupting remaining FIFO waiters', async () => {
    const dir = makeTempDir();
    const manager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver: makeStubDriver(),
    });

    await manager.acquireLease('agent-1', 'Agent 1', 'Bezig');

    const abortCtrl = new AbortController();
    const p2 = manager.acquireLease('agent-2', 'Agent 2', 'Geannuleerd', abortCtrl.signal);
    const acquired3: string[] = [];
    const p3 = manager
      .acquireLease('agent-3', 'Agent 3', 'Volgende')
      .then(() => acquired3.push('agent-3'));

    expect(manager.getStatus().queueLength).toBe(2);
    abortCtrl.abort();
    await expect(p2).rejects.toThrow(/geannuleerd/i);
    expect(manager.getStatus().queueLength).toBe(1);

    manager.releaseLease('agent-1');
    await p3;
    expect(acquired3).toEqual(['agent-3']);
    expect(manager.getStatus().leaseOwnerAgentId).toBe('agent-3');

    manager.releaseLease('agent-3');
    expect(manager.getStatus().leaseOwnerAgentId).toBeNull();
    manager.destroy();
  });

  it('returns native screen dimensions in captureScreenFrame and persists setShowWindow', async () => {
    const dir = makeTempDir();
    const persistedWindowStates: boolean[] = [];
    const manager = new SharedAndroidManager({
      dataDir: dir,
      initialShowWindow: false,
      mockDriver: makeStubDriver(),
      onShowWindowChanged: (show) => persistedWindowStates.push(show),
    });

    const frame = await manager.captureScreenFrame();
    expect(frame).not.toBeNull();
    expect(frame?.width).toBe(1080);
    expect(frame?.height).toBe(2400);
    expect(frame?.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);

    const updated = await manager.setShowWindow(true);
    expect(updated.showWindow).toBe(true);
    expect(persistedWindowStates).toEqual([true]);

    manager.destroy();
  });

  it('parses emulator -accel-check output accurately across WHPX, KVM, and disabled hypervisor states', () => {
    const okWhpx = parseAccelCheckOutput('accel:\n0\nWHPX(10.0.26100) is installed and usable.\naccel');
    expect(okWhpx.recognized).toBe(true);
    expect(okWhpx.usable).toBe(true);
    expect(okWhpx.detail).toContain('WHPX(10.0.26100) is installed and usable');

    const okKvm = parseAccelCheckOutput('accel:\n0\nKVM (version 12) is installed and usable.');
    expect(okKvm.recognized).toBe(true);
    expect(okKvm.usable).toBe(true);

    const badWhpx = parseAccelCheckOutput('accel:\n1\nPlease ensure Windows Hypervisor Platform is turned on.');
    expect(badWhpx.recognized).toBe(true);
    expect(badWhpx.usable).toBe(false);
  });

  it('does not mask GPU or memory failures as virtualization errors when INFO | WHPX operational is present', () => {
    const gpuCrashLogs = [
      'INFO | Android emulator version 35.1.20',
      'INFO | WHPX on Windows 10.0.26100 detected.',
      'INFO | Windows Hypervisor Platform accelerator is operational',
      'ERROR | Failed to initialize GL emulation',
    ].join('\n');

    expect(isVirtualizationBootError(gpuCrashLogs)).toBe(false);
    const gpuMsg = formatEmulatorBootError(gpuCrashLogs);
    expect(gpuMsg).toContain('Failed to initialize GL emulation');
    expect(gpuMsg).not.toContain('Windows-hypervisor nog niet actief');

    const oomLogs = [
      'INFO | WHPX on Windows 10.0.26100 detected.',
      'INFO | Windows Hypervisor Platform accelerator is operational',
      'ERROR | Failed to allocate memory: ERROR_NOT_ENOUGH_MEMORY',
    ].join('\n');
    const oomMsg = formatEmulatorBootError(oomLogs);
    expect(oomMsg).toContain('Onvoldoende vrij werkgeheugen (RAM)');
    expect(oomMsg).toContain('ERROR_NOT_ENOUGH_MEMORY');

    const virtFailureLogs = [
      'ERROR | x86_64 emulation currently requires hardware acceleration!',
      'WHPX: No accelerator found, please ensure Windows Hypervisor Platform is installed.',
    ].join('\n');
    expect(isVirtualizationBootError(virtFailureLogs)).toBe(true);
    const virtMsg = formatEmulatorBootError(virtFailureLogs);
    expect(virtMsg).toContain('Windows Hypervisor-platform');
    expect(virtMsg).toContain('Details:');
  });

  it('builds ordered GPU fallback launch profiles per platform and window mode', () => {
    const winHeadless = buildEmulatorLaunchProfiles('Kora_Phone', false, 'win32');
    expect(winHeadless.map((p) => p.name)).toEqual([
      'gpu-host',
      'gpu-swangle',
      'gpu-auto-no-vulkan',
      'gpu-lavapipe-cold',
      'gpu-guest-cold',
    ]);
    expect(winHeadless[0].args).toContain('-no-window');
    expect(winHeadless[0].args).toContain('-no-metrics');
    expect(winHeadless[0].args).toContain('-show-kernel');
    expect(winHeadless[0].args).toContain('-gpu');
    expect(winHeadless[0].args).toContain('host');
    expect(winHeadless[0].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winHeadless[0].args).toContain('-WiFiPacketStream');
    expect(winHeadless[0].adbAttachTimeoutMs).toBeLessThanOrEqual(55_000);
    expect(winHeadless[0].bootCompleteTimeoutMs).toBeGreaterThanOrEqual(150_000);

    expect(winHeadless[1].args).toContain('swangle');
    expect(winHeadless[1].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winHeadless[1].args).toContain('-WiFiPacketStream');

    expect(winHeadless[2].args).toContain('auto');
    expect(winHeadless[2].args).toContain('-no-snapshot-load');
    expect(winHeadless[2].args).toContain('-cores');
    expect(winHeadless[2].args).toContain('2');
    expect(winHeadless[2].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winHeadless[2].args).toContain('-WiFiPacketStream,-Vulkan');

    expect(winHeadless[3].args).toContain('lavapipe');
    expect(winHeadless[3].args).toContain('-no-snapshot-load');
    expect(winHeadless[3].args).toContain('-cores');
    expect(winHeadless[3].args).toContain('2');
    expect(winHeadless[3].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winHeadless[3].args).toContain('-WiFiPacketStream');

    expect(winHeadless[4].args).toContain('guest');
    expect(winHeadless[4].args).toContain('-no-snapshot-load');
    expect(winHeadless[4].args).toContain('-cores');
    expect(winHeadless[4].args).toContain('2');
    expect(winHeadless[4].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winHeadless[4].args).toContain('-WiFiPacketStream,-Vulkan');

    for (const p of winHeadless) {
      expect(p.args).not.toContain('-wipe-data');
    }

    const winWindowed = buildEmulatorLaunchProfiles('Kora_Phone', true, 'win32', {
      hasBootedOnce: true,
    });
    expect(winWindowed.map((p) => p.name)).toEqual([
      'gpu-auto',
      'gpu-swangle-cold',
      'gpu-lavapipe-cold',
    ]);
    expect(winWindowed[0].args).not.toContain('-no-window');
    expect(winWindowed[0].args).toContain('-no-metrics');
    expect(winWindowed[0].args).toContain('-show-kernel');
    expect(winWindowed[0].args).toContain('-WiFiPacketStream');
    expect(winWindowed[0].args).toContain('auto');
    expect(winWindowed[1].args).toContain('swangle');
    expect(winWindowed[1].args).toContain('-cores');
    expect(winWindowed[1].args).toContain('2');
    expect(winWindowed[2].args).toContain('lavapipe');
    expect(winWindowed[2].args.filter((a) => a === '-feature')).toHaveLength(1);
    expect(winWindowed[2].args).toContain('-WiFiPacketStream');
    for (const p of winWindowed) {
      expect(p.args).not.toContain('-wipe-data');
    }

    const linuxHeadless = buildEmulatorLaunchProfiles('Kora_Phone', false, 'linux');
    expect(linuxHeadless.map((p) => p.name)).toEqual([
      'gpu-auto',
      'gpu-swangle-cold',
      'gpu-lavapipe-cold',
    ]);
    expect(linuxHeadless[0].args).toContain('-no-window');
    expect(linuxHeadless[0].args).toContain('-show-kernel');
    expect(linuxHeadless[0].args).toContain('auto');
    for (const p of linuxHeadless) {
      expect(p.args).not.toContain('-wipe-data');
    }
  });

  it('adds -wipe-data and longer offline timeouts only on fallback profiles when AVD has never booted', () => {
    const neverBootedWin = buildEmulatorLaunchProfiles('Kora_Phone', false, 'win32', {
      hasBootedOnce: false,
    });
    expect(neverBootedWin[0].args).toContain('-no-snapshot-load');
    expect(neverBootedWin[0].args).not.toContain('-wipe-data');
    expect(neverBootedWin[1].args).toContain('-no-snapshot-load');
    expect(neverBootedWin[1].args).not.toContain('-wipe-data');

    for (const fallback of neverBootedWin.slice(2)) {
      expect(fallback.args).toContain('-wipe-data');
      expect(fallback.args).toContain('-cores');
      expect(fallback.args).toContain('2');
      expect(fallback.adbOnlineTimeoutMs).toBeGreaterThanOrEqual(120_000);
    }

    const avdDir = makeTempDir();
    fs.mkdirSync(path.join(avdDir, 'Kora_Phone.avd'), { recursive: true });
    expect(hasAvdBootedOnce(avdDir, 'Kora_Phone')).toBe(false);
    const markerPath = getAvdBootedOnceMarkerPath(avdDir, 'Kora_Phone');
    fs.writeFileSync(markerPath, '2026-12-18T00:00:00.000Z\n', 'utf8');
    expect(hasAvdBootedOnce(avdDir, 'Kora_Phone')).toBe(true);
  });

  it('does not misclassify passing disk space checks as disk-full errors', () => {
    const okBootLogs = [
      'INFO | Checking: hasSufficientDiskSpace',
      "INFO | Ok: Disk space requirements to run avd: 'Kora_Phone' are met",
      "ERROR | adb protocol fault (couldn't read status length)",
    ].join('\n');

    expect(isDiskSpaceBootError(okBootLogs)).toBe(false);
    const msg = formatEmulatorBootError(
      okBootLogs,
      null,
      'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\last-emulator-boot.log'
    );
    expect(msg).not.toContain('Onvoldoende vrije schijfruimte');
    expect(msg).toContain("ERROR | adb protocol fault (couldn't read status length)");
    expect(msg).toContain('Logbestand:');

    expect(
      isDiskSpaceBootError(
        'FATAL | Not enough space to create userdata partition. Available: 2076.00 MB, need 7372.80 MB'
      )
    ).toBe(true);
    expect(
      isDiskSpaceBootError("ERROR | Not enough disk space to run AVD 'Kora_Phone'. Exiting...")
    ).toBe(true);
    expect(isDiskSpaceBootError('FATAL | Write failed: no space left on device')).toBe(true);

    expect(isOutOfMemoryBootError('FATAL | out of memory allocating guest RAM')).toBe(true);
    expect(isOutOfMemoryBootError('ERROR | Failed to allocate memory: ERROR_NOT_ENOUGH_MEMORY')).toBe(true);
  });

  it('filters queryConfigs EGL spam across chunks while preserving head and tail kernel logs', () => {
    const capture = createEmulatorLogCapture(80, 90);
    capture.append('WHPX on Windows 10.0.26300 detected.\n');
    capture.append('INFO | queryConfigs: Host EGL ');
    capture.append('config 0000022ACEADE884 was not added\n');
    capture.append('INFO | queryConfigs: Host EGL config 0000022ACEADD384 was not added\n');
    capture.append('[ 0.123456] Linux version 6.1.23-android14\n');
    capture.append('mid-line-1-padding-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n');
    capture.append('mid-line-2-padding-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n');
    capture.append('[ 9.999999] init: critical service adbd crashed\n');

    const text = capture.getText();
    expect(text).toContain('WHPX on Windows 10.0.26300 detected.');
    expect(text).toContain('[... middle log truncated ...]');
    expect(text).toContain('[ 9.999999] init: critical service adbd crashed');
    expect(text).toContain('[... 2 queryConfigs lines omitted ...]');
    expect(text).not.toContain('Host EGL config');
  });

  it('formats actionable Dutch timeout diagnostics for each boot timeout stage', () => {
    const attachMsg = formatEmulatorTimeoutError({
      stage: 'adb_attach',
      attemptedProfiles: ['gpu-swangle', 'gpu-auto-no-vulkan'],
      adbState: 'geen apparaten',
      adbError: 'daemon not running; starting now at tcp:5037',
      lastOutput: 'ERROR | Could not open display',
      logFilePath: 'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\last-emulator-boot.log',
    });
    expect(attachMsg).toContain('de emulator meldde zich niet aan bij ADB');
    expect(attachMsg).toContain('Geprobeerd: gpu-swangle → gpu-auto-no-vulkan');
    expect(attachMsg).toContain('ADB: geen apparaten');
    expect(attachMsg).toContain('ADB-fout: daemon not running');
    expect(attachMsg).toContain('Log: ERROR | Could not open display');
    expect(attachMsg).toContain('Logbestand:');

    const offlineMsg = formatEmulatorTimeoutError({
      stage: 'adb_offline',
      attemptedProfiles: ['gpu-swangle'],
      adbState: 'emulator-5554:offline',
    });
    expect(offlineMsg).toContain('de emulator bleef offline in ADB');
    expect(offlineMsg).toContain('ADB: emulator-5554:offline');

    const bootMsg = formatEmulatorTimeoutError({
      stage: 'boot_completed',
      attemptedProfiles: ['gpu-swangle', 'gpu-auto-no-vulkan', 'gpu-lavapipe-cold'],
      adbState: 'emulator-5554:device',
    });
    expect(bootMsg).toContain('Android rondde het opstarten niet op tijd af');
  });

  it('strips benign Android 14 boot lines, queryConfigs, and netsim noise while surfacing real errors', () => {
    const rawLogs = [
      'INFO | Android emulator version 37.3.10.0',
      '##############################################################################',
      '## Please use the \'-no-metrics\' flag to turn off anonymized usage data    ##',
      '## Please see \'-help-metrics-collection\' or \'-metrics-to-file\' for details. ##',
      '##############################################################################',
      'INFO | queryConfigs: Host EGL config 0000022ACEADE884 was not added',
      'INFO | Checking: hasSufficientDiskSpace',
      "INFO | Ok: Disk space requirements to run avd: 'Kora_Phone' are met",
      '[ 13.536906] servicemanager: Could not find android.hardware.graphics.allocator.IAllocator/default in the VINTF manifest.',
      "[ 13.570561] init: Could not open file '/d/mmc0/mmc0:0001/ext_csd': Failed to open file '/d/mmc0/mmc0:0001/ext_csd': No such file or directory",
      "[ 13.682351] servicemanager: Could not find android.hardware.net.nlinterceptor.IInterceptor/default in the VINTF manifest.",
      'ERROR | Failed to initialize Vulkan swapchain',
    ].join('\n');

    const detail = extractEmulatorErrorDetail(rawLogs);
    expect(detail).toContain('ERROR | Failed to initialize Vulkan swapchain');
    expect(detail).not.toContain('no-metrics');
    expect(detail).not.toContain('######');
    expect(detail).not.toContain('queryConfigs');
    expect(detail).not.toContain('IAllocator');
    expect(detail).not.toContain('ext_csd');
    expect(detail).not.toContain('hasSufficientDiskSpace');

    const kernelLogs = [
      'INFO | queryConfigs: Host EGL config 0000022ACEADB534 was not added',
      'netsim I 12-18 09:00:37.936 netsimd.rs:537 - Args {',
      '    fd_startup_str: None,',
      '    host_dns: Some(',
      '        "9.9.9.9",',
      '    ),',
      '    wifi: WifiConfig {',
      '        wifi_mode: None,',
      '    },',
      '}',
      '[ 1.234567] Bad FPU state detected at restore_fpregs_from_fpstate+0x5d/0xc0',
      '[ 2.345678] fs_mgr: Failed to mount /data',
      '[ 3.456789] Kernel panic - not syncing: Attempted to kill init!',
    ].join('\n');

    const kernelDetail = extractEmulatorErrorDetail(kernelLogs);
    expect(kernelDetail).toContain('Bad FPU state');
    expect(kernelDetail).toContain('fs_mgr');
    expect(kernelDetail).toContain('Kernel panic');
    expect(kernelDetail).not.toContain('wifi_mode');
    expect(kernelDetail).not.toContain('netsimd.rs');
  });

  it('resolves emulator spawn cwd to the directory containing emulator.exe', () => {
    expect(
      resolveEmulatorSpawnCwd(
        'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\sdk\\emulator\\emulator.exe'
      )
    ).toBe('C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\sdk\\emulator');
  });

  it('deduplicates mixed-case Path/PATH and strips Electron install dir on win32', () => {
    const koraAppDir = 'C:\\Users\\joepd\\AppData\\Local\\Programs\\Kora';
    const sdkEmulatorDir =
      'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\sdk\\emulator';
    const sdkPlatformToolsDir =
      'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\sdk\\platform-tools';

    const rawEnv: NodeJS.ProcessEnv = {
      ANDROID_HOME: 'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\sdk',
      Path: `${koraAppDir}\\;C:\\WINDOWS\\system32;c:\\users\\joepd\\appdata\\local\\programs\\kora`,
      PATH: `${sdkPlatformToolsDir};${sdkEmulatorDir};${koraAppDir}`,
    };

    const sanitized = sanitizeEmulatorEnv(rawEnv, {
      platform: 'win32',
      execPath: `${koraAppDir}\\Kora.exe`,
      currentCwd: koraAppDir,
      isElectron: true,
    });

    const pathKeys = Object.keys(sanitized).filter((k) => k.toLowerCase() === 'path');
    expect(pathKeys).toEqual(['PATH']);
    expect(sanitized.PATH).toBe(
      `${sdkPlatformToolsDir};${sdkEmulatorDir};C:\\WINDOWS\\system32`
    );

    // Also verify buildCleanPathValue preserves order and deduplicates case-insensitively on win32
    const cleaned = buildCleanPathValue(
      [sdkPlatformToolsDir, sdkEmulatorDir],
      `${sdkEmulatorDir};${koraAppDir}\\;C:\\WINDOWS\\System32;c:\\windows\\system32`,
      {
        platform: 'win32',
        excludeDirs: [koraAppDir],
        pathSep: ';',
      }
    );
    expect(cleaned).toBe(`${sdkPlatformToolsDir};${sdkEmulatorDir};C:\\WINDOWS\\System32`);

    const provisioner = new AndroidProvisioner(makeTempDir());
    const sdkEnv = provisioner.buildSdkEnv(null);
    const sdkPathKeys = Object.keys(sdkEnv).filter((k) => k.toLowerCase() === 'path');
    expect(sdkPathKeys).toEqual(['PATH']);
  });
});




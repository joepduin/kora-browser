import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AndroidDriver } from '../src/main/android/AndroidDriver';
import {
  buildEmulatorLaunchProfiles,
  extractEmulatorErrorDetail,
  formatEmulatorBootError,
  formatEmulatorTimeoutError,
  isVirtualizationBootError,
  parseAccelCheckOutput,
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
      'gpu-software',
      'gpu-swiftshader-cold',
      'gpu-auto-cold',
    ]);
    expect(winHeadless[0].args).toContain('-no-window');
    expect(winHeadless[0].args).toContain('-no-metrics');
    expect(winHeadless[0].args).toContain('-gpu');
    expect(winHeadless[0].args).toContain('software');
    expect(winHeadless[0].adbAttachTimeoutMs).toBeLessThanOrEqual(55_000);
    expect(winHeadless[0].bootCompleteTimeoutMs).toBeGreaterThanOrEqual(150_000);
    expect(winHeadless[1].args).toContain('swiftshader');
    expect(winHeadless[1].args).toContain('-no-snapshot-load');
    expect(winHeadless[1].args).toContain('-feature');
    expect(winHeadless[1].args).toContain('-Vulkan');
    expect(winHeadless[2].args).toContain('auto');
    expect(winHeadless[2].args).toContain('-no-snapshot-load');

    const winWindowed = buildEmulatorLaunchProfiles('Kora_Phone', true, 'win32');
    expect(winWindowed.map((p) => p.name)).toEqual([
      'gpu-auto',
      'gpu-software-cold',
      'gpu-swiftshader-cold',
    ]);
    expect(winWindowed[0].args).not.toContain('-no-window');
    expect(winWindowed[0].args).toContain('-no-metrics');
    expect(winWindowed[0].args).toContain('auto');

    const linuxHeadless = buildEmulatorLaunchProfiles('Kora_Phone', false, 'linux');
    expect(linuxHeadless.map((p) => p.name)).toEqual([
      'gpu-auto',
      'gpu-software-cold',
      'gpu-swiftshader-cold',
    ]);
    expect(linuxHeadless[0].args).toContain('-no-window');
    expect(linuxHeadless[0].args).toContain('auto');
  });

  it('formats actionable Dutch timeout diagnostics for each boot timeout stage', () => {
    const attachMsg = formatEmulatorTimeoutError({
      stage: 'adb_attach',
      attemptedProfiles: ['gpu-software', 'gpu-swiftshader-cold'],
      adbState: 'geen apparaten',
      adbError: 'daemon not running; starting now at tcp:5037',
      lastOutput: 'ERROR | Could not open display',
      logFilePath: 'C:\\Users\\joepd\\AppData\\Roaming\\Kora\\kora-data\\android\\last-emulator-boot.log',
    });
    expect(attachMsg).toContain('de emulator meldde zich niet aan bij ADB');
    expect(attachMsg).toContain('Geprobeerd: gpu-software → gpu-swiftshader-cold');
    expect(attachMsg).toContain('ADB: geen apparaten');
    expect(attachMsg).toContain('ADB-fout: daemon not running');
    expect(attachMsg).toContain('Log: ERROR | Could not open display');
    expect(attachMsg).toContain('Logbestand:');

    const offlineMsg = formatEmulatorTimeoutError({
      stage: 'adb_offline',
      attemptedProfiles: ['gpu-software'],
      adbState: 'emulator-5554:offline',
    });
    expect(offlineMsg).toContain('de emulator bleef offline in ADB');
    expect(offlineMsg).toContain('ADB: emulator-5554:offline');

    const bootMsg = formatEmulatorTimeoutError({
      stage: 'boot_completed',
      attemptedProfiles: ['gpu-software', 'gpu-swiftshader-cold', 'gpu-auto-cold'],
      adbState: 'emulator-5554:device',
    });
    expect(bootMsg).toContain('Android rondde het opstarten niet op tijd af');
  });

  it('strips metrics collection warning banners while preserving real emulator log lines', () => {
    const rawLogs = [
      'INFO | Android emulator version 37.3.10.0',
      '##############################################################################',
      '## Please use the \'-no-metrics\' flag to turn off anonymized usage data    ##',
      '## Please see \'-help-metrics-collection\' or \'-metrics-to-file\' for details. ##',
      '##############################################################################',
      'ERROR | Failed to initialize Vulkan swapchain',
    ].join('\n');

    const detail = extractEmulatorErrorDetail(rawLogs);
    expect(detail).toContain('ERROR | Failed to initialize Vulkan swapchain');
    expect(detail).not.toContain('no-metrics');
    expect(detail).not.toContain('######');
  });
});


import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AndroidDriver } from '../src/main/android/AndroidDriver';
import { SharedAndroidManager } from '../src/main/android/SharedAndroidManager';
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
    async ensureConnectivityAndAwake() {
      return {
        wifiConnected: true,
        internetConnected: true,
        wifiSsid: 'KoraCorpWiFi',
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

  it('exposes Wi-Fi/internet connectivity status, ensures Wi-Fi reconnect, and supports touchLease', async () => {
    const dir = makeTempDir();
    const manager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver: makeStubDriver(),
    });

    const initial = manager.getStatus();
    expect(initial.wifiConnected).toBe(true);
    expect(initial.internetConnected).toBe(true);
    expect(initial.wifiSsid).toBe('AndroidWifi');

    const refreshed = await manager.ensureWifi();
    expect(refreshed.wifiConnected).toBe(true);
    expect(refreshed.internetConnected).toBe(true);
    expect(refreshed.wifiSsid).toBe('KoraCorpWiFi');

    await manager.acquireLease('agent-1', 'Agent 1', 'Langlopende taak');
    manager.touchLease('agent-1');
    expect(manager.getStatus().leaseOwnerAgentId).toBe('agent-1');
    manager.releaseLease('agent-1');

    manager.destroy();
  });
});

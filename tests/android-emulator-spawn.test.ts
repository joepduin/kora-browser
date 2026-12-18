import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileCalls: Array<{
  exe: string;
  args: string[];
  options?: { cwd?: string; env?: NodeJS.ProcessEnv };
}> = [];
const spawnCalls: Array<{
  exe: string;
  args: string[];
  options?: { cwd?: string; env?: NodeJS.ProcessEnv };
}> = [];

vi.mock('node:child_process', () => {
  return {
    execFile(
      exe: string,
      args: string[],
      options: { cwd?: string; env?: NodeJS.ProcessEnv } | ((...cbArgs: unknown[]) => void),
      cb?: (err: Error | null, stdout: string, stderr: string) => void
    ) {
      const callback = typeof options === 'function' ? options : cb;
      const resolvedOptions = typeof options === 'function' ? undefined : options;
      execFileCalls.push({ exe, args, options: resolvedOptions });

      if (args.includes('-accel-check')) {
        callback?.(null, 'accel:\n0\nWHPX(10.0.26300) is installed and usable.\naccel', '');
        return;
      }
      if (args[0] === 'devices') {
        callback?.(null, 'List of devices attached\n', '');
        return;
      }
      callback?.(null, '', '');
    },
    spawn(
      exe: string,
      args: string[],
      options?: { cwd?: string; env?: NodeJS.ProcessEnv }
    ) {
      spawnCalls.push({ exe, args, options });
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
        kill: () => void;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => undefined;

      queueMicrotask(() => {
        child.stderr.emit('data', Buffer.from('ERROR | simulated early exit'));
        child.exitCode = 1;
        child.emit('exit', 1, null);
      });
      return child;
    },
  };
});

import { SharedAndroidManager } from '../src/main/android/SharedAndroidManager';

const tempDirs: string[] = [];

function makeInstalledFakeAndroidDataDir(): { dataDir: string; emulatorPath: string } {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-spawn-test-'));
  tempDirs.push(dataDir);

  const isWin = process.platform === 'win32';
  const sdkDir = path.join(dataDir, 'android', 'sdk');
  const avdDir = path.join(dataDir, 'android', 'avd');
  const adbPath = path.join(sdkDir, 'platform-tools', isWin ? 'adb.exe' : 'adb');
  const emulatorPath = path.join(sdkDir, 'emulator', isWin ? 'emulator.exe' : 'emulator');
  const sysImgDir = path.join(
    sdkDir,
    'system-images',
    'android-34',
    'google_apis_playstore',
    process.platform === 'darwin' && process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64'
  );
  const avdFolder = path.join(avdDir, 'Kora_Phone.avd');
  const avdIni = path.join(avdDir, 'Kora_Phone.ini');

  fs.mkdirSync(path.dirname(adbPath), { recursive: true });
  fs.mkdirSync(path.dirname(emulatorPath), { recursive: true });
  fs.mkdirSync(sysImgDir, { recursive: true });
  fs.mkdirSync(avdFolder, { recursive: true });
  fs.writeFileSync(adbPath, '', 'utf8');
  fs.writeFileSync(emulatorPath, '', 'utf8');
  fs.writeFileSync(avdIni, 'avd.ini.encoding=UTF-8\n', 'utf8');

  return { dataDir, emulatorPath };
}

afterEach(() => {
  execFileCalls.length = 0;
  spawnCalls.length = 0;
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('SharedAndroidManager emulator spawn cwd', () => {
  it('spawns emulator and -accel-check with cwd set to the emulator directory', async () => {
    const { dataDir, emulatorPath } = makeInstalledFakeAndroidDataDir();
    const expectedCwd = path.dirname(emulatorPath);
    const manager = new SharedAndroidManager({ dataDir });

    await expect(manager.startPhone()).rejects.toThrow(/simulated early exit/i);

    const accelCall = execFileCalls.find(
      (c) => c.exe === emulatorPath && c.args.includes('-accel-check')
    );
    expect(accelCall?.options?.cwd).toBe(expectedCwd);

    expect(spawnCalls.length).toBeGreaterThan(0);
    for (const call of spawnCalls) {
      expect(call.exe).toBe(emulatorPath);
      expect(call.options?.cwd).toBe(expectedCwd);
      const pathKeys = Object.keys(call.options?.env ?? {}).filter(
        (k) => k.toLowerCase() === 'path'
      );
      expect(pathKeys).toEqual(['PATH']);
    }

    const logContent = fs.readFileSync(
      path.join(dataDir, 'android', 'last-emulator-boot.log'),
      'utf8'
    );
    expect(logContent).toContain(`CWD: ${expectedCwd}`);

    manager.destroy();
  });
});

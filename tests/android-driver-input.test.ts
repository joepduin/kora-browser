import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const writtenShellCommands: string[] = [];
const execFileCalls: Array<{ exe: string; args: string[] }> = [];

vi.mock('node:child_process', () => {
  return {
    execFile(
      exe: string,
      args: string[],
      _options: unknown,
      cb?: (err: Error | null, stdout: string, stderr: string) => void
    ) {
      execFileCalls.push({ exe, args });
      const callback = typeof _options === 'function' ? (_options as typeof cb) : cb;
      callback?.(null, '', '');
    },
    spawn() {
      const proc = new EventEmitter() as EventEmitter & {
        stdin: { writable: boolean; write: (chunk: string) => boolean };
        stdout: EventEmitter;
        stderr: EventEmitter;
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
        killed: boolean;
        kill: () => void;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.exitCode = null;
      proc.signalCode = null;
      proc.killed = false;
      proc.kill = () => {
        proc.killed = true;
        proc.exitCode = 0;
      };
      proc.stdin = {
        writable: true,
        write(chunk: string) {
          writtenShellCommands.push(chunk.trim());
          const markerMatch = chunk.match(/echo (__KORA_SH_\d+__)\$\?/);
          if (markerMatch) {
            queueMicrotask(() => {
              proc.stdout.emit('data', Buffer.from(`${markerMatch[1]}0\n`));
            });
          }
          return true;
        },
      };
      return proc;
    },
  };
});

import {
  AndroidDriver,
  DEFAULT_ANDROID_LOCATION,
  formatEmulatorGeoFixCommand,
  parseEmulatorConsolePort,
  resolveAndroidKeyCommand,
} from '../src/main/android/AndroidDriver';

afterEach(() => {
  writtenShellCommands.length = 0;
  execFileCalls.length = 0;
});

describe('AndroidDriver fast input & key helpers', () => {
  it('parses emulator console port only from emulator-<port> serials', () => {
    expect(parseEmulatorConsolePort('emulator-5554')).toBe(5554);
    expect(parseEmulatorConsolePort('emulator-5556')).toBe(5556);
    expect(parseEmulatorConsolePort('192.168.1.50:5555')).toBeNull();
    expect(parseEmulatorConsolePort('usb-device-1')).toBeNull();
    expect(parseEmulatorConsolePort('')).toBeNull();
  });

  it('maps shortcut combos and navigation keys accurately', () => {
    expect(resolveAndroidKeyCommand('SELECT_ALL')).toEqual({
      kind: 'keycombination',
      codes: [113, 29],
    });
    expect(resolveAndroidKeyCommand('copy')).toEqual({
      kind: 'keycombination',
      codes: [113, 31],
    });
    expect(resolveAndroidKeyCommand('paste')).toEqual({
      kind: 'keycombination',
      codes: [113, 50],
    });
    expect(resolveAndroidKeyCommand('cut')).toEqual({
      kind: 'keycombination',
      codes: [113, 52],
    });
    expect(resolveAndroidKeyCommand('MOVE_HOME')).toEqual({
      kind: 'keyevent',
      keycode: 'KEYCODE_MOVE_HOME',
    });
    expect(resolveAndroidKeyCommand('MOVE_END')).toEqual({
      kind: 'keyevent',
      keycode: 'KEYCODE_MOVE_END',
    });
    expect(resolveAndroidKeyCommand('backspace')).toEqual({
      kind: 'keyevent',
      keycode: 'KEYCODE_DEL',
    });
    expect(resolveAndroidKeyCommand('enter')).toEqual({
      kind: 'keyevent',
      keycode: 'KEYCODE_ENTER',
    });
  });

  it('handles spaces, leading dashes, clear, and pressEnter safely in typeText via persistent shell', async () => {
    const driver = new AndroidDriver({ adbPath: 'adb', serial: 'emulator-5554' });

    await driver.typeText(' ');
    await driver.typeText('-42', { clear: true, pressEnter: true });

    expect(writtenShellCommands.some((c) => c.includes('cmd input keyevent KEYCODE_SPACE'))).toBe(
      true
    );
    expect(
      writtenShellCommands.some((c) =>
        c.includes(
          'cmd input keyevent KEYCODE_MOVE_END; cmd input keycombination 113 29; cmd input keyevent KEYCODE_DEL KEYCODE_DEL'
        )
      )
    ).toBe(true);
    expect(
      writtenShellCommands.some((c) =>
        c.includes('cmd input keyevent KEYCODE_MINUS; cmd input text 42')
      )
    ).toBe(true);
    expect(writtenShellCommands.some((c) => c.includes('cmd input keyevent KEYCODE_ENTER'))).toBe(
      true
    );

    driver.dispose();
  });

  it('defaults GPS location to Aan de Kromme Sloot 50, Uitgeest and formats geo fix with longitude first', async () => {
    expect(DEFAULT_ANDROID_LOCATION.label).toBe('Aan de Kromme Sloot 50, 1911 LT Uitgeest');
    expect(DEFAULT_ANDROID_LOCATION.latitude).toBe(52.512812);
    expect(DEFAULT_ANDROID_LOCATION.longitude).toBe(4.705896);

    expect(formatEmulatorGeoFixCommand(52.512812, 4.705896, 1, 12)).toBe(
      'geo fix 4.705896 52.512812 1 12'
    );

    // Use unused port 59999 so TCP console falls back cleanly to adb emu geo fix
    const driver = new AndroidDriver({ adbPath: 'adb', serial: 'emulator-59999' });
    const ok = await driver.setGeoLocation();
    expect(ok).toBe(true);
    expect(
      execFileCalls.some(
        (c) =>
          c.args.join(' ') === '-s emulator-59999 emu geo fix 4.705896 52.512812 1 12'
      )
    ).toBe(true);

    await driver.grantLocationPermissions('com.iproyal.android');
    const grantCall = execFileCalls.find((c) => c.args.includes('shell'));
    expect(grantCall?.args.join(' ')).toContain(
      'pm grant com.iproyal.android android.permission.ACCESS_FINE_LOCATION'
    );
    expect(grantCall?.args.join(' ')).toContain(
      'pm grant com.iproyal.android android.permission.ACCESS_COARSE_LOCATION'
    );

    driver.dispose();
  });

  it('executes multi-step scrolls in a single scroll(direction, fraction, steps) call', async () => {
    const driver = new AndroidDriver({ adbPath: 'adb', serial: 'emulator-5554' });
    await driver.scroll('down', 0.68, 2);
    const swipeCmds = writtenShellCommands.filter((c) => c.includes('cmd input swipe '));
    expect(swipeCmds).toHaveLength(2);
    driver.dispose();
  });
});

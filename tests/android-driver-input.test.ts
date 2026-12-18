import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const writtenShellCommands: string[] = [];

vi.mock('node:child_process', () => {
  return {
    execFile(
      _exe: string,
      _args: string[],
      _options: unknown,
      cb?: (err: Error | null, stdout: string, stderr: string) => void
    ) {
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
  parseEmulatorConsolePort,
  resolveAndroidKeyCommand,
} from '../src/main/android/AndroidDriver';

afterEach(() => {
  writtenShellCommands.length = 0;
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
          'cmd input keyevent KEYCODE_MOVE_END; cmd input keycombination 113 29; cmd input keyevent KEYCODE_DEL'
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
});

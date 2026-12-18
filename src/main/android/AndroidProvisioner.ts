import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AndroidSetupStage } from '../../shared/types';

export const SHARED_AVD_NAME = 'Kora_Phone';
export const ANDROID_API_LEVEL = 34;

export interface AndroidInstallPaths {
  rootDir: string;
  sdkDir: string;
  jreDir: string;
  avdDir: string;
  tmpDir: string;
  avdName: string;
  abi: string;
  systemImagePackage: string;
  adbPath: string | null;
  emulatorPath: string | null;
  sdkManagerPath: string | null;
  avdManagerPath: string | null;
  javaHome: string | null;
  installed: boolean;
}

const FALLBACK_CMDLINE_TOOLS: Record<'win32' | 'darwin' | 'linux', string> = {
  win32: 'https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip',
  darwin: 'https://dl.google.com/android/repository/commandlinetools-mac-15859902_latest.zip',
  linux: 'https://dl.google.com/android/repository/commandlinetools-linux-15859902_latest.zip',
};

export function resolveAndroidAbi(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  if (platform === 'darwin' && arch === 'arm64') {
    return 'arm64-v8a';
  }
  return 'x86_64';
}

export function getTemurinJreUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const osName =
    platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux';
  const archName = arch === 'arm64' ? 'aarch64' : 'x64';
  return `https://api.adoptium.net/v3/binary/latest/17/ga/${osName}/${archName}/jre/hotspot/normal/eclipse`;
}

export function parseRepositoryCmdlineToolsUrl(
  xml: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const hostOs =
    platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macosx' : 'linux';
  const pkgMatch = xml.match(
    /<remotePackage[^>]*path=["']cmdline-tools;latest["'][^>]*>([\s\S]*?)<\/remotePackage>/i
  );
  const block = pkgMatch ? pkgMatch[1] : xml;

  const archiveRe = /<archive>([\s\S]*?)<\/archive>/gi;
  let archiveMatch: RegExpExecArray | null;
  while ((archiveMatch = archiveRe.exec(block)) !== null) {
    const archiveXml = archiveMatch[1];
    const osMatch = archiveXml.match(/<host-os>([^<]+)<\/host-os>/i);
    if (osMatch && osMatch[1].trim().toLowerCase() !== hostOs) continue;
    const urlMatch = archiveXml.match(/<url>([^<]+)<\/url>/i);
    if (urlMatch?.[1]) {
      const raw = urlMatch[1].trim();
      return raw.startsWith('http')
        ? raw
        : `https://dl.google.com/android/repository/${raw}`;
    }
  }

  const filePrefix =
    platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : 'linux';
  const fallbackMatch = xml.match(
    new RegExp(`commandlinetools-${filePrefix}-\\d+_latest\\.zip`, 'i')
  );
  if (fallbackMatch?.[0]) {
    return `https://dl.google.com/android/repository/${fallbackMatch[0]}`;
  }
  return null;
}

export function patchAvdConfigIni(
  existing: string,
  opts: { abi: string; apiLevel?: number }
): string {
  const api = opts.apiLevel ?? ANDROID_API_LEVEL;
  const overrides: Record<string, string> = {
    'PlayStore.enabled': 'true',
    'abi.type': opts.abi,
    'hw.cpu.arch': opts.abi === 'arm64-v8a' ? 'arm64' : 'x86_64',
    'hw.cpu.ncore': '4',
    'hw.keyboard': 'yes',
    'hw.ramSize': '4096',
    'vm.heapSize': '512',
    'disk.dataPartition.size': '8192M',
    'hw.gpu.enabled': 'yes',
    'hw.gpu.mode': 'auto',
    'hw.lcd.width': '1080',
    'hw.lcd.height': '2400',
    'hw.lcd.density': '420',
    'hw.camera.back': 'emulated',
    'hw.camera.front': 'emulated',
    'fastboot.forceColdBoot': 'no',
    'image.sysdir.1': `system-images/android-${api}/google_apis_playstore/${opts.abi}/`,
  };

  const lines = existing
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  const seenKeys = new Set<string>();
  const updatedLines = lines.map((line) => {
    const eq = line.indexOf('=');
    if (eq === -1) return line;
    const key = line.slice(0, eq).trim();
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      seenKeys.add(key);
      return `${key}=${overrides[key]}`;
    }
    return line;
  });

  for (const [key, val] of Object.entries(overrides)) {
    if (!seenKeys.has(key)) {
      updatedLines.push(`${key}=${val}`);
    }
  }

  return `${updatedLines.join('\n')}\n`;
}

function findFirstExisting(paths: string[]): string | null {
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function findJavaHomeRecursive(rootDir: string): string | null {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const direct = findFirstExisting([
    path.join(rootDir, 'bin', exe),
    path.join(rootDir, 'Contents', 'Home', 'bin', exe),
  ]);
  if (direct) {
    return path.dirname(path.dirname(direct));
  }
  if (!fs.existsSync(rootDir)) return null;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(rootDir, entry.name);
    const hit = findFirstExisting([
      path.join(candidate, 'bin', exe),
      path.join(candidate, 'Contents', 'Home', 'bin', exe),
    ]);
    if (hit) {
      return path.dirname(path.dirname(hit));
    }
  }
  return null;
}

function execFileAsync(
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        windowsHide: true,
        timeout: opts?.timeoutMs ?? 20_000,
        maxBuffer: 1024 * 1024 * 4,
        env: opts?.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

function parseJavaMajorVersion(versionOutput: string): number {
  const m = versionOutput.match(/version\s+"(\d+)(?:\.(\d+))?/i);
  if (!m) return 0;
  const first = Number.parseInt(m[1], 10);
  if (first === 1 && m[2]) {
    return Number.parseInt(m[2], 10);
  }
  return first;
}

async function detectSystemJavaHome(): Promise<string | null> {
  const envHome = process.env.JAVA_HOME;
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  if (envHome && fs.existsSync(path.join(envHome, 'bin', exe))) {
    try {
      const { stdout, stderr } = await execFileAsync(
        path.join(envHome, 'bin', exe),
        ['-version'],
        { timeoutMs: 5000 }
      );
      if (parseJavaMajorVersion(`${stdout}\n${stderr}`) >= 17) {
        return envHome;
      }
    } catch {
      // fall through
    }
  }

  try {
    const { stdout, stderr } = await execFileAsync('java', ['-version'], {
      timeoutMs: 5000,
    });
    if (parseJavaMajorVersion(`${stdout}\n${stderr}`) >= 17) {
      if (envHome) return envHome;
      // Resolve actual JAVA_HOME if on PATH
      const whichCmd = process.platform === 'win32' ? 'where' : 'which';
      try {
        const res = await execFileAsync(whichCmd, ['java'], { timeoutMs: 4000 });
        const firstLine = res.stdout.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
        if (firstLine) {
          const resolved = fs.realpathSync(firstLine);
          return path.dirname(path.dirname(resolved));
        }
      } catch {
        // system java usable on PATH even without JAVA_HOME
      }
    }
  } catch {
    // system java missing or < 17
  }
  return null;
}

function normalizeWinDirForCompare(dir: string): string {
  const unquoted = dir.trim().replace(/^"+|"+$/g, '').trim();
  if (!unquoted) return '';
  const slashed = unquoted.replace(/\//g, '\\');
  // Preserve drive root like "c:\" while stripping trailing backslashes from folder paths.
  const stripped = /^[A-Za-z]:\\+$/.test(slashed)
    ? `${slashed.slice(0, 2)}\\`
    : slashed.replace(/\\+$/, '');
  return stripped.toLowerCase();
}

export function stripPathKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'path') continue;
    copy[key] = value;
  }
  return copy;
}

export function getInheritedPathValue(env: NodeJS.ProcessEnv, pathSep = path.delimiter): string {
  const chunks: string[] = [];
  if (typeof env.PATH === 'string' && env.PATH.length > 0) {
    chunks.push(env.PATH);
  }
  for (const [key, value] of Object.entries(env)) {
    if (key !== 'PATH' && key.toLowerCase() === 'path' && typeof value === 'string' && value.length > 0) {
      chunks.push(value);
    }
  }
  return chunks.join(pathSep);
}

export function buildCleanPathValue(
  extraEntries: string[],
  rawPath: string | undefined,
  opts?: {
    platform?: NodeJS.Platform;
    excludeDirs?: string[];
    pathSep?: string;
  }
): string {
  const platform = opts?.platform ?? process.platform;
  const pathSep = opts?.pathSep ?? (platform === 'win32' ? ';' : ':');
  const excludedWin = new Set(
    platform === 'win32'
      ? (opts?.excludeDirs ?? []).map(normalizeWinDirForCompare).filter(Boolean)
      : []
  );
  const excludedPosix = new Set(
    platform !== 'win32'
      ? (opts?.excludeDirs ?? []).map((d) => d.trim().replace(/\/+$/, '') || '/').filter(Boolean)
      : []
  );

  const seen = new Set<string>();
  const result: string[] = [];
  const rawEntries = rawPath ? rawPath.split(pathSep) : [];
  for (const rawEntry of [...extraEntries, ...rawEntries]) {
    const trimmed = rawEntry.trim();
    if (!trimmed) continue;
    if (platform === 'win32') {
      const norm = normalizeWinDirForCompare(trimmed);
      if (!norm || excludedWin.has(norm) || seen.has(norm)) continue;
      seen.add(norm);
    } else {
      const norm = trimmed.replace(/\/+$/, '') || '/';
      if (excludedPosix.has(norm) || seen.has(norm)) continue;
      seen.add(norm);
    }
    result.push(trimmed);
  }
  return result.join(pathSep);
}

export class AndroidProvisioner {
  readonly rootDir: string;
  readonly sdkDir: string;
  readonly jreDir: string;
  readonly avdDir: string;
  readonly tmpDir: string;
  readonly abi: string;
  readonly systemImagePackage: string;

  constructor(dataDir: string) {
    this.rootDir = path.join(dataDir, 'android');
    this.sdkDir = path.join(this.rootDir, 'sdk');
    this.jreDir = path.join(this.rootDir, 'jre');
    this.avdDir = path.join(this.rootDir, 'avd');
    this.tmpDir = path.join(this.rootDir, 'tmp');
    this.abi = resolveAndroidAbi();
    this.systemImagePackage = `system-images;android-${ANDROID_API_LEVEL};google_apis_playstore;${this.abi}`;
  }

  inspectInstallation(): AndroidInstallPaths {
    const isWin = process.platform === 'win32';
    const adbName = isWin ? 'adb.exe' : 'adb';
    const emuName = isWin ? 'emulator.exe' : 'emulator';
    const mgrName = isWin ? 'sdkmanager.bat' : 'sdkmanager';
    const avdMgrName = isWin ? 'avdmanager.bat' : 'avdmanager';

    const adbPath = findFirstExisting([
      path.join(this.sdkDir, 'platform-tools', adbName),
    ]);
    const emulatorPath = findFirstExisting([
      path.join(this.sdkDir, 'emulator', emuName),
    ]);
    const sdkManagerPath = findFirstExisting([
      path.join(this.sdkDir, 'cmdline-tools', 'latest', 'bin', mgrName),
    ]);
    const avdManagerPath = findFirstExisting([
      path.join(this.sdkDir, 'cmdline-tools', 'latest', 'bin', avdMgrName),
    ]);
    const javaHome = findJavaHomeRecursive(this.jreDir);
    const avdIniPath = path.join(this.avdDir, `${SHARED_AVD_NAME}.ini`);
    const avdFolderPath = path.join(this.avdDir, `${SHARED_AVD_NAME}.avd`);
    const systemImageDir = path.join(
      this.sdkDir,
      'system-images',
      `android-${ANDROID_API_LEVEL}`,
      'google_apis_playstore',
      this.abi
    );

    const installed = Boolean(
      adbPath &&
        emulatorPath &&
        fs.existsSync(avdIniPath) &&
        fs.existsSync(avdFolderPath) &&
        fs.existsSync(systemImageDir)
    );

    return {
      rootDir: this.rootDir,
      sdkDir: this.sdkDir,
      jreDir: this.jreDir,
      avdDir: this.avdDir,
      tmpDir: this.tmpDir,
      avdName: SHARED_AVD_NAME,
      abi: this.abi,
      systemImagePackage: this.systemImagePackage,
      adbPath,
      emulatorPath,
      sdkManagerPath,
      avdManagerPath,
      javaHome,
      installed,
    };
  }

  buildSdkEnv(javaHome?: string | null): NodeJS.ProcessEnv {
    const platform = process.platform;
    const pathSep = path.delimiter;
    const extraEntries = [
      javaHome ? path.join(javaHome, 'bin') : '',
      path.join(this.sdkDir, 'cmdline-tools', 'latest', 'bin'),
      path.join(this.sdkDir, 'platform-tools'),
      path.join(this.sdkDir, 'emulator'),
    ].filter(Boolean);

    const excludeDirs =
      platform === 'win32' && Boolean(process.versions.electron)
        ? [path.dirname(process.execPath)]
        : [];
    const inheritedPath = getInheritedPathValue(process.env, pathSep);

    return {
      ...stripPathKeys(process.env),
      ...(javaHome ? { JAVA_HOME: javaHome } : {}),
      ANDROID_HOME: this.sdkDir,
      ANDROID_SDK_ROOT: this.sdkDir,
      ANDROID_AVD_HOME: this.avdDir,
      PATH: buildCleanPathValue(extraEntries, inheritedPath, {
        platform,
        excludeDirs,
        pathSep,
      }),
    };
  }

  private async downloadFile(
    url: string,
    destPath: string,
    onPercent?: (pct: number) => void
  ): Promise<void> {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) {
      throw new Error(`Download mislukt (${res.status}) voor ${url}`);
    }
    const total = Number(res.headers.get('content-length') || 0);
    let received = 0;
    const webStream = res.body;
    const nodeStream = Readable.fromWeb(
      webStream as unknown as import('node:stream/web').ReadableStream<Uint8Array>
    );
    nodeStream.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (total > 0 && onPercent) {
        onPercent(Math.min(100, Math.round((received / total) * 100)));
      }
    });
    const fileStream = fs.createWriteStream(destPath);
    await pipeline(nodeStream, fileStream);
  }

  private async extractArchive(archivePath: string, destDir: string): Promise<void> {
    fs.mkdirSync(destDir, { recursive: true });
    const lower = archivePath.toLowerCase();
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
      await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], {
        timeoutMs: 180_000,
      });
      return;
    }

    if (process.platform === 'win32') {
      try {
        await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], {
          timeoutMs: 180_000,
        });
        return;
      } catch {
        const quotedSrc = `'${archivePath.replace(/'/g, "''")}'`;
        const quotedDst = `'${destDir.replace(/'/g, "''")}'`;
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-Command',
            `Expand-Archive -LiteralPath ${quotedSrc} -DestinationPath ${quotedDst} -Force`,
          ],
          { timeoutMs: 240_000 }
        );
        return;
      }
    }

    try {
      await execFileAsync('unzip', ['-q', '-o', archivePath, '-d', destDir], {
        timeoutMs: 180_000,
      });
    } catch {
      await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], {
        timeoutMs: 180_000,
      });
    }
  }

  private runBatchOrBinary(
    exePath: string,
    args: string[],
    opts: {
      env: NodeJS.ProcessEnv;
      stdinInput?: string;
      onOutput?: (chunk: string) => void;
      timeoutMs?: number;
    }
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const isWinBatch = process.platform === 'win32' && /\.(bat|cmd)$/i.test(exePath);
      const quoteArg = (a: string) =>
        /[\s"&|<>^();]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;

      const cmdLine = `"${[quoteArg(exePath), ...args.map(quoteArg)].join(' ')}"`;
      const exeDir = path.dirname(exePath);
      const spawnCwd =
        path.isAbsolute(exePath) && fs.existsSync(exeDir) ? exeDir : undefined;
      const child = isWinBatch
        ? spawn('cmd.exe', ['/d', '/s', '/c', cmdLine], {
            cwd: spawnCwd,
            env: opts.env,
            windowsHide: true,
            windowsVerbatimArguments: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : spawn(exePath, args, {
            cwd: spawnCwd,
            env: opts.env,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          });

      let output = '';
      const timeout = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        reject(new Error(`Timeout tijdens uitvoeren van ${path.basename(exePath)}`));
      }, opts.timeoutMs ?? 20 * 60_000);

      child.stdout.on('data', (d: Buffer) => {
        const s = d.toString('utf8');
        output += s;
        opts.onOutput?.(s);
      });
      child.stderr.on('data', (d: Buffer) => {
        const s = d.toString('utf8');
        output += s;
        opts.onOutput?.(s);
      });

      child.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code === 0) {
          resolve(output);
        } else {
          reject(
            new Error(
              `${path.basename(exePath)} afgesloten met code ${code ?? -1}: ${output.slice(-600)}`
            )
          );
        }
      });

      if (opts.stdinInput) {
        child.stdin.on('error', () => undefined);
        child.stdin.write(opts.stdinInput);
      }
      child.stdin.end();
    });
  }

  private async resolveLatestCmdlineToolsUrl(): Promise<string> {
    const plat =
      process.platform === 'win32'
        ? 'win32'
        : process.platform === 'darwin'
          ? 'darwin'
          : 'linux';
    try {
      const res = await fetch('https://dl.google.com/android/repository/repository2-3.xml', {
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const xml = await res.text();
        const parsed = parseRepositoryCmdlineToolsUrl(xml, process.platform);
        if (parsed) return parsed;
      }
    } catch {
      // use verified fallback below
    }
    return FALLBACK_CMDLINE_TOOLS[plat];
  }

  async installManagedPhone(
    onProgress: (stage: AndroidSetupStage, percent: number, message: string) => void
  ): Promise<AndroidInstallPaths> {
    fs.mkdirSync(this.rootDir, { recursive: true });
    fs.mkdirSync(this.sdkDir, { recursive: true });
    fs.mkdirSync(this.avdDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });

    onProgress('checking', 4, 'Controleren wat Kora al geïnstalleerd heeft…');

    // Step 1: Ensure Java 17+ runtime for Android SDK tools
    let javaHome = findJavaHomeRecursive(this.jreDir);
    if (!javaHome) {
      const systemJava = await detectSystemJavaHome();
      if (systemJava) {
        javaHome = systemJava;
      } else {
        let hasSystemJava17 = false;
        try {
          const { stdout, stderr } = await execFileAsync('java', ['-version'], {
            timeoutMs: 4000,
          });
          hasSystemJava17 = parseJavaMajorVersion(`${stdout}\n${stderr}`) >= 17;
        } catch {
          hasSystemJava17 = false;
        }

        if (!hasSystemJava17) {
          onProgress('downloading_jre', 8, 'Java-runtime voor virtuele telefoon downloaden…');
          const jreUrl = getTemurinJreUrl();
          const ext = process.platform === 'win32' ? '.zip' : '.tar.gz';
          const jreArchive = path.join(this.tmpDir, `temurin-jre17${ext}`);
          await this.downloadFile(jreUrl, jreArchive, (pct) => {
            onProgress(
              'downloading_jre',
              8 + Math.round(pct * 0.1),
              `Java-runtime downloaden (${pct}%)…`
            );
          });
          onProgress('downloading_jre', 19, 'Java-runtime uitpakken…');
          fs.rmSync(this.jreDir, { recursive: true, force: true });
          await this.extractArchive(jreArchive, this.jreDir);
          fs.rmSync(jreArchive, { force: true });
          javaHome = findJavaHomeRecursive(this.jreDir);
        }
      }
    }

    // Step 2: Ensure Android command-line tools in sdk/cmdline-tools/latest
    let paths = this.inspectInstallation();
    if (!paths.sdkManagerPath || !paths.avdManagerPath) {
      onProgress('downloading_tools', 21, 'Telefoon-beheertools downloaden…');
      const toolsUrl = await this.resolveLatestCmdlineToolsUrl();
      const toolsArchive = path.join(this.tmpDir, 'cmdline-tools.zip');
      await this.downloadFile(toolsUrl, toolsArchive, (pct) => {
        onProgress(
          'downloading_tools',
          21 + Math.round(pct * 0.08),
          `Telefoon-beheertools downloaden (${pct}%)…`
        );
      });

      const extractTmp = path.join(this.tmpDir, 'cmdline-extract');
      fs.rmSync(extractTmp, { recursive: true, force: true });
      await this.extractArchive(toolsArchive, extractTmp);
      fs.rmSync(toolsArchive, { force: true });

      const latestDir = path.join(this.sdkDir, 'cmdline-tools', 'latest');
      fs.rmSync(latestDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(latestDir), { recursive: true });
      const nestedCmdline = path.join(extractTmp, 'cmdline-tools');
      if (fs.existsSync(nestedCmdline)) {
        fs.renameSync(nestedCmdline, latestDir);
      } else {
        fs.renameSync(extractTmp, latestDir);
      }
      fs.rmSync(extractTmp, { recursive: true, force: true });
      paths = this.inspectInstallation();
    }

    if (!paths.sdkManagerPath || !paths.avdManagerPath) {
      throw new Error('Kon de Android SDK-tools niet vinden na het uitpakken.');
    }

    const env = this.buildSdkEnv(javaHome ?? paths.javaHome);

    // Step 3: Accept licenses & install platform-tools, emulator, platform 34, and Google Play system image
    onProgress('installing_sdk', 30, 'Android-licenties voorbereiden…');
    try {
      await this.runBatchOrBinary(
        paths.sdkManagerPath,
        [`--sdk_root=${this.sdkDir}`, '--licenses'],
        {
          env,
          stdinInput: 'y\n'.repeat(80),
          timeoutMs: 120_000,
        }
      );
    } catch {
      // ignore if licenses are already accepted or partial
    }

    onProgress(
      'installing_sdk',
      33,
      'Android 14 + Google Play Store systeemimage downloaden (eenmalig ±1,8 GB)…'
    );
    let maxSdkPct = 0;
    await this.runBatchOrBinary(
      paths.sdkManagerPath,
      [
        `--sdk_root=${this.sdkDir}`,
        'platform-tools',
        'emulator',
        `platforms;android-${ANDROID_API_LEVEL}`,
        this.systemImagePackage,
      ],
      {
        env,
        stdinInput: 'y\n'.repeat(40),
        timeoutMs: 35 * 60_000,
        onOutput: (chunk) => {
          const matches = chunk.matchAll(/(\d{1,3})%/g);
          for (const m of matches) {
            const p = Number.parseInt(m[1], 10);
            if (p >= 0 && p <= 100 && p > maxSdkPct) {
              maxSdkPct = p;
              const overall = 33 + Math.round(p * 0.56);
              onProgress(
                'installing_sdk',
                overall,
                `Android 14 & Google Play Store downloaden (${p}%)…`
              );
            }
          }
        },
      }
    );

    // Step 4: Create & configure the single shared AVD with Play Store enabled
    onProgress('creating_avd', 92, 'Gedeelde virtuele telefoon (Google Play Store) aanmaken…');
    const avdIniPath = path.join(this.avdDir, `${SHARED_AVD_NAME}.ini`);
    const avdConfigPath = path.join(this.avdDir, `${SHARED_AVD_NAME}.avd`, 'config.ini');

    if (!fs.existsSync(avdIniPath) || !fs.existsSync(avdConfigPath)) {
      try {
        await this.runBatchOrBinary(
          paths.avdManagerPath,
          [
            'create',
            'avd',
            '--force',
            '--name',
            SHARED_AVD_NAME,
            '--package',
            this.systemImagePackage,
            '--tag',
            'google_apis_playstore',
            '--abi',
            this.abi,
            '--device',
            'pixel_6',
          ],
          { env, stdinInput: 'no\n', timeoutMs: 120_000 }
        );
      } catch {
        // Retry without optional device preset name in case profile list differs
        await this.runBatchOrBinary(
          paths.avdManagerPath,
          [
            'create',
            'avd',
            '--force',
            '--name',
            SHARED_AVD_NAME,
            '--package',
            this.systemImagePackage,
            '--tag',
            'google_apis_playstore',
            '--abi',
            this.abi,
          ],
          { env, stdinInput: 'no\n', timeoutMs: 120_000 }
        );
      }
    }

    if (fs.existsSync(avdConfigPath)) {
      const existingIni = fs.readFileSync(avdConfigPath, 'utf8');
      const patched = patchAvdConfigIni(existingIni, {
        abi: this.abi,
        apiLevel: ANDROID_API_LEVEL,
      });
      fs.writeFileSync(avdConfigPath, patched, 'utf8');
    }

    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    const finalPaths = this.inspectInstallation();
    onProgress('ready', 100, 'Gedeelde Android telefoon met Google Play Store staat klaar.');
    return finalPaths;
  }
}

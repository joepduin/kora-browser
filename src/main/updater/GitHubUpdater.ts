import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BuildInfo,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from '../../shared/types';
import { DataStore } from '../storage/DataStore';

declare const __KORA_BUILD_INFO__: BuildInfo | undefined;

interface UpdateManifest {
  version: string;
  commitSha: string;
  shortSha?: string;
  commitMessage?: string;
  publishedAt?: string;
  installerFile: string;
  sha256: string;
  size?: number;
  portableFile?: string;
  portableSha256?: string;
  portableSize?: number;
}

interface GitHubReleaseAsset {
  id: number;
  name: string;
  size: number;
}

function psSingleQuote(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function appendUpdateLog(logPath: string, message: string): void {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch {
    // ignore logging failure
  }
}

export function buildWindowsUpdateScript(opts: {
  mode: 'nsis' | 'portable';
  appPid: number;
  downloadedExePath: string;
  targetExePath: string;
  logPath: string;
}): string {
  const modeLit = psSingleQuote(opts.mode);
  const downloadedLit = psSingleQuote(opts.downloadedExePath);
  const targetLit = psSingleQuote(opts.targetExePath);
  const logLit = psSingleQuote(opts.logPath);
  const pidNum = Math.max(0, Math.floor(opts.appPid));

  const header: string[] = [
    `$ErrorActionPreference = 'Stop'`,
    `$Host.UI.RawUI.WindowTitle = 'Kora Update installeren...'`,
    `$mode = ${modeLit}`,
    `$appPid = ${pidNum}`,
    `$downloadedExePath = ${downloadedLit}`,
    `$targetExePath = ${targetLit}`,
    `$logPath = ${logLit}`,
    ``,
    `$logDir = Split-Path -Parent $logPath`,
    `if ($logDir) { New-Item -ItemType Directory -Force -Path $logDir -ErrorAction SilentlyContinue | Out-Null }`,
    `function Write-UpdateLog([string]$msg) {`,
    `  try {`,
    `    Add-Content -LiteralPath $logPath -Value "$(Get-Date -Format 'o') $msg" -Encoding UTF8 -ErrorAction SilentlyContinue`,
    `  } catch {}`,
    `}`,
    ``,
    `try {`,
    `  Write-Host 'Kora wordt bijgewerkt...'`,
    `  Write-UpdateLog "Starting Kora updater mode=$mode pid=$appPid downloaded=$downloadedExePath target=$targetExePath"`,
    `  Write-Host 'Wachten tot Kora volledig is afgesloten...'`,
    `  if ($appPid -gt 0) {`,
    `    for ($i = 0; $i -lt 80; $i++) {`,
    `      if (-not (Get-Process -Id $appPid -ErrorAction SilentlyContinue)) { break }`,
    `      Start-Sleep -Milliseconds 250`,
    `    }`,
    `    if (Get-Process -Id $appPid -ErrorAction SilentlyContinue) {`,
    `      Write-UpdateLog "PID $appPid still running after 20s wait"`,
    `    } else {`,
    `      Write-UpdateLog "Main process PID $appPid exited cleanly"`,
    `    }`,
    `  }`,
    ``,
  ];

  const body: string[] =
    opts.mode === 'nsis'
      ? [
          `  Write-Host 'Nieuwe versie installeren...'`,
          `  Write-UpdateLog "Launching interactive NSIS Setup: $downloadedExePath --updated"`,
          `  $proc = Start-Process -FilePath $downloadedExePath -ArgumentList '--updated' -PassThru`,
          `  if ($null -eq $proc) { throw 'Kon de Kora Setup installer niet starten.' }`,
          `  Write-UpdateLog "Interactive NSIS Setup started (PID $($proc.Id))"`,
        ]
      : [
          `  for ($w = 0; $w -lt 40; $w++) {`,
          `    $wrappers = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {`,
          `      try { $_.Path -and [string]::Equals($_.Path, $targetExePath, [System.StringComparison]::OrdinalIgnoreCase) } catch { $false }`,
          `    })`,
          `    if ($wrappers.Count -eq 0) { break }`,
          `    Start-Sleep -Milliseconds 500`,
          `  }`,
          ``,
          `  Write-Host 'Nieuwe versie installeren...'`,
          `  $bakPath = "$targetExePath.bak"`,
          `  $replaced = $false`,
          `  $lastErr = ''`,
          `  for ($r = 0; $r -lt 40; $r++) {`,
          `    try {`,
          `      if (Test-Path -LiteralPath $targetExePath) {`,
          `        Copy-Item -LiteralPath $targetExePath -Destination $bakPath -Force`,
          `      }`,
          `      Copy-Item -LiteralPath $downloadedExePath -Destination $targetExePath -Force`,
          `      $item = Get-Item -LiteralPath $targetExePath -ErrorAction Stop`,
          `      if ($item.Length -gt 0) {`,
          `        $replaced = $true`,
          `        break`,
          `      }`,
          `    } catch {`,
          `      $lastErr = $_.Exception.Message`,
          `      Start-Sleep -Milliseconds 500`,
          `    }`,
          `  }`,
          ``,
          `  if ($replaced) {`,
          `    Remove-Item -LiteralPath $bakPath -Force -ErrorAction SilentlyContinue`,
          `    Remove-Item -LiteralPath $downloadedExePath -Force -ErrorAction SilentlyContinue`,
          `    Write-UpdateLog "Portable executable replaced cleanly at $targetExePath"`,
          `    Write-Host 'Kora opnieuw opstarten...'`,
          `    if (Test-Path -LiteralPath $targetExePath) {`,
          `      Start-Process -FilePath $targetExePath`,
          `    }`,
          `  } else {`,
          `    if ((Test-Path -LiteralPath $bakPath) -and -not (Test-Path -LiteralPath $targetExePath)) {`,
          `      Copy-Item -LiteralPath $bakPath -Destination $targetExePath -Force -ErrorAction SilentlyContinue`,
          `    }`,
          `    Write-UpdateLog "Portable replacement failed: $lastErr"`,
          `    Write-Host 'Automatisch vervangen mislukt; nieuwe versie handmatig openen...'`,
          `    if (Test-Path -LiteralPath $downloadedExePath) {`,
          `      Start-Process -FilePath $downloadedExePath`,
          `      Start-Process explorer.exe -ArgumentList ('/select,"' + $downloadedExePath + '"')`,
          `    }`,
          `  }`,
        ];

  const footer: string[] = [
    `} catch {`,
    `  Write-UpdateLog "Updater script error: $($_.Exception.Message)"`,
    `  if (Test-Path -LiteralPath $downloadedExePath) {`,
    `    try {`,
    `      Start-Process -FilePath $downloadedExePath`,
    `      Start-Process explorer.exe -ArgumentList ('/select,"' + $downloadedExePath + '"')`,
    `    } catch {}`,
    `  }`,
    `} finally {`,
    `  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue`,
    `}`,
  ];

  return [...header, ...body, ...footer].join('\r\n');
}

export function getBuildInfo(): BuildInfo {
  if (typeof __KORA_BUILD_INFO__ !== 'undefined') {
    return __KORA_BUILD_INFO__;
  }
  return {
    version: '1.0.0',
    commitSha: 'dev',
    shortSha: 'dev',
    builtAt: new Date().toISOString(),
    repoOwner: 'joepduin',
    repoName: 'kora-browser',
  };
}

export type UpdaterFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export function shouldIncludeInDataBackup(dataDir: string, src: string): boolean {
  const rel = path.relative(dataDir, src);
  if (!rel) return true;
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  const top = (segments[0] ?? '').toLowerCase();
  const base = path.basename(src).toLowerCase();
  if (
    top === 'android' ||
    top === 'backups' ||
    top === 'tmp' ||
    top === 'cache' ||
    base === 'backups' ||
    base.endsWith('.lock') ||
    base.endsWith('.img') ||
    base.endsWith('.qcow2')
  ) {
    return false;
  }
  return true;
}

function pruneOldBackups(backupsRoot: string): void {
  if (!fs.existsSync(backupsRoot)) return;
  const dirs = fs
    .readdirSync(backupsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('pre-update-'))
    .map((d) => ({
      name: d.name,
      full: path.join(backupsRoot, d.name),
      mtime: fs.statSync(path.join(backupsRoot, d.name)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of dirs.slice(5)) {
    fs.rmSync(old.full, { recursive: true, force: true });
  }

  // Reclaim disk space from any legacy backups that accidentally included kora-data/android
  for (const kept of dirs.slice(0, 5)) {
    const legacyAndroid = path.join(kept.full, 'android');
    if (fs.existsSync(legacyAndroid)) {
      fs.rmSync(legacyAndroid, { recursive: true, force: true });
    }
  }
}

export function createDataBackup(dataDir: string, backupsRoot: string): string {
  fs.mkdirSync(backupsRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destDir = path.join(backupsRoot, `pre-update-${stamp}`);
  fs.mkdirSync(destDir, { recursive: true });

  if (fs.existsSync(dataDir)) {
    fs.cpSync(dataDir, destDir, {
      recursive: true,
      filter: (src) => shouldIncludeInDataBackup(dataDir, src),
    });
  }

  pruneOldBackups(backupsRoot);
  return destDir;
}

export async function createDataBackupAsync(
  dataDir: string,
  backupsRoot: string
): Promise<string> {
  await fs.promises.mkdir(backupsRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destDir = path.join(backupsRoot, `pre-update-${stamp}`);
  await fs.promises.mkdir(destDir, { recursive: true });

  if (fs.existsSync(dataDir)) {
    await fs.promises.cp(dataDir, destDir, {
      recursive: true,
      filter: (src) => shouldIncludeInDataBackup(dataDir, src),
    });
  }

  pruneOldBackups(backupsRoot);
  return destDir;
}

export function formatFetchError(err: unknown): string {
  if (!(err instanceof Error)) {
    return String(err || 'Onbekende netwerkfout bij verbinden met GitHub.');
  }
  const withCause = err as Error & {
    cause?: { code?: string; message?: string };
    code?: string;
  };
  const causeCode = withCause.cause?.code || withCause.code;
  const causeMsg = withCause.cause?.message;
  if (/fetch failed/i.test(err.message) || causeCode || causeMsg) {
    const detail = [causeCode, causeMsg].filter(Boolean).join(': ') || err.message;
    return `Netwerkfout bij downloaden van GitHub (${detail}). Controleer je internetverbinding/VPN of probeer opnieuw.`;
  }
  return err.message;
}

export interface GitHubUpdaterOptions {
  dataStore: DataStore;
  dataDir: string;
  backupsDir: string;
  isPackaged: boolean;
  execPath: string;
  portableExePath?: string;
  appPid?: number;
  apiBaseUrl?: string;
  fetchFn?: UpdaterFetchFn;
  onProgress?: (ev: UpdateProgressEvent) => void;
  onOpenInstaller?: (installerPath: string) => Promise<string>;
  onRequestQuit?: () => void;
}

export class GitHubUpdater {
  private readonly dataStore: DataStore;
  private readonly dataDir: string;
  private readonly backupsDir: string;
  private readonly isPackaged: boolean;
  private readonly execPath: string;
  private readonly portableExePath?: string;
  private readonly appPid: number;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: UpdaterFetchFn;
  private readonly onProgress?: (ev: UpdateProgressEvent) => void;
  private readonly onOpenInstaller?: (installerPath: string) => Promise<string>;
  private readonly onRequestQuit?: () => void;
  private lastDownloadedInstallerPath: string | null = null;

  constructor(opts: GitHubUpdaterOptions) {
    this.dataStore = opts.dataStore;
    this.dataDir = opts.dataDir;
    this.backupsDir = opts.backupsDir;
    this.isPackaged = opts.isPackaged;
    this.execPath = opts.execPath;
    this.portableExePath = opts.portableExePath;
    this.appPid = opts.appPid ?? process.pid;
    this.apiBaseUrl = (opts.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.fetchFn = opts.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
    this.onProgress = opts.onProgress;
    this.onOpenInstaller = opts.onOpenInstaller;
    this.onRequestQuit = opts.onRequestQuit;
  }

  getLastDownloadedInstallerPath(): string | null {
    return this.lastDownloadedInstallerPath;
  }

  private async monitorDetachedLaunch(
    child: ReturnType<typeof spawn>,
    waitMs: number,
    fallbackMsg: string
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (!child.pid) reject(new Error(fallbackMsg));
        else resolve();
      }, waitMs);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      child.once('error', (err) => finish(err));
      child.once('exit', (code) => {
        if (code !== null && code !== 0) {
          finish(new Error(`${fallbackMsg} (exitcode ${code})`));
        } else {
          finish();
        }
      });
    });
  }

  private emitProgress(ev: UpdateProgressEvent): void {
    this.onProgress?.(ev);
  }

  private async performFetch(
    url: string,
    init?: RequestInit,
    maxAttempts = 3
  ): Promise<Response> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const fn: UpdaterFetchFn =
        attempt === maxAttempts && this.fetchFn !== globalThis.fetch
          ? (u, i) => globalThis.fetch(u, i)
          : this.fetchFn;
      try {
        const res = await fn(url, init);
        if (
          (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
          attempt < maxAttempts
        ) {
          await res.body?.cancel().catch(() => {});
          await new Promise((r) => setTimeout(r, 500 * attempt));
          continue;
        }
        return res;
      } catch (err) {
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        throw new Error(formatFetchError(err));
      }
    }
    throw new Error('Netwerkfout bij downloaden van GitHub.');
  }

  private githubHeaders(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
    const h: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'Kora-Desktop-Updater',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      h['Authorization'] = `Bearer ${token}`;
    }
    return h;
  }

  /**
   * Downloads a private GitHub release asset via the API, handling 301/302 redirects
   * WITHOUT forwarding the Authorization header to signed storage hosts.
   */
  private async fetchPrivateAssetResponse(
    owner: string,
    repo: string,
    assetId: number,
    token: string
  ): Promise<Response> {
    const assetUrl = `${this.apiBaseUrl}/repos/${owner}/${repo}/releases/assets/${assetId}`;
    let res = await this.performFetch(assetUrl, {
      headers: this.githubHeaders(token, 'application/octet-stream'),
      redirect: 'manual',
    });

    for (let hops = 0; hops < 4 && res.status >= 300 && res.status < 400; hops++) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) break;
      const resolved = new URL(loc, assetUrl).toString();
      // Strip Authorization when following signed CDN redirect!
      res = await this.performFetch(resolved, {
        headers: { 'User-Agent': 'Kora-Desktop-Updater' },
        redirect: 'manual',
      });
    }

    if (!res.ok) {
      throw new Error(`Kon release-bestand niet downloaden (HTTP ${res.status}).`);
    }
    return res;
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    const build = getBuildInfo();
    const cfg = this.dataStore.getUpdaterConfig({
      repoOwner: build.repoOwner,
      repoName: build.repoName,
    });
    const token = this.dataStore.getUpdaterToken();
    const checkedAt = Date.now();

    try {
      const commitUrl = `${this.apiBaseUrl}/repos/${cfg.repoOwner}/${cfg.repoName}/commits/${encodeURIComponent(cfg.branch)}`;
      const commitRes = await this.performFetch(commitUrl, {
        headers: this.githubHeaders(token),
      });

      if (commitRes.status === 401 || commitRes.status === 403 || commitRes.status === 404) {
        if (!token) {
          return {
            state: 'auth_required',
            message:
              'Private GitHub repo: vul een GitHub Personal Access Token (PAT) in om updates te controleren.',
            currentVersion: build.version,
            currentCommitSha: build.commitSha,
            currentShortSha: build.shortSha,
            checkedAt,
          };
        }
        return {
          state: 'error',
          message:
            commitRes.status === 404
              ? `Repository ${cfg.repoOwner}/${cfg.repoName} niet gevonden of token mist leesrechten (Contents: Read).`
              : `GitHub authenticatie geweigerd (HTTP ${commitRes.status}). Controleer je token.`,
          currentVersion: build.version,
          currentCommitSha: build.commitSha,
          currentShortSha: build.shortSha,
          checkedAt,
        };
      }

      if (!commitRes.ok) {
        throw new Error(`GitHub API fout (HTTP ${commitRes.status}).`);
      }

      const commitJson = (await commitRes.json()) as {
        sha?: string;
        commit?: { message?: string; committer?: { date?: string } };
      };
      const latestCommitSha = commitJson.sha || '';
      const latestShortSha = latestCommitSha.slice(0, 7);
      const latestCommitMessage = (commitJson.commit?.message || '').split('\n')[0];
      const latestCommitDate = commitJson.commit?.committer?.date;

      // Check latest release
      const relUrl = `${this.apiBaseUrl}/repos/${cfg.repoOwner}/${cfg.repoName}/releases/latest`;
      const relRes = await this.performFetch(relUrl, {
        headers: this.githubHeaders(token),
      });

      let releaseTag: string | undefined;
      let releaseVersion: string | undefined;
      let releaseCommitSha: string | undefined;
      let installerAssetId: number | undefined;
      let installerFile: string | undefined;
      let installerSize: number | undefined;
      let installerSha256: string | undefined;

      if (relRes.ok) {
        const relJson = (await relRes.json()) as {
          tag_name?: string;
          target_commitish?: string;
          assets?: GitHubReleaseAsset[];
        };
        releaseTag = relJson.tag_name;
        releaseVersion = releaseTag?.replace(/^v/, '');
        const assets = Array.isArray(relJson.assets) ? relJson.assets : [];
        const isPortable = Boolean(this.portableExePath);

        const manifestAsset = assets.find((a) => a.name === 'update-manifest.json');
        if (manifestAsset) {
          const mRes = await this.fetchPrivateAssetResponse(
            cfg.repoOwner,
            cfg.repoName,
            manifestAsset.id,
            token
          );
          const manifest = (await mRes.json()) as UpdateManifest;
          releaseCommitSha = manifest.commitSha;
          releaseVersion = manifest.version || releaseVersion;
          installerSha256 = isPortable ? manifest.portableSha256 : manifest.sha256;
          const targetName = isPortable ? manifest.portableFile : manifest.installerFile;
          const matchedInstaller =
            (targetName ? assets.find((a) => a.name === targetName) : undefined) ||
            (isPortable
              ? assets.find((a) => /portable.*\.exe$/i.test(a.name))
              : assets.find((a) => /nsis.*\.exe$/i.test(a.name)) ||
                assets.find((a) => /\.exe$/i.test(a.name)));
          if (matchedInstaller) {
            installerAssetId = matchedInstaller.id;
            installerFile = matchedInstaller.name;
            installerSize =
              matchedInstaller.size || (isPortable ? manifest.portableSize : manifest.size);
          }
        } else {
          const fallbackExe = isPortable
            ? assets.find((a) => /portable.*\.exe$/i.test(a.name))
            : assets.find((a) => /nsis.*\.exe$/i.test(a.name)) ||
              assets.find((a) => /\.exe$/i.test(a.name));
          if (fallbackExe) {
            installerAssetId = fallbackExe.id;
            installerFile = fallbackExe.name;
            installerSize = fallbackExe.size;
          }
          if (relJson.target_commitish && /^[0-9a-f]{40}$/i.test(relJson.target_commitish)) {
            releaseCommitSha = relJson.target_commitish;
          }
        }
      }

      const isSameCommit =
        Boolean(latestCommitSha) && build.commitSha === latestCommitSha;
      const isReleaseMatchingCurrent =
        Boolean(releaseCommitSha) && build.commitSha === releaseCommitSha;

      if (isSameCommit) {
        return {
          state: 'up_to_date',
          message: `Je gebruikt de nieuwste versie (${build.shortSha}).`,
          currentVersion: build.version,
          currentCommitSha: build.commitSha,
          currentShortSha: build.shortSha,
          latestCommitSha,
          latestShortSha,
          latestCommitMessage,
          latestCommitDate,
          releaseTag,
          releaseVersion,
          releaseCommitSha,
          installerAssetId,
          installerFile,
          installerSize,
          installerSha256,
          checkedAt,
        };
      }

      if (installerAssetId && !isReleaseMatchingCurrent) {
        return {
          state: 'update_ready',
          message: `Nieuwe update beschikbaar (${releaseTag || latestShortSha}) — al je chats, agents en Vault blijven behouden.`,
          currentVersion: build.version,
          currentCommitSha: build.commitSha,
          currentShortSha: build.shortSha,
          latestCommitSha,
          latestShortSha,
          latestCommitMessage,
          latestCommitDate,
          releaseTag,
          releaseVersion,
          releaseCommitSha,
          installerAssetId,
          installerFile,
          installerSize,
          installerSha256,
          checkedAt,
        };
      }

      return {
        state: 'build_in_progress',
        message: `Nieuwe commit (${latestShortSha}) gevonden op GitHub. Windows-build is nog bezig in GitHub Actions — probeer zo opnieuw.`,
        currentVersion: build.version,
        currentCommitSha: build.commitSha,
        currentShortSha: build.shortSha,
        latestCommitSha,
        latestShortSha,
        latestCommitMessage,
        latestCommitDate,
        releaseTag,
        releaseVersion,
        releaseCommitSha,
        checkedAt,
      };
    } catch (err) {
      return {
        state: 'error',
        message: err instanceof Error ? err.message : 'Controleren op updates mislukt.',
        currentVersion: build.version,
        currentCommitSha: build.commitSha,
        currentShortSha: build.shortSha,
        checkedAt,
      };
    }
  }

  async downloadUpdateToTemp(checkResult?: UpdateCheckResult): Promise<{
    installerPath: string;
    backupPath: string;
    sha256: string;
  }> {
    const check = checkResult ?? (await this.checkForUpdates());
    if (check.state !== 'update_ready' || !check.installerAssetId) {
      throw new Error(check.message || 'Geen update klaar om te downloaden.');
    }

    const build = getBuildInfo();
    const cfg = this.dataStore.getUpdaterConfig({
      repoOwner: build.repoOwner,
      repoName: build.repoName,
    });
    const token = this.dataStore.getUpdaterToken();

    this.emitProgress({
      stage: 'backing_up',
      percent: 5,
      message: 'Veilige backup maken van chats, agents, info.md en Password Vault…',
    });
    const backupPath = await createDataBackupAsync(this.dataDir, this.backupsDir);

    this.emitProgress({
      stage: 'downloading',
      percent: 10,
      message: `Update downloaden (${check.installerFile || 'installer'})…`,
      backupPath,
    });

    const safeFileName = path.basename(check.installerFile || 'Kora-Setup.exe').replace(
      /[^a-zA-Z0-9._-]/g,
      '_'
    );
    const downloadsDir = path.join(this.backupsDir, 'downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    for (const entry of fs.readdirSync(downloadsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
        try {
          fs.unlinkSync(path.join(downloadsDir, entry.name));
        } catch {
          // ignore locked previous installer
        }
      }
    }
    const installerPath = path.join(downloadsDir, safeFileName);
    let actualSha = '';

    for (let dlAttempt = 1; dlAttempt <= 2; dlAttempt++) {
      const hash = crypto.createHash('sha256');
      const writeStream = fs.createWriteStream(installerPath);
      try {
        const res = await this.fetchPrivateAssetResponse(
          cfg.repoOwner,
          cfg.repoName,
          check.installerAssetId,
          token
        );
        const totalBytes = Number(res.headers.get('content-length')) || check.installerSize || 0;

        if (!res.body) {
          const ab = await res.arrayBuffer();
          const buf = Buffer.from(ab);
          hash.update(buf);
          await new Promise<void>((resolve, reject) => {
            writeStream.write(buf, (err) => (err ? reject(err) : resolve()));
          });
        } else {
          const reader = res.body.getReader();
          let received = 0;
          let lastEmit = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            hash.update(chunk);
            received += chunk.length;
            await new Promise<void>((resolve, reject) => {
              writeStream.write(chunk, (err) => (err ? reject(err) : resolve()));
            });
            const now = Date.now();
            if (totalBytes > 0 && now - lastEmit > 150) {
              lastEmit = now;
              const pct = Math.min(92, Math.max(10, Math.round(10 + (received / totalBytes) * 82)));
              this.emitProgress({
                stage: 'downloading',
                percent: pct,
                message: `Downloaden… ${pct}%`,
                backupPath,
              });
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
        });
        actualSha = hash.digest('hex');
        break;
      } catch (err) {
        writeStream.destroy();
        if (fs.existsSync(installerPath)) {
          try {
            fs.unlinkSync(installerPath);
          } catch {
            // ignore unlink error
          }
        }
        if (dlAttempt < 2) {
          this.emitProgress({
            stage: 'downloading',
            percent: 12,
            message: 'Verbinding onderbroken — download opnieuw proberen…',
            backupPath,
          });
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        throw new Error(formatFetchError(err));
      }
    }

    this.emitProgress({
      stage: 'verifying',
      percent: 95,
      message: 'Integriteit controleren (SHA-256)…',
      backupPath,
      installerPath,
    });

    if (
      check.installerSha256 &&
      actualSha.toLowerCase() !== check.installerSha256.toLowerCase()
    ) {
      if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath);
      const errMsg = `SHA-256 controle mislukt (verwacht ${check.installerSha256.slice(0, 12)}, gekregen ${actualSha.slice(0, 12)}). Update afgebroken voor veiligheid.`;
      this.emitProgress({ stage: 'error', message: errMsg, backupPath });
      throw new Error(errMsg);
    }

    this.lastDownloadedInstallerPath = installerPath;
    return { installerPath, backupPath, sha256: actualSha };
  }

  async downloadAndInstallUpdate(): Promise<UpdateInstallResult> {
    try {
      const { installerPath, backupPath, sha256 } = await this.downloadUpdateToTemp();

      if (this.isPackaged && process.platform === 'win32') {
        const isPortable = Boolean(this.portableExePath);
        const targetExePath = this.portableExePath || this.execPath;
        const logPath = path.join(this.backupsDir, 'last-update.log');

        if (!isPortable) {
          appendUpdateLog(
            logPath,
            `Starting interactive NSIS update: installer=${installerPath} execPath=${this.execPath} pid=${this.appPid}`
          );
          this.emitProgress({
            stage: 'installing',
            percent: 100,
            message: 'Kora Setup openen — klik op Installeren…',
            backupPath,
            installerPath,
          });

          let launchOk = false;
          let launchErrMsg = '';
          try {
            const child = spawn(installerPath, ['--updated'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: false,
            });
            await this.monitorDetachedLaunch(child, 750, 'Kon Kora Setup niet direct starten.');
            child.unref();
            launchOk = true;
            appendUpdateLog(
              logPath,
              `Spawned visible NSIS Setup directly (pid=${child.pid ?? 'exited-0'})`
            );
          } catch (err) {
            launchErrMsg = err instanceof Error ? err.message : String(err);
            appendUpdateLog(logPath, `Direct spawn failed: ${launchErrMsg}`);
          }

          if (!launchOk && this.onOpenInstaller) {
            try {
              const shellErr = await this.onOpenInstaller(installerPath);
              if (!shellErr) {
                launchOk = true;
                appendUpdateLog(logPath, 'Fallback shell.openPath succeeded');
              } else {
                launchErrMsg = shellErr;
                appendUpdateLog(logPath, `Fallback shell.openPath error: ${shellErr}`);
              }
            } catch (openErr) {
              launchErrMsg = openErr instanceof Error ? openErr.message : String(openErr);
              appendUpdateLog(logPath, `Fallback shell.openPath threw: ${launchErrMsg}`);
            }
          }

          if (!launchOk) {
            const msg = `Kon de installer niet automatisch openen (${launchErrMsg || 'onbekende fout'}). Gebruik de knop "Installer handmatig openen" hieronder.`;
            this.emitProgress({ stage: 'error', message: msg, backupPath, installerPath });
            throw new Error(msg);
          }

          setTimeout(() => {
            this.onRequestQuit?.();
          }, 900);

          return {
            started: true,
            mode: 'windows_interactive_installer',
            backupPath,
            installerPath,
            sha256,
            message: 'Kora Setup is geopend. Klik op Installeren om de update af te ronden.',
          };
        }

        // Portable build: launch visible PowerShell window that replaces portable .exe once stub exits
        appendUpdateLog(
          logPath,
          `Starting portable update: downloaded=${installerPath} target=${targetExePath} pid=${this.appPid}`
        );
        this.emitProgress({
          stage: 'installing',
          percent: 100,
          message: 'Portable-versie bijwerken en Kora opnieuw openen…',
          backupPath,
          installerPath,
        });

        const scriptContent = buildWindowsUpdateScript({
          mode: 'portable',
          appPid: this.appPid,
          downloadedExePath: installerPath,
          targetExePath,
          logPath,
        });
        const downloadsDir = path.join(this.backupsDir, 'downloads');
        fs.mkdirSync(downloadsDir, { recursive: true });
        const scriptPath = path.join(downloadsDir, 'apply-portable-update.ps1');
        fs.writeFileSync(scriptPath, `\uFEFF${scriptContent}`, 'utf8');

        const winPs = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe'
        );
        const psExe = fs.existsSync(winPs) ? winPs : 'powershell.exe';

        let launchOk = false;
        let launchErrMsg = '';
        try {
          const child = spawn(
            psExe,
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
            {
              detached: true,
              stdio: 'ignore',
              windowsHide: false,
            }
          );
          await this.monitorDetachedLaunch(
            child,
            500,
            'Kon PowerShell portable-updater niet starten.'
          );
          child.unref();
          launchOk = true;
          appendUpdateLog(logPath, `Spawned visible PowerShell portable updater (pid=${child.pid ?? 'ok'})`);
        } catch (err) {
          launchErrMsg = err instanceof Error ? err.message : String(err);
          appendUpdateLog(logPath, `Portable PowerShell spawn failed: ${launchErrMsg}`);
        }

        if (!launchOk && this.onOpenInstaller) {
          try {
            const shellErr = await this.onOpenInstaller(installerPath);
            if (!shellErr) {
              launchOk = true;
              appendUpdateLog(logPath, 'Portable fallback shell.openPath succeeded');
            } else {
              launchErrMsg = shellErr;
              appendUpdateLog(logPath, `Portable fallback shell.openPath error: ${shellErr}`);
            }
          } catch (openErr) {
            launchErrMsg = openErr instanceof Error ? openErr.message : String(openErr);
            appendUpdateLog(logPath, `Portable fallback shell.openPath threw: ${launchErrMsg}`);
          }
        }

        if (!launchOk) {
          if (fs.existsSync(scriptPath)) {
            try {
              fs.unlinkSync(scriptPath);
            } catch {
              // ignore cleanup failure
            }
          }
          const msg = `Kon de portable update niet automatisch starten (${launchErrMsg || 'onbekende fout'}). Gebruik de knop "Installer handmatig openen" hieronder.`;
          this.emitProgress({ stage: 'error', message: msg, backupPath, installerPath });
          throw new Error(msg);
        }

        setTimeout(() => {
          this.onRequestQuit?.();
        }, 500);

        return {
          started: true,
          mode: 'windows_portable_replace',
          backupPath,
          installerPath,
          sha256,
          message: 'Portable update wordt geïnstalleerd en Kora start zo opnieuw op.',
        };
      }

      this.emitProgress({
        stage: 'done',
        percent: 100,
        message: `Backup & installer klaar: ${installerPath}`,
        backupPath,
        installerPath,
      });

      return {
        started: false,
        mode: 'downloaded_only',
        backupPath,
        installerPath,
        sha256,
        message: `Backup opgeslagen (${backupPath}) en installer gedownload (${installerPath}).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update installeren mislukt.';
      this.emitProgress({ stage: 'error', message: msg });
      throw err;
    }
  }
}

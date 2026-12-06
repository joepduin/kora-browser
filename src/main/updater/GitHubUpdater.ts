import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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

  return [
    `$ErrorActionPreference = 'Stop'`,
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
    `  Write-UpdateLog "Starting Kora updater mode=$mode pid=$appPid downloaded=$downloadedExePath target=$targetExePath"`,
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
    `  if ($mode -eq 'nsis') {`,
    `    $installDir = Split-Path -Parent $targetExePath`,
    `    $exeName = [System.IO.Path]::GetFileNameWithoutExtension($targetExePath)`,
    `    for ($j = 0; $j -lt 20; $j++) {`,
    `      $remaining = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue | Where-Object {`,
    `        try { $_.Path -and $_.Path.StartsWith($installDir, [System.StringComparison]::OrdinalIgnoreCase) } catch { $false }`,
    `      })`,
    `      if ($remaining.Count -eq 0) { break }`,
    `      Start-Sleep -Milliseconds 500`,
    `    }`,
    `    $stillOpen = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue | Where-Object {`,
    `      try { $_.Path -and $_.Path.StartsWith($installDir, [System.StringComparison]::OrdinalIgnoreCase) } catch { $false }`,
    `    })`,
    `    if ($stillOpen.Count -gt 0) {`,
    `      Write-UpdateLog "Stopping $($stillOpen.Count) lingering $exeName processes in $installDir"`,
    `      foreach ($p in $stillOpen) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }`,
    `      Start-Sleep -Milliseconds 1000`,
    `    }`,
    ``,
    `    $needsElevation = $false`,
    `    $probePath = Join-Path $installDir ".kora-write-test-$PID"`,
    `    try {`,
    `      [System.IO.File]::WriteAllText($probePath, 'ok')`,
    `      Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue`,
    `    } catch {`,
    `      $needsElevation = $true`,
    `    }`,
    ``,
    `    $psi = New-Object System.Diagnostics.ProcessStartInfo`,
    `    $psi.FileName = $downloadedExePath`,
    `    $psi.Arguments = "/S --updated /D=$installDir"`,
    `    $psi.UseShellExecute = $true`,
    `    if ($needsElevation) { $psi.Verb = 'runas' }`,
    `    Write-UpdateLog "Launching NSIS installer elevated=$needsElevation args=$($psi.Arguments)"`,
    `    $proc = [System.Diagnostics.Process]::Start($psi)`,
    `    if ($null -eq $proc) { throw 'Failed to start NSIS installer process.' }`,
    `    $proc.WaitForExit()`,
    `    $exitCode = $proc.ExitCode`,
    `    Write-UpdateLog "NSIS installer exited with code $exitCode"`,
    ``,
    `    if ($exitCode -ne 0) {`,
    `      Write-UpdateLog "Silent install failed (code $exitCode); launching interactive wizard"`,
    `      Start-Process -FilePath $downloadedExePath -ArgumentList '--updated'`,
    `      return`,
    `    }`,
    ``,
    `    Remove-Item -LiteralPath $downloadedExePath -Force -ErrorAction SilentlyContinue`,
    `    Start-Sleep -Milliseconds 500`,
    `    $launchExe = if (Test-Path -LiteralPath $targetExePath) { $targetExePath } else { Join-Path $installDir 'Kora.exe' }`,
    `    if (Test-Path -LiteralPath $launchExe) {`,
    `      Write-UpdateLog "Relaunching updated app: $launchExe"`,
    `      Start-Process -FilePath $launchExe`,
    `    } else {`,
    `      Write-UpdateLog "Relaunch exe missing at $launchExe"`,
    `    }`,
    `  } else {`,
    `    $bakPath = "$targetExePath.bak"`,
    `    $replaced = $false`,
    `    $lastErr = ''`,
    `    for ($r = 0; $r -lt 30; $r++) {`,
    `      try {`,
    `        if (Test-Path -LiteralPath $targetExePath) {`,
    `          Copy-Item -LiteralPath $targetExePath -Destination $bakPath -Force`,
    `        }`,
    `        Copy-Item -LiteralPath $downloadedExePath -Destination $targetExePath -Force`,
    `        $item = Get-Item -LiteralPath $targetExePath -ErrorAction Stop`,
    `        if ($item.Length -gt 0) {`,
    `          $replaced = $true`,
    `          break`,
    `        }`,
    `      } catch {`,
    `        $lastErr = $_.Exception.Message`,
    `        Start-Sleep -Milliseconds 500`,
    `      }`,
    `    }`,
    ``,
    `    if ($replaced) {`,
    `      Remove-Item -LiteralPath $bakPath -Force -ErrorAction SilentlyContinue`,
    `      Remove-Item -LiteralPath $downloadedExePath -Force -ErrorAction SilentlyContinue`,
    `      Write-UpdateLog "Portable executable replaced cleanly at $targetExePath"`,
    `    } else {`,
    `      if ((Test-Path -LiteralPath $bakPath) -and -not (Test-Path -LiteralPath $targetExePath)) {`,
    `        Copy-Item -LiteralPath $bakPath -Destination $targetExePath -Force -ErrorAction SilentlyContinue`,
    `      }`,
    `      Write-UpdateLog "Portable replacement failed: $lastErr"`,
    `    }`,
    `    if (Test-Path -LiteralPath $targetExePath) {`,
    `      Write-UpdateLog "Relaunching portable app: $targetExePath"`,
    `      Start-Process -FilePath $targetExePath`,
    `    }`,
    `  }`,
    `} catch {`,
    `  Write-UpdateLog "Updater script error: $($_.Exception.Message)"`,
    `} finally {`,
    `  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue`,
    `}`,
  ].join('\r\n');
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

export function createDataBackup(dataDir: string, backupsRoot: string): string {
  fs.mkdirSync(backupsRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destDir = path.join(backupsRoot, `pre-update-${stamp}`);
  fs.mkdirSync(destDir, { recursive: true });

  if (fs.existsSync(dataDir)) {
    fs.cpSync(dataDir, destDir, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        return base !== 'backups' && !base.endsWith('.lock');
      },
    });
  }

  // Keep only the 5 most recent backups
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

  return destDir;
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
  onProgress?: (ev: UpdateProgressEvent) => void;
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
  private readonly onProgress?: (ev: UpdateProgressEvent) => void;
  private readonly onRequestQuit?: () => void;

  constructor(opts: GitHubUpdaterOptions) {
    this.dataStore = opts.dataStore;
    this.dataDir = opts.dataDir;
    this.backupsDir = opts.backupsDir;
    this.isPackaged = opts.isPackaged;
    this.execPath = opts.execPath;
    this.portableExePath = opts.portableExePath;
    this.appPid = opts.appPid ?? process.pid;
    this.apiBaseUrl = (opts.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.onProgress = opts.onProgress;
    this.onRequestQuit = opts.onRequestQuit;
  }

  private emitProgress(ev: UpdateProgressEvent): void {
    this.onProgress?.(ev);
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
    let res = await fetch(assetUrl, {
      headers: this.githubHeaders(token, 'application/octet-stream'),
      redirect: 'manual',
    });

    for (let hops = 0; hops < 4 && res.status >= 300 && res.status < 400; hops++) {
      const loc = res.headers.get('location');
      if (!loc) break;
      const resolved = new URL(loc, assetUrl).toString();
      // Strip Authorization when following signed CDN redirect!
      res = await fetch(resolved, {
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
      const commitRes = await fetch(commitUrl, {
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
      const relRes = await fetch(relUrl, {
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
    const backupPath = createDataBackup(this.dataDir, this.backupsDir);

    this.emitProgress({
      stage: 'downloading',
      percent: 10,
      message: `Update downloaden (${check.installerFile || 'installer'})…`,
      backupPath,
    });

    const res = await this.fetchPrivateAssetResponse(
      cfg.repoOwner,
      cfg.repoName,
      check.installerAssetId,
      token
    );

    const safeFileName = path.basename(check.installerFile || 'kora-update.exe').replace(
      /[^a-zA-Z0-9._-]/g,
      '_'
    );
    const installerPath = path.join(os.tmpdir(), `kora-update-${Date.now()}-${safeFileName}`);
    const totalBytes = Number(res.headers.get('content-length')) || check.installerSize || 0;
    const hash = crypto.createHash('sha256');
    const writeStream = fs.createWriteStream(installerPath);

    try {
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
    } catch (err) {
      writeStream.destroy();
      if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath);
      throw err;
    }

    this.emitProgress({
      stage: 'verifying',
      percent: 95,
      message: 'Integriteit controleren (SHA-256)…',
      backupPath,
      installerPath,
    });

    const actualSha = hash.digest('hex');
    if (
      check.installerSha256 &&
      actualSha.toLowerCase() !== check.installerSha256.toLowerCase()
    ) {
      if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath);
      const errMsg = `SHA-256 controle mislukt (verwacht ${check.installerSha256.slice(0, 12)}, gekregen ${actualSha.slice(0, 12)}). Update afgebroken voor veiligheid.`;
      this.emitProgress({ stage: 'error', message: errMsg, backupPath });
      throw new Error(errMsg);
    }

    return { installerPath, backupPath, sha256: actualSha };
  }

  async downloadAndInstallUpdate(): Promise<UpdateInstallResult> {
    try {
      const { installerPath, backupPath, sha256 } = await this.downloadUpdateToTemp();

      if (this.isPackaged && process.platform === 'win32') {
        const isPortable = Boolean(this.portableExePath);
        const targetExePath = this.portableExePath || this.execPath;
        const logPath = path.join(this.backupsDir, 'last-update.log');

        this.emitProgress({
          stage: 'installing',
          percent: 100,
          message: isPortable
            ? 'Portable-versie bijwerken en Kora opnieuw openen…'
            : 'Installer starten en Kora opnieuw openen…',
          backupPath,
          installerPath,
        });

        const scriptContent = buildWindowsUpdateScript({
          mode: isPortable ? 'portable' : 'nsis',
          appPid: this.appPid,
          downloadedExePath: installerPath,
          targetExePath,
          logPath,
        });
        const scriptPath = path.join(os.tmpdir(), `kora-apply-update-${Date.now()}.ps1`);
        fs.writeFileSync(scriptPath, `\uFEFF${scriptContent}`, 'utf8');

        const winPs = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe'
        );
        const psExe = fs.existsSync(winPs) ? winPs : 'powershell.exe';

        const child = spawn(
          psExe,
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            scriptPath,
          ],
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }
        );

        try {
          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = (err?: Error) => {
              if (settled) return;
              settled = true;
              if (err) reject(err);
              else resolve();
            };
            child.once('error', (err) => finish(err));
            setTimeout(() => {
              if (!child.pid) {
                finish(new Error('Kon PowerShell update-runner niet starten (geen PID).'));
              } else {
                finish();
              }
            }, 150);
          });
        } catch (spawnErr) {
          if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
          throw spawnErr;
        }

        child.unref();

        setTimeout(() => {
          this.onRequestQuit?.();
        }, 350);

        return {
          started: true,
          mode: isPortable ? 'windows_portable_replace' : 'windows_silent_installer',
          backupPath,
          installerPath,
          sha256,
          message: 'Update wordt geïnstalleerd en Kora start zo opnieuw op.',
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

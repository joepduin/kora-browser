import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DataStore } from '../src/main/storage/DataStore';
import { SecretBox } from '../src/main/storage/SecretBox';
import { VaultStore } from '../src/main/storage/VaultStore';
import {
  buildWindowsUpdateScript,
  createDataBackup,
  createDataBackupAsync,
  formatFetchError,
  GitHubUpdater,
  shouldIncludeInDataBackup,
} from '../src/main/updater/GitHubUpdater';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-updater-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

async function startMockPrivateGitHub(opts: {
  expectedToken: string;
  latestCommitSha: string;
  releaseCommitSha?: string;
  installerBytes: Buffer;
  portableBytes?: Buffer;
  manifestShaOverride?: string;
}) {
  let cdnSawAuthHeader = false;
  const portablePayload = opts.portableBytes ?? Buffer.from('MZ-FAKE-PORTABLE-DEFAULT');

  // Separate CDN server simulating objects.githubusercontent.com
  const cdnServer = http.createServer((req, res) => {
    if (req.headers['authorization']) {
      cdnSawAuthHeader = true;
      res.writeHead(400);
      res.end('Authorization header must NOT be forwarded on signed redirect');
      return;
    }
    if (req.url === '/signed-manifest') {
      const sha = opts.manifestShaOverride ??
        crypto.createHash('sha256').update(opts.installerBytes).digest('hex');
      const portableSha = crypto.createHash('sha256').update(portablePayload).digest('hex');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          version: '1.0.99',
          commitSha: opts.releaseCommitSha ?? opts.latestCommitSha,
          installerFile: 'Kora-1.0.99-win-x64-nsis.exe',
          sha256: sha,
          size: opts.installerBytes.length,
          portableFile: 'Kora-1.0.99-win-x64-portable.exe',
          portableSha256: portableSha,
          portableSize: portablePayload.length,
        })
      );
      return;
    }
    if (req.url === '/signed-installer') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(opts.installerBytes.length),
      });
      res.end(opts.installerBytes);
      return;
    }
    if (req.url === '/signed-portable') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(portablePayload.length),
      });
      res.end(portablePayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => cdnServer.listen(0, '127.0.0.1', resolve));
  servers.push(cdnServer);
  const cdnPort = (cdnServer.address() as { port: number }).port;

  const apiServer = http.createServer((req, res) => {
    const auth = req.headers['authorization'];
    if (auth !== `Bearer ${opts.expectedToken}`) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not Found' }));
      return;
    }

    if (req.url === '/repos/joepduin/kora-browser/commits/main') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          sha: opts.latestCommitSha,
          commit: {
            message: 'feat: nieuwe survey verbetering',
            committer: { date: '2026-12-06T00:00:00Z' },
          },
        })
      );
      return;
    }

    if (req.url === '/repos/joepduin/kora-browser/releases/latest') {
      if (!opts.releaseCommitSha) {
        res.writeHead(404);
        res.end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.99',
          assets: [
            { id: 101, name: 'update-manifest.json', size: 256 },
            {
              id: 202,
              name: 'Kora-1.0.99-win-x64-nsis.exe',
              size: opts.installerBytes.length,
            },
            {
              id: 303,
              name: 'Kora-1.0.99-win-x64-portable.exe',
              size: portablePayload.length,
            },
          ],
        })
      );
      return;
    }

    if (req.url === '/repos/joepduin/kora-browser/releases/assets/101') {
      res.writeHead(302, { Location: `http://127.0.0.1:${cdnPort}/signed-manifest` });
      res.end();
      return;
    }

    if (req.url === '/repos/joepduin/kora-browser/releases/assets/202') {
      res.writeHead(302, { Location: `http://127.0.0.1:${cdnPort}/signed-installer` });
      res.end();
      return;
    }

    if (req.url === '/repos/joepduin/kora-browser/releases/assets/303') {
      res.writeHead(302, { Location: `http://127.0.0.1:${cdnPort}/signed-portable` });
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  servers.push(apiServer);
  const apiPort = (apiServer.address() as { port: number }).port;

  return {
    apiBaseUrl: `http://127.0.0.1:${apiPort}`,
    getCdnSawAuthHeader: () => cdnSawAuthHeader,
  };
}

describe('GitHubUpdater (Private Repo & Backup)', () => {
  it('encrypts PAT, requires auth on private repo, detects update_ready, strips auth on 302 redirect, verifies SHA-256, and backs up all data', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'kora-data');
    const backupsDir = path.join(root, 'backups');
    const secretBox = new SecretBox(dataDir);
    const dataStore = new DataStore(dataDir, secretBox, true);
    const vaultStore = new VaultStore(dataDir, secretBox);

    vaultStore.saveCredential({
      title: 'Test Login',
      domains: ['example.nl'],
      username: 'bram',
      password: 'KeepSafePassword!1',
      scope: 'all',
      allowedAgentIds: [],
    });

    const installerBytes = Buffer.from('MZ-FAKE-WINDOWS-INSTALLER-PAYLOAD-V1.0.99');
    const pat = 'github_pat_private_test_1234567890';
    const mock = await startMockPrivateGitHub({
      expectedToken: pat,
      latestCommitSha: 'abcdef1234567890abcdef1234567890abcdef12',
      releaseCommitSha: 'abcdef1234567890abcdef1234567890abcdef12',
      installerBytes,
    });

    const updater = new GitHubUpdater({
      dataStore,
      dataDir,
      backupsDir,
      isPackaged: false,
      execPath: process.execPath,
      apiBaseUrl: mock.apiBaseUrl,
    });

    // 1. Without token -> auth_required
    const unauth = await updater.checkForUpdates();
    expect(unauth.state).toBe('auth_required');

    // 2. Save PAT encrypted on disk
    const cfg = dataStore.saveUpdaterConfig({ githubToken: pat });
    expect(cfg.hasGithubToken).toBe(true);
    const rawUpdaterDisk = fs.readFileSync(path.join(dataDir, 'updater.json'), 'utf8');
    expect(rawUpdaterDisk).not.toContain(pat);

    // 3. Check finds update_ready
    const check = await updater.checkForUpdates();
    expect(check.state).toBe('update_ready');
    expect(check.releaseTag).toBe('v1.0.99');

    // 4. Download + pre-update backup + SHA-256 check + auth header stripped on redirect
    const dl = await updater.downloadUpdateToTemp(check);
    expect(mock.getCdnSawAuthHeader()).toBe(false);
    expect(dl.installerPath).toBe(path.join(backupsDir, 'downloads', 'Kora-1.0.99-win-x64-nsis.exe'));
    expect(updater.getLastDownloadedInstallerPath()).toBe(dl.installerPath);
    expect(fs.readFileSync(dl.installerPath)).toEqual(installerBytes);
    expect(fs.existsSync(path.join(dl.backupPath, 'vault.json'))).toBe(true);
    expect(fs.existsSync(path.join(dl.backupPath, 'agents'))).toBe(true);
    fs.unlinkSync(dl.installerPath);
  });

  it('aborts and cleans up if SHA-256 checksum mismatches, and reports build_in_progress when release lags behind commit', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'kora-data');
    const backupsDir = path.join(root, 'backups');
    const dataStore = new DataStore(dataDir, new SecretBox(dataDir), false);
    const pat = 'github_pat_sha_test_999';
    dataStore.saveUpdaterConfig({ githubToken: pat });

    // Case A: build_in_progress when no release exists yet
    const mockPending = await startMockPrivateGitHub({
      expectedToken: pat,
      latestCommitSha: '1111111222222333333444444555555666666777',
      releaseCommitSha: undefined,
      installerBytes: Buffer.from('abc'),
    });
    const updaterPending = new GitHubUpdater({
      dataStore,
      dataDir,
      backupsDir,
      isPackaged: false,
      execPath: process.execPath,
      apiBaseUrl: mockPending.apiBaseUrl,
    });
    const pendingRes = await updaterPending.checkForUpdates();
    expect(pendingRes.state).toBe('build_in_progress');

    // Case B: SHA-256 mismatch rejects corrupted download
    const mockBadSha = await startMockPrivateGitHub({
      expectedToken: pat,
      latestCommitSha: 'aaaaaaa222222333333444444555555666666777',
      releaseCommitSha: 'aaaaaaa222222333333444444555555666666777',
      installerBytes: Buffer.from('real-bytes'),
      manifestShaOverride: '0000000000000000000000000000000000000000000000000000000000000000',
    });
    const updaterBad = new GitHubUpdater({
      dataStore,
      dataDir,
      backupsDir,
      isPackaged: false,
      execPath: process.execPath,
      apiBaseUrl: mockBadSha.apiBaseUrl,
    });
    const badCheck = await updaterBad.checkForUpdates();
    await expect(updaterBad.downloadUpdateToTemp(badCheck)).rejects.toThrow(/SHA-256/i);

    // Case C: createDataBackup prunes to max 5 backups
    for (let i = 0; i < 7; i++) {
      createDataBackup(dataDir, backupsDir);
      await new Promise((r) => setTimeout(r, 10));
    }
    const backupDirs = fs.readdirSync(backupsDir).filter((d) => d.startsWith('pre-update-'));
    expect(backupDirs.length).toBeLessThanOrEqual(5);
  });

  it('selects and verifies portable executable when portableExePath is set and builds safe PowerShell update scripts', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'kora-data');
    const backupsDir = path.join(root, 'backups');
    const dataStore = new DataStore(dataDir, new SecretBox(dataDir), false);
    const pat = 'github_pat_portable_test_555';
    dataStore.saveUpdaterConfig({ githubToken: pat });

    const nsisBytes = Buffer.from('MZ-NSIS-INSTALLER-BYTES');
    const portableBytes = Buffer.from('MZ-PORTABLE-SINGLE-EXE-V1.0.99');
    const mock = await startMockPrivateGitHub({
      expectedToken: pat,
      latestCommitSha: 'fedcba9876543210fedcba9876543210fedcba98',
      releaseCommitSha: 'fedcba9876543210fedcba9876543210fedcba98',
      installerBytes: nsisBytes,
      portableBytes,
    });

    const updater = new GitHubUpdater({
      dataStore,
      dataDir,
      backupsDir,
      isPackaged: false,
      execPath: 'C:\\Users\\Joep\\AppData\\Local\\Temp\\app\\Kora.exe',
      portableExePath: 'D:\\Apps\\Kora Portable\\Kora.exe',
      apiBaseUrl: mock.apiBaseUrl,
    });

    const check = await updater.checkForUpdates();
    expect(check.state).toBe('update_ready');
    expect(check.installerFile).toBe('Kora-1.0.99-win-x64-portable.exe');
    expect(check.installerSha256).toBe(
      crypto.createHash('sha256').update(portableBytes).digest('hex')
    );

    const dl = await updater.downloadUpdateToTemp(check);
    expect(dl.installerPath).toBe(
      path.join(backupsDir, 'downloads', 'Kora-1.0.99-win-x64-portable.exe')
    );
    expect(updater.getLastDownloadedInstallerPath()).toBe(dl.installerPath);
    expect(fs.readFileSync(dl.installerPath)).toEqual(portableBytes);
    fs.unlinkSync(dl.installerPath);

    // NSIS fallback script: PID poll, single-quote escaping, interactive --updated (NO silent /S and NO buggy /D=)
    const nsisScript = buildWindowsUpdateScript({
      mode: 'nsis',
      appPid: 4242,
      downloadedExePath: "C:\\Users\\Joep's PC\\AppData\\Kora\\backups\\downloads\\Kora.exe",
      targetExePath: "C:\\Users\\Joep's PC\\AppData\\Local\\Programs\\Kora\\Kora.exe",
      logPath: "C:\\Users\\Joep's PC\\AppData\\Roaming\\Kora\\backups\\last-update.log",
    });
    expect(nsisScript).toContain("C:\\Users\\Joep''s PC\\AppData\\Local\\Programs\\Kora\\Kora.exe");
    expect(nsisScript).toContain('Get-Process -Id $appPid');
    expect(nsisScript).toContain("Start-Process -FilePath $downloadedExePath -ArgumentList '--updated' -PassThru");
    expect(nsisScript).not.toContain('/S');
    expect(nsisScript).not.toContain('/D=');
    expect(nsisScript).not.toContain('timeout /t');
    expect(nsisScript).not.toContain('cmd.exe');

    // Portable script: visible window title, PID + outer wrapper process wait, 40-retry .bak copy, Explorer fallback
    const portableScript = buildWindowsUpdateScript({
      mode: 'portable',
      appPid: 5150,
      downloadedExePath: 'C:\\Temp\\Kora-1.0.99-win-x64-portable.exe',
      targetExePath: 'D:\\Tools\\Kora-win-x64-portable.exe',
      logPath: 'C:\\AppData\\Kora\\backups\\last-update.log',
    });
    expect(portableScript).toContain("$mode = 'portable'");
    expect(portableScript).toContain("$Host.UI.RawUI.WindowTitle = 'Kora Update installeren...'");
    expect(portableScript).toContain('Get-Process -Id $appPid');
    expect(portableScript).toContain('[string]::Equals($_.Path, $targetExePath, [System.StringComparison]::OrdinalIgnoreCase)');
    expect(portableScript).toContain('$bakPath = "$targetExePath.bak"');
    expect(portableScript).toContain('Copy-Item -LiteralPath $downloadedExePath -Destination $targetExePath -Force');
    expect(portableScript).toContain('Start-Process -FilePath $targetExePath');
    expect(portableScript).toContain('Start-Process explorer.exe -ArgumentList');
  });

  it('excludes kora-data/android, image files, and locks from backups and cleans legacy backup android folders', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'kora-data');
    const backupsDir = path.join(root, 'backups');
    fs.mkdirSync(path.join(dataDir, 'agents', 'agent-1'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'android', 'avd', 'Kora_Phone.avd'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'vault.json'), '{"ok":true}');
    fs.writeFileSync(path.join(dataDir, 'agents', 'agent-1', 'info.md'), '# Bram');
    fs.writeFileSync(
      path.join(dataDir, 'android', 'avd', 'Kora_Phone.avd', 'userdata-qemu.img'),
      'HUGE-DISK-IMAGE'
    );
    fs.writeFileSync(
      path.join(dataDir, 'android', 'avd', 'Kora_Phone.avd', 'hardware-qemu.ini.lock'),
      'lock'
    );

    // Simulate legacy pre-update backup that previously included a huge android folder
    const legacyDir = path.join(backupsDir, 'pre-update-2026-01-01T00-00-00-000Z');
    fs.mkdirSync(path.join(legacyDir, 'android', 'sdk'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'android', 'sdk', 'system.img'), 'OLD-ANDROID-IMAGE');

    expect(shouldIncludeInDataBackup(dataDir, path.join(dataDir, 'vault.json'))).toBe(true);
    expect(shouldIncludeInDataBackup(dataDir, path.join(dataDir, 'android', 'avd', 'x.img'))).toBe(
      false
    );

    const syncBackup = createDataBackup(dataDir, backupsDir);
    expect(fs.existsSync(path.join(syncBackup, 'vault.json'))).toBe(true);
    expect(fs.existsSync(path.join(syncBackup, 'agents', 'agent-1', 'info.md'))).toBe(true);
    expect(fs.existsSync(path.join(syncBackup, 'android'))).toBe(false);
    expect(fs.existsSync(path.join(legacyDir, 'android'))).toBe(false);

    const asyncBackup = await createDataBackupAsync(dataDir, backupsDir);
    expect(fs.existsSync(path.join(asyncBackup, 'vault.json'))).toBe(true);
    expect(fs.existsSync(path.join(asyncBackup, 'agents', 'agent-1', 'info.md'))).toBe(true);
    expect(fs.existsSync(path.join(asyncBackup, 'android'))).toBe(false);
  });

  it('retries automatically on transient fetch failed errors, strips auth on redirect, and formats network causes clearly', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'kora-data');
    const backupsDir = path.join(root, 'backups');
    const dataStore = new DataStore(dataDir, new SecretBox(dataDir), false);
    const pat = 'github_pat_retry_test_777';
    dataStore.saveUpdaterConfig({ githubToken: pat });

    const installerBytes = Buffer.from('MZ-RETRY-VERIFIED-INSTALLER');
    const mock = await startMockPrivateGitHub({
      expectedToken: pat,
      latestCommitSha: '1234567890abcdef1234567890abcdef12345678',
      releaseCommitSha: '1234567890abcdef1234567890abcdef12345678',
      installerBytes,
    });

    const resetErr = new TypeError('fetch failed') as TypeError & {
      cause?: { code: string; message: string };
    };
    resetErr.cause = { code: 'ECONNRESET', message: 'socket hang up' };
    expect(formatFetchError(resetErr)).toContain('ECONNRESET');
    expect(formatFetchError(resetErr)).toContain('socket hang up');

    let assetDownloadCalls = 0;
    const updater = new GitHubUpdater({
      dataStore,
      dataDir,
      backupsDir,
      isPackaged: false,
      execPath: process.execPath,
      apiBaseUrl: mock.apiBaseUrl,
      fetchFn: async (url, init) => {
        if (url.includes('/releases/assets/202')) {
          assetDownloadCalls++;
          if (assetDownloadCalls === 1) {
            throw resetErr;
          }
        }
        return globalThis.fetch(url, init);
      },
    });

    const check = await updater.checkForUpdates();
    expect(check.state).toBe('update_ready');

    const dl = await updater.downloadUpdateToTemp(check);
    expect(assetDownloadCalls).toBe(2);
    expect(mock.getCdnSawAuthHeader()).toBe(false);
    expect(fs.readFileSync(dl.installerPath)).toEqual(installerBytes);
    fs.unlinkSync(dl.installerPath);
  });
});

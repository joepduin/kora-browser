import React, { useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  FolderOpen,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  BuildInfo,
  UpdateCheckResult,
  UpdateProgressEvent,
  UpdaterConfig,
} from '../../shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onUpdateAvailabilityChange: (available: boolean) => void;
}

function cleanIpcError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const stripped = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim();
  return stripped || fallback;
}

export const UpdateModal: React.FC<Props> = ({
  open,
  onClose,
  onUpdateAvailabilityChange,
}) => {
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null);
  const [config, setConfig] = useState<UpdaterConfig>({
    repoOwner: 'joepduin',
    repoName: 'kora-browser',
    branch: 'main',
    autoCheckOnStartup: true,
    hasGithubToken: false,
  });

  const [repoOwner, setRepoOwner] = useState('joepduin');
  const [repoName, setRepoName] = useState('kora-browser');
  const [branch, setBranch] = useState('main');
  const [githubToken, setGithubToken] = useState('');
  const [autoCheck, setAutoCheck] = useState(true);

  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [downloadedInstallerPath, setDownloadedInstallerPath] = useState('');
  const [backupNotice, setBackupNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const unsub = window.kora.on.updateProgress((ev) => {
      setProgress(ev);
      if (ev.installerPath) {
        setDownloadedInstallerPath(ev.installerPath);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setBackupNotice('');
    setDownloadedInstallerPath('');
    void (async () => {
      const [bi, cfg] = await Promise.all([
        window.kora.updater.getBuildInfo(),
        window.kora.updater.getConfig(),
      ]);
      setBuildInfo(bi);
      setConfig(cfg);
      setRepoOwner(cfg.repoOwner);
      setRepoName(cfg.repoName);
      setBranch(cfg.branch);
      setAutoCheck(cfg.autoCheckOnStartup);
      setGithubToken('');
    })();
  }, [open]);

  if (!open) return null;

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const saved = await window.kora.updater.saveConfig({
      repoOwner: repoOwner.trim(),
      repoName: repoName.trim(),
      branch: branch.trim() || 'main',
      autoCheckOnStartup: autoCheck,
      githubToken: githubToken.trim() || undefined,
    });
    setConfig(saved);
    setGithubToken('');
  };

  const handleCheck = async () => {
    setErrorMsg('');
    setChecking(true);
    try {
      const saved = await window.kora.updater.saveConfig({
        repoOwner: repoOwner.trim(),
        repoName: repoName.trim(),
        branch: branch.trim() || 'main',
        autoCheckOnStartup: autoCheck,
        githubToken: githubToken.trim() || undefined,
      });
      setConfig(saved);
      setGithubToken('');

      const res = await window.kora.updater.check();
      setCheckResult(res);
      onUpdateAvailabilityChange(res.state === 'update_ready');
    } catch (err) {
      setErrorMsg(cleanIpcError(err, 'Controleren mislukt.'));
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async () => {
    setErrorMsg('');
    setInstalling(true);
    try {
      const res = await window.kora.updater.downloadAndInstall();
      if (res.installerPath) {
        setDownloadedInstallerPath(res.installerPath);
      }
      if (!res.started || res.mode === 'windows_interactive_installer') {
        setBackupNotice(res.message);
      }
    } catch (err) {
      setErrorMsg(cleanIpcError(err, 'Update installeren mislukt.'));
    } finally {
      setInstalling(false);
    }
  };

  const handleManualBackup = async () => {
    setErrorMsg('');
    try {
      const res = await window.kora.updater.createBackup();
      setBackupNotice(`Backup opgeslagen: ${res.backupPath}`);
    } catch (err) {
      setErrorMsg(cleanIpcError(err, 'Backup mislukt.'));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <GitBranch size={18} color="var(--accent-text)" />
            <h2>Updates via Private GitHub</h2>
            {buildInfo && (
              <span className="badge-soft">
                v{buildInfo.version} ({buildInfo.shortSha})
              </span>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div
            style={{
              fontSize: 12.5,
              color: 'var(--text-secondary)',
              background: 'var(--bg-app)',
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              gap: 8,
              alignItems: 'flex-start',
            }}
          >
            <ShieldCheck size={16} color="var(--accent-text)" style={{ marginTop: 2, flexShrink: 0 }} />
            <div>
              <strong>Geschiedenis & gegevens blijven altijd behouden:</strong> alle chats, agents, <code>info.md</code>-dossiers, opgeslagen browser-cookies, API keys en je versleutelde Password Vault staan los van de programmamap in <code>%APPDATA%\Kora</code>. Voor elke update maakt Kora automatisch een extra backup.
            </div>
          </div>

          {errorMsg && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--danger-soft)',
                color: 'var(--danger)',
                fontSize: 13,
              }}
            >
              {errorMsg}
            </div>
          )}

          {backupNotice && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--accent-soft)',
                color: 'var(--accent-text)',
                fontSize: 12.5,
                wordBreak: 'break-all',
              }}
            >
              {backupNotice}
            </div>
          )}

          <div className="form-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: 14 }}>Huidige versie & status</strong>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Geïnstalleerd: v{buildInfo?.version ?? '1.0.0'} · Commit{' '}
                  <code>{buildInfo?.shortSha ?? 'dev'}</code>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleManualBackup()}
                >
                  <Archive size={13} />
                  <span>Nu backup maken</span>
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={checking || installing}
                  onClick={() => void handleCheck()}
                >
                  <RefreshCw size={13} />
                  <span>{checking ? 'Controleren…' : 'Controleer op updates'}</span>
                </button>
              </div>
            </div>

            {checkResult && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-app)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
                    {checkResult.state === 'up_to_date' && (
                      <CheckCircle2 size={15} color="var(--accent-text)" />
                    )}
                    {checkResult.message}
                  </span>
                  {checkResult.latestShortSha && (
                    <span className="badge-soft">{checkResult.latestShortSha}</span>
                  )}
                </div>

                {checkResult.latestCommitMessage && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Laatste commit: {checkResult.latestCommitMessage}
                  </div>
                )}

                {checkResult.state === 'update_ready' && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={installing}
                      onClick={() => void handleInstall()}
                    >
                      <Download size={14} />
                      <span>
                        {installing
                          ? 'Bezig met updaten…'
                          : `Download & installeer (${checkResult.releaseTag || checkResult.latestShortSha})`}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {progress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {progress.message}
                </div>
                {typeof progress.percent === 'number' && (
                  <div
                    style={{
                      height: 6,
                      borderRadius: 999,
                      background: 'var(--bg-elevated)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${progress.percent}%`,
                        height: '100%',
                        background: 'var(--accent)',
                        transition: 'width 150ms ease',
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {downloadedInstallerPath && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    void window.kora.updater.openDownloadedInstaller().then((r) => {
                      if (!r.ok) {
                        setErrorMsg(r.error || 'Kon de gedownloade installer niet openen.');
                      }
                    })
                  }
                >
                  <Download size={13} />
                  <span>Installer handmatig openen</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void window.kora.updater.revealDownloadedInstaller()}
                >
                  <FolderOpen size={13} />
                  <span>Map openen</span>
                </button>
              </div>
            )}
          </div>

          <form onSubmit={(e) => void handleSaveConfig(e)} className="form-card">
            <strong style={{ fontSize: 13.5 }}>Private GitHub koppeling</strong>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Omdat je repository op <strong>Private</strong> staat, is éénmalig een GitHub Personal Access Token (Fine-grained PAT met alleen <em>Contents: Read-only</em> op deze repo) nodig. De token wordt versleuteld opgeslagen met Windows DPAPI.
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label>GitHub Eigenaar</label>
                <input value={repoOwner} onChange={(e) => setRepoOwner(e.target.value)} />
              </div>
              <div className="field">
                <label>Repository naam</label>
                <input value={repoName} onChange={(e) => setRepoName(e.target.value)} />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label>Branch</label>
                <input value={branch} onChange={(e) => setBranch(e.target.value)} />
              </div>
              <div className="field">
                <label>
                  GitHub Token (PAT){' '}
                  {config.hasGithubToken ? `(opgeslagen: ${config.tokenHint})` : ''}
                </label>
                <input
                  type="password"
                  placeholder={config.hasGithubToken ? 'Leeg laten om huidige token te behouden' : 'github_pat_...'}
                  value={githubToken}
                  onChange={(e) => setGithubToken(e.target.value)}
                />
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={autoCheck}
                onChange={(e) => setAutoCheck(e.target.checked)}
              />
              <span>Automatisch controleren op nieuwe commits/updates bij opstarten</span>
            </label>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              {config.hasGithubToken ? (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() =>
                    void window.kora.updater
                      .saveConfig({ clearGithubToken: true })
                      .then(setConfig)
                  }
                >
                  Token wissen
                </button>
              ) : (
                <span />
              )}
              <button type="submit" className="btn-secondary">
                <span>Instellingen opslaan</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

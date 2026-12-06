import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AgentWithInfo,
  VaultCredentialUI,
  VaultScope,
  VaultStatus,
} from '../../shared/types';

interface Props {
  open: boolean;
  agents: AgentWithInfo[];
  onClose: () => void;
  onStatusChange: (status: VaultStatus) => void;
}

export const VaultModal: React.FC<Props> = ({
  open,
  agents,
  onClose,
  onStatusChange,
}) => {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [items, setItems] = useState<VaultCredentialUI[]>([]);
  const [unlockInput, setUnlockInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Master password setup
  const [showMasterSetup, setShowMasterSetup] = useState(false);
  const [newMasterPw, setNewMasterPw] = useState('');
  const [curMasterPw, setCurMasterPw] = useState('');

  // Credential editor
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [domainsText, setDomainsText] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [scope, setScope] = useState<VaultScope>('all');
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [revealedMap, setRevealedMap] = useState<Record<string, string>>({});

  const refresh = async () => {
    const st = await window.kora.vault.getStatus();
    setStatus(st);
    onStatusChange(st);
    const list = await window.kora.vault.list();
    setItems(list);
  };

  useEffect(() => {
    if (open) {
      setErrorMsg('');
      setRevealedMap({});
      void refresh();
    }
  }, [open]);

  if (!open) return null;

  const resetForm = () => {
    setEditingId(undefined);
    setTitle('');
    setDomainsText('');
    setUsername('');
    setPassword('');
    setShowPw(false);
    setScope('all');
    setAllowedAgentIds([]);
    setNotes('');
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      const st = await window.kora.vault.unlock(unlockInput);
      setUnlockInput('');
      setStatus(st);
      onStatusChange(st);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Ontgrendelen mislukt.');
    }
  };

  const handleSaveCred = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await window.kora.vault.save({
        id: editingId,
        title: title.trim(),
        domains: domainsText
          .split(/[,\s]+/)
          .map((d) => d.trim())
          .filter(Boolean),
        username: username.trim(),
        password: password || undefined,
        notes: notes.trim() || undefined,
        scope,
        allowedAgentIds: scope === 'all' ? [] : allowedAgentIds,
      });
      resetForm();
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Opslaan mislukt.');
    }
  };

  const handleToggleReveal = async (id: string) => {
    if (revealedMap[id]) {
      const copy = { ...revealedMap };
      delete copy[id];
      setRevealedMap(copy);
      return;
    }
    try {
      const pw = await window.kora.vault.revealPassword(id);
      setRevealedMap({ ...revealedMap, [id]: pw });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Kan wachtwoord niet tonen.');
    }
  };

  const toggleAgentSelection = (id: string) => {
    if (scope === 'agent') {
      setAllowedAgentIds([id]);
    } else {
      setAllowedAgentIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <KeyRound size={18} color="var(--accent-text)" />
            <h2>Gedeelde Password Vault</h2>
            {status && (
              <span className="badge-soft green">
                <ShieldCheck size={12} />
                {status.encryptionBackend === 'dpapi' ? 'Windows DPAPI' : 'AES-256-GCM'}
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
            }}
          >
            <strong>Zero-Leak beveiliging:</strong> AI-modellen zien alleen titel, domeinen en gebruikersnaam. Wachtwoorden worden uitsluitend lokaal door Kora in de browser ingevuld en gaan nooit naar een API.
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

          {status && !status.unlocked ? (
            <form onSubmit={(e) => void handleUnlock(e)} className="form-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Lock size={16} />
                <strong>Vault ontgrendelen met hoofdwachtwoord</strong>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="password"
                  placeholder="Hoofdwachtwoord…"
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-app)',
                  }}
                />
                <button type="submit" className="btn-primary">
                  <Unlock size={14} />
                  <span>Ontgrendel</span>
                </button>
              </div>
            </form>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowMasterSetup((s) => !s)}
                  >
                    <Lock size={13} />
                    <span>
                      {status?.hasMasterPassword
                        ? 'Hoofdwachtwoord beheren'
                        : 'Optioneel hoofdwachtwoord instellen'}
                    </span>
                  </button>
                  {status?.hasMasterPassword && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void window.kora.vault.lock().then(refresh)}
                    >
                      Vergrendelen
                    </button>
                  )}
                </div>
                <button type="button" className="btn-secondary" onClick={resetForm}>
                  <Plus size={13} />
                  <span>Nieuw item</span>
                </button>
              </div>

              {showMasterSetup && (
                <div className="form-card">
                  <strong style={{ fontSize: 13 }}>Hoofdwachtwoord-laag (optioneel)</strong>
                  <div className="form-grid-2">
                    {status?.hasMasterPassword && (
                      <div className="field">
                        <label>Huidig hoofdwachtwoord</label>
                        <input
                          type="password"
                          value={curMasterPw}
                          onChange={(e) => setCurMasterPw(e.target.value)}
                        />
                      </div>
                    )}
                    <div className="field">
                      <label>Nieuw hoofdwachtwoord (min. 4 tekens)</label>
                      <input
                        type="password"
                        value={newMasterPw}
                        onChange={(e) => setNewMasterPw(e.target.value)}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() =>
                        void window.kora.vault
                          .setMasterPassword(newMasterPw, curMasterPw || undefined)
                          .then(() => {
                            setNewMasterPw('');
                            setCurMasterPw('');
                            setShowMasterSetup(false);
                            return refresh();
                          })
                          .catch((e) => setErrorMsg(e instanceof Error ? e.message : String(e)))
                      }
                    >
                      Hoofdwachtwoord opslaan
                    </button>
                    {status?.hasMasterPassword && (
                      <button
                        type="button"
                        className="btn-danger"
                        onClick={() =>
                          void window.kora.vault
                            .removeMasterPassword(curMasterPw)
                            .then(() => {
                              setCurMasterPw('');
                              setShowMasterSetup(false);
                              return refresh();
                            })
                            .catch((e) => setErrorMsg(e instanceof Error ? e.message : String(e)))
                        }
                      >
                        Hoofdwachtwoord verwijderen
                      </button>
                    )}
                  </div>
                </div>
              )}

              <form onSubmit={(e) => void handleSaveCred(e)} className="form-card">
                <strong style={{ fontSize: 13.5 }}>
                  {editingId ? 'Inloggegevens bewerken' : 'Inloggegevens toevoegen'}
                </strong>

                <div className="form-grid-2">
                  <div className="field">
                    <label>Titel</label>
                    <input
                      required
                      placeholder="Bijv. PanelClix / Survey-account"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Domeinen (komma-gescheiden)</label>
                    <input
                      placeholder="panelclix.nl, survey.example.com"
                      value={domainsText}
                      onChange={(e) => setDomainsText(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label>Gebruikersnaam / E-mail</label>
                    <input
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>
                      Wachtwoord {editingId ? '(leeg laten om te behouden)' : ''}
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        style={{ flex: 1 }}
                        type={showPw ? 'text' : 'password'}
                        required={!editingId}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setShowPw((s) => !s)}
                      >
                        {showPw ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="field">
                  <label>Delen met agents</label>
                  <select
                    value={scope}
                    onChange={(e) => {
                      const next = e.target.value as VaultScope;
                      setScope(next);
                      if (next === 'agent' && agents[0] && allowedAgentIds.length === 0) {
                        setAllowedAgentIds([agents[0].profile.id]);
                      }
                    }}
                  >
                    <option value="all">Gedeeld met alle agents</option>
                    <option value="selected">Gedeeld met geselecteerde agents</option>
                    <option value="agent">Privé voor één specifieke agent</option>
                  </select>
                </div>

                {scope !== 'all' && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {agents.map((ag) => {
                      const checked = allowedAgentIds.includes(ag.profile.id);
                      return (
                        <label
                          key={ag.profile.id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '5px 9px',
                            borderRadius: 8,
                            border: '1px solid var(--border-subtle)',
                            background: checked ? 'var(--accent-soft)' : 'var(--bg-app)',
                            fontSize: 12.5,
                          }}
                        >
                          <input
                            type={scope === 'agent' ? 'radio' : 'checkbox'}
                            checked={checked}
                            onChange={() => toggleAgentSelection(ag.profile.id)}
                          />
                          <span>{ag.profile.name}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  {editingId && (
                    <button type="button" className="btn-secondary" onClick={resetForm}>
                      Annuleren
                    </button>
                  )}
                  <button type="submit" className="btn-primary">
                    <span>{editingId ? 'Wijzigingen opslaan' : 'Opslaan in Vault'}</span>
                  </button>
                </div>
              </form>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {items.map((item) => (
                  <div key={item.id} className="list-card">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong>{item.title}</strong>
                        <span className="badge-soft">
                          {item.scope === 'all'
                            ? 'Alle agents'
                            : item.scope === 'agent'
                              ? '1 agent'
                              : `${item.allowedAgentIds.length} agents`}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {item.username} · {item.domains.join(', ') || 'alle domeinen'}
                      </div>
                      {revealedMap[item.id] && (
                        <div
                          style={{
                            marginTop: 4,
                            fontFamily: 'var(--font-mono)',
                            fontSize: 12,
                            color: 'var(--accent-text)',
                          }}
                        >
                          Wachtwoord: {revealedMap[item.id]}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => void handleToggleReveal(item.id)}
                      >
                        {revealedMap[item.id] ? 'Verberg' : 'Toon'}
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          setEditingId(item.id);
                          setTitle(item.title);
                          setDomainsText(item.domains.join(', '));
                          setUsername(item.username);
                          setPassword('');
                          setScope(item.scope);
                          setAllowedAgentIds(item.allowedAgentIds);
                          setNotes(item.notes || '');
                        }}
                      >
                        Bewerk
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() =>
                          void window.kora.vault.delete(item.id).then(refresh)
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

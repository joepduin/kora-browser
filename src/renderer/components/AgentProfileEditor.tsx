import React, { useEffect, useRef, useState } from 'react';
import { Download, FileText, Save, Trash2, Upload } from 'lucide-react';
import { DEFAULT_AGENT_INFO_TEMPLATE } from '../../shared/presets';
import type { AgentProfile, ProviderConfig } from '../../shared/types';

interface Props {
  profile: AgentProfile;
  infoMarkdown: string;
  providers: ProviderConfig[];
  canDelete: boolean;
  onSaveProfile: (patch: Partial<AgentProfile>) => Promise<void>;
  onSaveInfo: (markdown: string) => Promise<void>;
  onDeleteAgent: () => Promise<void>;
}

export const AgentProfileEditor: React.FC<Props> = ({
  profile,
  infoMarkdown,
  providers,
  canDelete,
  onSaveProfile,
  onSaveInfo,
  onDeleteAgent,
}) => {
  const [name, setName] = useState(profile.name);
  const [role, setRole] = useState(profile.role);
  const [instructions, setInstructions] = useState(profile.instructions);
  const [speedMode, setSpeedMode] = useState(profile.speedMode);
  const [autoSaveFacts, setAutoSaveFacts] = useState(profile.autoSaveFacts);
  const [startupUrl, setStartupUrl] = useState(profile.startupUrl || '');
  const [providerId, setProviderId] = useState(profile.providerId || '');
  const [workerModel, setWorkerModel] = useState(profile.workerModel || '');
  const [dualModelEnabled, setDualModelEnabled] = useState(profile.dualModelEnabled);
  const [strongProviderId, setStrongProviderId] = useState(profile.strongProviderId || '');
  const [strongModel, setStrongModel] = useState(profile.strongModel || '');
  const [infoDraft, setInfoDraft] = useState(infoMarkdown);
  const [savedFeedback, setSavedFeedback] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setName(profile.name);
    setRole(profile.role);
    setInstructions(profile.instructions);
    setSpeedMode(profile.speedMode);
    setAutoSaveFacts(profile.autoSaveFacts);
    setStartupUrl(profile.startupUrl || '');
    setProviderId(profile.providerId || '');
    setWorkerModel(profile.workerModel || '');
    setDualModelEnabled(profile.dualModelEnabled);
    setStrongProviderId(profile.strongProviderId || '');
    setStrongModel(profile.strongModel || '');
  }, [profile]);

  useEffect(() => {
    setInfoDraft(infoMarkdown);
  }, [infoMarkdown, profile.id]);

  const activeProvider =
    providers.find((p) => p.id === providerId) ?? providers[0];
  const strongProvider =
    providers.find((p) => p.id === (strongProviderId || providerId)) ?? providers[0];

  const handleSaveAll = async () => {
    await onSaveProfile({
      name: name.trim() || profile.name,
      role: role.trim(),
      instructions: instructions.trim(),
      speedMode,
      autoSaveFacts,
      startupUrl: startupUrl.trim() || 'about:blank',
      providerId: providerId || undefined,
      workerModel: workerModel || undefined,
      dualModelEnabled,
      strongProviderId: strongProviderId || undefined,
      strongModel: strongModel || undefined,
    });
    await onSaveInfo(infoDraft);
    setSavedFeedback('Opgeslagen');
    setTimeout(() => setSavedFeedback(''), 2000);
  };

  const handleExportMd = () => {
    const blob = new Blob([infoDraft], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-info.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportMd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setInfoDraft(text);
    e.target.value = '';
  };

  return (
    <div className="profile-editor-scroll">
      <div className="form-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>Agent Profiel & Gedrag</strong>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {savedFeedback && (
              <span className="badge-soft green">{savedFeedback}</span>
            )}
            <button type="button" className="btn-primary" onClick={() => void handleSaveAll()}>
              <Save size={14} />
              <span>Alles opslaan</span>
            </button>
          </div>
        </div>

        <div className="form-grid-2">
          <div className="field">
            <label>Naam</label>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label>Rol / Persona-samenvatting</label>
            <input value={role} onChange={(e) => setRole(e.target.value)} />
          </div>
        </div>

        <div className="form-grid-2">
          <div className="field">
            <label>Browser-snelheid & Anti-speeder</label>
            <select
              value={speedMode}
              onChange={(e) => setSpeedMode(e.target.value as typeof speedMode)}
            >
              <option value="balanced">Anti-speeder (aanbevolen — slimme leestijd per vraag)</option>
              <option value="fast">Snel (minimale wachttijd — snelle cursor)</option>
              <option value="natural">Natuurlijk (extra rustig menselijk tempo)</option>
            </select>
          </div>
          <div className="field">
            <label>Start-URL voor nieuwe browser-sessie</label>
            <input
              value={startupUrl}
              placeholder="about:blank of https://..."
              onChange={(e) => setStartupUrl(e.target.value)}
            />
          </div>
        </div>

        <div className="form-grid-2">
          <div className="field">
            <label>Standaard provider (worker)</label>
            <select
              value={providerId}
              onChange={(e) => {
                setProviderId(e.target.value);
                const p = providers.find((x) => x.id === e.target.value);
                if (p?.models[0]) setWorkerModel(p.models[0]);
              }}
            >
              <option value="">Globaal standaard gebruiken</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Worker model (standaard stappen)</label>
            <select value={workerModel} onChange={(e) => setWorkerModel(e.target.value)}>
              <option value="">Globaal standaardmodel</option>
              {(activeProvider?.models ?? []).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={dualModelEnabled}
            onChange={(e) => setDualModelEnabled(e.target.checked)}
          />
          <span>
            <strong>Dual-model escalatie:</strong> gebruik sterk/vision model alleen bij screenshots of vastlopers
          </span>
        </label>

        {dualModelEnabled && (
          <div className="form-grid-2">
            <div className="field">
              <label>Sterk / Vision provider</label>
              <select
                value={strongProviderId}
                onChange={(e) => setStrongProviderId(e.target.value)}
              >
                <option value="">Zelfde als worker provider</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Sterk / Vision model</label>
              <select value={strongModel} onChange={(e) => setStrongModel(e.target.value)}>
                <option value="">Standaard sterk model</option>
                {(strongProvider?.models ?? []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={autoSaveFacts}
            onChange={(e) => setAutoSaveFacts(e.target.checked)}
          />
          <span>
            Nieuwe bedachte persona-feiten automatisch direct opslaan in <code>info.md</code>
          </span>
        </label>

        <div className="field">
          <label>Systeeminstructies</label>
          <textarea
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </div>
      </div>

      <div className="form-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 14 }}>Info-bestand (<code>info.md</code>)</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="mini-btn"
              onClick={() => setInfoDraft(DEFAULT_AGENT_INFO_TEMPLATE)}
            >
              <FileText size={11} style={{ marginRight: 4 }} />
              Sjabloon
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={11} style={{ marginRight: 4 }} />
              Importeer .md
            </button>
            <button type="button" className="mini-btn" onClick={handleExportMd}>
              <Download size={11} style={{ marginRight: 4 }} />
              Exporteer .md
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.txt"
              style={{ display: 'none' }}
              onChange={(e) => void handleImportMd(e)}
            />
          </div>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          Alle persoonsgegevens, werk, voorkeuren en automatisch geleerde survey-feiten van deze agent.
        </div>
        <textarea
          className="info-md-textarea"
          value={infoDraft}
          onChange={(e) => setInfoDraft(e.target.value)}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          {canDelete ? (
            <button
              type="button"
              className="btn-danger"
              onClick={() => void onDeleteAgent()}
            >
              <Trash2 size={13} />
              <span>Agent verwijderen</span>
            </button>
          ) : (
            <span />
          )}
          <button type="button" className="btn-primary" onClick={() => void handleSaveAll()}>
            <Save size={14} />
            <span>Profiel & Info opslaan</span>
          </button>
        </div>
      </div>
    </div>
  );
};

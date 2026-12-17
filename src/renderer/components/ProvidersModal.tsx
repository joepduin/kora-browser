import React, { useEffect, useState } from 'react';
import { CheckCircle2, Plus, ServerCog, Trash2, Wifi, X } from 'lucide-react';
import { PROVIDER_PRESETS } from '../../shared/presets';
import type {
  AppSettings,
  ProviderConfig,
  ProviderPresetId,
} from '../../shared/types';

interface Props {
  open: boolean;
  providers: ProviderConfig[];
  settings: AppSettings;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

export const ProvidersModal: React.FC<Props> = ({
  open,
  providers,
  settings,
  onClose,
  onChanged,
}) => {
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('OpenAI');
  const [preset, setPreset] = useState<ProviderPresetId>('openai');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [modelsText, setModelsText] = useState('gpt-4.1-mini, gpt-4.1');
  const [enabled, setEnabled] = useState(true);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (open && providers[0] && !editingId) {
      loadProvider(providers[0]);
    }
  }, [open]);

  if (!open) return null;

  const loadProvider = (p: ProviderConfig) => {
    setEditingId(p.id);
    setName(p.name);
    setPreset(p.preset);
    setBaseUrl(p.baseUrl);
    setApiKey('');
    setModelsText(p.models.join(', '));
    setEnabled(p.enabled);
    setTestResult(null);
  };

  const applyPreset = (presetId: ProviderPresetId) => {
    const found = PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setEditingId(undefined);
    setPreset(found.id);
    setName(found.name);
    setBaseUrl(found.baseUrl);
    setApiKey('');
    setModelsText(found.defaultModels.join(', '));
    setEnabled(true);
    setTestResult(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const models = modelsText
      .split(/[,\n]+/)
      .map((m) => m.trim())
      .filter(Boolean);
    const saved = await window.kora.providers.save({
      id: editingId,
      name: name.trim(),
      preset,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim() || undefined,
      models,
      enabled,
    });
    setEditingId(saved.id);
    setApiKey('');
    await onChanged();
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.kora.providers.test({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        existingProviderId: editingId,
      });
      setTestResult({ ok: res.ok, msg: res.message });
      if (res.ok && res.models && res.models.length > 0 && !modelsText.trim()) {
        setModelsText(res.models.slice(0, 8).join(', '));
      }
    } finally {
      setTesting(false);
    }
  };

  const allModels = providers
    .filter((p) => p.enabled)
    .flatMap((p) => p.models.map((m) => ({ providerId: p.id, providerName: p.name, model: m })));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ServerCog size={18} color="var(--accent-text)" />
            <h2>OpenAI-Compatible API & Modellen</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
              Nieuwe provider via preset toevoegen:
            </div>
            <div className="preset-grid">
              {PROVIDER_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  className="preset-pill"
                  onClick={() => applyPreset(pr.id)}
                >
                  + {pr.name}
                </button>
              ))}
            </div>
            <div
              style={{
                marginTop: 8,
                fontSize: 12,
                padding: '8px 11px',
                borderRadius: 9,
                background: 'var(--success-soft)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <strong style={{ color: 'var(--success)' }}>Aanbevolen voor surveys:</strong>{' '}
              DeepSeek preset met <code style={{ fontSize: 11.5 }}>deepseek-flash</code> (native
              vision, 98% cache-korting $0,003/1M & adaptieve thinking-mode).
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {providers.map((p) => (
              <div
                key={p.id}
                className={`list-card ${editingId === p.id ? 'selected' : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => loadProvider(p)}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong>{p.name}</strong>
                    {p.hasApiKey ? (
                      <span className="badge-soft green">Key: {p.apiKeyHint}</span>
                    ) : (
                      <span className="badge-soft">Geen API key</span>
                    )}
                    {settings.activeProviderId === p.id && (
                      <span className="badge-soft green">Standaard</span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {p.baseUrl} · {p.models.slice(0, 3).join(', ')}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {settings.activeProviderId !== p.id && (
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void window.kora.settings
                          .update({
                            activeProviderId: p.id,
                            defaultModel: p.models[0] || settings.defaultModel,
                          })
                          .then(onChanged);
                      }}
                    >
                      Als standaard
                    </button>
                  )}
                  {providers.length > 1 && (
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void window.kora.providers.delete(p.id).then(onChanged);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={(e) => void handleSave(e)} className="form-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13.5 }}>
                {editingId ? `Provider bewerken: ${name}` : `Nieuwe provider: ${name}`}
              </strong>
              <button
                type="button"
                className="mini-btn"
                onClick={() => applyPreset('custom')}
              >
                <Plus size={11} style={{ marginRight: 3 }} />
                Leeg formulier
              </button>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label>Naam</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="field">
                <label>OpenAI-compatible Base URL</label>
                <input
                  required
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label>
                  API Key {editingId ? '(leeg laten om huidige versleutelde key te houden)' : ''}
                </label>
                <input
                  type="password"
                  placeholder="sk-..."
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Beschikbare modellen (komma-gescheiden)</label>
                <input
                  value={modelsText}
                  onChange={(e) => setModelsText(e.target.value)}
                />
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Provider ingeschakeld</span>
            </label>

            {testResult && (
              <div
                style={{
                  fontSize: 12.5,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: testResult.ok ? 'var(--accent-soft)' : 'var(--danger-soft)',
                  color: testResult.ok ? 'var(--accent-text)' : 'var(--danger)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {testResult.ok && <CheckCircle2 size={14} />}
                <span>{testResult.msg}</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={testing}
                onClick={() => void handleTest()}
              >
                <Wifi size={14} />
                <span>{testing ? 'Testen…' : 'Verbinding testen'}</span>
              </button>
              <button type="submit" className="btn-primary">
                <span>Provider opslaan</span>
              </button>
            </div>
          </form>

          {allModels.length > 0 && (
            <div className="form-card">
              <strong style={{ fontSize: 13 }}>Globale standaardmodellen</strong>
              <div className="form-grid-2">
                <div className="field">
                  <label>Standaard worker model</label>
                  <select
                    value={settings.defaultModel}
                    onChange={(e) =>
                      void window.kora.settings
                        .update({ defaultModel: e.target.value })
                        .then(onChanged)
                    }
                  >
                    {allModels.map((m) => (
                      <option key={`${m.providerId}-${m.model}`} value={m.model}>
                        {m.model} ({m.providerName})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Standaard sterk/vision model (voor Dual-Model)</label>
                  <select
                    value={settings.defaultStrongModel || ''}
                    onChange={(e) =>
                      void window.kora.settings
                        .update({ defaultStrongModel: e.target.value })
                        .then(onChanged)
                    }
                  >
                    <option value="">Zelfde als worker</option>
                    {allModels.map((m) => (
                      <option key={`strong-${m.providerId}-${m.model}`} value={m.model}>
                        {m.model} ({m.providerName})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

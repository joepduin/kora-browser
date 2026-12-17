import React, { useState } from 'react';
import { Bot, X } from 'lucide-react';
import {
  DEFAULT_AGENT_INFO_TEMPLATE,
  DEFAULT_AGENT_INSTRUCTIONS,
} from '../../shared/presets';
import type { AgentSpeedMode } from '../../shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreate: (input: {
    name: string;
    role: string;
    speedMode: AgentSpeedMode;
    instructions: string;
    infoMarkdown: string;
  }) => Promise<void>;
}

export const NewAgentModal: React.FC<Props> = ({ open, onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [role, setRole] = useState('Survey-respondent & browser-agent');
  const [speedMode, setSpeedMode] = useState<AgentSpeedMode>('balanced');
  const [useTemplate, setUseTemplate] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onCreate({
        name: name.trim(),
        role: role.trim(),
        speedMode,
        instructions: DEFAULT_AGENT_INSTRUCTIONS,
        infoMarkdown: useTemplate
          ? DEFAULT_AGENT_INFO_TEMPLATE.replace(/Bram van Dijk/g, name.trim())
          : `# Persoonsdossier — ${name.trim()}\n\n## Basisgegevens\n- Naam: ${name.trim()}\n\n## Geleerde feiten\n`,
      });
      setName('');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 480 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Bot size={18} color="var(--accent-text)" />
            <h2>Nieuwe Browser-Agent</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="modal-body">
          <div className="field">
            <label>Naam van agent / persona</label>
            <input
              required
              autoFocus
              placeholder="Bijv. Lisa de Vries"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Rol</label>
            <input value={role} onChange={(e) => setRole(e.target.value)} />
          </div>

          <div className="field">
            <label>Survey-tempo</label>
            <select
              value={speedMode}
              onChange={(e) => setSpeedMode(e.target.value as AgentSpeedMode)}
            >
              <option value="balanced">Anti-speeder (aanbevolen — natuurlijke leestijd)</option>
              <option value="fast">Snel (minimale wachttijd)</option>
              <option value="natural">Natuurlijk (extra rustig tempo)</option>
            </select>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={useTemplate}
              onChange={(e) => setUseTemplate(e.target.checked)}
            />
            <span>Vul start-dossier (<code>info.md</code>) met Nederlands persona-sjabloon</span>
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="btn-secondary" onClick={onClose}>
              Annuleren
            </button>
            <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
              <span>Agent aanmaken</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

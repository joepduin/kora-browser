import React, { useState } from 'react';
import { BookmarkCheck, Pencil, Undo2 } from 'lucide-react';
import type { MemoryUpdateRecord } from '../../shared/types';

interface Props {
  record: MemoryUpdateRecord;
  onEdit: (factId: string, newFact: string) => Promise<void>;
  onUndo: (factId: string) => Promise<void>;
}

export const MemoryCard: React.FC<Props> = ({ record, onEdit, onUndo }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(record.fact);
  const [busy, setBusy] = useState(false);

  const handleSave = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      await onEdit(record.factId, draft.trim());
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    setBusy(true);
    try {
      await onUndo(record.factId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`memory-card ${record.status === 'undone' ? 'undone' : ''}`}>
      <div className="memory-card-top">
        <div className="memory-card-label">
          <BookmarkCheck size={14} />
          <span>
            {record.status === 'undone'
              ? `Teruggedraaid uit info.md (${record.category})`
              : `Opgeslagen in info.md · ${record.category}`}
          </span>
        </div>
        {record.status !== 'undone' && !editing && (
          <div className="memory-card-actions">
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                setDraft(record.fact);
                setEditing(true);
              }}
              disabled={busy}
            >
              <Pencil size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Bewerken
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => void handleUndo()}
              disabled={busy}
            >
              <Undo2 size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Ongedaan maken
            </button>
          </div>
        )}
      </div>

      {editing ? (
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            style={{
              flex: 1,
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-app)',
              fontSize: 12.5,
            }}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ height: 28, fontSize: 12, padding: '0 10px' }}
            onClick={() => void handleSave()}
            disabled={busy}
          >
            Opslaan
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={() => setEditing(false)}
            disabled={busy}
          >
            Annuleer
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>{record.fact}</div>
      )}
    </div>
  );
};

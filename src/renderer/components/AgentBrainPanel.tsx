import React, { useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Clock,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AgentBrainData,
  LearnedLessonCategory,
  SurveyOutcome,
} from '../../shared/types';

interface AgentBrainPanelProps {
  agentName: string;
  brain: AgentBrainData;
  onAddLesson: (input: {
    domain: string;
    category: LearnedLessonCategory;
    lesson: string;
  }) => Promise<void>;
  onDeleteLesson: (lessonId: string) => Promise<void>;
}

const CATEGORY_LABELS: Record<LearnedLessonCategory, string> = {
  auto_advance: 'Auto-doorgaan',
  navigation: 'Navigatie',
  screener: 'Voorvragen',
  widget: 'Widgets & Slepen',
  consistency: 'Consistentie',
  trap: 'Valkuilen',
  general: 'Algemeen',
};

const SOURCE_LABELS: Record<'auto' | 'agent' | 'user', string> = {
  auto: 'Auto',
  agent: 'Zelf geleerd',
  user: 'Handmatig',
};

const OUTCOME_BADGE: Record<
  SurveyOutcome,
  { label: string; cls: string }
> = {
  completed: { label: 'Voltooid', cls: 'success' },
  screenout: { label: 'Screenout', cls: 'warning' },
  quota_full: { label: 'Quotum vol', cls: 'warning' },
  abandoned: { label: 'Afgebroken', cls: 'danger' },
};

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const AgentBrainPanel: React.FC<AgentBrainPanelProps> = ({
  agentName,
  brain,
  onAddLesson,
  onDeleteLesson,
}) => {
  const [domainInput, setDomainInput] = useState('global');
  const [categoryInput, setCategoryInput] = useState<LearnedLessonCategory>('screener');
  const [lessonInput, setLessonInput] = useState('');
  const [busy, setBusy] = useState(false);

  const decidedRuns =
    brain.stats.completed + brain.stats.screenouts + brain.stats.quotaFull;
  const successRate =
    decidedRuns > 0
      ? `${Math.round((brain.stats.completed / decidedRuns) * 100)}%`
      : '—';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lessonInput.trim();
    if (!cleaned || busy) return;
    setBusy(true);
    try {
      await onAddLesson({
        domain: domainInput.trim() || 'global',
        category: categoryInput,
        lesson: cleaned,
      });
      setLessonInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="profile-editor-scroll">
      <div className="form-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Brain size={15} />
            <strong style={{ fontSize: 14 }}>Zelf-lerend Survey Brein · {agentName}</strong>
          </div>
          <span className="badge-soft">{brain.stats.totalRuns} runs</span>
        </div>

        <div className="brain-kpi-grid">
          <div className="brain-kpi">
            <span className="brain-kpi-val">{brain.stats.completed}</span>
            <span className="brain-kpi-label">Voltooid</span>
          </div>
          <div className="brain-kpi">
            <span className="brain-kpi-val">{brain.stats.screenouts + brain.stats.quotaFull}</span>
            <span className="brain-kpi-label">Screenouts</span>
          </div>
          <div className="brain-kpi">
            <span className="brain-kpi-val">{successRate}</span>
            <span className="brain-kpi-label">Slagingskans</span>
          </div>
          <div className="brain-kpi">
            <span className="brain-kpi-val">{brain.lessons.length}</span>
            <span className="brain-kpi-label">Geleerde lessen</span>
          </div>
        </div>
      </div>

      <div className="form-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Sparkles size={14} />
            <strong style={{ fontSize: 13.5 }}>Geleerde website- & survey-lessen</strong>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Automatisch actief op matching domeinen
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="form-grid-2">
            <div className="field">
              <label>Domein (of "global")</label>
              <input
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="bijv. primeopinion.com of global"
              />
            </div>
            <div className="field">
              <label>Categorie</label>
              <select
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value as LearnedLessonCategory)}
              >
                {(Object.keys(CATEGORY_LABELS) as LearnedLessonCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              value={lessonInput}
              onChange={(e) => setLessonInput(e.target.value)}
              placeholder="Nieuwe regel of inzicht toevoegen voor deze agent…"
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                fontSize: 12.5,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              className="btn-primary"
              disabled={!lessonInput.trim() || busy}
            >
              <Plus size={13} />
              <span>Toevoegen</span>
            </button>
          </div>
        </form>

        {brain.lessons.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: '6px 2px' }}>
            Nog geen site-lessen opgeslagen. Kora leert automatisch bij na elke auto-advance, screenout of nieuw ontdekt patroon.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {brain.lessons.map((lesson) => (
              <div key={lesson.id} className="lesson-card">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="lesson-meta">
                    <span className="badge-soft active-pill">{lesson.domain}</span>
                    <span className="badge-soft">{CATEGORY_LABELS[lesson.category] || lesson.category}</span>
                    <span className="badge-soft">{SOURCE_LABELS[lesson.source]}</span>
                    {lesson.confidence > 1 && (
                      <span className="badge-soft tabular-nums">×{lesson.confidence}</span>
                    )}
                  </div>
                  <div className="lesson-text">{lesson.lesson}</div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  title="Les verwijderen"
                  onClick={() => void onDeleteLesson(lesson.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="form-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Clock size={14} />
          <strong style={{ fontSize: 13.5 }}>Recente enquête-runs</strong>
        </div>

        {brain.history.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: '4px 2px' }}>
            Nog geen afgeronde enquêtes geregistreerd.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {brain.history.slice(0, 12).map((run) => {
              const badge = OUTCOME_BADGE[run.outcome] || OUTCOME_BADGE.completed;
              return (
                <div key={run.id} className="run-history-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 560,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {run.title || run.domain}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }} className="tabular-nums">
                      {run.domain} · {run.stepsCount} stappen · {formatDuration(run.durationMs)}
                    </div>
                  </div>
                  <span className={`badge-soft ${badge.cls}`}>
                    {run.outcome === 'completed' ? (
                      <CheckCircle2 size={11} />
                    ) : (
                      <ShieldAlert size={11} />
                    )}
                    <span>{badge.label}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

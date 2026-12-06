import React, { useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  XCircle,
} from 'lucide-react';
import type { ToolStepRecord } from '../../shared/types';

export const StepTimeline: React.FC<{
  steps: ToolStepRecord[];
  running?: boolean;
}> = ({ steps, running }) => {
  const [expanded, setExpanded] = useState(Boolean(running));

  if (!steps || steps.length === 0) return null;

  const totalTokens = steps.reduce((acc, s) => acc + (s.tokensUsed ?? 0), 0);
  const lastStep = steps[steps.length - 1];

  return (
    <div className="step-timeline">
      <button
        type="button"
        className="step-timeline-toggle"
        onClick={() => setExpanded((e) => !e)}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <strong>{steps.length}</strong>{' '}
          {steps.length === 1 ? 'browser-stap' : 'browser-stappen'}
          {!expanded && lastStep ? ` · ${lastStep.summary}` : ''}
        </span>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          {totalTokens > 0 ? `~${totalTokens.toLocaleString('nl-NL')} tok` : ''}
        </span>
      </button>

      {expanded && (
        <div className="step-list">
          {steps.map((step) => (
            <div key={step.id} className="step-item">
              {step.ok ? (
                <CheckCircle2 size={13} color="var(--accent-text)" />
              ) : (
                <XCircle size={13} color="var(--danger)" />
              )}
              <span className="step-badge">{step.toolName}</span>
              {step.screenshotPreview && (
                <Camera size={12} color="var(--info)" aria-label="Screenshot" />
              )}
              <span className="step-summary" title={step.summary}>
                {step.summary}
              </span>
              <span className="step-dur">{step.durationMs}ms</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

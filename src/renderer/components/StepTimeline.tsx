import React, { useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  X,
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
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span className="step-count-label">
            {steps.length} {steps.length === 1 ? 'stap' : 'stappen'}
          </span>
          {!expanded && lastStep && (
            <span className="step-preview-tail">· {lastStep.summary}</span>
          )}
        </span>
        {totalTokens > 0 && (
          <span className="step-dur">~{totalTokens.toLocaleString('nl-NL')} tok</span>
        )}
      </button>

      {expanded && (
        <div className="step-list">
          {steps.map((step) => (
            <div key={step.id} className="step-item">
              <span className={`step-icon ${step.ok ? 'ok' : 'err'}`}>
                {step.ok ? <Check size={11} /> : <X size={11} />}
              </span>
              <span className="step-badge">{step.toolName}</span>
              {step.screenshotPreview && (
                <Camera size={12} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} aria-label="Screenshot" />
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

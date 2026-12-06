import React, { useState } from 'react';
import {
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Globe,
  HelpCircle,
  KeyRound,
  Layers,
  ListChecks,
  MousePointerClick,
  X,
} from 'lucide-react';
import type { ToolStepRecord } from '../../shared/types';

function renderToolIcon(toolName: string): React.ReactNode {
  switch (toolName) {
    case 'navigate':
      return <Globe size={11} />;
    case 'batch_actions':
      return <ListChecks size={11} />;
    case 'fill_credential':
      return <KeyRound size={11} />;
    case 'save_memory':
    case 'save_survey_learning':
      return <Brain size={11} />;
    case 'tab_manage':
      return <Layers size={11} />;
    case 'capture_screenshot':
      return <Camera size={11} />;
    case 'ask_user':
      return <HelpCircle size={11} />;
    case 'finish_task':
      return <CheckCircle2 size={11} />;
    default:
      return <MousePointerClick size={11} />;
  }
}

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
          {running && (
            <span className="step-live-pill">
              <span className="status-dot running" />
              <span>Bezig · stap {Math.max(1, steps.length)}</span>
            </span>
          )}
          {!expanded && lastStep && (
            <span className="step-preview-tail">· {lastStep.summary}</span>
          )}
        </span>
        {totalTokens > 0 && (
          <span className="step-dur tabular-nums">~{totalTokens.toLocaleString('nl-NL')} tok</span>
        )}
      </button>

      {expanded && (
        <div className="step-list">
          {steps.map((step) => (
            <div key={step.id} className="step-item">
              <span className={`step-icon ${step.ok ? 'ok' : 'err'}`}>
                {step.ok ? <Check size={11} /> : <X size={11} />}
              </span>
              <span
                className="step-badge"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                {renderToolIcon(step.toolName)}
                <span>{step.toolName}</span>
              </span>
              {step.screenshotPreview && (
                <Camera size={12} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} aria-label="Screenshot" />
              )}
              <span className="step-summary" title={step.summary}>
                {step.summary}
              </span>
              <span className="step-dur tabular-nums">{step.durationMs}ms</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

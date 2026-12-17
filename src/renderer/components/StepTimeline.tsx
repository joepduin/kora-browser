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
  Zap,
} from 'lucide-react';
import type { ToolStepRecord } from '../../shared/types';

function renderToolIcon(toolName: string): React.ReactNode {
  switch (toolName) {
    case 'local_fast_path':
      return <Zap size={11} />;
    case 'navigate':
      return <Globe size={11} />;
    case 'batch_actions':
      return <ListChecks size={11} />;
    case 'fill_credential':
      return <KeyRound size={11} />;
    case 'save_persona_fact':
    case 'save_survey_learning':
    case 'save_memory':
      return <Brain size={11} />;
    case 'tab_manage':
      return <Layers size={11} />;
    case 'inspect_page':
    case 'capture_screenshot':
      return <Camera size={11} />;
    case 'request_user_help':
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
  const fastPathCount = steps.filter((s) => s.localFastPath).length;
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
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {fastPathCount > 0 && (
            <span className="step-chip fastpath">{fastPathCount}× lokaal</span>
          )}
          {totalTokens > 0 && (
            <span className="step-dur tabular-nums">~{totalTokens.toLocaleString('nl-NL')} tok</span>
          )}
        </span>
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
                <span>{step.toolName === 'local_fast_path' ? 'lokaal' : step.toolName}</span>
              </span>
              {step.localFastPath && <span className="step-chip fastpath">0 tok</span>}
              {step.thinkingUsed && <span className="step-chip thinking">Thinking</span>}
              {step.tileCount && step.tileCount > 1 ? (
                <span className="step-chip vision">Vision · {step.tileCount}</span>
              ) : (
                step.screenshotPreview && (
                  <span className="step-chip vision">Vision</span>
                )
              )}
              <span className="step-summary" title={step.summary}>
                {step.summary}
              </span>
              <span className="step-dur tabular-nums">{(step.durationMs / 1000).toFixed(1)}s</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Brain,
  Coins,
  KeyRound,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  UserCog,
} from 'lucide-react';
import type {
  AgentBrainData,
  AgentProfile,
  AgentStatus,
  ChatMessage,
  ChatMode,
  ChatSession,
  ProviderConfig,
} from '../../shared/types';
import { MarkdownView } from './MarkdownView';
import { MemoryCard } from './MemoryCard';
import { StepTimeline } from './StepTimeline';

interface ChatPanelProps {
  chat: ChatSession | null;
  agentProfile: AgentProfile | null;
  agentStatus: AgentStatus;
  statusDetail?: string;
  agentBrain?: AgentBrainData;
  agentProgress?: string;
  runStartedAt?: number;
  providers: ProviderConfig[];
  defaultProviderId: string | null;
  defaultModel: string;
  browserPaneVisible: boolean;
  onToggleBrowserPane: () => void;
  onOpenProfileTab: () => void;
  onOpenBrainTab?: () => void;
  onChangeMode: (mode: ChatMode) => void;
  onSendMessage: (content: string, providerId?: string, model?: string) => Promise<void>;
  onPauseAgent: () => void;
  onResumeAgent: (note?: string) => void;
  onStopAgent: () => void;
  onEditFact: (messageId: string, factId: string, newFact: string) => Promise<void>;
  onUndoFact: (messageId: string, factId: string) => Promise<void>;
}

interface QuickPromptCard {
  label: string;
  desc: string;
  prompt: string;
  kind: 'survey' | 'vault' | 'tabs' | 'profile' | 'general';
}

const AGENT_QUICK_PROMPTS: QuickPromptCard[] = [
  {
    label: 'Survey invullen',
    desc: 'Consistent invullen, controles doorzien en helemaal afronden',
    kind: 'survey',
    prompt:
      'Open de survey-pagina, lees alle vragen goed en vul ze consequent in op basis van mijn info-bestand. Sla belangrijke nieuwe feiten direct op.',
  },
  {
    label: 'Vault inloggen',
    desc: 'Veilig en direct aanmelden via je opgeslagen Password Vault',
    kind: 'vault',
    prompt:
      'Log in op deze website met het bijbehorende account uit mijn Password Vault en ga daarna verder.',
  },
  {
    label: 'Tabbladen vergelijken',
    desc: 'Meerdere pagina’s naast elkaar analyseren en samenvatten',
    kind: 'tabs',
    prompt:
      'Open de gevraagde pagina’s in aparte tabbladen en geef mij een compact overzicht.',
  },
  {
    label: 'Over profiel',
    desc: 'Controleer vaste persona, voorkeuren en opgeslagen feiten',
    kind: 'profile',
    prompt: 'Vat kort samen wat jouw rol en achtergrond volgens je info-bestand is.',
  },
];

const GENERAL_QUICK_PROMPTS: QuickPromptCard[] = [
  {
    label: 'Korte e-mail',
    desc: 'Heldere, natuurlijke Nederlandse tekst zonder AI-taal',
    kind: 'general',
    prompt: 'Schrijf een korte, vriendelijke e-mail om een afspraak te verzetten.',
  },
  {
    label: 'Checklist maken',
    desc: 'Praktische controlelijst voor stabiele survey-runs',
    kind: 'survey',
    prompt: 'Geef me een praktische checklist om betrouwbare online surveys te testen.',
  },
];

function renderQuickIcon(kind: QuickPromptCard['kind']): React.ReactNode {
  switch (kind) {
    case 'survey':
      return <ShieldCheck size={14} />;
    case 'vault':
      return <KeyRound size={14} />;
    case 'tabs':
      return <Layers size={14} />;
    default:
      return <Sparkles size={14} />;
  }
}

function parseProgressPercent(progress?: string): number | null {
  if (!progress) return null;
  const pctMatch = progress.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (pctMatch) {
    const num = parseFloat(pctMatch[1].replace(',', '.'));
    if (Number.isFinite(num)) return Math.max(0, Math.min(100, num));
  }
  const fracMatch = progress.match(/(\d+)\s*(?:\/|van)\s*(\d+)/i);
  if (fracMatch) {
    const cur = parseInt(fracMatch[1], 10);
    const total = parseInt(fracMatch[2], 10);
    if (total > 0) return Math.max(0, Math.min(100, (cur / total) * 100));
  }
  return null;
}

function formatElapsedMmSs(startedAt: number | undefined, nowMs: number): string {
  if (!startedAt) return '00:00';
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const KoraHeroMark: React.FC = () => (
  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.75" />
    <path d="M8.5 15.5L15.8 8.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="15.8" cy="15.8" r="1.4" fill="currentColor" />
  </svg>
);

function formatUsd(usd: number): string {
  if (usd <= 0) return '$0,00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  chat,
  agentProfile,
  agentStatus,
  statusDetail,
  agentBrain,
  agentProgress,
  runStartedAt,
  providers,
  defaultProviderId,
  defaultModel,
  browserPaneVisible,
  onToggleBrowserPane,
  onOpenProfileTab,
  onOpenBrainTab,
  onChangeMode,
  onSendMessage,
  onPauseAgent,
  onResumeAgent,
  onStopAgent,
  onEditFact,
  onUndoFact,
}) => {
  const [input, setInput] = useState('');
  const [resumeNote, setResumeNote] = useState('');
  const [showTokens, setShowTokens] = useState(false);
  const [selectedModelKey, setSelectedModelKey] = useState<string>('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isRunning = agentStatus === 'running';
  const isWaiting = agentStatus === 'waiting_for_user' || agentStatus === 'paused';
  const isEmpty = !chat || chat.messages.length === 0;

  useEffect(() => {
    if (!isRunning || !runStartedAt) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRunning, runStartedAt]);

  const modelOptions: Array<{ key: string; label: string; providerId: string; model: string }> = [];
  for (const p of providers) {
    if (!p.enabled) continue;
    for (const m of p.models) {
      modelOptions.push({
        key: `${p.id}::${m}`,
        label: `${m} (${p.name})`,
        providerId: p.id,
        model: m,
      });
    }
  }

  useEffect(() => {
    const targetProv = agentProfile?.providerId || defaultProviderId || providers[0]?.id || '';
    const targetModel = agentProfile?.workerModel || defaultModel || '';
    if (targetProv && targetModel) {
      setSelectedModelKey(`${targetProv}::${targetModel}`);
    } else if (modelOptions[0]) {
      setSelectedModelKey(modelOptions[0].key);
    }
  }, [agentProfile?.id, agentProfile?.providerId, agentProfile?.workerModel, defaultProviderId, defaultModel]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [chat?.id, chat?.messages.length, chat?.messages[chat.messages.length - 1]?.content, chat?.messages[chat.messages.length - 1]?.steps?.length]);

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || !chat || isRunning) return;
    setInput('');
    const chosen = modelOptions.find((o) => o.key === selectedModelKey);
    await onSendMessage(trimmed, chosen?.providerId, chosen?.model);
  };

  const usage = chat?.tokenUsage ?? {
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    llmCalls: 0,
  };

  const lastMessage = chat?.messages[chat.messages.length - 1];
  const activeHelpRequest = lastMessage?.helpRequest;

  const renderComposer = (hero: boolean) => (
    <div className={`composer-box ${hero ? 'hero-composer' : ''}`}>
      <textarea
        className="composer-input"
        placeholder={
          agentProfile
            ? `Wat kan ${agentProfile.name} voor je doen?`
            : 'Vraag iets…'
        }
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void handleSend();
          }
        }}
      />

      <div className="composer-footer">
        <div className="composer-left">
          {agentProfile && chat && (
            <div className="mode-switch" aria-label="Modus">
              {(['auto', 'chat', 'browser'] as ChatMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`mode-pill ${chat.mode === m ? 'active' : ''}`}
                  onClick={() => onChangeMode(m)}
                  title={
                    m === 'auto'
                      ? 'Bepaalt zelf of de browser nodig is'
                      : m === 'chat'
                        ? 'Alleen chatten (0 browser-tokens)'
                        : 'Browser-taak forceren'
                  }
                >
                  {m === 'auto' ? 'Auto' : m === 'chat' ? 'Chat' : 'Browser'}
                </button>
              ))}
            </div>
          )}

          <select
            className="select-compact"
            value={selectedModelKey}
            onChange={(e) => setSelectedModelKey(e.target.value)}
            title="Model kiezen"
          >
            {modelOptions.length === 0 ? (
              <option value="">Geen provider ingesteld</option>
            ) : (
              modelOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="composer-right">
          {isRunning ? (
            <>
              {agentProfile && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={onPauseAgent}
                  title="Pauzeer en neem browser handmatig over"
                >
                  <Pause size={13} />
                  <span>Overnemen</span>
                </button>
              )}
              <button type="button" className="btn-danger" onClick={onStopAgent}>
                <Square size={12} />
                <span>Stop</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="send-circle-btn"
              aria-label="Verstuur"
              title="Verstuur (Enter)"
              disabled={!input.trim() || !chat || modelOptions.length === 0}
              onClick={() => void handleSend()}
            >
              <ArrowUp size={16} strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <section className="chat-pane">
      <header className="chat-header">
        <div className="chat-header-left">
          <span className="chat-title">
            {agentProfile ? agentProfile.name : chat?.title ?? 'Nieuwe chat'}
          </span>
          {agentProfile && isRunning && (
            <span className="chat-live-status">· {statusDetail || 'Bezig…'}</span>
          )}
        </div>

        <div className="chat-header-right">
          <button
            type="button"
            className="header-chip"
            onClick={() => setShowTokens((s) => !s)}
            title="Live token- & kostenoverzicht"
          >
            <Coins size={13} />
            <span>
              {usage.totalTokens.toLocaleString('nl-NL')} tok · {formatUsd(usage.estimatedCostUsd)}
            </span>
          </button>

          {showTokens && (
            <div className="token-popover">
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Tokenverbruik</div>
              <div className="token-popover-row">
                <span>Prompt:</span>
                <strong>{usage.promptTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>Gecached:</span>
                <strong>{usage.cachedTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>Output:</span>
                <strong>{usage.completionTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>Aanroepen:</span>
                <strong>{usage.llmCalls}</strong>
              </div>
              <div
                className="token-popover-row"
                style={{ borderTop: '1px solid var(--border-subtle)', marginTop: 4, paddingTop: 6 }}
              >
                <span>Geschat:</span>
                <strong>{formatUsd(usage.estimatedCostUsd)}</strong>
              </div>
            </div>
          )}

          {agentProfile && (
            <>
              {onOpenBrainTab && (
                <button
                  type="button"
                  className="header-chip"
                  onClick={onOpenBrainTab}
                  title="Zelflerend brein & survey-lessen openen"
                >
                  <Brain size={13} />
                  <span>Brein</span>
                  {agentBrain && agentBrain.lessons.length > 0 && (
                    <span className="pill-badge tabular-nums">{agentBrain.lessons.length}</span>
                  )}
                </button>
              )}

              <button
                type="button"
                className="header-chip"
                onClick={onOpenProfileTab}
                title="Profiel & info.md openen"
              >
                <UserCog size={13} />
                <span>Profiel</span>
              </button>

              <button
                type="button"
                className={`header-chip ${browserPaneVisible ? 'active' : ''}`}
                onClick={onToggleBrowserPane}
                title={browserPaneVisible ? 'Browser verbergen' : 'Browser tonen'}
              >
                {browserPaneVisible ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                <span>Browser</span>
              </button>
            </>
          )}
        </div>
      </header>

      {agentProfile && (isRunning || isWaiting) && (() => {
        const progressPct = parseProgressPercent(agentProgress);
        const stepCount = lastMessage?.steps?.length ?? 0;
        return (
          <div className="autopilot-hud">
            <div className="autopilot-hud-main">
              <div className="autopilot-hud-status">
                <span className={`status-dot ${agentStatus}`} />
                <span className="autopilot-hud-text">
                  {statusDetail || (isRunning ? 'Autopilot actief…' : 'Wacht op gebruiker')}
                </span>
              </div>
              <div className="autopilot-hud-metrics">
                {agentProgress && <span className="hud-pill">{agentProgress}</span>}
                <span className="hud-pill">
                  <Layers size={11} />
                  <span>{stepCount} {stepCount === 1 ? 'stap' : 'stappen'}</span>
                </span>
                {runStartedAt && (
                  <span className="hud-pill">
                    <Timer size={11} />
                    <span>{formatElapsedMmSs(runStartedAt, nowMs)}</span>
                  </span>
                )}
                {isRunning ? (
                  <button
                    type="button"
                    className="header-chip"
                    onClick={onPauseAgent}
                    title="Pauzeren / overnemen"
                  >
                    <Pause size={12} />
                    <span>Overnemen</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="header-chip active"
                    onClick={() => onResumeAgent()}
                    title="Hervat autopilot"
                  >
                    <Play size={12} />
                    <span>Hervat</span>
                  </button>
                )}
                <button
                  type="button"
                  className="header-chip"
                  onClick={onStopAgent}
                  title="Huidige taak stoppen"
                >
                  <Square size={11} />
                  <span>Stop</span>
                </button>
              </div>
            </div>
            <div className="hud-progress-track">
              <div
                className={`hud-progress-fill ${progressPct === null && isRunning ? 'indeterminate' : ''}`}
                style={progressPct !== null ? { width: `${progressPct}%` } : undefined}
              />
            </div>
          </div>
        );
      })()}

      {isEmpty ? (
        <div className="chat-hero-center">
          <div className="hero-header">
            <div className="hero-mark">
              <KoraHeroMark />
            </div>
            <h1>
              {agentProfile
                ? agentProfile.name
                : 'Waar kan ik je vandaag mee helpen?'}
            </h1>
            <p>
              {agentProfile
                ? `${agentProfile.role} · Volledig zelfstandig met browser, geheugen en Password Vault`
                : 'Direct chatten met je eigen lokale of cloud API-modellen'}
            </p>
          </div>

          {renderComposer(true)}

          <div className="quick-card-grid">
            {(agentProfile ? AGENT_QUICK_PROMPTS : GENERAL_QUICK_PROMPTS).map((qp) => (
              <button
                key={qp.label}
                type="button"
                className="quick-card"
                onClick={() => setInput(qp.prompt)}
              >
                <div className="quick-card-head">
                  {renderQuickIcon(qp.kind)}
                  <span>{qp.label}</span>
                </div>
                <span className="quick-card-desc">{qp.desc}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="chat-messages" ref={scrollRef}>
            <div className="chat-container">
              {chat.messages.map((msg: ChatMessage, idx) => {
                const isLast = idx === chat.messages.length - 1;
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="msg-row user">
                      <div className="user-bubble">{msg.content}</div>
                    </div>
                  );
                }
                return (
                  <div key={msg.id} className="msg-row">
                    <div className="assistant-block">
                      <div className="assistant-speaker">
                        <span className="assistant-dot" />
                        <strong>{agentProfile ? agentProfile.name : 'Kora'}</strong>
                        {(msg.modelUsed || (msg.tokenDelta && msg.tokenDelta.totalTokens > 0)) && (
                          <span className="assistant-speaker-meta">
                            {msg.modelUsed || ''}
                            {msg.tokenDelta && msg.tokenDelta.totalTokens > 0
                              ? ` · ${msg.tokenDelta.totalTokens.toLocaleString('nl-NL')} tok${
                                  msg.tokenDelta.cachedTokens > 0
                                    ? ` (${msg.tokenDelta.cachedTokens.toLocaleString('nl-NL')} cached)`
                                    : ''
                                }`
                              : ''}
                          </span>
                        )}
                      </div>

                      <div className="assistant-body">
                        {msg.steps && msg.steps.length > 0 && (
                          <StepTimeline steps={msg.steps} running={isLast && isRunning} />
                        )}

                        {msg.memoryUpdates &&
                          msg.memoryUpdates.map((mem) => (
                            <MemoryCard
                              key={mem.id}
                              record={mem}
                              onEdit={(factId, newFact) =>
                                onEditFact(msg.id, factId, newFact)
                              }
                              onUndo={(factId) => onUndoFact(msg.id, factId)}
                            />
                          ))}

                        {msg.content ? (
                          <MarkdownView content={msg.content} />
                        ) : isLast && isRunning ? (
                          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                            {statusDetail || 'Bezig…'}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}

              {agentProfile && isWaiting && (
                <div className="help-banner">
                  <div className="help-banner-title">
                    <AlertTriangle size={15} color="var(--warning)" />
                    <span>
                      {activeHelpRequest?.reason ||
                        statusDetail ||
                        'Taak gepauzeerd — jij hebt controle over de browser.'}
                    </span>
                  </div>
                  <div className="help-banner-actions">
                    <input
                      type="text"
                      placeholder="Optionele aanwijzing na overname…"
                      value={resumeNote}
                      onChange={(e) => setResumeNote(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '6px 12px',
                        borderRadius: 999,
                        border: '1px solid var(--border-strong)',
                        background: 'var(--bg-app)',
                        fontSize: 13,
                      }}
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        const n = resumeNote.trim();
                        setResumeNote('');
                        onResumeAgent(n || undefined);
                      }}
                    >
                      <Play size={13} />
                      <span>Hervat</span>
                    </button>
                    <button type="button" className="btn-danger" onClick={onStopAgent}>
                      <Square size={12} />
                      <span>Stop</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="composer-wrap">{renderComposer(false)}</div>
        </>
      )}
    </section>
  );
};

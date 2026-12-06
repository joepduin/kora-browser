import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Coins,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Square,
  UserCog,
} from 'lucide-react';
import type {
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
  providers: ProviderConfig[];
  defaultProviderId: string | null;
  defaultModel: string;
  browserPaneVisible: boolean;
  onToggleBrowserPane: () => void;
  onOpenProfileTab: () => void;
  onChangeMode: (mode: ChatMode) => void;
  onSendMessage: (content: string, providerId?: string, model?: string) => Promise<void>;
  onPauseAgent: () => void;
  onResumeAgent: (note?: string) => void;
  onStopAgent: () => void;
  onEditFact: (messageId: string, factId: string, newFact: string) => Promise<void>;
  onUndoFact: (messageId: string, factId: string) => Promise<void>;
}

const AGENT_QUICK_PROMPTS = [
  {
    title: 'Survey invullen met profiel',
    sub: 'Vul de vragenlijst in op basis van info.md',
    prompt:
      'Open de survey-pagina, lees alle vragen goed en vul ze consequent in op basis van mijn info-bestand. Sla belangrijke nieuwe feiten direct op.',
  },
  {
    title: 'Inloggen met Password Vault',
    sub: 'Gebruik opgeslagen inloggegevens veilig lokaal',
    prompt:
      'Log in op deze website met het bijbehorende account uit mijn Password Vault en ga daarna verder.',
  },
  {
    title: 'Meerdere tabbladen vergelijken',
    sub: 'Open tabbladen en vat resultaten samen',
    prompt:
      'Open de gevraagde pagina’s in aparte tabbladen en geef mij een compact overzicht.',
  },
  {
    title: 'Alleen even chatten',
    sub: 'Stel een vraag zonder browser-acties',
    prompt: 'Vat kort samen wat jouw rol en achtergrond volgens je info-bestand is.',
  },
];

const GENERAL_QUICK_PROMPTS = [
  {
    title: 'Snelle tekst of mail',
    sub: 'Stel direct een heldere reactie op',
    prompt: 'Schrijf een korte, vriendelijke e-mail om een afspraak te verzetten.',
  },
  {
    title: 'Brainstorm & structuur',
    sub: 'Zet een plan of checklist op',
    prompt: 'Geef me een praktische checklist om betrouwbare online surveys te testen.',
  },
];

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
  providers,
  defaultProviderId,
  defaultModel,
  browserPaneVisible,
  onToggleBrowserPane,
  onOpenProfileTab,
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
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isRunning = agentStatus === 'running';
  const isWaiting = agentStatus === 'waiting_for_user' || agentStatus === 'paused';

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

  return (
    <section className="chat-pane">
      <header className="chat-header">
        <div className="chat-header-left">
          {agentProfile && (
            <div
              className="agent-avatar"
              style={{
                width: 24,
                height: 24,
                background: agentProfile.avatarColor || '#10A37F',
              }}
            >
              {agentProfile.name.slice(0, 1).toUpperCase()}
            </div>
          )}
          <span className="chat-title">
            {agentProfile ? `${agentProfile.name} · ${chat?.title ?? 'Taak'}` : chat?.title ?? 'Algemene Chat'}
          </span>
          {agentProfile && isRunning && (
            <span className="badge-soft green">{statusDetail || 'Bezig…'}</span>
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
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Tokenverbruik deze chat</div>
              <div className="token-popover-row">
                <span>Input (prompt):</span>
                <strong>{usage.promptTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>Waarvan gecached:</span>
                <strong>{usage.cachedTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>Output (antwoord):</span>
                <strong>{usage.completionTokens.toLocaleString('nl-NL')}</strong>
              </div>
              <div className="token-popover-row">
                <span>API-aanroepen:</span>
                <strong>{usage.llmCalls}</strong>
              </div>
              <div
                className="token-popover-row"
                style={{ borderTop: '1px solid var(--border-subtle)', marginTop: 4, paddingTop: 6 }}
              >
                <span>Geschatte kosten:</span>
                <strong>{formatUsd(usage.estimatedCostUsd)}</strong>
              </div>
            </div>
          )}

          {agentProfile && (
            <>
              <button
                type="button"
                className="header-chip"
                onClick={onOpenProfileTab}
                title="Profiel & info-bestand openen"
              >
                <UserCog size={13} />
                <span>Profiel & Info</span>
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

      <div className="chat-messages" ref={scrollRef}>
        {!chat || chat.messages.length === 0 ? (
          <div className="empty-state">
            <h1>
              {agentProfile
                ? `Klaar met ${agentProfile.name}`
                : 'Algemene Chat (zonder browser)'}
            </h1>
            <p>
              {agentProfile
                ? 'Geef een lange survey- of browseropdracht, of stel gewoon een vraag. De browser toont elke klik, sleepactie en getypte tekst live.'
                : 'Gebruik deze chat om te sparren, teksten te schrijven of vragen te stellen zonder browser-tokens.'}
            </p>
            <div className="quick-prompts">
              {(agentProfile ? AGENT_QUICK_PROMPTS : GENERAL_QUICK_PROMPTS).map((qp) => (
                <button
                  key={qp.title}
                  type="button"
                  className="quick-prompt-card"
                  onClick={() => setInput(qp.prompt)}
                >
                  <div className="quick-prompt-title">{qp.title}</div>
                  <div className="quick-prompt-sub">{qp.sub}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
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
                    <div
                      className="agent-avatar"
                      style={{
                        width: 26,
                        height: 26,
                        background: agentProfile?.avatarColor || '#10A37F',
                      }}
                    >
                      {agentProfile ? agentProfile.name.slice(0, 1).toUpperCase() : 'K'}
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
                          {statusDetail || 'Bezig met nadenken…'}
                        </div>
                      ) : null}

                      {(msg.modelUsed || (msg.tokenDelta && msg.tokenDelta.totalTokens > 0)) && (
                        <div className="assistant-meta-line">
                          {msg.modelUsed && <span>{msg.modelUsed}</span>}
                          {msg.tokenDelta && msg.tokenDelta.totalTokens > 0 && (
                            <span>
                              · {msg.tokenDelta.totalTokens.toLocaleString('nl-NL')} tok
                              {msg.tokenDelta.cachedTokens > 0
                                ? ` (${msg.tokenDelta.cachedTokens.toLocaleString('nl-NL')} cached)`
                                : ''}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {agentProfile && isWaiting && (
              <div className="help-banner">
                <div className="help-banner-title">
                  <AlertTriangle size={16} color="var(--warning)" />
                  <span>
                    {activeHelpRequest?.reason ||
                      statusDetail ||
                      'Taak gepauzeerd — jij hebt controle over de browser.'}
                  </span>
                </div>
                <div className="help-banner-actions">
                  <input
                    type="text"
                    placeholder="Optionele instructie of opmerking na overname…"
                    value={resumeNote}
                    onChange={(e) => setResumeNote(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 8,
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
                    <Play size={14} />
                    <span>Hervat taak</span>
                  </button>
                  <button type="button" className="btn-danger" onClick={onStopAgent}>
                    <Square size={13} />
                    <span>Stop</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        <div className="composer-box">
          <textarea
            className="composer-input"
            placeholder={
              agentProfile
                ? `Geef ${agentProfile.name} een opdracht, survey-URL of vraag…`
                : 'Stel een vraag of typ een bericht…'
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
                      <span>Pauze / Overnemen</span>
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
                  className="btn-primary"
                  disabled={!input.trim() || !chat || modelOptions.length === 0}
                  onClick={() => void handleSend()}
                >
                  <ArrowUp size={15} />
                  <span>Verstuur</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

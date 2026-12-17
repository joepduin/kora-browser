import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Bot,
  Brain,
  Coins,
  Cpu,
  Gauge,
  Globe,
  KeyRound,
  Layers,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  UserCog,
  Zap,
} from 'lucide-react';
import type {
  AgentBrainData,
  AgentProfile,
  AgentSpeedMode,
  AgentStatus,
  ChatMessage,
  ChatMode,
  ChatSession,
  ProviderConfig,
} from '../../shared/types';
import { MarkdownView } from './MarkdownView';
import { MemoryCard } from './MemoryCard';
import { PopoverMenu, type PopoverMenuItem } from './PopoverMenu';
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
  onChangeSpeedMode?: (speedMode: AgentSpeedMode) => void;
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
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.8" />
    <path d="M8.5 15.5L15.8 8.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="15.8" cy="15.8" r="1.4" fill="currentColor" />
  </svg>
);

function formatUsd(usd: number): string {
  if (usd <= 0) return '$0,00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

const MODE_MENU_ITEMS: PopoverMenuItem<ChatMode>[] = [
  {
    value: 'auto',
    label: 'Auto',
    description: 'Bepaalt zelf of de browser nodig is',
    icon: <Sparkles size={14} />,
  },
  {
    value: 'browser',
    label: 'Browser',
    description: 'Voert actief web- en survey-acties uit',
    icon: <Globe size={14} />,
  },
  {
    value: 'chat',
    label: 'Chat',
    description: 'Alleen tekstgesprek (0 browser-tokens)',
    icon: <MessageSquare size={14} />,
  },
];

const SPEED_MENU_ITEMS: PopoverMenuItem<AgentSpeedMode>[] = [
  {
    value: 'balanced',
    label: 'Anti-speeder',
    badge: 'Aanbevolen',
    description: 'Natuurlijke leestijd per vraag tegen speeder-flags',
    icon: <ShieldCheck size={14} />,
  },
  {
    value: 'fast',
    label: 'Snel',
    description: 'Minimale wachttijd voor directe snelheid',
    icon: <Zap size={14} />,
  },
  {
    value: 'natural',
    label: 'Natuurlijk',
    description: 'Extra rustig leestempo en menselijke cursor',
    icon: <Gauge size={14} />,
  },
];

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
  onChangeSpeedMode,
  onSendMessage,
  onPauseAgent,
  onResumeAgent,
  onStopAgent,
  onEditFact,
  onUndoFact,
}) => {
  const [input, setInput] = useState('');
  const [resumeNote, setResumeNote] = useState('');
  const [tokenPopoverOpen, setTokenPopoverOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const modelOptions = providers
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.models.map((m) => ({
        key: `${p.id}::${m}`,
        providerId: p.id,
        providerName: p.name,
        model: m,
        label: `${m} (${p.name})`,
      }))
    );

  const fallbackProviderId = agentProfile?.providerId || defaultProviderId || providers[0]?.id || '';
  const fallbackModel = agentProfile?.workerModel || defaultModel || '';
  const defaultKey = `${fallbackProviderId}::${fallbackModel}`;
  const [selectedModelKey, setSelectedModelKey] = useState<string>(defaultKey);

  useEffect(() => {
    const preferred = modelOptions.find((o) => o.key === defaultKey);
    if (preferred) {
      setSelectedModelKey(preferred.key);
    } else if (modelOptions[0]) {
      setSelectedModelKey(modelOptions[0].key);
    }
  }, [agentProfile?.id, defaultProviderId, defaultModel, providers.length]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [chat?.messages.length, chat?.messages[chat?.messages.length - 1]?.content]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setTokenPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const isRunning = agentStatus === 'running';
  const isPaused = agentStatus === 'paused' || agentStatus === 'waiting_for_user';

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRunning, runStartedAt]);

  const handleSend = async () => {
    const text = input.trim();
    if (!text) return;
    const chosen = modelOptions.find((o) => o.key === selectedModelKey) ?? modelOptions[0];
    setInput('');
    await onSendMessage(text, chosen?.providerId, chosen?.model);
  };

  const usage = chat?.tokenUsage ?? {
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
  const cacheRate =
    usage.promptTokens > 0
      ? Math.round((usage.cachedTokens / usage.promptTokens) * 100)
      : 0;

  const isEmpty = !chat || chat.messages.length === 0;
  const lastMessage = chat?.messages[chat.messages.length - 1];
  const activeHelpRequest = lastMessage?.helpRequest;
  const activeModelMeta = modelOptions.find((o) => o.key === selectedModelKey) ?? modelOptions[0];

  const modelPopoverItems: PopoverMenuItem<string>[] = modelOptions.map((o) => {
    const isFlash = /deepseek-flash|v4\.1-flash/i.test(o.model);
    return {
      value: o.key,
      label: o.model,
      description: o.providerName,
      badge: isFlash ? 'Vision · 98% cache' : undefined,
      icon: <Cpu size={13} />,
    };
  });

  const currentSpeedMode: AgentSpeedMode = agentProfile?.speedMode ?? 'balanced';
  const rightPaneOpen = Boolean(agentProfile && browserPaneVisible);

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
          <PopoverMenu
            items={modelPopoverItems}
            value={selectedModelKey}
            onSelect={setSelectedModelKey}
            triggerIcon={<Cpu size={13} />}
            triggerLabel={activeModelMeta?.model || 'Geen model'}
            header="Model kiezen"
            title="Actief model selecteren"
            disabled={modelOptions.length === 0}
          />

          {agentProfile && chat && (
            <PopoverMenu
              items={MODE_MENU_ITEMS}
              value={chat.mode}
              onSelect={onChangeMode}
              triggerIcon={
                chat.mode === 'browser' ? (
                  <Globe size={13} />
                ) : chat.mode === 'chat' ? (
                  <MessageSquare size={13} />
                ) : (
                  <Sparkles size={13} />
                )
              }
              triggerLabel={
                chat.mode === 'auto' ? 'Auto' : chat.mode === 'browser' ? 'Browser' : 'Chat'
              }
              header="Werkmodus"
              title="Werkmodus kiezen"
            />
          )}

          {agentProfile && onChangeSpeedMode && (
            <PopoverMenu
              items={SPEED_MENU_ITEMS}
              value={currentSpeedMode}
              onSelect={onChangeSpeedMode}
              triggerIcon={
                currentSpeedMode === 'fast' ? (
                  <Zap size={13} />
                ) : currentSpeedMode === 'natural' ? (
                  <Gauge size={13} />
                ) : (
                  <ShieldCheck size={13} />
                )
              }
              triggerLabel={
                currentSpeedMode === 'fast'
                  ? 'Snel'
                  : currentSpeedMode === 'natural'
                    ? 'Natuurlijk'
                    : 'Anti-speeder'
              }
              header="Survey-tempo"
              title="Survey-tempo instellen"
            />
          )}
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
      <header className={`chat-header ${rightPaneOpen ? '' : 'with-window-controls'}`}>
        <div className="chat-header-left">
          <div className="chat-header-title">
            {agentProfile ? agentProfile.name : chat?.title || 'Algemene chat'}
          </div>
          {activeModelMeta && (
            <span className="chat-header-model">{activeModelMeta.model}</span>
          )}
        </div>

        <div className="chat-header-actions">
          {agentProfile && (
            <button
              type="button"
              className="header-chip"
              onClick={onOpenProfileTab}
              title="Profiel & info.md openen"
            >
              <UserCog size={13} />
              <span>Profiel</span>
            </button>
          )}

          {agentProfile && onOpenBrainTab && (
            <button
              type="button"
              className="header-chip"
              onClick={onOpenBrainTab}
              title="Zelf-lerend survey-geheugen en domeinlessen bekijken"
            >
              <Brain size={13} />
              <span>
                Brein
                {agentBrain && agentBrain.lessons.length > 0
                  ? ` · ${agentBrain.lessons.length}`
                  : ''}
              </span>
            </button>
          )}

          <div className="token-pill-wrap" ref={popoverRef}>
            <button
              type="button"
              className={`header-chip tabular-nums ${tokenPopoverOpen ? 'active' : ''}`}
              onClick={() => setTokenPopoverOpen((v) => !v)}
              title="Tokenverbruik, cache en kosten bekijken"
            >
              <Coins size={13} />
              <span>{usage.totalTokens.toLocaleString('nl-NL')} tok</span>
              {cacheRate > 0 && <span style={{ color: 'var(--success)' }}>{cacheRate}%</span>}
              <span>· {formatUsd(usage.estimatedCostUsd)}</span>
            </button>

            {tokenPopoverOpen && (
              <div className="token-popover">
                <h4>Tokenverbruik van deze chat</h4>
                <div className="token-row">
                  <span>Prompt (totaal)</span>
                  <strong>{usage.promptTokens.toLocaleString('nl-NL')}</strong>
                </div>
                <div className="token-row">
                  <span>Cached (korting)</span>
                  <strong style={{ color: 'var(--success)' }}>
                    {usage.cachedTokens.toLocaleString('nl-NL')} ({cacheRate}%)
                  </strong>
                </div>
                <div className="token-row">
                  <span>Completion</span>
                  <strong>{usage.completionTokens.toLocaleString('nl-NL')}</strong>
                </div>
                <div className="token-divider" />
                <div className="token-row">
                  <span>Geschatte kosten</span>
                  <strong>{formatUsd(usage.estimatedCostUsd)}</strong>
                </div>
                {activeModelMeta && (
                  <div className="token-row">
                    <span>Model</span>
                    <strong>{activeModelMeta.model}</strong>
                  </div>
                )}
              </div>
            )}
          </div>

          {agentProfile && (
            <button
              type="button"
              className={`header-chip ${browserPaneVisible ? 'active' : ''}`}
              onClick={onToggleBrowserPane}
              title={browserPaneVisible ? 'Browser verbergen' : 'Browser tonen'}
            >
              {browserPaneVisible ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
              <span>Browser</span>
            </button>
          )}
        </div>
      </header>

      {isPaused && (
        <div className="help-banner">
          <div className="help-banner-title">
            <AlertTriangle size={16} />
            <span>
              {activeHelpRequest
                ? `Hulp gevraagd (${activeHelpRequest.blockerType}): ${activeHelpRequest.reason}`
                : 'Agent gepauzeerd — jij bedient nu de browser'}
            </span>
          </div>
          <div className="help-banner-row">
            <input
              style={{
                flex: 1,
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                padding: '7px 10px',
                fontSize: 13,
              }}
              placeholder="Optionele opmerking (bijv. 'Ik heb de captcha opgelost, ga verder')…"
              value={resumeNote}
              onChange={(e) => setResumeNote(e.target.value)}
            />
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                onResumeAgent(resumeNote.trim() || undefined);
                setResumeNote('');
              }}
            >
              <Play size={13} />
              <span>Hervat taak</span>
            </button>
            <button type="button" className="btn-danger" onClick={onStopAgent}>
              <Square size={12} />
              <span>Stoppen</span>
            </button>
          </div>
        </div>
      )}

      {agentProfile && (isRunning || statusDetail) && !isPaused && (() => {
        const progressPct = parseProgressPercent(agentProgress);
        return (
          <div className="autopilot-hud">
            <div className="hud-top-row">
              <div className="hud-status-wrap">
                <span className={`status-dot ${agentStatus}`} />
                <span className="hud-status-text">
                  {statusDetail || 'Bezig met enquête…'}
                </span>
              </div>
              <div className="hud-actions">
                {agentProgress && (
                  <span className="badge-soft green tabular-nums">{agentProgress}</span>
                )}
                {isRunning && (
                  <span className="header-chip tabular-nums" style={{ height: 24, fontSize: 11.5 }}>
                    <Timer size={11} />
                    <span>{formatElapsedMmSs(runStartedAt, nowMs)}</span>
                  </span>
                )}
                <button
                  type="button"
                  className="header-chip"
                  style={{ height: 24, fontSize: 11.5 }}
                  onClick={onStopAgent}
                  title="Huidige taak stoppen"
                >
                  <Square size={10} />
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
              {agentProfile ? <Bot size={20} /> : <KoraHeroMark />}
            </div>
            <h1>
              {agentProfile
                ? agentProfile.name
                : 'Waar kan ik je vandaag mee helpen?'}
            </h1>
            <p>
              {agentProfile
                ? `${agentProfile.role} · Geoptimaliseerd voor DeepSeek V4.1 Flash, volledige scroll-herkenning & anti-speeder`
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
                              onEdit={(factId, txt) => onEditFact(msg.id, factId, txt)}
                              onUndo={(factId) => onUndoFact(msg.id, factId)}
                            />
                          ))}

                        {msg.content ? (
                          <MarkdownView content={msg.content} />
                        ) : isLast && isRunning ? (
                          <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                            {agentProfile ? 'Bezig met nadenken / browser-acties…' : 'Aan het typen…'}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="composer-wrap">{renderComposer(false)}</div>
        </>
      )}
    </section>
  );
};

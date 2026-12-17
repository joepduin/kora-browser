import React from 'react';
import {
  Bot,
  Download,
  KeyRound,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ServerCog,
  Smartphone,
  SquarePen,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  AgentStatus,
  AgentWithInfo,
  AndroidPhoneStatus,
  ChatSummary,
  ThemeId,
} from '../../shared/types';

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  theme: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  agents: AgentWithInfo[];
  agentStatuses: Record<string, AgentStatus>;
  generalChats: ChatSummary[];
  agentChatsMap: Record<string, ChatSummary[]>;
  selectedAgentId: string | null;
  selectedChatId: string | null;
  onSelectChat: (agentId: string | null, chatId: string) => void;
  onNewGeneralChat: () => void;
  onNewAgentChat: (agentId: string) => void;
  onOpenNewAgentModal: () => void;
  onDeleteChat: (agentId: string | null, chatId: string) => void;
  onOpenPhone?: () => void;
  androidStatus?: AndroidPhoneStatus | null;
  onOpenVault: () => void;
  onOpenProviders: () => void;
  onOpenUpdates: () => void;
  vaultUnlocked: boolean;
  updateAvailable: boolean;
}

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'Gereed',
  running: 'Actief…',
  paused: 'Gepauzeerd',
  waiting_for_user: 'Wacht op jou',
  error: 'Fout',
};

const KoraMark: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.9" />
    <path d="M8.5 15.5L15.8 8.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <circle cx="15.8" cy="15.8" r="1.5" fill="currentColor" />
  </svg>
);

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  onToggleCollapse,
  theme,
  onSelectTheme,
  agents,
  agentStatuses,
  generalChats,
  agentChatsMap,
  selectedAgentId,
  selectedChatId,
  onSelectChat,
  onNewGeneralChat,
  onNewAgentChat,
  onOpenNewAgentModal,
  onDeleteChat,
  onOpenPhone,
  androidStatus,
  onOpenVault,
  onOpenProviders,
  onOpenUpdates,
  vaultUnlocked,
  updateAvailable,
}) => {
  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-top">
        {!collapsed && (
          <div className="brand-lockup">
            <span className="brand-logo">
              <KoraMark />
            </span>
            <span>Kora</span>
          </div>
        )}
        <button
          type="button"
          className="icon-btn"
          title={collapsed ? 'Zijbalk uitklappen' : 'Zijbalk inklappen'}
          onClick={onToggleCollapse}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>

      <div className="sidebar-actions">
        <button
          type="button"
          className="sidebar-action-row"
          title="Nieuwe algemene chat"
          onClick={onNewGeneralChat}
        >
          <SquarePen size={15} />
          {!collapsed && <span>Nieuwe chat</span>}
        </button>
        <button
          type="button"
          className="sidebar-action-row"
          title="Nieuwe survey-agent aanmaken"
          onClick={onOpenNewAgentModal}
        >
          <Bot size={15} />
          {!collapsed && <span>Nieuwe agent</span>}
        </button>
      </div>

      <div className="sidebar-scroll">
        {!collapsed ? (
          <>
            <div className="sidebar-section-label">
              <span>Agents (Werkruimtes)</span>
            </div>

            {agents.map((ag) => {
              const status = agentStatuses[ag.profile.id] ?? ag.status ?? 'idle';
              const chats = agentChatsMap[ag.profile.id] ?? [];
              const isSelectedAgent = selectedAgentId === ag.profile.id;

              return (
                <div key={ag.profile.id} className="agent-group">
                  <div
                    className={`agent-row ${isSelectedAgent ? 'active' : ''}`}
                    onClick={() => {
                      if (chats[0]) {
                        onSelectChat(ag.profile.id, chats[0].id);
                      } else {
                        onNewAgentChat(ag.profile.id);
                      }
                    }}
                  >
                    <div className="agent-row-main">
                      <div
                        className="agent-avatar"
                        style={{ background: ag.profile.avatarColor || '#10a37f' }}
                      >
                        {ag.profile.name.slice(0, 1).toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="agent-name">{ag.profile.name}</div>
                        <div className="agent-meta-sub">{STATUS_LABELS[status]}</div>
                      </div>
                      <span className={`status-dot ${status}`} title={STATUS_LABELS[status]} />
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22 }}
                      title={`Nieuwe taak voor ${ag.profile.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onNewAgentChat(ag.profile.id);
                      }}
                    >
                      <Plus size={13} />
                    </button>
                  </div>

                  {chats.length > 0 && (
                    <div className="chat-sub-list">
                      {chats.map((c) => {
                        const isActive = isSelectedAgent && selectedChatId === c.id;
                        return (
                          <div
                            key={c.id}
                            className={`chat-item ${isActive ? 'active' : ''}`}
                            onClick={() => onSelectChat(ag.profile.id, c.id)}
                          >
                            <span className="chat-item-title">{c.title}</span>
                            <button
                              type="button"
                              className="chat-item-del"
                              title="Chat verwijderen"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteChat(ag.profile.id, c.id);
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {generalChats.length > 0 && (
              <>
                <div className="sidebar-section-label">
                  <span>Algemene chats</span>
                </div>
                {generalChats.map((c) => {
                  const isActive = selectedAgentId === null && selectedChatId === c.id;
                  return (
                    <div
                      key={c.id}
                      className={`chat-item ${isActive ? 'active' : ''}`}
                      onClick={() => onSelectChat(null, c.id)}
                    >
                      <MessageSquare size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
                      <span className="chat-item-title">{c.title}</span>
                      <button
                        type="button"
                        className="chat-item-del"
                        title="Verwijderen"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteChat(null, c.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
            {agents.map((ag) => {
              const status = agentStatuses[ag.profile.id] ?? ag.status ?? 'idle';
              const chats = agentChatsMap[ag.profile.id] ?? [];
              return (
                <button
                  key={ag.profile.id}
                  type="button"
                  className="icon-btn"
                  style={{ width: 34, height: 34 }}
                  title={`${ag.profile.name} (${STATUS_LABELS[status]})`}
                  onClick={() => {
                    if (chats[0]) onSelectChat(ag.profile.id, chats[0].id);
                    else onNewAgentChat(ag.profile.id);
                  }}
                >
                  <div
                    className="agent-avatar"
                    style={{ background: ag.profile.avatarColor || '#10a37f' }}
                  >
                    {ag.profile.name.slice(0, 1).toUpperCase()}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="sidebar-bottom">
        {onOpenPhone && (
          <button
            type="button"
            className="sidebar-tool-btn"
            title="Gedeelde Android telefoon"
            onClick={onOpenPhone}
          >
            <span className="sidebar-tool-left">
              <Smartphone size={15} />
              {!collapsed && <span>Telefoon</span>}
            </span>
            {!collapsed && (
              <span
                className="badge-dot"
                style={{
                  background: androidStatus?.running
                    ? 'var(--success)'
                    : androidStatus?.state === 'installing' || androidStatus?.state === 'starting'
                      ? 'var(--warning)'
                      : 'var(--border-strong)',
                }}
                title={
                  androidStatus?.running
                    ? 'Actief'
                    : androidStatus?.state === 'installing'
                      ? 'Installeren…'
                      : androidStatus?.state === 'starting'
                        ? 'Opstarten…'
                        : 'Uit'
                }
              />
            )}
          </button>
        )}

        <button
          type="button"
          className="sidebar-tool-btn"
          title="Password Vault"
          onClick={onOpenVault}
        >
          <span className="sidebar-tool-left">
            <KeyRound size={15} />
            {!collapsed && <span>Password Vault</span>}
          </span>
          {!collapsed && (
            <span
              className="badge-dot"
              style={{ background: vaultUnlocked ? 'var(--success)' : 'var(--warning)' }}
              title={vaultUnlocked ? 'Ontgrendeld' : 'Vergrendeld'}
            />
          )}
        </button>

        <button
          type="button"
          className="sidebar-tool-btn"
          title="API-modellen & providers"
          onClick={onOpenProviders}
        >
          <span className="sidebar-tool-left">
            <ServerCog size={15} />
            {!collapsed && <span>API & Modellen</span>}
          </span>
        </button>

        <button
          type="button"
          className="sidebar-tool-btn"
          title="Updates & backups"
          onClick={onOpenUpdates}
        >
          <span className="sidebar-tool-left">
            <Download size={15} />
            {!collapsed && <span>Updates</span>}
          </span>
          {!collapsed && updateAvailable && <span className="badge-dot" />}
        </button>

        {!collapsed && (
          <div className="theme-pill-group" role="group" aria-label="Thema">
            <button
              type="button"
              className={`theme-pill-btn ${theme === 'dark' ? 'active' : ''}`}
              onClick={() => onSelectTheme('dark')}
            >
              <Moon size={11} />
              <span>Donker</span>
            </button>
            <button
              type="button"
              className={`theme-pill-btn ${theme === 'light' ? 'active' : ''}`}
              onClick={() => onSelectTheme('light')}
            >
              <Sun size={11} />
              <span>Licht</span>
            </button>
            <button
              type="button"
              className={`theme-pill-btn ${theme === 'auto' ? 'active' : ''}`}
              onClick={() => onSelectTheme('auto')}
            >
              <Monitor size={11} />
              <span>Auto</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};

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
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  AgentStatus,
  AgentWithInfo,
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
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.9" />
    <path d="M8.5 15.5L15.8 8.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <circle cx="15.8" cy="15.8" r="1.4" fill="currentColor" />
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
  onOpenVault,
  onOpenProviders,
  onOpenUpdates,
  vaultUnlocked,
  updateAvailable,
}) => {
  if (collapsed) {
    return (
      <aside className="sidebar collapsed">
        <div className="sidebar-top" style={{ justifyContent: 'center' }}>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title="Zijbalk uitklappen"
          >
            <PanelLeftOpen size={16} />
          </button>
        </div>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            paddingTop: 10,
            flex: 1,
          }}
        >
          <button
            type="button"
            className="icon-btn"
            onClick={onNewGeneralChat}
            title="Nieuwe chat"
          >
            <MessageSquare size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenNewAgentModal}
            title="Nieuwe agent"
          >
            <Bot size={16} />
          </button>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenVault}
            title="Password Vault"
          >
            <KeyRound size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenProviders}
            title="API & Modellen"
          >
            <ServerCog size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenUpdates}
            title="Updates"
            style={updateAvailable ? { color: 'var(--text-primary)' } : undefined}
          >
            <Download size={16} />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand-mark">
          <KoraMark />
          <span>Kora</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleCollapse}
          title="Zijbalk inklappen"
        >
          <PanelLeftClose size={16} />
        </button>
      </div>

      <div className="sidebar-actions">
        <button
          type="button"
          className="sidebar-pill-btn"
          onClick={onNewGeneralChat}
          title="Normale chat zonder browser"
        >
          <Plus size={14} />
          <span>Nieuwe chat</span>
        </button>
        <button
          type="button"
          className="sidebar-pill-btn"
          onClick={onOpenNewAgentModal}
          title="Nieuwe browser-agent met eigen sessie"
        >
          <Bot size={14} />
          <span>Agent</span>
        </button>
      </div>

      <div className="sidebar-scroll">
        <div className="sidebar-section-label">
          <span>Agents</span>
          <span>{agents.length}</span>
        </div>

        {agents.map((ag) => {
          const id = ag.profile.id;
          const status = agentStatuses[id] ?? ag.status ?? 'idle';
          const isAgentSelected = selectedAgentId === id;
          const chats = agentChatsMap[id] ?? [];

          return (
            <div key={id} className="agent-group">
              <button
                type="button"
                className={`agent-row ${isAgentSelected ? 'active' : ''}`}
                onClick={() => {
                  if (chats[0]) {
                    onSelectChat(id, chats[0].id);
                  } else {
                    onNewAgentChat(id);
                  }
                }}
              >
                <div
                  className="agent-avatar"
                  style={{ background: ag.profile.avatarColor || 'var(--bg-elevated)' }}
                >
                  {ag.profile.name.slice(0, 1).toUpperCase()}
                </div>
                <div className="agent-meta">
                  <div className="agent-name">{ag.profile.name}</div>
                  <div className="agent-status-row">
                    <span className={`status-dot ${status}`} />
                    <span>{STATUS_LABELS[status]}</span>
                  </div>
                </div>
                <span
                  role="button"
                  tabIndex={0}
                  className="icon-btn"
                  style={{ width: 24, height: 24 }}
                  title="Nieuwe taak voor deze agent"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewAgentChat(id);
                  }}
                >
                  <Plus size={13} />
                </span>
              </button>

              {isAgentSelected && chats.length > 0 && (
                <div className="agent-subchats">
                  {chats.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`nav-item ${selectedChatId === c.id ? 'active' : ''}`}
                      onClick={() => onSelectChat(id, c.id)}
                    >
                      <span className="nav-item-label">{c.title}</span>
                      {chats.length > 1 && (
                        <span
                          role="button"
                          tabIndex={0}
                          className="nav-item-trash"
                          title="Chat verwijderen"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteChat(id, c.id);
                          }}
                        >
                          <Trash2 size={12} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        <div className="sidebar-section-label" style={{ marginTop: 10 }}>
          <span>Chats</span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={onNewGeneralChat}
            title="Nieuwe chat"
          >
            <Plus size={12} />
          </button>
        </div>

        {generalChats.length === 0 ? (
          <div style={{ padding: '4px 9px', fontSize: 12, color: 'var(--text-muted)' }}>
            Geen chats.
          </div>
        ) : (
          generalChats.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`nav-item ${
                selectedAgentId === null && selectedChatId === c.id ? 'active' : ''
              }`}
              onClick={() => onSelectChat(null, c.id)}
            >
              <MessageSquare size={14} />
              <span className="nav-item-label">{c.title}</span>
              <span
                role="button"
                tabIndex={0}
                className="nav-item-trash"
                title="Chat verwijderen"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteChat(null, c.id);
                }}
              >
                <Trash2 size={12} />
              </span>
            </button>
          ))
        )}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="nav-item" onClick={onOpenVault}>
          <KeyRound size={15} />
          <span className="nav-item-label">Password Vault</span>
          <span className={`badge-soft ${vaultUnlocked ? 'active-pill' : ''}`}>
            {vaultUnlocked ? 'Open' : 'Slot'}
          </span>
        </button>

        <button type="button" className="nav-item" onClick={onOpenProviders}>
          <ServerCog size={15} />
          <span className="nav-item-label">API & Modellen</span>
        </button>

        <button type="button" className="nav-item" onClick={onOpenUpdates}>
          <Download size={15} />
          <span className="nav-item-label">Updates</span>
          {updateAvailable && <span className="badge-soft active-pill">Nieuw</span>}
        </button>

        <div className="theme-switch-row" aria-label="Thema">
          <button
            type="button"
            className={`theme-btn ${theme === 'dark' ? 'active' : ''}`}
            onClick={() => onSelectTheme('dark')}
            title="Donker thema"
          >
            <Moon size={12} />
            <span>Donker</span>
          </button>
          <button
            type="button"
            className={`theme-btn ${theme === 'light' ? 'active' : ''}`}
            onClick={() => onSelectTheme('light')}
            title="Licht thema"
          >
            <Sun size={12} />
            <span>Licht</span>
          </button>
          <button
            type="button"
            className={`theme-btn ${theme === 'auto' ? 'active' : ''}`}
            onClick={() => onSelectTheme('auto')}
            title="Volgt Windows systeemthema"
          >
            <Monitor size={12} />
            <span>Auto</span>
          </button>
        </div>
      </div>
    </aside>
  );
};

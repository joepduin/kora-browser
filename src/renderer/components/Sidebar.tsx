import React from 'react';
import {
  Bot,
  Download,
  KeyRound,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ServerCog,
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
  idle: 'Klaar',
  running: 'Bezig…',
  paused: 'Gepauzeerd',
  waiting_for_user: 'Hulp nodig',
  error: 'Fout',
};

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
            title="Nieuwe algemene chat"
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
            style={updateAvailable ? { color: 'var(--accent-text)' } : undefined}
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
          <div className="brand-dot">K</div>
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
          <span>Chat</span>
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
          <span>Agents ({agents.length})</span>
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
                  style={{ background: ag.profile.avatarColor || '#10A37F' }}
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

        <div className="sidebar-section-label" style={{ marginTop: 8 }}>
          <span>Algemene Chats</span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={onNewGeneralChat}
            title="Nieuwe algemene chat"
          >
            <Plus size={12} />
          </button>
        </div>

        {generalChats.length === 0 ? (
          <div style={{ padding: '4px 8px', fontSize: 12, color: 'var(--text-muted)' }}>
            Geen algemene chats.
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
          <span className={`badge-soft ${vaultUnlocked ? 'green' : ''}`}>
            {vaultUnlocked ? 'Open' : 'Slot'}
          </span>
        </button>

        <button type="button" className="nav-item" onClick={onOpenProviders}>
          <ServerCog size={15} />
          <span className="nav-item-label">API & Modellen</span>
        </button>

        <button type="button" className="nav-item" onClick={onOpenUpdates}>
          <Download size={15} />
          <span className="nav-item-label">Updates (GitHub)</span>
          {updateAvailable && <span className="badge-soft green">Nieuw</span>}
        </button>

        <div className="theme-switch-row" aria-label="Thema">
          <button
            type="button"
            className={`theme-btn ${theme === 'dark' ? 'active' : ''}`}
            onClick={() => onSelectTheme('dark')}
          >
            Donker
          </button>
          <button
            type="button"
            className={`theme-btn ${theme === 'claude' ? 'active' : ''}`}
            onClick={() => onSelectTheme('claude')}
          >
            Claude
          </button>
          <button
            type="button"
            className={`theme-btn ${theme === 'light' ? 'active' : ''}`}
            onClick={() => onSelectTheme('light')}
          >
            Licht
          </button>
        </div>
      </div>
    </aside>
  );
};

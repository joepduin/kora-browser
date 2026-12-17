import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import type {
  AgentProfile,
  AgentBrainData,
  AgentStatus,
  AgentWithInfo,
  AndroidPhoneStatus,
  AppSettings,
  BrowserBounds,
  ChatMode,
  ChatSession,
  ChatSummary,
  ProviderConfig,
  TabInfo,
  ThemeId,
  VaultStatus,
} from '../shared/types';
import { AndroidPhonePane } from './components/AndroidPhonePane';
import { BrowserPane } from './components/BrowserPane';
import { ChatPanel } from './components/ChatPanel';
import { NewAgentModal } from './components/NewAgentModal';
import { ProvidersModal } from './components/ProvidersModal';
import { Sidebar } from './components/Sidebar';
import { UpdateModal } from './components/UpdateModal';
import { VaultModal } from './components/VaultModal';

declare global {
  interface Window {
    kora: import('../shared/types').KoraApi;
  }
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>({
    theme: 'dark',
    activeProviderId: null,
    defaultModel: 'gpt-4.1-mini',
    language: 'nl',
    sidebarCollapsed: false,
    browserSplitRatio: 0.52,
  });
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [agents, setAgents] = useState<AgentWithInfo[]>([]);
  const [agentStatuses, setAgentStatuses] = useState<Record<string, AgentStatus>>({});
  const [statusDetails, setStatusDetails] = useState<Record<string, string>>({});
  const [brainByAgent, setBrainByAgent] = useState<Record<string, AgentBrainData>>({});
  const [agentProgressByAgent, setAgentProgressByAgent] = useState<Record<string, string | undefined>>({});
  const [runStartedAtByAgent, setRunStartedAtByAgent] = useState<Record<string, number | undefined>>({});

  const [generalChats, setGeneralChats] = useState<ChatSummary[]>([]);
  const [agentChatsMap, setAgentChatsMap] = useState<Record<string, ChatSummary[]>>({});

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [activeChat, setActiveChat] = useState<ChatSession | null>(null);

  const [browserPaneVisible, setBrowserPaneVisible] = useState(true);
  const [rightTab, setRightTab] = useState<'browser' | 'phone' | 'profile' | 'brain'>('browser');
  const [androidStatus, setAndroidStatus] = useState<AndroidPhoneStatus | null>(null);
  const [browserWidthPx, setBrowserWidthPx] = useState(() =>
    typeof window !== 'undefined' ? Math.max(600, Math.min(820, window.innerWidth - 660)) : 785
  );
  const [viewportBounds, setViewportBounds] = useState<BrowserBounds>({
    x: 800,
    y: 126,
    width: 785,
    height: 760,
  });

  const [tabsByAgent, setTabsByAgent] = useState<
    Record<string, { tabs: TabInfo[]; activeTabId: string | null }>
  >({});

  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [providersModalOpen, setProvidersModalOpen] = useState(false);
  const [newAgentModalOpen, setNewAgentModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>({
    hasMasterPassword: false,
    unlocked: true,
    count: 0,
    encryptionBackend: 'local-aes',
  });

  const activeChatRef = useRef<{ agentId: string | null; chatId: string | null }>({
    agentId: null,
    chatId: null,
  });
  activeChatRef.current = { agentId: selectedAgentId, chatId: selectedChatId };

  const loadAll = useCallback(async () => {
    const [st, provs, ags, gen, vst, updCfg, andSt] = await Promise.all([
      window.kora.settings.get(),
      window.kora.providers.list(),
      window.kora.agents.list(),
      window.kora.chats.list(null),
      window.kora.vault.getStatus(),
      window.kora.updater.getConfig(),
      window.kora.android.getStatus().catch(() => null),
    ]);

    setSettings(st);
    setProviders(provs);
    setAgents(ags);
    setGeneralChats(gen);
    setVaultStatus(vst);
    if (andSt) setAndroidStatus(andSt);

    if (updCfg.autoCheckOnStartup && updCfg.hasGithubToken) {
      void window.kora.updater
        .check()
        .then((res) => setUpdateAvailable(res.state === 'update_ready'))
        .catch(() => undefined);
    }

    const statusObj: Record<string, AgentStatus> = {};
    const brainObj: Record<string, AgentBrainData> = {};
    const chatsMap: Record<string, ChatSummary[]> = {};
    await Promise.all(
      ags.map(async (ag) => {
        statusObj[ag.profile.id] = ag.status;
        brainObj[ag.profile.id] = ag.brain ?? (await window.kora.agents.getBrain(ag.profile.id));
        chatsMap[ag.profile.id] = await window.kora.chats.list(ag.profile.id);
      })
    );
    setAgentStatuses(statusObj);
    setBrainByAgent(brainObj);
    setAgentChatsMap(chatsMap);

    // Select first agent and its first chat on boot
    if (!activeChatRef.current.chatId) {
      if (ags[0]) {
        const firstId = ags[0].profile.id;
        let firstChats = chatsMap[firstId] ?? [];
        if (firstChats.length === 0) {
          const created = await window.kora.chats.create(firstId, 'Nieuwe taak', 'auto');
          firstChats = [
            {
              id: created.id,
              agentId: firstId,
              title: created.title,
              mode: created.mode,
              messageCount: 0,
              tokenUsage: created.tokenUsage,
              createdAt: created.createdAt,
              updatedAt: created.updatedAt,
            },
          ];
          setAgentChatsMap((m) => ({ ...m, [firstId]: firstChats }));
        }
        setSelectedAgentId(firstId);
        setSelectedChatId(firstChats[0].id);
        const full = await window.kora.chats.get(firstId, firstChats[0].id);
        setActiveChat(full);
        const sess = await window.kora.browser.ensureSession(firstId);
        setTabsByAgent((prev) => ({ ...prev, [firstId]: sess }));
      } else if (gen[0]) {
        setSelectedAgentId(null);
        setSelectedChatId(gen[0].id);
        setActiveChat(await window.kora.chats.get(null, gen[0].id));
      } else {
        const created = await window.kora.chats.create(null, 'Nieuwe chat', 'chat');
        setSelectedAgentId(null);
        setSelectedChatId(created.id);
        setActiveChat(created);
        setGeneralChats(await window.kora.chats.list(null));
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const mql = window.matchMedia?.('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const resolved =
        settings.theme === 'auto'
          ? mql?.matches ?? true
            ? 'dark'
            : 'light'
          : settings.theme;
      document.documentElement.setAttribute('data-theme', resolved);
      document.documentElement.setAttribute('data-theme-mode', settings.theme);
      void window.kora.window?.setTitleBarTheme(resolved).catch(() => undefined);
    };
    applyTheme();
    if (settings.theme === 'auto' && mql) {
      mql.addEventListener('change', applyTheme);
      return () => mql.removeEventListener('change', applyTheme);
    }
    return undefined;
  }, [settings.theme]);

  // Subscribe to live IPC push events
  useEffect(() => {
    const unsubStream = window.kora.on.chatStream((ev) => {
      if (
        activeChatRef.current.chatId === ev.chatId &&
        activeChatRef.current.agentId === ev.agentId
      ) {
        setActiveChat((prev) => {
          if (!prev || prev.id !== ev.chatId) return prev;
          const msgs = [...prev.messages];
          const idx = msgs.findIndex((m) => m.id === ev.messageId);
          if (ev.type === 'start' && ev.message) {
            if (idx === -1) msgs.push(ev.message);
            return { ...prev, messages: msgs };
          }
          if (idx === -1) return prev;
          const target = { ...msgs[idx] };
          if (ev.type === 'delta' && ev.delta) {
            target.content = (target.content || '') + ev.delta;
          } else if (ev.type === 'step' && ev.step) {
            target.steps = [...(target.steps ?? []), ev.step];
          } else if (ev.type === 'memory' && ev.memoryUpdate) {
            target.memoryUpdates = [...(target.memoryUpdates ?? []), ev.memoryUpdate];
          } else if (ev.type === 'help' && ev.helpRequest) {
            target.helpRequest = ev.helpRequest;
          } else if ((ev.type === 'done' || ev.type === 'error') && ev.message) {
            msgs[idx] = ev.message;
            return { ...prev, messages: msgs };
          }
          msgs[idx] = target;
          return { ...prev, messages: msgs };
        });
      }

      if (ev.type === 'done' || ev.type === 'error') {
        void window.kora.chats.list(ev.agentId).then((list) => {
          if (ev.agentId) {
            setAgentChatsMap((prev) => ({ ...prev, [ev.agentId!]: list }));
          } else {
            setGeneralChats(list);
          }
        });
      }
    });

    const unsubStatus = window.kora.on.agentStatus((ev) => {
      setAgentStatuses((prev) => ({ ...prev, [ev.agentId]: ev.status }));
      if (ev.detail !== undefined) {
        setStatusDetails((prev) => ({ ...prev, [ev.agentId]: ev.detail! }));
      }
      if (ev.progress !== undefined) {
        setAgentProgressByAgent((prev) => ({ ...prev, [ev.agentId]: ev.progress }));
      } else if (ev.status === 'idle') {
        setAgentProgressByAgent((prev) => ({ ...prev, [ev.agentId]: undefined }));
      }
      if (ev.startedAt !== undefined) {
        setRunStartedAtByAgent((prev) => ({ ...prev, [ev.agentId]: ev.startedAt }));
      } else if (ev.status === 'idle') {
        setRunStartedAtByAgent((prev) => ({ ...prev, [ev.agentId]: undefined }));
      }
    });

    const unsubTabs = window.kora.on.tabsChanged((ev) => {
      setTabsByAgent((prev) => ({
        ...prev,
        [ev.agentId]: { tabs: ev.tabs, activeTabId: ev.activeTabId },
      }));
    });

    const unsubAndroid = window.kora.on.androidStatus((st) => {
      setAndroidStatus(st);
    });

    const unsubMem = window.kora.on.memoryUpdated((ev) => {
      setAgents((prev) =>
        prev.map((a) =>
          a.profile.id === ev.agentId ? { ...a, infoMarkdown: ev.infoMarkdown } : a
        )
      );
    });

    const unsubBrain = window.kora.on.brainUpdated((ev) => {
      setBrainByAgent((prev) => ({ ...prev, [ev.agentId]: ev.brain }));
    });

    const unsubTok = window.kora.on.tokenUsage((ev) => {
      if (activeChatRef.current.chatId === ev.chatId) {
        setActiveChat((prev) =>
          prev && prev.id === ev.chatId ? { ...prev, tokenUsage: ev.tokenUsage } : prev
        );
      }
    });

    return () => {
      unsubStream();
      unsubStatus();
      unsubTabs();
      unsubAndroid();
      unsubMem();
      unsubBrain();
      unsubTok();
    };
  }, []);

  // Sync native WebContentsView bounds and modal/tab overlay hiding
  const anyModalOpen =
    vaultModalOpen || providersModalOpen || newAgentModalOpen || updateModalOpen;
  useEffect(() => {
    const showBrowser =
      Boolean(selectedAgentId) && browserPaneVisible && rightTab === 'browser' && !anyModalOpen;
    void window.kora.browser.setDisplayState({
      displayedAgentId: selectedAgentId,
      bounds: viewportBounds,
      visible: showBrowser,
      overlayHidden: anyModalOpen || rightTab !== 'browser' || !browserPaneVisible,
    });
  }, [selectedAgentId, viewportBounds, browserPaneVisible, rightTab, anyModalOpen]);

  const handleSelectChat = async (agentId: string | null, chatId: string) => {
    setSelectedAgentId(agentId);
    setSelectedChatId(chatId);
    const full = await window.kora.chats.get(agentId, chatId);
    setActiveChat(full);
    if (agentId) {
      const sess = await window.kora.browser.ensureSession(agentId);
      setTabsByAgent((prev) => ({ ...prev, [agentId]: sess }));
    }
  };

  const handleNewGeneralChat = async () => {
    const created = await window.kora.chats.create(null, 'Nieuwe chat', 'chat');
    setGeneralChats(await window.kora.chats.list(null));
    await handleSelectChat(null, created.id);
  };

  const handleNewAgentChat = async (agentId: string) => {
    const created = await window.kora.chats.create(agentId, 'Nieuwe taak', 'auto');
    const list = await window.kora.chats.list(agentId);
    setAgentChatsMap((prev) => ({ ...prev, [agentId]: list }));
    await handleSelectChat(agentId, created.id);
  };

  const handleDeleteChat = async (agentId: string | null, chatId: string) => {
    await window.kora.chats.delete(agentId, chatId);
    const list = await window.kora.chats.list(agentId);
    if (agentId) {
      setAgentChatsMap((prev) => ({ ...prev, [agentId]: list }));
      if (selectedChatId === chatId && list[0]) {
        await handleSelectChat(agentId, list[0].id);
      }
    } else {
      setGeneralChats(list);
      if (selectedChatId === chatId) {
        if (list[0]) {
          await handleSelectChat(null, list[0].id);
        } else if (agents[0]) {
          const agChats = agentChatsMap[agents[0].profile.id] ?? [];
          if (agChats[0]) await handleSelectChat(agents[0].profile.id, agChats[0].id);
        }
      }
    }
  };

  const handleSelectTheme = async (theme: ThemeId) => {
    const next = await window.kora.settings.update({ theme });
    setSettings(next);
  };

  const handleToggleSidebar = async () => {
    const next = await window.kora.settings.update({
      sidebarCollapsed: !settings.sidebarCollapsed,
    });
    setSettings(next);
  };

  const startResizingSplit = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = browserWidthPx;
    const onMove = (mv: MouseEvent) => {
      const delta = startX - mv.clientX;
      setBrowserWidthPx(Math.max(380, Math.min(window.innerWidth - 460, startW + delta)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activeAgent = agents.find((a) => a.profile.id === selectedAgentId) ?? null;
  const activeAgentTabs = selectedAgentId ? tabsByAgent[selectedAgentId] : undefined;

  return (
    <div className="app-shell">
      <Sidebar
        collapsed={settings.sidebarCollapsed}
        onToggleCollapse={() => void handleToggleSidebar()}
        theme={settings.theme}
        onSelectTheme={(t) => void handleSelectTheme(t)}
        agents={agents}
        agentStatuses={agentStatuses}
        generalChats={generalChats}
        agentChatsMap={agentChatsMap}
        selectedAgentId={selectedAgentId}
        selectedChatId={selectedChatId}
        onSelectChat={(aId, cId) => void handleSelectChat(aId, cId)}
        onNewGeneralChat={() => void handleNewGeneralChat()}
        onNewAgentChat={(aId) => void handleNewAgentChat(aId)}
        onOpenNewAgentModal={() => setNewAgentModalOpen(true)}
        onDeleteChat={(aId, cId) => void handleDeleteChat(aId, cId)}
        onOpenPhone={() => {
          setBrowserPaneVisible(true);
          setRightTab('phone');
        }}
        androidStatus={androidStatus}
        onOpenVault={() => setVaultModalOpen(true)}
        onOpenProviders={() => setProvidersModalOpen(true)}
        onOpenUpdates={() => setUpdateModalOpen(true)}
        vaultUnlocked={vaultStatus.unlocked}
        updateAvailable={updateAvailable}
      />

      <main className="workspace-area">
        <ChatPanel
          chat={activeChat}
          agentProfile={activeAgent?.profile ?? null}
          agentStatus={selectedAgentId ? agentStatuses[selectedAgentId] ?? 'idle' : 'idle'}
          statusDetail={selectedAgentId ? statusDetails[selectedAgentId] : undefined}
          agentBrain={selectedAgentId ? (brainByAgent[selectedAgentId] ?? activeAgent?.brain) : undefined}
          agentProgress={selectedAgentId ? agentProgressByAgent[selectedAgentId] : undefined}
          runStartedAt={selectedAgentId ? runStartedAtByAgent[selectedAgentId] : undefined}
          providers={providers}
          defaultProviderId={settings.activeProviderId}
          defaultModel={settings.defaultModel}
          browserPaneVisible={browserPaneVisible}
          onToggleBrowserPane={() => setBrowserPaneVisible((v) => !v)}
          onOpenProfileTab={() => {
            setBrowserPaneVisible(true);
            setRightTab('profile');
          }}
          onOpenBrainTab={() => {
            setBrowserPaneVisible(true);
            setRightTab('brain');
          }}
          onChangeMode={(mode: ChatMode) => {
            if (!activeChat) return;
            void window.kora.chats
              .setMode(activeChat.agentId, activeChat.id, mode)
              .then(setActiveChat);
          }}
          onChangeSpeedMode={
            activeAgent
              ? (speedMode) => {
                  void window.kora.agents
                    .updateProfile(activeAgent.profile.id, { speedMode })
                    .then((updated) => {
                      setAgents((prev) =>
                        prev.map((a) =>
                          a.profile.id === updated.id ? { ...a, profile: updated } : a
                        )
                      );
                    });
                }
              : undefined
          }
          onSendMessage={async (content, providerIdOverride, modelOverride) => {
            if (!activeChat) return;
            // Optimistically ensure local messages load cleanly after send
            await window.kora.agentRun.sendMessage({
              agentId: activeChat.agentId,
              chatId: activeChat.id,
              content,
              mode: activeChat.mode,
              providerIdOverride,
              modelOverride,
            });
            const updated = await window.kora.chats.get(activeChat.agentId, activeChat.id);
            if (updated) setActiveChat(updated);
          }}
          onPauseAgent={() => {
            if (selectedAgentId) void window.kora.agentRun.pause(selectedAgentId);
          }}
          onResumeAgent={(note) => {
            if (selectedAgentId) void window.kora.agentRun.resume(selectedAgentId, note);
          }}
          onStopAgent={() => {
            if (activeChat) void window.kora.agentRun.stop(activeChat.agentId, activeChat.id);
          }}
          onEditFact={async (messageId, factId, newFact) => {
            if (!selectedAgentId || !activeChat) return;
            const res = await window.kora.agents.editLearnedFact(
              selectedAgentId,
              activeChat.id,
              messageId,
              factId,
              newFact
            );
            setActiveChat(res.chat);
          }}
          onUndoFact={async (messageId, factId) => {
            if (!selectedAgentId || !activeChat) return;
            const res = await window.kora.agents.undoLearnedFact(
              selectedAgentId,
              activeChat.id,
              messageId,
              factId
            );
            setActiveChat(res.chat);
          }}
        />

        {activeAgent && browserPaneVisible && (
          <>
            <div className="split-resizer" onMouseDown={startResizingSplit} />
            <BrowserPane
              widthPx={browserWidthPx}
              rightTab={rightTab}
              onChangeRightTab={setRightTab}
              androidStatus={androidStatus}
              onAndroidStatusChange={setAndroidStatus}
              profile={activeAgent.profile}
              infoMarkdown={activeAgent.infoMarkdown}
              brain={brainByAgent[activeAgent.profile.id] ?? activeAgent.brain}
              onAddLesson={async (input) => {
                const updated = await window.kora.agents.addLesson(activeAgent.profile.id, input);
                setBrainByAgent((prev) => ({ ...prev, [activeAgent.profile.id]: updated }));
              }}
              onDeleteLesson={async (lessonId) => {
                const updated = await window.kora.agents.deleteLesson(
                  activeAgent.profile.id,
                  lessonId
                );
                setBrainByAgent((prev) => ({ ...prev, [activeAgent.profile.id]: updated }));
              }}
              providers={providers}
              canDeleteAgent={agents.length > 1}
              agentStatus={agentStatuses[activeAgent.profile.id] ?? 'idle'}
              tabs={activeAgentTabs?.tabs ?? []}
              activeTabId={activeAgentTabs?.activeTabId ?? null}
              onViewportBoundsChange={setViewportBounds}
              onOpenTab={() => {
                void window.kora.browser.openTab(activeAgent.profile.id, 'about:blank');
              }}
              onSwitchTab={(tabId) => {
                void window.kora.browser.switchTab(activeAgent.profile.id, tabId);
              }}
              onCloseTab={(tabId) => {
                void window.kora.browser.closeTab(activeAgent.profile.id, tabId);
              }}
              onNavigate={(url) => {
                void window.kora.browser.navigate(activeAgent.profile.id, url);
              }}
              onGoBack={() => void window.kora.browser.goBack(activeAgent.profile.id)}
              onGoForward={() => void window.kora.browser.goForward(activeAgent.profile.id)}
              onReload={() => void window.kora.browser.reload(activeAgent.profile.id)}
              onToggleSpeed={() => {
                const cur = activeAgent.profile.speedMode;
                const nextMode =
                  cur === 'balanced' ? 'fast' : cur === 'fast' ? 'natural' : 'balanced';
                void window.kora.agents
                  .updateProfile(activeAgent.profile.id, { speedMode: nextMode })
                  .then((updated) => {
                    setAgents((prev) =>
                      prev.map((a) =>
                        a.profile.id === updated.id ? { ...a, profile: updated } : a
                      )
                    );
                  });
              }}
              onPauseAgent={() => void window.kora.agentRun.pause(activeAgent.profile.id)}
              onResumeAgent={() => void window.kora.agentRun.resume(activeAgent.profile.id)}
              onSaveProfile={async (patch) => {
                const updated = await window.kora.agents.updateProfile(
                  activeAgent.profile.id,
                  patch
                );
                setAgents((prev) =>
                  prev.map((a) =>
                    a.profile.id === updated.id ? { ...a, profile: updated } : a
                  )
                );
              }}
              onSaveInfo={async (md) => {
                const updatedMd = await window.kora.agents.updateInfo(
                  activeAgent.profile.id,
                  md
                );
                setAgents((prev) =>
                  prev.map((a) =>
                    a.profile.id === activeAgent.profile.id
                      ? { ...a, infoMarkdown: updatedMd }
                      : a
                  )
                );
              }}
              onDeleteAgent={async () => {
                const delId = activeAgent.profile.id;
                await window.kora.agents.delete(delId);
                const remaining = await window.kora.agents.list();
                setAgents(remaining);
                setRightTab('browser');
                if (remaining[0]) {
                  const list = await window.kora.chats.list(remaining[0].profile.id);
                  setAgentChatsMap((prev) => ({
                    ...prev,
                    [remaining[0].profile.id]: list,
                  }));
                  if (list[0]) await handleSelectChat(remaining[0].profile.id, list[0].id);
                }
              }}
            />
          </>
        )}

        {!activeAgent && browserPaneVisible && rightTab === 'phone' && (
          <>
            <div className="split-resizer" onMouseDown={startResizingSplit} />
            <aside className="right-pane" style={{ width: browserWidthPx }}>
              <div className="right-pane-header">
                <div className="pane-tabs">
                  <button type="button" className="pane-tab active">
                    <Smartphone size={13} />
                    <span>Telefoon</span>
                    {androidStatus?.running && (
                      <span className="status-dot running" style={{ width: 6, height: 6 }} />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  title="Telefoonpaneel sluiten"
                  onClick={() => setBrowserPaneVisible(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <AndroidPhonePane
                status={androidStatus}
                active={true}
                onStatusChange={setAndroidStatus}
              />
            </aside>
          </>
        )}
      </main>

      <VaultModal
        open={vaultModalOpen}
        agents={agents}
        onClose={() => setVaultModalOpen(false)}
        onStatusChange={setVaultStatus}
      />

      <ProvidersModal
        open={providersModalOpen}
        providers={providers}
        settings={settings}
        onClose={() => setProvidersModalOpen(false)}
        onChanged={async () => {
          const [st, provs] = await Promise.all([
            window.kora.settings.get(),
            window.kora.providers.list(),
          ]);
          setSettings(st);
          setProviders(provs);
        }}
      />

      <NewAgentModal
        open={newAgentModalOpen}
        onClose={() => setNewAgentModalOpen(false)}
        onCreate={async (input) => {
          const created = await window.kora.agents.create(input);
          const chats = await window.kora.chats.list(created.profile.id);
          setAgents((prev) => [...prev, created]);
          setAgentChatsMap((prev) => ({ ...prev, [created.profile.id]: chats }));
          setAgentStatuses((prev) => ({ ...prev, [created.profile.id]: 'idle' }));
          const createdBrain =
            created.brain ?? (await window.kora.agents.getBrain(created.profile.id));
          setBrainByAgent((prev) => ({ ...prev, [created.profile.id]: createdBrain }));
          if (chats[0]) {
            await handleSelectChat(created.profile.id, chats[0].id);
          }
        }}
      />

      <UpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        onUpdateAvailabilityChange={setUpdateAvailable}
      />
    </div>
  );
}

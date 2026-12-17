import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, net, safeStorage, shell } from 'electron';
import { IPC } from '../shared/ipc';
import type {
  AgentProfile,
  AppSettings,
  BrowserBounds,
  ChatMode,
  LearnedLessonCategory,
  ProviderConfigInput,
  UpdaterConfigInput,
  VaultCredentialInput,
} from '../shared/types';
import { AgentOrchestrator } from './agent/AgentOrchestrator';
import { SharedAndroidManager } from './android/SharedAndroidManager';
import { AgentBrowserManager } from './browser/AgentBrowserManager';
import { testOpenAIConnection } from './llm/OpenAIClient';
import { DataStore } from './storage/DataStore';
import { SecretBox } from './storage/SecretBox';
import { VaultStore } from './storage/VaultStore';
import {
  createDataBackupAsync,
  getBuildInfo,
  GitHubUpdater,
} from './updater/GitHubUpdater';

let mainWindow: BrowserWindow | null = null;
let browserManager: AgentBrowserManager | null = null;
let orchestrator: AgentOrchestrator | null = null;
let sharedAndroidManager: SharedAndroidManager | null = null;

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow(dataDir: string): void {
  const secretBox = new SecretBox(dataDir, safeStorage);
  const dataStore = new DataStore(dataDir, secretBox);
  const vaultStore = new VaultStore(dataDir, secretBox);
  const initialSettings = dataStore.getSettings();

  const iconPath = path.resolve(__dirname, '../../build/icon.png');
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#212121',
    title: 'Kora',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    ...(isWin
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: '#212121',
            symbolColor: '#ececec',
            height: 44,
          },
        }
      : isMac
        ? { titleBarStyle: 'hiddenInset' as const }
        : {}),
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  browserManager = new AgentBrowserManager(mainWindow, (ev) => {
    sendToRenderer(IPC.EVENT_TABS_CHANGED, ev);
  });

  sharedAndroidManager = new SharedAndroidManager({
    dataDir,
    initialShowWindow: initialSettings.androidShowWindow ?? false,
    onStatusChanged: (st) => sendToRenderer(IPC.EVENT_ANDROID_STATUS, st),
    onShowWindowChanged: (showWin) => {
      dataStore.updateSettings({ androidShowWindow: showWin });
    },
  });

  orchestrator = new AgentOrchestrator(
    dataStore,
    vaultStore,
    browserManager,
    {
      onChatStream: (ev) => sendToRenderer(IPC.EVENT_CHAT_STREAM, ev),
      onAgentStatus: (ev) => sendToRenderer(IPC.EVENT_AGENT_STATUS, ev),
      onMemoryUpdated: (ev) => sendToRenderer(IPC.EVENT_MEMORY_UPDATED, ev),
      onBrainUpdated: (ev) => sendToRenderer(IPC.EVENT_BRAIN_UPDATED, ev),
      onTokenUsage: (ev) => sendToRenderer(IPC.EVENT_TOKEN_USAGE, ev),
    },
    sharedAndroidManager
  );

  // ---- Settings ----
  ipcMain.handle(IPC.SETTINGS_GET, () => dataStore.getSettings());
  ipcMain.handle(IPC.SETTINGS_UPDATE, (_e, patch: Partial<AppSettings>) =>
    dataStore.updateSettings(patch)
  );
  ipcMain.handle(IPC.WINDOW_SET_TITLEBAR_THEME, (_e, theme: 'dark' | 'light') => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const isLight = theme === 'light';
    mainWindow.setBackgroundColor(isLight ? '#ffffff' : '#212121');
    if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay({
        color: isLight ? '#ffffff' : '#212121',
        symbolColor: isLight ? '#0d0d0d' : '#ececec',
        height: 44,
      });
    }
  });

  // ---- Providers ----
  ipcMain.handle(IPC.PROVIDERS_LIST, () => dataStore.listProviders());
  ipcMain.handle(IPC.PROVIDERS_SAVE, (_e, input: ProviderConfigInput) =>
    dataStore.saveProvider(input)
  );
  ipcMain.handle(IPC.PROVIDERS_DELETE, (_e, id: string) =>
    dataStore.deleteProvider(id)
  );
  ipcMain.handle(
    IPC.PROVIDERS_TEST,
    async (
      _e,
      input: { baseUrl: string; apiKey?: string; existingProviderId?: string }
    ) => {
      let apiKey = input.apiKey?.trim() || '';
      if (!apiKey && input.existingProviderId) {
        apiKey = dataStore.getProviderCredentials(input.existingProviderId)?.apiKey ?? '';
      }
      return testOpenAIConnection({ baseUrl: input.baseUrl, apiKey });
    }
  );

  // ---- Agents ----
  ipcMain.handle(IPC.AGENTS_LIST, () => {
    return dataStore.listAgentProfiles().map((profile) => ({
      profile,
      infoMarkdown: dataStore.getAgentInfoMarkdown(profile.id),
      status: orchestrator?.getAgentStatus(profile.id) ?? 'idle',
      brain: dataStore.getAgentBrain(profile.id),
    }));
  });

  ipcMain.handle(IPC.AGENTS_GET, (_e, agentId: string) => {
    const profile = dataStore.getAgentProfile(agentId);
    if (!profile) return null;
    return {
      profile,
      infoMarkdown: dataStore.getAgentInfoMarkdown(agentId),
      status: orchestrator?.getAgentStatus(agentId) ?? 'idle',
      brain: dataStore.getAgentBrain(agentId),
    };
  });

  ipcMain.handle(
    IPC.AGENTS_CREATE,
    (_e, input: Partial<AgentProfile> & { name: string; infoMarkdown?: string }) => {
      const created = dataStore.createAgent(input);
      return {
        ...created,
        status: 'idle' as const,
        brain: dataStore.getAgentBrain(created.profile.id),
      };
    }
  );

  ipcMain.handle(
    IPC.AGENTS_UPDATE_PROFILE,
    (_e, agentId: string, patch: Partial<AgentProfile>) =>
      dataStore.updateAgentProfile(agentId, patch)
  );

  ipcMain.handle(IPC.AGENTS_UPDATE_INFO, (_e, agentId: string, infoMarkdown: string) => {
    const updated = dataStore.updateAgentInfoMarkdown(agentId, infoMarkdown);
    sendToRenderer(IPC.EVENT_MEMORY_UPDATED, { agentId, infoMarkdown: updated });
    return updated;
  });

  ipcMain.handle(
    IPC.AGENTS_EDIT_FACT,
    (_e, agentId: string, chatId: string, messageId: string, factId: string, newFact: string) => {
      const infoMarkdown = dataStore.editLearnedFactInInfo(agentId, factId, newFact);
      const chat = dataStore.updateMemoryRecordInChat(agentId, chatId, messageId, factId, {
        fact: newFact,
        status: 'edited',
      });
      sendToRenderer(IPC.EVENT_MEMORY_UPDATED, { agentId, infoMarkdown });
      return { infoMarkdown, chat };
    }
  );

  ipcMain.handle(
    IPC.AGENTS_UNDO_FACT,
    (_e, agentId: string, chatId: string, messageId: string, factId: string) => {
      const infoMarkdown = dataStore.removeLearnedFactFromInfo(agentId, factId);
      const chat = dataStore.updateMemoryRecordInChat(agentId, chatId, messageId, factId, {
        status: 'undone',
      });
      sendToRenderer(IPC.EVENT_MEMORY_UPDATED, { agentId, infoMarkdown });
      return { infoMarkdown, chat };
    }
  );

  ipcMain.handle(IPC.AGENTS_GET_BRAIN, (_e, agentId: string) =>
    dataStore.getAgentBrain(agentId)
  );

  ipcMain.handle(
    IPC.AGENTS_ADD_LESSON,
    (
      _e,
      agentId: string,
      input: { domain: string; category: LearnedLessonCategory; lesson: string }
    ) => {
      const { brain } = dataStore.addOrReinforceLesson(agentId, {
        domain: input.domain,
        category: input.category,
        lesson: input.lesson,
        source: 'user',
      });
      sendToRenderer(IPC.EVENT_BRAIN_UPDATED, { agentId, brain });
      return brain;
    }
  );

  ipcMain.handle(
    IPC.AGENTS_DELETE_LESSON,
    (_e, agentId: string, lessonId: string) => {
      const brain = dataStore.deleteLesson(agentId, lessonId);
      sendToRenderer(IPC.EVENT_BRAIN_UPDATED, { agentId, brain });
      return brain;
    }
  );

  ipcMain.handle(IPC.AGENTS_DELETE, async (_e, agentId: string) => {
    await orchestrator?.stopAgent(agentId);
    browserManager?.destroyAgentSession(agentId);
    dataStore.deleteAgent(agentId);
  });

  // ---- Chats ----
  ipcMain.handle(IPC.CHATS_LIST, (_e, agentId: string | null) =>
    dataStore.listChats(agentId)
  );
  ipcMain.handle(IPC.CHATS_GET, (_e, agentId: string | null, chatId: string) =>
    dataStore.getChat(agentId, chatId)
  );
  ipcMain.handle(
    IPC.CHATS_CREATE,
    (_e, agentId: string | null, title?: string, mode?: ChatMode) =>
      dataStore.createChat(agentId, title, mode)
  );
  ipcMain.handle(IPC.CHATS_RENAME, (_e, agentId: string | null, chatId: string, title: string) =>
    dataStore.renameChat(agentId, chatId, title)
  );
  ipcMain.handle(IPC.CHATS_SET_MODE, (_e, agentId: string | null, chatId: string, mode: ChatMode) =>
    dataStore.setChatMode(agentId, chatId, mode)
  );
  ipcMain.handle(IPC.CHATS_DELETE, (_e, agentId: string | null, chatId: string) =>
    dataStore.deleteChat(agentId, chatId)
  );

  // ---- Agent Execution ----
  ipcMain.handle(
    IPC.RUN_SEND_MESSAGE,
    (
      _e,
      params: {
        agentId: string | null;
        chatId: string;
        content: string;
        mode?: ChatMode;
        providerIdOverride?: string;
        modelOverride?: string;
      }
    ) => {
      // Fire asynchronously so UI stays reactive and streams arrive live
      void orchestrator?.sendMessage(params).catch((err) => {
        console.error('sendMessage error:', err);
      });
    }
  );
  ipcMain.handle(IPC.RUN_PAUSE, (_e, agentId: string) => orchestrator?.pauseAgent(agentId));
  ipcMain.handle(IPC.RUN_RESUME, (_e, agentId: string, userNote?: string) =>
    orchestrator?.resumeAgent(agentId, userNote)
  );
  ipcMain.handle(IPC.RUN_STOP, (_e, agentId: string | null, chatId?: string) =>
    orchestrator?.stopAgent(agentId, chatId)
  );

  // ---- Browser ----
  ipcMain.handle(IPC.BROWSER_ENSURE_SESSION, (_e, agentId: string) => {
    const profile = dataStore.getAgentProfile(agentId);
    return browserManager!.ensureSession(agentId, profile?.startupUrl);
  });
  ipcMain.handle(IPC.BROWSER_OPEN_TAB, (_e, agentId: string, url?: string) =>
    browserManager!.openTab(agentId, url)
  );
  ipcMain.handle(IPC.BROWSER_SWITCH_TAB, (_e, agentId: string, tabId: string) =>
    browserManager!.switchTab(agentId, tabId)
  );
  ipcMain.handle(IPC.BROWSER_CLOSE_TAB, (_e, agentId: string, tabId: string) =>
    browserManager!.closeTab(agentId, tabId)
  );
  ipcMain.handle(IPC.BROWSER_NAVIGATE, async (_e, agentId: string, url: string, tabId?: string) => {
    await browserManager!.navigate(agentId, url, tabId);
  });
  ipcMain.handle(IPC.BROWSER_GO_BACK, (_e, agentId: string) => browserManager!.goBack(agentId));
  ipcMain.handle(IPC.BROWSER_GO_FORWARD, (_e, agentId: string) =>
    browserManager!.goForward(agentId)
  );
  ipcMain.handle(IPC.BROWSER_RELOAD, (_e, agentId: string) => browserManager!.reload(agentId));
  ipcMain.handle(
    IPC.BROWSER_SET_DISPLAY_STATE,
    (
      _e,
      state: {
        displayedAgentId: string | null;
        bounds: BrowserBounds;
        visible: boolean;
        overlayHidden: boolean;
      }
    ) => {
      browserManager?.setDisplayState(state);
    }
  );

  // ---- Shared Android Phone ----
  ipcMain.handle(IPC.ANDROID_GET_STATUS, () => sharedAndroidManager?.getStatus());
  ipcMain.handle(IPC.ANDROID_SETUP, () => sharedAndroidManager?.setupManagedPhone());
  ipcMain.handle(IPC.ANDROID_START, () => sharedAndroidManager?.startPhone());
  ipcMain.handle(IPC.ANDROID_STOP, () => sharedAndroidManager?.stopPhone());
  ipcMain.handle(IPC.ANDROID_SET_SHOW_WINDOW, (_e, showWindow: boolean) =>
    sharedAndroidManager?.setShowWindow(Boolean(showWindow))
  );
  ipcMain.handle(IPC.ANDROID_SCREENSHOT, () => sharedAndroidManager?.captureScreenFrame() ?? null);
  ipcMain.handle(IPC.ANDROID_TAP, (_e, x: number, y: number) =>
    sharedAndroidManager?.userTap(x, y)
  );
  ipcMain.handle(
    IPC.ANDROID_SWIPE,
    (_e, x1: number, y1: number, x2: number, y2: number, durationMs?: number) =>
      sharedAndroidManager?.userSwipe(x1, y1, x2, y2, durationMs)
  );
  ipcMain.handle(
    IPC.ANDROID_TYPE,
    (_e, text: string, opts?: { clear?: boolean; pressEnter?: boolean }) =>
      sharedAndroidManager?.userType(text, opts)
  );
  ipcMain.handle(IPC.ANDROID_KEY, (_e, key: string) => sharedAndroidManager?.userPressKey(key));
  ipcMain.handle(IPC.ANDROID_OPEN_PLAY_STORE, (_e, queryOrPackage?: string) =>
    sharedAndroidManager?.userOpenPlayStore(queryOrPackage)
  );
  ipcMain.handle(IPC.ANDROID_OPEN_APP, (_e, appOrPackage: string) =>
    sharedAndroidManager?.userOpenApp(appOrPackage)
  );
  ipcMain.handle(IPC.ANDROID_OPEN_URL, (_e, url: string) =>
    sharedAndroidManager?.userOpenUrl(url)
  );
  ipcMain.handle(IPC.ANDROID_LIST_APPS, () => sharedAndroidManager?.userListApps() ?? []);
  ipcMain.handle(IPC.ANDROID_RELEASE_LEASE, (_e, agentId?: string) => {
    sharedAndroidManager?.releaseLease(agentId);
    return sharedAndroidManager?.getStatus();
  });

  // ---- Vault ----
  ipcMain.handle(IPC.VAULT_STATUS, () => vaultStore.getStatus());
  ipcMain.handle(IPC.VAULT_UNLOCK, (_e, masterPassword: string) =>
    vaultStore.unlock(masterPassword)
  );
  ipcMain.handle(IPC.VAULT_LOCK, () => vaultStore.lock());
  ipcMain.handle(
    IPC.VAULT_SET_MASTER,
    (_e, password: string, currentPassword?: string) =>
      vaultStore.setMasterPassword(password, currentPassword)
  );
  ipcMain.handle(IPC.VAULT_REMOVE_MASTER, (_e, currentPassword: string) =>
    vaultStore.removeMasterPassword(currentPassword)
  );
  ipcMain.handle(IPC.VAULT_LIST, () => vaultStore.listForUI());
  ipcMain.handle(IPC.VAULT_SAVE, (_e, input: VaultCredentialInput) =>
    vaultStore.saveCredential(input)
  );
  ipcMain.handle(IPC.VAULT_REVEAL, (_e, id: string) => vaultStore.revealPassword(id));
  ipcMain.handle(IPC.VAULT_DELETE, (_e, id: string) => vaultStore.deleteCredential(id));

  // ---- Private GitHub Updater ----
  const backupsDir = path.join(path.dirname(dataDir), 'backups');
  const buildInfo = getBuildInfo();
  const updater = new GitHubUpdater({
    dataStore,
    dataDir,
    backupsDir,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    portableExePath: process.env.PORTABLE_EXECUTABLE_FILE || undefined,
    appPid: process.pid,
    fetchFn: (input, init) =>
      net.fetch(input, init as Parameters<typeof net.fetch>[1]) as unknown as Promise<Response>,
    onProgress: (ev) => sendToRenderer(IPC.EVENT_UPDATE_PROGRESS, ev),
    onOpenInstaller: (installerPath) => shell.openPath(installerPath),
    onRequestQuit: () => {
      browserManager?.destroyAll();
      sharedAndroidManager?.destroy();
      app.quit();
      const forceTimer = setTimeout(() => app.exit(0), 2500);
      forceTimer.unref();
    },
  });

  ipcMain.handle(IPC.UPDATER_BUILD_INFO, () => getBuildInfo());
  ipcMain.handle(IPC.UPDATER_GET_CONFIG, () =>
    dataStore.getUpdaterConfig({
      repoOwner: buildInfo.repoOwner,
      repoName: buildInfo.repoName,
    })
  );
  ipcMain.handle(IPC.UPDATER_SAVE_CONFIG, (_e, input: UpdaterConfigInput) =>
    dataStore.saveUpdaterConfig(input, {
      repoOwner: buildInfo.repoOwner,
      repoName: buildInfo.repoName,
    })
  );
  ipcMain.handle(IPC.UPDATER_CHECK, () => updater.checkForUpdates());
  ipcMain.handle(IPC.UPDATER_INSTALL, () => updater.downloadAndInstallUpdate());
  ipcMain.handle(IPC.UPDATER_BACKUP, async () => ({
    backupPath: await createDataBackupAsync(dataDir, backupsDir),
  }));
  ipcMain.handle(IPC.UPDATER_OPEN_INSTALLER, async () => {
    const p = updater.getLastDownloadedInstallerPath();
    if (!p || !fs.existsSync(p)) {
      return { ok: false, error: 'Nog geen gedownloade installer gevonden.' };
    }
    const err = await shell.openPath(p);
    return { ok: err === '', error: err || undefined };
  });
  ipcMain.handle(IPC.UPDATER_REVEAL_INSTALLER, async () => {
    const p = updater.getLastDownloadedInstallerPath();
    if (!p || !fs.existsSync(p)) {
      return { ok: false };
    }
    shell.showItemInFolder(p);
    return { ok: true };
  });

  const devUrl = process.env.KORA_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    browserManager?.destroyAll();
    browserManager = null;
    sharedAndroidManager?.destroy();
    sharedAndroidManager = null;
    mainWindow = null;
  });
}

app.setName('Kora');

app.whenReady().then(() => {
  const dataDir = process.env.KORA_DATA_DIR || path.join(app.getPath('userData'), 'kora-data');
  createWindow(dataDir);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(dataDir);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

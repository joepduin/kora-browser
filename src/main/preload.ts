import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type {
  AgentStatusEvent,
  AndroidPhoneStatus,
  BrainUpdatedEvent,
  ChatStreamEvent,
  KoraApi,
  MemoryUpdatedEvent,
  TabsChangedEvent,
  TokenUsageEvent,
  UpdateProgressEvent,
} from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: KoraApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
    update: (patch) => ipcRenderer.invoke(IPC.SETTINGS_UPDATE, patch),
  },
  providers: {
    list: () => ipcRenderer.invoke(IPC.PROVIDERS_LIST),
    save: (input) => ipcRenderer.invoke(IPC.PROVIDERS_SAVE, input),
    delete: (id) => ipcRenderer.invoke(IPC.PROVIDERS_DELETE, id),
    test: (input) => ipcRenderer.invoke(IPC.PROVIDERS_TEST, input),
  },
  agents: {
    list: () => ipcRenderer.invoke(IPC.AGENTS_LIST),
    get: (agentId) => ipcRenderer.invoke(IPC.AGENTS_GET, agentId),
    create: (input) => ipcRenderer.invoke(IPC.AGENTS_CREATE, input),
    updateProfile: (agentId, patch) =>
      ipcRenderer.invoke(IPC.AGENTS_UPDATE_PROFILE, agentId, patch),
    updateInfo: (agentId, infoMarkdown) =>
      ipcRenderer.invoke(IPC.AGENTS_UPDATE_INFO, agentId, infoMarkdown),
    editLearnedFact: (agentId, chatId, messageId, factId, newFact) =>
      ipcRenderer.invoke(IPC.AGENTS_EDIT_FACT, agentId, chatId, messageId, factId, newFact),
    undoLearnedFact: (agentId, chatId, messageId, factId) =>
      ipcRenderer.invoke(IPC.AGENTS_UNDO_FACT, agentId, chatId, messageId, factId),
    getBrain: (agentId) => ipcRenderer.invoke(IPC.AGENTS_GET_BRAIN, agentId),
    addLesson: (agentId, input) => ipcRenderer.invoke(IPC.AGENTS_ADD_LESSON, agentId, input),
    deleteLesson: (agentId, lessonId) =>
      ipcRenderer.invoke(IPC.AGENTS_DELETE_LESSON, agentId, lessonId),
    delete: (agentId) => ipcRenderer.invoke(IPC.AGENTS_DELETE, agentId),
  },
  chats: {
    list: (agentId) => ipcRenderer.invoke(IPC.CHATS_LIST, agentId),
    get: (agentId, chatId) => ipcRenderer.invoke(IPC.CHATS_GET, agentId, chatId),
    create: (agentId, title, mode) =>
      ipcRenderer.invoke(IPC.CHATS_CREATE, agentId, title, mode),
    rename: (agentId, chatId, title) =>
      ipcRenderer.invoke(IPC.CHATS_RENAME, agentId, chatId, title),
    setMode: (agentId, chatId, mode) =>
      ipcRenderer.invoke(IPC.CHATS_SET_MODE, agentId, chatId, mode),
    delete: (agentId, chatId) => ipcRenderer.invoke(IPC.CHATS_DELETE, agentId, chatId),
  },
  agentRun: {
    sendMessage: (params) => ipcRenderer.invoke(IPC.RUN_SEND_MESSAGE, params),
    pause: (agentId) => ipcRenderer.invoke(IPC.RUN_PAUSE, agentId),
    resume: (agentId, userNote) => ipcRenderer.invoke(IPC.RUN_RESUME, agentId, userNote),
    stop: (agentId, chatId) => ipcRenderer.invoke(IPC.RUN_STOP, agentId, chatId),
  },
  browser: {
    ensureSession: (agentId) => ipcRenderer.invoke(IPC.BROWSER_ENSURE_SESSION, agentId),
    openTab: (agentId, url) => ipcRenderer.invoke(IPC.BROWSER_OPEN_TAB, agentId, url),
    switchTab: (agentId, tabId) => ipcRenderer.invoke(IPC.BROWSER_SWITCH_TAB, agentId, tabId),
    closeTab: (agentId, tabId) => ipcRenderer.invoke(IPC.BROWSER_CLOSE_TAB, agentId, tabId),
    navigate: (agentId, url, tabId) =>
      ipcRenderer.invoke(IPC.BROWSER_NAVIGATE, agentId, url, tabId),
    goBack: (agentId) => ipcRenderer.invoke(IPC.BROWSER_GO_BACK, agentId),
    goForward: (agentId) => ipcRenderer.invoke(IPC.BROWSER_GO_FORWARD, agentId),
    reload: (agentId) => ipcRenderer.invoke(IPC.BROWSER_RELOAD, agentId),
    setDisplayState: (state) => ipcRenderer.invoke(IPC.BROWSER_SET_DISPLAY_STATE, state),
  },
  android: {
    getStatus: () => ipcRenderer.invoke(IPC.ANDROID_GET_STATUS),
    setup: () => ipcRenderer.invoke(IPC.ANDROID_SETUP),
    start: () => ipcRenderer.invoke(IPC.ANDROID_START),
    stop: () => ipcRenderer.invoke(IPC.ANDROID_STOP),
    setShowWindow: (showWindow) => ipcRenderer.invoke(IPC.ANDROID_SET_SHOW_WINDOW, showWindow),
    screenshot: () => ipcRenderer.invoke(IPC.ANDROID_SCREENSHOT),
    tap: (x, y) => ipcRenderer.invoke(IPC.ANDROID_TAP, x, y),
    swipe: (x1, y1, x2, y2, durationMs) =>
      ipcRenderer.invoke(IPC.ANDROID_SWIPE, x1, y1, x2, y2, durationMs),
    type: (text, opts) => ipcRenderer.invoke(IPC.ANDROID_TYPE, text, opts),
    pressKey: (key) => ipcRenderer.invoke(IPC.ANDROID_KEY, key),
    openPlayStore: (queryOrPackage) =>
      ipcRenderer.invoke(IPC.ANDROID_OPEN_PLAY_STORE, queryOrPackage),
    openApp: (appOrPackage) => ipcRenderer.invoke(IPC.ANDROID_OPEN_APP, appOrPackage),
    openUrl: (url) => ipcRenderer.invoke(IPC.ANDROID_OPEN_URL, url),
    listApps: () => ipcRenderer.invoke(IPC.ANDROID_LIST_APPS),
    releaseLease: () => ipcRenderer.invoke(IPC.ANDROID_RELEASE_LEASE),
    ensureWifi: () => ipcRenderer.invoke(IPC.ANDROID_ENSURE_WIFI),
  },
  vault: {
    getStatus: () => ipcRenderer.invoke(IPC.VAULT_STATUS),
    unlock: (masterPassword) => ipcRenderer.invoke(IPC.VAULT_UNLOCK, masterPassword),
    lock: () => ipcRenderer.invoke(IPC.VAULT_LOCK),
    setMasterPassword: (password, currentPassword) =>
      ipcRenderer.invoke(IPC.VAULT_SET_MASTER, password, currentPassword),
    removeMasterPassword: (currentPassword) =>
      ipcRenderer.invoke(IPC.VAULT_REMOVE_MASTER, currentPassword),
    list: () => ipcRenderer.invoke(IPC.VAULT_LIST),
    save: (input) => ipcRenderer.invoke(IPC.VAULT_SAVE, input),
    revealPassword: (id) => ipcRenderer.invoke(IPC.VAULT_REVEAL, id),
    delete: (id) => ipcRenderer.invoke(IPC.VAULT_DELETE, id),
  },
  updater: {
    getBuildInfo: () => ipcRenderer.invoke(IPC.UPDATER_BUILD_INFO),
    getConfig: () => ipcRenderer.invoke(IPC.UPDATER_GET_CONFIG),
    saveConfig: (input) => ipcRenderer.invoke(IPC.UPDATER_SAVE_CONFIG, input),
    check: () => ipcRenderer.invoke(IPC.UPDATER_CHECK),
    downloadAndInstall: () => ipcRenderer.invoke(IPC.UPDATER_INSTALL),
    createBackup: () => ipcRenderer.invoke(IPC.UPDATER_BACKUP),
    openDownloadedInstaller: () => ipcRenderer.invoke(IPC.UPDATER_OPEN_INSTALLER),
    revealDownloadedInstaller: () => ipcRenderer.invoke(IPC.UPDATER_REVEAL_INSTALLER),
  },
  on: {
    chatStream: (cb) => subscribe<ChatStreamEvent>(IPC.EVENT_CHAT_STREAM, cb),
    agentStatus: (cb) => subscribe<AgentStatusEvent>(IPC.EVENT_AGENT_STATUS, cb),
    tabsChanged: (cb) => subscribe<TabsChangedEvent>(IPC.EVENT_TABS_CHANGED, cb),
    androidStatus: (cb) => subscribe<AndroidPhoneStatus>(IPC.EVENT_ANDROID_STATUS, cb),
    memoryUpdated: (cb) => subscribe<MemoryUpdatedEvent>(IPC.EVENT_MEMORY_UPDATED, cb),
    brainUpdated: (cb) => subscribe<BrainUpdatedEvent>(IPC.EVENT_BRAIN_UPDATED, cb),
    tokenUsage: (cb) => subscribe<TokenUsageEvent>(IPC.EVENT_TOKEN_USAGE, cb),
    updateProgress: (cb) => subscribe<UpdateProgressEvent>(IPC.EVENT_UPDATE_PROGRESS, cb),
  },
  window: {
    setTitleBarTheme: (theme) => ipcRenderer.invoke(IPC.WINDOW_SET_TITLEBAR_THEME, theme),
  },
};

contextBridge.exposeInMainWorld('kora', api);

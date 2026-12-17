export type ThemeId = 'dark' | 'light' | 'auto';

export type ProviderPresetId =
  | 'openai'
  | 'openrouter'
  | 'xai'
  | 'groq'
  | 'deepseek'
  | 'ollama'
  | 'lmstudio'
  | 'custom';

export interface ModelPricing {
  promptPer1M: number;
  cachedPer1M: number;
  completionPer1M: number;
}

export interface ProviderConfig {
  id: string;
  name: string;
  preset: ProviderPresetId;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint?: string;
  models: string[];
  enabled: boolean;
  pricing?: Record<string, ModelPricing>;
}

export interface ProviderConfigInput {
  id?: string;
  name: string;
  preset: ProviderPresetId;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  models: string[];
  enabled: boolean;
  pricing?: Record<string, ModelPricing>;
}

export interface AppSettings {
  theme: ThemeId;
  activeProviderId: string | null;
  defaultModel: string;
  defaultStrongModel?: string;
  language: 'nl' | 'en';
  sidebarCollapsed: boolean;
  browserSplitRatio: number;
  androidShowWindow?: boolean;
}

export type AndroidPhoneState =
  | 'not_installed'
  | 'installing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error';

export type AndroidSetupStage =
  | 'idle'
  | 'checking'
  | 'downloading_jre'
  | 'downloading_tools'
  | 'installing_sdk'
  | 'creating_avd'
  | 'ready'
  | 'error';

export interface AndroidPhoneStatus {
  state: AndroidPhoneState;
  installed: boolean;
  running: boolean;
  booted: boolean;
  deviceSerial: string | null;
  avdName: string;
  showWindow: boolean;
  screenWidth: number;
  screenHeight: number;
  currentPackage?: string;
  playStoreReady: boolean;
  wifiConnected?: boolean;
  internetConnected?: boolean;
  wifiSsid?: string;
  leaseOwnerAgentId: string | null;
  leaseOwnerAgentName: string | null;
  leaseReason?: string;
  queueLength: number;
  setupStage: AndroidSetupStage;
  setupPercent?: number;
  setupMessage?: string;
  lastError?: string;
  managedSdkDir: string;
  externalDeviceConnected?: boolean;
}

export interface AndroidScreenFrame {
  dataUrl: string;
  width: number;
  height: number;
  timestamp: number;
}

export interface AndroidAppInfo {
  packageName: string;
  label?: string;
}

export type AgentSpeedMode = 'fast' | 'balanced' | 'natural';

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_for_user'
  | 'error';

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  instructions: string;
  avatarColor: string;
  speedMode: AgentSpeedMode;
  providerId?: string;
  workerModel?: string;
  dualModelEnabled: boolean;
  strongProviderId?: string;
  strongModel?: string;
  startupUrl?: string;
  autoSaveFacts: boolean;
  createdAt: number;
  updatedAt: number;
}

export type SurveyOutcome = 'completed' | 'screenout' | 'quota_full' | 'abandoned';

export type LearnedLessonCategory =
  | 'auto_advance'
  | 'navigation'
  | 'screener'
  | 'widget'
  | 'consistency'
  | 'trap'
  | 'general';

export interface LearnedLesson {
  id: string;
  domain: string;
  category: LearnedLessonCategory;
  lesson: string;
  confidence: number;
  source: 'auto' | 'agent' | 'user';
  createdAt: number;
  updatedAt: number;
}

export interface SurveyRunRecord {
  id: string;
  domain: string;
  title: string;
  outcome: SurveyOutcome;
  stepsCount: number;
  durationMs: number;
  note?: string;
  timestamp: number;
}

export interface AgentBrainData {
  lessons: LearnedLesson[];
  history: SurveyRunRecord[];
  stats: {
    completed: number;
    screenouts: number;
    quotaFull: number;
    totalRuns: number;
  };
}

export interface BrainUpdatedEvent {
  agentId: string;
  brain: AgentBrainData;
}

export interface AgentWithInfo {
  profile: AgentProfile;
  infoMarkdown: string;
  status: AgentStatus;
  statusDetail?: string;
  brain?: AgentBrainData;
}

export type ChatMode = 'auto' | 'chat' | 'browser';

export interface ToolStepRecord {
  id: string;
  index: number;
  toolName: string;
  summary: string;
  ok: boolean;
  durationMs: number;
  tokensUsed?: number;
  screenshotPreview?: boolean;
  localFastPath?: boolean;
  thinkingUsed?: boolean;
  tileCount?: number;
  timestamp: number;
}

export interface MemoryUpdateRecord {
  id: string;
  factId: string;
  category: string;
  fact: string;
  status: 'saved' | 'edited' | 'undone';
  timestamp: number;
}

export interface TokenUsageStats {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  llmCalls: number;
}

export interface TaskPlanState {
  goal: string;
  currentStep: string;
  completedSteps: string[];
  notes: string[];
}

export interface HelpRequestInfo {
  reason: string;
  blockerType?: 'captcha' | '2fa' | 'login' | 'payment' | 'clarification' | 'loop';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  mode?: ChatMode;
  steps?: ToolStepRecord[];
  memoryUpdates?: MemoryUpdateRecord[];
  helpRequest?: HelpRequestInfo;
  modelUsed?: string;
  tokenDelta?: TokenUsageStats;
  createdAt: number;
}

export interface ChatSession {
  id: string;
  agentId: string | null;
  title: string;
  mode: ChatMode;
  messages: ChatMessage[];
  tokenUsage: TokenUsageStats;
  taskPlan?: TaskPlanState;
  createdAt: number;
  updatedAt: number;
}

export interface ChatSummary {
  id: string;
  agentId: string | null;
  title: string;
  mode: ChatMode;
  messageCount: number;
  tokenUsage: TokenUsageStats;
  updatedAt: number;
  createdAt: number;
}

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export type VaultScope = 'all' | 'selected' | 'agent';

export interface VaultCredentialInput {
  id?: string;
  title: string;
  domains: string[];
  username: string;
  password?: string;
  notes?: string;
  scope: VaultScope;
  allowedAgentIds: string[];
}

export interface VaultCredentialUI {
  id: string;
  title: string;
  domains: string[];
  username: string;
  hasPassword: boolean;
  notes?: string;
  scope: VaultScope;
  allowedAgentIds: string[];
  createdAt: number;
  updatedAt: number;
}

/** Strict Zero-Leak metadata exposed to the LLM — never includes passwords */
export interface VaultCredentialMetadata {
  id: string;
  title: string;
  domains: string[];
  username: string;
}

export interface VaultStatus {
  hasMasterPassword: boolean;
  unlocked: boolean;
  count: number;
  encryptionBackend: 'dpapi' | 'local-aes';
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentStatusEvent {
  agentId: string;
  chatId?: string;
  status: AgentStatus;
  detail?: string;
  progress?: string;
  startedAt?: number;
  helpRequest?: HelpRequestInfo;
}

export interface ChatStreamEvent {
  chatId: string;
  agentId: string | null;
  messageId: string;
  type: 'start' | 'delta' | 'step' | 'memory' | 'help' | 'done' | 'error';
  delta?: string;
  step?: ToolStepRecord;
  memoryUpdate?: MemoryUpdateRecord;
  helpRequest?: HelpRequestInfo;
  message?: ChatMessage;
  error?: string;
}

export interface TabsChangedEvent {
  agentId: string;
  tabs: TabInfo[];
  activeTabId: string | null;
}

export interface MemoryUpdatedEvent {
  agentId: string;
  infoMarkdown: string;
  update?: MemoryUpdateRecord;
}

export interface TokenUsageEvent {
  chatId: string;
  agentId: string | null;
  tokenUsage: TokenUsageStats;
}

export interface ProviderTestResult {
  ok: boolean;
  message: string;
  models?: string[];
  latencyMs?: number;
}

export interface BuildInfo {
  version: string;
  commitSha: string;
  shortSha: string;
  builtAt: string;
  repoOwner: string;
  repoName: string;
}

export interface UpdaterConfig {
  repoOwner: string;
  repoName: string;
  branch: string;
  autoCheckOnStartup: boolean;
  hasGithubToken: boolean;
  tokenHint?: string;
}

export interface UpdaterConfigInput {
  repoOwner?: string;
  repoName?: string;
  branch?: string;
  autoCheckOnStartup?: boolean;
  githubToken?: string;
  clearGithubToken?: boolean;
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'update_ready'
  | 'build_in_progress'
  | 'auth_required'
  | 'error';

export interface UpdateCheckResult {
  state: UpdateState;
  message: string;
  currentVersion: string;
  currentCommitSha: string;
  currentShortSha: string;
  latestCommitSha?: string;
  latestShortSha?: string;
  latestCommitMessage?: string;
  latestCommitDate?: string;
  releaseTag?: string;
  releaseVersion?: string;
  releaseCommitSha?: string;
  installerAssetId?: number;
  installerFile?: string;
  installerSize?: number;
  installerSha256?: string;
  checkedAt: number;
}

export interface UpdateProgressEvent {
  stage: 'backing_up' | 'downloading' | 'verifying' | 'installing' | 'done' | 'error';
  percent?: number;
  message: string;
  backupPath?: string;
  installerPath?: string;
}

export interface UpdateInstallResult {
  started: boolean;
  mode: 'windows_interactive_installer' | 'windows_portable_replace' | 'downloaded_only';
  backupPath: string;
  installerPath: string;
  sha256: string;
  message: string;
}

export interface KoraApi {
  settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  providers: {
    list(): Promise<ProviderConfig[]>;
    save(input: ProviderConfigInput): Promise<ProviderConfig>;
    delete(id: string): Promise<void>;
    test(input: { baseUrl: string; apiKey?: string; existingProviderId?: string }): Promise<ProviderTestResult>;
  };
  agents: {
    list(): Promise<AgentWithInfo[]>;
    get(agentId: string): Promise<AgentWithInfo | null>;
    create(input: Partial<AgentProfile> & { name: string; infoMarkdown?: string }): Promise<AgentWithInfo>;
    updateProfile(agentId: string, patch: Partial<AgentProfile>): Promise<AgentProfile>;
    updateInfo(agentId: string, infoMarkdown: string): Promise<string>;
    editLearnedFact(agentId: string, chatId: string, messageId: string, factId: string, newFact: string): Promise<{ infoMarkdown: string; chat: ChatSession }>;
    undoLearnedFact(agentId: string, chatId: string, messageId: string, factId: string): Promise<{ infoMarkdown: string; chat: ChatSession }>;
    getBrain(agentId: string): Promise<AgentBrainData>;
    addLesson(agentId: string, input: { domain: string; category: LearnedLessonCategory; lesson: string }): Promise<AgentBrainData>;
    deleteLesson(agentId: string, lessonId: string): Promise<AgentBrainData>;
    delete(agentId: string): Promise<void>;
  };
  chats: {
    list(agentId: string | null): Promise<ChatSummary[]>;
    get(agentId: string | null, chatId: string): Promise<ChatSession | null>;
    create(agentId: string | null, title?: string, mode?: ChatMode): Promise<ChatSession>;
    rename(agentId: string | null, chatId: string, title: string): Promise<ChatSession>;
    setMode(agentId: string | null, chatId: string, mode: ChatMode): Promise<ChatSession>;
    delete(agentId: string | null, chatId: string): Promise<void>;
  };
  agentRun: {
    sendMessage(params: {
      agentId: string | null;
      chatId: string;
      content: string;
      mode?: ChatMode;
      providerIdOverride?: string;
      modelOverride?: string;
    }): Promise<void>;
    pause(agentId: string): Promise<void>;
    resume(agentId: string, userNote?: string): Promise<void>;
    stop(agentId: string | null, chatId?: string): Promise<void>;
  };
  browser: {
    ensureSession(agentId: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
    openTab(agentId: string, url?: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
    switchTab(agentId: string, tabId: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
    closeTab(agentId: string, tabId: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
    navigate(agentId: string, url: string, tabId?: string): Promise<void>;
    goBack(agentId: string): Promise<void>;
    goForward(agentId: string): Promise<void>;
    reload(agentId: string): Promise<void>;
    setDisplayState(state: {
      displayedAgentId: string | null;
      bounds: BrowserBounds;
      visible: boolean;
      overlayHidden: boolean;
    }): Promise<void>;
  };
  android: {
    getStatus(): Promise<AndroidPhoneStatus>;
    setup(): Promise<AndroidPhoneStatus>;
    start(): Promise<AndroidPhoneStatus>;
    stop(): Promise<AndroidPhoneStatus>;
    setShowWindow(showWindow: boolean): Promise<AndroidPhoneStatus>;
    screenshot(): Promise<AndroidScreenFrame | null>;
    tap(x: number, y: number): Promise<void>;
    swipe(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<void>;
    type(text: string, opts?: { clear?: boolean; pressEnter?: boolean }): Promise<void>;
    pressKey(key: string): Promise<void>;
    openPlayStore(queryOrPackage?: string): Promise<void>;
    openApp(appOrPackage: string): Promise<{ openedPlayStore?: boolean; packageName: string }>;
    openUrl(url: string): Promise<void>;
    listApps(): Promise<AndroidAppInfo[]>;
    releaseLease(): Promise<AndroidPhoneStatus>;
    ensureWifi(): Promise<AndroidPhoneStatus>;
  };
  vault: {
    getStatus(): Promise<VaultStatus>;
    unlock(masterPassword: string): Promise<VaultStatus>;
    lock(): Promise<VaultStatus>;
    setMasterPassword(password: string, currentPassword?: string): Promise<VaultStatus>;
    removeMasterPassword(currentPassword: string): Promise<VaultStatus>;
    list(): Promise<VaultCredentialUI[]>;
    save(input: VaultCredentialInput): Promise<VaultCredentialUI>;
    revealPassword(id: string): Promise<string>;
    delete(id: string): Promise<void>;
  };
  updater: {
    getBuildInfo(): Promise<BuildInfo>;
    getConfig(): Promise<UpdaterConfig>;
    saveConfig(input: UpdaterConfigInput): Promise<UpdaterConfig>;
    check(): Promise<UpdateCheckResult>;
    downloadAndInstall(): Promise<UpdateInstallResult>;
    createBackup(): Promise<{ backupPath: string }>;
    openDownloadedInstaller(): Promise<{ ok: boolean; error?: string }>;
    revealDownloadedInstaller(): Promise<{ ok: boolean }>;
  };
  on: {
    chatStream(cb: (ev: ChatStreamEvent) => void): () => void;
    agentStatus(cb: (ev: AgentStatusEvent) => void): () => void;
    tabsChanged(cb: (ev: TabsChangedEvent) => void): () => void;
    androidStatus(cb: (ev: AndroidPhoneStatus) => void): () => void;
    memoryUpdated(cb: (ev: MemoryUpdatedEvent) => void): () => void;
    brainUpdated(cb: (ev: BrainUpdatedEvent) => void): () => void;
    tokenUsage(cb: (ev: TokenUsageEvent) => void): () => void;
    updateProgress(cb: (ev: UpdateProgressEvent) => void): () => void;
  };
  window?: {
    setTitleBarTheme(theme: 'dark' | 'light'): Promise<void>;
  };
}

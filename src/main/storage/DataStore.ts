import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AVATAR_COLORS,
  DEFAULT_AGENT_INFO_TEMPLATE,
  DEFAULT_AGENT_INSTRUCTIONS,
  PROVIDER_PRESETS,
} from '../../shared/presets';
import type {
  AgentBrainData,
  AgentProfile,
  AppSettings,
  ChatMessage,
  ChatMode,
  ChatSession,
  ChatSummary,
  LearnedLesson,
  LearnedLessonCategory,
  MemoryUpdateRecord,
  ProviderConfig,
  ProviderConfigInput,
  SurveyRunRecord,
  TokenUsageStats,
  UpdaterConfig,
  UpdaterConfigInput,
} from '../../shared/types';
import { SecretBox } from './SecretBox';

interface StoredUpdaterRecord {
  repoOwner: string;
  repoName: string;
  branch: string;
  autoCheckOnStartup: boolean;
  encryptedGithubToken?: string;
  tokenHint?: string;
}

interface StoredProviderRecord {
  id: string;
  name: string;
  preset: ProviderConfig['preset'];
  baseUrl: string;
  encryptedApiKey?: string;
  apiKeyHint?: string;
  models: string[];
  enabled: boolean;
  pricing?: ProviderConfig['pricing'];
}

export function emptyTokenUsage(): TokenUsageStats {
  return {
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    llmCalls: 0,
  };
}

export function emptyAgentBrain(): AgentBrainData {
  return {
    lessons: [],
    history: [],
    stats: {
      completed: 0,
      screenouts: 0,
      quotaFull: 0,
      totalRuns: 0,
    },
  };
}

export function normalizeDomain(raw?: string): string {
  const s = (raw || '').trim().toLowerCase();
  if (!s || s === 'global' || s === '*') return 'global';
  let host = s;
  if (s.includes('://')) {
    try {
      host = new URL(s).hostname.toLowerCase();
    } catch {
      host = s.split('/')[0];
    }
  } else {
    host = s.split('/')[0].split(':')[0];
  }
  host = host.replace(/^www\./, '').trim();
  return host || 'global';
}

function atomicWriteFile(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  atomicWriteFile(targetPath, JSON.stringify(data, null, 2));
}

function safeReadJson<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) {
    throw new Error('Ongeldige identifier.');
  }
  return cleaned;
}

export class DataStore {
  readonly rootDir: string;
  readonly secretBox: SecretBox;

  private readonly settingsPath: string;
  private readonly providersPath: string;
  private readonly updaterPath: string;
  private readonly agentsDir: string;
  private readonly generalChatsDir: string;

  constructor(rootDir: string, secretBox: SecretBox, seedDefaultAgent = true) {
    this.rootDir = rootDir;
    this.secretBox = secretBox;
    this.settingsPath = path.join(rootDir, 'settings.json');
    this.providersPath = path.join(rootDir, 'providers.json');
    this.updaterPath = path.join(rootDir, 'updater.json');
    this.agentsDir = path.join(rootDir, 'agents');
    this.generalChatsDir = path.join(rootDir, 'general-chats');

    fs.mkdirSync(this.agentsDir, { recursive: true });
    fs.mkdirSync(this.generalChatsDir, { recursive: true });

    if (!fs.existsSync(this.providersPath)) {
      this.seedDefaultProviders();
    }
    if (!fs.existsSync(this.settingsPath)) {
      this.seedDefaultSettings();
    }
    if (seedDefaultAgent && this.listAgentIds().length === 0) {
      this.createAgent({
        name: 'Bram — Survey Persona',
        role: 'Nederlandse consument & survey-respondent',
        instructions: DEFAULT_AGENT_INSTRUCTIONS,
        speedMode: 'balanced',
        dualModelEnabled: false,
        autoSaveFacts: true,
        startupUrl: 'about:blank',
        infoMarkdown: DEFAULT_AGENT_INFO_TEMPLATE,
      });
    }
  }

  private seedDefaultProviders(): void {
    const openaiPreset = PROVIDER_PRESETS[0];
    const initial: StoredProviderRecord[] = [
      {
        id: 'provider-openai',
        name: openaiPreset.name,
        preset: openaiPreset.id,
        baseUrl: openaiPreset.baseUrl,
        models: [...openaiPreset.defaultModels],
        enabled: true,
      },
    ];
    atomicWriteJson(this.providersPath, initial);
  }

  private seedDefaultSettings(): void {
    const defaults: AppSettings = {
      theme: 'dark',
      activeProviderId: 'provider-openai',
      defaultModel: 'gpt-4.1-mini',
      defaultStrongModel: 'gpt-4.1',
      language: 'nl',
      sidebarCollapsed: false,
      browserSplitRatio: 0.52,
      androidShowWindow: false,
    };
    atomicWriteJson(this.settingsPath, defaults);
  }

  // ---- Settings ----

  getSettings(): AppSettings {
    const current = safeReadJson<AppSettings>(this.settingsPath);
    const rawTheme = current?.theme as string | undefined;
    const theme: AppSettings['theme'] =
      rawTheme === 'light' || rawTheme === 'auto' || rawTheme === 'dark' ? rawTheme : 'dark';
    return {
      theme,
      activeProviderId: current?.activeProviderId ?? 'provider-openai',
      defaultModel: current?.defaultModel ?? 'gpt-4.1-mini',
      defaultStrongModel: current?.defaultStrongModel ?? 'gpt-4.1',
      language: current?.language ?? 'nl',
      sidebarCollapsed: current?.sidebarCollapsed ?? false,
      browserSplitRatio: current?.browserSplitRatio ?? 0.52,
      androidShowWindow: current?.androidShowWindow ?? false,
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next: AppSettings = {
      ...this.getSettings(),
      ...patch,
    };
    atomicWriteJson(this.settingsPath, next);
    return next;
  }

  // ---- Providers ----

  private readStoredProviders(): StoredProviderRecord[] {
    return safeReadJson<StoredProviderRecord[]>(this.providersPath) ?? [];
  }

  listProviders(): ProviderConfig[] {
    return this.readStoredProviders().map((p) => ({
      id: p.id,
      name: p.name,
      preset: p.preset,
      baseUrl: p.baseUrl.replace(/\/+$/, ''),
      hasApiKey: Boolean(p.encryptedApiKey),
      apiKeyHint: p.apiKeyHint,
      models: p.models,
      enabled: p.enabled,
      pricing: p.pricing,
    }));
  }

  getProviderCredentials(providerId: string): { config: ProviderConfig; apiKey: string } | null {
    const record = this.readStoredProviders().find((p) => p.id === providerId);
    if (!record) return null;
    const apiKey = record.encryptedApiKey ? this.secretBox.decrypt(record.encryptedApiKey) : '';
    return {
      config: {
        id: record.id,
        name: record.name,
        preset: record.preset,
        baseUrl: record.baseUrl.replace(/\/+$/, ''),
        hasApiKey: Boolean(record.encryptedApiKey),
        apiKeyHint: record.apiKeyHint,
        models: record.models,
        enabled: record.enabled,
        pricing: record.pricing,
      },
      apiKey,
    };
  }

  saveProvider(input: ProviderConfigInput): ProviderConfig {
    const list = this.readStoredProviders();
    const id = input.id ? sanitizeId(input.id) : `provider-${crypto.randomUUID().slice(0, 8)}`;
    const existingIdx = list.findIndex((p) => p.id === id);
    const existing = existingIdx >= 0 ? list[existingIdx] : undefined;

    let encryptedApiKey = existing?.encryptedApiKey;
    let apiKeyHint = existing?.apiKeyHint;

    if (input.clearApiKey) {
      encryptedApiKey = undefined;
      apiKeyHint = undefined;
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      const trimmed = input.apiKey.trim();
      encryptedApiKey = this.secretBox.encrypt(trimmed);
      apiKeyHint =
        trimmed.length >= 8
          ? `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`
          : '••••';
    }

    const cleanModels = Array.from(
      new Set(input.models.map((m) => m.trim()).filter(Boolean))
    );

    const nextRecord: StoredProviderRecord = {
      id,
      name: input.name.trim() || 'Custom Provider',
      preset: input.preset,
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
      encryptedApiKey,
      apiKeyHint,
      models: cleanModels.length > 0 ? cleanModels : ['gpt-4o-mini'],
      enabled: input.enabled,
      pricing: input.pricing ?? existing?.pricing,
    };

    if (existingIdx >= 0) {
      list[existingIdx] = nextRecord;
    } else {
      list.push(nextRecord);
    }

    atomicWriteJson(this.providersPath, list);

    const settings = this.getSettings();
    if (!settings.activeProviderId) {
      this.updateSettings({
        activeProviderId: id,
        defaultModel: nextRecord.models[0] ?? settings.defaultModel,
      });
    }

    return {
      id: nextRecord.id,
      name: nextRecord.name,
      preset: nextRecord.preset,
      baseUrl: nextRecord.baseUrl,
      hasApiKey: Boolean(nextRecord.encryptedApiKey),
      apiKeyHint: nextRecord.apiKeyHint,
      models: nextRecord.models,
      enabled: nextRecord.enabled,
      pricing: nextRecord.pricing,
    };
  }

  deleteProvider(providerId: string): void {
    const list = this.readStoredProviders().filter((p) => p.id !== providerId);
    atomicWriteJson(this.providersPath, list);
    const settings = this.getSettings();
    if (settings.activeProviderId === providerId) {
      const nextActive = list[0];
      this.updateSettings({
        activeProviderId: nextActive?.id ?? null,
        defaultModel: nextActive?.models[0] ?? settings.defaultModel,
      });
    }
  }

  // ---- Agents & Persona Info ----

  private agentDir(agentId: string): string {
    return path.join(this.agentsDir, sanitizeId(agentId));
  }

  listAgentIds(): string[] {
    if (!fs.existsSync(this.agentsDir)) return [];
    return fs
      .readdirSync(this.agentsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((id) => fs.existsSync(path.join(this.agentsDir, id, 'profile.json')));
  }

  listAgentProfiles(): AgentProfile[] {
    return this.listAgentIds()
      .map((id) => this.getAgentProfile(id))
      .filter((p): p is AgentProfile => Boolean(p))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  getAgentProfile(agentId: string): AgentProfile | null {
    const file = path.join(this.agentDir(agentId), 'profile.json');
    const parsed = safeReadJson<AgentProfile>(file);
    if (!parsed) return null;
    const rawSpeed = parsed.speedMode as string | undefined;
    const speedMode: AgentProfile['speedMode'] =
      rawSpeed === 'fast' || rawSpeed === 'balanced' || rawSpeed === 'natural'
        ? rawSpeed
        : 'balanced';
    return {
      ...parsed,
      speedMode,
    };
  }

  getAgentInfoMarkdown(agentId: string): string {
    const file = path.join(this.agentDir(agentId), 'info.md');
    if (!fs.existsSync(file)) return '';
    return fs.readFileSync(file, 'utf8');
  }

  createAgent(
    input: Partial<AgentProfile> & { name: string; infoMarkdown?: string }
  ): { profile: AgentProfile; infoMarkdown: string } {
    const existingCount = this.listAgentIds().length;
    const id = input.id ? sanitizeId(input.id) : `agent-${crypto.randomUUID().slice(0, 8)}`;
    const dir = this.agentDir(id);
    fs.mkdirSync(path.join(dir, 'chats'), { recursive: true });

    const now = Date.now();
    const profile: AgentProfile = {
      id,
      name: input.name.trim() || `Agent ${existingCount + 1}`,
      role: input.role?.trim() || 'Algemene browser- & survey-agent',
      instructions: input.instructions?.trim() || DEFAULT_AGENT_INSTRUCTIONS,
      avatarColor:
        input.avatarColor || AVATAR_COLORS[existingCount % AVATAR_COLORS.length],
      speedMode: input.speedMode ?? 'balanced',
      providerId: input.providerId,
      workerModel: input.workerModel,
      dualModelEnabled: input.dualModelEnabled ?? false,
      strongProviderId: input.strongProviderId,
      strongModel: input.strongModel,
      startupUrl: input.startupUrl || 'about:blank',
      autoSaveFacts: input.autoSaveFacts ?? true,
      createdAt: now,
      updatedAt: now,
    };

    const infoMarkdown =
      typeof input.infoMarkdown === 'string'
        ? input.infoMarkdown
        : DEFAULT_AGENT_INFO_TEMPLATE;

    atomicWriteJson(path.join(dir, 'profile.json'), profile);
    atomicWriteFile(path.join(dir, 'info.md'), infoMarkdown);

    // Seed an initial chat for convenience
    this.createChat(id, 'Nieuwe taak', 'auto');

    return { profile, infoMarkdown };
  }

  updateAgentProfile(agentId: string, patch: Partial<AgentProfile>): AgentProfile {
    const current = this.getAgentProfile(agentId);
    if (!current) {
      throw new Error(`Agent ${agentId} niet gevonden.`);
    }
    const next: AgentProfile = {
      ...current,
      ...patch,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: Date.now(),
    };
    atomicWriteJson(path.join(this.agentDir(agentId), 'profile.json'), next);
    return next;
  }

  updateAgentInfoMarkdown(agentId: string, infoMarkdown: string): string {
    const profile = this.getAgentProfile(agentId);
    if (!profile) {
      throw new Error(`Agent ${agentId} niet gevonden.`);
    }
    atomicWriteFile(path.join(this.agentDir(agentId), 'info.md'), infoMarkdown);
    this.updateAgentProfile(agentId, {});
    return infoMarkdown;
  }

  appendLearnedFact(
    agentId: string,
    category: string,
    fact: string
  ): { factId: string; infoMarkdown: string } {
    const current = this.getAgentInfoMarkdown(agentId);
    const factId = crypto.randomUUID().slice(0, 8);
    const cleanCat = category.replace(/[\r\n]/g, ' ').trim() || 'Overig';
    const cleanFact = fact.replace(/[\r\n]/g, ' ').trim();
    const bullet = `- **[${cleanCat}]** ${cleanFact} <!-- kora-fact:${factId} -->`;

    let nextMd: string;
    const headerRegex = /^##\s+Geleerde feiten\s*$/m;
    if (headerRegex.test(current)) {
      const trimmedEnd = current.replace(/\s+$/, '');
      nextMd = `${trimmedEnd}\n${bullet}\n`;
    } else {
      const trimmedEnd = current.replace(/\s+$/, '');
      nextMd = `${trimmedEnd}\n\n## Geleerde feiten\n${bullet}\n`;
    }

    this.updateAgentInfoMarkdown(agentId, nextMd);
    return { factId, infoMarkdown: nextMd };
  }

  editLearnedFactInInfo(agentId: string, factId: string, newFact: string): string {
    const current = this.getAgentInfoMarkdown(agentId);
    const marker = `<!-- kora-fact:${factId} -->`;
    const cleanFact = newFact.replace(/[\r\n]/g, ' ').trim();
    const lines = current.split('\n');
    let replaced = false;

    const updatedLines = lines.map((line) => {
      if (!line.includes(marker)) return line;
      replaced = true;
      const catMatch = line.match(/-\s+\*\*\[([^\]]+)\]\*\*/);
      const category = catMatch ? catMatch[1] : 'Overig';
      return `- **[${category}]** ${cleanFact} ${marker}`;
    });

    if (!replaced) {
      throw new Error('Feit niet gevonden in info-bestand (mogelijk handmatig aangepast).');
    }

    const nextMd = updatedLines.join('\n');
    this.updateAgentInfoMarkdown(agentId, nextMd);
    return nextMd;
  }

  removeLearnedFactFromInfo(agentId: string, factId: string): string {
    const current = this.getAgentInfoMarkdown(agentId);
    const marker = `<!-- kora-fact:${factId} -->`;
    const lines = current.split('\n');
    const filtered = lines.filter((line) => !line.includes(marker));
    const nextMd = `${filtered.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
    this.updateAgentInfoMarkdown(agentId, nextMd);
    return nextMd;
  }

  // ---- Self-Learning Survey Brain ----

  private brainPath(agentId: string): string {
    return path.join(this.agentDir(agentId), 'brain.json');
  }

  getAgentBrain(agentId: string): AgentBrainData {
    if (!this.getAgentProfile(agentId)) return emptyAgentBrain();
    const raw = safeReadJson<Partial<AgentBrainData>>(this.brainPath(agentId));
    if (!raw) return emptyAgentBrain();
    return {
      lessons: Array.isArray(raw.lessons) ? raw.lessons : [],
      history: Array.isArray(raw.history) ? raw.history : [],
      stats: {
        completed: Number(raw.stats?.completed ?? 0),
        screenouts: Number(raw.stats?.screenouts ?? 0),
        quotaFull: Number(raw.stats?.quotaFull ?? 0),
        totalRuns: Number(raw.stats?.totalRuns ?? 0),
      },
    };
  }

  private saveAgentBrain(agentId: string, brain: AgentBrainData): AgentBrainData {
    atomicWriteJson(this.brainPath(agentId), brain);
    return brain;
  }

  addOrReinforceLesson(
    agentId: string,
    input: {
      domain: string;
      category: LearnedLessonCategory;
      lesson: string;
      source: LearnedLesson['source'];
    }
  ): { lesson: LearnedLesson; brain: AgentBrainData } {
    if (!this.getAgentProfile(agentId)) {
      throw new Error(`Agent ${agentId} niet gevonden.`);
    }
    const domain = normalizeDomain(input.domain);
    const cleanLesson = input.lesson.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!cleanLesson) {
      throw new Error('Lestekst mag niet leeg zijn.');
    }

    const brain = this.getAgentBrain(agentId);
    const norm = cleanLesson.toLowerCase();
    const now = Date.now();

    const existing = brain.lessons.find(
      (l) =>
        l.domain === domain &&
        (l.lesson.toLowerCase() === norm ||
          (input.category === 'auto_advance' && l.category === 'auto_advance'))
    );

    let savedLesson: LearnedLesson;
    if (existing) {
      existing.confidence = Math.min(10, (existing.confidence || 1) + 1);
      existing.updatedAt = now;
      if (cleanLesson.length > existing.lesson.length) {
        existing.lesson = cleanLesson;
      }
      if (input.source === 'user') {
        existing.source = 'user';
      }
      savedLesson = existing;
    } else {
      savedLesson = {
        id: `lesson-${crypto.randomUUID().slice(0, 8)}`,
        domain,
        category: input.category || 'general',
        lesson: cleanLesson,
        confidence: 1,
        source: input.source,
        createdAt: now,
        updatedAt: now,
      };
      brain.lessons.unshift(savedLesson);
      if (brain.lessons.length > 60) {
        brain.lessons.sort((a, b) => b.confidence - a.confidence || b.updatedAt - a.updatedAt);
        brain.lessons = brain.lessons.slice(0, 60);
      }
    }

    this.saveAgentBrain(agentId, brain);
    return { lesson: savedLesson, brain };
  }

  deleteLesson(agentId: string, lessonId: string): AgentBrainData {
    const brain = this.getAgentBrain(agentId);
    brain.lessons = brain.lessons.filter((l) => l.id !== lessonId);
    return this.saveAgentBrain(agentId, brain);
  }

  recordSurveyOutcome(
    agentId: string,
    record: Omit<SurveyRunRecord, 'id' | 'timestamp'>
  ): AgentBrainData {
    if (!this.getAgentProfile(agentId)) return emptyAgentBrain();
    const brain = this.getAgentBrain(agentId);
    const domain = normalizeDomain(record.domain);
    const entry: SurveyRunRecord = {
      id: `run-${crypto.randomUUID().slice(0, 8)}`,
      domain,
      title: (record.title || '').trim().slice(0, 90) || domain,
      outcome: record.outcome,
      stepsCount: Math.max(0, Math.round(record.stepsCount)),
      durationMs: Math.max(0, Math.round(record.durationMs)),
      note: record.note ? record.note.trim().slice(0, 160) : undefined,
      timestamp: Date.now(),
    };
    brain.history.unshift(entry);
    if (brain.history.length > 50) {
      brain.history = brain.history.slice(0, 50);
    }
    brain.stats.totalRuns += 1;
    if (record.outcome === 'completed') brain.stats.completed += 1;
    else if (record.outcome === 'screenout') brain.stats.screenouts += 1;
    else if (record.outcome === 'quota_full') brain.stats.quotaFull += 1;

    return this.saveAgentBrain(agentId, brain);
  }

  getRelevantLessons(agentId: string, hostname?: string, limit = 10): LearnedLesson[] {
    const brain = this.getAgentBrain(agentId);
    if (brain.lessons.length === 0) return [];
    const rawClean = (hostname || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
    const normHost = hostname ? normalizeDomain(hostname) : 'global';

    const matchesHost = (lessonDomain: string): number => {
      const ld = lessonDomain.trim().toLowerCase().replace(/^www\./, '');
      if (ld === 'global') return 1;
      if (rawClean && rawClean !== 'global' && ld === rawClean) return 4;
      if (normHost === 'global') return 0;
      if (ld === normHost) return 3;
      if (ld.includes('/') && rawClean.startsWith(ld)) return 3.5;
      if (!ld.includes('/') && (normHost.endsWith(`.${ld}`) || ld.endsWith(`.${normHost}`))) {
        return 2;
      }
      return 0;
    };

    return brain.lessons
      .map((l) => ({ lesson: l, rank: matchesHost(l.domain) }))
      .filter((item) => item.rank > 0)
      .sort(
        (a, b) =>
          b.rank - a.rank ||
          b.lesson.confidence - a.lesson.confidence ||
          b.lesson.updatedAt - a.lesson.updatedAt
      )
      .slice(0, limit)
      .map((item) => item.lesson);
  }

  deleteAgent(agentId: string): void {
    const dir = this.agentDir(agentId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---- Chats (Agent-scoped or General) ----

  private chatsDirFor(agentId: string | null): string {
    if (!agentId) return this.generalChatsDir;
    return path.join(this.agentDir(agentId), 'chats');
  }

  private chatPath(agentId: string | null, chatId: string): string {
    return path.join(this.chatsDirFor(agentId), `${sanitizeId(chatId)}.json`);
  }

  listChats(agentId: string | null): ChatSummary[] {
    const dir = this.chatsDirFor(agentId);
    if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const summaries: ChatSummary[] = [];
    for (const file of files) {
      const chat = safeReadJson<ChatSession>(path.join(dir, file));
      if (!chat) continue;
      summaries.push({
        id: chat.id,
        agentId: chat.agentId,
        title: chat.title,
        mode: chat.mode,
        messageCount: chat.messages.length,
        tokenUsage: chat.tokenUsage ?? emptyTokenUsage(),
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
      });
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getChat(agentId: string | null, chatId: string): ChatSession | null {
    return safeReadJson<ChatSession>(this.chatPath(agentId, chatId));
  }

  createChat(
    agentId: string | null,
    title?: string,
    mode?: ChatMode
  ): ChatSession {
    const id = `chat-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const resolvedMode: ChatMode = agentId ? mode ?? 'auto' : 'chat';
    const session: ChatSession = {
      id,
      agentId,
      title: title?.trim() || (agentId ? 'Nieuwe taak' : 'Nieuwe chat'),
      mode: resolvedMode,
      messages: [],
      tokenUsage: emptyTokenUsage(),
      createdAt: now,
      updatedAt: now,
    };
    atomicWriteJson(this.chatPath(agentId, id), session);
    return session;
  }

  saveChat(chat: ChatSession): ChatSession {
    const next: ChatSession = {
      ...chat,
      updatedAt: Date.now(),
    };
    atomicWriteJson(this.chatPath(chat.agentId, chat.id), next);
    return next;
  }

  renameChat(agentId: string | null, chatId: string, title: string): ChatSession {
    const chat = this.getChat(agentId, chatId);
    if (!chat) throw new Error('Chat niet gevonden.');
    chat.title = title.trim() || chat.title;
    return this.saveChat(chat);
  }

  setChatMode(agentId: string | null, chatId: string, mode: ChatMode): ChatSession {
    const chat = this.getChat(agentId, chatId);
    if (!chat) throw new Error('Chat niet gevonden.');
    chat.mode = agentId ? mode : 'chat';
    return this.saveChat(chat);
  }

  deleteChat(agentId: string | null, chatId: string): void {
    const file = this.chatPath(agentId, chatId);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }

  updateMemoryRecordInChat(
    agentId: string,
    chatId: string,
    messageId: string,
    factId: string,
    patch: Partial<MemoryUpdateRecord>
  ): ChatSession {
    const chat = this.getChat(agentId, chatId);
    if (!chat) throw new Error('Chat niet gevonden.');
    const msg = chat.messages.find((m: ChatMessage) => m.id === messageId);
    if (msg?.memoryUpdates) {
      for (const upd of msg.memoryUpdates) {
        if (upd.factId === factId) {
          Object.assign(upd, patch);
        }
      }
    }
    return this.saveChat(chat);
  }

  // ---- GitHub Private Updater Config ----

  getUpdaterConfig(defaults?: { repoOwner?: string; repoName?: string }): UpdaterConfig {
    const stored = safeReadJson<StoredUpdaterRecord>(this.updaterPath);
    return {
      repoOwner: stored?.repoOwner || defaults?.repoOwner || 'joepduin',
      repoName: stored?.repoName || defaults?.repoName || 'kora-browser',
      branch: stored?.branch || 'main',
      autoCheckOnStartup: stored?.autoCheckOnStartup ?? true,
      hasGithubToken: Boolean(stored?.encryptedGithubToken),
      tokenHint: stored?.tokenHint,
    };
  }

  getUpdaterToken(): string {
    const stored = safeReadJson<StoredUpdaterRecord>(this.updaterPath);
    if (!stored?.encryptedGithubToken) return '';
    try {
      return this.secretBox.decrypt(stored.encryptedGithubToken);
    } catch {
      return '';
    }
  }

  saveUpdaterConfig(
    input: UpdaterConfigInput,
    defaults?: { repoOwner?: string; repoName?: string }
  ): UpdaterConfig {
    const existing = safeReadJson<StoredUpdaterRecord>(this.updaterPath);
    let encryptedGithubToken = existing?.encryptedGithubToken;
    let tokenHint = existing?.tokenHint;

    if (input.clearGithubToken) {
      encryptedGithubToken = undefined;
      tokenHint = undefined;
    } else if (typeof input.githubToken === 'string' && input.githubToken.trim().length > 0) {
      const trimmed = input.githubToken.trim();
      encryptedGithubToken = this.secretBox.encrypt(trimmed);
      tokenHint =
        trimmed.length >= 10
          ? `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`
          : '••••';
    }

    const next: StoredUpdaterRecord = {
      repoOwner:
        input.repoOwner?.trim() ||
        existing?.repoOwner ||
        defaults?.repoOwner ||
        'joepduin',
      repoName:
        input.repoName?.trim() ||
        existing?.repoName ||
        defaults?.repoName ||
        'kora-browser',
      branch: input.branch?.trim() || existing?.branch || 'main',
      autoCheckOnStartup:
        typeof input.autoCheckOnStartup === 'boolean'
          ? input.autoCheckOnStartup
          : existing?.autoCheckOnStartup ?? true,
      encryptedGithubToken,
      tokenHint,
    };

    atomicWriteJson(this.updaterPath, next);
    return {
      repoOwner: next.repoOwner,
      repoName: next.repoName,
      branch: next.branch,
      autoCheckOnStartup: next.autoCheckOnStartup,
      hasGithubToken: Boolean(next.encryptedGithubToken),
      tokenHint: next.tokenHint,
    };
  }
}

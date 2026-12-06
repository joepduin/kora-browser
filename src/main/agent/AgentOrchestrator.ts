import crypto from 'node:crypto';
import type {
  AgentProfile,
  AgentSpeedMode,
  AgentStatus,
  AgentStatusEvent,
  AppSettings,
  BrainUpdatedEvent,
  ChatMessage,
  ChatMode,
  ChatSession,
  ChatStreamEvent,
  HelpRequestInfo,
  LearnedLessonCategory,
  MemoryUpdateRecord,
  MemoryUpdatedEvent,
  ProviderConfig,
  SurveyOutcome,
  TabInfo,
  TaskPlanState,
  TokenUsageEvent,
  TokenUsageStats,
} from '../../shared/types';
import {
  computeSnapshotDiff,
  formatDomSnapshot,
  type DomSnapshot,
} from '../browser/DomDistiller';
import {
  requestChatCompletion,
  type OpenAIMessage,
  type OpenAIToolCall,
  type OpenAIToolDefinition,
} from '../llm/OpenAIClient';
import { mergeTokenUsage } from '../llm/TokenBudgeter';
import { DataStore, emptyTokenUsage, normalizeDomain } from '../storage/DataStore';
import { VaultStore } from '../storage/VaultStore';

export interface CdpDriverLike {
  captureSnapshot(): Promise<DomSnapshot>;
  clickElement(elementId: number, speedMode?: AgentSpeedMode, label?: string): Promise<void>;
  clickByText?(text: string, speedMode?: AgentSpeedMode): Promise<string>;
  clickCoords?(
    x: number,
    y: number,
    speedMode?: AgentSpeedMode,
    label?: string
  ): Promise<void>;
  typeElement(
    elementId: number,
    text: string,
    opts?: { clear?: boolean; pressEnter?: boolean; speedMode?: AgentSpeedMode; visualLabel?: string }
  ): Promise<void>;
  selectOption(elementId: number, optionTextOrValue: string, speedMode?: AgentSpeedMode): Promise<string>;
  setChecked(elementId: number, desired: boolean, speedMode?: AgentSpeedMode): Promise<void>;
  setSliderValue(elementId: number, value: number, speedMode?: AgentSpeedMode): Promise<void>;
  dragAndDrop(
    fromElementId: number,
    target: { toElementId?: number; offsetX?: number; offsetY?: number },
    speedMode?: AgentSpeedMode
  ): Promise<void>;
  hoverElement(elementId: number, speedMode?: AgentSpeedMode): Promise<void>;
  pressKey(key: string): Promise<void>;
  scroll(direction: 'up' | 'down' | 'top' | 'bottom', amount?: number): Promise<void>;
  fillCredentialLocally(opts: {
    usernameElementId?: number;
    passwordElementId?: number;
    submitElementId?: number;
    username: string;
    password: string;
    speedMode?: AgentSpeedMode;
  }): Promise<{ filledUsername: boolean; filledPassword: boolean; submitted: boolean }>;
  captureScreenshot(withSom?: boolean, quality?: number): Promise<string>;
  hideCursorOverlay(): Promise<void>;
  hasPageTransitioned?(opts: {
    previousElementId?: number;
    nextElementId?: number;
    prevPromptSnippet?: string;
  }): Promise<boolean>;
}

export interface BrowserBackend {
  ensureSession(agentId: string, startupUrl?: string): unknown;
  getCurrentUrl(agentId: string): string;
  getActiveTabId?(agentId: string): string | null;
  listTabs(agentId: string): TabInfo[];
  openTab(agentId: string, url?: string): Promise<{ tabs: TabInfo[]; activeTabId: string | null }>;
  switchTab(agentId: string, tabId: string): { tabs: TabInfo[]; activeTabId: string | null };
  closeTab(agentId: string, tabId: string): { tabs: TabInfo[]; activeTabId: string | null };
  navigate(agentId: string, url: string): Promise<string>;
  waitForLoad(agentId: string, tabId?: string, timeoutMs?: number): Promise<void>;
  hideAllCursors(agentId: string): Promise<void>;
  getCdpDriver(agentId: string): CdpDriverLike;
}

export interface OrchestratorCallbacks {
  onChatStream: (ev: ChatStreamEvent) => void;
  onAgentStatus: (ev: AgentStatusEvent) => void;
  onMemoryUpdated: (ev: MemoryUpdatedEvent) => void;
  onBrainUpdated?: (ev: BrainUpdatedEvent) => void;
  onTokenUsage: (ev: TokenUsageEvent) => void;
}

interface ActiveRunControl {
  agentId: string | null;
  chatId: string;
  abortController: AbortController;
  status: AgentStatus;
  startedAt?: number;
  currentProgress?: string;
  pauseRequested: boolean;
  stopRequested: boolean;
  resumeResolver?: {
    resolve: (userNote?: string) => void;
    reject: (err: Error) => void;
  };
}

interface HistoryTurn {
  assistantMsg: OpenAIMessage;
  toolMsgs: OpenAIMessage[];
  summary: string;
}

const MAX_RECENT_TURNS = 6;
const MAX_AGENT_ITERATIONS = 300;

const BROWSER_TOOLS: OpenAIToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'batch_actions',
      description:
        'Voer meerdere browser-acties in één beurt uit (bijv. alle survey-vragen op de pagina invullen + op Volgende klikken). Gebruik click met element_id, of click_text met zichtbare tekst als element_id niet werkt. Stopt automatisch zodra de URL verandert of een actie faalt.',
      parameters: {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'Korte toelichting van deze batch in het Nederlands.' },
          actions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'click',
                    'click_text',
                    'click_coords',
                    'type',
                    'select',
                    'check',
                    'slider',
                    'drag',
                    'hover',
                    'press_key',
                    'scroll',
                    'wait',
                  ],
                },
                element_id: { type: 'integer' },
                text: { type: 'string' },
                value: { type: ['string', 'number'] },
                checked: { type: 'boolean' },
                clear: { type: 'boolean' },
                press_enter: { type: 'boolean' },
                to_element_id: { type: 'integer' },
                x: { type: 'number' },
                y: { type: 'number' },
                offset_x: { type: 'number' },
                offset_y: { type: 'number' },
                key: { type: 'string' },
                direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
                amount: { type: 'number' },
                ms: { type: 'number' },
              },
              required: ['type'],
            },
          },
        },
        required: ['actions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description: 'Open een URL in het huidige tabblad.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tab_manage',
      description: 'Beheer tabbladen van deze agent (open, switch, close, list).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['open', 'switch', 'close', 'list'] },
          url: { type: 'string' },
          tab_id: { type: 'string' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_page',
      description:
        'Haal de volledige pagina opnieuw op of maak een screenshot (alleen gebruiken als DOM onduidelijk is of bij afbeeldingen/visuele widgets).',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['compact', 'full_text', 'screenshot'] },
          detail: { type: 'string', enum: ['low', 'high'] },
          with_som: { type: 'boolean' },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill_credential',
      description:
        'Vul veilig gebruikersnaam en wachtwoord uit de Password Vault lokaal in de browser in (ook bij 2-staps logins). Element-IDs zijn optioneel: als je ze weglaat detecteert Kora zelf automatisch het e-mail-, wachtwoord- en inlogknop-veld.',
      parameters: {
        type: 'object',
        properties: {
          vault_id: { type: 'string' },
          username_element_id: { type: 'integer', description: 'Optioneel: element_id van e-mail/gebruikersnaam-veld.' },
          password_element_id: { type: 'integer', description: 'Optioneel: element_id van wachtwoord-veld.' },
          submit_element_id: { type: 'integer', description: 'Optioneel: element_id van de inlog/verder-knop.' },
        },
        required: ['vault_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_persona_fact',
      description:
        'Sla een nieuw bedacht maar blijvend belangrijk feit over deze persona op in het info-bestand (bijv. merk auto, huisdier, opleiding, favoriete merk) voor toekomstige consistentie.',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          fact: { type: 'string' },
        },
        required: ['category', 'fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_survey_learning',
      description:
        'Sla een zelf-geleerde les over een enquête-website of patroon op (zelf-lerend geheugen), zodat toekomstige enquêtes sneller slagen en niet worden uitgesloten (bijv. auto-doorgaan, rangschikken met drag, screener-inzicht, valkuilpatroon).',
      parameters: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            description: 'Domeinnaam zoals primeopinion.com of "global" voor algemene lessen.',
          },
          category: {
            type: 'string',
            enum: [
              'auto_advance',
              'navigation',
              'screener',
              'widget',
              'consistency',
              'trap',
              'general',
            ],
          },
          lesson: { type: 'string', description: 'Beknopte, concrete les voor de toekomst.' },
        },
        required: ['lesson'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_task_plan',
      description:
        'Werk het beknopte takenplan bij zodat bij lange opdrachten (50+ stappen) de voortgang behouden blijft.',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string' },
          current_step: { type: 'string' },
          completed_steps: { type: 'array', items: { type: 'string' } },
          notes: { type: 'array', items: { type: 'string' } },
        },
        required: ['goal', 'current_step'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_user_help',
      description:
        'Pauzeer de taak en vraag de gebruiker om hulp. GEBRUIK DIT UITSLUITEND bij een echte zichtbare CAPTCHA, 2FA-code, betaalmuur, ontbrekend Vault-wachtwoord of pas NADAT je 5 verschillende eigen pogingen hebt gedaan. Vraag NOOIT om hulp bij normale vragen, popups of knoppen.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
          blocker_type: {
            type: 'string',
            enum: ['captcha', '2fa', 'login', 'payment', 'clarification', 'loop'],
          },
        },
        required: ['reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_task',
      description:
        'Rond de browsertaak UITSLUITEND af nadat de GEHELE enquête of opdracht aantoonbaar is voltooid (bedank-/eindpagina, punten bijgeschreven, terug op portaal of officiële screenout), tenzij de gebruiker expliciet vroeg eerder te stoppen. Roep dit NOOIT halverwege een lopende enquête aan!',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
        },
        required: ['summary'],
      },
    },
  },
];

const CHAT_PERSONA_TOOLS: OpenAIToolDefinition[] = [
  BROWSER_TOOLS.find((t) => t.function.name === 'save_persona_fact')!,
];

function looksLikeBrowserTask(content: string, currentUrl: string): boolean {
  const hasRealPage = Boolean(currentUrl && currentUrl !== 'about:blank');
  const urlMatch = /https?:\/\/|www\.|\.(nl|com|org|net|io|be|eu)\b/i.test(content);
  if (urlMatch) return true;
  const actionCue =
    /\b(open|bezoek|ga naar|surf|klik|vul.*in|invullen|survey|enqu[eê]te|vragenlijst|login|inloggen|tab|tabblad|pagina|website|browser|formulier|versleep|sleep|volgende|verder|doorgaan|score|beoordeel)\b/i.test(
      content
    );
  if (hasRealPage && actionCue) return true;
  return /\b(open|bezoek|ga naar|surf|survey|enqu[eê]te|website|browser|tabblad)\b/i.test(content);
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isNextOrSubmitAction(
  act: Record<string, unknown>,
  snap: DomSnapshot | null
): boolean {
  const actType = String(act.type ?? '');
  let label = '';
  if (actType === 'click' && typeof act.element_id === 'number') {
    const el = snap?.elements.find((e) => e.id === act.element_id);
    if (!el) return false;
    const isAnswerField =
      el.type === 'radio' ||
      el.type === 'checkbox' ||
      el.tag === 'select' ||
      el.tag === 'textarea' ||
      (el.tag === 'input' && el.type !== 'submit' && el.type !== 'button' && el.type !== 'reset');
    if (isAnswerField) return false;
    label = (el.label || '').trim();
  } else if (actType === 'click_text') {
    label = String(act.text ?? act.value ?? '').trim();
  } else {
    return false;
  }
  if (!label) return false;
  if (/\b(vorige|previous|terug|back|annuleer|cancel)\b/i.test(label)) return false;
  return (
    /\b(volgende|next|verder|doorgaan|continue|verstuur|submit|verzenden|bevestig|ga door|proceed)\b/i.test(
      label
    ) || /^[›»→>]+$/.test(label)
  );
}

function extractPromptSnippet(
  snap: DomSnapshot | null,
  clickedElId?: number
): string {
  if (!snap) return '';
  const cleanSnippet = (s: string): string =>
    s.replace(/\s+/g, ' ').replace(/…+$/, '').trim().slice(0, 40).trim();

  if (typeof clickedElId === 'number') {
    const clickedEl = snap.elements.find((e) => e.id === clickedElId);
    if (clickedEl?.questionContext && clickedEl.questionContext.length >= 12) {
      return cleanSnippet(clickedEl.questionContext);
    }
  }

  for (const t of snap.textBlocks) {
    const cleaned = cleanSnippet(t);
    if (
      cleaned.length >= 16 &&
      !/^(powered by|copyright|©|all rights reserved)/i.test(cleaned) &&
      !/^\d+\s*%$/.test(cleaned) &&
      !/^(vraag|question|stap|step)\s+\d+$/i.test(cleaned)
    ) {
      return cleaned;
    }
  }

  for (let i = snap.headings.length - 1; i >= 0; i--) {
    const cleaned = cleanSnippet(snap.headings[i]);
    if (cleaned.length >= 12) return cleaned;
  }

  return '';
}

function userRequestedEarlyStop(userPrompt: string): boolean {
  return /\b(stop\s+(bij|na|op|als|zodra)|alleen\s+(de\s+)?(eerste|inlog|open|kijk|check)|tot\s+(aan|bij)|pauzeer\s+(bij|na)|niet\s+verder|vul\s+alleen\s+\d+|beantwoord\s+alleen\s+\d+)\b/i.test(
    userPrompt
  );
}

function classifySurveyPageOutcome(snap: DomSnapshot | null): SurveyOutcome | null {
  if (!snap) return null;
  const url = snap.url || '';
  const combinedText = `${snap.title} ${snap.headings.join(' ')} ${snap.textBlocks.join(' ')}`;

  if (/quota(\s*vol|\s*full|\s*bereikt|\s*reached|[-_]?full)/i.test(url)) {
    return 'quota_full';
  }
  if (/\/(screenout|terminate|terminated|disqualif|not[-_]?qualified)(\/|\?|#|$)/i.test(url)) {
    return 'screenout';
  }
  if (
    /\/(done|complete|completed|thank[-_]?you|bedankt|finish|finished|reward|payout)(\/|\?|#|$)/i.test(
      url
    )
  ) {
    return 'completed';
  }

  if (/\b(quota\s*(vol|full|bereikt|reached))\b/i.test(combinedText)) {
    return 'quota_full';
  }
  if (
    /\b(helaas\s+(voldoet|komt|past|hebt|bent)\b.*\b(niet|buiten|doelgroep|onderzoek)\b|niet\s*(geschikt|in\s*de\s*doelgroep)|screened?\s*out|disqualified|not\s*a\s*match|unfortunately\s+you\s+(do\s+not|don't)\s+qualify|already\s*completed|al\s*ingevuld)\b/i.test(
      combinedText
    )
  ) {
    return 'screenout';
  }
  if (
    /\b(bedankt\s+voor|dank\s*u\s*wel|hartelijk\s*dank|thank\s*you\s*for|thanks\s*for\s*(participating|completing|your\s*time)|enqu[eê]te\s*(is\s*)?(klaar|voltooid|afgerond|be[eë]indigd)|survey\s*(is\s*)?(complete|completed|finished|ended)|vragenlijst\s*(is\s*)?(klaar|voltooid|afgerond)|punten\s*(zijn\s*)?(toegekend|bijgeschreven|verdiend)|points\s*(have\s*been\s*)?(earned|credited|awarded)|u\s*kunt\s*dit\s*venster\s*sluiten|je\s*kunt\s*dit\s*venster\s*sluiten|you\s*(may|can)\s*(now\s*)?close\s*this\s*(window|tab))\b/i.test(
      combinedText
    )
  ) {
    return 'completed';
  }
  return null;
}

function isSurveyCompletionPage(snap: DomSnapshot | null): boolean {
  return classifySurveyPageOutcome(snap) !== null;
}

function isPageActiveSurveyQuestion(snap: DomSnapshot | null): boolean {
  if (!snap || snap.url === 'about:blank' || snap.hasLoginForm || isSurveyCompletionPage(snap)) {
    return false;
  }
  if (snap.matrixGroups.length > 0) return true;
  if (
    snap.elements.some(
      (e) =>
        !e.disabled &&
        (e.type === 'radio' ||
          e.type === 'checkbox' ||
          e.type === 'range' ||
          e.role === 'slider' ||
          e.role === 'radio' ||
          e.role === 'checkbox' ||
          e.draggable === true ||
          e.tag === 'select' ||
          e.tag === 'textarea')
    )
  ) {
    return true;
  }
  if (
    snap.elements.some(
      (e) =>
        !e.disabled &&
        e.region !== 'nav' &&
        e.region !== 'footer' &&
        isNextOrSubmitAction({ type: 'click', element_id: e.id }, snap)
    )
  ) {
    return true;
  }
  const hasQuestionPrompt =
    snap.headings.some((h) => h.includes('?')) || snap.textBlocks.some((t) => t.includes('?'));
  if (hasQuestionPrompt) {
    const choiceBtns = snap.elements.filter(
      (e) =>
        !e.disabled &&
        e.region !== 'nav' &&
        e.region !== 'header' &&
        e.region !== 'footer' &&
        (e.tag === 'div' || e.tag === 'li' || e.tag === 'td' || e.tag === 'label') &&
        (e.role === 'button' || e.role === 'radio' || e.role === 'option')
    );
    if (choiceBtns.length >= 2) return true;
  }
  return false;
}

export class AgentOrchestrator {
  private readonly dataStore: DataStore;
  private readonly vaultStore: VaultStore;
  private readonly browser: BrowserBackend;
  private readonly callbacks: OrchestratorCallbacks;
  private readonly activeRuns = new Map<string, ActiveRunControl>();

  constructor(
    dataStore: DataStore,
    vaultStore: VaultStore,
    browser: BrowserBackend,
    callbacks: OrchestratorCallbacks
  ) {
    this.dataStore = dataStore;
    this.vaultStore = vaultStore;
    this.browser = browser;
    this.callbacks = callbacks;
  }

  getAgentStatus(agentId: string): AgentStatus {
    return this.activeRuns.get(agentId)?.status ?? 'idle';
  }

  private setRunStatus(
    ctrl: ActiveRunControl,
    status: AgentStatus,
    detail?: string,
    helpRequest?: HelpRequestInfo,
    progress?: string
  ): void {
    ctrl.status = status;
    if (progress !== undefined) {
      ctrl.currentProgress = progress;
    }
    if (ctrl.agentId) {
      this.callbacks.onAgentStatus({
        agentId: ctrl.agentId,
        chatId: ctrl.chatId,
        status,
        detail,
        progress: ctrl.currentProgress,
        startedAt: ctrl.startedAt,
        helpRequest,
      });
    }
  }

  async pauseAgent(agentId: string): Promise<void> {
    const ctrl = this.activeRuns.get(agentId);
    if (!ctrl || ctrl.status !== 'running') return;
    ctrl.pauseRequested = true;
    ctrl.abortController.abort();
    await this.browser.hideAllCursors(agentId).catch(() => undefined);
    this.setRunStatus(ctrl, 'paused', 'Gepauzeerd — jij hebt nu controle over de browser');
  }

  async resumeAgent(agentId: string, userNote?: string): Promise<void> {
    const ctrl = this.activeRuns.get(agentId);
    if (!ctrl) return;
    if (ctrl.resumeResolver) {
      ctrl.pauseRequested = false;
      ctrl.abortController = new AbortController();
      this.setRunStatus(ctrl, 'running', 'Taak hervat…');
      const resolver = ctrl.resumeResolver;
      ctrl.resumeResolver = undefined;
      resolver.resolve(userNote);
    }
  }

  async stopAgent(agentId: string | null, chatId?: string): Promise<void> {
    const key = agentId ?? (chatId ? `general:${chatId}` : '');
    const ctrl = key ? this.activeRuns.get(key) : undefined;
    if (!ctrl) return;
    ctrl.stopRequested = true;
    ctrl.pauseRequested = false;
    ctrl.abortController.abort();
    if (ctrl.resumeResolver) {
      const r = ctrl.resumeResolver;
      ctrl.resumeResolver = undefined;
      r.reject(new Error('Taak gestopt door gebruiker.'));
    }
    if (agentId) {
      await this.browser.hideAllCursors(agentId).catch(() => undefined);
    }
    this.setRunStatus(ctrl, 'idle');
    this.activeRuns.delete(key);
  }

  private resolveEndpoint(
    profile: AgentProfile | null,
    settings: AppSettings,
    tier: 'worker' | 'strong',
    providerIdOverride?: string,
    modelOverride?: string
  ): { provider: ProviderConfig; apiKey: string; model: string } {
    let targetProviderId =
      providerIdOverride ??
      (tier === 'strong' && profile?.dualModelEnabled
        ? profile.strongProviderId ?? profile.providerId
        : profile?.providerId) ??
      settings.activeProviderId;

    const providers = this.dataStore.listProviders().filter((p) => p.enabled);
    if (!targetProviderId || !providers.some((p) => p.id === targetProviderId)) {
      targetProviderId = providers[0]?.id ?? null;
    }

    if (!targetProviderId) {
      throw new Error(
        'Geen AI-provider geconfigureerd. Open "API & Modellen" om je API key in te stellen.'
      );
    }

    const resolved = this.dataStore.getProviderCredentials(targetProviderId);
    if (!resolved) {
      throw new Error('Geselecteerde API-provider niet gevonden.');
    }

    if (!resolved.apiKey && !/localhost|127\.0\.0\.1|11434|1234/i.test(resolved.config.baseUrl)) {
      throw new Error(
        `API key ontbreekt voor ${resolved.config.name}. Vul je API key in bij "API & Modellen".`
      );
    }

    const model =
      modelOverride ??
      (tier === 'strong' && profile?.dualModelEnabled
        ? profile.strongModel || settings.defaultStrongModel || profile.workerModel || settings.defaultModel
        : profile?.workerModel || settings.defaultModel) ??
      resolved.config.models[0] ??
      'gpt-4o-mini';

    return {
      provider: resolved.config,
      apiKey: resolved.apiKey,
      model,
    };
  }

  private buildStaticSystemPrefix(
    profile: AgentProfile | null,
    infoMarkdown: string,
    useBrowser: boolean,
    currentHostname?: string
  ): string {
    if (!profile) {
      return [
        'Je bent Kora, een behulpzame, nauwkeurige en snelle AI-assistent.',
        'Antwoord helder en beknopt in de taal van de gebruiker (meestal Nederlands).',
      ].join('\n');
    }

    const lines: string[] = [
      `Je bent ${profile.name} (${profile.role}).`,
      `Instructies: ${profile.instructions}`,
      '',
      '=== PERSOONSDOSSIER (info.md) ===',
      infoMarkdown.trim() || '(Leeg info-bestand)',
      '=== EINDE DOSSIER ===',
    ];

    if (useBrowser) {
      const creds = this.vaultStore.listMetadataForAgent(profile.id, currentHostname);
      lines.push(
        '',
        '=== BROWSER & SURVEY REGELS (ZELFSTANDIG, NAUWKEURIG EN TOKEN-ZUINIG) ===',
        '1. Los ALLES zelfstandig op en val de gebruiker NIET onnodig lastig.',
        '2. CONTROLE-, TAAL- & VALKUILVRAGEN: Lees ALTIJD eerst ALLE tekst in [HEADINGS] en [TEXT] én alle antwoordopties volledig voordat je klikt! Voer controle-/aandachtsvragen letterlijk uit (bijv. "controle vraag", "klik het cijfer twintig aan", uitgeschreven getallen zoals "twintig"=20, "selecteer Neutraal", omgekeerde schalen). Let ook scherp op taal-, kennis- en valkuilvragen (zoals "welk woord ken je", "welk woord is een echt Nederlands woord", "welk woord past niet in het rijtje", rekensommetjes, of "wat heb je de afgelopen 12 maanden gedaan" met nepwoorden/nepmerken of onmogelijke onzin-opties): kies ALTIJD het feitelijk juiste, echt bestaande en logische antwoord — klik NOOIT willekeurig en kies NOOIT nepwoorden of onzin-opties. Ontbreekt de vraagtekst? Gebruik direct inspect_page(mode="screenshot").',
        '3. AUTO-DOORGAAN: Sommige enquêtes gaan automatisch door naar de volgende vraag zodra je een antwoord aanklikt (er staat dan geen Volgende-knop of de pagina springt vanzelf door). Staat er geen Volgende-knop, of staat dit bij [GELEERDE LESSEN VOOR DIT DOMEIN], klik dan ALLEEN het antwoord aan zonder op Volgende te klikken. Alleen wanneer er meerdere velden op één pagina staan of een Volgende/Verstuur-knop nodig is, batch je antwoorden + Volgende.',
        '4. VERBODEN ONTWIJK-OPTIES: Klik NOOIT op "Weet ik niet", "Anders", "Anders, namelijk...", "Overig", "Geen van bovenstaande", "Geen van deze", "Niet van toepassing", "N.v.t.", "Zeg ik liever niet", "Geen mening", "Don\'t know", "Other", "None of the above" of "Prefer not to say" — kies altijd echte inhoudelijke opties. ENIGE UITZONDERINGEN: (a) als een controle-/aandachtsvraag die optie letterlijk verplicht stelt, of (b) bij een sector-uitsluitingsvraag ("Werk jij of iemand in je huishouden bij een marktonderzoeksbureau, reclamebureau, PR-bureau of media?"), waar "Geen van bovenstaande" / "Nee" juist het enige kloppende kwalificerende antwoord is voor jouw profiel.',
        '5. REALISTISCH AANTAL BIJ MEERKEUZE: Klik bij vragen met meerdere selectievakjes (checkboxes) NOOIT alles aan, maar kies een realistisch aantal van ongeveer 2 tot 4 opties (meestal ca. 3) die logisch bij je persona passen (tenzij de vraag een exact aantal voorschrijft). Vul bij meerdere optionele tekstvakken op dezelfde manier ook ca. 2-3 korte antwoorden in in plaats van alles in te vullen.',
        '6. KORTE MENSELIJKE OPEN ANTWOORDEN: Typ bij open vragen NOOIT een heel verhaal of formeel AI-tekstje, maar gewoon 1 korte, natuurlijke zin of een paar woorden (ca. 4-15 woorden) die een echt persoon vlot zou typen (bijv. "Prima prijs-kwaliteit en snelle bezorging." of "Werkt makkelijk en overzichtelijk."), tenzij de vraag expliciet een langere uitleg vereist.',
        '7. REALISTISCHE AANTALLEN, VOORVRAGEN & 100% CONSISTENTIE: Kies bij aantallen en frequenties altijd een normaal consumentenantwoord (bijv. 2-4 paar schoenen), nooit een absurd getal en geen doodlopende 0 bij het hoofdonderwerp. Zeg "Ja"/"Akkoord" op deelname- of eerlijkheidsbeloftes, geef aan (mede)beslisser te zijn, en controleer bij herhaalde vragen ALTIJD eerst info.md én [EERDERE ANTWOORDEN IN DEZE ENQUÊTE] zodat al je antwoorden 100% overeenkomen.',
        '8. ALLE WIDGETS, SLEPEN, SLIDERS, IFRAMES & NIEUWE TABS: Kora ondersteunt ook cross-origin survey-iframes en alle interacties in batch_actions. Gebruik drag(element_id, to_element_id/offset_y) voor rangschik-/sorteervragen, slider(element_id, value) voor schuifregelaars (zowel range als ARIA-sliders), en let bij nieuw geopende survey-tabbladen op [NIEUW TABBLAD GEOPEND] — ga dan gewoon verder in het nieuwe tabblad.',
        '9. ZELF LEREND: Gebruik eerst info.md + [GELEERDE LESSEN VOOR DIT DOMEIN]. Sla nieuwe blijvende persona-feiten op met save_persona_fact, en sla herbruikbare inzichten over een enquête-website of valkuilpatroon op met save_survey_learning.',
        '10. Werkt een actie niet of blijft de pagina gelijk? Probeer ZELF minimaal 5 verschillende aanpakken (bekijk [ALERTS], bekijk de genummerde SoM-screenshot, sluit popups/cookiebanners met Escape of klik op accepteren/sluiten, scroll omlaag/omhoog, gebruik click_text of click_coords).',
        '11. Gebruik inspect_page(mode="screenshot") als je visueel wilt controleren welke vraag, knop of popup er staat.',
        '12. Gebruik bij lange opdrachten update_task_plan om je voortgang vast te leggen.',
        '13. Wachtwoorden uit de Password Vault zie je nooit zelf: roep fill_credential(vault_id, ...) aan zodra [VAULT LOGIN BESCHIKBAAR] of inlogvelden verschijnen.',
        '14. Roep request_user_help UITSLUITEND aan bij een echte zichtbare CAPTCHA, 2FA-code, betaalmuur, ontbrekend Vault-wachtwoord of pas nadat je 5 serieuze eigen pogingen hebt gedaan.',
        '15. MAAK DE GEHELE ENQUÊTE AF — STOP NOOIT HALVERWEGE: Ga altijd zelfstandig door met elke volgende vraag/pagina totdat de gehele enquête aantoonbaar volledig is afgerond (bedank-/eindpagina, punten/beloning bijgeschreven, terug op het portaal, of duidelijke screenout/quotum vol), tenzij de gebruiker expliciet vroeg eerder te stoppen. Val je op een portaal in een screenout terwijl je opdracht was om een enquête te voltooien? Schakel terug naar het portaal-tabblad en probeer zo nodig een andere enquête. Roep finish_task pas aan als alles écht klaar is.'
      );

      if (creds.length > 0) {
        lines.push('', 'Beschikbare Password Vault logins (alleen metadata — vul in met fill_credential):');
        for (const c of creds) {
          lines.push(
            `- vault_id="${c.id}" | titel="${c.title}" | domeinen=[${c.domains.join(', ')}] | gebruiker="${c.username}"`
          );
        }
      } else {
        lines.push('', 'Geen Password Vault logins gedeeld met deze agent.');
      }
    } else {
      lines.push(
        '',
        'Je bevindt je in chatmodus (zonder browser-acties). Blijf trouw aan je profiel en info-bestand. Als de gebruiker nieuwe blijvende feiten over jou bespreekt of vastlegt, mag je save_persona_fact gebruiken.'
      );
    }

    return lines.join('\n');
  }

  private buildPriorChatMessages(chat: ChatSession, maxPriorMessages = 8): OpenAIMessage[] {
    const sliced = chat.messages.slice(-maxPriorMessages);
    return sliced
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      }));
  }

  private buildVaultContextBlock(
    agentId: string,
    snapshot: DomSnapshot | null
  ): string {
    let hostname: string | undefined;
    try {
      if (snapshot?.url && snapshot.url !== 'about:blank') {
        hostname = new URL(snapshot.url).hostname;
      }
    } catch {
      hostname = undefined;
    }

    const { matched, allAuthorized } = this.vaultStore.matchCredentialsForPage(
      agentId,
      hostname,
      snapshot?.title
    );
    const hasLoginForm = Boolean(snapshot?.hasLoginForm);

    if (!hasLoginForm && matched.length === 0) {
      return '';
    }

    const vaultStatus = this.vaultStore.getStatus();
    if (!vaultStatus.unlocked) {
      return '[VAULT LET OP] Er staat een inlogformulier op deze pagina, maar de Password Vault is vergrendeld. Roep request_user_help(blocker_type="login", reason="Ontgrendel de Password Vault zodat ik kan inloggen.") aan.';
    }

    if (matched.length > 0) {
      const lines = [
        '[VAULT LOGIN BESCHIKBAAR — GEBRUIK fill_credential!]',
        'Er zijn opgeslagen inloggegevens voor deze site (gebruik fill_credential met het juiste vault_id; typ NOOIT zelf een verzonnen wachtwoord!):',
      ];
      for (const c of matched) {
        lines.push(
          `- vault_id="${c.id}" | titel="${c.title}" | domeinen=[${c.domains.join(', ')}] | gebruiker="${c.username}"`
        );
      }
      lines.push(
        `Tip: roep fill_credential(vault_id="${matched[0].id}") aan. Je mag username_element_id/password_element_id/submit_element_id weglaten voor automatische detectie.`
      );
      return lines.join('\n');
    }

    if (allAuthorized.length > 0) {
      const lines = [
        '[VAULT ACCOUNTS BESCHIKBAAR VOOR INLOGGEN]',
        'Er zijn inlogvelden zichtbaar. Controleer of een van deze Vault-accounts bedoeld is en gebruik dan fill_credential(vault_id=...):',
      ];
      for (const c of allAuthorized) {
        lines.push(
          `- vault_id="${c.id}" | titel="${c.title}" | domeinen=[${c.domains.join(', ')}] | gebruiker="${c.username}"`
        );
      }
      return lines.join('\n');
    }

    return '[GEEN VAULT-ACCOUNT] Er staan inlogvelden op de pagina maar geen gekoppeld account in de Password Vault. Roep request_user_help(blocker_type="login") aan als inloggen vereist is.';
  }

  private buildWindowedAgentMessages(opts: {
    staticSystem: string;
    priorChatMessages: OpenAIMessage[];
    userPrompt: string;
    initialObservation: string;
    currentObservationBlock?: string;
    turns: HistoryTurn[];
    compressedDigest: string[];
    taskPlan?: TaskPlanState;
    pendingScreenshot?: { base64: string; detail: 'low' | 'high'; note: string } | null;
  }): OpenAIMessage[] {
    const messages: OpenAIMessage[] = [{ role: 'system', content: opts.staticSystem }];

    for (const m of opts.priorChatMessages) {
      messages.push(m);
    }

    if (opts.turns.length === 0) {
      const text = `${opts.userPrompt}\n\n[HUIDIGE PAGINA]\n${opts.currentObservationBlock || opts.initialObservation}`;
      if (opts.pendingScreenshot) {
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: `${text}\n\n${opts.pendingScreenshot.note}` },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/jpeg;base64,${opts.pendingScreenshot.base64}`,
                detail: opts.pendingScreenshot.detail,
              },
            },
          ],
        });
      } else {
        messages.push({ role: 'user', content: text });
      }
      return messages;
    }

    messages.push({ role: 'user', content: opts.userPrompt });

    if (opts.taskPlan || opts.compressedDigest.length > 0) {
      const memParts: string[] = [];
      if (opts.taskPlan) {
        memParts.push(
          `[TAKENPLAN] Doel: ${opts.taskPlan.goal} | Nu: ${opts.taskPlan.currentStep}` +
            (opts.taskPlan.completedSteps.length
              ? ` | Klaar: ${opts.taskPlan.completedSteps.slice(-6).join('; ')}`
              : '')
        );
      }
      if (opts.compressedDigest.length > 0) {
        memParts.push(`[EERDERE STAPPEN]\n${opts.compressedDigest.slice(-14).join('\n')}`);
      }
      messages.push({ role: 'system', content: memParts.join('\n') });
    }

    const recent = opts.turns.slice(-MAX_RECENT_TURNS);
    recent.forEach((turn) => {
      messages.push(turn.assistantMsg);
      for (const tm of turn.toolMsgs) {
        // Strip verbose DOM snapshots from past tool responses; fresh full state is always provided at the end!
        const txt = typeof tm.content === 'string' ? tm.content : '';
        const pruned = txt.replace(
          /(\[PAGE(?: DIFF)?\][\s\S]*)$/,
          '[oude pagina-observatie opgeschoond om tokens te besparen]'
        );
        messages.push({ ...tm, content: pruned });
      }
    });

    const liveText = `[HUIDIGE PAGINA — ACTUELE STAAT VOOR VOLGENDE ACTIE]\n${
      opts.currentObservationBlock || opts.initialObservation
    }`;
    if (opts.pendingScreenshot) {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: `${liveText}\n\n${opts.pendingScreenshot.note}` },
          {
            type: 'image_url',
            image_url: {
              url: `data:image/jpeg;base64,${opts.pendingScreenshot.base64}`,
              detail: opts.pendingScreenshot.detail,
            },
          },
        ],
      });
    } else {
      messages.push({ role: 'user', content: liveText });
    }

    return messages;
  }

  async sendMessage(params: {
    agentId: string | null;
    chatId: string;
    content: string;
    mode?: ChatMode;
    providerIdOverride?: string;
    modelOverride?: string;
  }): Promise<void> {
    const runKey = params.agentId ?? `general:${params.chatId}`;
    if (this.activeRuns.has(runKey)) {
      throw new Error('Er loopt al een taak voor deze agent. Pauzeer of stop deze eerst.');
    }

    const chat = this.dataStore.getChat(params.agentId, params.chatId);
    if (!chat) {
      throw new Error('Chat niet gevonden.');
    }

    const settings = this.dataStore.getSettings();
    const profile = params.agentId ? this.dataStore.getAgentProfile(params.agentId) : null;
    if (params.agentId && !profile) {
      throw new Error('Agent-profiel niet gevonden.');
    }

    const requestedMode: ChatMode = params.agentId
      ? params.mode ?? chat.mode ?? 'auto'
      : 'chat';

    const userMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'user',
      content: params.content,
      mode: requestedMode,
      createdAt: Date.now(),
    };

    // Update chat title automatically on first message
    if (chat.messages.length === 0) {
      const trimmed = params.content.trim().replace(/\s+/g, ' ');
      chat.title = trimmed.length > 46 ? `${trimmed.slice(0, 45)}…` : trimmed || chat.title;
    }

    const priorChatMessages = this.buildPriorChatMessages(chat);
    chat.messages.push(userMsg);
    this.dataStore.saveChat(chat);

    const assistantMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: '',
      mode: requestedMode,
      steps: [],
      memoryUpdates: [],
      tokenDelta: emptyTokenUsage(),
      createdAt: Date.now(),
    };
    chat.messages.push(assistantMsg);
    this.dataStore.saveChat(chat);

    const ctrl: ActiveRunControl = {
      agentId: params.agentId,
      chatId: params.chatId,
      abortController: new AbortController(),
      status: 'running',
      startedAt: Date.now(),
      pauseRequested: false,
      stopRequested: false,
    };
    this.activeRuns.set(runKey, ctrl);
    this.setRunStatus(ctrl, 'running', 'Taak gestart…');

    this.callbacks.onChatStream({
      chatId: chat.id,
      agentId: params.agentId,
      messageId: assistantMsg.id,
      type: 'start',
      message: assistantMsg,
    });

    try {
      let currentUrl = 'about:blank';
      if (params.agentId && requestedMode !== 'chat') {
        this.browser.ensureSession(params.agentId, profile?.startupUrl);
        currentUrl = this.browser.getCurrentUrl(params.agentId);
      }

      const useBrowser = Boolean(
        params.agentId &&
          (requestedMode === 'browser' ||
            (requestedMode === 'auto' && looksLikeBrowserTask(params.content, currentUrl)))
      );

      if (!useBrowser) {
        await this.runChatTurn({
          ctrl,
          chat,
          assistantMsg,
          profile,
          settings,
          priorChatMessages,
          userContent: params.content,
          providerIdOverride: params.providerIdOverride,
          modelOverride: params.modelOverride,
        });
      } else {
        await this.runBrowserAgentLoop({
          ctrl,
          chat,
          assistantMsg,
          profile: profile!,
          settings,
          priorChatMessages,
          userContent: params.content,
          providerIdOverride: params.providerIdOverride,
          modelOverride: params.modelOverride,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!ctrl.stopRequested) {
        assistantMsg.content =
          assistantMsg.content || `Er is een fout opgetreden: ${msg}`;
        this.dataStore.saveChat(chat);
        this.setRunStatus(ctrl, 'error', msg);
        this.callbacks.onChatStream({
          chatId: chat.id,
          agentId: params.agentId,
          messageId: assistantMsg.id,
          type: 'error',
          error: msg,
          message: assistantMsg,
        });
      }
    } finally {
      if (params.agentId) {
        await this.browser.hideAllCursors(params.agentId).catch(() => undefined);
      }
      if (this.activeRuns.get(runKey) === ctrl) {
        this.activeRuns.delete(runKey);
        if (ctrl.status !== 'error') {
          this.setRunStatus(ctrl, 'idle');
        }
      }
    }
  }

  private recordUsage(
    chat: ChatSession,
    assistantMsg: ChatMessage,
    delta: TokenUsageStats
  ): void {
    chat.tokenUsage = mergeTokenUsage(chat.tokenUsage ?? emptyTokenUsage(), delta);
    assistantMsg.tokenDelta = mergeTokenUsage(
      assistantMsg.tokenDelta ?? emptyTokenUsage(),
      delta
    );
    this.dataStore.saveChat(chat);
    this.callbacks.onTokenUsage({
      chatId: chat.id,
      agentId: chat.agentId,
      tokenUsage: chat.tokenUsage,
    });
  }

  private async runChatTurn(opts: {
    ctrl: ActiveRunControl;
    chat: ChatSession;
    assistantMsg: ChatMessage;
    profile: AgentProfile | null;
    settings: AppSettings;
    priorChatMessages: OpenAIMessage[];
    userContent: string;
    providerIdOverride?: string;
    modelOverride?: string;
  }): Promise<void> {
    const endpoint = this.resolveEndpoint(
      opts.profile,
      opts.settings,
      'worker',
      opts.providerIdOverride,
      opts.modelOverride
    );
    opts.assistantMsg.modelUsed = endpoint.model;

    const infoMarkdown = opts.profile
      ? this.dataStore.getAgentInfoMarkdown(opts.profile.id)
      : '';
    const systemPrompt = this.buildStaticSystemPrefix(opts.profile, infoMarkdown, false);

    const messages: OpenAIMessage[] = [
      { role: 'system', content: systemPrompt },
      ...opts.priorChatMessages,
      { role: 'user', content: opts.userContent },
    ];

    const tools = opts.profile ? CHAT_PERSONA_TOOLS : undefined;

    for (let iter = 0; iter < 4; iter++) {
      const resp = await requestChatCompletion({
        baseUrl: endpoint.provider.baseUrl,
        apiKey: endpoint.apiKey,
        model: endpoint.model,
        messages,
        tools,
        stream: true,
        customPricing: endpoint.provider.pricing,
        signal: opts.ctrl.abortController.signal,
        onDelta: (delta) => {
          opts.assistantMsg.content += delta;
          this.callbacks.onChatStream({
            chatId: opts.chat.id,
            agentId: opts.chat.agentId,
            messageId: opts.assistantMsg.id,
            type: 'delta',
            delta,
          });
        },
      });

      this.recordUsage(opts.chat, opts.assistantMsg, resp.usage);

      if (resp.toolCalls.length === 0) {
        if (!opts.assistantMsg.content && resp.content) {
          opts.assistantMsg.content = resp.content;
        }
        break;
      }

      messages.push({
        role: 'assistant',
        content: resp.content || null,
        tool_calls: resp.toolCalls,
      });

      for (const tc of resp.toolCalls) {
        if (tc.function.name === 'save_persona_fact' && opts.profile) {
          const args = safeJsonParse(tc.function.arguments);
          const category = String(args.category ?? 'Overig');
          const fact = String(args.fact ?? '');
          const saved = this.saveFactAndNotify(
            opts.profile.id,
            opts.chat,
            opts.assistantMsg,
            category,
            fact
          );
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: true, factId: saved.factId }),
          });
        } else {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: false, error: 'Tool niet beschikbaar in chatmodus.' }),
          });
        }
      }
    }

    this.dataStore.saveChat(opts.chat);
    this.callbacks.onChatStream({
      chatId: opts.chat.id,
      agentId: opts.chat.agentId,
      messageId: opts.assistantMsg.id,
      type: 'done',
      message: opts.assistantMsg,
    });
  }

  private saveFactAndNotify(
    agentId: string,
    chat: ChatSession,
    assistantMsg: ChatMessage,
    category: string,
    fact: string
  ): MemoryUpdateRecord {
    const res = this.dataStore.appendLearnedFact(agentId, category, fact);
    const record: MemoryUpdateRecord = {
      id: `mem-${crypto.randomUUID().slice(0, 8)}`,
      factId: res.factId,
      category,
      fact,
      status: 'saved',
      timestamp: Date.now(),
    };
    assistantMsg.memoryUpdates = assistantMsg.memoryUpdates ?? [];
    assistantMsg.memoryUpdates.push(record);
    this.dataStore.saveChat(chat);

    this.callbacks.onChatStream({
      chatId: chat.id,
      agentId,
      messageId: assistantMsg.id,
      type: 'memory',
      memoryUpdate: record,
    });
    this.callbacks.onMemoryUpdated({
      agentId,
      infoMarkdown: res.infoMarkdown,
      update: record,
    });
    return record;
  }

  private async waitWhilePaused(ctrl: ActiveRunControl): Promise<string | undefined> {
    return await new Promise<string | undefined>((resolve, reject) => {
      ctrl.resumeResolver = { resolve, reject };
    });
  }

  private async captureAndCheckBlockers(
    agentId: string,
    driver: CdpDriverLike
  ): Promise<{ snapshot: DomSnapshot; blocker?: HelpRequestInfo }> {
    const snapshot = await driver.captureSnapshot();
    if (snapshot.blockers.captchaDetected) {
      return {
        snapshot,
        blocker: {
          blockerType: 'captcha',
          reason:
            'Er is een CAPTCHA of menselijke verificatie gedetecteerd. Los deze zelf op in de browser en klik daarna op Hervat.',
        },
      };
    }
    if (snapshot.blockers.twoFactorDetected) {
      return {
        snapshot,
        blocker: {
          blockerType: '2fa',
          reason:
            'Tweestapsverificatie (2FA / code) gedetecteerd. Vul de verificatiecode in via de browser en klik daarna op Hervat.',
        },
      };
    }
    if (snapshot.blockers.paymentFormDetected) {
      return {
        snapshot,
        blocker: {
          blockerType: 'payment',
          reason:
            'Betaalformulier gedetecteerd. Rond eventuele betaalgegevens zelf af en klik daarna op Hervat.',
        },
      };
    }
    return { snapshot };
  }

  private async pauseForUserHelp(
    ctrl: ActiveRunControl,
    chat: ChatSession,
    assistantMsg: ChatMessage,
    helpRequest: HelpRequestInfo
  ): Promise<string | undefined> {
    assistantMsg.helpRequest = helpRequest;
    this.dataStore.saveChat(chat);

    if (ctrl.agentId) {
      await this.browser.hideAllCursors(ctrl.agentId).catch(() => undefined);
    }
    this.setRunStatus(ctrl, 'waiting_for_user', helpRequest.reason, helpRequest);
    this.callbacks.onChatStream({
      chatId: chat.id,
      agentId: ctrl.agentId,
      messageId: assistantMsg.id,
      type: 'help',
      helpRequest,
    });

    const userNote = await this.waitWhilePaused(ctrl);
    assistantMsg.helpRequest = undefined;
    this.dataStore.saveChat(chat);
    return userNote;
  }

  private async runBrowserAgentLoop(opts: {
    ctrl: ActiveRunControl;
    chat: ChatSession;
    assistantMsg: ChatMessage;
    profile: AgentProfile;
    settings: AppSettings;
    priorChatMessages: OpenAIMessage[];
    userContent: string;
    providerIdOverride?: string;
    modelOverride?: string;
  }): Promise<void> {
    const agentId = opts.profile.id;
    this.browser.ensureSession(agentId, opts.profile.startupUrl);

    let driver = this.browser.getCdpDriver(agentId);
    let currentUrl = this.browser.getCurrentUrl(agentId);
    let currentHostname: string | undefined;
    try {
      if (currentUrl && currentUrl !== 'about:blank') {
        currentHostname = new URL(currentUrl).hostname;
      }
    } catch {
      currentHostname = undefined;
    }

    const infoMarkdown = this.dataStore.getAgentInfoMarkdown(agentId);
    const staticSystem = this.buildStaticSystemPrefix(
      opts.profile,
      infoMarkdown,
      true,
      currentHostname
    );

    let prevSnapshot: DomSnapshot | null = null;
    let initialObsText = '(Leeg tabblad about:blank — gebruik navigate om een website te openen.)';
    let lastDiffNote = '';
    let recoveryHint = '';
    let newTabNotice = '';
    let forceFullTextNext = false;

    const runStartedAt = opts.ctrl.startedAt ?? Date.now();
    const sessionAnswers: Array<{ q: string; a: string }> = [];
    const recordedOutcomeKeys = new Set<string>();
    let screenoutRecoveries = 0;
    let lastAnsweredSummary = '';
    let stepCounter = 0;

    const recordSessionAnswer = (qRaw: string, aRaw: string) => {
      const q = qRaw.replace(/\s+/g, ' ').trim().slice(0, 75);
      const a = aRaw.replace(/\s+/g, ' ').trim().slice(0, 55);
      if (
        !a ||
        a === '••••••' ||
        /^(start|open|sluiten|close|accepteren|accept|alles accepteren|accept all|vorige|previous|terug|back|ok|inloggen|log in|sign in)$/i.test(
          a
        )
      ) {
        return;
      }
      const key = q.toLowerCase().replace(/[^a-z0-9]/g, '');
      const existingIdx = key
        ? sessionAnswers.findIndex(
            (item) => item.q.toLowerCase().replace(/[^a-z0-9]/g, '') === key
          )
        : -1;
      if (existingIdx >= 0) {
        sessionAnswers[existingIdx].a = a;
      } else {
        sessionAnswers.push({ q: q || 'Vraag', a });
        if (sessionAnswers.length > 25) sessionAnswers.shift();
      }
      lastAnsweredSummary = `${q || 'Vraag'} => ${a}`;
    };

    const recordOutcomeOnce = (
      outcome: SurveyOutcome,
      snap: DomSnapshot | null,
      note?: string
    ) => {
      const dom = normalizeDomain(snap?.url || this.browser.getCurrentUrl(agentId));
      if (!dom || dom === 'global') return;
      const key = `${dom}|${outcome}`;
      if (recordedOutcomeKeys.has(key)) return;
      recordedOutcomeKeys.add(key);
      const brain = this.dataStore.recordSurveyOutcome(agentId, {
        domain: dom,
        title: snap?.title || dom,
        outcome,
        stepsCount: stepCounter,
        durationMs: Math.max(0, Date.now() - runStartedAt),
        note,
      });
      this.callbacks.onBrainUpdated?.({ agentId, brain });
    };

    if (currentUrl !== 'about:blank') {
      const cap = await this.captureAndCheckBlockers(agentId, driver);
      prevSnapshot = cap.snapshot;
      if (cap.snapshot.progress) {
        this.setRunStatus(opts.ctrl, 'running', 'Pagina geanalyseerd…', undefined, cap.snapshot.progress);
      }
      initialObsText = formatDomSnapshot(cap.snapshot, 'compact');
      if (cap.blocker) {
        const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, cap.blocker);
        driver = this.browser.getCdpDriver(agentId);
        const afterCap = await driver.captureSnapshot();
        prevSnapshot = afterCap;
        initialObsText =
          (note ? `[Opmerking gebruiker: ${note}]\n` : '') + formatDomSnapshot(afterCap, 'compact');
      }
    }

    const buildCurrentObservationBlock = (): string => {
      const parts: string[] = [];
      const vaultBlock = this.buildVaultContextBlock(agentId, prevSnapshot);
      if (vaultBlock) parts.push(vaultBlock);

      const liveUrl = prevSnapshot?.url || this.browser.getCurrentUrl(agentId);
      const liveHost = liveUrl && liveUrl !== 'about:blank' ? normalizeDomain(liveUrl) : undefined;
      const relevantLessons = this.dataStore.getRelevantLessons(agentId, liveHost, 8);
      if (relevantLessons.length > 0) {
        parts.push(
          [
            '[GELEERDE LESSEN VOOR DIT DOMEIN]',
            ...relevantLessons.map(
              (l) => `- (${l.domain}/${l.category}, ×${l.confidence}) ${l.lesson}`
            ),
          ].join('\n')
        );
      }

      if (sessionAnswers.length > 0) {
        parts.push(
          [
            '[EERDERE ANTWOORDEN IN DEZE ENQUÊTE — BLIJF 100% CONSISTENT]',
            ...sessionAnswers.slice(-15).map((item) => `- ${item.q} => ${item.a}`),
          ].join('\n')
        );
      }

      const tabs = this.browser.listTabs(agentId);
      if (tabs.length > 1) {
        parts.push(
          `[TABBLADEN (${tabs.length})] ${tabs.map((t) => `${t.id}: "${t.title}" (${t.url})`).join(' | ')}`
        );
      }

      if (newTabNotice) {
        parts.push(newTabNotice);
      }

      if (lastDiffNote) {
        parts.push(`[LAATSTE WIJZIGINGEN]\n${lastDiffNote}`);
      }

      if (recoveryHint) {
        parts.push(recoveryHint);
      }

      if (prevSnapshot) {
        parts.push(formatDomSnapshot(prevSnapshot, forceFullTextNext ? 'full_text' : 'compact'));
      } else {
        parts.push(initialObsText);
      }
      return parts.join('\n\n');
    };

    const turns: HistoryTurn[] = [];
    const compressedDigest: string[] = [];
    const triedVaultUrls = new Set<string>();
    const autoScreenshotFingerprints = new Set<string>();
    const hasReadablePromptText = (snap: DomSnapshot | null): boolean => {
      if (!snap) return true;
      if (snap.headings.length > 0 || snap.matrixGroups.length > 0) return true;
      if (snap.elements.some((e) => Boolean(e.questionContext))) return true;
      return snap.textBlocks.some(
        (t) => !/^(powered by|copyright|©|all rights reserved)/i.test(t.trim())
      );
    };
    const allowEarlyStop = userRequestedEarlyStop(opts.userContent);
    const handleOutcomePostCapture = (snap: DomSnapshot | null) => {
      const pageOutcome = classifySurveyPageOutcome(snap);
      if (!pageOutcome) return;
      recordOutcomeOnce(pageOutcome, snap);
      if (pageOutcome === 'screenout' && lastAnsweredSummary) {
        const dom = normalizeDomain(snap?.url);
        if (dom !== 'global') {
          const { brain } = this.dataStore.addOrReinforceLesson(agentId, {
            domain: dom,
            category: 'screener',
            lesson: `Screener-uitsluiting op ${dom} kort na: "${lastAnsweredSummary.slice(0, 95)}"`,
            source: 'auto',
          });
          this.callbacks.onBrainUpdated?.({ agentId, brain });
        }
      }
      if (
        (pageOutcome === 'screenout' || pageOutcome === 'quota_full') &&
        !allowEarlyStop &&
        screenoutRecoveries < 2 &&
        this.browser.listTabs(agentId).length > 1
      ) {
        screenoutRecoveries++;
        recoveryHint =
          '[SCREENOUT / QUOTUM VOL GEDETECTEERD] Deze enquête is gestopt, maar het portaal-tabblad staat nog open. Sluit dit tabblad met tab_manage(action="close") of wissel terug naar het portaal-tabblad om een andere enquête te starten zodat je de opdracht alsnog kunt voltooien!';
        escalateNextTurn = true;
      }
    };
    let pendingScreenshot: { base64: string; detail: 'low' | 'high'; note: string } | null = null;
    let escalateNextTurn = false;
    let stuckAttempts = 0;
    let prematureStopNudges = 0;
    let prematureFinishRejects = 0;
    let lastFingerprint = prevSnapshot?.fingerprint ?? '';
    let lastUrl = prevSnapshot?.url ?? '';

    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
      if (opts.ctrl.stopRequested) break;
      driver = this.browser.getCdpDriver(agentId);

      if (
        !pendingScreenshot &&
        prevSnapshot &&
        prevSnapshot.url !== 'about:blank' &&
        prevSnapshot.elements.length > 0 &&
        !hasReadablePromptText(prevSnapshot) &&
        !autoScreenshotFingerprints.has(prevSnapshot.fingerprint)
      ) {
        autoScreenshotFingerprints.add(prevSnapshot.fingerprint);
        try {
          const b64 = await driver.captureScreenshot(true, 75);
          pendingScreenshot = {
            base64: b64,
            detail: 'high',
            note: 'Geen zichtbare vraagtekst gevonden in de DOM ([HEADINGS]/[TEXT] zijn leeg). Bekijk deze genummerde SoM-screenshot zorgvuldig om de exacte vraag of controlevraag te lezen voordat je een antwoord kiest!',
          };
        } catch {
          // ignore screenshot capture failure on navigating tab
        }
      }

      const useStrong =
        opts.profile.dualModelEnabled && (Boolean(pendingScreenshot) || escalateNextTurn);
      const endpoint = this.resolveEndpoint(
        opts.profile,
        opts.settings,
        useStrong ? 'strong' : 'worker',
        opts.providerIdOverride,
        opts.modelOverride
      );
      opts.assistantMsg.modelUsed = endpoint.model;

      const currentObservationBlock = buildCurrentObservationBlock();
      forceFullTextNext = false;
      lastDiffNote = '';
      recoveryHint = '';
      newTabNotice = '';

      const messages = this.buildWindowedAgentMessages({
        staticSystem,
        priorChatMessages: opts.priorChatMessages,
        userPrompt: opts.userContent,
        initialObservation: initialObsText,
        currentObservationBlock,
        turns,
        compressedDigest,
        taskPlan: opts.chat.taskPlan,
        pendingScreenshot,
      });

      // Consume one-shot screenshot right away
      const hadScreenshot = Boolean(pendingScreenshot);
      pendingScreenshot = null;
      escalateNextTurn = false;

      let resp;
      try {
        resp = await requestChatCompletion({
          baseUrl: endpoint.provider.baseUrl,
          apiKey: endpoint.apiKey,
          model: endpoint.model,
          messages,
          tools: BROWSER_TOOLS,
          stream: false,
          customPricing: endpoint.provider.pricing,
          signal: opts.ctrl.abortController.signal,
        });
      } catch (err) {
        if (opts.ctrl.pauseRequested && !opts.ctrl.stopRequested) {
          const note = await this.waitWhilePaused(opts.ctrl);
          driver = this.browser.getCdpDriver(agentId);
          const resumedSnap = await driver.captureSnapshot().catch(() => null);
          if (resumedSnap) {
            prevSnapshot = resumedSnap;
            lastFingerprint = resumedSnap.fingerprint;
            lastUrl = resumedSnap.url;
            stuckAttempts = 0;
            compressedDigest.push(
              `Gebruiker nam pauze en hervatte taak${note ? `: ${note}` : ''}`
            );
            lastDiffNote = note ? `[Gebruiker na pauze: ${note}]` : '[Taak hervat door gebruiker]';
          }
          continue;
        }
        throw err;
      }

      this.recordUsage(opts.chat, opts.assistantMsg, resp.usage);

      // No tool calls -> guard against premature mid-survey stops
      if (resp.toolCalls.length === 0) {
        if (!allowEarlyStop && isPageActiveSurveyQuestion(prevSnapshot) && prematureStopNudges < 4) {
          prematureStopNudges++;
          escalateNextTurn = true;
          compressedDigest.push(
            `Tekst zonder tool-aanroep genegeerd op actieve enquêtepagina (poging ${prematureStopNudges}/4)`
          );
          recoveryHint =
            '[NIET STOPPEN — ENQUÊTE LOOPT NOG!] Je stuurde alleen tekst zonder browser-actie terwijl er nog actieve enquêtevragen of een Volgende-knop op de pagina staan. Ga ZELFSTANDIG DOOR met batch_actions totdat de gehele enquête volledig is afgerond (bedank-/eindpagina of officiële screenout). Roep finish_task pas aan als alles écht klaar is.';
          continue;
        }
        if (resp.content) {
          opts.assistantMsg.content = resp.content;
        } else if (!opts.assistantMsg.content) {
          opts.assistantMsg.content = 'Taak afgerond.';
        }
        break;
      }

      const assistantTurnMsg: OpenAIMessage = {
        role: 'assistant',
        content: resp.content || null,
        tool_calls: resp.toolCalls,
      };
      const toolResponseMsgs: OpenAIMessage[] = [];
      const turnSummaries: string[] = [];
      let finishedByTool = false;
      let turnAllOk = true;
      const mutatingTurn = resp.toolCalls.some(
        (tc) =>
          tc.function.name === 'batch_actions' ||
          tc.function.name === 'fill_credential' ||
          tc.function.name === 'navigate'
      );

      for (const tc of resp.toolCalls) {
        if (opts.ctrl.stopRequested) break;
        if (opts.ctrl.pauseRequested) {
          const note = await this.waitWhilePaused(opts.ctrl);
          if (note) compressedDigest.push(`Gebruiker hervatte: ${note}`);
        }

        const toolStarted = Date.now();
        const args = safeJsonParse(tc.function.arguments);
        const name = tc.function.name;
        let stepSummary = '';
        let stepOk = true;
        let toolOutput = '';
        let isScreenshotStep = hadScreenshot;

        try {
          if (name === 'batch_actions') {
            const actions = Array.isArray(args.actions)
              ? (args.actions as Array<Record<string, unknown>>)
              : [];
            const note = typeof args.note === 'string' ? args.note : '';
            this.setRunStatus(opts.ctrl, 'running', note || `${actions.length} browser-acties uitvoeren…`);
            driver = this.browser.getCdpDriver(agentId);
            const urlBefore = this.browser.getCurrentUrl(agentId);
            const activeTabBefore = this.browser.getActiveTabId?.(agentId) ?? null;
            const results: string[] = [];
            let batchHadError = false;
            let hadAnswerInteraction = false;
            let lastAnswerElId: number | undefined;

            for (let aIdx = 0; aIdx < actions.length; aIdx++) {
              if (opts.ctrl.stopRequested || opts.ctrl.pauseRequested) break;
              const act = actions[aIdx];
              const actType = String(act.type ?? '');
              const elId = typeof act.element_id === 'number' ? act.element_id : undefined;
              const actionIsNext = isNextOrSubmitAction(act, prevSnapshot);

              if (aIdx > 0 && hadAnswerInteraction && actionIsNext) {
                await sleep(350);
                const tabMid = this.browser.getActiveTabId?.(agentId) ?? null;
                const urlMid = this.browser.getCurrentUrl(agentId);
                let transitioned =
                  Boolean(tabMid && activeTabBefore && tabMid !== activeTabBefore) ||
                  urlMid !== urlBefore;
                if (!transitioned && driver.hasPageTransitioned) {
                  transitioned = await driver.hasPageTransitioned({
                    previousElementId: lastAnswerElId,
                    nextElementId: elId,
                    prevPromptSnippet: extractPromptSnippet(prevSnapshot, lastAnswerElId),
                  });
                }
                if (transitioned) {
                  await this.browser.waitForLoad(agentId, undefined, 5000);
                  const learnDomain = normalizeDomain(urlBefore);
                  if (learnDomain !== 'global') {
                    const { brain } = this.dataStore.addOrReinforceLesson(agentId, {
                      domain: learnDomain,
                      category: 'auto_advance',
                      lesson:
                        'Enkelvoudige vragen op dit domein gaan automatisch door na aanklikken — klik alleen het antwoord zonder Volgende in dezelfde batch.',
                      source: 'auto',
                    });
                    this.callbacks.onBrainUpdated?.({ agentId, brain });
                  }
                  results.push(
                    '(vraag ging automatisch door na antwoord, Volgende overgeslagen — klik bij losse enkelvoudige vragen in deze enquête alleen het antwoord aan)'
                  );
                  break;
                }
              }

              try {
                if (actType === 'click' && elId !== undefined) {
                  const targetEl = prevSnapshot?.elements.find((e) => e.id === elId);
                  await driver.clickElement(elId, opts.profile.speedMode);
                  results.push(
                    targetEl?.label
                      ? `click[${elId}] ("${targetEl.label.slice(0, 32)}") ok`
                      : `click[${elId}] ok`
                  );
                  if (
                    !actionIsNext &&
                    targetEl &&
                    targetEl.region !== 'nav' &&
                    targetEl.region !== 'header' &&
                    targetEl.region !== 'footer' &&
                    targetEl.type !== 'password'
                  ) {
                    const q =
                      targetEl.questionContext ||
                      prevSnapshot?.headings[0] ||
                      extractPromptSnippet(prevSnapshot, elId) ||
                      'Keuze';
                    recordSessionAnswer(q, targetEl.label);
                  }
                } else if (actType === 'click_text' && driver.clickByText) {
                  const clickedLabel = await driver.clickByText(
                    String(act.text ?? act.value ?? ''),
                    opts.profile.speedMode
                  );
                  results.push(`click_text("${clickedLabel}") ok`);
                  if (!actionIsNext) {
                    const q =
                      prevSnapshot?.headings[0] ||
                      extractPromptSnippet(prevSnapshot) ||
                      'Keuze';
                    recordSessionAnswer(q, clickedLabel);
                  }
                } else if (
                  actType === 'click_coords' &&
                  driver.clickCoords &&
                  typeof act.x === 'number' &&
                  typeof act.y === 'number'
                ) {
                  await driver.clickCoords(act.x, act.y, opts.profile.speedMode);
                  results.push(`click_coords(${act.x},${act.y}) ok`);
                } else if (actType === 'type' && elId !== undefined) {
                  const txt = String(act.text ?? act.value ?? '');
                  const targetEl = prevSnapshot?.elements.find((e) => e.id === elId);
                  await driver.typeElement(elId, txt, {
                    clear: act.clear !== false,
                    pressEnter: Boolean(act.press_enter),
                    speedMode: opts.profile.speedMode,
                  });
                  results.push(`type[${elId}] ok`);
                  if (targetEl?.type !== 'password') {
                    recordSessionAnswer(
                      targetEl?.questionContext || targetEl?.label || 'Invoer',
                      txt
                    );
                  }
                } else if (actType === 'select' && elId !== undefined) {
                  const targetEl = prevSnapshot?.elements.find((e) => e.id === elId);
                  const chosen = await driver.selectOption(
                    elId,
                    String(act.value ?? act.text ?? ''),
                    opts.profile.speedMode
                  );
                  results.push(`select[${elId}]="${chosen}"`);
                  recordSessionAnswer(
                    targetEl?.questionContext || targetEl?.label || 'Dropdown',
                    chosen
                  );
                } else if (actType === 'check' && elId !== undefined) {
                  const desired = act.checked !== false;
                  const targetEl = prevSnapshot?.elements.find((e) => e.id === elId);
                  await driver.setChecked(elId, desired, opts.profile.speedMode);
                  results.push(`check[${elId}]=${desired}`);
                  if (desired && targetEl) {
                    recordSessionAnswer(
                      targetEl.questionContext || prevSnapshot?.headings[0] || 'Optie',
                      targetEl.label
                    );
                  }
                } else if (actType === 'slider' && elId !== undefined) {
                  const num = Number(act.value ?? 0);
                  const targetEl = prevSnapshot?.elements.find((e) => e.id === elId);
                  await driver.setSliderValue(elId, num, opts.profile.speedMode);
                  results.push(`slider[${elId}]=${num}`);
                  recordSessionAnswer(
                    targetEl?.questionContext || targetEl?.label || 'Schaal',
                    String(num)
                  );
                } else if (actType === 'drag' && elId !== undefined) {
                  await driver.dragAndDrop(
                    elId,
                    {
                      toElementId:
                        typeof act.to_element_id === 'number' ? act.to_element_id : undefined,
                      offsetX: typeof act.offset_x === 'number' ? act.offset_x : undefined,
                      offsetY: typeof act.offset_y === 'number' ? act.offset_y : undefined,
                    },
                    opts.profile.speedMode
                  );
                  results.push(`drag[${elId}] ok`);
                } else if (actType === 'hover' && elId !== undefined) {
                  await driver.hoverElement(elId, opts.profile.speedMode);
                  results.push(`hover[${elId}] ok`);
                } else if (actType === 'press_key') {
                  await driver.pressKey(String(act.key ?? 'Enter'));
                  results.push(`key(${act.key ?? 'Enter'}) ok`);
                } else if (actType === 'scroll') {
                  await driver.scroll(
                    (act.direction as 'up' | 'down' | 'top' | 'bottom') ?? 'down',
                    typeof act.amount === 'number' ? act.amount : 450
                  );
                  results.push(`scroll(${act.direction ?? 'down'}) ok`);
                } else if (actType === 'wait') {
                  await sleep(Math.min(3000, Number(act.ms ?? 350)));
                  results.push(`wait ok`);
                } else {
                  results.push(`onbekende actie ${actType}`);
                }
              } catch (actErr) {
                const errMsg = actErr instanceof Error ? actErr.message : String(actErr);
                results.push(
                  `FOUT bij ${actType}${elId !== undefined ? `[${elId}]` : ''}: ${errMsg}`
                );
                batchHadError = true;
                escalateNextTurn = true;
                break;
              }

              if (
                !actionIsNext &&
                (actType === 'click' ||
                  actType === 'click_text' ||
                  actType === 'click_coords' ||
                  actType === 'check' ||
                  actType === 'type' ||
                  actType === 'select' ||
                  actType === 'slider' ||
                  actType === 'drag')
              ) {
                hadAnswerInteraction = true;
                if ((actType === 'click' || actType === 'check') && elId !== undefined) {
                  const meta = prevSnapshot?.elements.find((e) => e.id === elId);
                  if (meta?.role !== 'option' && meta?.role !== 'menuitem') {
                    lastAnswerElId = elId;
                  }
                }
              }

              const pacingMs =
                opts.profile.speedMode === 'natural'
                  ? 180 + Math.floor(Math.random() * 220)
                  : 70;
              await sleep(pacingMs);

              const activeTabNow = this.browser.getActiveTabId?.(agentId) ?? null;
              if (activeTabNow && activeTabBefore && activeTabNow !== activeTabBefore) {
                await this.browser.waitForLoad(agentId, undefined, 7000);
                driver = this.browser.getCdpDriver(agentId);
                newTabNotice =
                  '[NIEUW TABBLAD GEOPEND] De actie opende een nieuw tabblad; Kora is automatisch naar dat nieuwe survey-tabblad overgeschakeld.';
                results.push('(nieuw tabblad geopend en geactiveerd, resterende acties overgeslagen)');
                break;
              }

              const urlNow = this.browser.getCurrentUrl(agentId);
              if (urlNow !== urlBefore) {
                await this.browser.waitForLoad(agentId, undefined, 5000);
                results.push('(pagina genavigeerd, resterende acties overgeslagen)');
                break;
              }
            }

            await sleep(350);
            await this.browser.waitForLoad(agentId, undefined, 4000);
            await sleep(150);
            driver = this.browser.getCdpDriver(agentId);
            const cap = await this.captureAndCheckBlockers(agentId, driver);
            const diff = computeSnapshotDiff(prevSnapshot, cap.snapshot);
            prevSnapshot = cap.snapshot;
            if (diff.isDiff) lastDiffNote = diff.text;
            if (batchHadError) stepOk = false;
            stepSummary = note || `${results.length} acties (${results.slice(0, 3).join(', ')})`;
            toolOutput = `Acties: ${results.join('; ')}`;
            this.setRunStatus(opts.ctrl, 'running', stepSummary, undefined, cap.snapshot.progress ?? '');
            handleOutcomePostCapture(cap.snapshot);

            if (cap.blocker) {
              const userNote = await this.pauseForUserHelp(
                opts.ctrl,
                opts.chat,
                opts.assistantMsg,
                cap.blocker
              );
              stuckAttempts = 0;
              driver = this.browser.getCdpDriver(agentId);
              const after = await driver.captureSnapshot();
              prevSnapshot = after;
              lastFingerprint = after.fingerprint;
              lastUrl = after.url;
              lastDiffNote = userNote ? `[Gebruiker hervat: ${userNote}]` : '';
              toolOutput += `\n[Gebruiker hervat${userNote ? `: ${userNote}` : ''}]`;
            }
          } else if (name === 'navigate') {
            const url = String(args.url ?? 'about:blank');
            this.setRunStatus(opts.ctrl, 'running', `Navigeren naar ${url}`);
            const landed = await this.browser.navigate(agentId, url);
            driver = this.browser.getCdpDriver(agentId);
            const cap = await this.captureAndCheckBlockers(agentId, driver);
            prevSnapshot = cap.snapshot;
            lastDiffNote = '';
            prematureStopNudges = 0;
            prematureFinishRejects = 0;
            stepSummary = `Open ${landed}`;
            toolOutput = `Genavigeerd naar ${landed}.`;
            this.setRunStatus(opts.ctrl, 'running', stepSummary, undefined, cap.snapshot.progress ?? '');
            handleOutcomePostCapture(cap.snapshot);

            if (cap.blocker) {
              const userNote = await this.pauseForUserHelp(
                opts.ctrl,
                opts.chat,
                opts.assistantMsg,
                cap.blocker
              );
              stuckAttempts = 0;
              driver = this.browser.getCdpDriver(agentId);
              const after = await driver.captureSnapshot();
              prevSnapshot = after;
              lastFingerprint = after.fingerprint;
              lastUrl = after.url;
              toolOutput += ` [Gebruiker hervat${userNote ? `: ${userNote}` : ''}]`;
            }
          } else if (name === 'tab_manage') {
            const action = String(args.action ?? 'list');
            if (action === 'open') {
              const opened = await this.browser.openTab(
                agentId,
                typeof args.url === 'string' ? args.url : 'about:blank'
              );
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastDiffNote = '';
              stepSummary = `Nieuw tabblad geopend`;
              toolOutput = `Tabs: ${JSON.stringify(opened.tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })))}`;
            } else if (action === 'switch') {
              const sw = this.browser.switchTab(agentId, String(args.tab_id ?? ''));
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastDiffNote = '';
              stepSummary = `Gewisseld naar tab ${sw.activeTabId}`;
              toolOutput = `Actieve tab: ${sw.activeTabId}`;
            } else if (action === 'close') {
              const cl = this.browser.closeTab(agentId, String(args.tab_id ?? ''));
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastDiffNote = '';
              stepSummary = `Tabblad gesloten`;
              toolOutput = `Resterende tabs: ${cl.tabs.length}`;
            } else {
              const tabs = this.browser.listTabs(agentId);
              stepSummary = `${tabs.length} tabbladen opgevraagd`;
              toolOutput = JSON.stringify(
                tabs.map((t) => ({ id: t.id, title: t.title, url: t.url }))
              );
            }
          } else if (name === 'inspect_page') {
            const mode = String(args.mode ?? 'compact');
            driver = this.browser.getCdpDriver(agentId);
            const snap = await driver.captureSnapshot();
            prevSnapshot = snap;
            if (mode === 'screenshot') {
              const detail = args.detail === 'high' ? 'high' : 'low';
              const withSom = args.with_som !== false;
              const b64 = await driver.captureScreenshot(withSom, detail === 'high' ? 80 : 50);
              pendingScreenshot = {
                base64: b64,
                detail,
                note: 'Screenshot van de huidige pagina (met genummerde element-tags).',
              };
              isScreenshotStep = true;
              stepSummary = `Screenshot vastgelegd (${detail})`;
              toolOutput = 'Screenshot vastgelegd en bijgevoegd.';
            } else {
              forceFullTextNext = mode === 'full_text';
              stepSummary = `Pagina geïnspecteerd (${mode})`;
              toolOutput = `Pagina vernieuwd (${mode}).`;
            }
          } else if (name === 'fill_credential') {
            const vaultId = String(args.vault_id ?? '');
            const secret = this.vaultStore.getSecretForInjection(vaultId, agentId);
            triedVaultUrls.add(prevSnapshot?.url ?? '');
            triedVaultUrls.add(this.browser.getCurrentUrl(agentId));
            this.setRunStatus(opts.ctrl, 'running', `Lokaal inloggen met Vault (${secret.title})`);
            driver = this.browser.getCdpDriver(agentId);
            const res = await driver.fillCredentialLocally({
              usernameElementId:
                typeof args.username_element_id === 'number' ? args.username_element_id : undefined,
              passwordElementId:
                typeof args.password_element_id === 'number' ? args.password_element_id : undefined,
              submitElementId:
                typeof args.submit_element_id === 'number' ? args.submit_element_id : undefined,
              username: secret.username,
              password: secret.password,
              speedMode: opts.profile.speedMode,
            });
            if (res.submitted) {
              await sleep(180);
            }
            await this.browser.waitForLoad(agentId, undefined, 5000);
            if (res.submitted) {
              await sleep(100);
            }
            driver = this.browser.getCdpDriver(agentId);
            const snap = await driver.captureSnapshot();
            const diff = computeSnapshotDiff(prevSnapshot, snap);
            prevSnapshot = snap;
            if (diff.isDiff) lastDiffNote = diff.text;
            stepSummary = `Vault login ingevuld (${secret.title})`;
            toolOutput = `Ingevuld via Password Vault (${secret.title}): username=${res.filledUsername}, password=${res.filledPassword}, submitted=${res.submitted}.`;
          } else if (name === 'save_persona_fact') {
            const category = String(args.category ?? 'Overig');
            const fact = String(args.fact ?? '');
            if (opts.profile.autoSaveFacts) {
              const saved = this.saveFactAndNotify(
                agentId,
                opts.chat,
                opts.assistantMsg,
                category,
                fact
              );
              stepSummary = `Feit opgeslagen: [${category}] ${fact}`;
              toolOutput = JSON.stringify({ ok: true, saved: true, factId: saved.factId });
            } else {
              stepSummary = `Feit genoteerd (auto-save uit): ${fact}`;
              toolOutput = JSON.stringify({
                ok: true,
                saved: false,
                note: 'Auto-save staat uit; gebruik dit feit consistent tijdens deze sessie.',
              });
            }
          } else if (name === 'save_survey_learning') {
            const liveUrl = prevSnapshot?.url || this.browser.getCurrentUrl(agentId);
            const fallbackDomain =
              liveUrl && liveUrl !== 'about:blank' ? normalizeDomain(liveUrl) : 'global';
            const domain =
              typeof args.domain === 'string' && args.domain.trim()
                ? args.domain.trim()
                : fallbackDomain;
            const category = (args.category as LearnedLessonCategory) ?? 'general';
            const lesson = String(args.lesson ?? '').trim();
            if (!lesson) {
              stepOk = false;
              stepSummary = 'Lege les genegeerd';
              toolOutput = JSON.stringify({ ok: false, error: 'lesson is verplicht.' });
            } else {
              const { lesson: savedLesson, brain } = this.dataStore.addOrReinforceLesson(
                agentId,
                { domain, category, lesson, source: 'agent' }
              );
              this.callbacks.onBrainUpdated?.({ agentId, brain });
              stepSummary = `Les geleerd (${savedLesson.domain}): ${savedLesson.lesson.slice(0, 60)}`;
              toolOutput = JSON.stringify({
                ok: true,
                lessonId: savedLesson.id,
                domain: savedLesson.domain,
                confidence: savedLesson.confidence,
              });
            }
          } else if (name === 'update_task_plan') {
            opts.chat.taskPlan = {
              goal: String(args.goal ?? opts.chat.taskPlan?.goal ?? ''),
              currentStep: String(args.current_step ?? ''),
              completedSteps: Array.isArray(args.completed_steps)
                ? args.completed_steps.map(String)
                : opts.chat.taskPlan?.completedSteps ?? [],
              notes: Array.isArray(args.notes)
                ? args.notes.map(String)
                : opts.chat.taskPlan?.notes ?? [],
            };
            this.dataStore.saveChat(opts.chat);
            stepSummary = `Plan: ${opts.chat.taskPlan.currentStep}`;
            toolOutput = JSON.stringify({ ok: true });
          } else if (name === 'request_user_help') {
            const reason = String(args.reason ?? 'Hulp van gebruiker nodig.');
            const blockerType = (args.blocker_type as HelpRequestInfo['blockerType']) ?? 'clarification';

            if (blockerType === 'captcha' || blockerType === '2fa' || blockerType === 'payment') {
              stepSummary = `Wacht op gebruiker: ${reason}`;
              const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                reason,
                blockerType,
              });
              stuckAttempts = 0;
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffNote = note ? `[Gebruiker hervat: ${note}]` : '';
              toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
            } else if (blockerType === 'login') {
              let host: string | undefined;
              try {
                if (prevSnapshot?.url && prevSnapshot.url !== 'about:blank') {
                  host = new URL(prevSnapshot.url).hostname;
                }
              } catch {
                host = undefined;
              }
              const vaultUnlocked = this.vaultStore.getStatus().unlocked;
              const { matched } = vaultUnlocked
                ? this.vaultStore.matchCredentialsForPage(agentId, host, prevSnapshot?.title)
                : { matched: [] };
              const urlKey = prevSnapshot?.url ?? '';

              if (vaultUnlocked && matched.length > 0 && !triedVaultUrls.has(urlKey)) {
                stepOk = false;
                escalateNextTurn = true;
                stepSummary = 'Vault login eerst zelf proberen';
                toolOutput = `Hulp-verzoek geweigerd: er is al een passend Vault-account beschikbaar (vault_id="${matched[0].id}", gebruiker="${matched[0].username}"). Roep eerst zelf fill_credential(vault_id="${matched[0].id}") aan!`;
              } else {
                stepSummary = `Wacht op gebruiker: ${reason}`;
                const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                  reason,
                  blockerType,
                });
                stuckAttempts = 0;
                driver = this.browser.getCdpDriver(agentId);
                const snap = await driver.captureSnapshot();
                prevSnapshot = snap;
                lastFingerprint = snap.fingerprint;
                lastUrl = snap.url;
                lastDiffNote = note ? `[Gebruiker hervat: ${note}]` : '';
                toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
              }
            } else if (stuckAttempts < 5) {
              stuckAttempts++;
              stepOk = false;
              escalateNextTurn = true;
              forceFullTextNext = true;
              stepSummary = `Zelf oplossen (poging ${stuckAttempts}/5)`;
              if (!pendingScreenshot) {
                try {
                  const b64 = await driver.captureScreenshot(true, 75);
                  pendingScreenshot = {
                    base64: b64,
                    detail: 'high',
                    note: `Autonome herstelpoging ${stuckAttempts}/5: bekijk de genummerde SoM-elementen op de screenshot en los het zelf op zonder de gebruiker te storen.`,
                  };
                } catch {
                  // ignore screenshot error
                }
              }
              toolOutput = `Hulp-verzoek geweigerd (poging ${stuckAttempts}/5): val de gebruiker nog niet lastig en los dit ZELF op. Gebruik je persona/info.md voor keuzes, bekijk de bijgevoegde SoM-screenshot om de juiste knop of kaart te kiezen, sluit popups/overlays (Escape of sluit-/accepteerknop), scroll omlaag/omhoog of probeer click_text / click_coords. Pas na 5 eigen pogingen mag je om hulp vragen.`;
            } else {
              stepSummary = `Wacht op gebruiker: ${reason}`;
              const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                reason,
                blockerType,
              });
              stuckAttempts = 0;
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffNote = note ? `[Gebruiker hervat: ${note}]` : '';
              toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
            }
          } else if (name === 'finish_task') {
            if (!allowEarlyStop && isPageActiveSurveyQuestion(prevSnapshot) && prematureFinishRejects < 2) {
              prematureFinishRejects++;
              stepOk = false;
              escalateNextTurn = true;
              stepSummary = 'Enquête loopt nog — ga door';
              toolOutput =
                'STOPPEN GEWEIGERD: de huidige pagina bevat nog actieve enquêtevragen en/of een Volgende-knop zonder afrondings- of bedankmelding. Je mag NIET halverwege een enquête stoppen (tenzij de gebruiker dat vroeg). Ga direct verder met batch_actions totdat de gehele enquête volledig is afgerond!';
            } else {
              const summary = String(args.summary ?? 'Taak voltooid.');
              const explicitOutcome = classifySurveyPageOutcome(prevSnapshot);
              if (explicitOutcome) {
                recordOutcomeOnce(explicitOutcome, prevSnapshot, summary);
              } else if (
                recordedOutcomeKeys.size === 0 &&
                /\b(survey|enqu[eê]te|vragenlijst|voltooid|ingevuld|afgerond)\b/i.test(
                  `${opts.userContent} ${summary}`
                )
              ) {
                recordOutcomeOnce('completed', prevSnapshot, summary);
              }
              opts.assistantMsg.content = summary;
              stepSummary = 'Taak afgerond';
              toolOutput = JSON.stringify({ ok: true });
              finishedByTool = true;
            }
          } else {
            stepOk = false;
            stepSummary = `Onbekende tool: ${name}`;
            toolOutput = `Onbekende tool "${name}".`;
          }
        } catch (err) {
          stepOk = false;
          const errMsg = err instanceof Error ? err.message : String(err);
          stepSummary = `Fout bij ${name}: ${errMsg}`;
          toolOutput = `FOUT bij ${name}: ${errMsg}`;
          escalateNextTurn = true;
        }

        if (!stepOk) turnAllOk = false;

        stepCounter++;
        const stepRecord = {
          id: `step-${crypto.randomUUID().slice(0, 8)}`,
          index: stepCounter,
          toolName: name,
          summary: stepSummary,
          ok: stepOk,
          durationMs: Date.now() - toolStarted,
          tokensUsed: resp.usage.totalTokens,
          screenshotPreview: isScreenshotStep,
          timestamp: Date.now(),
        };
        opts.assistantMsg.steps = opts.assistantMsg.steps ?? [];
        opts.assistantMsg.steps.push(stepRecord);
        this.dataStore.saveChat(opts.chat);

        this.callbacks.onChatStream({
          chatId: opts.chat.id,
          agentId,
          messageId: opts.assistantMsg.id,
          type: 'step',
          step: stepRecord,
        });

        turnSummaries.push(`${name}: ${stepSummary}`);
        toolResponseMsgs.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: toolOutput,
        });
      }

      turns.push({
        assistantMsg: assistantTurnMsg,
        toolMsgs: toolResponseMsgs,
        summary: turnSummaries.join(' | '),
      });

      while (turns.length > MAX_RECENT_TURNS) {
        const dropped = turns.shift()!;
        compressedDigest.push(dropped.summary);
      }

      if (finishedByTool) {
        break;
      }

      // 5-attempt progressive recovery ladder on page-mutating turns
      if (mutatingTurn) {
        const currentFp = prevSnapshot?.fingerprint ?? '';
        const currentPageUrl = prevSnapshot?.url ?? '';
        const urlChanged = Boolean(currentPageUrl && currentPageUrl !== lastUrl);
        const progressed = urlChanged || (turnAllOk && currentFp !== '' && currentFp !== lastFingerprint);

        if (progressed) {
          stuckAttempts = 0;
          prematureStopNudges = 0;
          prematureFinishRejects = 0;
          lastFingerprint = currentFp;
          lastUrl = currentPageUrl;
        } else {
          stuckAttempts++;
          if (stuckAttempts === 1) {
            recoveryHint =
              '[HERSTELPOGING 1/5] De vorige actie veranderde de pagina niet of mislukte. Controleer [ALERTS] voor verplichte velden, let op (dialog)/(main) vs (nav) zodat je de juiste knop kiest, en probeer een ander element of click_text.';
          } else if (stuckAttempts === 2) {
            escalateNextTurn = true;
            try {
              const b64 = await driver.captureScreenshot(true, 75);
              pendingScreenshot = {
                base64: b64,
                detail: 'high',
                note: 'HERSTELPOGING 2/5: bekijk de genummerde vakjes op de SoM-screenshot en klik exact op het juiste element of sluit een zichtbare popup/cookiebanner.',
              };
            } catch {
              // ignore screenshot error
            }
          } else if (stuckAttempts === 3) {
            escalateNextTurn = true;
            forceFullTextNext = true;
            try {
              const b64 = await driver.captureScreenshot(true, 75);
              pendingScreenshot = {
                base64: b64,
                detail: 'high',
                note: 'HERSTELPOGING 3/5: verander van strategie! Sluit popups/overlays (press_key Escape of klik sluiten/accepteren), scroll omlaag/omhoog om gemiste velden te zien, of gebruik click_text met de exacte zichtbare tekst.',
              };
            } catch {
              // ignore screenshot error
            }
          } else if (stuckAttempts === 4) {
            escalateNextTurn = true;
            try {
              const b64 = await driver.captureScreenshot(true, 75);
              pendingScreenshot = {
                base64: b64,
                detail: 'high',
                note: 'HERSTELPOGING 4/5 (laatste poging voor overleg): probeer click_coords(x, y) direct op het visuele doel op de screenshot, druk Enter/Tab, check tab_manage(action="list") op nieuw geopende tabs of scroll langs verplichte velden.',
              };
            } catch {
              // ignore screenshot error
            }
          } else if (stuckAttempts >= 5) {
            const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
              blockerType: 'loop',
              reason:
                'De agent heeft 5 verschillende pogingen gedaan (inclusief screenshot-analyse, alternatieve klikmethodes en scrollen) maar komt op deze pagina niet verder. Neem even over of geef een korte aanwijzing en klik op Hervat.',
            });
            stuckAttempts = 0;
            if (note) {
              compressedDigest.push(`Gebruiker hint na 5 pogingen: ${note}`);
            }
            driver = this.browser.getCdpDriver(agentId);
            const snap = await driver.captureSnapshot();
            prevSnapshot = snap;
            lastFingerprint = snap.fingerprint;
            lastUrl = snap.url;
            lastDiffNote = note ? `[Gebruiker hint: ${note}]` : '';
          }
        }
      }
    }

    if (!opts.assistantMsg.content) {
      opts.assistantMsg.content = 'Browser-taak afgerond.';
    }
    this.dataStore.saveChat(opts.chat);
    this.callbacks.onChatStream({
      chatId: opts.chat.id,
      agentId,
      messageId: opts.assistantMsg.id,
      type: 'done',
      message: opts.assistantMsg,
    });
  }
}

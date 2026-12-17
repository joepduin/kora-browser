import crypto from 'node:crypto';
import type {
  AgentProfile,
  AgentSpeedMode,
  AgentStatus,
  AgentStatusEvent,
  AndroidPhoneStatus,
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
  findAndroidNodeByText,
  formatAndroidSnapshot,
  isAndroidScreenVisualOnly,
  type AndroidUiSnapshot,
} from '../android/AndroidUiDistiller';
import {
  computeSnapshotDiff,
  formatDomSnapshot,
  type DomSnapshot,
} from '../browser/DomDistiller';
import {
  isDeepSeekEndpoint,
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
  captureFullPageTiledScreenshots?(opts?: {
    withSom?: boolean;
    quality?: number;
    maxTiles?: number;
  }): Promise<{
    tiles: string[];
    totalScrollHeight: number;
    viewportHeight: number;
    tilePositions: number[];
  }>;
  hideCursorOverlay(): Promise<void>;
  hasPageTransitioned?(opts: {
    previousElementId?: number;
    nextElementId?: number;
    prevPromptSnippet?: string;
  }): Promise<boolean>;
  waitForPageTransition?(opts: {
    previousElementId?: number;
    nextElementId?: number;
    prevPromptSnippet?: string;
    prevUrl?: string;
    timeoutMs?: number;
  }): Promise<{ transitioned: boolean; reason?: string; elapsedMs: number }>;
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

export interface AndroidDriverLike {
  captureUiSnapshot(): Promise<AndroidUiSnapshot>;
  captureScreenshot(opts?: {
    maxWidth?: number;
    quality?: number;
  }): Promise<{
    base64: string;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
  }>;
  tap(x: number, y: number, speedMode?: AgentSpeedMode): Promise<void>;
  longPress(x: number, y: number, durationMs?: number): Promise<void>;
  swipe(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<void>;
  scroll(direction: 'up' | 'down' | 'left' | 'right', fraction?: number, durationMs?: number): Promise<void>;
  typeText(text: string, opts?: { clear?: boolean; pressEnter?: boolean; hideKeyboard?: boolean }): Promise<void>;
  pressKey(key: string): Promise<void>;
  openApp(appOrPackage: string): Promise<{ packageName: string; openedPlayStore?: boolean }>;
  openPlayStore(queryOrPackage?: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  listInstalledApps(): Promise<Array<{ packageName: string; label?: string }>>;
  readNotifications(limit?: number): Promise<Array<{ pkg: string; title: string; text: string }>>;
  doubleTap?(x: number, y: number): Promise<void>;
  drag?(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<void>;
  hideKeyboard?(): Promise<void>;
  setClipboard?(text: string): Promise<void>;
  getClipboard?(): Promise<string>;
  closeApp?(appOrPackage: string): Promise<string>;
  grantPermissions?(
    appOrPackage: string,
    permissions?: string[]
  ): Promise<{ packageName: string; granted: string[] }>;
  openSettings?(section?: string): Promise<string>;
  setNotificationShade?(open: boolean): Promise<void>;
  setOrientation?(mode: 'portrait' | 'landscape' | 'auto'): Promise<void>;
  ensureConnectivityAndAwake?(): Promise<{
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
  }>;
  getConnectivityStatus?(): Promise<{
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
  }>;
  getDeviceInfo?(): Promise<{
    packageName: string;
    activityName?: string;
    screenWidth: number;
    screenHeight: number;
    wifiConnected: boolean;
    internetConnected: boolean;
    wifiSsid?: string;
    playStoreInstalled: boolean;
  }>;
  fillCredentialLocally(opts: {
    username: string;
    password: string;
    usernameElementId?: number;
    passwordElementId?: number;
    submitElementId?: number;
    snapshot?: AndroidUiSnapshot;
  }): Promise<{ filledUsername: boolean; filledPassword: boolean; submitted: boolean }>;
}

export interface AndroidBackend {
  getStatus(): AndroidPhoneStatus;
  ensureRunningForAgent(
    agentId: string,
    agentName: string,
    reason: string,
    signal?: AbortSignal
  ): Promise<AndroidDriverLike>;
  releaseLease(agentId?: string): void;
  touchLease?(agentId: string): void;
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
  obsUserMsg: OpenAIMessage;
  assistantMsg: OpenAIMessage;
  toolMsgs: OpenAIMessage[];
  summary: string;
}

const EPOCH_MAX_TURNS = 6;
const MAX_AGENT_ITERATIONS = 2000;

const BROWSER_TOOLS: OpenAIToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'batch_actions',
      description:
        'Voer één of meer browser-acties in één beurt uit (bijv. alle vragen invullen + Volgende). Stopt bij URL-wijziging of fout.',
      parameters: {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'Korte NL-toelichting.' },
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
      description: 'Beheer tabbladen (open, switch, close, list).',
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
        'Ververs de pagina-DOM of maak een full-page tiled SoM-screenshot (alleen bij visuele opties of onduidelijke DOM).',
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
        'Vul Vault-inlog lokaal in (ook 2-staps). Element-IDs zijn optioneel.',
      parameters: {
        type: 'object',
        properties: {
          vault_id: { type: 'string' },
          username_element_id: { type: 'integer' },
          password_element_id: { type: 'integer' },
          submit_element_id: { type: 'integer' },
        },
        required: ['vault_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_persona_fact',
      description: 'Sla een blijvend persona-feit op in info.md voor consistentie.',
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
      description: 'Sla een herbruikbare enquête-les op voor dit domein of "global".',
      parameters: {
        type: 'object',
        properties: {
          domain: { type: 'string' },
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
          lesson: { type: 'string' },
        },
        required: ['lesson'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_task_plan',
      description: 'Werk het beknopte takenplan bij voor lange opdrachten.',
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
        'Pauzeer UITSLUITEND bij echte CAPTCHA, 2FA, betaalmuur, ontbrekende Vault-login of na 5 eigen pogingen.',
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
        'Rond pas af zodra de gehele enquête aantoonbaar klaar is (bedankpagina, punten bijgeschreven of officiële screenout), niet halverwege.',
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

const ANDROID_TOOLS: OpenAIToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'android_screen',
      description:
        'Inspecteer of beheer de gedeelde Android telefoon (Google Play Store & Wi-Fi): inspect, screenshot, status, device_info, ensure_wifi, list_apps, notifications, get_clipboard, release.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'inspect',
              'screenshot',
              'status',
              'device_info',
              'ensure_wifi',
              'list_apps',
              'notifications',
              'get_clipboard',
              'release',
            ],
          },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'android_actions',
      description:
        'Voer onbeperkte acties uit op de gedeelde Android telefoon (Play Store, Pawns.app, WhatsApp, Instagram, instellingen, permissies, scroll_to_text, drag, clipboard).',
      parameters: {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'Korte NL-toelichting.' },
          actions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'tap',
                    'double_tap',
                    'tap_text',
                    'long_press',
                    'type',
                    'hide_keyboard',
                    'swipe',
                    'drag',
                    'scroll_to_text',
                    'press_key',
                    'set_clipboard',
                    'open_app',
                    'close_app',
                    'open_play_store',
                    'open_url',
                    'open_settings',
                    'grant_permissions',
                    'open_notifications',
                    'close_notifications',
                    'set_orientation',
                    'wait',
                  ],
                },
                element_id: { type: 'integer' },
                to_element_id: { type: 'integer' },
                text: { type: 'string' },
                app: { type: 'string' },
                url: { type: 'string' },
                key: { type: 'string' },
                direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
                distance: { type: 'number' },
                max_scrolls: { type: 'integer' },
                tap: { type: 'boolean' },
                x: { type: 'number' },
                y: { type: 'number' },
                x2: { type: 'number' },
                y2: { type: 'number' },
                clear: { type: 'boolean' },
                press_enter: { type: 'boolean' },
                hide_keyboard: { type: 'boolean' },
                section: { type: 'string' },
                permissions: { type: 'array', items: { type: 'string' } },
                orientation: { type: 'string', enum: ['portrait', 'landscape', 'auto'] },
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
      name: 'android_fill_credential',
      description:
        'Vul Vault-inloggegevens lokaal in binnen een Android-app op de gedeelde telefoon (Zero-Leak).',
      parameters: {
        type: 'object',
        properties: {
          vault_id: { type: 'string' },
          username_element_id: { type: 'integer' },
          password_element_id: { type: 'integer' },
          submit_element_id: { type: 'integer' },
        },
        required: ['vault_id'],
      },
    },
  },
];

function looksLikeBrowserTask(content: string, currentUrl: string): boolean {
  const hasRealPage = Boolean(currentUrl && currentUrl !== 'about:blank');
  const urlMatch = /https?:\/\/|www\.|\.(nl|com|org|net|io|be|eu)\b/i.test(content);
  if (urlMatch) return true;
  const phoneCue =
    /\b(telefoon|phone|android|emulator|play\s*store|pawns|whatsapp|instagram|tiktok|telegram|discord|spotify|youtube|gmail|snapchat|facebook|attapoll|poll\s*pay|swagbucks|freecash|installeer|installeren|mobiel|mobiele|app|apps|apk|wifi|wi-fi|meldingen|notificaties|scherm|swipe|tik)\b/i.test(
      content
    );
  if (phoneCue) return true;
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

export function getSurveyPathKey(url: string): string {
  const raw = (url || '').trim();
  if (!raw || raw === 'about:blank') return 'global';
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter(
        (seg) =>
          !/^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,})$/i.test(
            seg
          )
      )
      .slice(0, 2);
    return segments.length > 0 ? `${host}/${segments.join('/')}` : host;
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[?#]/)[0] || 'global';
  }
}

export function detectLocalFastPathAction(
  snapshot: DomSnapshot | null
): { action: 'click'; elementId: number; reason: string } | null {
  if (!snapshot || !snapshot.url || snapshot.url === 'about:blank') return null;
  if (
    snapshot.hasLoginForm ||
    snapshot.blockers.captchaDetected ||
    snapshot.blockers.twoFactorDetected ||
    snapshot.blockers.paymentFormDetected
  ) {
    return null;
  }

  const enabled = snapshot.elements.filter((e) => !e.disabled);
  if (enabled.length === 0) return null;

  const cookieContextRe = /\b(cookie|cookies|privacyvoorkeuren|privacy-instellingen|gdpr|avg|cookiebeleid|cmp)\b/i;
  const cookieAcceptRe =
    /^(alles\s+accepteren|alle\s+cookies\s+accepteren|accepteren(\s+en\s+doorgaan)?|accept\s+all(\s+cookies)?|accept\s+cookies|allow\s+all|alles\s+toestaan|akkoord(\s+en\s+verder)?|ok,?\s*begrepen|ja,\s*ik\s+accepteer|i\s+accept|agree\s*&?\s*(proceed|continue))$/i;

  const allText = `${snapshot.title} ${snapshot.headings.join(' ')} ${snapshot.textBlocks.join(' ')}`;
  const hasPageCookieText = cookieContextRe.test(allText);

  for (const el of enabled) {
    const lbl = el.label.trim();
    if (!lbl || !cookieAcceptRe.test(lbl)) continue;
    const isCookieDialog =
      el.region === 'dialog' ||
      hasPageCookieText ||
      Boolean(el.questionContext && cookieContextRe.test(el.questionContext));
    if (isCookieDialog) {
      return {
        action: 'click',
        elementId: el.id,
        reason: `Cookie-/consentbanner geaccepteerd ("${lbl.slice(0, 32)}")`,
      };
    }
  }

  // Pure survey intro / welcome splash: 0 form controls, no question mark, single start button
  const hasFormControls =
    snapshot.matrixGroups.length > 0 ||
    enabled.some(
      (e) =>
        e.type === 'radio' ||
        e.type === 'checkbox' ||
        e.type === 'range' ||
        e.type === 'text' ||
        e.type === 'email' ||
        e.type === 'number' ||
        e.type === 'password' ||
        e.role === 'radio' ||
        e.role === 'checkbox' ||
        e.role === 'slider' ||
        e.role === 'textbox' ||
        e.role === 'combobox' ||
        e.tag === 'select' ||
        e.tag === 'textarea' ||
        e.draggable === true
    );
  if (hasFormControls) return null;

  const hasQuestionMark =
    snapshot.headings.some((h) => h.includes('?')) ||
    snapshot.textBlocks.some((t) => t.includes('?'));
  if (hasQuestionMark) return null;

  const mainButtons = enabled.filter(
    (e) =>
      e.region !== 'nav' &&
      e.region !== 'footer' &&
      e.region !== 'header' &&
      (e.tag === 'button' || e.role === 'button' || (e.tag === 'a' && /start|begin|doorgaan|continue/i.test(e.label)))
  );
  if (mainButtons.length === 1) {
    const btn = mainButtons[0];
    const lbl = btn.label.trim();
    const introButtonRe =
      /^(start(\s+(de\s+)?(enqu[eê]te|survey|vragenlijst|onderzoek))?|begin(\s+(de\s+)?(enqu[eê]te|survey|vragenlijst|onderzoek))?|starten|aan\s+de\s+slag|ga\s+verder|verder|volgende|next|continue|start\s+survey)$/i;
    const introContextRe =
      /\b(welkom|welcome|intro|bedankt\s+voor\s+uw\s+deelname|voordat\s+(u|je)\s+begint|duurt\s+(ongeveer|ca\.?)|klaar\s+om\s+te\s+starten|hartelijk\s+welkom)\b/i;
    const strongStartLabelRe =
      /^(start\s+(de\s+)?(enqu[eê]te|survey|vragenlijst|onderzoek)|begin\s+(de\s+)?(enqu[eê]te|survey|vragenlijst)|start\s+survey|aan\s+de\s+slag)$/i;
    if (introButtonRe.test(lbl) && (introContextRe.test(allText) || strongStartLabelRe.test(lbl))) {
      return {
        action: 'click',
        elementId: btn.id,
        reason: `Intro-scherm gestart ("${lbl.slice(0, 32)}")`,
      };
    }
  }

  return null;
}

export function findUnaddressedPageWork(
  snapshot: DomSnapshot | null,
  batchActions: Array<{ type: string; elementId?: number }>,
  nextActionIndex: number
): { reason: string; shouldScrollDown: boolean } | null {
  if (!snapshot) return null;
  const prior = batchActions.slice(0, Math.max(0, nextActionIndex));
  const actedIds = new Set<number>();
  let hadScroll = false;
  for (const a of prior) {
    if (a.type === 'scroll') hadScroll = true;
    if (typeof a.elementId === 'number') actedIds.add(a.elementId);
  }

  if (snapshot.unansweredMatrixRows && snapshot.unansweredMatrixRows.length > 0) {
    const missingRows: string[] = [];
    for (const rowLabel of snapshot.unansweredMatrixRows) {
      let addressed = false;
      for (const mg of snapshot.matrixGroups) {
        const row = mg.rows.find((r) => r.label === rowLabel);
        if (row && row.optionIds.some((id) => actedIds.has(id))) {
          addressed = true;
          break;
        }
      }
      if (!addressed) missingRows.push(rowLabel);
    }
    if (missingRows.length > 0) {
      return {
        reason: `Openstaande matrix-rij(en) nog niet ingevuld: ${missingRows.slice(0, 4).join(', ')}`,
        shouldScrollDown: false,
      };
    }
  }

  if (snapshot.unansweredGroups && snapshot.unansweredGroups.length > 0) {
    const missingGroups: string[] = [];
    for (const gName of snapshot.unansweredGroups) {
      const groupEls = snapshot.elements.filter((e) => e.groupName === gName);
      if (groupEls.length > 0 && !groupEls.some((e) => actedIds.has(e.id))) {
        missingGroups.push(gName);
      } else if (groupEls.length === 0 && actedIds.size === 0) {
        missingGroups.push(gName);
      }
    }
    if (missingGroups.length > 0) {
      return {
        reason: `Openstaande keuzevraag/groepen nog niet beantwoord: ${missingGroups.slice(0, 3).join(', ')}`,
        shouldScrollDown: false,
      };
    }
  }

  if (snapshot.unansweredRequiredFields && snapshot.unansweredRequiredFields.length > 0) {
    const missingReq: string[] = [];
    for (const reqLabel of snapshot.unansweredRequiredFields) {
      const el = snapshot.elements.find(
        (e) => e.required && (e.label === reqLabel || e.questionContext === reqLabel)
      );
      if (el) {
        if (!actedIds.has(el.id)) missingReq.push(reqLabel);
      } else if (actedIds.size === 0) {
        missingReq.push(reqLabel);
      }
    }
    if (missingReq.length > 0) {
      return {
        reason: `Verplichte veld(en) nog niet ingevuld: ${missingReq.slice(0, 3).join(', ')}`,
        shouldScrollDown: false,
      };
    }
  }

  const clientH = snapshot.viewport.clientHeight ?? snapshot.viewport.height;
  const remBelow =
    snapshot.viewport.remainingBelowPx ??
    Math.max(0, snapshot.viewport.scrollHeight - (snapshot.viewport.scrollY + clientH));
  const belowCount = snapshot.belowFoldInteractiveCount ?? 0;

  if (remBelow > 160 && belowCount > 0 && !hadScroll) {
    const belowFormEls = snapshot.elements.filter(
      (e) =>
        e.viewportPos === 'below' &&
        !e.disabled &&
        e.region !== 'nav' &&
        e.region !== 'footer' &&
        e.region !== 'header' &&
        !isNextOrSubmitAction({ type: 'click', element_id: e.id }, snapshot) &&
        !/\b(vorige|previous|terug|back)\b/i.test(e.label)
    );
    const taggedBelow = snapshot.elements.some((e) => e.viewportPos === 'below');
    if (taggedBelow) {
      const unactedBelow = belowFormEls.filter((e) => !actedIds.has(e.id));
      if (unactedBelow.length > 0) {
        return {
          reason: `Er staan nog ${unactedBelow.length} elementen ${remBelow}px onder de vouw die nog niet bekeken of ingevuld zijn.`,
          shouldScrollDown: true,
        };
      }
    } else if (actedIds.size === 0) {
      return {
        reason: `De pagina heeft nog ${remBelow}px inhoud en ${belowCount} interactieve elementen onder de vouw.`,
        shouldScrollDown: true,
      };
    }
  }

  return null;
}

export function shouldEnableDeepSeekThinking(
  snapshot: DomSnapshot | null,
  opts: { stuckCount: number; hasUserCorrection?: boolean; retryAfterGuard?: boolean }
): boolean {
  if (opts.stuckCount >= 1 || opts.hasUserCorrection || opts.retryAfterGuard) {
    return true;
  }
  if (!snapshot) return false;
  if (snapshot.alerts.length > 0) return true;
  if (snapshot.matrixGroups.some((m) => m.rows.length >= 4)) return true;
  if (snapshot.elements.some((e) => !e.disabled && e.tag === 'textarea')) return true;

  const combined = `${snapshot.headings.join(' ')} ${snapshot.textBlocks.join(' ')} ${snapshot.elements
    .slice(0, 20)
    .map((e) => e.label)
    .join(' ')}`;
  const trapOrAttentionRe =
    /\b(controle|aandacht|attention|opletten|valkuil|letterlijk|selecteer\s+(exact|het|de)|klik\s+(op\s+)?het\s+woord|nepwoord|bestaat\s+niet|past\s+niet\s+in|omgekeerde\s+schaal|hoeveel\s+is\s+\d|reken|som|kwaliteitsvraag|instructie\s+volgen|welk\s+van\s+deze\s+woorden)\b/i;
  return trapOrAttentionRe.test(combined);
}

export function computeAntiSpeederDelayMs(
  snapshot: DomSnapshot | null,
  speedMode: AgentSpeedMode,
  elapsedLlmMs: number
): number {
  if (speedMode === 'fast') return 0;
  let wordCount = 0;
  let matrixRowCount = 0;
  if (snapshot) {
    const chunks: string[] = [
      ...snapshot.headings,
      ...snapshot.textBlocks,
      ...snapshot.elements
        .filter((e) => e.region !== 'nav' && e.region !== 'footer' && e.region !== 'header')
        .map((e) => e.label),
    ];
    for (const c of chunks) {
      const words = c.trim().split(/\s+/).filter(Boolean);
      wordCount += words.length;
    }
    for (const m of snapshot.matrixGroups) {
      matrixRowCount += m.rows.length;
    }
  }

  let targetMs: number;
  if (wordCount < 18 && matrixRowCount === 0) {
    targetMs = speedMode === 'balanced' ? 220 : 450;
  } else if (speedMode === 'balanced') {
    targetMs = Math.max(900, Math.min(4200, 900 + wordCount * 22 + matrixRowCount * 260));
  } else {
    targetMs = Math.max(1800, Math.min(7500, 1800 + wordCount * 42 + matrixRowCount * 420));
  }

  return Math.max(0, Math.round(targetMs - Math.max(0, elapsedLlmMs)));
}

function isAndroidScreenActiveSurvey(snap: AndroidUiSnapshot | null): boolean {
  if (!snap || snap.packageName === 'com.android.vending') return false;
  const fullText = [
    ...snap.textBlocks,
    ...snap.elements.map((e) => e.label),
  ].join(' ');
  if (/\b(bedankt|thank\s*you|voltooid|completed|uitbetaald|screener\s*voltooid)\b/i.test(fullText)) {
    return false;
  }
  const hasChoices = snap.elements.some((e) => e.role === 'radio' || e.role === 'checkbox');
  const hasNext = snap.elements.some(
    (e) =>
      e.role === 'button' &&
      /\b(volgende|next|continue|verstuur|submit|verder)\b/i.test(e.label)
  );
  return hasChoices && hasNext;
}

export class AgentOrchestrator {
  private readonly dataStore: DataStore;
  private readonly vaultStore: VaultStore;
  private readonly browser: BrowserBackend;
  private readonly android?: AndroidBackend;
  private readonly callbacks: OrchestratorCallbacks;
  private readonly activeRuns = new Map<string, ActiveRunControl>();

  constructor(
    dataStore: DataStore,
    vaultStore: VaultStore,
    browser: BrowserBackend,
    callbacks: OrchestratorCallbacks,
    android?: AndroidBackend
  ) {
    this.dataStore = dataStore;
    this.vaultStore = vaultStore;
    this.browser = browser;
    this.callbacks = callbacks;
    this.android = android;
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
    this.android?.releaseLease(agentId);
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
      this.android?.releaseLease(agentId);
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
        'Je bent Kora, een behulpzame, nauwkeurige AI-assistent.',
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
        '=== BROWSER & SURVEY REGELS (ZELFSTANDIG, NAUWKEURIG, TOKEN-ZUINIG) ===',
        '1. Werk 100% zelfstandig; val gebruiker niet onnodig lastig.',
        '2. CONTROLE-, TAAL- & VALKUILVRAGEN: Lees ALLE [HEADINGS], [TEXT], [OPENSTAAND] en opties vóór je klikt. Voer controle-/aandachtsvragen letterlijk uit (bijv. uitgeschreven getallen zoals "twintig"=20, "selecteer Neutraal", omgekeerde schalen). Kies bij taal-/kennis-/valkuilvragen altijd het echte, logische antwoord — nooit nepwoorden of onzin-opties. Ontbreekt tekst? Roep inspect_page(mode="screenshot") aan.',
        '3. SCROLLEN & VOLLEDIG INVULLEN: Staat er "px onder de vouw" of [OPENSTAAND], scroll eerst omlaag of vul alle verplichte velden en matrix-rijen in vóór je op Volgende/Verstuur klikt.',
        '4. AUTO-DOORGAAN: Sommige enquêtes springen direct door na één keuze-klik (geen Volgende nodig). Klik bij enkele keuzevragen zonder Volgende-knop (of bij [GELEERDE LESSEN] auto_advance) ALLEEN het antwoord aan.',
        '5. VERBODEN ONTWIJK-OPTIES: Klik NOOIT op "Weet ik niet", "Anders", "Overig", "Geen van bovenstaande", "Niet van toepassing", "Zeg ik liever niet" of "Don\'t know" — kies echte inhoud. Uitzondering: (a) controle-/aandachtsvragen die dat eisen, of (b) sector-uitsluitingsvragen ("marktonderzoeksbureau", "reclamebureau", "media"), waar "Geen van bovenstaande"/"Nee" juist kwalificeert.',
        '6. REALISTISCH BIJ MEERKEUZE: Selecteer bij checkboxes/meerdere tekstvakken ca. 2 tot 4 passende opties (niet alles, tenzij vereist).',
        '7. KORTE MENSELIJKE OPEN ANTWOORDEN: Schrijf bij open vragen één korte, natuurlijke zin of paar woorden (4-15 woorden, bijv. "Prima prijs-kwaliteit en snelle levering."), geen AI-opstel.',
        '8. CONSISTENTIE & REALISME: Kies normale, geloofwaardige consumentenaantallen (bijv. 2-4 paar schoenen), zeg Akkoord op eerlijkheidsbeloftes, geef aan (mede)beslisser te zijn en controleer altijd info.md + [EERDERE ANTWOORDEN IN DEZE ENQUÊTE].',
        '9. WIDGETS, VAULT & ZELF LEREND: Gebruik batch_actions (ook in cross-origin iframes: drag, slider, click_text, scroll), tab_manage bij [NIEUW TABBLAD GEOPEND] of om tussen portaal-/enquêtetabs te wisselen (action="switch"/"close") en lege popup-tabs te sluiten, fill_credential bij Vault-logins, save_persona_fact voor blijvende feiten, en save_survey_learning voor domeinpatronen.',
        '10. HERSTEL & VOLTOOIEN: Gebruik request_user_help UITSLUITEND bij CAPTCHA, 2FA, betaalmuur, ontbrekende Vault-login of na 5 eigen pogingen (Escape/cookies sluiten/scroll/click_text/click_coords/screenshot). Stop nooit halverwege; roep finish_task pas aan op bedank-/eindpagina of officiële screenout.'
      );
      if (this.android) {
        lines.push(
          '',
          '=== GEDEELDE ANDROID TELEFOON — VOLLEDIGE HANDLEIDING ===',
          '11. ALTIJD ONLINE & ÉÉN GEDEELDE TELEFOON: Alle agents delen 1 virtuele telefoon (automatisch exclusief vergrendeld via FIFO-lease tijdens jouw taak) die continu wakker en met Wi-Fi/internet verbonden blijft. Geeft een app toch een netwerkfout of geen verbinding? Roep android_screen(action="ensure_wifi") aan om Wi-Fi, mobiele data en wekstatus direct te herstellen.',
          '12. APPS & GOOGLE PLAY STORE: Gebruik android_actions(open_app) om elke app te openen (bijv. Pawns.app = com.iproyal.android, WhatsApp, Instagram, TikTok, Telegram, Discord, Spotify, AttaPoll, Poll Pay, Swagbucks, Freecash, Chrome, Instellingen). Ontbreekt de app, dan opent Play Store automatisch op de app-pagina: tik op Installeren/Install, wacht geduldig (wait tot 60000ms) en inspecteer (android_screen action="inspect") totdat Openen/Open verschijnt. Vraag request_user_help UITSLUITEND als Google Play eenmalig een Google-account/2FA vereist.',
          '13. ONBEPERKTE BEDIENING & SYSTEEMACTIES: Je beheerst het hele toestel via android_actions:',
          '    - Interactie: tap (element_id of x,y), double_tap, tap_text, long_press, drag (versleep sliders/ranglijsten met element_id->to_element_id of x,y->x2,y2), scroll_to_text (scrolt automatisch door lange lijsten/enquêtes/instellingen tot de tekst in beeld staat en kan optioneel direct tikken met tap=true), swipe (up/down/left/right met distance).',
          '    - Tekst & Klembord: type (met clear, press_enter, hide_keyboard en Unicode/emoji via klembord), hide_keyboard (verbergt soft keyboard veilig als knoppen verborgen zijn), set_clipboard / android_screen(action="get_clipboard").',
          '    - Apps & Systeem: press_key (back/home/recents/enter/tab/escape/wakeup/paste), open_url, close_app (herstart vastgelopen app), grant_permissions (verleent camera/locatie/meldingen/opslag zonder popups), open_settings (wifi/network/apps/accounts/location/notifications/battery/display), open_notifications / close_notifications & android_screen(action="notifications") voor OTP-codes, en set_orientation (portrait/landscape/auto). Tik bij Android-permissiepopups ("Toestaan"/"Tijdens gebruik van de app"/"Allow") direct op toestaan.',
          '14. MOBIELE ENQUÊTES & VRIJGEVEN: Gebruik android_fill_credential voor Zero-Leak Vault logins. Visuele WebViews sturen automatisch een hoge-resolutie screenshot; maak enquêtes volledig af tot de belonings-/bedankpagina en geef de telefoon vrij via android_screen(action="release") zodra je klaar bent of terugkeert naar de desktop-browser.'
        );
      }

      if (creds.length > 0) {
        lines.push('', 'Beschikbare Password Vault logins (vul lokaal in met fill_credential):');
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
    snapshot: DomSnapshot | null,
    androidSnapshot?: AndroidUiSnapshot | null
  ): string {
    let hostname: string | undefined;
    try {
      if (snapshot?.url && snapshot.url !== 'about:blank') {
        hostname = new URL(snapshot.url).hostname;
      }
    } catch {
      hostname = undefined;
    }

    const androidPkg = androidSnapshot?.packageName;
    const androidDomainMap: Record<string, string> = {
      'com.iproyal.android': 'pawns.app',
      'com.instagram.android': 'instagram.com',
      'com.whatsapp': 'whatsapp.com',
      'com.facebook.katana': 'facebook.com',
      'com.zhiliaoapp.musically': 'tiktok.com',
    };
    const androidHost =
      androidPkg && androidPkg !== 'unknown'
        ? androidDomainMap[androidPkg] ?? androidPkg.split('.').pop()
        : undefined;
    const androidHasLogin = Boolean(
      androidSnapshot &&
        androidSnapshot.elements.some(
          (e) =>
            e.role === 'password' ||
            e.isPassword ||
            /\b(wachtwoord|password|inlog|log\s*in|sign\s*in)\b/i.test(e.label)
        )
    );

    const lookupHost = androidSnapshot ? androidHost ?? hostname : hostname;
    const lookupTitle = androidSnapshot
      ? `${androidPkg ?? ''} ${androidSnapshot.textBlocks.slice(0, 3).join(' ')}`
      : snapshot?.title;

    const { matched, allAuthorized } = this.vaultStore.matchCredentialsForPage(
      agentId,
      lookupHost,
      lookupTitle
    );
    const hasLoginForm = Boolean(snapshot?.hasLoginForm) || androidHasLogin;

    if (!hasLoginForm && matched.length === 0) {
      return '';
    }

    const vaultStatus = this.vaultStore.getStatus();
    if (!vaultStatus.unlocked) {
      return '[VAULT LET OP] Er staat een inlogformulier op dit scherm, maar de Password Vault is vergrendeld. Roep request_user_help(blocker_type="login", reason="Ontgrendel de Password Vault zodat ik kan inloggen.") aan.';
    }

    const toolHint = androidSnapshot ? 'android_fill_credential' : 'fill_credential';

    if (matched.length > 0) {
      const lines = [
        `[VAULT LOGIN BESCHIKBAAR — GEBRUIK ${toolHint}!]`,
        `Er zijn opgeslagen inloggegevens gevonden (gebruik ${toolHint} met het juiste vault_id; typ NOOIT zelf een verzonnen wachtwoord!):`,
      ];
      for (const c of matched) {
        lines.push(
          `- vault_id="${c.id}" | titel="${c.title}" | domeinen=[${c.domains.join(', ')}] | gebruiker="${c.username}"`
        );
      }
      lines.push(
        `Tip: roep ${toolHint}(vault_id="${matched[0].id}") aan. Element-IDs zijn optioneel voor automatische detectie.`
      );
      return lines.join('\n');
    }

    if (allAuthorized.length > 0) {
      const lines = [
        '[VAULT ACCOUNTS BESCHIKBAAR VOOR INLOGGEN]',
        `Er zijn inlogvelden zichtbaar. Controleer of een van deze Vault-accounts bedoeld is en gebruik dan ${toolHint}(vault_id=...):`,
      ];
      for (const c of allAuthorized) {
        lines.push(
          `- vault_id="${c.id}" | titel="${c.title}" | domeinen=[${c.domains.join(', ')}] | gebruiker="${c.username}"`
        );
      }
      return lines.join('\n');
    }

    return '[GEEN VAULT-ACCOUNT] Er staan inlogvelden maar geen gekoppeld account in de Password Vault. Roep request_user_help(blocker_type="login") aan als inloggen vereist is.';
  }

  private buildWindowedAgentMessages(opts: {
    staticSystem: string;
    priorChatMessages: OpenAIMessage[];
    userPrompt: string;
    epochPreambleText?: string;
    epochTurns: HistoryTurn[];
    currentObservationText: string;
    pendingScreenshots?: Array<{ base64: string; label?: string }> | null;
    screenshotDetail?: 'low' | 'high';
    screenshotNote?: string;
  }): OpenAIMessage[] {
    const messages: OpenAIMessage[] = [{ role: 'system', content: opts.staticSystem }];

    for (const m of opts.priorChatMessages) {
      messages.push(m);
    }

    messages.push({ role: 'user', content: opts.userPrompt });

    if (opts.epochPreambleText) {
      messages.push({ role: 'system', content: opts.epochPreambleText });
    }

    for (const turn of opts.epochTurns) {
      messages.push(turn.obsUserMsg);
      messages.push(turn.assistantMsg);
      for (const tm of turn.toolMsgs) {
        messages.push(tm);
      }
    }

    const liveText = `[HUIDIGE PAGINA — ACTUELE STAAT VOOR VOLGENDE ACTIE]\n${opts.currentObservationText}`;
    if (opts.pendingScreenshots && opts.pendingScreenshots.length > 0) {
      const parts: Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
      > = [
        {
          type: 'text',
          text: opts.screenshotNote ? `${liveText}\n\n${opts.screenshotNote}` : liveText,
        },
      ];
      for (let i = 0; i < opts.pendingScreenshots.length; i++) {
        const tile = opts.pendingScreenshots[i];
        if (opts.pendingScreenshots.length > 1 && tile.label) {
          parts.push({ type: 'text', text: `[${tile.label}]` });
        }
        parts.push({
          type: 'image_url',
          image_url: {
            url: `data:image/jpeg;base64,${tile.base64}`,
            detail: opts.screenshotDetail ?? 'low',
          },
        });
      }
      messages.push({
        role: 'user',
        content: parts,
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
        this.android?.releaseLease(params.agentId);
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
      this.android?.releaseLease(ctrl.agentId);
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
    let epochStaticSystem = this.buildStaticSystemPrefix(
      opts.profile,
      infoMarkdown,
      true,
      currentHostname
    );

    let prevSnapshot: DomSnapshot | null = null;
    let lastAndroidSnapshot: AndroidUiSnapshot | null = null;
    let lastAndroidDriver: AndroidDriverLike | null = null;
    let usedAndroidInRun = false;
    let lastAndroidFingerprint = '';
    let lastTurnUsedAndroid = false;
    let initialObsText = '(Leeg tabblad about:blank — gebruik navigate om een website te openen.)';
    let lastDiffResult: { isDiff: boolean; text: string; questionChanged: boolean } | null = null;
    let lastStatusNote = '';
    let recoveryHint = '';
    let newTabNotice = '';
    let forceFullTextNext = false;
    let isEpochStart = true;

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
      let dom = normalizeDomain(snap?.url || this.browser.getCurrentUrl(agentId));
      if (
        dom === 'global' &&
        usedAndroidInRun &&
        lastAndroidSnapshot?.packageName &&
        lastAndroidSnapshot.packageName !== 'unknown'
      ) {
        dom = lastAndroidSnapshot.packageName;
      }
      if (!dom || dom === 'global') return;
      const key = `${dom}|${outcome}`;
      if (recordedOutcomeKeys.has(key)) return;
      recordedOutcomeKeys.add(key);
      const brain = this.dataStore.recordSurveyOutcome(agentId, {
        domain: dom,
        title: snap?.title || lastAndroidSnapshot?.packageName || dom,
        outcome,
        stepsCount: stepCounter,
        durationMs: Math.max(0, Date.now() - runStartedAt),
        note,
      });
      this.callbacks.onBrainUpdated?.({ agentId, brain });
    };

    const computeQuestionDiff = (
      prevSnap: DomSnapshot | null,
      nextSnap: DomSnapshot
    ): { isDiff: boolean; text: string; questionChanged: boolean } => {
      const diff = computeSnapshotDiff(prevSnap, nextSnap);
      const questionChanged =
        !prevSnap ||
        prevSnap.title !== nextSnap.title ||
        JSON.stringify(prevSnap.headings) !== JSON.stringify(nextSnap.headings) ||
        nextSnap.elements.length <= 6;
      return {
        isDiff: diff.isDiff,
        text: diff.text,
        questionChanged,
      };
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
    } else {
      const openOtherTabs = this.browser
        .listTabs(agentId)
        .filter((t) => t.url && t.url !== 'about:blank');
      if (openOtherTabs.length > 0) {
        initialObsText = `(Huidig tabblad staat op about:blank, maar er staan nog ${openOtherTabs.length} andere tabbladen open: ${openOtherTabs
          .map((t) => `${t.id} (${t.url})`)
          .join(', ')}. Gebruik tab_manage(action="switch") om te wisselen of navigate om een URL te openen.)`;
      }
    }

    const buildCurrentObservationBlock = (): string => {
      const parts: string[] = [];
      const vaultBlock = this.buildVaultContextBlock(
        agentId,
        prevSnapshot,
        usedAndroidInRun ? lastAndroidSnapshot : null
      );
      if (vaultBlock) parts.push(vaultBlock);

      const liveUrl = prevSnapshot?.url || this.browser.getCurrentUrl(agentId);
      const liveHost =
        liveUrl && liveUrl !== 'about:blank'
          ? normalizeDomain(liveUrl)
          : usedAndroidInRun &&
              lastAndroidSnapshot?.packageName &&
              lastAndroidSnapshot.packageName !== 'unknown'
            ? lastAndroidSnapshot.packageName
            : undefined;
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

      if (opts.chat.taskPlan) {
        parts.push(
          `[TAKENPLAN] Doel: ${opts.chat.taskPlan.goal} | Nu: ${opts.chat.taskPlan.currentStep}` +
            (opts.chat.taskPlan.completedSteps.length
              ? ` | Klaar: ${opts.chat.taskPlan.completedSteps.slice(-6).join('; ')}`
              : '')
        );
      }

      const tabs = this.browser.listTabs(agentId);
      if (tabs.length > 1) {
        const activeId = this.browser.getActiveTabId?.(agentId) ?? null;
        parts.push(
          `[TABBLADEN (${tabs.length})] ${tabs
            .map(
              (t) =>
                `${t.id}${t.id === activeId ? ' (ACTIEF)' : ''}${t.loading ? ' [laadt…]' : ''}: "${t.title}" (${t.url})`
            )
            .join(' | ')}`
        );
      }

      if (newTabNotice) {
        parts.push(newTabNotice);
      }

      if (lastStatusNote) {
        parts.push(lastStatusNote);
      }

      if (recoveryHint) {
        parts.push(recoveryHint);
      }

      if (usedAndroidInRun && lastAndroidSnapshot) {
        parts.push(formatAndroidSnapshot(lastAndroidSnapshot));
      }

      const useCompactDiff = Boolean(
        prevSnapshot &&
          lastDiffResult?.isDiff &&
          !lastDiffResult.questionChanged &&
          !isEpochStart &&
          !forceFullTextNext
      );

      if (prevSnapshot) {
        if (useCompactDiff && lastDiffResult) {
          parts.push(lastDiffResult.text);
        } else {
          parts.push(formatDomSnapshot(prevSnapshot, forceFullTextNext ? 'full_text' : 'compact'));
        }
      } else if (!(usedAndroidInRun && lastAndroidSnapshot)) {
        parts.push(initialObsText);
      }
      return parts.join('\n\n');
    };

    const epochTurns: HistoryTurn[] = [];
    const olderSummaryLines: string[] = [];
    let epochPreambleText = '';
    const buildEpochPreamble = (): string => {
      const memParts: string[] = [];
      if (opts.chat.taskPlan) {
        memParts.push(
          `[TAKENPLAN] Doel: ${opts.chat.taskPlan.goal} | Nu: ${opts.chat.taskPlan.currentStep}` +
            (opts.chat.taskPlan.completedSteps.length
              ? ` | Klaar: ${opts.chat.taskPlan.completedSteps.slice(-6).join('; ')}`
              : '')
        );
      }
      if (olderSummaryLines.length > 0) {
        memParts.push(`[EERDERE STAPPEN]\n${olderSummaryLines.slice(-24).join('\n')}`);
      }
      if (sessionAnswers.length > 0) {
        memParts.push(
          `[REEDS INGEVULD IN DEZE SESSIE]\n${sessionAnswers
            .slice(-15)
            .map((item) => `- ${item.q} => ${item.a}`)
            .join('\n')}`
        );
      }
      return memParts.join('\n');
    };

    const ensureAndroidDriver = async (reason: string): Promise<AndroidDriverLike> => {
      if (!this.android) {
        throw new Error('De gedeelde Android telefoon is niet beschikbaar.');
      }
      const st = this.android.getStatus();
      if (st.leaseOwnerAgentId && st.leaseOwnerAgentId !== agentId) {
        this.setRunStatus(
          opts.ctrl,
          'running',
          `Wachten op gedeelde telefoon (${st.leaseOwnerAgentName ?? 'andere agent'} is bezig)…`
        );
      } else if (!st.running) {
        this.setRunStatus(opts.ctrl, 'running', 'Gedeelde Android telefoon voorbereiden…');
      }
      const aDrv = await this.android.ensureRunningForAgent(
        agentId,
        opts.profile.name,
        reason,
        opts.ctrl.abortController.signal
      );
      lastAndroidDriver = aDrv;
      usedAndroidInRun = true;
      this.android.touchLease?.(agentId);
      return aDrv;
    };

    const triedVaultUrls = new Set<string>();
    const autoScreenshotFingerprints = new Set<string>();
    const fastPathFingerprints = new Set<string>();
    const completenessGuardFingerprints = new Set<string>();
    const pathAutoAdvance = new Map<string, 'auto' | 'manual'>();
    let fastPathCount = 0;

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

    let pendingScreenshots: Array<{ base64: string; label?: string }> | null = null;
    let pendingScreenshotDetail: 'low' | 'high' = 'low';
    let pendingScreenshotNote = '';
    let pendingTileCount = 0;

    const captureTiledVision = async (visionOpts: {
      detail: 'low' | 'high';
      withSom: boolean;
      maxTiles: number;
      note: string;
    }): Promise<number> => {
      const quality = visionOpts.detail === 'high' ? 75 : 55;
      if (driver.captureFullPageTiledScreenshots) {
        const res = await driver.captureFullPageTiledScreenshots({
          withSom: visionOpts.withSom,
          quality,
          maxTiles: visionOpts.maxTiles,
        });
        if (res.tiles.length > 0) {
          pendingScreenshots = res.tiles.map((b64, idx) => ({
            base64: b64,
            label:
              res.tiles.length > 1
                ? `Deel ${idx + 1}/${res.tiles.length} (scroll ${res.tilePositions[idx] ?? 0}/${res.totalScrollHeight}px)`
                : undefined,
          }));
          pendingScreenshotDetail = visionOpts.detail;
          pendingScreenshotNote =
            res.tiles.length > 1
              ? `${visionOpts.note} (${res.tiles.length} overlappende pagina-delen)`
              : visionOpts.note;
          pendingTileCount = res.tiles.length;
          return res.tiles.length;
        }
      }
      const b64 = await driver.captureScreenshot(visionOpts.withSom, quality);
      pendingScreenshots = [{ base64: b64 }];
      pendingScreenshotDetail = visionOpts.detail;
      pendingScreenshotNote = visionOpts.note;
      pendingTileCount = 1;
      return 1;
    };

    let escalateNextTurn = false;
    let stuckAttempts = 0;
    let retryAfterGuard = false;
    let hasUserCorrection = false;
    let prematureStopNudges = 0;
    let blankPopupStopNudges = 0;
    let prematureFinishRejects = 0;
    let lastFingerprint = prevSnapshot?.fingerprint ?? '';
    let lastUrl = prevSnapshot?.url ?? '';

    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
      if (opts.ctrl.stopRequested) break;
      driver = this.browser.getCdpDriver(agentId);

      // 0-token local fast-path for cookie/consent banners and pure survey intro screens
      if (
        !pendingScreenshots &&
        prevSnapshot &&
        fastPathCount < 4 &&
        stuckAttempts === 0 &&
        !retryAfterGuard &&
        !hasUserCorrection &&
        !recoveryHint &&
        !fastPathFingerprints.has(prevSnapshot.fingerprint)
      ) {
        const fpAction = detectLocalFastPathAction(prevSnapshot);
        if (fpAction) {
          fastPathFingerprints.add(prevSnapshot.fingerprint);
          fastPathCount++;
          const fpStarted = Date.now();
          this.setRunStatus(opts.ctrl, 'running', fpAction.reason);
          try {
            const activeTabBeforeFast = this.browser.getActiveTabId?.(agentId) ?? null;
            await driver.clickElement(fpAction.elementId, opts.profile.speedMode, fpAction.reason);
            await sleep(160);
            const activeTabAfterFast = this.browser.getActiveTabId?.(agentId) ?? null;
            if (
              activeTabAfterFast &&
              activeTabBeforeFast &&
              activeTabAfterFast !== activeTabBeforeFast
            ) {
              await this.browser.waitForLoad(agentId, undefined, 7000);
              newTabNotice =
                '[NIEUW TABBLAD GEOPEND] De actie opende een nieuw tabblad; Kora is automatisch naar dat nieuwe survey-tabblad overgeschakeld.';
            } else {
              await this.browser.waitForLoad(agentId, undefined, 4000);
            }
            driver = this.browser.getCdpDriver(agentId);
            const cap = await this.captureAndCheckBlockers(agentId, driver);
            lastDiffResult = computeQuestionDiff(prevSnapshot, cap.snapshot);
            prevSnapshot = cap.snapshot;
            lastFingerprint = cap.snapshot.fingerprint;
            lastUrl = cap.snapshot.url;
            handleOutcomePostCapture(cap.snapshot);

            stepCounter++;
            const stepRecord = {
              id: `step-${crypto.randomUUID().slice(0, 8)}`,
              index: stepCounter,
              toolName: 'local_fast_path',
              summary: fpAction.reason,
              ok: true,
              durationMs: Date.now() - fpStarted,
              tokensUsed: 0,
              localFastPath: true,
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
            olderSummaryLines.push(`fast_path: ${fpAction.reason}`);

            if (cap.blocker) {
              const userNote = await this.pauseForUserHelp(
                opts.ctrl,
                opts.chat,
                opts.assistantMsg,
                cap.blocker
              );
              driver = this.browser.getCdpDriver(agentId);
              const after = await driver.captureSnapshot();
              prevSnapshot = after;
              lastFingerprint = after.fingerprint;
              lastUrl = after.url;
              lastDiffResult = null;
              if (userNote) {
                hasUserCorrection = true;
                lastStatusNote = `[Gebruiker hervat: ${userNote}]`;
              }
            }
            continue;
          } catch {
            // Fall through to normal LLM loop if local fast-path click failed
          }
        }
      }

      if (
        !pendingScreenshots &&
        prevSnapshot &&
        prevSnapshot.url !== 'about:blank' &&
        prevSnapshot.elements.length > 0 &&
        (!hasReadablePromptText(prevSnapshot) || prevSnapshot.hasVisualChoices === true) &&
        !autoScreenshotFingerprints.has(prevSnapshot.fingerprint)
      ) {
        autoScreenshotFingerprints.add(prevSnapshot.fingerprint);
        try {
          await captureTiledVision({
            detail: 'high',
            withSom: true,
            maxTiles: 3,
            note: prevSnapshot.hasVisualChoices
              ? 'De pagina bevat visuele keuzekaarten/afbeeldingen. Bekijk deze genummerde SoM-screenshots zorgvuldig voordat je kiest.'
              : 'Geen zichtbare vraagtekst gevonden in de DOM ([HEADINGS]/[TEXT] zijn leeg). Bekijk deze genummerde SoM-screenshot zorgvuldig om de exacte vraag of controlevraag te lezen voordat je een antwoord kiest!',
          });
        } catch {
          // ignore screenshot capture failure on navigating tab
        }
      }

      const shotsForTurn = pendingScreenshots as Array<{ base64: string; label?: string }> | null;
      const hadScreenshot = Boolean((shotsForTurn && shotsForTurn.length > 0) || pendingTileCount > 0);
      const useStrong =
        opts.profile.dualModelEnabled && (hadScreenshot || escalateNextTurn);
      const endpoint = this.resolveEndpoint(
        opts.profile,
        opts.settings,
        useStrong ? 'strong' : 'worker',
        opts.providerIdOverride,
        opts.modelOverride
      );
      opts.assistantMsg.modelUsed = endpoint.model;

      const deepSeekThinking: 'enabled' | 'disabled' | undefined = isDeepSeekEndpoint(
        endpoint.provider.baseUrl,
        endpoint.model
      )
        ? shouldEnableDeepSeekThinking(prevSnapshot, {
            stuckCount: stuckAttempts,
            hasUserCorrection,
            retryAfterGuard,
          })
          ? 'enabled'
          : 'disabled'
        : undefined;

      const currentObservationText = buildCurrentObservationBlock();
      isEpochStart = false;
      forceFullTextNext = false;
      lastStatusNote = '';
      recoveryHint = '';
      newTabNotice = '';

      const messages = this.buildWindowedAgentMessages({
        staticSystem: epochStaticSystem,
        priorChatMessages: opts.priorChatMessages,
        userPrompt: opts.userContent,
        epochPreambleText,
        epochTurns,
        currentObservationText,
        pendingScreenshots: shotsForTurn,
        screenshotDetail: pendingScreenshotDetail,
        screenshotNote: pendingScreenshotNote,
      });

      // Consume one-shot screenshots right away
      const turnTileCount = pendingTileCount;
      pendingScreenshots = null;
      pendingScreenshotNote = '';
      pendingTileCount = 0;
      escalateNextTurn = false;
      const turnUsedThinking = deepSeekThinking === 'enabled';

      const llmStartedAt = Date.now();
      const toolsForTurn = this.android ? [...BROWSER_TOOLS, ...ANDROID_TOOLS] : BROWSER_TOOLS;
      let resp;
      try {
        resp = await requestChatCompletion({
          baseUrl: endpoint.provider.baseUrl,
          apiKey: endpoint.apiKey,
          model: endpoint.model,
          messages,
          tools: toolsForTurn,
          stream: false,
          thinking: deepSeekThinking,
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
            lastDiffResult = null;
            stuckAttempts = 0;
            if (note) {
              hasUserCorrection = true;
              olderSummaryLines.push(`Gebruiker nam pauze en hervatte taak: ${note}`);
              lastStatusNote = `[Gebruiker na pauze: ${note}]`;
            } else {
              lastStatusNote = '[Taak hervat door gebruiker]';
            }
          }
          continue;
        }
        throw err;
      }

      const elapsedLlmMs = Date.now() - llmStartedAt;
      retryAfterGuard = false;
      hasUserCorrection = false;
      this.recordUsage(opts.chat, opts.assistantMsg, resp.usage);

      // No tool calls -> guard against premature mid-survey stops
      if (resp.toolCalls.length === 0) {
        if (
          !allowEarlyStop &&
          (isPageActiveSurveyQuestion(prevSnapshot) ||
            (usedAndroidInRun && isAndroidScreenActiveSurvey(lastAndroidSnapshot))) &&
          prematureStopNudges < 4
        ) {
          prematureStopNudges++;
          escalateNextTurn = true;
          olderSummaryLines.push(
            `Tekst zonder tool-aanroep genegeerd op actieve enquête (poging ${prematureStopNudges}/4)`
          );
          recoveryHint = usedAndroidInRun
            ? '[NIET STOPPEN — ENQUÊTE OP TELEFOON LOOPT NOG!] Je stuurde alleen tekst terwijl de mobiele enquête nog openstaat. Ga ZELFSTANDIG DOOR met android_actions totdat de enquête volledig is afgerond en roep dan finish_task aan.'
            : '[NIET STOPPEN — ENQUÊTE LOOPT NOG!] Je stuurde alleen tekst zonder browser-actie terwijl er nog actieve enquêtevragen of een Volgende-knop op de pagina staan. Ga ZELFSTANDIG DOOR met batch_actions totdat de gehele enquête volledig is afgerond (bedank-/eindpagina of officiële screenout). Roep finish_task pas aan als alles écht klaar is.';
          continue;
        }
        const activeIsBlank =
          !prevSnapshot ||
          !prevSnapshot.url ||
          prevSnapshot.url === 'about:blank' ||
          prevSnapshot.elements.length === 0;
        const activeIdNow = this.browser.getActiveTabId?.(agentId) ?? null;
        const hasOtherRealTab = this.browser
          .listTabs(agentId)
          .some((t) => t.id !== activeIdNow && t.url && t.url !== 'about:blank');
        if (!allowEarlyStop && !usedAndroidInRun && activeIsBlank && hasOtherRealTab && blankPopupStopNudges < 2) {
          blankPopupStopNudges++;
          escalateNextTurn = true;
          olderSummaryLines.push(
            `Tekst zonder tool-aanroep genegeerd op leeg tabblad terwijl andere tab open staat (poging ${blankPopupStopNudges}/2)`
          );
          recoveryHint =
            '[NIET STOPPEN OP LEEG TABBLAD!] Dit tabblad is nog leeg (about:blank), maar er staat nog een ander tabblad open. Wacht kort met batch_actions(wait) of inspect_page(mode="compact"), of sluit dit lege tabblad met tab_manage(action="close") / wissel met tab_manage(action="switch") terug naar het portaal-tabblad om door te gaan.';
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
        ...(resp.reasoningContent !== undefined ? { reasoning_content: resp.reasoningContent } : {}),
      };
      const obsUserMsgForTurn: OpenAIMessage = {
        role: 'user',
        content: `[HUIDIGE PAGINA — ACTUELE STAAT VOOR VOLGENDE ACTIE]\n${currentObservationText}`,
      };
      const toolResponseMsgs: OpenAIMessage[] = [];
      const turnSummaries: string[] = [];
      let finishedByTool = false;
      let turnAllOk = true;
      let guardBlockedSubmit = false;
      const mutatingTurn = resp.toolCalls.some(
        (tc) =>
          tc.function.name === 'batch_actions' ||
          tc.function.name === 'fill_credential' ||
          tc.function.name === 'navigate' ||
          tc.function.name === 'android_actions' ||
          tc.function.name === 'android_fill_credential'
      );
      lastTurnUsedAndroid = resp.toolCalls.some(
        (tc) =>
          tc.function.name === 'android_screen' ||
          tc.function.name === 'android_actions' ||
          tc.function.name === 'android_fill_credential'
      );

      for (const tc of resp.toolCalls) {
        if (opts.ctrl.stopRequested) break;
        if (opts.ctrl.pauseRequested) {
          const note = await this.waitWhilePaused(opts.ctrl);
          if (note) {
            hasUserCorrection = true;
            olderSummaryLines.push(`Gebruiker hervatte: ${note}`);
          }
        }

        const toolStarted = Date.now();
        const args = safeJsonParse(tc.function.arguments);
        const name = tc.function.name;
        let stepSummary = '';
        let stepOk = true;
        let toolOutput = '';
        let isScreenshotStep = hadScreenshot;
        let stepTileCount = turnTileCount;

        try {
          if (name === 'batch_actions') {
            if (usedAndroidInRun) {
              this.android?.releaseLease(agentId);
              usedAndroidInRun = false;
            }
            const actions = Array.isArray(args.actions)
              ? (args.actions as Array<Record<string, unknown>>)
              : [];
            const note = typeof args.note === 'string' ? args.note : '';
            this.setRunStatus(opts.ctrl, 'running', note || `${actions.length} browser-acties uitvoeren…`);
            driver = this.browser.getCdpDriver(agentId);
            const urlBefore = this.browser.getCurrentUrl(agentId);
            const activeTabBefore = this.browser.getActiveTabId?.(agentId) ?? null;
            const results: string[] = [];
            const normalizedBatchActions = actions.map((a) => ({
              type: String(a.type ?? ''),
              elementId: typeof a.element_id === 'number' ? a.element_id : undefined,
            }));
            let batchHadError = false;
            let hadAnswerInteraction = false;
            let lastAnswerElId: number | undefined;
            let switchedToNewTab = false;

            for (let aIdx = 0; aIdx < actions.length; aIdx++) {
              if (opts.ctrl.stopRequested || opts.ctrl.pauseRequested) break;
              const act = actions[aIdx];
              const actType = String(act.type ?? '');
              const elId = typeof act.element_id === 'number' ? act.element_id : undefined;
              const actionIsNext = isNextOrSubmitAction(act, prevSnapshot);

              if (actionIsNext) {
                const tabNowCheck = this.browser.getActiveTabId?.(agentId) ?? null;
                const urlNowCheck = this.browser.getCurrentUrl(agentId);
                if (
                  (tabNowCheck && activeTabBefore && tabNowCheck !== activeTabBefore) ||
                  urlNowCheck !== urlBefore
                ) {
                  if (tabNowCheck && activeTabBefore && tabNowCheck !== activeTabBefore) {
                    switchedToNewTab = true;
                    await this.browser.waitForLoad(agentId, undefined, 7000);
                    newTabNotice =
                      '[NIEUW TABBLAD GEOPEND] De actie opende een nieuw tabblad; Kora is automatisch naar dat nieuwe survey-tabblad overgeschakeld.';
                  } else {
                    await this.browser.waitForLoad(agentId, undefined, 5000);
                  }
                  results.push('(pagina al genavigeerd, Volgende overgeslagen)');
                  break;
                }

                // Pre-submit completeness guard
                if (
                  prevSnapshot &&
                  !prevSnapshot.hasLoginForm &&
                  !completenessGuardFingerprints.has(prevSnapshot.fingerprint)
                ) {
                  const guard = findUnaddressedPageWork(prevSnapshot, normalizedBatchActions, aIdx);
                  if (guard) {
                    completenessGuardFingerprints.add(prevSnapshot.fingerprint);
                    guardBlockedSubmit = true;
                    retryAfterGuard = true;
                    if (guard.shouldScrollDown) {
                      await driver.scroll('down', 520).catch(() => undefined);
                    }
                    recoveryHint = `[COMPLETENESS GUARD] ${guard.reason} Vul eerst alle openstaande vragen/velden (ook onder de vouw) in voordat je op Volgende/Verstuur klikt.`;
                    results.push(`(Volgende tegengehouden door Completeness Guard: ${guard.reason})`);
                    break;
                  }
                }

                // Adaptive path-level auto-advance detection
                if (aIdx > 0 && hadAnswerInteraction) {
                  const pathKey = getSurveyPathKey(urlBefore);
                  const knownMode = pathAutoAdvance.get(pathKey);
                  let transitioned = false;

                  if (knownMode === 'manual') {
                    if (driver.hasPageTransitioned) {
                      transitioned = await driver.hasPageTransitioned({
                        previousElementId: lastAnswerElId,
                        nextElementId: elId,
                        prevPromptSnippet: extractPromptSnippet(prevSnapshot, lastAnswerElId),
                      });
                    }
                  } else if (driver.waitForPageTransition) {
                    const obs = await driver.waitForPageTransition({
                      previousElementId: lastAnswerElId,
                      nextElementId: elId,
                      prevPromptSnippet: extractPromptSnippet(prevSnapshot, lastAnswerElId),
                      prevUrl: urlBefore,
                      timeoutMs: 950,
                    });
                    transitioned = obs.transitioned;
                  } else {
                    await sleep(350);
                    const tabMid = this.browser.getActiveTabId?.(agentId) ?? null;
                    const urlMid = this.browser.getCurrentUrl(agentId);
                    transitioned =
                      Boolean(tabMid && activeTabBefore && tabMid !== activeTabBefore) ||
                      urlMid !== urlBefore;
                    if (!transitioned && driver.hasPageTransitioned) {
                      transitioned = await driver.hasPageTransitioned({
                        previousElementId: lastAnswerElId,
                        nextElementId: elId,
                        prevPromptSnippet: extractPromptSnippet(prevSnapshot, lastAnswerElId),
                      });
                    }
                  }

                  if (transitioned) {
                    pathAutoAdvance.set(pathKey, 'auto');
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
                  } else if (knownMode === undefined) {
                    pathAutoAdvance.set(pathKey, 'manual');
                  }
                }

                // Anti-speeder delay right before Volgende/Submit click
                const antiSpeederMs = computeAntiSpeederDelayMs(
                  prevSnapshot,
                  opts.profile.speedMode,
                  elapsedLlmMs
                );
                if (antiSpeederMs > 0 && !opts.ctrl.stopRequested && !opts.ctrl.pauseRequested) {
                  await sleep(antiSpeederMs);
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
                opts.profile.speedMode === 'fast'
                  ? 30
                  : opts.profile.speedMode === 'balanced'
                    ? 85
                    : 180 + Math.floor(Math.random() * 180);
              await sleep(pacingMs);

              const activeTabNow = this.browser.getActiveTabId?.(agentId) ?? null;
              if (activeTabNow && activeTabBefore && activeTabNow !== activeTabBefore) {
                switchedToNewTab = true;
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

            await sleep(guardBlockedSubmit ? 100 : 280);
            const activeTabPost = this.browser.getActiveTabId?.(agentId) ?? null;
            if (
              !switchedToNewTab &&
              activeTabPost &&
              activeTabBefore &&
              activeTabPost !== activeTabBefore
            ) {
              switchedToNewTab = true;
              await this.browser.waitForLoad(agentId, undefined, 7000);
              newTabNotice =
                '[NIEUW TABBLAD GEOPEND] De actie opende een nieuw tabblad; Kora is automatisch naar dat nieuwe survey-tabblad overgeschakeld.';
              results.push('(nieuw tabblad vertraagd geopend en geactiveerd)');
            }
            await this.browser.waitForLoad(agentId, undefined, 4000);
            await sleep(guardBlockedSubmit ? 40 : 120);
            const activeTabPost2 = this.browser.getActiveTabId?.(agentId) ?? null;
            if (
              !switchedToNewTab &&
              activeTabPost2 &&
              activeTabBefore &&
              activeTabPost2 !== activeTabBefore
            ) {
              switchedToNewTab = true;
              await this.browser.waitForLoad(agentId, undefined, 7000);
              newTabNotice =
                '[NIEUW TABBLAD GEOPEND] De actie opende een nieuw tabblad; Kora is automatisch naar dat nieuwe survey-tabblad overgeschakeld.';
              results.push('(nieuw tabblad na korte vertraging geopend en geactiveerd)');
            }
            driver = this.browser.getCdpDriver(agentId);
            let cap = await this.captureAndCheckBlockers(agentId, driver);
            if (
              switchedToNewTab &&
              (!cap.snapshot.url || cap.snapshot.url === 'about:blank') &&
              cap.snapshot.elements.length === 0
            ) {
              await this.browser.waitForLoad(agentId, undefined, 3500);
              driver = this.browser.getCdpDriver(agentId);
              cap = await this.captureAndCheckBlockers(agentId, driver);
              if (
                (!cap.snapshot.url || cap.snapshot.url === 'about:blank') &&
                cap.snapshot.elements.length === 0 &&
                this.browser.listTabs(agentId).length > 1
              ) {
                recoveryHint =
                  '[LEEG POPUP-TABBLAD] Het geopende tabblad staat nog op about:blank zonder elementen. Wacht nog even met batch_actions(wait) of inspect_page(mode="compact"), of sluit dit tabblad met tab_manage(action="close") om terug te keren naar het portaal-tabblad.';
              }
            }
            lastDiffResult = computeQuestionDiff(prevSnapshot, cap.snapshot);
            prevSnapshot = cap.snapshot;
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
              lastDiffResult = null;
              if (userNote) {
                hasUserCorrection = true;
                lastStatusNote = `[Gebruiker hervat: ${userNote}]`;
              }
              toolOutput += `\n[Gebruiker hervat${userNote ? `: ${userNote}` : ''}]`;
            }
          } else if (name === 'navigate') {
            if (usedAndroidInRun) {
              this.android?.releaseLease(agentId);
              usedAndroidInRun = false;
            }
            const url = String(args.url ?? 'about:blank');
            this.setRunStatus(opts.ctrl, 'running', `Navigeren naar ${url}`);
            const landed = await this.browser.navigate(agentId, url);
            driver = this.browser.getCdpDriver(agentId);
            const cap = await this.captureAndCheckBlockers(agentId, driver);
            prevSnapshot = cap.snapshot;
            lastDiffResult = null;
            prematureStopNudges = 0;
            blankPopupStopNudges = 0;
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
              lastDiffResult = null;
              if (userNote) {
                hasUserCorrection = true;
                lastStatusNote = `[Gebruiker hervat: ${userNote}]`;
              }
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
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffResult = null;
              stuckAttempts = 0;
              prematureStopNudges = 0;
              blankPopupStopNudges = 0;
              stepSummary = `Nieuw tabblad geopend`;
              toolOutput = `Tabs: ${JSON.stringify(opened.tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })))}`;
            } else if (action === 'switch') {
              const tabsBefore = this.browser.listTabs(agentId);
              const activeId = this.browser.getActiveTabId?.(agentId) ?? null;
              let targetId = String(args.tab_id ?? '').trim();
              if (!targetId || !tabsBefore.some((t) => t.id === targetId)) {
                const fallback = tabsBefore.find((t) => t.id !== activeId);
                if (fallback) targetId = fallback.id;
              }
              const sw = this.browser.switchTab(agentId, targetId);
              await this.browser.waitForLoad(agentId, sw.activeTabId ?? undefined, 5000);
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffResult = null;
              stuckAttempts = 0;
              prematureStopNudges = 0;
              blankPopupStopNudges = 0;
              handleOutcomePostCapture(snap);
              stepSummary = `Gewisseld naar tab ${sw.activeTabId}`;
              toolOutput = `Actieve tab: ${sw.activeTabId} (${snap.url})`;
            } else if (action === 'close') {
              const targetId =
                String(args.tab_id ?? '').trim() ||
                this.browser.getActiveTabId?.(agentId) ||
                '';
              const cl = this.browser.closeTab(agentId, targetId);
              await this.browser.waitForLoad(agentId, cl.activeTabId ?? undefined, 4000);
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffResult = null;
              stuckAttempts = 0;
              prematureStopNudges = 0;
              blankPopupStopNudges = 0;
              handleOutcomePostCapture(snap);
              stepSummary = `Tabblad gesloten`;
              toolOutput = `Actieve tab: ${cl.activeTabId} (${snap.url}) | Resterende tabs: ${cl.tabs.length}`;
            } else {
              const tabs = this.browser.listTabs(agentId);
              const activeId = this.browser.getActiveTabId?.(agentId) ?? null;
              stepSummary = `${tabs.length} tabbladen opgevraagd`;
              toolOutput = JSON.stringify(
                tabs.map((t) => ({
                  id: t.id,
                  active: t.id === activeId,
                  loading: t.loading,
                  title: t.title,
                  url: t.url,
                }))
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
              const tileCount = await captureTiledVision({
                detail,
                withSom,
                maxTiles: 3,
                note: 'Screenshot van de huidige pagina (met genummerde element-tags).',
              });
              isScreenshotStep = true;
              stepTileCount = tileCount;
              stepSummary =
                tileCount > 1
                  ? `Full-page screenshot (${tileCount} delen, ${detail})`
                  : `Screenshot vastgelegd (${detail})`;
              toolOutput =
                tileCount > 1
                  ? `Full-page screenshot (${tileCount} delen) vastgelegd en bijgevoegd.`
                  : 'Screenshot vastgelegd en bijgevoegd.';
            } else {
              forceFullTextNext = mode === 'full_text';
              lastDiffResult = null;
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
            lastDiffResult = computeQuestionDiff(prevSnapshot, snap);
            prevSnapshot = snap;
            stepSummary = `Vault login ingevuld (${secret.title})`;
            toolOutput = `Ingevuld via Password Vault (${secret.title}): username=${res.filledUsername}, password=${res.filledPassword}, submitted=${res.submitted}.`;
          } else if (name === 'android_screen') {
            if (!this.android) {
              stepOk = false;
              stepSummary = 'Gedeelde Android telefoon niet beschikbaar';
              toolOutput = 'FOUT: Gedeelde Android telefoon is niet geconfigureerd.';
            } else {
              this.android.touchLease?.(agentId);
              const action = String(args.action ?? 'inspect');
              if (action === 'status') {
                const st = this.android.getStatus();
                stepSummary = `Telefoonstatus (${st.state})`;
                toolOutput = JSON.stringify(st);
              } else if (action === 'release') {
                this.android.releaseLease(agentId);
                usedAndroidInRun = false;
                stepSummary = 'Gedeelde telefoon vrijgegeven';
                toolOutput = 'Gedeelde Android telefoon lease vrijgegeven voor andere agents.';
              } else if (action === 'ensure_wifi') {
                this.setRunStatus(opts.ctrl, 'running', 'Wi-Fi & verbinding op telefoon herstellen…');
                const aDrv = await ensureAndroidDriver('Wi-Fi en verbinding herstellen');
                lastAndroidDriver = aDrv;
                const conn = aDrv.ensureConnectivityAndAwake
                  ? await aDrv.ensureConnectivityAndAwake()
                  : { wifiConnected: true, internetConnected: true, wifiSsid: 'AndroidWifi' };
                stepSummary = `Wi-Fi ${conn.wifiConnected ? 'verbonden' : 'hersteld'}${conn.wifiSsid ? ` (${conn.wifiSsid})` : ''}`;
                toolOutput = JSON.stringify({ ok: true, ...conn });
              } else if (action === 'device_info') {
                this.setRunStatus(opts.ctrl, 'running', 'Telefooninformatie ophalen…');
                const aDrv = await ensureAndroidDriver('Telefooninformatie ophalen');
                lastAndroidDriver = aDrv;
                const info = aDrv.getDeviceInfo
                  ? await aDrv.getDeviceInfo()
                  : this.android.getStatus();
                stepSummary = 'Telefooninformatie opgehaald';
                toolOutput = JSON.stringify(info);
              } else if (action === 'get_clipboard') {
                this.setRunStatus(opts.ctrl, 'running', 'Android klembord lezen…');
                const aDrv = await ensureAndroidDriver('Klembord lezen');
                lastAndroidDriver = aDrv;
                const clip = aDrv.getClipboard ? await aDrv.getClipboard() : '';
                stepSummary = 'Android klembord gelezen';
                toolOutput = JSON.stringify({ ok: true, text: clip });
              } else if (action === 'list_apps') {
                this.setRunStatus(opts.ctrl, 'running', 'Alle geïnstalleerde Android-apps ophalen…');
                const aDrv = await ensureAndroidDriver('Android apps ophalen');
                lastAndroidDriver = aDrv;
                const apps = await aDrv.listInstalledApps();
                stepSummary = `${apps.length} Android-app(s) gevonden`;
                toolOutput = JSON.stringify(apps);
              } else if (action === 'notifications') {
                this.setRunStatus(opts.ctrl, 'running', 'Android meldingen lezen…');
                const aDrv = await ensureAndroidDriver('Android meldingen lezen');
                lastAndroidDriver = aDrv;
                const notifs = await aDrv.readNotifications(50);
                stepSummary = `${notifs.length} Android melding(en)`;
                toolOutput = JSON.stringify(notifs);
              } else {
                this.setRunStatus(
                  opts.ctrl,
                  'running',
                  action === 'screenshot'
                    ? 'Android screenshot maken…'
                    : 'Android telefoonscherm inspecteren…'
                );
                const aDrv = await ensureAndroidDriver('Android scherm inspecteren');
                lastAndroidDriver = aDrv;
                const snap = await aDrv.captureUiSnapshot();
                lastAndroidSnapshot = snap;
                if (!lastAndroidFingerprint) {
                  lastAndroidFingerprint = snap.fingerprint;
                }
                if (action === 'screenshot') {
                  const shot = await aDrv.captureScreenshot({ maxWidth: 640, quality: 80 });
                  pendingScreenshots = [
                    {
                      base64: shot.base64,
                      label: `Android (${snap.packageName}, ${shot.width}x${shot.height})`,
                    },
                  ];
                  pendingScreenshotDetail = 'high';
                  pendingScreenshotNote =
                    'Actueel Android telefoonscherm. Tik op basis van element_id of coördinaten (x, y).';
                  pendingTileCount = 1;
                  isScreenshotStep = true;
                  stepTileCount = 1;
                  stepSummary = `Android screenshot (${snap.packageName})`;
                  toolOutput = `Android screenshot (${snap.packageName}, ${shot.width}x${shot.height}) vastgelegd en bijgevoegd.`;
                } else {
                  if (
                    isAndroidScreenVisualOnly(snap) &&
                    !autoScreenshotFingerprints.has(`android:${snap.fingerprint}`)
                  ) {
                    autoScreenshotFingerprints.add(`android:${snap.fingerprint}`);
                    try {
                      const shot = await aDrv.captureScreenshot({ maxWidth: 640, quality: 75 });
                      pendingScreenshots = [
                        { base64: shot.base64, label: `Android visueel scherm (${snap.packageName})` },
                      ];
                      pendingScreenshotDetail = 'high';
                      pendingScreenshotNote =
                        'Android-scherm bevat weinig/geen toegankelijkheidstekst of toont een WebView. Gebruik de screenshot om knoppen/opties te lezen.';
                      pendingTileCount = 1;
                    } catch {
                      // ignore screenshot failure
                    }
                  }
                  stepSummary = `Android UI geïnspecteerd (${snap.packageName})`;
                  toolOutput = `Android scherm vernieuwd (${snap.packageName}, ${snap.elements.length} elementen).`;
                }
              }
            }
          } else if (name === 'android_actions') {
            if (!this.android) {
              stepOk = false;
              stepSummary = 'Gedeelde Android telefoon niet beschikbaar';
              toolOutput = 'FOUT: Gedeelde Android telefoon is niet geconfigureerd.';
            } else {
              this.android.touchLease?.(agentId);
              const actions = Array.isArray(args.actions)
                ? (args.actions as Array<Record<string, unknown>>)
                : [];
              const note = typeof args.note === 'string' ? args.note : '';
              this.setRunStatus(
                opts.ctrl,
                'running',
                note || `${actions.length} telefoon-actie(s) uitvoeren…`
              );
              const aDrv = await ensureAndroidDriver(note || `${actions.length} telefoon-acties`);
              lastAndroidDriver = aDrv;
              let curSnap: AndroidUiSnapshot | null = lastAndroidSnapshot;
              const results: string[] = [];
              let batchHadError = false;
              let mutatesScreen = false;

              for (const act of actions) {
                if (opts.ctrl.stopRequested || opts.ctrl.pauseRequested) break;
                this.android.touchLease?.(agentId);
                const actType = String(act.type ?? '');
                try {
                  if (actType === 'tap') {
                    mutatesScreen = true;
                    if (typeof act.element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      let el = curSnap.elements.find((e) => e.id === act.element_id);
                      if (!el) {
                        curSnap = await aDrv.captureUiSnapshot();
                        el = curSnap.elements.find((e) => e.id === act.element_id);
                      }
                      if (!el) {
                        throw new Error(`Android element [${act.element_id}] niet gevonden.`);
                      }
                      await aDrv.tap(el.bounds.cx, el.bounds.cy, opts.profile.speedMode);
                      if (el.label) {
                        recordSessionAnswer(curSnap.textBlocks[0] || curSnap.packageName, el.label);
                      }
                      results.push(`tap([${el.id}] "${el.label || el.resourceId || 'node'}")`);
                    } else if (typeof act.x === 'number' && typeof act.y === 'number') {
                      await aDrv.tap(act.x, act.y, opts.profile.speedMode);
                      results.push(`tap(${Math.round(act.x)}, ${Math.round(act.y)})`);
                    } else {
                      throw new Error('tap vereist element_id of (x, y).');
                    }
                  } else if (actType === 'double_tap') {
                    mutatesScreen = true;
                    let tx = typeof act.x === 'number' ? act.x : undefined;
                    let ty = typeof act.y === 'number' ? act.y : undefined;
                    let label = '';
                    if (typeof act.element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      let el = curSnap.elements.find((e) => e.id === act.element_id);
                      if (!el) {
                        curSnap = await aDrv.captureUiSnapshot();
                        el = curSnap.elements.find((e) => e.id === act.element_id);
                      }
                      if (!el) throw new Error(`Android element [${act.element_id}] niet gevonden.`);
                      tx = el.bounds.cx;
                      ty = el.bounds.cy;
                      label = el.label || el.resourceId || '';
                    }
                    if (tx === undefined || ty === undefined) {
                      throw new Error('double_tap vereist element_id of (x, y).');
                    }
                    if (aDrv.doubleTap) {
                      await aDrv.doubleTap(tx, ty);
                    } else {
                      await aDrv.tap(tx, ty, opts.profile.speedMode);
                      await sleep(70);
                      await aDrv.tap(tx, ty, opts.profile.speedMode);
                    }
                    results.push(
                      label
                        ? `double_tap("${label}")`
                        : `double_tap(${Math.round(tx)}, ${Math.round(ty)})`
                    );
                  } else if (actType === 'tap_text') {
                    mutatesScreen = true;
                    const needle = String(act.text ?? '').trim();
                    if (!needle) throw new Error('tap_text vereist text.');
                    if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                    let found = findAndroidNodeByText(curSnap, needle);
                    if (!found) {
                      curSnap = await aDrv.captureUiSnapshot();
                      found = findAndroidNodeByText(curSnap, needle);
                    }
                    if (!found) {
                      throw new Error(`Geen Android-element gevonden met tekst "${needle}".`);
                    }
                    await aDrv.tap(found.bounds.cx, found.bounds.cy, opts.profile.speedMode);
                    if (found.label) {
                      recordSessionAnswer(curSnap.textBlocks[0] || curSnap.packageName, found.label);
                    }
                    results.push(`tap_text("${found.label || needle}")`);
                  } else if (actType === 'long_press') {
                    mutatesScreen = true;
                    let tx = typeof act.x === 'number' ? act.x : undefined;
                    let ty = typeof act.y === 'number' ? act.y : undefined;
                    if (typeof act.element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      const el = curSnap.elements.find((e) => e.id === act.element_id);
                      if (!el) throw new Error(`Android element [${act.element_id}] niet gevonden.`);
                      tx = el.bounds.cx;
                      ty = el.bounds.cy;
                    }
                    if (tx === undefined || ty === undefined) {
                      throw new Error('long_press vereist element_id of (x, y).');
                    }
                    await aDrv.longPress(tx, ty, typeof act.ms === 'number' ? act.ms : 700);
                    results.push(`long_press(${Math.round(tx)}, ${Math.round(ty)})`);
                  } else if (actType === 'type') {
                    mutatesScreen = true;
                    const text = String(act.text ?? '');
                    let focusedLabel = 'Invoer';
                    let isPw = false;
                    if (typeof act.element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      let el = curSnap.elements.find((e) => e.id === act.element_id);
                      if (!el) {
                        curSnap = await aDrv.captureUiSnapshot();
                        el = curSnap.elements.find((e) => e.id === act.element_id);
                      }
                      if (!el) throw new Error(`Android element [${act.element_id}] niet gevonden.`);
                      focusedLabel = el.label || el.resourceId || focusedLabel;
                      isPw = Boolean(el.isPassword);
                      await aDrv.tap(el.bounds.cx, el.bounds.cy, opts.profile.speedMode);
                      await sleep(160);
                    } else if (typeof act.x === 'number' && typeof act.y === 'number') {
                      await aDrv.tap(act.x, act.y, opts.profile.speedMode);
                      await sleep(160);
                    }
                    await aDrv.typeText(text, {
                      clear: act.clear === true,
                      pressEnter: act.press_enter === true,
                      hideKeyboard: act.hide_keyboard === true,
                    });
                    if (text && !isPw) {
                      recordSessionAnswer(curSnap?.textBlocks[0] || focusedLabel, text);
                    }
                    results.push(`type("${isPw ? '••••••' : text.slice(0, 40)}")`);
                  } else if (actType === 'hide_keyboard') {
                    mutatesScreen = true;
                    if (aDrv.hideKeyboard) {
                      await aDrv.hideKeyboard();
                    } else {
                      await aDrv.pressKey('ESCAPE');
                    }
                    results.push('hide_keyboard');
                  } else if (actType === 'swipe') {
                    mutatesScreen = true;
                    if (
                      typeof act.x === 'number' &&
                      typeof act.y === 'number' &&
                      typeof act.x2 === 'number' &&
                      typeof act.y2 === 'number'
                    ) {
                      await aDrv.swipe(
                        act.x,
                        act.y,
                        act.x2,
                        act.y2,
                        typeof act.ms === 'number' ? act.ms : 320
                      );
                      results.push(
                        `swipe(${Math.round(act.x)},${Math.round(act.y)}->${Math.round(act.x2)},${Math.round(act.y2)})`
                      );
                    } else {
                      const dir =
                        act.direction === 'up' ||
                        act.direction === 'left' ||
                        act.direction === 'right'
                          ? act.direction
                          : 'down';
                      const dist =
                        typeof act.distance === 'number' ? act.distance : undefined;
                      await aDrv.scroll(dir, dist, typeof act.ms === 'number' ? act.ms : undefined);
                      results.push(`scroll(${dir})`);
                    }
                  } else if (actType === 'drag') {
                    mutatesScreen = true;
                    let sx = typeof act.x === 'number' ? act.x : undefined;
                    let sy = typeof act.y === 'number' ? act.y : undefined;
                    let ex = typeof act.x2 === 'number' ? act.x2 : undefined;
                    let ey = typeof act.y2 === 'number' ? act.y2 : undefined;
                    if (typeof act.element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      const src = curSnap.elements.find((e) => e.id === act.element_id);
                      if (!src) throw new Error(`Bron-element [${act.element_id}] niet gevonden.`);
                      sx = src.bounds.cx;
                      sy = src.bounds.cy;
                    }
                    if (typeof act.to_element_id === 'number') {
                      if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                      const dst = curSnap.elements.find((e) => e.id === act.to_element_id);
                      if (!dst) throw new Error(`Doel-element [${act.to_element_id}] niet gevonden.`);
                      ex = dst.bounds.cx;
                      ey = dst.bounds.cy;
                    }
                    if (
                      sx === undefined ||
                      sy === undefined ||
                      ex === undefined ||
                      ey === undefined
                    ) {
                      throw new Error('drag vereist (element_id/x,y) en (to_element_id/x2,y2).');
                    }
                    const dur = typeof act.ms === 'number' ? act.ms : 600;
                    if (aDrv.drag) {
                      await aDrv.drag(sx, sy, ex, ey, dur);
                    } else {
                      await aDrv.swipe(sx, sy, ex, ey, dur);
                    }
                    results.push(`drag(${Math.round(sx)},${Math.round(sy)}->${Math.round(ex)},${Math.round(ey)})`);
                  } else if (actType === 'scroll_to_text') {
                    mutatesScreen = true;
                    const needle = String(act.text ?? '').trim();
                    if (!needle) throw new Error('scroll_to_text vereist text.');
                    const dir =
                      act.direction === 'up' ||
                      act.direction === 'left' ||
                      act.direction === 'right'
                        ? act.direction
                        : 'down';
                    const maxScrolls = Math.min(
                      20,
                      Math.max(1, Number(act.max_scrolls ?? 8) || 8)
                    );
                    const dist = typeof act.distance === 'number' ? act.distance : 0.6;
                    if (!curSnap) curSnap = await aDrv.captureUiSnapshot();
                    let found = findAndroidNodeByText(curSnap, needle);
                    let scrollsUsed = 0;
                    const hasTextInBlocks = (snap: AndroidUiSnapshot) =>
                      snap.textBlocks.some((tb) =>
                        tb.toLowerCase().includes(needle.toLowerCase())
                      );
                    while (
                      !found &&
                      !hasTextInBlocks(curSnap) &&
                      scrollsUsed < maxScrolls &&
                      !opts.ctrl.stopRequested &&
                      !opts.ctrl.pauseRequested
                    ) {
                      await aDrv.scroll(dir, dist);
                      await sleep(240);
                      curSnap = await aDrv.captureUiSnapshot();
                      this.android.touchLease?.(agentId);
                      scrollsUsed++;
                      found = findAndroidNodeByText(curSnap, needle);
                    }
                    if (!found && !hasTextInBlocks(curSnap)) {
                      throw new Error(`Tekst "${needle}" niet gevonden na ${scrollsUsed} scrolls.`);
                    }
                    if (act.tap === true && found) {
                      await aDrv.tap(found.bounds.cx, found.bounds.cy, opts.profile.speedMode);
                      if (found.label) {
                        recordSessionAnswer(
                          curSnap.textBlocks[0] || curSnap.packageName,
                          found.label
                        );
                      }
                      results.push(
                        `scroll_to_text("${found.label || needle}", scrolls=${scrollsUsed}, tapped)`
                      );
                    } else {
                      results.push(
                        found
                          ? `scroll_to_text("${needle}" -> [${found.id}], scrolls=${scrollsUsed})`
                          : `scroll_to_text("${needle}", scrolls=${scrollsUsed})`
                      );
                    }
                  } else if (actType === 'press_key') {
                    mutatesScreen = true;
                    const key = String(act.key ?? 'back');
                    await aDrv.pressKey(key);
                    results.push(`press_key(${key})`);
                  } else if (actType === 'set_clipboard') {
                    const clipText = String(act.text ?? '');
                    if (!aDrv.setClipboard) {
                      throw new Error('Klembord instellen wordt niet ondersteund door deze driver.');
                    }
                    await aDrv.setClipboard(clipText);
                    results.push(`set_clipboard(${clipText.length} tekens)`);
                  } else if (actType === 'open_app') {
                    mutatesScreen = true;
                    const appName = String(act.app ?? act.text ?? '').trim();
                    if (!appName) throw new Error('open_app vereist app.');
                    const opened = await aDrv.openApp(appName);
                    await sleep(600);
                    results.push(
                      opened.openedPlayStore
                        ? `open_app(${opened.packageName} -> niet geïnstalleerd, Play Store geopend)`
                        : `open_app(${opened.packageName})`
                    );
                  } else if (actType === 'close_app') {
                    mutatesScreen = true;
                    const appName = String(act.app ?? act.text ?? '').trim();
                    if (!appName) throw new Error('close_app vereist app.');
                    if (!aDrv.closeApp) {
                      throw new Error('close_app wordt niet ondersteund door deze driver.');
                    }
                    const closedPkg = await aDrv.closeApp(appName);
                    await sleep(300);
                    results.push(`close_app(${closedPkg})`);
                  } else if (actType === 'open_play_store') {
                    mutatesScreen = true;
                    const query =
                      typeof act.app === 'string'
                        ? act.app
                        : typeof act.text === 'string'
                          ? act.text
                          : undefined;
                    await aDrv.openPlayStore(query);
                    await sleep(650);
                    results.push(`open_play_store(${query ?? 'home'})`);
                  } else if (actType === 'open_url') {
                    mutatesScreen = true;
                    const targetUrl = String(act.url ?? act.text ?? 'about:blank');
                    await aDrv.openUrl(targetUrl);
                    await sleep(500);
                    results.push(`open_url(${targetUrl})`);
                  } else if (actType === 'open_settings') {
                    mutatesScreen = true;
                    const sec =
                      typeof act.section === 'string'
                        ? act.section
                        : typeof act.text === 'string'
                          ? act.text
                          : undefined;
                    if (!aDrv.openSettings) {
                      const opened = await aDrv.openApp('com.android.settings');
                      results.push(`open_settings(${opened.packageName})`);
                    } else {
                      const intent = await aDrv.openSettings(sec);
                      await sleep(500);
                      results.push(`open_settings(${intent})`);
                    }
                  } else if (actType === 'grant_permissions') {
                    const targetApp = String(
                      act.app ?? act.text ?? curSnap?.packageName ?? ''
                    ).trim();
                    if (!targetApp) throw new Error('grant_permissions vereist app.');
                    if (!aDrv.grantPermissions) {
                      throw new Error('grant_permissions wordt niet ondersteund door deze driver.');
                    }
                    const perms = Array.isArray(act.permissions)
                      ? act.permissions.map(String)
                      : undefined;
                    const res = await aDrv.grantPermissions(targetApp, perms);
                    results.push(`grant_permissions(${res.packageName}: ${res.granted.length})`);
                  } else if (actType === 'open_notifications') {
                    mutatesScreen = true;
                    if (aDrv.setNotificationShade) {
                      await aDrv.setNotificationShade(true);
                    }
                    await sleep(300);
                    results.push('open_notifications');
                  } else if (actType === 'close_notifications') {
                    mutatesScreen = true;
                    if (aDrv.setNotificationShade) {
                      await aDrv.setNotificationShade(false);
                    } else {
                      await aDrv.pressKey('BACK');
                    }
                    await sleep(200);
                    results.push('close_notifications');
                  } else if (actType === 'set_orientation') {
                    mutatesScreen = true;
                    const mode =
                      act.orientation === 'landscape' || act.orientation === 'auto'
                        ? act.orientation
                        : 'portrait';
                    if (aDrv.setOrientation) {
                      await aDrv.setOrientation(mode);
                    }
                    await sleep(400);
                    results.push(`set_orientation(${mode})`);
                  } else if (actType === 'wait') {
                    const ms = Math.min(60_000, Math.max(100, Number(act.ms ?? 1000)));
                    await sleep(ms);
                    results.push(`wait(${ms}ms)`);
                  } else {
                    throw new Error(`Onbekende android actie: ${actType}`);
                  }
                } catch (actErr) {
                  batchHadError = true;
                  results.push(
                    `FOUT(${actType}): ${actErr instanceof Error ? actErr.message : String(actErr)}`
                  );
                }
              }

              if (mutatesScreen) {
                await sleep(320);
              }
              const freshSnap = await aDrv.captureUiSnapshot();
              lastAndroidSnapshot = freshSnap;
              if (
                isAndroidScreenVisualOnly(freshSnap) &&
                !autoScreenshotFingerprints.has(`android:${freshSnap.fingerprint}`)
              ) {
                autoScreenshotFingerprints.add(`android:${freshSnap.fingerprint}`);
                try {
                  const shot = await aDrv.captureScreenshot({ maxWidth: 640, quality: 75 });
                  pendingScreenshots = [
                    {
                      base64: shot.base64,
                      label: `Android visueel scherm (${freshSnap.packageName})`,
                    },
                  ];
                  pendingScreenshotDetail = 'high';
                  pendingScreenshotNote =
                    'Android-scherm bevat weinig/geen toegankelijkheidstekst of toont een WebView. Bekijk deze screenshot om te zien wat er op het scherm staat.';
                  pendingTileCount = 1;
                } catch {
                  // ignore screenshot error
                }
              }

              if (batchHadError) stepOk = false;
              stepSummary = note || `${results.length} telefoon-actie(s): ${freshSnap.packageName}`;
              toolOutput = `Android acties (${freshSnap.packageName}): ${results.join('; ')}.`;
            }
          } else if (name === 'android_fill_credential') {
            if (!this.android) {
              stepOk = false;
              stepSummary = 'Gedeelde Android telefoon niet beschikbaar';
              toolOutput = 'FOUT: Gedeelde Android telefoon is niet geconfigureerd.';
            } else {
              this.android.touchLease?.(agentId);
              const vaultId = String(args.vault_id ?? '');
              const secret = this.vaultStore.getSecretForInjection(vaultId, agentId);
              this.setRunStatus(opts.ctrl, 'running', `Android inloggen met Vault (${secret.title})`);
              const aDrv = await ensureAndroidDriver(`Android Vault login (${secret.title})`);
              lastAndroidDriver = aDrv;
              const preSnap = lastAndroidSnapshot ?? (await aDrv.captureUiSnapshot());
              if (preSnap.packageName && preSnap.packageName !== 'unknown') {
                triedVaultUrls.add(`android://${preSnap.packageName}`);
              }
              const res = await aDrv.fillCredentialLocally({
                usernameElementId:
                  typeof args.username_element_id === 'number'
                    ? args.username_element_id
                    : undefined,
                passwordElementId:
                  typeof args.password_element_id === 'number'
                    ? args.password_element_id
                    : undefined,
                submitElementId:
                  typeof args.submit_element_id === 'number' ? args.submit_element_id : undefined,
                username: secret.username,
                password: secret.password,
                snapshot: preSnap,
              });
              await sleep(res.submitted ? 800 : 300);
              const afterSnap = await aDrv.captureUiSnapshot();
              lastAndroidSnapshot = afterSnap;
              stepSummary = `Android Vault login ingevuld (${secret.title})`;
              toolOutput = `Lokaal ingevuld via Password Vault (${secret.title}) op Android: username=${res.filledUsername}, password=${res.filledPassword}, submitted=${res.submitted}.`;
            }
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

            const refreshStateAfterHelp = async () => {
              if (usedAndroidInRun && lastAndroidDriver) {
                const aSnap = await lastAndroidDriver.captureUiSnapshot().catch(() => null);
                if (aSnap) {
                  lastAndroidSnapshot = aSnap;
                  lastAndroidFingerprint = aSnap.fingerprint;
                }
              } else {
                driver = this.browser.getCdpDriver(agentId);
                const snap = await driver.captureSnapshot();
                prevSnapshot = snap;
                lastFingerprint = snap.fingerprint;
                lastUrl = snap.url;
                lastDiffResult = null;
              }
            };

            if (blockerType === 'captcha' || blockerType === '2fa' || blockerType === 'payment') {
              stepSummary = `Wacht op gebruiker: ${reason}`;
              const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                reason,
                blockerType,
              });
              stuckAttempts = 0;
              await refreshStateAfterHelp();
              if (note) {
                hasUserCorrection = true;
                lastStatusNote = `[Gebruiker hervat: ${note}]`;
              }
              toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
            } else if (blockerType === 'login') {
              const isAndroidCtx = Boolean(usedAndroidInRun && lastAndroidSnapshot);
              let host: string | undefined;
              let pageTitle: string | undefined;
              let urlKey = '';
              if (isAndroidCtx && lastAndroidSnapshot) {
                host =
                  lastAndroidSnapshot.packageName && lastAndroidSnapshot.packageName !== 'unknown'
                    ? lastAndroidSnapshot.packageName
                    : undefined;
                pageTitle = lastAndroidSnapshot.textBlocks[0] || host;
                urlKey = host ? `android://${host}` : '';
              } else {
                try {
                  if (prevSnapshot?.url && prevSnapshot.url !== 'about:blank') {
                    host = new URL(prevSnapshot.url).hostname;
                  }
                } catch {
                  host = undefined;
                }
                pageTitle = prevSnapshot?.title;
                urlKey = prevSnapshot?.url ?? '';
              }
              const vaultUnlocked = this.vaultStore.getStatus().unlocked;
              const { matched } = vaultUnlocked
                ? this.vaultStore.matchCredentialsForPage(agentId, host, pageTitle)
                : { matched: [] };

              if (vaultUnlocked && matched.length > 0 && !triedVaultUrls.has(urlKey)) {
                stepOk = false;
                escalateNextTurn = true;
                stepSummary = 'Vault login eerst zelf proberen';
                const suggestedTool = isAndroidCtx
                  ? `android_fill_credential(vault_id="${matched[0].id}")`
                  : `fill_credential(vault_id="${matched[0].id}")`;
                toolOutput = `Hulp-verzoek geweigerd: er is al een passend Vault-account beschikbaar (vault_id="${matched[0].id}", gebruiker="${matched[0].username}"). Roep eerst zelf ${suggestedTool} aan!`;
              } else {
                stepSummary = `Wacht op gebruiker: ${reason}`;
                const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                  reason,
                  blockerType,
                });
                stuckAttempts = 0;
                await refreshStateAfterHelp();
                if (note) {
                  hasUserCorrection = true;
                  lastStatusNote = `[Gebruiker hervat: ${note}]`;
                }
                toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
              }
            } else if (stuckAttempts < 5) {
              stuckAttempts++;
              stepOk = false;
              escalateNextTurn = true;
              forceFullTextNext = true;
              stepSummary = `Zelf oplossen (poging ${stuckAttempts}/5)`;
              if (!pendingScreenshots) {
                try {
                  if (usedAndroidInRun && lastAndroidDriver) {
                    const shot = await lastAndroidDriver.captureScreenshot({
                      maxWidth: 640,
                      quality: 75,
                    });
                    pendingScreenshots = [
                      {
                        base64: shot.base64,
                        label: `Android autonome herstelpoging ${stuckAttempts}/5`,
                      },
                    ];
                    pendingScreenshotDetail = 'high';
                    pendingScreenshotNote = `Autonome Android herstelpoging ${stuckAttempts}/5: bekijk het scherm en probeer het zelf op te lossen met tap(x, y), tap_text of swipe.`;
                    pendingTileCount = 1;
                  } else {
                    await captureTiledVision({
                      detail: 'high',
                      withSom: true,
                      maxTiles: 3,
                      note: `Autonome herstelpoging ${stuckAttempts}/5: bekijk de genummerde SoM-elementen op de screenshot en los het zelf op zonder de gebruiker te storen.`,
                    });
                  }
                } catch {
                  // ignore screenshot error
                }
              }
              toolOutput =
                usedAndroidInRun && lastAndroidSnapshot
                  ? `Hulp-verzoek geweigerd (poging ${stuckAttempts}/5): los dit ZELF op de gedeelde Android telefoon op. Bekijk de bijgevoegde screenshot, gebruik android_actions (tap, tap_text, swipe, press_key back) of vraag eerst na 5 eigen pogingen om hulp.`
                  : `Hulp-verzoek geweigerd (poging ${stuckAttempts}/5): val de gebruiker nog niet lastig en los dit ZELF op. Gebruik je persona/info.md voor keuzes, bekijk de bijgevoegde SoM-screenshot om de juiste knop of kaart te kiezen, sluit popups/overlays (Escape of sluit-/accepteerknop), scroll omlaag/omhoog of probeer click_text / click_coords. Pas na 5 eigen pogingen mag je om hulp vragen.`;
            } else {
              stepSummary = `Wacht op gebruiker: ${reason}`;
              const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                reason,
                blockerType,
              });
              stuckAttempts = 0;
              await refreshStateAfterHelp();
              if (note) {
                hasUserCorrection = true;
                lastStatusNote = `[Gebruiker hervat: ${note}]`;
              }
              toolOutput = `[Gebruiker hervat${note ? `: ${note}` : ''}]`;
            }
          } else if (name === 'finish_task') {
            const activeAndroidSurvey = Boolean(
              usedAndroidInRun && isAndroidScreenActiveSurvey(lastAndroidSnapshot)
            );
            if (
              !allowEarlyStop &&
              (activeAndroidSurvey || isPageActiveSurveyQuestion(prevSnapshot)) &&
              prematureFinishRejects < 2
            ) {
              prematureFinishRejects++;
              stepOk = false;
              escalateNextTurn = true;
              stepSummary = 'Enquête loopt nog — ga door';
              toolOutput = activeAndroidSurvey
                ? 'STOPPEN GEWEIGERD: het huidige Android-scherm toont nog een actieve enquête of Volgende-knop zonder afrondingsmelding. Ga direct verder met android_actions totdat de gehele enquête volledig is afgerond!'
                : 'STOPPEN GEWEIGERD: de huidige pagina bevat nog actieve enquêtevragen en/of een Volgende-knop zonder afrondings- of bedankmelding. Je mag NIET halverwege een enquête stoppen (tenzij de gebruiker dat vroeg). Ga direct verder met batch_actions totdat de gehele enquête volledig is afgerond!';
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
              if (usedAndroidInRun) {
                this.android?.releaseLease(agentId);
                usedAndroidInRun = false;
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
          thinkingUsed: turnUsedThinking || undefined,
          tileCount: stepTileCount > 0 ? stepTileCount : undefined,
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

      epochTurns.push({
        obsUserMsg: obsUserMsgForTurn,
        assistantMsg: assistantTurnMsg,
        toolMsgs: toolResponseMsgs,
        summary: turnSummaries.join(' | '),
      });

      if (epochTurns.length >= EPOCH_MAX_TURNS) {
        for (const t of epochTurns) {
          olderSummaryLines.push(t.summary);
        }
        if (olderSummaryLines.length > 40) {
          olderSummaryLines.splice(0, olderSummaryLines.length - 40);
        }
        epochTurns.length = 0;
        epochStaticSystem = this.buildStaticSystemPrefix(
          opts.profile,
          this.dataStore.getAgentInfoMarkdown(agentId),
          true,
          currentHostname
        );
        epochPreambleText = buildEpochPreamble();
        isEpochStart = true;
      }

      if (finishedByTool) {
        break;
      }

      // 5-attempt progressive recovery ladder on page-mutating turns
      if (mutatingTurn && !guardBlockedSubmit) {
        if (lastTurnUsedAndroid && lastAndroidSnapshot) {
          const curAndroidFp = lastAndroidSnapshot.fingerprint ?? '';
          const progressed = Boolean(
            turnAllOk && curAndroidFp !== '' && curAndroidFp !== lastAndroidFingerprint
          );

          if (progressed) {
            stuckAttempts = 0;
            prematureStopNudges = 0;
            blankPopupStopNudges = 0;
            prematureFinishRejects = 0;
            lastAndroidFingerprint = curAndroidFp;
          } else {
            stuckAttempts++;
            if (stuckAttempts === 1) {
              recoveryHint =
                '[HERSTELPOGING 1/5 (Android)] De vorige telefoon-actie veranderde het scherm niet of mislukte. Controleer element_id of probeer tap_text / swipe(direction="down").';
            } else if (stuckAttempts >= 2 && stuckAttempts <= 4) {
              escalateNextTurn = true;
              try {
                if (lastAndroidDriver) {
                  const shot = await lastAndroidDriver.captureScreenshot({
                    maxWidth: 640,
                    quality: 75,
                  });
                  pendingScreenshots = [
                    {
                      base64: shot.base64,
                      label: `Android herstelpoging ${stuckAttempts}/5`,
                    },
                  ];
                  pendingScreenshotDetail = 'high';
                  pendingScreenshotNote =
                    stuckAttempts === 2
                      ? 'HERSTELPOGING 2/5 (Android): bekijk de screenshot en tik exact op de juiste knop of coördinaten.'
                      : stuckAttempts === 3
                        ? 'HERSTELPOGING 3/5 (Android): verander van strategie! Sluit popups/overlays (press_key back), scroll omlaag of probeer tap_text.'
                        : 'HERSTELPOGING 4/5 (Android, laatste poging voor overleg): tik direct met tap(x, y) op het visuele doel of open de juiste app opnieuw.';
                  pendingTileCount = 1;
                }
              } catch {
                // ignore screenshot error
              }
            } else if (stuckAttempts >= 5) {
              const note = await this.pauseForUserHelp(opts.ctrl, opts.chat, opts.assistantMsg, {
                blockerType: 'loop',
                reason:
                  'De agent heeft 5 pogingen gedaan op de gedeelde Android telefoon maar komt op dit scherm niet verder. Kijk even mee in het Telefoon-tabblad en klik op Hervat.',
              });
              stuckAttempts = 0;
              if (note) {
                hasUserCorrection = true;
                olderSummaryLines.push(`Gebruiker hint na 5 Android pogingen: ${note}`);
              }
              if (lastAndroidDriver) {
                const aSnap = await lastAndroidDriver.captureUiSnapshot().catch(() => null);
                if (aSnap) {
                  lastAndroidSnapshot = aSnap;
                  lastAndroidFingerprint = aSnap.fingerprint;
                }
              }
              lastStatusNote = note ? `[Gebruiker hint: ${note}]` : '';
            }
          }
        } else {
          const currentFp = prevSnapshot?.fingerprint ?? '';
          const currentPageUrl = prevSnapshot?.url ?? '';
          const urlChanged = Boolean(currentPageUrl && currentPageUrl !== lastUrl);
          const progressed =
            urlChanged || (turnAllOk && currentFp !== '' && currentFp !== lastFingerprint);

          if (progressed) {
            stuckAttempts = 0;
            prematureStopNudges = 0;
            blankPopupStopNudges = 0;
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
                await captureTiledVision({
                  detail: 'high',
                  withSom: true,
                  maxTiles: 3,
                  note: 'HERSTELPOGING 2/5: bekijk de genummerde vakjes op de SoM-screenshot en klik exact op het juiste element of sluit een zichtbare popup/cookiebanner.',
                });
              } catch {
                // ignore screenshot error
              }
            } else if (stuckAttempts === 3) {
              escalateNextTurn = true;
              forceFullTextNext = true;
              try {
                await captureTiledVision({
                  detail: 'high',
                  withSom: true,
                  maxTiles: 3,
                  note: 'HERSTELPOGING 3/5: verander van strategie! Sluit popups/overlays (press_key Escape of klik sluiten/accepteren), scroll omlaag/omhoog om gemiste velden te zien, of gebruik click_text met de exacte zichtbare tekst.',
                });
              } catch {
                // ignore screenshot error
              }
            } else if (stuckAttempts === 4) {
              escalateNextTurn = true;
              try {
                await captureTiledVision({
                  detail: 'high',
                  withSom: true,
                  maxTiles: 3,
                  note: 'HERSTELPOGING 4/5 (laatste poging voor overleg): probeer click_coords(x, y) direct op het visuele doel op de screenshot, druk Enter/Tab, check tab_manage(action="list") op nieuw geopende tabs of scroll langs verplichte velden.',
                });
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
                hasUserCorrection = true;
                olderSummaryLines.push(`Gebruiker hint na 5 pogingen: ${note}`);
              }
              driver = this.browser.getCdpDriver(agentId);
              const snap = await driver.captureSnapshot();
              prevSnapshot = snap;
              lastFingerprint = snap.fingerprint;
              lastUrl = snap.url;
              lastDiffResult = null;
              lastStatusNote = note ? `[Gebruiker hint: ${note}]` : '';
            }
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

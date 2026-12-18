import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentOrchestrator,
  computeAntiSpeederDelayMs,
  detectLocalFastPathAction,
  findUnaddressedPageWork,
  getSurveyPathKey,
  isTransientLoadingSnapshot,
  shouldEnableDeepSeekThinking,
  type BrowserBackend,
  type CdpDriverLike,
} from '../src/main/agent/AgentOrchestrator';
import type { AndroidDriver } from '../src/main/android/AndroidDriver';
import type { AndroidUiSnapshot } from '../src/main/android/AndroidUiDistiller';
import { SharedAndroidManager } from '../src/main/android/SharedAndroidManager';
import type { DomSnapshot } from '../src/main/browser/DomDistiller';
import {
  isDeepSeekEndpoint,
  modelSupportsVision,
  resolveEffectiveModelForRequest,
} from '../src/main/llm/OpenAIClient';
import { DataStore } from '../src/main/storage/DataStore';
import { SecretBox } from '../src/main/storage/SecretBox';
import { VaultStore } from '../src/main/storage/VaultStore';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-orch-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

async function startMockOpenAIServer(
  handler: (body: Record<string, unknown>, callIndex: number) => Record<string, unknown>
): Promise<{ url: string; capturedPayloads: Array<Record<string, unknown>> }> {
  const capturedPayloads: Array<Record<string, unknown>> = [];
  let idx = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      capturedPayloads.push(body);
      const reply = handler(body, idx++);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}/v1`, capturedPayloads };
}

function makeMockBrowser(): {
  backend: BrowserBackend;
  injectedSecrets: Array<{ username: string; password: string }>;
  fillCredentialCalls: Array<Record<string, unknown>>;
  clickTextLogs: string[];
  batchLogs: string[];
  setPage: (url: string, stepIndex: number) => void;
} {
  let currentUrl = 'https://survey.local/login';
  let pageStep = 0;
  const injectedSecrets: Array<{ username: string; password: string }> = [];
  const fillCredentialCalls: Array<Record<string, unknown>> = [];
  const clickTextLogs: string[] = [];
  const batchLogs: string[] = [];

  const driver: CdpDriverLike = {
    async captureSnapshot(): Promise<DomSnapshot> {
      return {
        url: currentUrl,
        title: `Survey Step ${pageStep}`,
        viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
        headings: [`Stap ${pageStep}`],
        alerts: [],
        textBlocks: [`Vraagblok stap ${pageStep}`],
        matrixGroups: [],
        elements: [
          { id: 1, tag: 'input', type: 'text', label: 'Gebruikersnaam', rect: { x: 50, y: 50, w: 200, h: 30 } },
          { id: 2, tag: 'input', type: 'password', label: 'Wachtwoord', rect: { x: 50, y: 100, w: 200, h: 30 } },
          { id: 3, tag: 'button', label: 'Volgende', rect: { x: 50, y: 150, w: 120, h: 34 } },
        ],
        blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
        hasLoginForm: currentUrl.includes('login') || currentUrl.includes('signin'),
        fingerprint: `fp-${currentUrl}-${pageStep}`,
        capturedAt: Date.now(),
      };
    },
    async clickElement(id) {
      batchLogs.push(`click:${id}`);
      pageStep++;
    },
    async clickByText(text) {
      clickTextLogs.push(text);
      return text;
    },
    async typeElement(id, text) {
      batchLogs.push(`type:${id}:${text}`);
    },
    async selectOption(id, opt) {
      batchLogs.push(`select:${id}:${opt}`);
      return opt;
    },
    async setChecked(id, desired) {
      batchLogs.push(`check:${id}:${desired}`);
    },
    async setSliderValue(id, val) {
      batchLogs.push(`slider:${id}:${val}`);
    },
    async dragAndDrop(fromId) {
      batchLogs.push(`drag:${fromId}`);
    },
    async hoverElement() {},
    async pressKey() {},
    async scroll() {},
    async fillCredentialLocally(opts) {
      fillCredentialCalls.push({
        usernameElementId: opts.usernameElementId,
        passwordElementId: opts.passwordElementId,
        submitElementId: opts.submitElementId,
      });
      injectedSecrets.push({ username: opts.username, password: opts.password });
      currentUrl = 'https://survey.local/questions';
      pageStep = 1;
      return { filledUsername: true, filledPassword: true, submitted: true };
    },
    async captureScreenshot() {
      return Buffer.from('fakejpeg').toString('base64');
    },
    async hideCursorOverlay() {},
  };

  const backend: BrowserBackend = {
    ensureSession() {},
    getCurrentUrl: () => currentUrl,
    listTabs: () => [{ id: 'tab-1', title: 'Survey', url: currentUrl, loading: false, canGoBack: false, canGoForward: false }],
    openTab: async (_a, url) => {
      if (url) currentUrl = url;
      return { tabs: backend.listTabs('a'), activeTabId: 'tab-1' };
    },
    switchTab: () => ({ tabs: backend.listTabs('a'), activeTabId: 'tab-1' }),
    closeTab: () => ({ tabs: backend.listTabs('a'), activeTabId: 'tab-1' }),
    navigate: async (_a, url) => {
      currentUrl = url;
      pageStep++;
      return url;
    },
    waitForLoad: async () => {},
    hideAllCursors: async () => {},
    getCdpDriver: () => driver,
  };

  return {
    backend,
    injectedSecrets,
    fillCredentialCalls,
    clickTextLogs,
    batchLogs,
    setPage: (url, step) => {
      currentUrl = url;
      pageStep = step;
    },
  };
}

describe('AgentOrchestrator', () => {
  it('executes zero-leak vault login, batch_actions, save_persona_fact, context pruning, and dual-model escalation', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const vaultPassword = 'UltraSecretVaultPassword!987';
    const cred = vaultStore.saveCredential({
      title: 'Survey Portal',
      domains: ['survey.local'],
      username: 'bram@survey.local',
      password: vaultPassword,
      scope: 'all',
      allowedAgentIds: [],
    });

    const mockBrowser = makeMockBrowser();
    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 400, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 200 } },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'tc_1',
                    type: 'function',
                    function: {
                      name: 'fill_credential',
                      arguments: JSON.stringify({
                        vault_id: cred.id,
                        username_element_id: 1,
                        password_element_id: 2,
                        submit_element_id: 3,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 450, completion_tokens: 55 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'tc_2',
                    type: 'function',
                    function: {
                      name: 'save_persona_fact',
                      arguments: JSON.stringify({
                        category: 'Huisdieren',
                        fact: 'Heeft een labrador genaamd Rocco',
                      }),
                    },
                  },
                  {
                    id: 'tc_3',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Vragen invullen en doorgaan',
                        actions: [
                          { type: 'type', element_id: 1, text: 'Rocco' },
                          { type: 'click', element_id: 3 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // Run enough turns (>6) to verify rolling context pruning
      if (idx >= 2 && idx <= 8) {
        return {
          model,
          usage: { prompt_tokens: 300, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `tc_step_${idx}`,
                    type: 'function',
                    function: {
                      name: idx === 5 ? 'inspect_page' : 'batch_actions',
                      arguments: JSON.stringify(
                        idx === 5
                          ? { mode: 'screenshot', detail: 'low' }
                          : { note: `Stap ${idx}`, actions: [{ type: 'click', element_id: 3 }] }
                      ),
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      return {
        model,
        usage: { prompt_tokens: 310, completion_tokens: 30 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'tc_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Survey succesvol ingevuld!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini', 'strong-vision'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Mock',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: true,
      strongProviderId: prov.id,
      strongModel: 'strong-vision',
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Log in en vul de survey in.',
      mode: 'browser',
    });

    // 1. Password injected locally, NEVER sent to LLM API
    expect(mockBrowser.injectedSecrets).toEqual([
      { username: 'bram@survey.local', password: vaultPassword },
    ]);
    expect(JSON.stringify(capturedPayloads[0])).toContain('[VAULT LOGIN BESCHIKBAAR');
    for (const reqPayload of capturedPayloads) {
      expect(JSON.stringify(reqPayload)).not.toContain(vaultPassword);
    }

    // 2. batch_actions executed
    expect(mockBrowser.batchLogs).toContain('type:1:Rocco');
    expect(mockBrowser.batchLogs).toContain('click:3');

    // 3. save_persona_fact persisted in info.md
    const updatedInfo = dataStore.getAgentInfoMarkdown(profile.id);
    expect(updatedInfo).toContain('Heeft een labrador genaamd Rocco');

    // 4. Rolling context pruning verified on later calls while current [PAGE] stays complete
    const getLastUserText = (payload: Record<string, unknown>) => {
      const msgs = payload.messages as Array<{ role: string; content: unknown }>;
      const last = msgs[msgs.length - 1];
      return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content || '');
    };
    const turn2LiveText = getLastUserText(capturedPayloads[2]);
    expect(turn2LiveText).toContain('[HUIDIGE PAGINA');
    expect(turn2LiveText).toContain('[PAGE]');
    expect(turn2LiveText).toContain('[3] button "Volgende"');

    const lastPayload = capturedPayloads[capturedPayloads.length - 1];
    const lastSerialized = JSON.stringify(lastPayload);
    const lastLiveText = getLastUserText(lastPayload);
    expect(lastSerialized).toContain('[EERDERE STAPPEN]');
    expect(lastSerialized).not.toContain('"id":"tc_1"');
    expect(lastLiveText).toContain('[HUIDIGE PAGINA');
    expect(lastLiveText).toContain('[3] button "Volgende"');

    // 5. Dual-model escalated to strong-vision when screenshot was attached (idx 6 after idx 5 inspect_page screenshot)
    expect(capturedPayloads[0].model).toBe('worker-mini');
    expect(capturedPayloads[6].model).toBe('strong-vision');

    // 6. Final summary recorded
    expect(doneEvents[0]).toBe('Survey succesvol ingevuld!');
  });

  it('prompts Vault dynamically after navigation, skips loop-pause on meta turns, and forwards click_text / auto-detected fill_credential', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const dynamicSecret = 'DynamicVaultSecret!456';
    const cred = vaultStore.saveCredential({
      title: 'Survey Portal',
      domains: ['survey.local'],
      username: 'bram@survey.local',
      password: dynamicSecret,
      scope: 'all',
      allowedAgentIds: [],
    });

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('about:blank', 0);

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'dyn_0',
                    type: 'function',
                    function: {
                      name: 'navigate',
                      arguments: JSON.stringify({ url: 'https://survey.local/signin' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 250, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'dyn_1',
                    type: 'function',
                    function: {
                      name: 'fill_credential',
                      arguments: JSON.stringify({ vault_id: cred.id }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // 5 consecutive non-mutating meta turns on static fingerprint -> must NOT trigger false loop pause
      if (idx >= 2 && idx <= 6) {
        const isFact = idx % 2 === 0;
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `dyn_meta_${idx}`,
                    type: 'function',
                    function: {
                      name: isFact ? 'save_persona_fact' : 'update_task_plan',
                      arguments: JSON.stringify(
                        isFact
                          ? { category: 'Werk', fact: `Logistiek coördinator stap ${idx}` }
                          : { goal: 'Survey afronden', steps: ['Inloggen', 'Vragen invullen'] }
                      ),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 7) {
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'dyn_click_text',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Klik op Volgende via tekst',
                        actions: [{ type: 'click_text', text: 'Volgende' }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 250, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'dyn_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Dynamische login en meta-stappen afgerond!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Dynamic',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: false,
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Ga naar het portaal en log in.',
      mode: 'browser',
    });

    // Dynamic Vault prompt surfaced on Turn 1 after navigating to /signin, without password leak
    expect(JSON.stringify(capturedPayloads[1])).toContain('[VAULT LOGIN BESCHIKBAAR');
    for (const reqPayload of capturedPayloads) {
      expect(JSON.stringify(reqPayload)).not.toContain(dynamicSecret);
    }

    // fill_credential called without explicit element IDs
    expect(mockBrowser.fillCredentialCalls).toHaveLength(1);
    expect(mockBrowser.fillCredentialCalls[0]).toEqual({
      usernameElementId: undefined,
      passwordElementId: undefined,
      submitElementId: undefined,
    });

    // click_text tool routed cleanly and meta turns did not trigger false loop pause
    expect(mockBrowser.clickTextLogs).toContain('Volgende');
    expect(doneEvents[0]).toBe('Dynamische login en meta-stappen afgerond!');
  });

  it('rejects soft request_user_help until 5 autonomous attempts fail and enforces Vault login before asking user', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const vaultSecret = 'NoInterruptPass!777';
    const cred = vaultStore.saveCredential({
      title: 'Survey Portal',
      domains: ['survey.local'],
      username: 'bram@survey.local',
      password: vaultSecret,
      scope: 'all',
      allowedAgentIds: [],
    });

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('https://survey.local/login', 0);

    const helpEvents: Array<{ blockerType?: string; reason: string }> = [];

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      // Turn 0: LLM asks user for login help even though Vault has matching unlocked cred -> MUST BE REJECTED!
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'try_login_help',
                    type: 'function',
                    function: {
                      name: 'request_user_help',
                      arguments: JSON.stringify({
                        blocker_type: 'login',
                        reason: 'Wil je even inloggen?',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // Turn 1: Now LLM uses Vault fill_credential itself
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'use_vault_self',
                    type: 'function',
                    function: {
                      name: 'fill_credential',
                      arguments: JSON.stringify({ vault_id: cred.id }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // Turns 2..7: LLM tries soft clarification request -> attempts 1..5 rejected, pauses once stuckAttempts === 5
      if (idx >= 2 && idx <= 7) {
        return {
          model,
          usage: { prompt_tokens: 250, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `soft_help_${idx}`,
                    type: 'function',
                    function: {
                      name: 'request_user_help',
                      arguments: JSON.stringify({
                        blocker_type: 'clarification',
                        reason: `Ik twijfel over keuze ${idx}`,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 260, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'soft_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Zelf opgelost na aanwijzing!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini', 'strong-vision'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Autonoom',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: true,
      strongProviderId: prov.id,
      strongModel: 'strong-vision',
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'help' && ev.helpRequest) {
          helpEvents.push(ev.helpRequest);
          setTimeout(() => {
            void orchestrator.resumeAgent(profile.id, 'Kies optie A');
          }, 15);
        }
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Log in en rond de taak af.',
      mode: 'browser',
    });

    // Vault login happened locally without bothering user
    expect(mockBrowser.injectedSecrets).toHaveLength(1);
    const turn1Str = JSON.stringify(capturedPayloads[1]);
    expect(turn1Str).toContain('Hulp-verzoek geweigerd: er is al een passend Vault-account beschikbaar');
    expect(turn1Str).not.toContain(vaultSecret);

    // Soft clarification was rejected for attempts 1..5 (escalating to strong-vision + SoM screenshot) and paused once stuckAttempts === 5
    expect(helpEvents).toHaveLength(1);
    expect(helpEvents[0].blockerType).toBe('clarification');
    expect(JSON.stringify(capturedPayloads[3])).toContain('Hulp-verzoek geweigerd (poging 1/5)');
    expect(JSON.stringify(capturedPayloads[7])).toContain('Hulp-verzoek geweigerd (poging 5/5)');
    expect(capturedPayloads[3].model).toBe('strong-vision');
    expect(doneEvents[0]).toBe('Zelf opgelost na aanwijzing!');
  });

  it('executes 5-attempt progressive recovery ladder on stuck mutating actions before pausing, while hard CAPTCHAs pause immediately', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('https://survey.local/stuck', 0);
    // Override clickElement to NOT mutate pageStep so fingerprint stays identical
    const stuckDriver = mockBrowser.backend.getCdpDriver('a');
    stuckDriver.clickElement = async () => {
      mockBrowser.batchLogs.push('stuck-click');
    };

    const helpEvents: Array<{ blockerType?: string; reason: string }> = [];

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      // Attempts 1..5 all click element 3 with unchanged page fingerprint
      if (idx >= 0 && idx <= 4) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `stuck_${idx}`,
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: `Poging ${idx + 1}`,
                        actions: [{ type: 'click', element_id: 3 }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // After pause on 5th stuck attempt, test immediate CAPTCHA hard-blocker pause
      if (idx === 5) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'real_captcha',
                    type: 'function',
                    function: {
                      name: 'request_user_help',
                      arguments: JSON.stringify({
                        blocker_type: 'captcha',
                        reason: 'Zichtbare reCAPTCHA op scherm',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 220, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'stuck_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Afgerond na 5 pogingen en CAPTCHA!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini', 'strong-vision'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Recovery',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: true,
      strongProviderId: prov.id,
      strongModel: 'strong-vision',
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'help' && ev.helpRequest) {
          helpEvents.push(ev.helpRequest);
          setTimeout(() => {
            void orchestrator.resumeAgent(profile.id, 'Hervat test');
          }, 15);
        }
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Klik op Volgende.',
      mode: 'browser',
    });

    // Progressive ladder: hint at 1, SoM screenshots + escalation at 2, 3, 4; loop pause only at 5; immediate pause on captcha
    expect(JSON.stringify(capturedPayloads[1])).toContain('[HERSTELPOGING 1/5]');
    expect(JSON.stringify(capturedPayloads[2])).toContain('HERSTELPOGING 2/5');
    expect(JSON.stringify(capturedPayloads[3])).toContain('HERSTELPOGING 3/5');
    expect(JSON.stringify(capturedPayloads[4])).toContain('HERSTELPOGING 4/5');
    expect(capturedPayloads[2].model).toBe('strong-vision');
    expect(capturedPayloads[3].model).toBe('strong-vision');
    expect(capturedPayloads[4].model).toBe('strong-vision');

    expect(helpEvents).toHaveLength(2);
    expect(helpEvents[0].blockerType).toBe('loop');
    expect(helpEvents[1].blockerType).toBe('captcha');
    expect(doneEvents[0]).toBe('Afgerond na 5 pogingen en CAPTCHA!');
  });

  it('automatically attaches a one-shot SoM screenshot and escalates to strong-vision when a page has elements without readable prompt text', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('https://survey.local/blauw', 0);
    const blindDriver = mockBrowser.backend.getCdpDriver('a');
    let screenshotCalls = 0;
    blindDriver.captureSnapshot = async (): Promise<DomSnapshot> => ({
      url: 'https://survey.local/blauw',
      title: 'Blauw Survey',
      viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
      headings: [],
      alerts: [],
      textBlocks: ['powered by Blauw Research'],
      matrixGroups: [],
      elements: [
        { id: 1, tag: 'div', type: 'radio', label: '1', checked: false, rect: { x: 100, y: 200, w: 400, h: 40 } },
        { id: 2, tag: 'div', type: 'radio', label: '10', checked: false, rect: { x: 100, y: 250, w: 400, h: 40 } },
        { id: 3, tag: 'div', type: 'radio', label: '20', checked: false, rect: { x: 100, y: 300, w: 400, h: 40 } },
        { id: 4, tag: 'div', type: 'radio', label: '30', checked: false, rect: { x: 100, y: 350, w: 400, h: 40 } },
        { id: 5, tag: 'button', label: 'Volgende', rect: { x: 400, y: 500, w: 120, h: 40 } },
      ],
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      hasLoginForm: false,
      fingerprint: 'fp-blind-blauw',
      capturedAt: Date.now(),
    });
    blindDriver.captureScreenshot = async () => {
      screenshotCalls++;
      return Buffer.from('blindscreenshot').toString('base64');
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 250, completion_tokens: 30 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'blauw_click',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Klik op 20 en Volgende',
                        actions: [
                          { type: 'click', element_id: 3 },
                          { type: 'click', element_id: 5 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 200, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'blauw_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Controlevraag met screenshot beantwoord!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini', 'strong-vision'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Blauw',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: true,
      strongProviderId: prov.id,
      strongModel: 'strong-vision',
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Vul de vragenlijst in.',
      mode: 'browser',
    });

    expect(screenshotCalls).toBe(1);
    expect(capturedPayloads[0].model).toBe('strong-vision');
    const firstPayloadStr = JSON.stringify(capturedPayloads[0]);
    expect(firstPayloadStr).toContain('controle-/aandachtsvragen');
    expect(firstPayloadStr).toContain('twintig');
    expect(firstPayloadStr).toContain('image_url');
    expect(firstPayloadStr).toContain(Buffer.from('blindscreenshot').toString('base64'));
    expect(mockBrowser.batchLogs).toContain('click:3');
    expect(mockBrowser.batchLogs).toContain('click:5');
    expect(doneEvents[0]).toBe('Controlevraag met screenshot beantwoord!');
  });

  it('skips redundant Volgende click when survey auto-advances in SPA mode and includes human-like survey rules in prompt', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('https://survey.local/auto-advance', 0);
    const aaDriver = mockBrowser.backend.getCdpDriver('a');
    let q1Answered = false;
    aaDriver.captureSnapshot = async (): Promise<DomSnapshot> => ({
      url: 'https://survey.local/auto-advance',
      title: 'Auto Advance Survey',
      viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
      headings: [],
      alerts: [],
      textBlocks: q1Answered
        ? ['Hoe vaak reist u met het openbaar vervoer?']
        : ['Wat is uw favoriete vervoermiddel naar werk?'],
      matrixGroups: [],
      elements: q1Answered
        ? [
            { id: 1, tag: 'input', type: 'radio', label: 'Wekelijks', checked: false, rect: { x: 100, y: 120, w: 16, h: 16 } },
            { id: 3, tag: 'button', label: 'Volgende', rect: { x: 100, y: 200, w: 100, h: 36 } },
          ]
        : [
            {
              id: 1,
              tag: 'input',
              type: 'radio',
              label: 'Auto',
              questionContext: 'Wat is uw favoriete vervoermiddel naar werk?',
              checked: false,
              rect: { x: 100, y: 120, w: 16, h: 16 },
            },
            { id: 2, tag: 'input', type: 'radio', label: 'Fiets', checked: false, rect: { x: 100, y: 150, w: 16, h: 16 } },
            { id: 3, tag: 'button', label: 'Volgende', rect: { x: 100, y: 200, w: 100, h: 36 } },
          ],
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      hasLoginForm: false,
      fingerprint: q1Answered ? 'fp-aa-2' : 'fp-aa-1',
      capturedAt: Date.now(),
    });
    aaDriver.clickElement = async (id) => {
      mockBrowser.batchLogs.push(`click:${id}`);
      if (id === 1 && !q1Answered) {
        q1Answered = true;
      }
    };
    aaDriver.hasPageTransitioned = async () => q1Answered;

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 30 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'aa_batch_1',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Antwoord Auto kiezen en Volgende proberen',
                        actions: [
                          { type: 'click', element_id: 1 },
                          { type: 'click', element_id: 3 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 200, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'aa_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Auto-advance survey netjes afgehandeld!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Natural',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: false,
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Vul deze enquête in.',
      mode: 'browser',
    });

    const firstPayloadStr = JSON.stringify(capturedPayloads[0]);
    expect(firstPayloadStr).toContain('Weet ik niet');
    expect(firstPayloadStr).toContain('Anders');
    expect(firstPayloadStr).toContain('2 tot 4');
    expect(firstPayloadStr).toContain('korte, natuurlijke zin');
    expect(firstPayloadStr).toContain('AUTO-DOORGAAN');
    expect(firstPayloadStr).toContain('nepwoorden');
    expect(firstPayloadStr).toContain('onzin-opties');
    expect(firstPayloadStr).toContain('schoenen');
    expect(firstPayloadStr).toContain('geloofwaardig');
    expect(firstPayloadStr).toContain('marktonderzoeksbureau');
    expect(firstPayloadStr).toContain('(mede)beslisser');

    // Element 1 ("Auto") was clicked; element 3 ("Volgende") MUST be skipped once SPA transitioned
    expect(mockBrowser.batchLogs).toEqual(['click:1']);
    expect(JSON.stringify(capturedPayloads[1])).toContain('vraag ging automatisch door na antwoord, Volgende overgeslagen');
    expect(doneEvents[0]).toBe('Auto-advance survey netjes afgehandeld!');
  });

  it('prevents premature mid-survey stops on text-only or early finish_task until completion page, unless user explicitly requests stopping early', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const mockBrowser = makeMockBrowser();
    mockBrowser.setPage('https://survey.local/q3', 0);
    const drv = mockBrowser.backend.getCdpDriver('a');
    let surveyDone = false;
    drv.captureSnapshot = async (): Promise<DomSnapshot> => ({
      url: surveyDone ? 'https://survey.local/done' : 'https://survey.local/q3',
      title: surveyDone ? 'Enquête voltooid' : 'Vraag 3',
      viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
      headings: surveyDone ? ['Bedankt voor het invullen!'] : [],
      alerts: [],
      textBlocks: surveyDone ? ['Uw punten zijn bijgeschreven.'] : ['Welke kleur heeft uw voorkeur?'],
      matrixGroups: [],
      elements: surveyDone
        ? []
        : [
            { id: 1, tag: 'input', type: 'radio', label: 'Blauw', checked: false, rect: { x: 100, y: 120, w: 16, h: 16 } },
            { id: 3, tag: 'button', label: 'Volgende', rect: { x: 100, y: 180, w: 100, h: 34 } },
          ],
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      hasLoginForm: false,
      fingerprint: surveyDone ? 'fp-done' : 'fp-q3',
      capturedAt: Date.now(),
    });
    drv.clickElement = async (id) => {
      mockBrowser.batchLogs.push(`click:${id}`);
      if (id === 3) surveyDone = true;
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      // Turn 0: LLM mistakenly returns plain text without tool calls mid-survey
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Ik ben bezig met vraag 3.',
              },
            },
          ],
        };
      }
      // Turn 1: LLM calls finish_task prematurely mid-survey
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'premature_finish',
                    type: 'function',
                    function: {
                      name: 'finish_task',
                      arguments: JSON.stringify({ summary: 'Halverwege gestopt' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // Turn 2: Forced to continue -> completes question & lands on /done
      if (idx === 2) {
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 30 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'complete_q3',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Blauw kiezen en afronden',
                        actions: [
                          { type: 'click', element_id: 1 },
                          { type: 'click', element_id: 3 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      // Turn 3: Now on /done -> finish_task allowed immediately; also used for Turn 4 (early-stop explicit test)
      return {
        model,
        usage: { prompt_tokens: 200, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: `real_finish_${idx}`,
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Volledige enquête afgerond!' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Bram Doorzetter',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: false,
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, mockBrowser.backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Vul de volledige enquête in.',
      mode: 'browser',
    });

    // Guard A nudged after plain-text turn; Guard B rejected premature finish_task; full completion reached
    expect(JSON.stringify(capturedPayloads[1])).toContain('[NIET STOPPEN — ENQUÊTE LOOPT NOG!]');
    expect(JSON.stringify(capturedPayloads[2])).toContain('STOPPEN GEWEIGERD');
    expect(mockBrowser.batchLogs).toEqual(['click:1', 'click:3']);
    expect(doneEvents[0]).toBe('Volledige enquête afgerond!');

    // Part 2: When user explicitly instructs stopping after 1 question on an active page, allow finish_task immediately
    surveyDone = false;
    const chat2 = dataStore.createChat(profile.id, 'Stop vroeg test', 'browser');
    const callsBefore = capturedPayloads.length;
    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chat2.id,
      content: 'Vul alleen de eerste 1 vraag in en stop daarna.',
      mode: 'browser',
    });

    expect(capturedPayloads.length - callsBefore).toBe(1);
    expect(doneEvents[1]).toBe('Volledige enquête afgerond!');
  });

  it('auto-switches CdpDriver mid-batch on popup tab, persists self-learned lessons, keeps sessionAnswers ledger across pruning, and records survey outcomes', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    let activeTabId = 'tab-1';
    let tab1Url = 'https://panel.survey.local/start';
    let tab2Url = 'https://survey-popup.local/q1';
    let popupStep = 1;
    let triggerAutoAdvanceNext = false;
    const tab2Logs: string[] = [];

    const drv1: CdpDriverLike = {
      async captureSnapshot(): Promise<DomSnapshot> {
        return {
          url: tab1Url,
          title: 'Panel Start',
          viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
          headings: ['Profielvragen vooraf'],
          alerts: [],
          textBlocks: ['Beantwoord deze profielvraag en start de externe enquête.'],
          matrixGroups: [],
          elements: [
            {
              id: 1,
              tag: 'input',
              type: 'radio',
              label: '34 jaar',
              questionContext: 'Wat is uw leeftijd?',
              checked: false,
              rect: { x: 80, y: 120, w: 16, h: 16 },
            },
            {
              id: 99,
              tag: 'button',
              label: 'Start externe enquête',
              rect: { x: 80, y: 200, w: 180, h: 36 },
            },
          ],
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          hasLoginForm: false,
          fingerprint: 'panel-fp-1',
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        if (id === 99) {
          // Simulate window.open / AgentBrowserManager auto-switching active tab mid-batch!
          activeTabId = 'tab-2';
        }
      },
      async typeElement() {},
      async selectOption(_id, opt) {
        return opt;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('fake').toString('base64');
      },
      async hideCursorOverlay() {},
    };

    const drv2: CdpDriverLike = {
      async captureSnapshot(): Promise<DomSnapshot> {
        const isDone = popupStep > 8;
        const url = isDone ? 'https://survey-popup.local/done' : `https://survey-popup.local/q${popupStep}`;
        tab2Url = url;
        return {
          url,
          title: isDone ? 'Afgerond' : `Popup Vraag ${popupStep}`,
          viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
          progress: isDone ? '100%' : `${popupStep * 10}%`,
          headings: isDone ? ['Bedankt voor het invullen!'] : [`Vraag ${popupStep}`],
          alerts: [],
          textBlocks: isDone
            ? ['Uw antwoorden zijn verwerkt en de enquête is afgerond.']
            : [`Vraagtekst nummer ${popupStep}`],
          matrixGroups: [],
          elements: isDone
            ? []
            : [
                {
                  id: 1,
                  tag: 'input',
                  type: 'radio',
                  label: `Keuze ${popupStep}`,
                  questionContext: `Onderdeel ${popupStep}`,
                  checked: false,
                  rect: { x: 80, y: 120, w: 16, h: 16 },
                },
                {
                  id: 3,
                  tag: 'button',
                  label: 'Volgende',
                  rect: { x: 80, y: 200, w: 110, h: 34 },
                },
              ],
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          hasLoginForm: false,
          fingerprint: `popup-fp-${popupStep}`,
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        tab2Logs.push(`q${popupStep}:click:${id}`);
        if (id === 1 && popupStep === 2) {
          // Popup question 2 auto-advances immediately!
          popupStep = 3;
          triggerAutoAdvanceNext = true;
        } else if (id === 3) {
          popupStep++;
        }
      },
      async hasPageTransitioned() {
        if (triggerAutoAdvanceNext) {
          triggerAutoAdvanceNext = false;
          return true;
        }
        return false;
      },
      async typeElement() {},
      async selectOption(_id, opt) {
        return opt;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('fake').toString('base64');
      },
      async hideCursorOverlay() {},
    };

    const backend: BrowserBackend = {
      ensureSession() {},
      getActiveTabId: () => activeTabId,
      getCurrentUrl: () => (activeTabId === 'tab-2' ? tab2Url : tab1Url),
      listTabs: () =>
        activeTabId === 'tab-2'
          ? [
              { id: 'tab-1', title: 'Panel Start', url: tab1Url, loading: false, canGoBack: false, canGoForward: false },
              { id: 'tab-2', title: 'Popup Survey', url: tab2Url, loading: false, canGoBack: false, canGoForward: false },
            ]
          : [{ id: 'tab-1', title: 'Panel Start', url: tab1Url, loading: false, canGoBack: false, canGoForward: false }],
      openTab: async (_a, url) => {
        if (url) tab1Url = url;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      switchTab: (_a, tid) => {
        activeTabId = tid;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      closeTab: () => ({ tabs: backend.listTabs('a'), activeTabId: 'tab-1' }),
      navigate: async (_a, url) => {
        tab1Url = url;
        return url;
      },
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => (activeTabId === 'tab-2' ? drv2 : drv1),
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      const msgsText = JSON.stringify(body.messages ?? []);

      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 30 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'c0', type: 'function', function: { name: 'navigate', arguments: JSON.stringify({ url: 'https://panel.survey.local/start' }) } },
                ],
              },
            },
          ],
        };
      }

      if (idx === 1) {
        // Choose age on panel tab & click Start -> triggers auto-switch to tab-2 mid-batch
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 35 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Leeftijd invullen en externe enquête openen',
                        actions: [
                          { type: 'click', element_id: 1 },
                          { type: 'click', element_id: 99 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      if (idx === 2) {
        expect(msgsText).toContain('[NIEUW TABBLAD GEOPEND]');
        expect(msgsText).toContain('survey-popup.local/q1');
        // Save a self-learned lesson via tool while starting popup q1
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 45 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c2_learn',
                    type: 'function',
                    function: {
                      name: 'save_survey_learning',
                      arguments: JSON.stringify({
                        domain: 'survey-popup.local',
                        category: 'screener',
                        lesson: 'Antwoord consequent vanuit profiel als hoofdbeslisser',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      if (popupStep <= 8) {
        return {
          model,
          usage: { prompt_tokens: 250, completion_tokens: 35 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `c_step_${idx}`,
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: `Popup vraag ${popupStep}`,
                        actions: [
                          { type: 'click', element_id: 1 },
                          { type: 'click', element_id: 3 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      return {
        model,
        usage: { prompt_tokens: 220, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: `c_done_${idx}`,
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Popup survey compleet afgerond en opgeslagen.' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock OpenAI',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'mock-key',
      models: ['worker-mini'],
      enabled: true,
    });

    const { profile } = dataStore.createAgent({
      name: 'Brein & Consistentie Agent',
      providerId: prov.id,
      workerModel: 'worker-mini',
      dualModelEnabled: false,
      autoSaveFacts: true,
    });

    const chats = dataStore.listChats(profile.id);
    const doneEvents: string[] = [];
    const brainUpdateCount: number[] = [];

    const orchestrator = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done') doneEvents.push(ev.message?.content || '');
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
      onBrainUpdated: (ev) => {
        brainUpdateCount.push(ev.brain.lessons.length);
      },
    });

    await orchestrator.sendMessage({
      agentId: profile.id,
      chatId: chats[0].id,
      content: 'Open de panel-survey en maak de hele popup-enquête af.',
      mode: 'browser',
    });

    // Verify long-running consistency ledger survived >6 pruned turns all the way to the final payload
    const lastPayloadText = JSON.stringify(capturedPayloads[capturedPayloads.length - 1]);
    expect(capturedPayloads.length).toBeGreaterThan(8);
    expect(lastPayloadText).toContain('[EERDERE ANTWOORDEN IN DEZE ENQUÊTE — BLIJF 100% CONSISTENT]');
    expect(lastPayloadText).toContain('Wat is uw leeftijd? => 34 jaar');
    expect(lastPayloadText).toContain('[GELEERDE LESSEN VOOR DIT DOMEIN]');
    expect(lastPayloadText).toContain('Antwoord consequent vanuit profiel als hoofdbeslisser');
    expect(lastPayloadText).toContain('auto_advance');

    // Verify q2 skipped Volgende on auto-advance & never called Volgende on q2
    expect(tab2Logs).toContain('q2:click:1');
    expect(tab2Logs).not.toContain('q2:click:3');

    // Verify Brain persistence (screener lesson + auto-learned auto_advance + completed stats)
    const brain = dataStore.getAgentBrain(profile.id);
    expect(brain.stats.completed).toBeGreaterThanOrEqual(1);
    expect(brain.lessons.some((l) => l.domain === 'survey-popup.local' && l.category === 'screener')).toBe(true);
    expect(brain.lessons.some((l) => l.domain === 'survey-popup.local' && l.category === 'auto_advance')).toBe(true);
    expect(brainUpdateCount.length).toBeGreaterThanOrEqual(3);
    expect(doneEvents[0]).toBe('Popup survey compleet afgerond en opgeslagen.');
  });

  it('validates exported survey intelligence and DeepSeek protocol helpers', () => {
    expect(getSurveyPathKey('https://www.panel.nl/surveys/12345/run/550e8400-e29b-41d4-a716-446655440000')).toBe(
      'panel.nl/surveys/run'
    );

    const cookieSnap: DomSnapshot = {
      url: 'https://panel.nl/welcome',
      title: 'Welkom',
      viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
      headings: ['Cookies'],
      alerts: [],
      textBlocks: ['Wij gebruiken cookies om uw ervaring te verbeteren.'],
      matrixGroups: [],
      elements: [
        { id: 1, tag: 'button', region: 'dialog', label: 'Alles accepteren', rect: { x: 100, y: 100, w: 120, h: 36 } },
        { id: 2, tag: 'button', region: 'dialog', label: 'Instellingen', rect: { x: 240, y: 100, w: 100, h: 36 } },
      ],
      hasLoginForm: false,
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      fingerprint: 'cookie-1',
      capturedAt: Date.now(),
    };
    expect(detectLocalFastPathAction(cookieSnap)).toEqual({
      action: 'click',
      elementId: 1,
      reason: 'Cookie-/consentbanner geaccepteerd ("Alles accepteren")',
    });

    const matrixSnap: DomSnapshot = {
      url: 'https://panel.nl/q2',
      title: 'Vraag 2',
      viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 1600, remainingBelowPx: 800 },
      headings: ['Matrix'],
      alerts: [],
      textBlocks: ['Vul alles in.'],
      belowFoldInteractiveCount: 1,
      unansweredMatrixRows: ['Bezorging', 'Service'],
      matrixGroups: [
        {
          title: 'Beoordeling',
          columns: ['1', '2'],
          rows: [
            { label: 'Bezorging', optionIds: [10, 11] },
            { label: 'Service', optionIds: [12, 13] },
          ],
        },
      ],
      elements: [
        { id: 10, tag: 'input', type: 'radio', inMatrix: true, label: '1', rect: { x: 10, y: 10, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 11, tag: 'input', type: 'radio', inMatrix: true, label: '2', rect: { x: 40, y: 10, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 12, tag: 'input', type: 'radio', inMatrix: true, label: '1', rect: { x: 10, y: 50, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 13, tag: 'input', type: 'radio', inMatrix: true, label: '2', rect: { x: 40, y: 50, w: 16, h: 16 }, viewportPos: 'visible' },
        { id: 20, tag: 'textarea', label: 'Extra', rect: { x: 10, y: 1100, w: 200, h: 60 }, viewportPos: 'below' },
        { id: 30, tag: 'button', label: 'Volgende', rect: { x: 10, y: 1200, w: 100, h: 34 }, viewportPos: 'below' },
      ],
      hasLoginForm: false,
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      fingerprint: 'm-1',
      capturedAt: Date.now(),
    };
    const missingOneRow = findUnaddressedPageWork(
      matrixSnap,
      [
        { type: 'click', elementId: 10 },
        { type: 'click', elementId: 30 },
      ],
      1
    );
    expect(missingOneRow?.reason).toContain('Service');

    expect(shouldEnableDeepSeekThinking(cookieSnap, { stuckCount: 0 })).toBe(false);
    expect(
      shouldEnableDeepSeekThinking(
        { ...cookieSnap, textBlocks: ['Controle vraag: selecteer het woord dat niet in het rijtje past.'] },
        { stuckCount: 0 }
      )
    ).toBe(true);
    expect(computeAntiSpeederDelayMs(matrixSnap, 'fast', 100)).toBe(0);
    expect(computeAntiSpeederDelayMs(matrixSnap, 'balanced', 100)).toBeGreaterThan(500);
    expect(computeAntiSpeederDelayMs(matrixSnap, 'natural', 100)).toBeGreaterThan(
      computeAntiSpeederDelayMs(matrixSnap, 'balanced', 100)
    );

    expect(isDeepSeekEndpoint('https://api.deepseek.com/v1', 'deepseek-flash')).toBe(true);
    expect(isDeepSeekEndpoint('https://openrouter.ai/api/v1', 'deepseek/deepseek-r1')).toBe(false);
    expect(isDeepSeekEndpoint('http://localhost:11434/v1', 'deepseek-r1:8b')).toBe(false);
    expect(modelSupportsVision('https://api.deepseek.com/v1', 'deepseek-flash')).toBe(true);
    expect(modelSupportsVision('https://api.deepseek.com/v1', 'deepseek-v4-pro')).toBe(false);
    expect(resolveEffectiveModelForRequest('https://api.deepseek.com/v1', 'deepseek-v4-pro', true)).toEqual({
      model: 'deepseek-flash',
      allowImages: true,
      reroutedForVision: true,
    });
  });

  it('supports DeepSeek V4.1 Flash thinking toggle, reasoning_content history, and auto-vision rerouting from deepseek-v4-pro', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    let step = 0;
    const driver: CdpDriverLike = {
      async captureSnapshot(): Promise<DomSnapshot> {
        if (step === 0) {
          return {
            url: 'https://survey.local/q1',
            title: 'Vraag 1',
            viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Favoriete drankje?'],
            alerts: [],
            textBlocks: ['Kies een optie.'],
            matrixGroups: [],
            elements: [
              { id: 1, tag: 'input', type: 'radio', label: 'Koffie', rect: { x: 40, y: 120, w: 16, h: 16 } },
              { id: 2, tag: 'button', label: 'Volgende', rect: { x: 40, y: 200, w: 100, h: 32 } },
            ],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: 'ds-q1',
            capturedAt: Date.now(),
          };
        }
        if (step === 1) {
          return {
            url: 'https://survey.local/q2-trap',
            title: 'Controle',
            viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Aandachtsvraag'],
            alerts: [],
            textBlocks: ['Controle: klik op het plaatje van de fiets.'],
            hasVisualChoices: true,
            matrixGroups: [],
            elements: [
              { id: 10, tag: 'div', role: 'button', hasMedia: true, label: 'Kaart A', rect: { x: 40, y: 160, w: 120, h: 120 } },
              { id: 11, tag: 'button', label: 'Volgende', rect: { x: 40, y: 340, w: 100, h: 32 } },
            ],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: 'ds-q2',
            capturedAt: Date.now(),
          };
        }
        return {
          url: 'https://survey.local/done',
          title: 'Bedankt',
          viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
          headings: ['Bedankt voor uw deelname!'],
          alerts: [],
          textBlocks: ['De enquête is afgerond.'],
          matrixGroups: [],
          elements: [],
          hasLoginForm: false,
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          fingerprint: 'ds-done',
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        if (id === 2 || id === 11) step++;
      },
      async typeElement() {},
      async selectOption(_id, opt) {
        return opt;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('tilejpeg').toString('base64');
      },
      async captureFullPageTiledScreenshots() {
        return {
          tiles: [Buffer.from('tilejpeg-1').toString('base64')],
          totalScrollHeight: 800,
          viewportHeight: 800,
          tilePositions: [0],
        };
      },
      async hideCursorOverlay() {},
    };

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => (step === 0 ? 'https://survey.local/q1' : step === 1 ? 'https://survey.local/q2-trap' : 'https://survey.local/done'),
      listTabs: () => [{ id: 'tab-1', title: 'DS Survey', url: 'https://survey.local', loading: false, canGoBack: false, canGoForward: false }],
      openTab: async () => ({ tabs: [], activeTabId: 'tab-1' }),
      switchTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      closeTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      navigate: async (_a, u) => u,
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => driver,
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 300, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'ds_0',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [
                          { type: 'click', element_id: 1 },
                          { type: 'click', element_id: 2 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 400, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 250 } },
          choices: [
            {
              message: {
                role: 'assistant',
                reasoning_content: 'Visuele controle-instructie gecontroleerd: Kaart A toont een fiets.',
                content: '',
                tool_calls: [
                  {
                    id: 'ds_1',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [
                          { type: 'click', element_id: 10 },
                          { type: 'click', element_id: 11 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 350, completion_tokens: 15, prompt_tokens_details: { cached_tokens: 300 } },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'ds_2',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'DeepSeek run afgerond.' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'DeepSeek Test',
      preset: 'deepseek',
      baseUrl: url,
      apiKey: 'sk-ds-test',
      models: ['deepseek-v4-pro', 'deepseek-flash'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'deepseek-v4-pro' });

    const created = dataStore.createAgent({
      name: 'DS Test Agent',
      role: 'Respondent',
      speedMode: 'fast',
      providerId: prov.id,
      workerModel: 'deepseek-v4-pro',
      dualModelEnabled: false,
    });
    const chats = dataStore.listChats(created.profile.id);

    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: () => {},
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Maak de survey af.',
      mode: 'browser',
    });

    // Turn 0: normal question -> deepseek-v4-pro with thinking disabled + temperature kept
    expect(capturedPayloads[0].model).toBe('deepseek-v4-pro');
    expect(capturedPayloads[0].thinking).toEqual({ type: 'disabled' });
    expect(capturedPayloads[0].temperature).toBeDefined();

    // Turn 1: hasVisualChoices triggers SoM screenshot -> auto-reroutes to deepseek-flash + thinking enabled (no temperature)
    expect(capturedPayloads[1].model).toBe('deepseek-flash');
    expect(capturedPayloads[1].thinking).toEqual({ type: 'enabled' });
    expect(capturedPayloads[1].temperature).toBeUndefined();

    // Turn 2: preserves reasoning_content from Turn 1 in message history
    const turn2Msgs = capturedPayloads[2].messages as Array<{ role: string; reasoning_content?: string }>;
    expect(
      turn2Msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.reasoning_content === 'Visuele controle-instructie gecontroleerd: Kaart A toont een fiets.'
      )
    ).toBe(true);
  });

  it('eliminates double-DOM on intra-page updates and preserves byte-identical append-only epoch prefix', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const checked = new Set<number>();
    let completed = false;
    const driver: CdpDriverLike = {
      async captureSnapshot(): Promise<DomSnapshot> {
        if (completed) {
          return {
            url: 'https://survey.local/complete',
            title: 'Klaar',
            viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Bedankt!'],
            alerts: [],
            textBlocks: ['Survey afgerond.'],
            matrixGroups: [],
            elements: [],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: 'done',
            capturedAt: Date.now(),
          };
        }
        return {
          url: 'https://survey.local/multi',
          title: 'Voorkeuren',
          viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 },
          headings: ['Welke merken koopt u?'],
          alerts: [],
          textBlocks: ['Kies 2 opties.'],
          matrixGroups: [],
          elements: [1, 2, 3, 4, 5, 6, 7].map((id) => ({
            id,
            tag: id === 7 ? 'button' : 'input',
            type: id === 7 ? undefined : 'checkbox',
            label: id === 7 ? 'Volgende' : `Merk ${id}`,
            checked: id !== 7 ? checked.has(id) : undefined,
            rect: { x: 40, y: 80 + id * 35, w: 120, h: 24 },
          })),
          hasLoginForm: false,
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          fingerprint: `multi-${Array.from(checked).sort().join(',')}`,
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        if (id === 7) completed = true;
      },
      async setChecked(id, desired) {
        if (desired) checked.add(id);
      },
      async typeElement() {},
      async selectOption(_id, opt) {
        return opt;
      },
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('x').toString('base64');
      },
      async hideCursorOverlay() {},
    };

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => (completed ? 'https://survey.local/complete' : 'https://survey.local/multi'),
      listTabs: () => [{ id: 'tab-1', title: 'Multi', url: 'https://survey.local/multi', loading: false, canGoBack: false, canGoForward: false }],
      openTab: async () => ({ tabs: [], activeTabId: 'tab-1' }),
      switchTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      closeTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      navigate: async (_a, u) => u,
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => driver,
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'ep_0', type: 'function', function: { name: 'batch_actions', arguments: JSON.stringify({ actions: [{ type: 'check', element_id: 1, checked: true }] }) } },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 260, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'ep_1', type: 'function', function: { name: 'batch_actions', arguments: JSON.stringify({ actions: [{ type: 'check', element_id: 2, checked: true }] }) } },
                ],
              },
            },
          ],
        };
      }
      if (idx === 2) {
        return {
          model,
          usage: { prompt_tokens: 310, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'ep_2', type: 'function', function: { name: 'batch_actions', arguments: JSON.stringify({ actions: [{ type: 'click', element_id: 7 }] }) } },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 350, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'ep_3', type: 'function', function: { name: 'finish_task', arguments: JSON.stringify({ summary: 'Klaar.' }) } },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const created = dataStore.createAgent({ name: 'Epoch Test', role: 'Tester', speedMode: 'fast' });
    const chats = dataStore.listChats(created.profile.id);

    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: () => {},
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Vul in.',
      mode: 'browser',
    });

    const msgs0 = capturedPayloads[0].messages as Array<{ role: string; content: string }>;
    const msgs1 = capturedPayloads[1].messages as Array<{ role: string; content: string }>;
    const msgs2 = capturedPayloads[2].messages as Array<{ role: string; content: string }>;

    // Byte-identical prefix preservation across turns inside an epoch
    expect(msgs1.slice(0, msgs0.length)).toEqual(msgs0);
    expect(msgs2.slice(0, msgs1.length)).toEqual(msgs1);

    // Double-DOM eliminated: Turn 1 live user message uses compact [PAGE DIFF] ONLY (no duplicate [PAGE])
    const turn1Live = msgs1[msgs1.length - 1].content;
    expect(turn1Live).toContain('[PAGE DIFF]');
    expect(turn1Live).not.toContain('[PAGE] Voorkeuren');
  });

  it('executes 0-token local fast-path, blocks incomplete Volgende via completeness guard, and uses waitForPageTransition', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    let stage: 'cookie' | 'form' | 'auto_q' | 'done' = 'cookie';
    let scrolledForm = false;
    const scrollLogs: string[] = [];
    const waitTransitionCalls: number[] = [];
    const clickedIds: number[] = [];
    const typedValues: string[] = [];
    const streamedSteps: Array<{ toolName: string; localFastPath?: boolean; tokensUsed?: number }> = [];

    const driver: CdpDriverLike = {
      async captureSnapshot(): Promise<DomSnapshot> {
        if (stage === 'cookie') {
          return {
            url: 'https://panel.local/intro',
            title: 'Cookies',
            viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Cookievoorkeuren'],
            alerts: [],
            textBlocks: ['Accepteer cookies om door te gaan.'],
            matrixGroups: [],
            elements: [
              { id: 1, tag: 'button', region: 'dialog', label: 'Alles accepteren', rect: { x: 100, y: 100, w: 120, h: 36 } },
            ],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: 'fp-cookie',
            capturedAt: Date.now(),
          };
        }
        if (stage === 'form') {
          return {
            url: 'https://panel.local/survey-form',
            title: 'Lange Vragenlijst',
            viewport: {
              width: 1280,
              height: 800,
              clientHeight: 800,
              scrollY: scrolledForm ? 500 : 0,
              scrollHeight: 1400,
              remainingBelowPx: scrolledForm ? 100 : 600,
            },
            belowFoldInteractiveCount: scrolledForm ? 0 : 1,
            headings: ['Beoordeling'],
            alerts: [],
            textBlocks: ['Kies en geef toelichting onderaan.'],
            matrixGroups: [],
            elements: [
              { id: 10, tag: 'input', type: 'radio', label: 'Goed', rect: { x: 40, y: 180, w: 16, h: 16 }, viewportPos: scrolledForm ? 'above' : 'visible' },
              { id: 11, tag: 'textarea', required: true, label: 'Toelichting', rect: { x: 40, y: 1000, w: 300, h: 80 }, viewportPos: scrolledForm ? 'visible' : 'below' },
              { id: 12, tag: 'button', label: 'Volgende', rect: { x: 40, y: 1120, w: 110, h: 34 }, viewportPos: scrolledForm ? 'visible' : 'below' },
            ],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: scrolledForm ? 'fp-form-scrolled' : 'fp-form-top',
            capturedAt: Date.now(),
          };
        }
        if (stage === 'auto_q') {
          return {
            url: 'https://panel.local/auto-next',
            title: 'Snelle Vraag',
            viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Tevreden?'],
            alerts: [],
            textBlocks: ['Klik één antwoord.'],
            matrixGroups: [],
            elements: [
              { id: 20, tag: 'input', type: 'radio', label: 'Zeer tevreden', rect: { x: 40, y: 160, w: 16, h: 16 } },
              { id: 21, tag: 'button', label: 'Volgende', rect: { x: 40, y: 240, w: 100, h: 32 } },
            ],
            hasLoginForm: false,
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            fingerprint: 'fp-auto',
            capturedAt: Date.now(),
          };
        }
        return {
          url: 'https://panel.local/bedankt',
          title: 'Bedankt',
          viewport: { width: 1280, height: 800, clientHeight: 800, scrollY: 0, scrollHeight: 800 },
          headings: ['Bedankt voor uw deelname!'],
          alerts: [],
          textBlocks: ['Afgerond.'],
          matrixGroups: [],
          elements: [],
          hasLoginForm: false,
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          fingerprint: 'fp-done',
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        clickedIds.push(id);
        if (stage === 'cookie' && id === 1) stage = 'form';
        else if (stage === 'form' && id === 12) stage = 'auto_q';
        else if (stage === 'auto_q' && id === 20) stage = 'done';
      },
      async typeElement(_id, text) {
        typedValues.push(text);
      },
      async scroll(dir) {
        scrollLogs.push(dir);
        if (dir === 'down') scrolledForm = true;
      },
      async waitForPageTransition(opts) {
        waitTransitionCalls.push(opts.timeoutMs ?? 950);
        return { transitioned: stage === 'done', reason: 'url_changed', elapsedMs: 140 };
      },
      async selectOption(_id, opt) {
        return opt;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('x').toString('base64');
      },
      async hideCursorOverlay() {},
    };

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => `https://panel.local/${stage}`,
      listTabs: () => [{ id: 'tab-1', title: 'Panel', url: `https://panel.local/${stage}`, loading: false, canGoBack: false, canGoForward: false }],
      openTab: async () => ({ tabs: [], activeTabId: 'tab-1' }),
      switchTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      closeTab: () => ({ tabs: [], activeTabId: 'tab-1' }),
      navigate: async (_a, u) => u,
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => driver,
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        // LLM never even saw the cookie screen! First LLM call is already on 'form'!
        // Intentionally omit below-fold textarea [11] so Completeness Guard intercepts [12] Volgende!
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'g_0',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [
                          { type: 'click', element_id: 10 },
                          { type: 'click', element_id: 12 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'g_1',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [
                          { type: 'type', element_id: 11, text: 'Prima service en snelle site.' },
                          { type: 'click', element_id: 12 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 2) {
        return {
          model,
          usage: { prompt_tokens: 240, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'g_2',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [
                          { type: 'click', element_id: 20 },
                          { type: 'click', element_id: 21 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 240, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'g_3', type: 'function', function: { name: 'finish_task', arguments: JSON.stringify({ summary: 'Alles compleet.' }) } },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const created = dataStore.createAgent({ name: 'Guard Agent', role: 'Tester', speedMode: 'fast' });
    const chats = dataStore.listChats(created.profile.id);

    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: (ev) => {
        if (ev.type === 'step' && ev.step) {
          streamedSteps.push({
            toolName: ev.step.toolName,
            localFastPath: ev.step.localFastPath,
            tokensUsed: ev.step.tokensUsed,
          });
        }
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Start en maak af.',
      mode: 'browser',
    });

    // 1. Cookie banner handled with 0 tokens before LLM call 0
    expect(streamedSteps[0]).toEqual({
      toolName: 'local_fast_path',
      localFastPath: true,
      tokensUsed: 0,
    });
    expect(JSON.stringify(capturedPayloads[0])).toContain('Lange Vragenlijst');

    // 2. Completeness guard scrolled down and blocked first premature click on [12]
    expect(scrollLogs).toContain('down');
    expect(JSON.stringify(capturedPayloads[1])).toContain('[COMPLETENESS GUARD]');
    expect(typedValues).toContain('Prima service en snelle site.');

    // 3. Adaptive auto-advance used waitForPageTransition and skipped redundant click on [21]
    expect(waitTransitionCalls.length).toBeGreaterThanOrEqual(1);
    expect(clickedIds).toContain(20);
    expect(clickedIds).not.toContain(21);
  });

  it('detects delayed post-batch popup tabs, retries initial about:blank loads, and marks (ACTIEF) in [TABBLADEN]', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    interface SimTab {
      id: string;
      url: string;
      title: string;
      step: number;
    }

    const tabs: SimTab[] = [
      { id: 'tab-portal', url: 'https://panel.local/offers', title: 'Panel Dashboard', step: 0 },
    ];
    let activeTabId = 'tab-portal';
    let delayedResolveAt = 0;

    const makeDriverFor = (tabId: string): CdpDriverLike => ({
      async captureSnapshot(): Promise<DomSnapshot> {
        const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];
        if (tab.url === 'about:blank') {
          return {
            url: 'about:blank',
            title: 'Nieuw tabblad',
            viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 },
            headings: [],
            alerts: [],
            textBlocks: [],
            matrixGroups: [],
            elements: [],
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            hasLoginForm: false,
            fingerprint: `fp-${tab.id}-blank`,
            capturedAt: Date.now(),
          };
        }
        if (tab.step >= 1 && tab.id === 'tab-survey') {
          return {
            url: 'https://survey-delayed.local/bedankt',
            title: 'Bedankt voor je deelname!',
            viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 },
            headings: ['Bedankt voor het invullen!'],
            alerts: [],
            textBlocks: ['De enquête is afgerond.'],
            matrixGroups: [],
            elements: [],
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            hasLoginForm: false,
            fingerprint: `fp-${tab.id}-done`,
            capturedAt: Date.now(),
          };
        }
        return {
          url: tab.url,
          title: tab.title,
          viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
          headings: [tab.id === 'tab-portal' ? 'Beschikbare Enquêtes' : 'Enquête Vraag 1'],
          alerts: [],
          textBlocks: [tab.id === 'tab-portal' ? 'Klik Start om een nieuwe tab te openen' : 'Bent u tevreden?'],
          matrixGroups: [],
          elements:
            tab.id === 'tab-portal'
              ? [{ id: 99, tag: 'button', label: 'Start Enquête', rect: { x: 50, y: 120, w: 140, h: 36 } }]
              : [
                  { id: 10, tag: 'input', type: 'radio', label: 'Zeer tevreden', rect: { x: 50, y: 100, w: 180, h: 28 } },
                  { id: 11, tag: 'button', label: 'Volgende', rect: { x: 50, y: 160, w: 120, h: 36 } },
                ],
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          hasLoginForm: false,
          fingerprint: `fp-${tab.id}-${tab.url}-${tab.step}`,
          capturedAt: Date.now(),
        };
      },
      async clickElement(id) {
        if (id === 99 && activeTabId === 'tab-portal') {
          // Simulate delayed SPA window.open('about:blank') firing after pacing sleep inside post-batch settle
          setTimeout(() => {
            tabs.push({ id: 'tab-survey', url: 'about:blank', title: 'Nieuw tabblad', step: 0 });
            activeTabId = 'tab-survey';
            delayedResolveAt = Date.now() + 90;
          }, 150);
        } else {
          const cur = tabs.find((t) => t.id === activeTabId);
          if (cur) {
            cur.step++;
            if (cur.id === 'tab-survey' && id === 11) {
              cur.url = 'https://survey-delayed.local/bedankt';
              cur.title = 'Bedankt voor je deelname!';
            }
          }
        }
      },
      async clickByText(t) {
        return t;
      },
      async typeElement() {},
      async selectOption(_i, v) {
        return v;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('x').toString('base64');
      },
      async hideCursorOverlay() {},
    });

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => tabs.find((t) => t.id === activeTabId)?.url ?? 'about:blank',
      getActiveTabId: () => activeTabId,
      listTabs: () =>
        tabs.map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          loading: false,
          canGoBack: false,
          canGoForward: false,
        })),
      openTab: async (_a, u = 'about:blank') => {
        const id = `tab-${tabs.length + 1}`;
        tabs.push({ id, url: u, title: u, step: 0 });
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      switchTab: (_a, id) => {
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      closeTab: (_a, id) => {
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx >= 0) tabs.splice(idx, 1);
        activeTabId = tabs[Math.max(0, idx - 1)]?.id ?? 'tab-portal';
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      navigate: async (_a, u) => u,
      waitForLoad: async () => {
        const cur = tabs.find((t) => t.id === activeTabId);
        if (cur?.id === 'tab-survey' && cur.url === 'about:blank') {
          const wait = Math.max(20, delayedResolveAt - Date.now());
          await new Promise((r) => setTimeout(r, wait));
          cur.url = 'https://survey-delayed.local/q1';
          cur.title = 'Externe Enquête';
        }
      },
      hideAllCursors: async () => {},
      getCdpDriver: () => makeDriverFor(activeTabId),
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'delay_click',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Start externe enquête',
                        actions: [{ type: 'click', element_id: 99 }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'delay_answer_q1',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Vraag 1 in nieuw tabblad beantwoorden',
                        actions: [
                          { type: 'click', element_id: 10 },
                          { type: 'click', element_id: 11 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 2) {
        return {
          model,
          usage: { prompt_tokens: 220, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'delay_done',
                    type: 'function',
                    function: {
                      name: 'finish_task',
                      arguments: JSON.stringify({ summary: 'Vertraagde popup enquête afgerond!' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 200, completion_tokens: 15 },
        choices: [{ message: { role: 'assistant', content: 'Klaar.' } }],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const created = dataStore.createAgent({ name: 'Delay Tab Agent', role: 'Tester', speedMode: 'fast' });
    const chats = dataStore.listChats(created.profile.id);
    const doneMsgs: string[] = [];

    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done' && ev.message?.content) doneMsgs.push(ev.message.content);
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Open de vertraagde enquête en rond af.',
      mode: 'browser',
    });

    const turn1Str = JSON.stringify(capturedPayloads[1]);
    expect(turn1Str).toContain('[NIEUW TABBLAD GEOPEND]');
    expect(turn1Str).toContain('[TABBLADEN (2)]');
    expect(turn1Str).toContain('tab-survey (ACTIEF)');
    expect(turn1Str).toContain('https://survey-delayed.local/q1');
    expect(doneMsgs[0]).toBe('Vertraagde popup enquête afgerond!');
  });

  it('prevents premature text-only stop on empty about:blank tab when portal tab is still open and supports tab_manage close without tab_id', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const tabs = [
      { id: 'tab-portal', url: 'https://panel.local/dashboard', title: 'Panel Dashboard' },
      { id: 'tab-blank', url: 'about:blank', title: 'Nieuw tabblad' },
    ];
    let activeTabId = 'tab-blank';
    const closedIds: string[] = [];

    const driverFor = (id: string): CdpDriverLike => ({
      async captureSnapshot(): Promise<DomSnapshot> {
        const cur = tabs.find((t) => t.id === id) ?? tabs[0];
        if (cur.url === 'about:blank') {
          return {
            url: 'about:blank',
            title: 'Nieuw tabblad',
            viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 },
            headings: [],
            alerts: [],
            textBlocks: [],
            matrixGroups: [],
            elements: [],
            blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
            hasLoginForm: false,
            fingerprint: `fp-${cur.id}-empty`,
            capturedAt: Date.now(),
          };
        }
        return {
          url: cur.url,
          title: cur.title,
          viewport: { width: 1280, height: 800, scrollY: 0, scrollHeight: 900 },
          headings: ['Bedankt — Panel Overzicht'],
          alerts: [],
          textBlocks: ['Terug op het portaal.'],
          matrixGroups: [],
          elements: [],
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          hasLoginForm: false,
          fingerprint: `fp-${cur.id}-portal`,
          capturedAt: Date.now(),
        };
      },
      async clickElement() {},
      async clickByText(t) {
        return t;
      },
      async typeElement() {},
      async selectOption(_i, v) {
        return v;
      },
      async setChecked() {},
      async setSliderValue() {},
      async dragAndDrop() {},
      async hoverElement() {},
      async pressKey() {},
      async scroll() {},
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async captureScreenshot() {
        return Buffer.from('x').toString('base64');
      },
      async hideCursorOverlay() {},
    });

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => tabs.find((t) => t.id === activeTabId)?.url ?? 'about:blank',
      getActiveTabId: () => activeTabId,
      listTabs: () =>
        tabs.map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          loading: false,
          canGoBack: false,
          canGoForward: false,
        })),
      openTab: async (_a, u = 'about:blank') => {
        const id = `tab-${tabs.length + 1}`;
        tabs.push({ id, url: u, title: u });
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      switchTab: (_a, id) => {
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      closeTab: (_a, id) => {
        closedIds.push(id);
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx >= 0) tabs.splice(idx, 1);
        activeTabId = tabs[Math.max(0, idx - 1)]?.id ?? 'tab-portal';
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      navigate: async (_a, u) => u,
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => driverFor(activeTabId),
    };

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        // LLM wrongly tries to give up with plain text because active tab is about:blank
        return {
          model,
          usage: { prompt_tokens: 180, completion_tokens: 15 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Het tabblad is about:blank en ik kan niet verder.',
              },
            },
          ],
        };
      }
      if (idx === 1) {
        // After nudge, LLM calls tab_manage(action="close") WITHOUT tab_id -> closes active blank tab
        return {
          model,
          usage: { prompt_tokens: 200, completion_tokens: 15 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'close_active_blank',
                    type: 'function',
                    function: {
                      name: 'tab_manage',
                      arguments: JSON.stringify({ action: 'close' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 200, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'back_on_portal_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Leeg tabblad gesloten en terug op portaal.' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const created = dataStore.createAgent({ name: 'Blank Guard Agent', role: 'Tester', speedMode: 'fast' });
    const chats = dataStore.listChats(created.profile.id);
    const doneMsgs: string[] = [];

    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done' && ev.message?.content) doneMsgs.push(ev.message.content);
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Ga verder op het portaal.',
      mode: 'browser',
    });

    expect(JSON.stringify(capturedPayloads[1])).toContain('[NIET STOPPEN OP LEEG TABBLAD!]');
    expect(closedIds).toEqual(['tab-blank']);
    expect(JSON.stringify(capturedPayloads[2])).toContain('https://panel.local/dashboard');
    expect(doneMsgs[0]).toBe('Leeg tabblad gesloten en terug op portaal.');
  });

  it('completes Pawns.app survey on shared Android phone with Zero-Leak Vault, auto-screenshot on visual WebView, active-survey finish guard, and lease release', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const pawnsSecretPw = 'SUPER_SECRET_PAWNS_PW_991';
    const cred = vaultStore.saveCredential({
      title: 'Pawns.app Account',
      domains: ['com.iproyal.android', 'pawns.app'],
      username: 'joep@pawns.local',
      password: pawnsSecretPw,
      scope: 'all',
      allowedAgentIds: [],
    });

    const mkEl = (
      id: number,
      role: AndroidUiSnapshot['elements'][number]['role'],
      label: string,
      y: number,
      isPassword = false
    ): AndroidUiSnapshot['elements'][number] => ({
      id,
      role,
      label,
      text: label,
      contentDesc: '',
      resourceId: `com.iproyal.android:id/el_${id}`,
      className: role === 'button' ? 'android.widget.Button' : 'android.widget.EditText',
      packageName: 'com.iproyal.android',
      bounds: { x: 80, y, w: 920, h: 100, cx: 540, cy: y + 50 },
      clickable: true,
      checked: false,
      focused: false,
      scrollable: false,
      isPassword,
      enabled: true,
    });

    type AndroidPhase = 'home' | 'login' | 'offer' | 'webview_visual' | 'question' | 'done';
    let phase: AndroidPhase = 'home';
    const injectedAndroidSecrets: Array<{ username: string; password: string }> = [];
    const tappedCoords: Array<{ x: number; y: number }> = [];

    const makeAndroidSnapshot = (): AndroidUiSnapshot => {
      if (phase === 'login') {
        return {
          packageName: 'com.iproyal.android',
          activityName: 'LoginActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          elements: [
            mkEl(1, 'input', 'E-mail', 550, false),
            mkEl(2, 'password', '••••••', 710, true),
            mkEl(3, 'button', 'Inloggen', 880, false),
          ],
          textBlocks: ['Log in op Pawns.app'],
          hasScrollable: false,
          hasWebView: false,
          visualOnly: false,
          fingerprint: 'pawns-login',
          capturedAt: Date.now(),
        };
      }
      if (phase === 'offer') {
        return {
          packageName: 'com.iproyal.android',
          activityName: 'SurveysActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          elements: [mkEl(1, 'button', 'Start Enquête €0,85', 900)],
          textBlocks: ['Beschikbare enquêtes'],
          hasScrollable: true,
          hasWebView: false,
          visualOnly: false,
          fingerprint: 'pawns-offer',
          capturedAt: Date.now(),
        };
      }
      if (phase === 'webview_visual') {
        return {
          packageName: 'com.iproyal.android',
          activityName: 'SurveyWebViewActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          elements: [],
          textBlocks: [],
          hasScrollable: true,
          hasWebView: true,
          visualOnly: true,
          fingerprint: 'pawns-webview-visual',
          capturedAt: Date.now(),
        };
      }
      if (phase === 'question') {
        return {
          packageName: 'com.iproyal.android',
          activityName: 'SurveyWebViewActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          elements: [
            mkEl(1, 'radio', 'Spotify', 780),
            mkEl(2, 'button', 'Volgende', 1360),
          ],
          textBlocks: ['Welke muziek stream je het meest?'],
          hasScrollable: false,
          hasWebView: false,
          visualOnly: false,
          fingerprint: 'pawns-question-1',
          capturedAt: Date.now(),
        };
      }
      if (phase === 'done') {
        return {
          packageName: 'com.iproyal.android',
          activityName: 'RewardActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          elements: [mkEl(1, 'button', 'Sluiten', 1200)],
          textBlocks: ['Bedankt voor het invullen! Je hebt €0,85 verdiend.'],
          hasScrollable: false,
          hasWebView: false,
          visualOnly: false,
          fingerprint: 'pawns-done',
          capturedAt: Date.now(),
        };
      }
      return {
        packageName: 'com.google.android.apps.nexuslauncher',
        screenWidth: 1080,
        screenHeight: 2400,
        elements: [],
        textBlocks: ['Startscherm'],
        hasScrollable: false,
        hasWebView: false,
        visualOnly: true,
        fingerprint: 'android-home',
        capturedAt: Date.now(),
      };
    };

    const mockAndroidDriver = {
      serial: 'emulator-5554',
      async getScreenSize() {
        return { width: 1080, height: 2400 };
      },
      async captureUiSnapshot() {
        return makeAndroidSnapshot();
      },
      async captureScreenshot() {
        return {
          base64: Buffer.from('android-fake-jpeg').toString('base64'),
          mimeType: 'image/jpeg' as const,
          width: 640,
          height: 1422,
        };
      },
      async openApp(appOrPkg: string) {
        if (/pawns/i.test(appOrPkg) || appOrPkg === 'com.iproyal.android') {
          phase = 'login';
          return { packageName: 'com.iproyal.android', openedPlayStore: false };
        }
        return { packageName: appOrPkg, openedPlayStore: false };
      },
      async openPlayStore() {},
      async openUrl() {},
      async listInstalledApps() {
        return [{ packageName: 'com.iproyal.android', label: 'Pawns.app' }];
      },
      async readNotifications() {
        return [];
      },
      async fillCredentialLocally(opts: { username: string; password: string }) {
        injectedAndroidSecrets.push({ username: opts.username, password: opts.password });
        phase = 'offer';
        return { filledUsername: true, filledPassword: true, submitted: true };
      },
      async tap(x: number, y: number) {
        tappedCoords.push({ x, y });
        if (phase === 'offer') {
          phase = 'webview_visual';
        } else if (phase === 'webview_visual') {
          phase = 'question';
        } else if (phase === 'question' && y >= 1300) {
          phase = 'done';
        }
      },
      async longPress() {},
      async swipe() {},
      async scroll() {},
      async typeText() {},
      async pressKey() {},
    } as unknown as AndroidDriver;

    const androidManager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver: mockAndroidDriver,
    });

    const { url, capturedPayloads } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 300, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_0',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Open Pawns.app op gedeelde telefoon',
                        actions: [{ type: 'open_app', app: 'Pawns.app' }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 300, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_1',
                    type: 'function',
                    function: {
                      name: 'android_fill_credential',
                      arguments: JSON.stringify({
                        vault_id: cred.id,
                        username_element_id: 1,
                        password_element_id: 2,
                        submit_element_id: 3,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 2) {
        return {
          model,
          usage: { prompt_tokens: 280, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_2',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Start beschikbare Pawns enquête',
                        actions: [{ type: 'tap', element_id: 1 }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 3) {
        return {
          model,
          usage: { prompt_tokens: 500, completion_tokens: 25 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_3',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Tik op visuele kaart in WebView',
                        actions: [{ type: 'tap', x: 540, y: 900 }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 4) {
        // Attempt premature finish while an active radio+Volgende survey question is visible
        return {
          model,
          usage: { prompt_tokens: 250, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_premature',
                    type: 'function',
                    function: {
                      name: 'finish_task',
                      arguments: JSON.stringify({ summary: 'Halverwege gestopt.' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 5) {
        return {
          model,
          usage: { prompt_tokens: 280, completion_tokens: 30 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'a_tc_5',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Kies Spotify en druk op Volgende',
                        actions: [
                          { type: 'tap_text', text: 'Spotify' },
                          { type: 'tap_text', text: 'Volgende' },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 250, completion_tokens: 20 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'a_tc_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Pawns.app enquête afgerond voor €0,85.' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'MockVision',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['gpt-4o'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'gpt-4o' });
    const created = dataStore.createAgent({
      name: 'Mobiele Agent',
      role: 'Pawns Survey Specialist',
      speedMode: 'fast',
      strongModel: 'gpt-4o',
    });
    const chats = dataStore.listChats(created.profile.id);
    const mockBrowser = makeMockBrowser();
    const doneMsgs: string[] = [];

    const orch = new AgentOrchestrator(
      dataStore,
      vaultStore,
      mockBrowser.backend,
      {
        onChatStream: (ev) => {
          if (ev.type === 'done' && ev.message?.content) doneMsgs.push(ev.message.content);
        },
        onAgentStatus: () => {},
        onMemoryUpdated: () => {},
        onTokenUsage: () => {},
      },
      androidManager
    );

    await orch.sendMessage({
      agentId: created.profile.id,
      chatId: chats[0].id,
      content: 'Open Pawns.app op de gedeelde telefoon, log in en maak een enquête af.',
      mode: 'browser',
    });

    // Zero-Leak: secret never sent to LLM or emitted in reply
    expect(JSON.stringify(capturedPayloads)).not.toContain(pawnsSecretPw);
    expect(doneMsgs.join(' ')).not.toContain(pawnsSecretPw);
    expect(injectedAndroidSecrets).toEqual([
      { username: 'joep@pawns.local', password: pawnsSecretPw },
    ]);

    // Turn after visual-only WebView attached high-detail Android screenshot
    expect(JSON.stringify(capturedPayloads[3])).toContain('image_url');
    // Premature finish_task on active Android survey was rejected
    expect(JSON.stringify(capturedPayloads[5])).toContain('STOPPEN GEWEIGERD');
    // Final completion message & lease released
    expect(doneMsgs[0]).toBe('Pawns.app enquête afgerond voor €0,85.');
    expect(androidManager.getStatus().leaseOwnerAgentId).toBeNull();

    androidManager.destroy();
  });

  it('serializes two concurrent agents sharing one virtual Android phone in FIFO lease order', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const timeline: string[] = [];
    let androidManager!: SharedAndroidManager;

    const makeScreenSnap = (pkg: string): AndroidUiSnapshot => ({
      packageName: pkg,
      screenWidth: 1080,
      screenHeight: 2400,
      elements: [
        {
          id: 1,
          role: 'button',
          label: 'OK',
          text: 'OK',
          contentDesc: '',
          resourceId: `${pkg}:id/ok`,
          className: 'android.widget.Button',
          packageName: pkg,
          bounds: { x: 400, y: 1200, w: 280, h: 90, cx: 540, cy: 1245 },
          clickable: true,
          checked: false,
          focused: false,
          scrollable: false,
          isPassword: false,
          enabled: true,
        },
      ],
      textBlocks: [`App ${pkg}`],
      hasScrollable: false,
      hasWebView: false,
      visualOnly: false,
      fingerprint: `fp-${pkg}`,
      capturedAt: Date.now(),
    });

    let activePkg = 'com.android.launcher';
    const sharedDriver = {
      serial: 'emulator-5554',
      async getScreenSize() {
        return { width: 1080, height: 2400 };
      },
      async captureUiSnapshot() {
        return makeScreenSnap(activePkg);
      },
      async captureScreenshot() {
        return {
          base64: Buffer.from('jpeg').toString('base64'),
          mimeType: 'image/jpeg' as const,
          width: 480,
          height: 1066,
        };
      },
      async openApp(appOrPkg: string) {
        const pkg = /pawns/i.test(appOrPkg) ? 'com.iproyal.android' : 'com.whatsapp';
        const ownerAtStart = androidManager.getStatus().leaseOwnerAgentId;
        timeline.push(`driver-start:${pkg}:${ownerAtStart}`);
        activePkg = pkg;
        if (pkg === 'com.iproyal.android') {
          await new Promise((r) => setTimeout(r, 90));
        }
        const ownerAtEnd = androidManager.getStatus().leaseOwnerAgentId;
        timeline.push(`driver-end:${pkg}:${ownerAtEnd}`);
        return { packageName: pkg, openedPlayStore: false };
      },
      async openPlayStore() {},
      async openUrl() {},
      async listInstalledApps() {
        return [];
      },
      async readNotifications() {
        return [];
      },
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async tap() {},
      async longPress() {},
      async swipe() {},
      async scroll() {},
      async typeText() {},
      async pressKey() {},
    } as unknown as AndroidDriver;

    androidManager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver: sharedDriver,
    });

    let alphaTurns = 0;
    let betaTurns = 0;
    const { url } = await startMockOpenAIServer((body) => {
      const model = String(body.model);
      const serialized = JSON.stringify(body.messages);
      const isAlpha = serialized.includes('ALPHA_PHONE_TASK');

      if (isAlpha) {
        alphaTurns++;
        if (alphaTurns === 1) {
          return {
            model,
            usage: { prompt_tokens: 150, completion_tokens: 20 },
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'alpha_open',
                      type: 'function',
                      function: {
                        name: 'android_actions',
                        arguments: JSON.stringify({
                          actions: [{ type: 'open_app', app: 'Pawns.app' }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        return {
          model,
          usage: { prompt_tokens: 120, completion_tokens: 15 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'alpha_done',
                    type: 'function',
                    function: {
                      name: 'finish_task',
                      arguments: JSON.stringify({ summary: 'Alpha klaar' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }

      betaTurns++;
      if (betaTurns === 1) {
        return {
          model,
          usage: { prompt_tokens: 150, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'beta_open',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        actions: [{ type: 'open_app', app: 'WhatsApp' }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 120, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'beta_done',
                  type: 'function',
                  function: {
                    name: 'finish_task',
                    arguments: JSON.stringify({ summary: 'Beta klaar' }),
                  },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });

    const alpha = dataStore.createAgent({ name: 'Agent Alpha', role: 'Mobile 1', speedMode: 'fast' });
    const beta = dataStore.createAgent({ name: 'Agent Beta', role: 'Mobile 2', speedMode: 'fast' });
    const alphaChats = dataStore.listChats(alpha.profile.id);
    const betaChats = dataStore.listChats(beta.profile.id);

    const mockBrowser = makeMockBrowser();
    const orch = new AgentOrchestrator(
      dataStore,
      vaultStore,
      mockBrowser.backend,
      {
        onChatStream: (ev) => {
          if (ev.type === 'done' && ev.agentId) {
            timeline.push(`agent-done:${ev.agentId}`);
          }
        },
        onAgentStatus: () => {},
        onMemoryUpdated: () => {},
        onTokenUsage: () => {},
      },
      androidManager
    );

    const runAlpha = orch.sendMessage({
      agentId: alpha.profile.id,
      chatId: alphaChats[0].id,
      content: 'ALPHA_PHONE_TASK: Open Pawns.app op de gedeelde telefoon.',
      mode: 'browser',
    });

    await new Promise((r) => setTimeout(r, 25));

    const runBeta = orch.sendMessage({
      agentId: beta.profile.id,
      chatId: betaChats[0].id,
      content: 'BETA_PHONE_TASK: Open WhatsApp op de gedeelde telefoon.',
      mode: 'browser',
    });

    await Promise.all([runAlpha, runBeta]);

    const alphaStart = timeline.indexOf(`driver-start:com.iproyal.android:${alpha.profile.id}`);
    const alphaEnd = timeline.indexOf(`driver-end:com.iproyal.android:${alpha.profile.id}`);
    const alphaDone = timeline.indexOf(`agent-done:${alpha.profile.id}`);
    const betaStart = timeline.indexOf(`driver-start:com.whatsapp:${beta.profile.id}`);
    const betaEnd = timeline.indexOf(`driver-end:com.whatsapp:${beta.profile.id}`);

    expect(alphaStart).toBeGreaterThanOrEqual(0);
    expect(alphaEnd).toBeGreaterThan(alphaStart);
    expect(alphaDone).toBeGreaterThan(alphaEnd);
    expect(betaStart).toBeGreaterThan(alphaEnd);
    expect(betaEnd).toBeGreaterThan(betaStart);
    expect(androidManager.getStatus().leaseOwnerAgentId).toBeNull();

    androidManager.destroy();
  });

  it('does not trigger Completeness Guard when unselected sibling radios of an answered group sit below the fold', () => {
    const snap: DomSnapshot = {
      url: 'https://survey.local/q-single-radio',
      title: 'Kies smaak',
      viewport: {
        width: 785,
        height: 760,
        clientHeight: 760,
        scrollY: 0,
        scrollHeight: 1120,
        remainingBelowPx: 360,
      },
      headings: ['Welke smaak verkiest u?'],
      alerts: [],
      textBlocks: ['Kies één antwoord.'],
      matrixGroups: [],
      elements: [
        {
          id: 1,
          tag: 'input',
          type: 'radio',
          groupName: 'flavor',
          questionContext: 'Welke smaak verkiest u?',
          label: 'Chocomel',
          checked: false,
          viewportPos: 'visible',
          rect: { x: 40, y: 200, w: 20, h: 20 },
        },
        {
          id: 2,
          tag: 'input',
          type: 'radio',
          groupName: 'flavor',
          questionContext: 'Welke smaak verkiest u?',
          label: 'Aardbei',
          checked: false,
          viewportPos: 'below',
          rect: { x: 40, y: 920, w: 20, h: 20 },
        },
        {
          id: 3,
          tag: 'button',
          label: 'Volgende',
          viewportPos: 'visible',
          rect: { x: 40, y: 340, w: 120, h: 36 },
        },
      ],
      hasLoginForm: false,
      belowFoldInteractiveCount: 1,
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      fingerprint: 'radio-fold-fp',
      capturedAt: Date.now(),
    };

    const guard = findUnaddressedPageWork(
      snap,
      [
        { type: 'click', elementId: 1 },
        { type: 'click', elementId: 3 },
      ],
      1
    );
    expect(guard).toBeNull();

    // Still catches genuine unanswered textarea/checkbox below the fold
    const snapWithTextarea: DomSnapshot = {
      ...snap,
      elements: [
        ...snap.elements,
        {
          id: 4,
          tag: 'textarea',
          label: 'Toelichting',
          viewportPos: 'below',
          rect: { x: 40, y: 1020, w: 300, h: 80 },
        },
      ],
      belowFoldInteractiveCount: 2,
    };
    const guardWithTextarea = findUnaddressedPageWork(
      snapWithTextarea,
      [
        { type: 'click', elementId: 1 },
        { type: 'click', elementId: 3 },
      ],
      1
    );
    expect(guardWithTextarea?.shouldScrollDown).toBe(true);
  });

  it('deduplicates repeated alerts and matrices in shouldEnableDeepSeekThinking', () => {
    const snap: DomSnapshot = {
      url: 'https://survey.local/matrix',
      title: 'Matrix',
      viewport: { width: 785, height: 760, scrollY: 0, scrollHeight: 760 },
      headings: ['Beoordeling'],
      alerts: ['Selecteer een optie'],
      textBlocks: ['Vul elk item in.'],
      matrixGroups: [
        {
          title: 'Merken',
          columns: ['1', '2', '3', '4', '5'],
          rows: [
            { label: 'KIA', optionIds: [1, 2, 3, 4, 5] },
            { label: 'NS', optionIds: [6, 7, 8, 9, 10] },
            { label: 'ANWB', optionIds: [11, 12, 13, 14, 15] },
            { label: 'Rabobank', optionIds: [16, 17, 18, 19, 20] },
          ],
        },
      ],
      elements: [{ id: 1, tag: 'input', type: 'radio', label: '1', rect: { x: 10, y: 10, w: 16, h: 16 } }],
      hasLoginForm: false,
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      fingerprint: 'm-fp',
      capturedAt: Date.now(),
    };

    expect(shouldEnableDeepSeekThinking(snap, { stuckCount: 0 })).toBe(true);
    expect(
      shouldEnableDeepSeekThinking(snap, {
        stuckCount: 0,
        prevAlertsKey: 'Selecteer een optie',
        seenMatrixKey: 'Merken:4',
      })
    ).toBe(false);
    expect(
      shouldEnableDeepSeekThinking(snap, {
        stuckCount: 1,
        prevAlertsKey: 'Selecteer een optie',
        seenMatrixKey: 'Merken:4',
      })
    ).toBe(true);
  });

  it('classifies transient blank/loading screens separately from completed or error pages', () => {
    const base: DomSnapshot = {
      url: 'about:blank',
      title: '',
      viewport: { width: 785, height: 760, scrollY: 0, scrollHeight: 760 },
      headings: [],
      alerts: [],
      textBlocks: [],
      matrixGroups: [],
      elements: [],
      hasLoginForm: false,
      blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
      fingerprint: 'fp',
      capturedAt: Date.now(),
    };

    expect(isTransientLoadingSnapshot(base)).toBe(true);
    expect(
      isTransientLoadingSnapshot({
        ...base,
        url: 'https://router.local/wait',
        textBlocks: ['Even geduld, we sturen u door naar het onderzoek...'],
      })
    ).toBe(true);
    expect(
      isTransientLoadingSnapshot({
        ...base,
        url: 'https://survey.local/done',
        headings: ['Bedankt voor het invullen!'],
        textBlocks: ['Survey completed.'],
      })
    ).toBe(false);
    expect(
      isTransientLoadingSnapshot({
        ...base,
        url: 'https://survey.local/err',
        headings: ['Error 404 - Page not found'],
      })
    ).toBe(false);
  });

  it('coerces string element_id in batch_actions, routes click(text) to clickByText, and surfaces rejected card memory', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const tabs: Array<{ id: string; url: string; title: string }> = [
      { id: 'tab-portal', url: 'https://dashboard.pawns.app/surveys', title: 'Pawns Surveys' },
    ];
    let activeTabId = 'tab-portal';
    const clickedIds: number[] = [];
    const clickTextCalls: string[] = [];

    const makeSnap = (): DomSnapshot => {
      const cur = tabs.find((t) => t.id === activeTabId)!;
      if (cur.id === 'tab-portal') {
        return {
          url: cur.url,
          title: cur.title,
          viewport: { width: 785, height: 760, scrollY: 0, scrollHeight: 760 },
          headings: ['Beschikbare enquêtes'],
          alerts: [],
          textBlocks: ['Kies een enquête'],
          matrixGroups: [],
          elements: [
            { id: 1, tag: 'button', label: '+15% $2.64 Long Earn', rect: { x: 40, y: 120, w: 220, h: 60 } },
            { id: 2, tag: 'button', label: '+15% $1.44 Short Earn', rect: { x: 280, y: 120, w: 220, h: 60 } },
          ],
          hasLoginForm: false,
          blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
          fingerprint: `portal-${tabs.length}`,
          capturedAt: Date.now(),
        };
      }
      return {
        url: cur.url,
        title: cur.title,
        viewport: { width: 785, height: 760, scrollY: 0, scrollHeight: 760 },
        headings: ['Helaas, deze enquête past niet bij jouw profiel'],
        alerts: [],
        textBlocks: ['Screenout: je komt niet in aanmerking voor deze enquête.'],
        matrixGroups: [],
        elements: [{ id: 10, tag: 'button', label: 'Continue', rect: { x: 40, y: 200, w: 120, h: 36 } }],
        hasLoginForm: false,
        blockers: { captchaDetected: false, twoFactorDetected: false, paymentFormDetected: false, reasons: [] },
        fingerprint: 'screenout-fp',
        capturedAt: Date.now(),
      };
    };

    const driver: CdpDriverLike = {
      captureSnapshot: async () => makeSnap(),
      clickElement: async (id) => {
        clickedIds.push(id);
        if (activeTabId === 'tab-portal' && id === 1) {
          tabs.push({ id: 'tab-survey', url: 'https://samplicio.us/screenout', title: 'Survey' });
          activeTabId = 'tab-survey';
        }
      },
      clickByText: async (text) => {
        clickTextCalls.push(text);
        return text;
      },
      typeElement: async () => {},
      selectOption: async (_id, val) => val,
      setChecked: async () => {},
      setSliderValue: async () => {},
      dragAndDrop: async () => {},
      hoverElement: async () => {},
      pressKey: async () => {},
      scroll: async () => {},
      fillCredentialLocally: async () => ({ filledUsername: true, filledPassword: true, submitted: false }),
      captureScreenshot: async () => Buffer.from('x').toString('base64'),
      hideCursorOverlay: async () => {},
    };

    const backend: BrowserBackend = {
      ensureSession() {},
      getCurrentUrl: () => tabs.find((t) => t.id === activeTabId)?.url ?? 'about:blank',
      listTabs: () =>
        tabs.map((t) => ({
          id: t.id,
          url: t.url,
          title: t.title,
          loading: false,
          canGoBack: false,
          canGoForward: false,
        })),
      getActiveTabId: () => activeTabId,
      openTab: async (_a, u = 'about:blank') => {
        const id = `tab-${tabs.length + 1}`;
        tabs.push({ id, url: u, title: 'New' });
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      switchTab: (_a, id) => {
        activeTabId = id;
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      closeTab: (_a, id) => {
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx >= 0) tabs.splice(idx, 1);
        activeTabId = tabs[Math.max(0, idx - 1)]?.id ?? 'tab-portal';
        return { tabs: backend.listTabs('a'), activeTabId };
      },
      navigate: async (_a, u) => u,
      waitForLoad: async () => {},
      hideAllCursors: async () => {},
      getCdpDriver: () => driver,
    };

    const sawRejectedCardWarning: boolean[] = [];
    const { url } = await startMockOpenAIServer((body, idx) => {
      const model = String(body.model);
      const msgsText = JSON.stringify(body.messages);
      if (idx === 0) {
        return {
          model,
          usage: { prompt_tokens: 100, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c_str_id',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        note: 'Klik duurste enquête met string element_id en text fallback',
                        actions: [
                          { type: 'click', text: 'Banner negeren' },
                          { type: 'click', element_id: '1' },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 1) {
        return {
          model,
          usage: { prompt_tokens: 100, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c_close_tab',
                    type: 'function',
                    function: {
                      name: 'tab_manage',
                      arguments: JSON.stringify({ action: 'close' }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      if (idx === 2) {
        sawRejectedCardWarning.push(
          msgsText.includes('[AL GEPROBEERDE / AFGEWEZEN ENQUÊTES — SLA DEZE OVER]') &&
            msgsText.includes('+15% $2.64 Long Earn')
        );
        return {
          model,
          usage: { prompt_tokens: 100, completion_tokens: 20 },
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c_unknown',
                    type: 'function',
                    function: {
                      name: 'batch_actions',
                      arguments: JSON.stringify({
                        actions: [{ type: 'unknown_op' }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        model,
        usage: { prompt_tokens: 100, completion_tokens: 15 },
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'c_done',
                  type: 'function',
                  function: { name: 'finish_task', arguments: JSON.stringify({ summary: 'Klaar' }) },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const agent = dataStore.createAgent({ name: 'Bram', role: 'Survey', speedMode: 'fast' });
    const chat = dataStore.listChats(agent.profile.id)[0];

    let doneMsg: { steps?: Array<{ summary: string; ok: boolean }> } | undefined;
    const orch = new AgentOrchestrator(dataStore, vaultStore, backend, {
      onChatStream: (ev) => {
        if (ev.type === 'done' && ev.message) doneMsg = ev.message;
      },
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    });

    await orch.sendMessage({
      agentId: agent.profile.id,
      chatId: chat.id,
      content: 'Open enquête en rond af',
      mode: 'browser',
    });

    expect(clickTextCalls).toEqual(['Banner negeren']);
    expect(clickedIds).toEqual([1]);
    expect(sawRejectedCardWarning).toEqual([true]);
    const unknownStep = doneMsg?.steps?.find((s) => s.summary.includes('onbekende actie unknown_op'));
    expect(unknownStep?.ok).toBe(false);
  });

  it('coerces string element_id and value fallback in android_actions type and supports focused-field typing', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    const typedCalls: Array<{ text: string; clear?: boolean; pressEnter?: boolean }> = [];
    const tappedCoords: Array<{ x: number; y: number }> = [];

    const mockSnap: AndroidUiSnapshot = {
      packageName: 'com.example.app',
      screenWidth: 1080,
      screenHeight: 2400,
      elements: [
        {
          id: 1,
          role: 'input',
          label: 'Zoekveld',
          text: '',
          contentDesc: '',
          resourceId: 'com.example.app:id/search',
          className: 'android.widget.EditText',
          packageName: 'com.example.app',
          bounds: { x: 100, y: 300, w: 800, h: 100, cx: 500, cy: 350 },
          clickable: true,
          checked: false,
          focused: true,
          scrollable: false,
          isPassword: false,
          enabled: true,
        },
      ],
      textBlocks: ['Zoeken'],
      hasScrollable: false,
      hasWebView: false,
      visualOnly: false,
      fingerprint: 'search-fp',
      capturedAt: Date.now(),
    };

    const mockDriver = {
      serial: 'emulator-5554',
      async getScreenSize() {
        return { width: 1080, height: 2400 };
      },
      async captureUiSnapshot() {
        return mockSnap;
      },
      async captureScreenshot() {
        return {
          base64: Buffer.from('jpeg').toString('base64'),
          mimeType: 'image/jpeg' as const,
          width: 480,
          height: 1066,
        };
      },
      async openApp() {
        return { packageName: 'com.example.app', openedPlayStore: false };
      },
      async openPlayStore() {},
      async openUrl() {},
      async listInstalledApps() {
        return [];
      },
      async readNotifications() {
        return [];
      },
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async tap(x: number, y: number) {
        tappedCoords.push({ x, y });
      },
      async longPress() {},
      async swipe() {},
      async scroll() {},
      async typeText(text: string, opts?: { clear?: boolean; pressEnter?: boolean }) {
        typedCalls.push({ text, clear: opts?.clear, pressEnter: opts?.pressEnter });
      },
      async pressKey() {},
      dispose() {},
    } as unknown as AndroidDriver;

    const androidManager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver,
    });

    let turn = 0;
    const { url } = await startMockOpenAIServer(() => {
      turn++;
      if (turn === 1) {
        return {
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'c_type_coerced',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Typ zoekopdracht in telefoon',
                        actions: [
                          { type: 'type', element_id: '1', value: 'Hallo', clear: true },
                          { type: 'type', text: ' wereld', press_enter: true },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        choices: [
          {
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  id: 'c_done',
                  type: 'function',
                  function: { name: 'finish_task', arguments: JSON.stringify({ summary: 'Ingevuld' }) },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const agent = dataStore.createAgent({ name: 'Bram', role: 'Phone', speedMode: 'fast' });
    const chat = dataStore.listChats(agent.profile.id)[0];

    const orch = new AgentOrchestrator(dataStore, vaultStore, makeMockBrowser().backend, {
      onChatStream: () => {},
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    }, androidManager);

    await orch.sendMessage({
      agentId: agent.profile.id,
      chatId: chat.id,
      content: 'Typ in de telefoon',
      mode: 'browser',
    });

    expect(tappedCoords).toEqual([{ x: 500, y: 350 }]);
    expect(typedCalls).toEqual([
      { text: 'Hallo', clear: true, pressEnter: false },
      { text: ' wereld', clear: false, pressEnter: true },
    ]);

    androidManager.destroy();
  });

  it('skips uiautomator dump on android_screen screenshot, rejects empty actions, and passes multi-step scroll', async () => {
    const dir = makeTempDir();
    const secretBox = new SecretBox(dir);
    const dataStore = new DataStore(dir, secretBox, false);
    const vaultStore = new VaultStore(dir, secretBox);

    let uiDumpCalls = 0;
    let screenshotCalls = 0;
    let scrolled = false;
    const scrollCalls: Array<{ direction: string; fraction?: number; steps?: number }> = [];

    const makeSnap = (): AndroidUiSnapshot => ({
      packageName: 'com.iproyal.android',
      screenWidth: 1080,
      screenHeight: 2400,
      elements: [
        {
          id: 1,
          role: 'button',
          label: 'Surveys',
          text: 'Surveys',
          contentDesc: '',
          resourceId: 'com.iproyal.android:id/surveys',
          className: 'android.widget.Button',
          packageName: 'com.iproyal.android',
          bounds: { x: 100, y: 200, w: 300, h: 90, cx: 250, cy: 245 },
          clickable: true,
          checked: false,
          focused: false,
          scrollable: true,
          isPassword: false,
          enabled: true,
        },
      ],
      textBlocks: ['Surveys'],
      hasScrollable: true,
      hasWebView: true,
      visualOnly: false,
      fingerprint: scrolled ? 'pawns-list-scrolled-fp' : 'pawns-list-fp',
      capturedAt: Date.now(),
    });

    const mockDriver = {
      serial: 'emulator-5554',
      async getScreenSize() {
        return { width: 1080, height: 2400 };
      },
      async getForegroundApp() {
        return { packageName: 'com.iproyal.android' };
      },
      async captureUiSnapshot() {
        uiDumpCalls++;
        return makeSnap();
      },
      async captureScreenshot() {
        screenshotCalls++;
        return {
          base64: Buffer.from('jpeg').toString('base64'),
          mimeType: 'image/jpeg' as const,
          width: 540,
          height: 1200,
        };
      },
      async openApp() {
        return { packageName: 'com.iproyal.android', openedPlayStore: false };
      },
      async openPlayStore() {},
      async openUrl() {},
      async listInstalledApps() {
        return [];
      },
      async readNotifications() {
        return [];
      },
      async fillCredentialLocally() {
        return { filledUsername: false, filledPassword: false, submitted: false };
      },
      async tap() {},
      async longPress() {},
      async swipe() {},
      async scroll(direction: 'up' | 'down' | 'left' | 'right', fraction?: number, steps?: number) {
        scrolled = true;
        scrollCalls.push({ direction, fraction, steps });
      },
      async typeText() {},
      async pressKey() {},
      dispose() {},
    } as unknown as AndroidDriver;

    const androidManager = new SharedAndroidManager({
      dataDir: dir,
      mockDriver,
    });

    let turn = 0;
    const { url, capturedPayloads } = await startMockOpenAIServer(() => {
      turn++;
      if (turn === 1) {
        return {
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'c_inspect',
                    type: 'function',
                    function: { name: 'android_screen', arguments: JSON.stringify({ action: 'inspect' }) },
                  },
                ],
              },
            },
          ],
        };
      }
      if (turn === 2) {
        return {
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'c_shot',
                    type: 'function',
                    function: { name: 'android_screen', arguments: JSON.stringify({ action: 'screenshot' }) },
                  },
                ],
              },
            },
          ],
        };
      }
      if (turn === 3) {
        return {
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'c_empty',
                    type: 'function',
                    function: { name: 'android_actions', arguments: JSON.stringify({ actions: [] }) },
                  },
                ],
              },
            },
          ],
        };
      }
      if (turn === 4) {
        return {
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'c_scroll2',
                    type: 'function',
                    function: {
                      name: 'android_actions',
                      arguments: JSON.stringify({
                        note: 'Scroll omlaag',
                        actions: [{ type: 'swipe', direction: 'down', steps: 2 }],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        choices: [
          {
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  id: 'c_done',
                  type: 'function',
                  function: { name: 'finish_task', arguments: JSON.stringify({ summary: 'Klaar' }) },
                },
              ],
            },
          },
        ],
      };
    });

    const prov = dataStore.saveProvider({
      name: 'Mock',
      preset: 'custom',
      baseUrl: url,
      apiKey: 'k',
      models: ['worker-mini'],
      enabled: true,
    });
    dataStore.updateSettings({ activeProviderId: prov.id, defaultModel: 'worker-mini' });
    const agent = dataStore.createAgent({ name: 'Bram', role: 'Phone', speedMode: 'fast' });
    const chat = dataStore.listChats(agent.profile.id)[0];

    const orch = new AgentOrchestrator(dataStore, vaultStore, makeMockBrowser().backend, {
      onChatStream: () => {},
      onAgentStatus: () => {},
      onMemoryUpdated: () => {},
      onTokenUsage: () => {},
    }, androidManager);

    await orch.sendMessage({
      agentId: agent.profile.id,
      chatId: chat.id,
      content: 'Check telefoon snelheid',
      mode: 'browser',
    });

    // 1 dump for turn 1 inspect + 1 dump for turn 4 android_actions; 0 dumps for turn 2 screenshot & turn 3 empty actions!
    expect(uiDumpCalls).toBe(2);
    expect(screenshotCalls).toBe(1);
    expect(JSON.stringify(capturedPayloads[2])).toContain('"detail":"low"');
    expect(scrollCalls).toEqual([{ direction: 'down', fraction: 0.68, steps: 2 }]);

    androidManager.destroy();
  });
});


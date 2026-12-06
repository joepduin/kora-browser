import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentOrchestrator,
  type BrowserBackend,
  type CdpDriverLike,
} from '../src/main/agent/AgentOrchestrator';
import type { DomSnapshot } from '../src/main/browser/DomDistiller';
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
});

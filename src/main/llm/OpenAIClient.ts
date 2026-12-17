import type { ModelPricing, ProviderTestResult, TokenUsageStats } from '../../shared/types';
import { computeUsageStats, estimateTokens } from './TokenBudgeter';

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAIContentPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
  name?: string;
  reasoning_content?: string | null;
}

export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: OpenAIMessage[];
  tools?: OpenAIToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  thinking?: 'enabled' | 'disabled';
  customPricing?: Record<string, ModelPricing>;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface ChatCompletionResponse {
  content: string;
  reasoningContent?: string;
  toolCalls: OpenAIToolCall[];
  usage: TokenUsageStats;
  model: string;
}

export function isDeepSeekEndpoint(baseUrl: string, model: string): boolean {
  const cleanUrl = (baseUrl || '').trim();
  const cleanModel = (model || '').trim();
  if (/deepseek\.com/i.test(cleanUrl)) return true;
  if (/openrouter|groq|together|fireworks|localhost:11434/i.test(cleanUrl)) return false;
  return /^(deepseek-flash|deepseek-v4|deepseek-chat|deepseek-reasoner)/i.test(cleanModel);
}

export function modelSupportsVision(baseUrl: string, model: string): boolean {
  const lower = (model || '').trim().toLowerCase();
  if (isDeepSeekEndpoint(baseUrl, model)) {
    if (
      lower === 'deepseek-flash' ||
      lower.includes('deepseek-flash') ||
      lower.includes('v4.1-flash') ||
      lower.includes('vision')
    ) {
      return true;
    }
    if (
      lower.includes('v4-pro') ||
      lower === 'deepseek-chat' ||
      lower === 'deepseek-reasoner' ||
      lower === 'deepseek-v4-flash'
    ) {
      return false;
    }
    return false;
  }

  // Known text-only models on third-party/OpenRouter/Groq endpoints
  if (
    (/llama-3\.[13]-70b|llama-3\.1-8b|mixtral|deepseek-chat-v3|deepseek-v4-pro|\bdeepseek-chat\b|\bdeepseek-reasoner\b/i.test(
      lower
    ) &&
      !lower.includes('vision') &&
      !lower.includes('v4.1-flash'))
  ) {
    return false;
  }

  return true;
}

export function resolveEffectiveModelForRequest(
  baseUrl: string,
  model: string,
  hasImages: boolean
): { model: string; allowImages: boolean; reroutedForVision: boolean } {
  if (!hasImages) {
    return { model, allowImages: true, reroutedForVision: false };
  }
  if (modelSupportsVision(baseUrl, model)) {
    return { model, allowImages: true, reroutedForVision: false };
  }
  if (isDeepSeekEndpoint(baseUrl, model)) {
    return { model: 'deepseek-flash', allowImages: true, reroutedForVision: true };
  }
  return { model, allowImages: false, reroutedForVision: false };
}

function messagesContainImages(messages: OpenAIMessage[]): boolean {
  return messages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((part) => part.type === 'image_url')
  );
}

function sanitizeMessagesForEndpoint(
  messages: OpenAIMessage[],
  useDeepSeek: boolean,
  allowImages: boolean
): OpenAIMessage[] {
  return messages.map((m) => {
    let content = m.content;
    if (!allowImages && Array.isArray(content)) {
      const converted = content.map((part) =>
        part.type === 'image_url'
          ? {
              type: 'text' as const,
              text: '[afbeelding overgeslagen: huidig model ondersteunt geen vision]',
            }
          : part
      );
      content = converted;
    }

    const out: OpenAIMessage = {
      role: m.role,
      content,
    };
    if (m.tool_calls && m.tool_calls.length > 0) out.tool_calls = m.tool_calls;
    if (m.tool_call_id !== undefined) out.tool_call_id = m.tool_call_id;
    if (m.name !== undefined) out.name = m.name;
    if (useDeepSeek && m.role === 'assistant' && m.reasoning_content !== undefined) {
      out.reasoning_content = m.reasoning_content;
    }
    return out;
  });
}

function buildUrl(baseUrl: string, suffix: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

function extractUsage(
  rawUsage: Record<string, unknown> | undefined,
  messages: OpenAIMessage[],
  outputText: string,
  model: string,
  baseUrl: string,
  customPricing?: Record<string, ModelPricing>
): TokenUsageStats {
  if (rawUsage && typeof rawUsage.prompt_tokens === 'number') {
    const details = rawUsage.prompt_tokens_details as Record<string, unknown> | undefined;
    const cached =
      typeof details?.cached_tokens === 'number'
        ? details.cached_tokens
        : typeof rawUsage.prompt_cache_hit_tokens === 'number'
          ? (rawUsage.prompt_cache_hit_tokens as number)
          : 0;
    return computeUsageStats(
      {
        promptTokens: rawUsage.prompt_tokens,
        cachedTokens: cached,
        completionTokens:
          typeof rawUsage.completion_tokens === 'number'
            ? rawUsage.completion_tokens
            : estimateTokens(outputText),
      },
      model,
      baseUrl,
      customPricing
    );
  }

  const promptApprox = messages.reduce((acc, m) => {
    if (typeof m.content === 'string') return acc + estimateTokens(m.content);
    if (Array.isArray(m.content)) {
      return (
        acc +
        m.content.reduce(
          (inner, p) => inner + (p.type === 'text' ? estimateTokens(p.text) : 120),
          0
        )
      );
    }
    return acc;
  }, 0);

  return computeUsageStats(
    {
      promptTokens: promptApprox,
      cachedTokens: 0,
      completionTokens: estimateTokens(outputText),
    },
    model,
    baseUrl,
    customPricing
  );
}

function tryParseFallbackToolCall(content: string): OpenAIToolCall[] {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{') && !trimmed.includes('"tool"')) return [];
  try {
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return [];
    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    const name =
      typeof parsed.tool === 'string'
        ? parsed.tool
        : typeof parsed.name === 'string'
          ? parsed.name
          : null;
    if (!name) return [];
    const argsObj = parsed.arguments ?? parsed.args ?? parsed.parameters ?? {};
    return [
      {
        id: `call_fallback_${Date.now()}`,
        type: 'function',
        function: {
          name,
          arguments: typeof argsObj === 'string' ? argsObj : JSON.stringify(argsObj),
        },
      },
    ];
  } catch {
    return [];
  }
}

export async function requestChatCompletion(
  req: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const endpoint = buildUrl(req.baseUrl, '/chat/completions');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (req.apiKey) {
    headers['Authorization'] = `Bearer ${req.apiKey}`;
  }

  const hasImages = messagesContainImages(req.messages);
  const resolved = resolveEffectiveModelForRequest(req.baseUrl, req.model, hasImages);
  const useDeepSeek = isDeepSeekEndpoint(req.baseUrl, resolved.model);
  const sanitizedMessages = sanitizeMessagesForEndpoint(
    req.messages,
    useDeepSeek,
    resolved.allowImages
  );

  const bodyObj: Record<string, unknown> = {
    model: resolved.model,
    messages: sanitizedMessages,
    stream: Boolean(req.stream),
  };

  if (useDeepSeek && req.thinking) {
    bodyObj.thinking = { type: req.thinking };
    if (req.thinking !== 'enabled') {
      bodyObj.temperature = req.temperature ?? 0.3;
    }
  } else {
    bodyObj.temperature = req.temperature ?? 0.3;
  }

  if (typeof req.maxTokens === 'number') {
    bodyObj.max_tokens = req.maxTokens;
  }
  if (req.tools && req.tools.length > 0) {
    bodyObj.tools = req.tools;
    bodyObj.tool_choice = 'auto';
  }

  const maxAttempts = 3;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (req.signal?.aborted) {
      throw new Error('Geannuleerd door gebruiker.');
    }

    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(new Error('API timeout (90s)')), 90_000);
    const onParentAbort = () => timeoutCtrl.abort(req.signal?.reason);
    if (req.signal) {
      req.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyObj),
        signal: timeoutCtrl.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
          continue;
        }
        throw new Error(`API fout (${res.status}): ${errText.slice(0, 300)}`);
      }

      const contentType = res.headers.get('content-type') || '';

      // Handle SSE streaming response
      if (req.stream && contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let content = '';
        let reasoningContent = '';
        const toolCallAcc = new Map<
          number,
          { id: string; name: string; arguments: string }
        >();
        let rawUsage: Record<string, unknown> | undefined;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as Record<string, unknown>;
              if (parsed.usage && typeof parsed.usage === 'object') {
                rawUsage = parsed.usage as Record<string, unknown>;
              }
              const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
              const delta = choices?.[0]?.delta as Record<string, unknown> | undefined;
              if (!delta) continue;

              if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
                reasoningContent += delta.reasoning_content;
              }

              if (typeof delta.content === 'string' && delta.content.length > 0) {
                content += delta.content;
                req.onDelta?.(delta.content);
              }

              if (Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
                  const idx = typeof tc.index === 'number' ? tc.index : 0;
                  const existing = toolCallAcc.get(idx) ?? {
                    id: (tc.id as string) || `call_${idx}_${Date.now()}`,
                    name: '',
                    arguments: '',
                  };
                  if (typeof tc.id === 'string' && tc.id) existing.id = tc.id;
                  const fn = tc.function as Record<string, unknown> | undefined;
                  if (typeof fn?.name === 'string') existing.name += fn.name;
                  if (typeof fn?.arguments === 'string') existing.arguments += fn.arguments;
                  toolCallAcc.set(idx, existing);
                }
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }

        let toolCalls: OpenAIToolCall[] = Array.from(toolCallAcc.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, tc]) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments },
          }));

        if (toolCalls.length === 0 && req.tools?.length && content) {
          toolCalls = tryParseFallbackToolCall(content);
        }

        return {
          content,
          reasoningContent: reasoningContent || undefined,
          toolCalls,
          usage: extractUsage(
            rawUsage,
            sanitizedMessages,
            content,
            resolved.model,
            req.baseUrl,
            req.customPricing
          ),
          model: resolved.model,
        };
      }

      // Standard JSON response
      const data = (await res.json()) as Record<string, unknown>;
      const choices = data.choices as Array<Record<string, unknown>> | undefined;
      const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
      const content = typeof msg?.content === 'string' ? msg.content : '';
      const reasoningContent =
        typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : '';
      if (content && req.onDelta) {
        req.onDelta(content);
      }

      let toolCalls: OpenAIToolCall[] = [];
      if (Array.isArray(msg?.tool_calls)) {
        toolCalls = (msg.tool_calls as Array<Record<string, unknown>>).map((tc, idx) => {
          const fn = (tc.function as Record<string, unknown>) ?? {};
          return {
            id: (tc.id as string) || `call_${idx}_${Date.now()}`,
            type: 'function',
            function: {
              name: String(fn.name ?? ''),
              arguments:
                typeof fn.arguments === 'string'
                  ? fn.arguments
                  : JSON.stringify(fn.arguments ?? {}),
            },
          };
        });
      }

      if (toolCalls.length === 0 && req.tools?.length && content) {
        toolCalls = tryParseFallbackToolCall(content);
      }

      const returnedModel =
        (typeof data.model === 'string' && data.model) || resolved.model;

      return {
        content,
        reasoningContent: reasoningContent || undefined,
        toolCalls,
        usage: extractUsage(
          data.usage as Record<string, unknown> | undefined,
          sanitizedMessages,
          content,
          returnedModel,
          req.baseUrl,
          req.customPricing
        ),
        model: returnedModel,
      };
    } catch (err) {
      if (req.signal?.aborted) {
        throw new Error('Geannuleerd door gebruiker.');
      }
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
      if (req.signal) {
        req.signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  throw lastError ?? new Error('Onbekende API-fout.');
}

export async function testOpenAIConnection(opts: {
  baseUrl: string;
  apiKey?: string;
}): Promise<ProviderTestResult> {
  const started = Date.now();
  const endpoint = buildUrl(opts.baseUrl, '/models');
  const headers: Record<string, string> = {};
  if (opts.apiKey) {
    headers['Authorization'] = `Bearer ${opts.apiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(endpoint, { headers, signal: controller.signal });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      return {
        ok: false,
        message: `HTTP ${res.status}: ${txt.slice(0, 180)}`,
        latencyMs,
      };
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const rawData = Array.isArray(json?.data) ? json.data : [];
    const models = rawData
      .map((item) =>
        typeof (item as Record<string, unknown>)?.id === 'string'
          ? ((item as Record<string, unknown>).id as string)
          : ''
      )
      .filter(Boolean)
      .slice(0, 40);

    return {
      ok: true,
      message:
        models.length > 0
          ? `Verbonden (${models.length} modellen gevonden in ${latencyMs}ms)`
          : `Verbonden in ${latencyMs}ms`,
      models: models.length > 0 ? models : undefined,
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? `Verbinding mislukt: ${err.message}`
          : 'Verbinding mislukt.',
    };
  } finally {
    clearTimeout(timer);
  }
}

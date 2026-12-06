import { DEFAULT_MODEL_PRICING } from '../../shared/presets';
import type { ModelPricing, TokenUsageStats } from '../../shared/types';

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function resolveModelPricing(
  model: string,
  baseUrl?: string,
  customPricing?: Record<string, ModelPricing>
): ModelPricing {
  if (customPricing && customPricing[model]) {
    return customPricing[model];
  }
  if (baseUrl && /localhost|127\.0\.0\.1|11434|1234/i.test(baseUrl)) {
    return { promptPer1M: 0, cachedPer1M: 0, completionPer1M: 0 };
  }
  if (DEFAULT_MODEL_PRICING[model]) {
    return DEFAULT_MODEL_PRICING[model];
  }
  const lower = model.toLowerCase();
  for (const [key, pricing] of Object.entries(DEFAULT_MODEL_PRICING)) {
    if (lower.includes(key.toLowerCase())) {
      return pricing;
    }
  }
  return { promptPer1M: 0.4, cachedPer1M: 0.1, completionPer1M: 1.6 };
}

export function computeUsageStats(
  raw: {
    promptTokens: number;
    cachedTokens?: number;
    completionTokens: number;
  },
  model: string,
  baseUrl?: string,
  customPricing?: Record<string, ModelPricing>
): TokenUsageStats {
  const promptTokens = Math.max(0, raw.promptTokens);
  const cachedTokens = Math.max(0, Math.min(promptTokens, raw.cachedTokens ?? 0));
  const completionTokens = Math.max(0, raw.completionTokens);
  const uncachedPrompt = Math.max(0, promptTokens - cachedTokens);
  const pricing = resolveModelPricing(model, baseUrl, customPricing);

  const estimatedCostUsd =
    (uncachedPrompt / 1_000_000) * pricing.promptPer1M +
    (cachedTokens / 1_000_000) * pricing.cachedPer1M +
    (completionTokens / 1_000_000) * pricing.completionPer1M;

  return {
    promptTokens,
    cachedTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    estimatedCostUsd,
    llmCalls: 1,
  };
}

export function mergeTokenUsage(
  acc: TokenUsageStats,
  delta: TokenUsageStats
): TokenUsageStats {
  return {
    promptTokens: acc.promptTokens + delta.promptTokens,
    cachedTokens: acc.cachedTokens + delta.cachedTokens,
    completionTokens: acc.completionTokens + delta.completionTokens,
    totalTokens: acc.totalTokens + delta.totalTokens,
    estimatedCostUsd: acc.estimatedCostUsd + delta.estimatedCostUsd,
    llmCalls: acc.llmCalls + delta.llmCalls,
  };
}

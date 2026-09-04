import { CLAUDE_MODELS } from './constants.js';
import { readSub } from '../store.js';

export async function fetchModels(_token, _opts = {}) {
  const models = CLAUDE_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CLAUDE_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(_token, opts = {}) {
  const stored = readSub('claude', opts.home ? { home: opts.home } : {});
  return {
    windows: [
      {
        group: 'Anthropic Claude',
        name: 'Subscription Tier (' + (stored?.subscriptionType || 'Pro') + ')',
        remainingFraction: 1,
        resetTime: null,
      },
      {
        group: 'Anthropic Claude',
        name: 'Usage Window: Active',
        remainingFraction: 1,
        resetTime: null,
      },
    ],
    models: [
      { modelId: 'claude-3-7-sonnet-20250219', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-5-sonnet-20241022', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-5-haiku-20241022', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-opus-20240229', remainingFraction: 1, resetTime: null },
    ],
  };
}

import { CLAUDE_MODELS } from './constants.js';

export async function fetchModels(_token, _opts = {}) {
  const models = CLAUDE_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CLAUDE_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(_token, _opts = {}) {
  return {
    windows: [
      {
        group: 'Anthropic Claude',
        name: 'Pro Subscription',
        remainingFraction: 1,
        resetTime: null,
      },
    ],
    models: [],
  };
}

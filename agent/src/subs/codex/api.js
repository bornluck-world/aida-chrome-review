import { CODEX_MODELS } from './constants.js';

export async function fetchModels(_token, _opts = {}) {
  const models = CODEX_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CODEX_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(_token, _opts = {}) {
  return {
    windows: [
      {
        group: 'OpenAI Codex',
        name: 'Standard Quota',
        remainingFraction: 1,
        resetTime: null,
      },
    ],
    models: [],
  };
}

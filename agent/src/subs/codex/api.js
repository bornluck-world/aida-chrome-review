import { CODEX_MODELS } from './constants.js';
import { readSub } from '../store.js';

export async function fetchModels(_token, _opts = {}) {
  const models = CODEX_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CODEX_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(_token, opts = {}) {
  const stored = readSub('codex', opts.home ? { home: opts.home } : {});
  return {
    windows: [
      {
        group: 'OpenAI Codex',
        name: 'Account Plan (Active)',
        remainingFraction: 1,
        resetTime: null,
      },
      {
        group: 'OpenAI Codex',
        name: 'Account: ' + (stored?.email || 'Connected'),
        remainingFraction: 1,
        resetTime: null,
      },
    ],
    models: [
      { modelId: 'gpt-5.6-turbo', remainingFraction: 1, resetTime: null },
      { modelId: 'o3-mini', remainingFraction: 1, resetTime: null },
      { modelId: 'o1', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-4o', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-4o-mini', remainingFraction: 1, resetTime: null },
    ],
  };
}

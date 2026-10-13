export const CODEX = {
  clientId: 'pdlLIX2Y72MIl2rhLhTE9VV9bN905kBh',
  tokenUrl: 'https://auth.openai.com/oauth/token',
  authUrl: 'https://auth.openai.com/oauth/authorize',
  apiBase: 'https://api.openai.com/v1',
  scopes: ['openid', 'profile', 'email', 'offline_access'],
};

export const DEFAULT_EFFORT = 'max';
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The list `fetchModels` falls back on when the backend has never answered
 * (D314): the backend's own catalog as it last stood, copied by hand. Every
 * one 272k of context and 128k out, as the backend states them.
 */
export const CODEX_MODELS = [
  { id: 'gpt-6.1-sol', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-6-astra', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-6-sol', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-6-luna', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-reserve', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-sol', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-terra', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-luna', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'gpt-5.5', maxTokens: 272000, maxOutputTokens: 128000 },
  { id: 'codex-auto-review', maxTokens: 272000, maxOutputTokens: 128000 },
];

export function codexConfig(config = {}) {
  return { ...CODEX, ...(config.subs?.codex ?? {}) };
}

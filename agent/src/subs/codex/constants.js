export const CODEX = {
  clientId: 'pdlLIX2Y72MIl2rhLhTE9VV9bN905kBh',
  tokenUrl: 'https://auth.openai.com/oauth/token',
  authUrl: 'https://auth.openai.com/oauth/authorize',
  apiBase: 'https://api.openai.com/v1',
  scopes: ['openid', 'profile', 'email', 'offline_access'],
};

export const CODEX_MODELS = [
  { id: 'gpt-5.6-sol', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-terra', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-luna', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'sol', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'terra', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'luna', maxTokens: 1050000, maxOutputTokens: 128000 },
  { id: 'gpt-5.6-turbo', maxTokens: 1048576, maxOutputTokens: 65536 },
  { id: 'o3', maxTokens: 200000, maxOutputTokens: 100000 },
  { id: 'o3-mini', maxTokens: 200000, maxOutputTokens: 100000 },
  { id: 'o1', maxTokens: 200000, maxOutputTokens: 100000 },
  { id: 'o1-mini', maxTokens: 128000, maxOutputTokens: 65536 },
  { id: 'gpt-4o', maxTokens: 128000, maxOutputTokens: 16384 },
  { id: 'gpt-4o-mini', maxTokens: 128000, maxOutputTokens: 16384 },
];

export function codexConfig(config = {}) {
  return { ...CODEX, ...(config.subs?.codex ?? {}) };
}

export const CLAUDE = {
  clientId: '9d1c250a-e61b-449e-ba8a-5e4a50d2444a',
  tokenUrl: 'https://claude.ai/api/auth/oauth/token',
  authUrl: 'https://claude.ai/oauth/authorize',
  apiBase: 'https://api.anthropic.com/v1',
  scopes: ['openid', 'email', 'profile'],
};

export const CLAUDE_MODELS = [
  { id: 'claude-fable-5-1', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-fable-5', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'fable', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-5-opus', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-4-6-thinking', maxTokens: 250000, maxOutputTokens: 64000 },
  { id: 'claude-3-opus-20240229', maxTokens: 200000, maxOutputTokens: 4096 },
  { id: 'opus', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-5-sonnet', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-sonnet-4-6', maxTokens: 250000, maxOutputTokens: 64000 },
  { id: 'claude-3-7-sonnet-20250219', maxTokens: 200000, maxOutputTokens: 65536 },
  { id: 'claude-3-5-sonnet-20241022', maxTokens: 200000, maxOutputTokens: 8192 },
  { id: 'sonnet', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-4-5-haiku', maxTokens: 200000, maxOutputTokens: 8192 },
  { id: 'claude-3-5-haiku-20241022', maxTokens: 200000, maxOutputTokens: 8192 },
  { id: 'haiku', maxTokens: 200000, maxOutputTokens: 8192 },
];

export function claudeConfig(config = {}) {
  return { ...CLAUDE, ...(config.subs?.claude ?? {}) };
}

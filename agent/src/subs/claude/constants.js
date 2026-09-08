export const CLAUDE = {
  clientId: '9d1c250a-e61b-449e-ba8a-5e4a50d2444a',
  tokenUrl: 'https://claude.ai/api/auth/oauth/token',
  authUrl: 'https://claude.ai/oauth/authorize',
  apiBase: 'https://api.anthropic.com/v1',
  scopes: ['openid', 'email', 'profile'],
};

// The rung a fresh sign-in runs at, and the ones it may be moved to. Kept
// beside the models because it is a fact about this subscription rather
// than a shared default the store could guess.
export const DEFAULT_EFFORT = 'high';
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

export const CLAUDE_MODELS = [
  { id: 'claude-haiku-4-5-20251001', maxTokens: 200000, maxOutputTokens: 64000 },
  { id: 'claude-sonnet-4-6', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-5', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-fable-5-1', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-fable-5', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-sonnet-5', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-4-8', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-4-7', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-4-6', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-opus-4-5-20251101', maxTokens: 200000, maxOutputTokens: 64000 },
  { id: 'claude-sonnet-4-5-20250929', maxTokens: 1000000, maxOutputTokens: 64000 },
  { id: 'claude-5-opus', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-5-sonnet', maxTokens: 1000000, maxOutputTokens: 128000 },
  { id: 'claude-4-5-haiku', maxTokens: 200000, maxOutputTokens: 8192 },
];

export function claudeConfig(config = {}) {
  return { ...CLAUDE, ...(config.subs?.claude ?? {}) };
}

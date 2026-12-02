/**
 * The Codex client's own registration, as the sign-in capture recorded it
 * (`docs/user-agent-findings.md`, "Codex Connect follow-up").
 *
 * The client id is the one the Codex CLI and extension sign in with, so it is
 * also the one their refresh tokens were issued to: a record copied from
 * `~/.codex/auth.json` is refreshed with it too. `originator` is what the
 * extension sends on the consent URL, matching the `codex_vscode` identity
 * the requests carry.
 */
export const CODEX = {
  clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
  tokenUrl: 'https://auth.openai.com/oauth/token',
  authUrl: 'https://auth.openai.com/oauth/authorize',
  apiBase: 'https://api.openai.com/v1',
  scopes: ['openid', 'profile', 'email', 'offline_access', 'api.connectors.read', 'api.connectors.invoke'],
  originator: 'codex_vscode',
};

export const DEFAULT_EFFORT = 'max';
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * A model's own rung (D533), for a conversation that chose none: ahead of the
 * account's, behind the conversation's. A model not named takes the account's.
 */
export const MODEL_EFFORTS = { 'gpt-6.1-sol': 'high', 'gpt-6-luna': 'max' };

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

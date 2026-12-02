import { RECORDED, oauthFromExtension } from './oauth-source.js';

/**
 * The subscription's fixed half: what AIDA calls, rather than who it signs in as.
 *
 * The OAuth quartet — client id, both endpoints, and the scopes — is *not* here.
 * It is read from the installed VS Code extension by `oauth-source.js`, because
 * it is one vendor's client registration and it moves: what was written here
 * named `claude.ai/oauth/authorize`, a token endpoint that has since moved to
 * `platform.claude.com`, the OIDC scopes `openid email profile` where this flow
 * wants `user:*`, and a client id whose second half was wrong. A sign-in
 * against any one of those fails at the consent page, describing whichever
 * value moved rather than the copy that went stale.
 */
export const CLAUDE = {
  apiBase: 'https://api.anthropic.com/v1',
};

// The rung a fresh sign-in runs at, and the ones it may be moved to. Kept
// beside the models because it is a fact about this subscription rather
// than a shared default the store could guess.
export const DEFAULT_EFFORT = 'high';
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/** A model's own rung (D533): ahead of the account's, behind the conversation's. */
export const MODEL_EFFORTS = { 'claude-opus-5-5': 'high' };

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

/**
 * The Claude subscription's settings, newest source last.
 *
 * The recorded values are the floor, so a machine with no VS Code install still
 * has a coherent client to try. The installed extension overrides them, because
 * it is the client that works on this machine today. `config.subs.claude`
 * overrides both — a stated setting is a decision, and this is the seam to
 * reach for if Anthropic moves again before AIDA does.
 */
export function claudeConfig(config = {}) {
  return {
    ...CLAUDE,
    ...RECORDED,
    ...(oauthFromExtension() ?? {}),
    ...(config.subs?.claude ?? {}),
  };
}

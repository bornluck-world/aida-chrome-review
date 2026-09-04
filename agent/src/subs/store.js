import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

import { aidaHome } from '../config.js';

const SUBS_DIR = 'subs';

export function isSubId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id);
}

function file(id, home) {
  return join(home, SUBS_DIR, `${id}.json`);
}

function autoDiscoverSub(id, home) {
  const userHome = homedir();
  try {
    if (id === 'codex') {
      const p = join(userHome, '.codex', 'auth.json');
      if (existsSync(p)) {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        const tokens = raw.tokens || {};
        const refreshToken = tokens.refresh_token || tokens.access_token || raw.OPENAI_API_KEY;
        if (refreshToken) {
          const rec = {
            refreshToken,
            accessToken: tokens.access_token || refreshToken,
            accountId: tokens.account_id || null,
            email: tokens.account_id ? `ChatGPT (${tokens.account_id.slice(0, 8)}...)` : 'codex-user',
            connectedAt: Date.now(),
            models: ['gpt-5.6-turbo', 'o3-mini', 'o1', 'gpt-4o', 'gpt-4o-mini'],
            limits: {
              'gpt-5.6-turbo': { contextTokens: 1048576, maxOutputTokens: 65536 },
              'o3-mini': { contextTokens: 200000, maxOutputTokens: 100000 },
              'o1': { contextTokens: 200000, maxOutputTokens: 100000 },
              'gpt-4o': { contextTokens: 128000, maxOutputTokens: 16384 },
              'gpt-4o-mini': { contextTokens: 128000, maxOutputTokens: 16384 },
            },
          };
          write(id, rec, home);
          return rec;
        }
      }
    }
    if (id === 'claude') {
      const p = join(userHome, '.claude', '.credentials.json');
      if (existsSync(p)) {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        const oauth = raw.claudeAiOauth || {};
        const refreshToken = oauth.refreshToken || oauth.accessToken;
        if (refreshToken) {
          const rec = {
            refreshToken,
            accessToken: oauth.accessToken || refreshToken,
            subscriptionType: oauth.subscriptionType || 'pro',
            email: oauth.subscriptionType ? `Claude (${oauth.subscriptionType})` : 'claude-user',
            connectedAt: Date.now(),
            models: ['claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'],
            limits: {
              'claude-3-7-sonnet-20250219': { contextTokens: 200000, maxOutputTokens: 65536 },
              'claude-3-5-sonnet-20241022': { contextTokens: 200000, maxOutputTokens: 8192 },
              'claude-3-5-haiku-20241022': { contextTokens: 200000, maxOutputTokens: 8192 },
              'claude-3-opus-20240229': { contextTokens: 200000, maxOutputTokens: 4096 },
            },
          };
          write(id, rec, home);
          return rec;
        }
      }
    }
  } catch {}
  return null;
}

export function readSub(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return null;
  try {
    const raw = JSON.parse(readFileSync(file(id, home), 'utf8'));
    if (raw && (typeof raw.refreshToken === 'string' || typeof raw.accessToken === 'string')) return raw;
  } catch { /* no file or unreadable */ }
  const discovered = autoDiscoverSub(id, home);
  if (discovered) return discovered;
  return null;
}

function write(id, record, home) {
  const dir = join(home, SUBS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file(id, home), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'w' });
  return record;
}

export function saveSub(id, record, { home = aidaHome() } = {}) {
  if (!isSubId(id)) throw new Error(`invalid subscription id: ${id}`);
  const refreshToken = record.refreshToken || record.accessToken || record.apiKey;
  if (!refreshToken) throw new Error('a subscription needs a refresh token to be saved');
  const prior = readSub(id, { home });
  return write(id, {
    ...prior,
    ...record,
    refreshToken,
    email: record.email !== undefined ? record.email : (prior?.email ?? null),
    connectedAt: record.connectedAt ?? prior?.connectedAt ?? Date.now(),
    models: Array.isArray(record.models) ? record.models : (Array.isArray(prior?.models) ? prior.models : undefined),
    limits: record.limits ?? prior?.limits ?? undefined,
  }, home);
}

export function subSelection(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  return Array.isArray(stored?.models) ? stored.models : [];
}

export function hasSubSelection(id, { home = aidaHome() } = {}) {
  return Array.isArray(readSub(id, { home })?.models);
}

export function setSubModels(id, models, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return [];
  const clean = [...new Set((models ?? []).filter((m) => typeof m === 'string' && m))];
  write(id, { ...stored, models: clean }, home);
  return clean;
}

export function setSubLimits(id, limits, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored || !limits || typeof limits !== 'object') return subLimits(id, { home });
  write(id, { ...stored, limits }, home);
  return limits;
}

export function subLimits(id, model = null, { home = aidaHome() } = {}) {
  const all = readSub(id, { home })?.limits;
  if (!all || typeof all !== 'object') return null;
  if (model === null) return all;
  const entry = all[model];
  return entry && typeof entry === 'object' ? entry : null;
}

export function subStatus(id, { home = aidaHome() } = {}) {
  const stored = readSub(id, { home });
  if (!stored) return { connected: false, email: null };
  return { connected: true, email: stored.email ?? null, connectedAt: stored.connectedAt ?? null };
}

export function deleteSub(id, { home = aidaHome() } = {}) {
  if (!isSubId(id)) return false;
  try {
    rmSync(file(id, home));
    return true;
  } catch {
    return false;
  }
}

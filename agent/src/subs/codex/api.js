import { CODEX_MODELS } from './constants.js';
import { readSub, saveSub } from '../store.js';

export async function fetchModels(token, opts = {}) {
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;
  const stored = readSub('codex', opts.home ? { home: opts.home } : {});
  const accountId = stored?.accountId || null;

  if (token) {
    try {
      const headers = {
        'Authorization': `Bearer ${token}`,
        'User-Agent': 'codex/0.153.0 (windows-x86_64)',
      };
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;

      const res = await fetchImpl('https://chatgpt.com/backend-api/codex/models?client_version=0.153.0', { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.models) && data.models.length > 0) {
          const models = [];
          const limits = {};
          for (const m of data.models) {
            const slug = m.slug;
            if (!slug) continue;
            models.push(slug);
            const ctx = m.context_window || m.max_context_window || 272000;
            const out = m.max_output_tokens || 128000;
            limits[slug] = { contextTokens: ctx, maxOutputTokens: out };
          }
          return { models, limits };
        }
      }
    } catch {}
  }

  const models = CODEX_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CODEX_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(token, opts = {}) {
  const stored = readSub('codex', opts.home ? { home: opts.home } : {});
  const accountId = stored?.accountId || null;
  const windows = [];
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;

  try {
    if (token) {
      const headers = {
        'Authorization': `Bearer ${token}`,
        'User-Agent': 'codex/0.153.0 (windows-x86_64)',
      };
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;

      const res = await fetchImpl('https://chatgpt.com/backend-api/wham/usage', { headers });
      if (res.ok) {
        const data = await res.json();

        const rl = data.rate_limit || {};
        const primary = rl.primary_window;
        const secondary = rl.secondary_window;

        // Check 5-hour window (either primary or in additional_rate_limits)
        let fiveHour = null;
        if (primary?.limit_window_seconds === 18000) {
          fiveHour = primary;
        } else if (Array.isArray(data.additional_rate_limits)) {
          for (const item of data.additional_rate_limits) {
            const extraRl = item.rate_limit;
            if (extraRl?.primary_window?.limit_window_seconds === 18000) {
              fiveHour = extraRl.primary_window;
              break;
            }
          }
        }

        if (fiveHour) {
          const used = Number(fiveHour.used_percent) || 0;
          windows.push({
            group: 'OpenAI Codex',
            name: 'Session (5-Hour)',
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: fiveHour.reset_at ? new Date(fiveHour.reset_at * 1000).toISOString() : null,
          });
        }

        // Check 7-day window (either secondary, primary, or fallback)
        let weekly = null;
        if (secondary?.limit_window_seconds === 604800) {
          weekly = secondary;
        } else if (primary?.limit_window_seconds === 604800) {
          weekly = primary;
        } else if (!fiveHour && primary) {
          weekly = primary;
        }

        if (weekly) {
          const used = Number(weekly.used_percent) || 0;
          windows.push({
            group: 'OpenAI Codex',
            name: 'Weekly (7-Day)',
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: weekly.reset_at ? new Date(weekly.reset_at * 1000).toISOString() : null,
          });
        }

        if (data.email && (!stored?.email || !stored.email.includes('@'))) {
          stored.email = data.email;
          saveSub('codex', stored, opts.home ? { home: opts.home } : {});
        }
      }
    }
  } catch {}

  if (windows.length === 0) {
    windows.push(
      {
        group: 'OpenAI Codex',
        name: 'Account: ' + (stored?.email || 'Connected'),
        remainingFraction: 1,
        resetTime: null,
      },
      {
        group: 'OpenAI Codex',
        name: 'Usage Window: Active',
        remainingFraction: 1,
        resetTime: null,
      },
    );
  }

  return {
    windows,
    models: [],
  };
}

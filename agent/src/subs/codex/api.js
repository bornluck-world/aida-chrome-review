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
          // Add friendly aliases for popular sol, terra, luna if present
          if (models.includes('gpt-5.6-sol') && !models.includes('sol')) {
            models.push('sol');
            limits['sol'] = limits['gpt-5.6-sol'];
          }
          if (models.includes('gpt-5.6-terra') && !models.includes('terra')) {
            models.push('terra');
            limits['terra'] = limits['gpt-5.6-terra'];
          }
          if (models.includes('gpt-5.6-luna') && !models.includes('luna')) {
            models.push('luna');
            limits['luna'] = limits['gpt-5.6-luna'];
          }
          // Ensure base models from CODEX_MODELS exist as fallbacks
          for (const base of CODEX_MODELS) {
            if (!models.includes(base.id)) {
              models.push(base.id);
              limits[base.id] = { contextTokens: base.maxTokens, maxOutputTokens: base.maxOutputTokens };
            }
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

        // Check 5-hour window in additional_rate_limits (18000 seconds)
        let fiveHour = null;
        if (Array.isArray(data.additional_rate_limits)) {
          for (const item of data.additional_rate_limits) {
            const rl = item.rate_limit;
            if (rl?.primary_window?.limit_window_seconds === 18000) {
              fiveHour = rl.primary_window;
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

        // Check primary 7-day window (604800 seconds)
        const primary = data.rate_limit?.primary_window;
        if (primary) {
          const used = Number(primary.used_percent) || 0;
          const isWeekly = primary.limit_window_seconds === 604800 || !fiveHour;
          windows.push({
            group: 'OpenAI Codex',
            name: isWeekly ? 'Weekly (7-Day)' : 'Primary Window',
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: primary.reset_at ? new Date(primary.reset_at * 1000).toISOString() : null,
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
    models: [
      { modelId: 'gpt-5.6-sol', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-5.6-terra', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-5.6-luna', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-5.6-turbo', remainingFraction: 1, resetTime: null },
      { modelId: 'o3-mini', remainingFraction: 1, resetTime: null },
      { modelId: 'o1', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-4o', remainingFraction: 1, resetTime: null },
      { modelId: 'gpt-4o-mini', remainingFraction: 1, resetTime: null },
    ],
  };
}

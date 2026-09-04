import { CLAUDE_MODELS } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { fetchEmail } from './auth.js';

export async function fetchModels(token, opts = {}) {
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;

  if (token) {
    try {
      const res = await fetchImpl('https://api.anthropic.com/v1/models', {
        headers: {
          'authorization': `Bearer ${token}`,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'oauth-2025-04-20',
          'user-agent': 'claude-code/0.2.29',
        },
      });
      if (res.ok) {
        const data = await res.json();
        const items = data.data || data.models || (Array.isArray(data) ? data : []);
        if (Array.isArray(items) && items.length > 0) {
          const models = [];
          const limits = {};
          for (const m of items) {
            const id = m.id;
            if (!id) continue;
            models.push(id);
            const ctx = m.max_input_tokens || 1000000;
            const out = m.max_tokens || 128000;
            limits[id] = { contextTokens: ctx, maxOutputTokens: out };
          }
          // Add standard aliases
          if (models.some((m) => m.includes('fable')) && !models.includes('fable')) {
            models.push('fable');
            limits['fable'] = { contextTokens: 1000000, maxOutputTokens: 128000 };
          }
          if (models.some((m) => m.includes('opus')) && !models.includes('opus')) {
            models.push('opus');
            limits['opus'] = { contextTokens: 1000000, maxOutputTokens: 128000 };
          }
          if (models.some((m) => m.includes('sonnet')) && !models.includes('sonnet')) {
            models.push('sonnet');
            limits['sonnet'] = { contextTokens: 1000000, maxOutputTokens: 128000 };
          }
          if (models.some((m) => m.includes('haiku')) && !models.includes('haiku')) {
            models.push('haiku');
            limits['haiku'] = { contextTokens: 200000, maxOutputTokens: 8192 };
          }
          // Ensure base models from CLAUDE_MODELS exist as fallbacks
          for (const base of CLAUDE_MODELS) {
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

  const models = CLAUDE_MODELS.map((m) => m.id);
  const limits = Object.fromEntries(
    CLAUDE_MODELS.map((m) => [m.id, { contextTokens: m.maxTokens, maxOutputTokens: m.maxOutputTokens }]),
  );
  return { models, limits };
}

export async function fetchQuota(token, opts = {}) {
  const stored = readSub('claude', opts.home ? { home: opts.home } : {});

  if (token && (!stored?.email || !stored?.email.includes('@'))) {
    fetchEmail(token, opts.deps).then((em) => {
      if (em && stored) {
        stored.email = em;
        saveSub('claude', stored, opts.home ? { home: opts.home } : {});
      }
    }).catch(() => {});
  }

  const windows = [];
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;

  try {
    if (token) {
      const res = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {
        headers: {
          authorization: `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'user-agent': 'claude-code/0.2.29',
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.five_hour) {
          const util = Number(data.five_hour.utilization) || 0;
          windows.push({
            group: 'Anthropic Claude',
            name: 'Session (5-Hour)',
            remainingFraction: Math.max(0, Math.min(1, (100 - util) / 100)),
            resetTime: data.five_hour.resets_at ?? null,
          });
        }
        if (data.seven_day) {
          const util = Number(data.seven_day.utilization) || 0;
          windows.push({
            group: 'Anthropic Claude',
            name: 'Weekly (7-Day)',
            remainingFraction: Math.max(0, Math.min(1, (100 - util) / 100)),
            resetTime: data.seven_day.resets_at ?? null,
          });
        }
      }
    }
  } catch {}

  if (windows.length === 0) {
    windows.push(
      {
        group: 'Anthropic Claude',
        name: 'Account: ' + (stored?.email || 'Connected'),
        remainingFraction: 1,
        resetTime: null,
      },
      {
        group: 'Anthropic Claude',
        name: 'Usage Window: Active',
        remainingFraction: 1,
        resetTime: null,
      },
    );
  }

  return {
    windows,
    models: [
      { modelId: 'claude-3-7-sonnet-20250219', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-5-sonnet-20241022', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-5-haiku-20241022', remainingFraction: 1, resetTime: null },
      { modelId: 'claude-3-opus-20240229', remainingFraction: 1, resetTime: null },
    ],
  };
}

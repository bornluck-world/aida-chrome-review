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
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
          'user-agent': 'claude-cli/2.1.261 (external, sdk-cli)',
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
  const buckets = [];
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;

  try {
    if (token) {
      const res = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {
        headers: {
          authorization: `Bearer ${token}`,
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
          'user-agent': 'claude-cli/2.1.261 (external, sdk-cli)',
        },
      });
      if (res.ok) {
        const data = await res.json();

        // 1. 5-Hour Session Window
        if (data.five_hour) {
          const util = Number(data.five_hour.utilization) || 0;
          const remainingPct = Math.max(0, 100 - util);
          const status = data.five_hour.locked_reason ? 'locked' : 'allowed';
          windows.push({
            group: 'Anthropic Claude',
            name: 'Session (5-Hour)',
            utilization: `${util}%`,
            remaining: `${remainingPct}%`,
            status,
            remainingFraction: Math.max(0, Math.min(1, (100 - util) / 100)),
            resetTime: data.five_hour.resets_at ?? null,
          });
          buckets.push({
            bucket: '5-Hour Session',
            utilization: `${util}%`,
            remaining: `${remainingPct}%`,
            status,
            resetsAt: data.five_hour.resets_at ?? null,
          });
        }

        // 2. 7-Day Weekly Window
        if (data.seven_day) {
          const util = Number(data.seven_day.utilization) || 0;
          const remainingPct = Math.max(0, 100 - util);
          const status = data.seven_day.locked_reason ? 'locked' : 'allowed';
          windows.push({
            group: 'Anthropic Claude',
            name: 'Weekly (7-Day)',
            utilization: `${util}%`,
            remaining: `${remainingPct}%`,
            status,
            remainingFraction: Math.max(0, Math.min(1, (100 - util) / 100)),
            resetTime: data.seven_day.resets_at ?? null,
          });
          buckets.push({
            bucket: '7-Day Weekly',
            utilization: `${util}%`,
            remaining: `${remainingPct}%`,
            status,
            resetsAt: data.seven_day.resets_at ?? null,
          });
        }

        // 3. Extra Usage Window
        if (data.extra_usage) {
          const dec = data.extra_usage.decimal_places ?? 2;
          const factor = Math.pow(10, dec);
          const limit = (Number(data.extra_usage.monthly_limit) || 0) / factor;
          const used = (Number(data.extra_usage.used_credits) || 0) / factor;
          const rem = Math.max(0, limit - used);
          const isEnabled = data.extra_usage.is_enabled !== false;
          const status = !isEnabled ? 'disabled' : (data.extra_usage.spend_limit_reached ? 'limit_reached' : 'allowed');
          const remFraction = limit > 0 ? rem / limit : (isEnabled ? 1 : 0);
          const utilStr = `$${used.toFixed(2)} / $${limit.toFixed(2)}`;
          const remStr = `$${rem.toFixed(2)}`;
          windows.push({
            group: 'Anthropic Claude',
            name: `Extra Usage (${utilStr})`,
            utilization: utilStr,
            remaining: remStr,
            status,
            remainingFraction: Math.max(0, Math.min(1, remFraction)),
            resetTime: null,
          });
          buckets.push({
            bucket: 'Extra Usage',
            utilization: utilStr,
            remaining: remStr,
            status,
            resetsAt: 'Monthly',
          });
        } else {
          buckets.push({
            bucket: 'Extra Usage',
            utilization: '$0.00 / $0.00',
            remaining: '$0.00',
            status: 'not_configured',
            resetsAt: 'Monthly',
          });
        }

        // 4. Account Lock / Status Window
        const lockedReason = data.five_hour?.locked_reason || data.seven_day?.locked_reason || null;
        const isLocked = Boolean(lockedReason);
        const lockText = isLocked ? `Locked (${lockedReason})` : 'None (locked_reason: null)';
        const lockStatus = isLocked ? 'locked' : 'Normal';
        windows.push({
          group: 'Anthropic Claude',
          name: isLocked ? `Account Lock: ${lockedReason}` : 'Account Lock: None (Normal)',
          utilization: lockText,
          remaining: '—',
          status: lockStatus,
          remainingFraction: isLocked ? 0 : 1,
          resetTime: null,
        });
        buckets.push({
          bucket: 'Account Lock',
          utilization: lockText,
          remaining: '—',
          status: lockStatus,
          resetsAt: '—',
        });

        return {
          windows,
          buckets,
          models: [],
          fiveHour: data.five_hour,
          sevenDay: data.seven_day,
          extraUsage: data.extra_usage,
          limits: data.limits,
        };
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
    buckets,
    models: [],
  };
}

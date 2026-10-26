import { subUserAgent } from '../user-agent.js';

function formatResetTime(raw) {
  if (!raw) return '—';
  try {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    return new Date(Math.round(d.getTime() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  } catch {
    return String(raw);
  }
}

import { CLAUDE_MODELS } from './constants.js';
import { readSub, saveSub } from '../store.js';
import { fetchEmail, emailIsStale, emailFingerprint } from './auth.js';

export async function fetchModels(token, opts = {}) {
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;
  // A 401 is said on whatever comes back instead, so the route can refresh
  // the token and ask again rather than settle for the fallback.
  let unauthorized = false;

  if (token) {
    try {
      const res = await fetchImpl('https://api.anthropic.com/v1/models', {
        headers: {
          'authorization': `Bearer ${token}`,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
          'user-agent': subUserAgent('claude', opts),
        },
      });
      if (res.status === 401) unauthorized = true;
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
  // Marked, so nothing saves it over what the backend last said (D307): this
  // list is hand-kept and carries no speed tiers.
  return { models, limits, fallback: true, ...(unauthorized ? { unauthorized } : {}) };
}

export async function fetchQuota(token, opts = {}) {
  const stored = readSub(opts.account ?? 'claude', opts.home ? { home: opts.home } : {});

  if (token && stored && emailIsStale(stored)) {
    fetchEmail(token, { ...opts.deps, config: opts.config, home: opts.home }).then((em) => {
      if (em) {
        stored.email = em;
        stored.emailFrom = emailFingerprint(stored.refreshToken || stored.accessToken);
        saveSub(opts.account ?? 'claude', stored, opts.home ? { home: opts.home } : {});
      }
    }).catch(() => {});
  }

  const windows = [];
  const buckets = [];
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;
  // A 401 is said on whatever comes back instead, so the route can refresh
  // the token and ask again rather than settle for the fallback.
  let unauthorized = false;

  try {
    if (token) {
      const res = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {
        headers: {
          authorization: `Bearer ${token}`,
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
          'user-agent': subUserAgent('claude', opts),
        },
      });
      if (res.status === 401) unauthorized = true;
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
            resetsAt: formatResetTime(data.five_hour.resets_at),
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
            resetsAt: formatResetTime(data.seven_day.resets_at),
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
          const utilStr = `$${used.toFixed(2)} / $${limit.toFixed(2)}`;
          const remStr = `$${rem.toFixed(2)}`;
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
        buckets.push({
          bucket: 'Account Lock',
          utilization: lockText,
          remaining: '—',
          status: lockStatus,
          resetsAt: '—',
        });

        if (stored) {
          stored.lastQuota = {
            windows,
            buckets,
            fiveHour: data.five_hour,
            sevenDay: data.seven_day,
            extraUsage: data.extra_usage,
            limits: data.limits,
            cachedAt: Date.now(),
          };
          saveSub(opts.account ?? 'claude', stored, opts.home ? { home: opts.home } : {});
        }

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

  // If live fetch was unsuccessful (e.g. 429 rate limit or offline) and we have cached telemetry:
  if (stored?.lastQuota?.windows?.length) {
    return {
      windows: stored.lastQuota.windows,
      buckets: stored.lastQuota.buckets || [],
      models: [],
      cached: true,
      cachedAt: stored.lastQuota.cachedAt,
      fiveHour: stored.lastQuota.fiveHour,
      sevenDay: stored.lastQuota.sevenDay,
      extraUsage: stored.lastQuota.extraUsage,
      limits: stored.lastQuota.limits,
      ...(unauthorized ? { unauthorized } : {}),
    };
  }

  // Canonical Rolling Windows fallback
  if (!windows.some((w) => w.name?.includes('5-Hour'))) {
    windows.push({
      group: 'Anthropic Claude',
      name: 'Session (5-Hour)',
      utilization: '0%',
      remaining: '100%',
      status: 'allowed',
      remainingFraction: 1,
      resetTime: null,
    });
  }

  if (!windows.some((w) => w.name?.includes('7-Day'))) {
    windows.push({
      group: 'Anthropic Claude',
      name: 'Weekly (7-Day)',
      utilization: '0%',
      remaining: '100%',
      status: 'allowed',
      remainingFraction: 1,
      resetTime: null,
    });
  }

  if (buckets.length === 0) {
    buckets.push(
      {
        bucket: '5-Hour Session',
        utilization: '0%',
        remaining: '100%',
        status: 'allowed',
        resetsAt: '—',
      },
      {
        bucket: '7-Day Weekly',
        utilization: '0%',
        remaining: '100%',
        status: 'allowed',
        resetsAt: '—',
      },
      {
        bucket: 'Extra Usage',
        utilization: '$0.00 / $0.00',
        remaining: '$0.00',
        status: 'allowed',
        resetsAt: 'Monthly',
      },
      {
        bucket: 'Account Lock',
        utilization: 'None (locked_reason: null)',
        remaining: '—',
        status: 'Normal',
        resetsAt: '—',
      },
    );
  }

  return {
    windows,
    buckets,
    models: [],
    ...(unauthorized ? { unauthorized } : {}),
  };
}

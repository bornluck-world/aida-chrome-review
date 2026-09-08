function formatResetTime(ts) {
  if (!ts) return '—';
  const d = typeof ts === 'number' ? new Date(ts * 1000) : new Date(ts);
  if (isNaN(d.getTime())) return '—';
  return d.toISOString().replace('.000Z', 'Z');
}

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
  const buckets = [];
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
          const remainingPct = Math.max(0, 100 - used);
          const status = rl.limit_reached ? 'limit_reached' : (rl.allowed === false ? 'locked' : 'allowed');
          const resetIso = fiveHour.reset_at ? new Date(fiveHour.reset_at * 1000).toISOString() : null;
          windows.push({
            group: 'OpenAI Codex',
            name: 'Session (5-Hour)',
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: resetIso,
          });
          buckets.push({
            bucket: '5-Hour Session',
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            resetsAt: formatResetTime(fiveHour.reset_at),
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
          const remainingPct = Math.max(0, 100 - used);
          const status = rl.limit_reached ? 'limit_reached' : (rl.allowed === false ? 'locked' : 'allowed');
          const resetIso = weekly.reset_at ? new Date(weekly.reset_at * 1000).toISOString() : null;
          windows.push({
            group: 'OpenAI Codex',
            name: 'Weekly (7-Day)',
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: resetIso,
          });
          buckets.push({
            bucket: '7-Day Weekly',
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            resetsAt: formatResetTime(weekly.reset_at),
          });
        }

        // 3. Credits / Overage Bucket
        if (data.credits) {
          const hasCredits = Boolean(data.credits.has_credits);
          const balance = data.credits.balance != null ? `${data.credits.balance}` : '—';
          const status = data.credits.overage_limit_reached ? 'limit_reached' : 'allowed';
          buckets.push({
            bucket: 'Credits Balance',
            utilization: hasCredits ? balance : 'None',
            remaining: hasCredits ? balance : '—',
            status,
            resetsAt: '—',
          });
        }

        // 4. Account Status Bucket
        const plan = data.plan_type ? data.plan_type.toUpperCase() : 'Plus';
        const isLimited = Boolean(rl.limit_reached);
        buckets.push({
          bucket: 'Account Status',
          utilization: `Plan: ${plan}`,
          remaining: data.spend_control?.reached ? 'Spend Cap Reached' : 'Active',
          status: isLimited ? 'limit_reached' : 'Normal',
          resetsAt: '—',
        });

        if (data.email && stored?.email !== data.email) {
          stored.email = data.email;
          saveSub('codex', stored, opts.home ? { home: opts.home } : {});
        }

        if (stored) {
          stored.lastQuota = {
            windows,
            buckets,
            rateLimit: rl,
            credits: data.credits,
            spendControl: data.spend_control,
            planType: data.plan_type,
            cachedAt: Date.now(),
          };
          saveSub('codex', stored, opts.home ? { home: opts.home } : {});
        }

        return {
          windows,
          buckets,
          models: [],
          rateLimit: rl,
          credits: data.credits,
          spendControl: data.spend_control,
          planType: data.plan_type,
        };
      }
    }
  } catch {}

  if (stored?.lastQuota?.windows?.length) {
    return {
      windows: stored.lastQuota.windows,
      buckets: stored.lastQuota.buckets || [],
      models: [],
      cached: true,
      cachedAt: stored.lastQuota.cachedAt,
      rateLimit: stored.lastQuota.rateLimit,
      credits: stored.lastQuota.credits,
      spendControl: stored.lastQuota.spendControl,
      planType: stored.lastQuota.planType,
    };
  }

  if (!windows.some((w) => w.name?.includes('5-Hour'))) {
    windows.push({
      group: 'OpenAI Codex',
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
      group: 'OpenAI Codex',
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
        bucket: 'Credits Balance',
        utilization: 'None',
        remaining: '—',
        status: 'allowed',
        resetsAt: '—',
      },
      {
        bucket: 'Account Status',
        utilization: 'Plan: Pro',
        remaining: 'Active',
        status: 'Normal',
        resetsAt: '—',
      },
    );
  }

  return {
    windows,
    buckets,
    models: [],
  };
}

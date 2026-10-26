import { extensionVersion } from '../extension-version.js';
import { subUserAgent } from '../user-agent.js';

/**
 * The version the backend is told about, taken from the header we are sending.
 *
 * `client_version` and the `User-Agent` name the same client, and the backend
 * sees both — so reading the number out of the header we actually send is what
 * keeps a pinned or hand-edited header from contradicting the query string
 * beside it. A header in some other shape has no number to read, and the
 * installed client answers instead.
 */
function clientVersion(ua) {
  return /^codex(?:_vscode)?\/(\S+)/.exec(String(ua ?? ''))?.[1] ?? extensionVersion('codex');
}
function formatResetTime(ts) {
  if (!ts) return '—';
  const d = typeof ts === 'number' ? new Date(ts * 1000) : new Date(ts);
  if (isNaN(d.getTime())) return '—';
  return d.toISOString().replace('.000Z', 'Z');
}

import { CODEX_MODELS } from './constants.js';
import { readSub, saveSub } from '../store.js';

/**
 * What a rolling window is called, keyed by the length the backend states.
 *
 * The account's plan is not consulted here on purpose. A plan does not have a
 * weekly window because of its name; it has whichever window its payload
 * declares, and `limit_window_seconds` is that declaration. Plus states 18000
 * and 604800, Pro x5 and x20 state 604800 alone, and Free and Go state
 * 2592000 — thirty days — which is the one this table had no entry for.
 */
const WINDOW_NAMES = new Map([
  [18_000, { name: 'Session (5-Hour)', bucket: '5-Hour Session' }],
  [604_800, { name: 'Weekly (7-Day)', bucket: '7-Day Weekly' }],
  [2_592_000, { name: 'Monthly (30-Day)', bucket: '30-Day Monthly' }],
]);

/**
 * A name for a window of any length, including one nobody here has seen.
 *
 * The old code reached an unrecognised window through `!fiveHour && primary`
 * and labelled it "Weekly (7-Day)" regardless — which is how a Free account
 * came to read "Weekly, resets in 30 days". Describing the seconds we were
 * given is worse-looking and never wrong; inventing a name is the reverse.
 */
function nameWindow(seconds) {
  const known = WINDOW_NAMES.get(Number(seconds));
  if (known) return known;
  const secs = Number(seconds);
  if (!Number.isFinite(secs) || secs <= 0) return { name: 'Rolling window', bucket: 'Rolling window' };
  if (secs % 86_400 === 0) {
    const days = secs / 86_400;
    return { name: `Rolling (${days}-Day)`, bucket: `${days}-Day Rolling` };
  }
  const hours = Math.max(1, Math.round(secs / 3_600));
  return { name: `Session (${hours}-Hour)`, bucket: `${hours}-Hour Session` };
}

/** Plans billed on one 30-day window, with no session or weekly window at all. */
const MONTHLY_PLANS = new Set(['free', 'go']);

export async function fetchModels(token, opts = {}) {
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;
  const stored = readSub(opts.account ?? 'codex', opts.home ? { home: opts.home } : {});
  const accountId = stored?.accountId || null;

  // A 401 is said on whatever comes back instead, so the route can refresh
  // the token and ask again rather than settle for the fallback.
  let unauthorized = false;
  if (token) {
    try {
      // The whole identity, extension suffix included: the official models
      // request has carried it since 0.155 (captures of 2026-09-24 and
      // 2026-10-06), where 0.153 left it off (D275).
      const ua = subUserAgent('codex', opts);
      const version = clientVersion(ua);
      const headers = {
        'Authorization': `Bearer ${token}`,
        'User-Agent': ua,
      };
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;

      const res = await fetchImpl(`https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(version)}`, { headers });
      if (res.status === 401) unauthorized = true;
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
            limits[slug] = {
              contextTokens: ctx,
              maxOutputTokens: out,
              // Whether the backend offers this model at its faster tier
              // (`additional_speed_tiers: ["fast"]`), which a request asks for
              // as `service_tier: "priority"` (D277).
              ...(Array.isArray(m.additional_speed_tiers) && m.additional_speed_tiers.includes('fast') ? { fast: true } : {}),
            };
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
  // Marked, so nothing saves it over what the backend last said (D307): this
  // list is hand-kept and carries no speed tiers.
  return { models, limits, fallback: true, ...(unauthorized ? { unauthorized } : {}) };
}

export async function fetchQuota(token, opts = {}) {
  const stored = readSub(opts.account ?? 'codex', opts.home ? { home: opts.home } : {});
  const accountId = stored?.accountId || null;
  const windows = [];
  const buckets = [];
  const fetchImpl = opts.deps?.fetchImpl ?? fetch;
  // A 401 is said on whatever comes back instead, so the route can refresh
  // the token and ask again rather than settle for the fallback.
  let unauthorized = false;

  try {
    if (token) {
      const headers = {
        'Authorization': `Bearer ${token}`,
        'User-Agent': subUserAgent('codex', opts),
      };
      if (accountId) headers['ChatGPT-Account-Id'] = accountId;

      const res = await fetchImpl('https://chatgpt.com/backend-api/wham/usage', { headers });
      if (res.status === 401) unauthorized = true;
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

        /**
         * The long window this account has, named by the length it states.
         *
         * Which one that is depends on the plan — weekly on Plus, Pro x5 and
         * Pro x20, monthly on Free and Go — but nothing here needs to know
         * that, because the window says so itself. Position in the payload
         * still decides *which* window is the long one; only the label now
         * comes from the seconds rather than from the position.
         */
        let longWindow = null;
        if (secondary?.limit_window_seconds) {
          longWindow = secondary;
        } else if (primary && primary !== fiveHour) {
          longWindow = primary;
        }

        if (longWindow) {
          const label = nameWindow(longWindow.limit_window_seconds);
          const used = Number(longWindow.used_percent) || 0;
          const remainingPct = Math.max(0, 100 - used);
          const status = rl.limit_reached ? 'limit_reached' : (rl.allowed === false ? 'locked' : 'allowed');
          const resetIso = longWindow.reset_at ? new Date(longWindow.reset_at * 1000).toISOString() : null;
          windows.push({
            group: 'OpenAI Codex',
            name: label.name,
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            remainingFraction: Math.max(0, Math.min(1, (100 - used) / 100)),
            resetTime: resetIso,
          });
          buckets.push({
            bucket: label.bucket,
            utilization: `${used}%`,
            remaining: `${remainingPct}%`,
            status,
            resetsAt: formatResetTime(longWindow.reset_at),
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
          saveSub(opts.account ?? 'codex', stored, opts.home ? { home: opts.home } : {});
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
          saveSub(opts.account ?? 'codex', stored, opts.home ? { home: opts.home } : {});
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
      ...(unauthorized ? { unauthorized } : {}),
    };
  }

  /**
   * Nothing on the wire and nothing cached: draw the windows this plan has.
   *
   * The plan comes from the last quota we did manage to read, so it is only
   * known for an account that has answered once. Unknown keeps the old pair,
   * which is what an account of unknown plan most likely has; Free and Go get
   * the single monthly gauge, because drawing them an empty session and an
   * empty weekly bar invents two limits that do not exist on their account.
   */
  const plan = String(stored?.lastQuota?.planType ?? '').toLowerCase();
  const shape = MONTHLY_PLANS.has(plan)
    ? [nameWindow(2_592_000)]
    : [nameWindow(18_000), nameWindow(604_800)];

  for (const label of shape) {
    if (windows.some((w) => w.name === label.name)) continue;
    windows.push({
      group: 'OpenAI Codex',
      name: label.name,
      utilization: '0%',
      remaining: '100%',
      status: 'allowed',
      remainingFraction: 1,
      resetTime: null,
    });
  }

  if (buckets.length === 0) {
    for (const label of shape) {
      buckets.push({
        bucket: label.bucket,
        utilization: '0%',
        remaining: '100%',
        status: 'allowed',
        resetsAt: '—',
      });
    }
    buckets.push(
      {
        bucket: 'Credits Balance',
        utilization: 'None',
        remaining: '—',
        status: 'allowed',
        resetsAt: '—',
      },
      {
        bucket: 'Account Status',
        utilization: `Plan: ${plan ? plan.toUpperCase() : 'Pro'}`,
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
    ...(unauthorized ? { unauthorized } : {}),
  };
}

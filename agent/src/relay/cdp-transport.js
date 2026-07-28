import { CdpSession } from '../../../cdp/cdp.mjs';
import { SITES, pageProbe, pageSubmit, pagePoll, pageStop } from '../../../extension/lib/sites/index.js';
import { log } from '../logger.js';

/**
 * CDP transport for web-chat peers.
 *
 * Implements the same `call(method, params)` surface as the extension bridge,
 * so the relay does not know or care which is in use.
 *
 * Why it exists: the extension's `chrome.tabs` is scoped to one browser
 * instance, so an extension running in Chrome A can never see tabs in Chrome
 * B. Relaying between two separately-signed-in browsers is therefore
 * impossible through the bridge. CDP addresses each instance by port, so
 * peers can live in different browsers — different profiles, different
 * logins, genuinely isolated from each other.
 *
 * It also sidesteps the bridge's two weakest properties: no MV3 worker to die
 * mid-turn, and no host permission to grant.
 *
 * The page functions are imported from the extension rather than copied, so
 * both transports drive the DOM through exactly the same code.
 */

const DEFAULT_PORT = 9222;

export function createCdpTransport(config) {
  const siteConfig = config.relay?.sites ?? {};

  const portFor = (siteId) => siteConfig[siteId]?.port ?? config.relay?.port ?? DEFAULT_PORT;

  async function withPage(siteId, fn, { create = false } = {}) {
    const site = SITES[siteId];
    if (!site) throw fail('unknown_site', `No site adapter for "${siteId}".`);

    const port = portFor(siteId);
    let session;
    try {
      session = await connect(port);
    } catch {
      throw fail('browser_not_connected', `No Chrome with a debug port on ${port} (site: ${siteId}).`);
    }

    try {
      const { targetInfos } = await session.send('Target.getTargets');
      let target = targetInfos.find(
        (t) => t.type === 'page' && new RegExp(site.urlPattern).test(t.url),
      );

      if (!target) {
        if (!create) throw fail('no_tab', `No ${site.label} tab open on port ${port}.`);
        const { targetId } = await session.send('Target.createTarget', { url: site.newChatUrl });
        // These are heavy SPAs; the composer mounts well after load.
        await sleep(9000);
        const refreshed = await session.send('Target.getTargets');
        target = refreshed.targetInfos.find((t) => t.targetId === targetId);
        if (!target) throw fail('no_tab', `Could not open a ${site.label} tab.`);
      }

      const { sessionId } = await session.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      });

      return await fn({ session, sessionId, site });
    } finally {
      session.close();
    }
  }

  /**
   * Run one of the shipped page functions in the target page.
   *
   * Retries once when the execution context is destroyed mid-call. That is
   * not an error condition: sending the first message in a chat navigates the
   * SPA, which discards the context the pending promise belonged to, and
   * Chrome reports it as the distinctly unhelpful "Promise was collected".
   */
  async function run(ctx, fn, args, { attempt = 0 } = {}) {
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`;
    try {
      const r = await ctx.session.send(
        'Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true },
        ctx.sessionId,
      );
      if (r.exceptionDetails) {
        throw fail(
          'page_error',
          `${ctx.site.label}/${fn.name}: ${r.exceptionDetails.exception?.description ?? 'evaluation failed'}`,
        );
      }
      return r.result.value;
    } catch (err) {
      if (err.code) throw err;

      const contextLost = /Promise was collected|Execution context was destroyed|Cannot find context/i.test(
        err.message ?? '',
      );
      if (contextLost && attempt === 0) {
        log.info('webchat_context_lost', { site: ctx.site.id, fn: fn.name, action: 'retrying' });
        await sleep(1500);
        return run(ctx, fn, args, { attempt: 1 });
      }
      // Always say which site and which step. A bare CDP message is
      // unattributable once two browsers are in play.
      throw fail('page_error', `${ctx.site.label}/${fn.name}: ${err.message}`);
    }
  }

  const methods = {
    'webchat.sites': async () => {
      const out = [];
      for (const site of Object.values(SITES)) {
        const port = portFor(site.id);
        let tabOpen = false;
        let reachable = false;
        try {
          const session = await connect(port);
          reachable = true;
          const { targetInfos } = await session.send('Target.getTargets');
          tabOpen = targetInfos.some(
            (t) => t.type === 'page' && new RegExp(site.urlPattern).test(t.url),
          );
          session.close();
        } catch {
          /* instance not up */
        }
        // `granted` has no meaning over CDP — there is no permission to grant.
        out.push({ id: site.id, label: site.label, port, granted: reachable, tabOpen });
      }
      return out;
    },

    'webchat.probe': ({ site }) =>
      withPage(site, async (ctx) => {
        const state = await run(ctx, pageProbe, [ctx.site.selectors]);
        return { site, ready: Boolean(state?.ok), ...state };
      }),

    'webchat.submit': ({ site, prompt, newChat }) =>
      withPage(
        site,
        async (ctx) => {
          if (newChat) {
            await ctx.session.send('Page.navigate', { url: ctx.site.newChatUrl }, ctx.sessionId);
            await sleep(9000);
          }
          const probe = await run(ctx, pageProbe, [ctx.site.selectors]);
          if (!probe?.ok) {
            throw fail('site_layout_changed', `${ctx.site.label} layout not recognised.`);
          }
          if (probe.generating) throw fail('busy', `${ctx.site.label} is still generating.`);

          const result = await run(ctx, pageSubmit, [ctx.site.selectors, prompt]);
          if (!result?.ok) throw fail(result?.error ?? 'submit_failed', 'submit failed');
          if (result.warning) {
            log.warn('webchat_submit_fallback', { site, warning: result.warning });
          }
          return { site, before: result.before };
        },
        { create: true },
      ),

    'webchat.poll': ({ site, before = 0 }) =>
      withPage(site, async (ctx) => ({
        site,
        ...(await run(ctx, pagePoll, [ctx.site.selectors, before])),
      })),

    'webchat.stop': ({ site }) =>
      withPage(site, async (ctx) => run(ctx, pageStop, [ctx.site.selectors])),
  };

  return {
    kind: 'cdp',
    // The shared adapter list, so the router can enumerate sites without
    // reaching into extension internals itself.
    siteIds: () => Object.keys(SITES),
    get connected() {
      return true; // per-call; a dead instance surfaces as browser_not_connected
    },
    async call(method, params = {}) {
      const fn = methods[method];
      if (!fn) throw fail('unknown_method', `CDP transport has no "${method}".`);
      return fn(params);
    },
  };
}

async function connect(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`CDP ${port} unavailable`);
  return CdpSession.connect((await res.json()).webSocketDebuggerUrl);
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

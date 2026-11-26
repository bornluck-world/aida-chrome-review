import { Router } from 'express';

import { persistElectronPorts } from '../config.js';
import {
  ELECTRON_PREFIX, allowedPorts, devtoolsFile, fetchFile, listTargets, normalizePorts, portAllowed, portOf, probePort,
} from '../electron/debug.js';
import { webPage } from '../web/routes.js';
import { sendMaybeGzipped } from '../web/gzip.js';
import { hasPassword } from '../web/password.js';
import { log } from '../logger.js';

/**
 * `/electron/<port>` (D503): an app's DevTools, opened from a browser on the
 * LAN or Tailscale. The socket half is `electron/debug.js`.
 *
 * Mounted before the token checks, like the panel's own pages, and checks
 * the web panel's session itself: a browser opens these by navigating, and a
 * navigation carries the cookie, never the token. Signed out, a page answers
 * with the login page, which reloads it once signed in; a DevTools file, 401.
 */

const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = `
  :root { --bg: #f6f7f9; --fg: #1d2129; --muted: #5d6573; --bad: #c0392b; --card: #fff; --line: #d6dae2; --accent: #2f6fed; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #14161a; --fg: #e6e8ec; --muted: #9aa1ad; --bad: #ff7b6e; --card: #1c1f25; --line: #343a45; --accent: #5b8cff; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
  main { max-width: 860px; margin: 0 auto; display: grid; gap: 16px; }
  h1 { margin: 0; font-size: 18px; }
  h2 { margin: 0 0 6px; font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
  .sub, .muted { color: var(--muted); font-size: 13px; margin: 0; }
  .bad { color: var(--bad); }
  ul { list-style: none; margin: 0; padding: 0; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
  li { padding: 10px 12px; border-top: 1px solid var(--line); display: grid; gap: 2px; min-width: 0; }
  li:first-child { border-top: 0; }
  .row { display: flex; gap: 10px; align-items: baseline; min-width: 0; }
  .row strong { overflow-wrap: anywhere; }
  .url { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  a { color: var(--accent); }
  .open { white-space: nowrap; font-weight: 600; }
  code { font-size: 12px; }
`;

function page(res, status, title, body) {
  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`);
}

/** Where the DevTools page connects: this address, as the browser reached it. */
function socketParam(req, port, id) {
  const secure = req.secure || String(req.get('x-forwarded-proto') ?? '').split(',')[0].trim() === 'https';
  return [secure ? 'wss' : 'ws', `${req.get('host')}${ELECTRON_PREFIX}/${port}/devtools/page/${id}`];
}

const GROUPS = [
  ['Windows', (t) => t.type === 'page'],
  ['Frames', (t) => t.type === 'iframe'],
  ['Workers', (t) => /worker/.test(t.type)],
  ['Other', () => true],
];

export function electronPageRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home;

  /** The session, or the answer for a browser without one (already sent). */
  const signedIn = (req, res, { asPage }) => {
    if (ctx.web?.sessionFor?.(req)) return true;
    if (!asPage) {
      res.status(401).json({ error: 'sign_in_required' });
    } else if (!hasPassword(home())) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).sendFile(webPage('unset.html'));
    } else {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(webPage('login.html'));
    }
    return false;
  };

  router.use(ELECTRON_PREFIX, async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).json({ error: 'not_found' });
    const m = /^\/(?:(\d{1,5})(?:\/(devtools\/.*)?)?)?$/.exec(req.path);
    if (!m) return res.status(404).json({ error: 'not_found' });
    const [, rawPort, rest] = m;
    const asPage = !rest;
    if (!signedIn(req, res, { asPage })) return undefined;

    try {
      // `/electron`: every port added, with what answers on each.
      if (!rawPort) {
        const ports = await Promise.all(allowedPorts(ctx).map(probePort));
        const rows = ports.map((p) => `<li><div class="row"><a class="open" href="${ELECTRON_PREFIX}/${p.port}">Port ${p.port}</a>
          <strong>${p.ok ? escape(p.app) : ''}</strong></div>
          <span class="${p.ok ? 'muted' : 'muted bad'}">${p.ok
            ? escape([p.electron ? `Electron ${p.electron}` : null, p.chrome ? `Chrome ${p.chrome}` : null, Number.isInteger(p.pages) ? `${p.pages} window${p.pages === 1 ? '' : 's'}` : null].filter(Boolean).join(' · '))
            : escape(p.detail)}</span></li>`).join('');
        return page(res, 200, 'Debug ports', `<h1>Debug ports</h1>
          <p class="sub">Apps started with <code>--remote-debugging-port</code>, added in the AIDA panel on this PC (Manage → Debug ports).</p>
          ${rows ? `<ul>${rows}</ul>` : '<p class="muted">None added yet.</p>'}`);
      }

      const port = portOf(rawPort);
      if (!portAllowed(ctx, port)) {
        if (!asPage) return res.status(403).json({ error: 'port_not_allowed' });
        return page(res, 403, 'Not a debug port', `<h1>Port ${escape(rawPort)} is not added</h1>
          <p class="sub">Only ports added in the AIDA panel on this PC (Manage → Debug ports) open here. <a href="${ELECTRON_PREFIX}">All debug ports</a></p>`);
      }

      // `/electron/<port>/devtools/…`: the app's own DevTools, from its port.
      if (rest) {
        const file = devtoolsFile(rest.slice('devtools/'.length));
        if (!file) return res.status(404).json({ error: 'not_found' });
        let got;
        try {
          got = await fetchFile(port, file);
        } catch {
          return res.status(502).json({ error: 'upstream_unreachable', detail: `Nothing answers on port ${port}.` });
        }
        if (got.status !== 200) return res.status(got.status === 404 ? 404 : 502).json({ error: got.status === 404 ? 'not_found' : 'upstream_failed' });
        // Framed by DevTools itself at most; the panel's `DENY` would stop it.
        res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=600');
        return await sendMaybeGzipped(req, res, got.body, got.type);
      }

      // `/electron/<port>`: the app's windows.
      const info = await probePort(port);
      if (!info.ok) {
        return page(res, 502, `Port ${port}`, `<h1>Nothing to open on port ${port}</h1>
          <p class="sub bad">${escape(info.detail)}</p>
          <p class="sub">Start the app with <code>--remote-debugging-port=${port}</code>, then reload. <a href="${ELECTRON_PREFIX}">All debug ports</a></p>`);
      }
      const targets = await listTargets(port);
      const sections = [];
      const left = [...targets];
      for (const [name, match] of GROUPS) {
        const mine = left.filter(match);
        for (const t of mine) left.splice(left.indexOf(t), 1);
        if (!mine.length) continue;
        const items = mine.map((t) => {
          const [scheme, where] = socketParam(req, port, t.id);
          const href = `${ELECTRON_PREFIX}/${port}/devtools/${t.page}?${new URLSearchParams({ [scheme]: where })}`;
          return `<li><div class="row"><a class="open" href="${escape(href)}" target="_blank" rel="noopener">Open DevTools</a>
            <strong>${escape(t.title || '(untitled)')}</strong></div><span class="url">${escape(t.url)}</span></li>`;
        }).join('');
        sections.push(`<section><h2>${name} · ${mine.length}</h2><ul>${items}</ul></section>`);
      }
      log.info('electron_targets_listed', { port, targets: targets.length, remote: req.aidaRemote === true });
      return page(res, 200, `${info.app} · port ${port}`, `<h1>${escape(info.app)}</h1>
        <p class="sub">Port ${port}${info.electron ? ` · Electron ${escape(info.electron)}` : ''}${info.chrome ? ` · Chrome ${escape(info.chrome)}` : ''} · <a href="${ELECTRON_PREFIX}">All debug ports</a></p>
        ${sections.join('') || '<p class="muted">No windows to open.</p>'}`);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

/**
 * Manage → Debug ports (D503), behind the token or the session. Listed from
 * anywhere signed in; added and removed only on this PC, because a port added
 * is a door the LAN can open.
 */
export function debugPortRoutes(ctx) {
  const router = Router();
  const list = async () => ({ ports: await Promise.all(allowedPorts(ctx).map(probePort)), agentPort: ctx.config.port });
  const localOnly = (req, res) => {
    if (req.aidaRemote !== true) return false;
    res.status(403).json({ error: 'local_only', detail: 'Debug ports are added and removed on this PC.' });
    return true;
  };
  const save = (ports) => {
    const next = normalizePorts(ports, ctx.config.port);
    persistElectronPorts({ ports: next, configFile: ctx.config.configFile });
    ctx.config.electronPorts = next;
    return next;
  };

  router.get('/debug-ports', async (_req, res) => res.json(await list()));

  router.post('/debug-ports', async (req, res) => {
    if (localOnly(req, res)) return undefined;
    const port = portOf(req.body?.port);
    if (!port) return res.status(400).json({ error: 'invalid_port', detail: 'A port is a whole number from 1 to 65535.' });
    if (port === ctx.config.port) return res.status(400).json({ error: 'invalid_port', detail: `${port} is the agent's own port.` });
    save([...allowedPorts(ctx), port]);
    log.info('electron_port_added', { port });
    return res.json(await list());
  });

  router.delete('/debug-ports/:port', async (req, res) => {
    if (localOnly(req, res)) return undefined;
    const port = portOf(req.params.port);
    if (!port) return res.status(400).json({ error: 'invalid_port', detail: 'A port is a whole number from 1 to 65535.' });
    save(allowedPorts(ctx).filter((p) => p !== port));
    log.info('electron_port_removed', { port });
    return res.json(await list());
  });

  return router;
}

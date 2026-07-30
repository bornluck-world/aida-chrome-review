/**
 * Minimal Chrome DevTools Protocol client.
 *
 * Node 22+ ships a global WebSocket, so this needs no dependency. Deliberately
 * small: enough to enumerate targets, attach to a page, and evaluate — which
 * is all the verification and selector-probing work requires.
 *
 * Usage:
 *   node cdp/cdp.mjs targets
 *   node cdp/cdp.mjs eval <url-substring> "<expression>"
 */

const PORT = process.env.CHROME_PORT ?? 19222;
const BASE = `http://127.0.0.1:${PORT}`;

export async function browserSocketUrl() {
  const res = await fetch(`${BASE}/json/version`);
  if (!res.ok) throw new Error(`CDP not reachable on ${BASE}`);
  return (await res.json()).webSocketDebuggerUrl;
}

/** One request/response session against a CDP endpoint. */
export class CdpSession {
  #ws;
  #id = 0;
  #pending = new Map();
  #handlers = new Map();

  static async connect(url) {
    const session = new CdpSession();
    session.#ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      session.#ws.addEventListener('open', resolve, { once: true });
      session.#ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    session.#ws.addEventListener('message', (event) => session.#onMessage(event.data));
    return session;
  }

  #onMessage(raw) {
    const msg = JSON.parse(raw);
    if (msg.id && this.#pending.has(msg.id)) {
      const { resolve, reject } = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    this.#handlers.get(msg.method)?.forEach((fn) => fn(msg.params));
  }

  on(method, fn) {
    if (!this.#handlers.has(method)) this.#handlers.set(method, []);
    this.#handlers.get(method).push(fn);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`${method} timed out`));
      }, 20_000).unref?.();
    });
  }

  close() {
    this.#ws.close();
  }
}

/**
 * Target.getTargets sees every target type — including extension service
 * workers, which /json/list omits.
 */
export async function allTargets() {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    return targetInfos;
  } finally {
    session.close();
  }
}

/** Attach to a page target and evaluate an expression in it. */
export async function evaluateIn(match, expression) {
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');
    const target = targetInfos.find(
      (t) => t.type === 'page' && (t.url.includes(match) || t.title?.includes(match)),
    );
    if (!target) {
      throw new Error(`no page target matching "${match}" (open one first)`);
    }

    const { sessionId } = await session.send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const result = await session.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  } finally {
    session.close();
  }
}

/* ---------- CLI ---------- */

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cdp.mjs')) {
  const [command, ...rest] = process.argv.slice(2);

  if (command === 'targets') {
    const targets = await allTargets();
    console.log(`${targets.length} targets\n`);
    for (const t of targets) {
      console.log(`  ${t.type.padEnd(16)} ${(t.title || '').slice(0, 34).padEnd(36)} ${(t.url || '').slice(0, 70)}`);
    }
  } else if (command === 'eval') {
    console.log(JSON.stringify(await evaluateIn(rest[0], rest.slice(1).join(' ')), null, 2));
  } else {
    console.log('usage: cdp.mjs targets | cdp.mjs eval <url-substring> "<expression>"');
  }
}

import { getSettings, setSettings, clearToken, agentBase } from './storage.js';

/**
 * HTTP client for the local agent. Lives in the service worker only.
 *
 * MV3 workers are killed when idle, so nothing is cached in module scope —
 * every call re-reads settings. Treat each invocation as a cold start.
 */

class AgentError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, token, port } = {}) {
  const settings = await getSettings();
  const base = agentBase({ port: port ?? settings.port });
  const headers = {};
  const auth = token ?? settings.token;
  if (auth) headers.authorization = `Bearer ${auth}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    // Connection refused is the overwhelmingly common case: agent not running.
    throw new AgentError('agent_unreachable', 0);
  }

  const text = await res.text();
  const data = text ? safeParse(text) : null;

  if (!res.ok) {
    throw new AgentError(data?.error ?? `http_${res.status}`, res.status);
  }
  return data;
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function health(port) {
  return request('/health', { port });
}

/** Exchange the printed code for the bearer token, then persist it. */
export async function pair({ code, port }) {
  const data = await request('/pair', { method: 'POST', body: { code }, port });
  await setSettings({ token: data.token, port });
  return data;
}

export async function unpair() {
  await clearToken();
}

export async function whoami() {
  return request('/whoami');
}

/** Connection state for the UI, without throwing. */
export async function status() {
  const settings = await getSettings();
  try {
    const info = await health(settings.port);
    if (!settings.token) return { state: 'unpaired', agent: info, port: settings.port };
    try {
      await whoami();
      return { state: 'ready', agent: info, port: settings.port };
    } catch (err) {
      // A stored token the agent no longer accepts — home wiped, or re-paired
      // elsewhere. Surface it rather than silently failing later.
      return { state: 'token_rejected', agent: info, port: settings.port, error: err.code };
    }
  } catch (err) {
    return { state: 'agent_unreachable', port: settings.port, error: err.code };
  }
}

export { AgentError };

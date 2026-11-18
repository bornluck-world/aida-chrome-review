/**
 * The drawboard's calls to the agent (D440), from the agent's own origin: the
 * session cookie the login set (HttpOnly, never read here) and the CSRF token
 * the page was served with. No bearer token is ever in this page.
 */

const csrf = document.querySelector('meta[name="aida-csrf"]')?.content ?? '';

export class ApiError extends Error {
  constructor(status, code, detail) {
    super(detail || code || `The agent answered ${status}.`);
    this.status = status;
    this.code = code;
  }
}

async function call(path, { method = 'GET', json, raw, type } = {}) {
  const headers = { 'x-aida-csrf': csrf };
  let body;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (raw !== undefined) {
    headers['content-type'] = type || raw.type || 'application/octet-stream';
    body = raw;
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'unreachable', 'The agent could not be reached.');
  }
  // Signed out (the session ended): the login page, which comes back here.
  if (res.status === 401) {
    location.reload();
    throw new ApiError(401, 'sign_in_required', 'Signed out.');
  }
  return res;
}

async function json(path, options) {
  const res = await call(path, options);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error, data?.detail);
  return data;
}

const enc = encodeURIComponent;

export const api = {
  sessions: () => json('/sessions'),
  lastBoard: () => json('/boards/last'),
  board: (id) => json(`/boards/${enc(id)}`),
  saveBoard: (id, board) => json(`/boards/${enc(id)}`, { method: 'PUT', json: board }),
  saveLayer: (id, layer, blob) => json(`/boards/${enc(id)}/layers/${enc(layer)}`, { method: 'PUT', raw: blob, type: 'image/png' }),
  async layer(id, layer) {
    const res = await call(`/boards/${enc(id)}/layers/${enc(layer)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new ApiError(res.status, 'layer_unreadable', 'A layer could not be read.');
    return res.blob();
  },
  saveExport: (id, name, blob) => json(`/boards/${enc(id)}/exports?name=${enc(name)}`, { method: 'POST', raw: blob, type: 'image/png' }),
  fonts: () => json('/boards/fonts'),
  uploadFont: (name, file) => json(`/boards/fonts?name=${enc(name)}`, { method: 'POST', raw: file, type: 'application/octet-stream' }),
  fontUrl: (file) => `/boards/fonts/${enc(file)}`,
};

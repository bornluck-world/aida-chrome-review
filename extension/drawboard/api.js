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

async function file(path, why) {
  const res = await call(path);
  if (!res.ok) throw new ApiError(res.status, 'unreadable', why);
  return res.blob();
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
  // `op`: an export the chat asked for (D454), so its path goes back to it.
  saveExport: (id, name, blob, op = null) => json(`/boards/${enc(id)}/exports?name=${enc(name)}${op ? `&op=${enc(op)}` : ''}`, { method: 'POST', raw: blob, type: blob.type || 'image/png' }),
  // What the page made of a drawing the chat asked for (D454).
  opResult: (id, n, result) => json(`/boards/${enc(id)}/ops/${enc(n)}/result`, { method: 'POST', json: result }),
  // Steps 2 and 3 (D441): what goes to the model, the Tray, the model's actions, the sections' models.
  saveSend: (id, name, blob) => json(`/boards/${enc(id)}/send/${enc(name)}`, { method: 'PUT', raw: blob, type: 'image/png' }),
  status: (id) => json(`/boards/${enc(id)}/status`),
  ackOps: (id, upTo) => json(`/boards/${enc(id)}/ops/ack`, { method: 'POST', json: { upTo } }),
  removeTray: (id, n) => json(`/boards/${enc(id)}/tray/${enc(n)}`, { method: 'DELETE' }),
  // A part Keep my pixels cut out, into Made under Layers (D633).
  keepPart: (id, part, of, blob) => json(`/boards/${enc(id)}/tray/parts?part=${enc(part)}&of=${enc(of)}`, { method: 'POST', raw: blob, type: 'image/png' }),
  async trayPicture(id, n) {
    const res = await call(`/boards/${enc(id)}/tray/${enc(n)}/picture`);
    if (!res.ok) throw new ApiError(res.status, 'picture_unreadable', 'The picture could not be read.');
    return res.blob();
  },
  traySvg: (id, n) => file(`/boards/${enc(id)}/tray/${enc(n)}/svg`, 'The SVG could not be read.'),
  // Nano Banana 3 (D622): the keys that have it and its prices; a job, and what it is made of and makes.
  drawers: () => json('/boards/drawers'),
  saveInput: (id, name, png) => json(`/boards/${enc(id)}/input/${enc(name)}`, { method: 'PUT', raw: png, type: 'image/png' }),
  jobs: (id) => json(`/boards/${enc(id)}/jobs`),
  startJob: (id, body) => json(`/boards/${enc(id)}/jobs`, { method: 'POST', json: body }),
  job: (id, job) => json(`/boards/${enc(id)}/jobs/${enc(job)}`),
  stopJob: (id, job) => json(`/boards/${enc(id)}/jobs/${enc(job)}`, { method: 'DELETE' }),
  jobFile: (id, job, name) => file(`/boards/${enc(id)}/jobs/${enc(job)}/files/${enc(name)}`, 'What was made could not be read.'),
  map: (id, layer, map) => file(`/boards/${enc(id)}/maps/${enc(layer)}/${enc(map)}`, 'A map could not be read.'),
  saveMap: (id, layer, map, png) => json(`/boards/${enc(id)}/maps/${enc(layer)}/${enc(map)}`, { method: 'PUT', raw: png, type: 'image/png' }),
  media: (id) => json(`/sessions/${enc(id)}/media`),
  params: (provider, model) => json(`/boards/params?provider=${enc(provider)}&model=${enc(model)}`),
  // Find them (D630): who would be asked, and the objects the chat's model names.
  objectsWho: (id) => json(`/boards/${enc(id)}/objects`),
  findObjects: (id, body) => json(`/boards/${enc(id)}/objects`, { method: 'POST', json: body }),
  fonts: () => json('/boards/fonts'),
  uploadFont: (name, file) => json(`/boards/fonts?name=${enc(name)}`, { method: 'POST', raw: file, type: 'application/octet-stream' }),
  fontUrl: (file) => `/boards/fonts/${enc(file)}`,
};

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Manage → Net Proxy and MCP as Models has it (D621): a row of sub-tabs, and
 * every block a card that folds, its state in its header, its fold and the
 * sub-tab kept in this browser; a header's On tick saved at once on what was
 * saved before; changed from any signed-in panel.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

const fn = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  const start = panelJs.lastIndexOf('\n', at) + 1;
  return panelJs.slice(start, panelJs.indexOf('\n}\n', at) + 2);
};
const constant = (name) => {
  const at = panelJs.indexOf(`const ${name} = `);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('};\n', at) + 3);
};

/** Just enough of an element. */
function node(id = '') {
  const listeners = {};
  const attrs = new Map();
  const classes = new Set();
  return {
    id,
    dataset: {},
    textContent: '',
    hidden: false,
    checked: false,
    disabled: false,
    children: [],
    listeners,
    get open() { return attrs.has('open'); },
    setAttribute(k, v) { attrs.set(k, v); },
    removeAttribute(k) { attrs.delete(k); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    addEventListener(type, f) { (listeners[type] ??= []).push(f); },
    fire(type, e = {}) { for (const f of listeners[type] ?? []) f(e); },
    replaceChildren(...kids) { this.children = kids; },
    append(...kids) { this.children.push(...kids); },
    querySelectorAll: () => [],
  };
}

function storage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}

function lift(names, consts = [], scope = {}) {
  const body = `with (scope) { ${consts.map(constant).join('\n')}\n${names.map(fn).join('\n')}\nreturn { ${names.join(', ')} }; }`;
  return new Function('scope', body)(scope);
}

test('D621: the markup: two sub-tabs each, every block a folding card, the ids the code reads kept', () => {
  for (const id of ['netTabOut', 'netTabIn', 'netOutPane', 'netInPane', 'mcpTabServer', 'mcpTabClient', 'mcpServerPane', 'mcpClientPane']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  for (const id of ['netOutOn', 'netOutKind', 'netOutHost', 'netOutPort', 'netOutShell', 'netOutNoProxy', 'netOutSave', 'netOutCheck', 'netOutResult', 'netOutSystem',
    'netInOn', 'netInListen', 'netInPort', 'netInWhite', 'netInBlack', 'netInAnyPort', 'netInSave', 'netInResult', 'netFirewall', 'netInTyping', 'netInRecent', 'netInOpen',
    'mcpWaitingBlock', 'mcpWaiting', 'mcpLocalOn', 'mcpLocalLines', 'mcpCloudflared', 'mcpPort', 'mcpBrowser', 'mcpShell', 'mcpTunnelSave', 'mcpQuick', 'mcpNamed',
    'mcpNamedHost', 'mcpNamedToken', 'mcpNamedSave', 'mcpNamedRemove', 'mcpNamedService']) {
    assert.equal(html.split(`id="${id}"`).length, 2, `${id} once`);
  }
  const net = html.slice(html.indexOf('id="manageNetPanel"'), html.indexOf('id="manageMcpPanel"'));
  const mcp = html.slice(html.indexOf('id="manageMcpPanel"'), html.indexOf('id="manageTunnelPanel"'));
  assert.equal((net.match(/<details class="sub-card fold-card"[^>]*data-fold="/g) ?? []).length, 8, 'three Outgoing cards and five Incoming');
  assert.equal((mcp.match(/class="sub-card fold-card[^"]*"[^>]*data-fold="/g) ?? []).length, 5, 'Waiting, This PC, settings, Quick, Named');
  assert.match(mcp, /class="models-tab is-placeholder" id="mcpTabClient"[^>]*title="Not built yet \(D614\)"/);
  assert.match(mcp, /Not built yet \(D614\)/);
  // The On ticks sit in their cards' headers.
  assert.match(net, /<summary>\s*<label class="sub-enabled"[^>]*><input type="checkbox" id="netOutOn"/);
  assert.match(net, /<summary>\s*<label class="sub-enabled"[^>]*><input type="checkbox" id="netInOn"/);
  assert.match(mcp, /<summary>\s*<label class="sub-enabled"[^>]*><input type="checkbox" id="mcpLocalOn"/);
  // No "change this on the PC AIDA runs on" any more, and nothing greys out.
  assert.doesNotMatch(html, /manageNetRemote|manageMcpRemote/);
  assert.doesNotMatch(panelJs, /manageNetRemote|manageMcpRemote|node\.disabled = !local/);
  assert.match(css, /\.fold-card \.sub-dot\[data-tone='bad'\]/);
});

test('D621: a card opens as it was left, keeps its fold, and a tick in its header does not fold it', () => {
  const localStorage = storage();
  const card = node();
  card.dataset.fold = 'net-out-proxy';
  card.setAttribute('open', '');
  const tick = node();
  card.querySelectorAll = () => [tick];
  const root = { querySelectorAll: () => [card] };
  const api = lift(['readFolds', 'keepFold', 'setupFoldCards'], [], { localStorage, FOLDS_KEY: 'aida.folds', JSON });
  api.setupFoldCards(root);
  assert.equal(card.open, true, 'its markup\'s fold the first time');
  card.removeAttribute('open');
  card.fire('toggle');
  assert.deepEqual(JSON.parse(localStorage.getItem('aida.folds')), { 'net-out-proxy': false });
  let stopped = false;
  tick.fire('click', { stopPropagation: () => { stopped = true; } });
  assert.equal(stopped, true, 'the tick acts without folding');

  // Opened again elsewhere: shut as it was left.
  const again = node();
  again.dataset.fold = 'net-out-proxy';
  again.setAttribute('open', '');
  api.setupFoldCards({ querySelectorAll: () => [again] });
  assert.equal(again.open, false);
  localStorage.setItem('aida.folds', 'not json');
  assert.deepEqual(api.readFolds(), {});
});

test('D621: sub-tabs: the chosen one shown, kept, and the kept one shown next time', () => {
  const localStorage = storage();
  const nodes = Object.fromEntries(['a', 'aPane', 'b', 'bPane'].map((id) => [id, node(id)]));
  const scope = { localStorage, el: (id) => nodes[id] ?? null };
  const api = lift(['foldTabs'], [], scope);
  const tabs = { out: ['a', 'aPane'], in: ['b', 'bPane'] };
  api.foldTabs('aida.tab.net', tabs, 'out');
  assert.deepEqual([nodes.aPane.hidden, nodes.bPane.hidden], [false, true]);
  nodes.b.fire('click');
  assert.deepEqual([nodes.aPane.hidden, nodes.bPane.hidden], [true, false]);
  assert.equal(nodes.b.getAttribute('aria-selected'), 'true');
  assert.equal(localStorage.getItem('aida.tab.net'), 'in');
  const again = Object.fromEntries(['a', 'aPane', 'b', 'bPane'].map((id) => [id, node(id)]));
  lift(['foldTabs'], [], { localStorage, el: (id) => again[id] ?? null }).foldTabs('aida.tab.net', tabs, 'out');
  assert.deepEqual([again.aPane.hidden, again.bPane.hidden], [true, false], 'Incoming, as left');
  localStorage.setItem('aida.tab.net', 'gone');
  lift(['foldTabs'], [], { localStorage, el: (id) => again[id] ?? null }).foldTabs('aida.tab.net', tabs, 'out');
  assert.equal(again.aPane.hidden, false, 'an unknown one falls back');
});

test('D621: each Net Proxy header says its state, readable with the card shut', () => {
  const nodes = {};
  const el = (id) => (nodes[id] ??= node(id));
  const api = lift(['foldState', 'renderNetHeads'], ['NET_KIND_WORDS'], { el });
  api.renderNetHeads({
    out: { on: true, kind: 'socks5h', host: '192.168.0.230', port: 8788, noProxy: ['localhost', '10.0.0.0/8', 'example.lan'] },
    in: { on: true, whitelist: ['network'], blacklist: ['192.168.0.9'] },
    incoming: { listening: { host: '0.0.0.0', port: 8788 } },
    addresses: ['192.168.0.5', '100.64.0.2'],
    system: { HTTP_PROXY: 'http://x' },
  });
  assert.equal(nodes.netOutState.textContent, 'On · SOCKS5h 192.168.0.230:8788');
  assert.equal(nodes.netOutDot.dataset.tone, 'ok');
  assert.equal(nodes.netNoProxyState.textContent, '3 entries');
  assert.equal(nodes.netCoversState.textContent, 'this PC also sets HTTP_PROXY');
  assert.equal(nodes.netInState.textContent, 'Listening on 0.0.0.0:8788');
  assert.equal(nodes.netWhoState.textContent, 'whitelist 1 · blacklist 1');
  assert.equal(nodes.netWhoDot.dataset.tone, 'muted');
  assert.equal(nodes.netTypingState.textContent, '2 addresses');

  api.renderNetHeads({ out: { on: false }, in: { on: true, whitelist: ['*'] }, incoming: { error: 'Port 8788 is in use' } });
  assert.equal(nodes.netOutState.textContent, 'Off');
  assert.equal(nodes.netOutDot.dataset.tone, 'muted');
  assert.equal(nodes.netNoProxyState.textContent, 'None');
  assert.equal(nodes.netInState.textContent, 'Port 8788 is in use');
  assert.equal(nodes.netInDot.dataset.tone, 'bad');
  assert.equal(nodes.netInState.dataset.tone, 'bad');
  assert.equal(nodes.netWhoState.textContent, 'every address');
  assert.equal(nodes.netWhoDot.dataset.tone, 'warn');
  api.renderNetHeads({ out: {}, in: { on: true, whitelist: [] }, incoming: {} });
  assert.equal(nodes.netInState.textContent, 'Not listening');
  assert.equal(nodes.netInDot.dataset.tone, 'warn');
  assert.equal(nodes.netWhoState.textContent, 'nobody');
  api.renderNetHeads({ out: {}, in: {}, incoming: {} });
  assert.equal(nodes.netTypingState.textContent, 'Incoming is off');
  // The firewall's header: the worst of its lines.
  assert.match(panelJs, /const worst = lines\.map\(\(l\) => NET_FIREWALL_STATES\[l\.state\]/);
  assert.match(constant('NET_FIREWALL_STATES'), /ours: \['ok', 'Rule in place'\][\s\S]*none: \['warn', 'No rule'\][\s\S]*blocked: \['bad', 'Blocked'\]/);
});

test('D621: a header\'s On tick saves at once on what was saved, and an edit not saved stays', async () => {
  const nodes = {};
  const el = (id) => (nodes[id] ??= node(id));
  const sent = [];
  let answer = null;
  const scope = {
    el,
    MSG: { NET_PROXY_OUT: 'out', NET_PROXY_IN: 'in' },
    netView: { out: { on: false, kind: 'socks5', host: '10.0.0.2', port: 1080, shell: true, noProxy: ['localhost'] }, in: { on: false, listen: '0.0.0.0', port: 8788, whitelist: ['network'], blacklist: [], anyPort: false } },
    send: async (type, body) => { sent.push([type, body]); return answer; },
    renderNet: (view) => { scope.rendered = view; },
    netSay: (id, text, tone) => { scope.said = [id, text, tone]; },
    explainReply: (r) => r.error,
    loadNetRecent: () => {},
    loadNetFirewall: () => {},
  };
  const api = lift(['saveNetOn'], [], scope);
  el('netOutHost').value = 'typed but not saved';
  el('netOutOn').checked = true;
  answer = { ok: true, data: { out: { on: true } } };
  await api.saveNetOn('out');
  assert.deepEqual(sent.at(-1), ['out', { on: true, kind: 'socks5', host: '10.0.0.2', port: 1080, shell: true, noProxy: ['localhost'] }]);
  assert.equal(scope.said[1], 'On: AIDA’s requests go through it now.');
  el('netInOn').checked = true;
  answer = { ok: false, error: 'no' };
  await api.saveNetOn('in');
  assert.deepEqual(sent.at(-1), ['in', { on: true, listen: '0.0.0.0', port: 8788, whitelist: ['network'], blacklist: [], anyPort: false }]);
  assert.equal(nodes.netInOn.checked, false, 'refused: the tick goes back');
  assert.deepEqual(scope.said, ['netInResult', 'no', 'bad']);
  // Wired: the ticks save at once; the forms keep their edits through a redraw.
  assert.match(panelJs, /el\('netOutOn'\)\?\.addEventListener\('change', \(\) => saveNetOn\('out'\)\);/);
  assert.match(panelJs, /el\('netInOn'\)\?\.addEventListener\('change', \(\) => saveNetOn\('in'\)\);/);
  assert.match(fn('renderNet'), /if \(!netOutDirty\) \{[\s\S]*el\('netOutHost'\)\.value/);
});

test('D621: MCP: a tunnel\'s state and Start in its header; a new command waiting opens its card', () => {
  const nodes = {};
  const el = (id) => (nodes[id] ??= node(id));
  const scope = {
    el,
    document: { createElement: () => node() },
    MSG: {},
    MCP_STATE_WORDS: { off: 'Off', starting: 'Starting…', on: 'On', error: 'Stopped' },
    mcpButton: (text) => ({ text }),
    mcpCopyLine: (label, text) => ({ label, text }),
    mcpDo: async () => null,
    netSay: () => {},
    URL,
  };
  const api = lift(['foldState', 'mcpHost', 'renderMcpTunnel'], ['MCP_STATE_TONES'], scope);
  api.renderMcpTunnel(el('mcpQuick'), 'quick', { state: 'on', url: 'https://abc.trycloudflare.com/s3cret/mcp' }, { note: 'n', actions: 'mcpQuickActions', dot: 'mcpQuickDot', state: 'mcpQuickState' });
  assert.equal(nodes.mcpQuickState.textContent, 'On · abc.trycloudflare.com', 'the host, not the secret');
  assert.equal(nodes.mcpQuickDot.dataset.tone, 'ok');
  assert.deepEqual(nodes.mcpQuickActions.children.map((b) => b.text), ['Stop']);
  assert.ok(nodes.mcpQuick.children.some((c) => c.label === 'URL' && c.text.includes('s3cret')), 'the URL to copy, in the body');
  api.renderMcpTunnel(el('mcpNamed'), 'named', { state: 'error', error: 'bad token' }, { actions: 'mcpNamedActions', dot: 'mcpNamedDot', state: 'mcpNamedState' });
  assert.equal(nodes.mcpNamedState.textContent, 'Stopped');
  assert.equal(nodes.mcpNamedDot.dataset.tone, 'bad');
  assert.deepEqual(nodes.mcpNamedActions.children.map((b) => b.text), ['Start', 'New secret']);

  const waiting = lift(['foldState', 'renderMcpWaiting'], [], {
    ...scope,
    mcpWaitingSeen: 0,
    mcpButton: () => node(),
    send: async () => ({ ok: true }),
    refreshMcp: () => {},
    explainReply: () => '',
  });
  const block = el('mcpWaitingBlock');
  block.removeAttribute('open');
  waiting.renderMcpWaiting([{ jobId: 'j1', command: 'ls', via: 'quick' }]);
  assert.equal(block.hidden, false);
  assert.equal(block.open, true, 'a new command opens it');
  assert.equal(nodes.mcpWaitingState.textContent, '1 command');
  block.removeAttribute('open');
  waiting.renderMcpWaiting([{ jobId: 'j1', command: 'ls', via: 'quick' }]);
  assert.equal(block.open, false, 'the same one does not open it again');
  waiting.renderMcpWaiting([]);
  assert.equal(block.hidden, true);
});

test('D649: Manage → Tunnel: its own cards, drawn as MCP\'s are, with its own link, messages and words', async () => {
  for (const id of ['manageTunnelPanel', 'tunnelCloudflared', 'tunnelPassword', 'tunnelPort', 'tunnelShellNote', 'tunnelSave', 'tunnelResult',
    'tunnelQuick', 'tunnelQuickActions', 'tunnelNamed', 'tunnelNamedActions', 'tunnelNamedHost', 'tunnelNamedToken', 'tunnelNamedSave', 'tunnelNamedRemove', 'tunnelNamedService', 'tunnelNamedResult']) {
    assert.equal(html.split(`id="${id}"`).length, 2, `${id} once`);
  }
  const nodes = {};
  const el = (id) => (nodes[id] ??= node(id));
  const sent = [];
  const said = [];
  const scope = {
    el,
    document: { createElement: () => node() },
    MSG: { MCP_SERVER_START: 'mcp', TUNNEL_START: 't-start', TUNNEL_STOP: 't-stop', TUNNEL_SECRET: 't-secret' },
    MCP_STATE_WORDS: { off: 'Off', starting: 'Starting…', on: 'On', error: 'Stopped' },
    MCP_SHELL_WORDS: { off: 'off', approve: 'ask me', auto: 'automatic' },
    mcpButton: (text, onClick) => ({ text, onClick }),
    mcpCopyLine: (label, text) => ({ label, text }),
    mcpDo: () => assert.fail('an MCP message from the Tunnel tab'),
    send: async (type, body) => { sent.push([type, body]); return { ok: true, data: view }; },
    explainReply: (r) => r.detail ?? r.error,
    netSay: (_id, text) => said.push(text),
    tunnelView: null,
    tunnelPortDirty: false,
    tunnelNamedDirty: false,
    globalThis: { location: { hostname: 'aida.example.com' } },
    URL,
  };
  scope.tunnelHere = (t) => Boolean(t?.url) && new URL(t.url).hostname === 'aida.example.com';
  const view = {
    port: 8790,
    password: { set: true, locked: false },
    ownShell: 'auto',
    cloudflared: { path: '/usr/local/bin/cloudflared' },
    listener: {},
    quick: { state: 'on', url: 'https://abc.trycloudflare.com/open/s3cret' },
    named: { state: 'on', url: 'https://aida.example.com/open/other', hostname: 'aida.example.com', token: '••••Q==' },
  };
  const api = lift(['foldState', 'mcpHost', 'renderMcpTunnel', 'renderCloudflared', 'tunnelDo', 'renderTunnel'], ['MCP_STATE_TONES'], scope);
  api.renderTunnel(view);
  assert.equal(nodes.tunnelSettingsState.textContent, 'cloudflared found · port 8790');
  assert.equal(nodes.tunnelPassword.hidden, true);
  assert.match(nodes.tunnelShellNote.textContent, /automatic, so they can also run commands/);
  assert.equal(nodes.tunnelQuickState.textContent, 'On · abc.trycloudflare.com', 'the host, not the secret');
  assert.ok(nodes.tunnelQuick.children.some((c) => c.label === 'Link' && c.text.includes('s3cret')));
  assert.doesNotMatch(nodes.tunnelQuick.children[0].textContent, /on this tunnel now/);
  assert.match(nodes.tunnelNamed.children[0].textContent, /on this tunnel now: Stop or New secret cuts this page off/, 'opened through it');
  await nodes.tunnelQuickActions.children[0].onClick();
  await nodes.tunnelNamedActions.children[1].onClick();
  assert.deepEqual(sent, [['t-stop', { kind: 'quick' }], ['t-secret', {}]]);

  // Cut off by its own click, through the tunnel it is on; a refusal is still said as it is.
  scope.send = async () => ({ ok: false, error: 'http_502' });
  await api.tunnelDo('t-stop', { kind: 'named' }, 'tunnelResult');
  assert.match(said.at(-1), /came through a tunnel that has now stopped/);
  scope.send = async () => ({ ok: false, error: 'invalid_request', detail: 'why not' });
  await api.tunnelDo('t-stop', { kind: 'named' }, 'tunnelResult');
  assert.equal(said.at(-1), 'why not');

  nodes.tunnelNamedHost.value = 'kept';
  scope.tunnelNamedDirty = true;
  api.renderTunnel({ ...view, password: { set: false, locked: false }, ownShell: 'off', named: null });
  assert.equal(nodes.tunnelNamedHost.value, 'kept', 'an edit not saved stays');
  assert.equal(nodes.tunnelSettingsState.textContent, 'No web panel password');
  assert.equal(nodes.tunnelPassword.hidden, false);
  assert.match(nodes.tunnelPassword.textContent, /will not start/);
  assert.doesNotMatch(nodes.tunnelShellNote.textContent, /run commands/);
  assert.equal(nodes.tunnelNamedState.textContent, 'Not set up');
  assert.match(panelJs, /event\.change === 'tunnel'/);
});

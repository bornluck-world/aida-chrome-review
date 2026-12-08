import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createBrowserTabs } from '../src/browser/tabs.js';
import { createMcpServer } from '../src/mcp/server.js';

/*
 * The MCP browser tools read over CDP, not the extension bridge.
 *
 * They used to call `page.content`, `tabs.list` and `tabs.open` on the bridge,
 * which a stdio MCP process never has. These run the real tool handlers
 * through a real MCP client, with `ctx.browser` standing in for Chrome, and
 * no bridge in the context at all — a tool that still reached for it would
 * throw on `undefined`.
 */

async function connect(browser) {
  const ctx = { config: { mcp: { browserTools: true, shell: false } }, browser };
  const { server } = createMcpServer(ctx, { clientName: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    call: async (name, args = {}) => {
      const out = await client.callTool({ name, arguments: args });
      return { text: out.content.map((c) => c.text).join(''), isError: Boolean(out.isError) };
    },
    close: () => client.close(),
  };
}

test('get_page_content reads the tab in front over CDP, selection and truncation included', async (t) => {
  const asked = [];
  const mcp = await connect({
    read: async (args) => {
      asked.push(args);
      return { id: 'T1', url: 'https://a.test/', title: 'A', text: 'x'.repeat(10), chars: 50, selection: 'picked' };
    },
  });
  t.after(() => mcp.close());

  const out = await mcp.call('get_page_content');
  assert.equal(out.isError, false);
  assert.deepEqual(asked, [{}], 'no id: the tab in front, as the bridge read the active tab');
  assert.match(out.text, /^url: https:\/\/a\.test\/\ntitle: A\n/);
  assert.match(out.text, /\nselection:\npicked\n/);
  assert.match(out.text, /\ntext \(truncated\):\nx{10}$/, 'chars beyond the text read means it was cut');
});

test('get_page_content leaves out an empty selection and does not call a whole page truncated', async (t) => {
  const mcp = await connect({
    read: async () => ({ url: 'https://a.test/', title: 'A', text: 'all', chars: 3, selection: '' }),
  });
  t.after(() => mcp.close());

  const out = await mcp.call('get_page_content');
  assert.doesNotMatch(out.text, /selection/);
  assert.match(out.text, /\ntext:\nall$/);
});

test('list_tabs marks the tabs in front and shows CDP ids', async (t) => {
  const mcp = await connect({
    list: async () => ({
      tabs: [
        { id: 'T1', title: 'A', url: 'https://a.test/', focused: true, visible: true },
        { id: 'T2', title: 'B', url: 'https://b.test/', focused: false, visible: true },
        { id: 'T3', title: 'C', url: 'https://c.test/', focused: false, visible: false },
      ],
    }),
  });
  t.after(() => mcp.close());

  const out = await mcp.call('list_tabs');
  assert.equal(out.text, [
    '* [T1] A — https://a.test/',
    '* [T2] B — https://b.test/',
    '  [T3] C — https://c.test/',
  ].join('\n'));
});

test('list_tabs says so when there are none', async (t) => {
  const mcp = await connect({ list: async () => ({ tabs: [] }) });
  t.after(() => mcp.close());
  assert.equal((await mcp.call('list_tabs')).text, '(no tabs)');
});

test('open_url opens through the browser and reports the new tab', async (t) => {
  const opened = [];
  const mcp = await connect({
    open: async ({ url }) => { opened.push(url); return { id: 'T9', url }; },
  });
  t.after(() => mcp.close());

  const out = await mcp.call('open_url', { url: 'https://a.test/' });
  assert.deepEqual(opened, ['https://a.test/']);
  assert.equal(out.text, 'Opened tab T9: https://a.test/');
});

test('no Chrome with a debug port is a tool error the caller can read, not a hang', async (t) => {
  // The real CDP reader, with nothing listening: the message names the port.
  const browser = createBrowserTabs({}, { connect: async () => { throw new Error('ECONNREFUSED'); } });
  const mcp = await connect(browser);
  t.after(() => mcp.close());

  for (const [name, args] of [['get_page_content', {}], ['list_tabs', {}], ['open_url', { url: 'https://a.test/' }]]) {
    const out = await mcp.call(name, args);
    assert.equal(out.isError, true, name);
    assert.match(out.text, /No Chrome with a debug port on 19222/, name);
  }
});

/* ---------- open, over CDP ---------- */

function cdp() {
  const calls = [];
  const session = {
    close() { this.closed = true; },
    async send(method, params) {
      calls.push([method, params]);
      if (method === 'Target.createTarget') return { targetId: 'NEW' };
      throw new Error(`unexpected ${method}`);
    },
  };
  let connected = 0;
  const tabs = createBrowserTabs({}, { connect: async () => { connected += 1; return session; } });
  return { calls, session, tabs, connected: () => connected };
}

test('open creates one target at the URL and closes the session', async () => {
  const b = cdp();
  const out = await b.tabs.open({ url: 'https://a.test/x?y=1' });
  assert.deepEqual(b.calls, [['Target.createTarget', { url: 'https://a.test/x?y=1' }]]);
  assert.deepEqual(out, { port: 19222, id: 'NEW', url: 'https://a.test/x?y=1' });
  assert.equal(b.session.closed, true);
});

test('open refuses anything but http(s) before touching Chrome', async () => {
  const b = cdp();
  for (const url of ['file:///etc/hosts', 'chrome://settings', 'javascript:alert(1)', 'not a url', '', undefined]) {
    await assert.rejects(() => b.tabs.open({ url }), (err) => err.code === 'invalid_url', String(url));
  }
  assert.equal(b.connected(), 0, 'a refused URL never opens a CDP connection');
});

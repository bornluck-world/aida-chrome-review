import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

import { startTestAgent } from './helpers.js';
import { renderMarkdown } from '../../extension/sidepanel/markdown.js';
import { diagrams, checkAnswer, MAX_SOURCE } from '../../extension/sidepanel/diagram.js';
import { DIAGRAM_FILES } from '../src/web/routes.js';

/**
 * Mermaid diagrams (D327): drawn in a sandboxed frame, shown in the panel as
 * an image, never as markup. The frame itself is only exercised in a browser;
 * here it is stood in for, and what crosses back from it is checked.
 */

function fakeDocument() {
  const node = (tag) => {
    const n = {
      tag, className: '', title: '', textContent: '', children: [], style: {}, dataset: {}, listeners: {}, src: '', alt: '', width: 0,
      classList: {
        add(c) { n.className = [n.className, c].filter(Boolean).join(' '); },
        remove(c) { n.className = n.className.split(' ').filter((x) => x !== c).join(' '); },
        contains(c) { return n.className.split(' ').includes(c); },
      },
      append(...kids) { n.children.push(...kids); },
      replaceChildren(...kids) { n.children = kids; },
      addEventListener(type, fn) { (n.listeners[type] ??= []).push(fn); },
    };
    return n;
  };
  return { createElement: node, createTextNode: (text) => ({ text }) };
}

async function drawnWith(stand, src) {
  const saved = { document: globalThis.document, cached: diagrams.cached, draw: diagrams.draw };
  globalThis.document = fakeDocument();
  Object.assign(diagrams, stand);
  try {
    const host = document.createElement('div');
    renderMarkdown(host, src);
    await new Promise((r) => setTimeout(r, 0));
    return host;
  } finally {
    globalThis.document = saved.document;
    diagrams.cached = saved.cached;
    diagrams.draw = saved.draw;
  }
}

const figureOf = (host) => host.children.find((n) => n.tag === 'figure');
const SRC = '```mermaid\nflowchart LR\n  A --> B\n```';

test('a closed mermaid fence is drawn as an image, with its source to copy', async () => {
  const asked = [];
  const host = await drawnWith({
    cached: () => null,
    draw: async (source, dark) => { asked.push([source, dark]); return { url: 'data:image/svg+xml;charset=utf-8,%3Csvg%3E', width: 320, height: 90 }; },
  }, SRC);
  assert.deepEqual(asked, [['flowchart LR\n  A --> B', false]]);
  const figure = figureOf(host);
  assert.equal(figure.className, 'md-diagram');
  const [img, copy] = figure.children;
  assert.deepEqual([img.tag, img.className, img.src.slice(0, 18), img.alt, img.width], ['img', 'md-diagram-img', 'data:image/svg+xml', 'Diagram', 320]);
  assert.equal(copy.className, 'md-copy');
});

test('a redraw takes a finished drawing at once; a fence still open is code; a failure keeps the code and says why', async () => {
  const done = { url: 'data:image/svg+xml;charset=utf-8,x', width: 10, height: 10 };
  let drew = 0;
  const host = await drawnWith({ cached: () => done, draw: async () => { drew += 1; return done; } }, SRC);
  assert.equal(drew, 0, 'no second trip to the frame');
  assert.equal(figureOf(host).children[0].tag, 'img');

  const open = await drawnWith({ cached: () => null, draw: async () => { throw new Error('not asked'); } }, '```mermaid\nflowchart LR\n  A --');
  assert.equal(open.children[0].tag, 'pre', 'mid-stream it is the source being written');

  const failed = await drawnWith({ cached: () => null, draw: async () => ({ error: 'Parse error on line 2' }) }, SRC);
  const figure = figureOf(failed);
  assert.deepEqual(figure.children.map((n) => n.tag), ['pre', 'figcaption']);
  assert.equal(figure.children[1].textContent, 'Not drawn: Parse error on line 2');
  assert.ok(!figure.className.includes('is-pending'));
});

test('what the frame sends back is checked before it is shown, and only ever as an image url', () => {
  const ok = checkAnswer({ ok: true, svg: '<svg viewBox="0 0 10 5"><text>&lt;script&gt;</text></svg>', width: 10.4, height: 5 });
  assert.match(ok.url, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  assert.deepEqual([ok.width, ok.height], [10, 5]);
  assert.match(checkAnswer({ ok: true, svg: '<img src=x onerror=alert(1)>', width: 1, height: 1 }).error, /not shown/);
  assert.match(checkAnswer({ ok: true, svg: '<svg/>'.padEnd(5_000_001, ' '), width: 1, height: 1 }).error, /not shown/);
  assert.match(checkAnswer({ ok: true, svg: '<svg></svg>', width: 'wide', height: 1 }).error, /without a size/);
  assert.equal(checkAnswer({ ok: false, error: 'Lexical error' }).error, 'Lexical error');
  assert.equal(checkAnswer(null).error, 'The diagram could not be drawn.');
  assert.equal(MAX_SOURCE, 50_000);
});

test('the panel never runs Mermaid itself: no markup parsed, the frame sandboxed in both panels', () => {
  const read = (p) => readFileSync(new URL(`../../extension/${p}`, import.meta.url), 'utf8');
  const diagram = read('sidepanel/diagram.js');
  assert.doesNotMatch(diagram, /innerHTML|outerHTML|insertAdjacentHTML|DOMParser|setAttribute\(/);
  assert.doesNotMatch(read('sidepanel/index.html'), /mermaid\.min\.js/, 'the library is loaded by the frame alone');
  assert.match(read('sidepanel/mermaid-frame.html'), /<script src="\.\.\/vendor\/mermaid\.min\.js"><\/script>/);
  assert.match(read('sidepanel/mermaid-frame.js'), /securityLevel: 'strict'/);
  assert.match(read('sidepanel/mermaid-frame.js'), /if \(event\.source !== window\.parent\) return;/);
  assert.match(diagram, /if \(!frame \|\| event\.source !== frame\.contentWindow\) return;/, 'answers from the frame alone');
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.sandbox?.pages, ['sidepanel/mermaid-frame.html']);
  // The library, vendored with its licence and pinned by content.
  assert.ok(statSync(new URL('../../extension/vendor/mermaid.min.js', import.meta.url)).size > 2_000_000);
  assert.match(read('vendor/mermaid.LICENSE.txt'), /MIT License/);
});

test('web panel: the frame and its two scripts load without a session; the frame alone may be framed, sandboxed', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  assert.deepEqual(Object.keys(DIAGRAM_FILES), ['/ext/sidepanel/mermaid-frame.html', '/ext/sidepanel/mermaid-frame.js', '/ext/vendor/mermaid.min.js']);
  const page = await agent.fetch('/ext/sidepanel/mermaid-frame.html');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-security-policy'), "sandbox allow-scripts; frame-ancestors 'self'");
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  for (const path of ['/ext/sidepanel/mermaid-frame.js', '/ext/vendor/mermaid.min.js']) {
    const res = await agent.fetch(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'", `${path} keeps the default`);
    await res.arrayBuffer();
  }
  // Everything else is still behind the session.
  assert.equal((await agent.fetch('/ext/sidepanel/diagram.js')).status, 401);
  assert.equal((await agent.fetch('/ext/sidepanel/panel.js')).status, 401);
  assert.equal((await agent.fetch('/ext/vendor/balloon.min.css')).status, 401);
});

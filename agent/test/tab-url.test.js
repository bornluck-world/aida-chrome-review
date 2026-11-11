import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The URL on each row of the Tabs picker, and its Copy (D262). Lifted and run
 * (D139) against a small stand-in for the DOM.
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const SHOWN = panelJs.match(/^const TAB_URL_SHOWN = .*$/m)[0];

function node(tag) {
  return {
    tag, className: '', textContent: '', title: '', type: '', value: '', checked: false,
    children: [], attrs: {}, handlers: {},
    append(...kids) { this.children.push(...kids); },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { this.handlers[type] = fn; },
  };
}
const document = { createElement: node };

function lift({ copies = true } = {}) {
  const copied = [];
  const flashed = [];
  const tabUrlLine = new Function('document', 'copyText', 'flash', `${SHOWN}\n${source('tabUrlShown')}\n${source('tabUrlLine')}\nreturn tabUrlLine;`)(
    document,
    async (text) => { copied.push(text); return copies; },
    (button, text) => flashed.push(text),
  );
  return { tabUrlLine, copied, flashed };
}
const parts = (line) => ({ text: line.children[0], copy: line.children[1] });
const click = () => ({ prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} });

test('a URL up to 250 characters is shown whole, with no tooltip', () => {
  const { tabUrlLine } = lift();
  const url = `https://example.test/${'a'.repeat(250 - 'https://example.test/'.length)}`;
  assert.equal(url.length, 250);
  const { text } = parts(tabUrlLine(url));
  assert.equal(text.textContent, url);
  assert.equal(text.title, '', 'nothing hidden, so nothing to hover for');
});

test('a longer one is cut at 250 with an ellipsis, and the whole of it is the tooltip', () => {
  const { tabUrlLine } = lift();
  const url = `https://example.test/search?q=${'x'.repeat(400)}`;
  const { text } = parts(tabUrlLine(url));
  assert.equal(text.textContent, `${url.slice(0, 250)}…`);
  assert.equal(text.title, url);
});

test('Copy copies the whole URL, even the part not shown, without ticking the row', async () => {
  const { tabUrlLine, copied, flashed } = lift();
  const url = `data:text/html,${'<p>x</p>'.repeat(100)}`;
  const { copy } = parts(tabUrlLine(url));
  assert.equal(copy.textContent, 'Copy');
  assert.equal(copy.attrs['aria-label'], 'Copy the full URL');
  const event = click();
  await copy.handlers.click(event);
  assert.ok(event.prevented, 'the row is a label; the click must not tick it');
  assert.deepEqual(copied, [url]);
  assert.deepEqual(flashed, ['Copied']);
});

test('a refused clipboard says so', async () => {
  const { tabUrlLine, flashed } = lift({ copies: false });
  await parts(tabUrlLine('https://a.test/')).copy.handlers.click(click());
  assert.deepEqual(flashed, ['Blocked']);
});

test('the row carries the URL between the title and where the tab is', () => {
  const tabPickRow = new Function('document', 'tabUrlLine', 'closeTabButton', `${source('tabPickRow')}\nreturn tabPickRow;`)(
    document,
    (url) => ({ marker: 'url', url }),
    () => ({ marker: 'close' }),
  );
  const row = tabPickRow({ id: 't1', title: 'A', url: 'https://a.test/x', focused: true }, 19222);
  const [tick, text, close] = row.children;
  assert.equal(tick.checked, true);
  assert.equal(close.marker, 'close');
  const [title, url, where] = text.children;
  assert.equal(title.textContent, 'A');
  assert.deepEqual(url, { marker: 'url', url: 'https://a.test/x' });
  assert.equal(where.textContent, 'in front · t1');
});

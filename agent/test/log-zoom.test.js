import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Magnifying the transcript, the name box taking focus after a
 * switch, and the machine name no longer called "model" (D269). Lifted and run
 * where there is behaviour to run (D139).
 */

const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');
const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const at = panelJs.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is in panel.js`);
  return panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
};
const ZOOMS = panelJs.match(/^const LOG_ZOOMS = .*$/m)[0];

/** A transcript that scrolls, sized like the panel's. */
function fakeLog() {
  const props = {};
  const classes = new Set();
  return {
    props,
    classes,
    clientWidth: 360,
    clientHeight: 600,
    scrollLeft: 0,
    scrollTop: 900,
    get scrollWidth() { return Math.max(360, 338 * Number(props['--log-zoom'] ?? 1) + 22); },
    get scrollHeight() { return 3000 * Number(props['--log-zoom'] ?? 1); },
    style: { setProperty(k, v) { props[k] = v; } },
    classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); } },
  };
}

function lift() {
  const log = fakeLog();
  const ids = {};
  for (const id of ['logZoomReset', 'logZoomOut', 'logZoomIn']) ids[id] = { textContent: '', disabled: false };
  let rails = 0;
  const api = new Function('log', 'el', 'getComputedStyle', 'renderRails', `
    ${ZOOMS}
    let logZoom = 1;
    ${source('holdLogPlace')}
    ${source('nextLogZoom')}
    ${source('setLogZoom')}
    ${source('renderLogZoom')}
    return { setLogZoom, nextLogZoom, zoom: () => logZoom };
  `)(log, (id) => ids[id], () => ({ paddingLeft: '11px', paddingRight: '11px' }), () => { rails += 1; });
  return { ...api, log, ids, rails: () => rails };
}

test('− and + step through the zooms and stop at the ends', () => {
  const { nextLogZoom } = lift();
  assert.equal(nextLogZoom(1, 1), 1.25);
  assert.equal(nextLogZoom(1, -1), 0.75);
  assert.equal(nextLogZoom(3, 1), 3, 'no further than the last step');
  assert.equal(nextLogZoom(0.5, -1), 0.5, 'no smaller than the first');
  assert.equal(nextLogZoom(1.1, 1), 1.5, 'between steps, the next one up');
});

test('magnifying makes the text larger and lets it wrap: nothing to pan across (D305)', () => {
  const { setLogZoom, log, ids, rails } = lift();
  setLogZoom(2);
  assert.equal(log.props['--log-zoom'], '2');
  assert.equal(log.props['--log-width'], undefined, 'no line held at its 100% width');
  assert.ok(log.classes.has('is-zoomed'));
  assert.equal(log.scrollLeft, 0, 'never scrolled sideways');
  assert.equal(ids.logZoomReset.textContent, '200%');
  assert.equal(rails(), 1, 'the rails are redrawn for the new positions');
  assert.doesNotMatch(panelJs, /function (measureLogWidth|panLogTo)\(|is-panning|setPointerCapture\(pan/, 'no drag to pan');
});

test('the middle of the view stays in the middle', () => {
  const { setLogZoom, log } = lift();
  // At 100% the middle of the view is 1200 of 3000.
  setLogZoom(2);
  assert.equal(log.scrollTop + log.clientHeight / 2, 2400, 'still 40% of the way down');
});

test('100% gives the transcript back as it was, and the buttons say where the ends are', () => {
  const { setLogZoom, log, ids } = lift();
  setLogZoom(3);
  assert.equal(ids.logZoomIn.disabled, true);
  setLogZoom(1);
  assert.ok(!log.classes.has('is-zoomed'));
  assert.equal(log.scrollLeft, 0);
  assert.equal(ids.logZoomReset.textContent, '100%');
  setLogZoom(0.5);
  assert.equal(ids.logZoomOut.disabled, true);
});

test('zoom, not transform, so the scroll height and following the reply stay true; and it wraps', () => {
  const rule = panelCss.match(/\.log\.is-zoomed > \* \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /zoom: var\(--log-zoom, 1\);/);
  assert.doesNotMatch(rule, /width|transform/, 'left to wrap at the panel width');
  assert.doesNotMatch(panelCss, /\.log\.is-zoomed \{ overflow-x: auto;/);
  assert.match(panelCss, /\n\.log \{[^}]*overflow-x: hidden;/s, 'the transcript never scrolls sideways');
});

test('the buttons sit over the transcript, top left, and the rails stay unpositioned', () => {
  const frame = panelHtml.indexOf('<div class="log-frame">');
  const logAt = panelHtml.indexOf('<main id="log"');
  const zoom = panelHtml.indexOf('id="logZoom"');
  const rightRail = panelHtml.indexOf('id="promptRail"');
  assert.ok(frame < logAt && logAt < zoom && zoom < rightRail, 'in the frame with the transcript, not beside the rails');
  assert.match(panelCss, /\.log-frame \{[^}]*position: relative;/s);
  const zoomRule = panelCss.match(/\n\.log-zoom \{[^}]*\}/s)?.[0] ?? '';
  assert.match(zoomRule, /position: absolute;/);
  assert.match(zoomRule, /top: 6px;/);
  assert.match(zoomRule, /left: 6px;/);
  assert.doesNotMatch(zoomRule, /right:/);
});

test('focus in the name box no longer holds the conversation still; typing in it does', () => {
  // Focus is where a switch leaves you now, so a guard on focus would have
  // stopped the open conversation updating after every switch.
  const sync = source('syncOpenSession');
  assert.match(sync, /if \(renamingSession\) return;/);
  assert.doesNotMatch(sync, /document\.activeElement === el\('sessionName'\)/);
  assert.match(source('renderSessionPicker'), /if \(name && !renamingSession\) name\.value = /);
  assert.match(panelJs, /el\('sessionName'\)\?\.addEventListener\('input', \(\) => \{ renamingSession = true; \}\);/);
  assert.match(panelJs, /el\('sessionName'\)\?\.addEventListener\('blur', \(\) => \{ renamingSession = false; \}\);/);
});

test('the machine the agent runs on is not called "model"', () => {
  assert.match(panelHtml, /<span class="agent-host" id="agentHost">Connecting<\/span>/);
  assert.doesNotMatch(panelHtml, /id="model"/);
  const named = new Function('el', `${source('renderMachineName')}\nreturn renderMachineName;`);
  const host = { textContent: '', title: '' };
  named((id) => (id === 'agentHost' ? host : null))('Studio.local');
  assert.equal(host.textContent, 'Studio.local');
  assert.equal(host.title, 'The agent is running on Studio.local');
});

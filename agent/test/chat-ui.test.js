import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

test('the conversation is a box, and the panels beside it are not', () => {
  // The transcript scrolls under a composer that does not; without an edge the
  // two read as one column that happens to stop moving near the bottom.
  const rule = panelCss.match(/\.chat-conversation \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /border: 1px solid var\(--line\)/);
  assert.match(rule, /border-radius/);
  // Cut by the radius rather than squaring it off from the inside.
  assert.match(rule, /overflow: hidden/);
});

test('the transcript has a rail of prompts instead of a scrollbar', () => {
  assert.match(panelHtml, /id="promptRail"/);
  // Both vendor spellings: one alone leaves the bar drawn in the other engine.
  assert.match(panelCss, /\.log \{ scrollbar-width: none; \}/);
  assert.match(panelCss, /\.log::-webkit-scrollbar/);

  // A dot per prompt, read from the DOM — `messages` also holds turns that
  // never became a `.turn.user` element, and the rail marks screen positions.
  assert.match(panelJs, /log\.querySelectorAll\('\.turn\.user'\)/);
  // balloon.css draws from `aria-label`, so the tooltip is also the
  // accessible name — the dot must not be labelled "prompt 3".
  assert.match(panelJs, /dot\.setAttribute\('aria-label', tip\)/);
  assert.match(panelJs, /data-balloon-pos/);
  // Clicking one goes there.
  assert.match(panelJs, /scrollIntoView/);
});

test('the rail never clips the balloons it exists to show', () => {
  // It is the containing block for each dot's `::after`, so any overflow here
  // cuts the tooltip down to an 18px column — and one non-visible axis promotes
  // the other, so `overflow-y` alone would clip it sideways too.
  const rule = panelCss.match(/\.prompt-rail \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /overflow: visible/);
  // Comments stripped first: the rule explains why `overflow-y` is absent.
  assert.ok(!/overflow-y/.test(rule.replace(/\/\*[\s\S]*?\*\//g, '')), 'a scrolling rail clips its own tooltips');
  // The dots are made to fit instead — looser first, then tighter.
  assert.match(panelJs, /const RAIL_STEPS = /);
  assert.match(panelCss, /\.prompt-rail\.is-dense \.prompt-dot/);
  // And when even the tightest arrangement overflows, a native tooltip, which
  // no ancestor can clip.
  assert.match(panelJs, /dot\.title = tip;/);
  // Only then may the rail scroll — measured at 40 prompts, where the dots
  // otherwise overflowed by 25px and the last four were clipped away.
  assert.match(panelCss, /\.prompt-rail\.is-crowded \{[^}]*overflow-y: auto/s);
  assert.match(panelJs, /rail\.classList\.add\('is-dense', 'is-crowded'\)/);
  assert.match(panelJs, /rail\.classList\.remove\('is-crowded'\)/);
});

test('a hovered prompt is truncated rather than covering what you are reading', () => {
  assert.match(panelJs, /const PROMPT_TIP_MAX = \d+;/);
  const [, max] = panelJs.match(/const PROMPT_TIP_MAX = (\d+);/);
  assert.ok(Number(max) > 40 && Number(max) <= 200, 'a balloon is a glance, not a document');
  // Newlines flattened: a balloon is one run of text.
  assert.ok(panelJs.includes("replace(/\\s+/g, ' ')"), 'newlines are flattened');
});

test('Overview is the body that goes out, not only its system half', () => {
  // The conversation and the draft are the two parts that grow without bound;
  // a size that counts only the system block understates the request.
  assert.match(panelJs, /for \(const m of messages\) blocks\.push\(/);
  assert.match(panelJs, /you · unsent/);
  assert.match(panelJs, /blocks\.reduce\(\(n, \[, text\]\) => n \+ text\.length, 0\)/);
  // Live: redrawn from the cache when the pane opens and again at every turn
  // boundary — a reply that lands while Overview is showing grows the history
  // it claims to be previewing. Neither path may cost a round trip.
  assert.ok(panelJs.includes('  if (overviewOpen()) renderSentBody();\n}'), 'redrawn at every turn boundary');
  assert.ok(!/setTimeout\(renderSentBody/.test(panelJs));
});

test('the session picker gives the name back the moment one is chosen', () => {
  // Chrome hands focus back to the `select` when its popup closes, so a
  // `focus` listener re-expanded the row after `change` and the picked name
  // stayed hidden until you clicked elsewhere.
  assert.ok(
    !/el\('chatSession'\)\?\.addEventListener\('focus'/.test(panelJs),
    'focus re-expands the picker after a choice',
  );
  assert.match(panelJs, /el\('chatSession'\)\?\.addEventListener\('keydown'/);
  assert.match(panelJs, /el\('chatSession'\)\?\.addEventListener\('change'[\s\S]{0,80}setPickerOpen\(false\)/);
});

test('the two button pairs are joined, equal, and eight characters wide', () => {
  for (const ids of [['sessionNew', 'sessionDelete'], ['chatModelApply', 'chatModelCancel']]) {
    const pair = panelHtml.match(/<div class="btn-pair">[\s\S]*?<\/div>/g) ?? [];
    assert.ok(
      pair.some((block) => ids.every((id) => block.includes(`id="${id}"`))),
      `${ids.join(' + ')} are one pair`,
    );
  }
  const rule = panelCss.match(/\.btn-pair button \{[^}]*\}/s)?.[0] ?? '';
  // Measured from the button's own font, so it tracks a font change.
  assert.match(rule, /min-width: 8ch/);
  // Flush: the shared edge is one line, not two borders touching.
  assert.match(panelCss, /\.btn-pair button:last-child \{[^}]*margin-left: -1px/s);
});

test('the model row is built like the session row above it', () => {
  assert.match(panelHtml, /<div class="model-pick">/);
  const rule = panelCss.match(/\.model-pick \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /border: 1px solid var\(--line\)/);
  assert.match(rule, /background: var\(--field\)/);
  assert.match(panelCss, /\.model-pick:focus-within \{ border-color: var\(--accent\); \}/);
  // A `select` hands its own background to the option popup, so the fill has
  // to be solid or the open list takes whatever is behind the panel.
  assert.match(panelCss, /\.chat-model select \{[^}]*background: var\(--field\)[^}]*color: var\(--fg\)/s);
});

test('attaching tabs leaves a blank line to type into', () => {
  // The old line ended in `.trim()`, which ate the separator when the box was
  // empty and put the caret hard against the last URL.
  assert.ok(!panelJs.includes(".join('\\n').trim();"), 'the separator is trimmed away again');
  assert.ok(panelJs.includes('input.value = `${refs}\\n\\n${rest}`;'), 'a blank line follows the refs');
  assert.match(panelJs, /const caret = refs\.length \+ 2;\s*input\.setSelectionRange\(caret, caret\);/);
});

test('a panel with nothing stored still opens a conversation', () => {
  // `wanted` and `session?.id` are both undefined on a fresh profile, so
  // comparing them skipped the open and left the tab listing conversations it
  // had not loaded — name box empty and disabled.
  assert.ok(
    !panelJs.includes('if (wanted !== session?.id)'),
    'undefined !== undefined is false, so nothing opens',
  );
  assert.ok(
    panelJs.includes('const target = wanted ?? sessionList[0].id;\n  if (target !== session?.id) await openSession(target);'),
    'the first conversation opens when nothing is stored',
  );
});

test('Delete asks first, and names what goes', () => {
  // The one control in the tab with nothing behind it, two buttons from New.
  assert.match(panelHtml, /id="sessionDeleteConfirm"/);
  assert.match(panelJs, /el\('sessionDelete'\)\?\.addEventListener\('click', askDeleteSession\)/);
  assert.match(panelJs, /el\('sessionDeleteConfirmBtn'\)\?\.addEventListener\('click', deleteCurrentSession\)/);
  // "Are you sure?" on its own asks you to confirm something you cannot see.
  assert.match(panelJs, /el\('sessionDeleteWhat'\)\.textContent = session\.title/);
  assert.match(panelJs, /message\$\{count === 1 \? '' : 's'\} go with it/);
  // Said because it is true: the store removes the session file and nothing
  // removes the folder its commands ran in.
  assert.match(panelJs, /Scripts it wrote stay on disk/);
  // The safe half has the focus, and Escape is the other Cancel.
  assert.match(panelJs, /el\('sessionDeleteCancel'\)\?\.focus\(\)/);
  assert.match(panelJs, /if \(el\('sessionDeleteConfirm'\)\?\.hidden !== false\) return;/);
});

test('Selector attaches a mark, not a guessed CSS path', () => {
  assert.match(panelHtml, /id="pickElement"/);
  assert.match(panelJs, /MSG\.BROWSER_PICK/);
  // The selector is the payload; the element's text is deliberately absent.
  assert.match(panelJs, /Element \$\{picked\.selector\} on tab \$\{pick\.id\}/);
  assert.ok(!panelJs.includes('picked.text'), 'the content stays in the page');
  // Escape, a click on nothing, or a timeout are answers, not failures.
  assert.match(panelJs, /if \(!res\.data\?\.picked\) return;/);
  // And the same blank line the tab attach leaves.
  assert.ok(panelJs.includes('input.value = `${line}\\n\\n${rest}`;'), 'a blank line follows the reference');
});

test('the model is told what a mark means', () => {
  const skill = readFileSync(new URL('../../skills/browser-control/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /data-aida-selector/);
  // The whole point: it must not be rewritten into an nth-child path.
  assert.match(skill, /Use it verbatim/);
  // A mark does not survive a reload, and guessing at a replacement is worse
  // than saying so.
  assert.match(skill, /does \*\*not\*\* survive a reload/);
  // The Windows path trap: a non-raw string turns the backslash-a into a bell.
  assert.ok(!skill.includes(String.fromCharCode(7)), 'no control characters in the path examples');
});


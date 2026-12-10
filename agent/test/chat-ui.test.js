import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

/**
 * The object literal a finished reply is stored as.
 *
 * Located rather than spelled out: these assertions used to be pinned to a
 * single-line push and broke the moment the message grew a field - which is
 * the exact thing they exist to protect.
 */
function assistantPush(src) {
  // `recordTurn`, not the `done` handler: a turn is now written down at every
  // round boundary and rewritten in place, so the one place the stored message
  // is composed is that function. Which is the point of locating it rather than
  // spelling it out - the fact is "there is exactly one composer", and it moved.
  const from = src.indexOf("role: 'assistant',", src.indexOf('const recordTurn'));
  return src.slice(from, src.indexOf('\n    };', from));
}
const tabsJs = readFileSync(new URL('../src/browser/tabs.js', import.meta.url), 'utf8');

test('the conversation is a box, and the panels beside it are not', () => {
  // The transcript scrolls under a composer that does not; without an edge the
  // two read as one column that happens to stop moving near the bottom.
  const rule = panelCss.match(/\.chat-conversation \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /border: 1px solid var\(--line\)/);
  assert.match(rule, /border-radius/);
  // Cut by the radius rather than squaring it off from the inside.
  assert.match(rule, /overflow: hidden/);
});

test('the transcript has a rail down each side, beside a real scrollbar', () => {
  // Yours on the right, AIDA's on the left.
  assert.match(panelHtml, /id="promptRail"/);
  assert.match(panelHtml, /id="aidaRail"/);
  // The bar is drawn, with a track and a thumb, because a rail gives you
  // nothing to drag and a transcript you can only move by wheel is worse.
  assert.match(panelCss, /\.log::-webkit-scrollbar \{ width: \d+px; \}/);
  assert.match(panelCss, /\.log::-webkit-scrollbar-track \{/);
  assert.match(panelCss, /\.log::-webkit-scrollbar-thumb \{/);
  assert.ok(!/\.log \{ scrollbar-width: none; \}/.test(panelCss), 'the bar is not hidden any more');

  // Read from the DOM — `messages` also holds turns that never became a
  // `.turn` element, and a rail marks screen positions.
  assert.match(panelJs, /log\.querySelectorAll\('\.turn\.user'\)/);
  assert.match(panelJs, /log\.querySelectorAll\('\.turn\.assistant'\)/);
  // balloon.css draws from `aria-label`, so the tooltip is also the
  // accessible name — the dot must not be labelled "prompt 3".
  assert.match(panelJs, /dot\.setAttribute\('aria-label', promptTip\(/);
  // Away from the edge each rail sits on, or the balloon opens off the side of
  // a 345px panel.
  assert.match(panelJs, /balloon: 'left'/);
  assert.match(panelJs, /balloon: 'right'/);
  assert.match(panelJs, /data-balloon-pos', spec\.balloon/);
  // Clicking one goes there.
  assert.match(panelJs, /scrollIntoView/);
});

test("AIDA's dots go to the answer, not to the top of the work", () => {
  // A question is short, so its dot goes to the question. An answer is a
  // header, then the reasoning, then however many commands it took, and only
  // then what it found — landing on the top of that is landing on the work.
  const rails = panelJs.slice(panelJs.indexOf('const RAILS = ['));
  const body = rails.slice(0, rails.indexOf('\n];\n'));
  assert.match(body, /goTo: \(node\) => node,/);
  assert.match(body, /goTo: \(node\) => node\.querySelector\('\.bubble'\) \?\? node,/);
  // And a bubble with no words in it is not a stop: live, a turn's first
  // bubble exists before the model has said anything into it, and while the
  // model runs commands it may never say anything into it at all.
  assert.match(body, /\.filter\(\(node\) => bubbleText\(node\.querySelector\('\.bubble'\)\)\.trim\(\)\)/);
  // So the rail is drawn once more when the reply is finally written.
  const finish = panelJs.slice(panelJs.indexOf('const finish = () => {'));
  assert.match(finish.slice(0, finish.indexOf('\n  };')), /renderRails\(\);/);

  // Centred is right for a question and wrong for a page-long answer, which
  // would open with its first line already scrolled past.
  assert.match(panelJs, /const tall = node\.getBoundingClientRect\(\)\.height > log\.clientHeight;/);
  assert.match(panelJs, /block: tall \? 'start' : 'center'/);
});

test('one rail, drawn twice — there is no second copy of the machinery', () => {
  // The fitting, the three-state colouring and the pinned selection are subtle
  // enough that a second copy would drift from this one within a month.
  assert.match(panelJs, /function renderRail\(spec\)/);
  assert.match(panelJs, /function paintRail\(spec\)/);
  assert.match(panelJs, /for \(const spec of RAILS\) renderRail\(spec\);/);
  assert.match(panelJs, /for \(const spec of RAILS\) paintRail\(spec\);/);
  assert.equal(panelJs.match(/function layoutRail\(/g).length, 1);
});

test('nothing in the rail column is positioned, so no balloon can be clipped', () => {
  // The rail used to be `position: absolute`, which made it the containing
  // block for each dot's `::after` and let its own overflow cut the tooltip
  // down to an 18px column. Laid out as a flex sibling instead, the balloon's
  // containing block is the viewport and no ancestor's overflow reaches it.
  const wrap = panelCss.match(/\.log-wrap \{[^}]*\}/s)?.[0] ?? '';
  const rail = panelCss.match(/\.prompt-rail \{[^}]*\}/s)?.[0] ?? '';
  assert.ok(!/position:/.test(wrap.replace(/\/\*[\s\S]*?\*\//g, '')), 'the wrapper stays static');
  assert.ok(!/position:/.test(rail.replace(/\/\*[\s\S]*?\*\//g, '')), 'the rail stays static');
  assert.match(rail, /flex: 0 0 \d+px/);

  // No reserved space at the ends any more — there is nothing to be clipped by.
  assert.match(panelJs, /const RAIL_PAD = 2;/);
  // And no native-tooltip fallback, which only existed because a crowded rail
  // clipped its balloons.
  assert.ok(!panelJs.includes('dot.title = tip;'), 'the fallback has no reason left');

  // The dots still tighten before the rail resorts to scrolling.
  assert.match(panelJs, /const RAIL_STEPS = /);
  assert.match(panelCss, /\.prompt-rail\.is-dense \.prompt-dot/);
  assert.match(panelCss, /\.prompt-rail\.is-crowded \{[^}]*overflow-y: auto/s);
});

test('a hovered dot is lifted over the transcript, so a command card cannot cover its balloon', () => {
  // The scale makes the dot a stacking context, trapping the balloon's own
  // z-index; the transcript comes later in the page and drew over it (D338).
  const rule = panelCss.match(/\n\.prompt-dot:hover,\n\.prompt-dot:focus-visible \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /transform: scale\(1\.35\)/, 'the rule that makes the stacking context');
  const lift = Number(rule.match(/z-index: (\d+);/)?.[1]);
  const zOf = (sel) => Number(panelCss.match(new RegExp(`\\n${sel.replace(/\./g, '\\.')} \\{[^}]*?z-index: (\\d+);`))?.[1]);
  assert.ok(lift > zOf('.log-zoom'), 'over the zoom buttons');
  assert.ok(lift < zOf('.modal-popover'), 'under a popover');
});

test('the dots say what is on screen, what is not, and which was last', () => {
  assert.match(panelCss, /\.prompt-dot\.is-visible \{ background: var\(--muted\); \}/);
  assert.match(panelCss, /\.prompt-dot\.is-selected \{ background: var\(--fg\); \}/);
  // Overlap with the scroller's box, not "starts inside it": a long prompt
  // whose top has scrolled away is still the thing you are looking at.
  assert.match(panelJs, /box\.bottom > view\.top && box\.top < view\.bottom/);
  // The white dot is the one you clicked, held as the element rather than an
  // index — indices move when a turn lands or a compaction empties the log.
  // Per rail: the two answer different questions, and a click in one says
  // nothing about the other.
  assert.match(panelJs, /spec\.selected = null;/);
  assert.match(panelJs, /'is-selected', node === spec\.selected/);
  // The mark lasts only while you can see what it marks: scroll it away and
  // there is no filled dot at all, which is the honest answer.
  assert.match(panelJs, /if \(at === -1 \|\| \(!seen\[at\] && !spec\.pinned\)\) spec\.selected = null;/);
  // The stops are the ones the dots were built from, not a fresh query: what
  // counts as a stop changes mid-stream, and re-deriving the list would colour
  // dot *i* by whatever is now stop *i* and shift every mark by one.
  assert.match(panelJs, /const stops = spec\.shown;/);
  // Except mid-journey to the prompt just clicked, which is off screen at the
  // moment of the click.
  assert.match(panelJs, /log\.addEventListener\('scrollend'/);
  // A click scrolls and nothing else — and drops focus, because balloon.css
  // draws on `:focus` too and the tooltip stayed up over the text it named.
  assert.match(panelJs, /dot\.blur\(\);/);
  // Smaller than the panel's other tooltips: a dot is 6px.
  assert.match(panelCss, /--balloon-font-size: 9\.5px/);
});

test('the context line counts tokens against the window, and compacts at 70%', () => {
  assert.match(panelJs, /const AUTO_COMPACT_AT = 0\.7;/);
  // Both halves of the exchange: reporting only the prompt understates the
  // window by exactly the answer.
  assert.match(panelJs, /usage\?\.prompt_tokens \?\? usage\?\.input_tokens/);
  assert.match(panelJs, /usage\?\.completion_tokens \?\? usage\?\.output_tokens/);
  // Hosted vendors do not report the window; it is a property of the model.
  assert.match(panelJs, /contextTokens/);
  assert.match(panelJs, /tokens · \$\{Math\.round\(share \* 100\)\}%/);
  // Once per crossing, and the flag clears when usage falls back below.
  assert.match(panelJs, /if \(share < AUTO_COMPACT_AT\) \{\s*autoCompacted = false;/);
  // The reason travels into compaction: compacting empties the log, which
  // swallowed a note written before the call.
  assert.match(panelJs, /compactChat\(\{ auto: share \}\)/);
  assert.match(panelJs, /Context reached \$\{Math\.round\(auto \* 100\)\}%/);
  // Measured against the model that answered, not whatever the picker shows by
  // the time `done` lands.
  assert.match(panelJs, /provider: turnProvider, model: turnModel/);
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
  //
  // The *live* conversation, which is what a turn sends. The archive behind a
  // compaction is not on the wire, and previewing it would report a request
  // several times the size of the one that goes out — the same class of lie in
  // the other direction.
  // Through `forWire`, which is what a turn actually sends: the prose *and*
  // the evidence folded into it. Showing `m.content` straight off the message
  // reported a request a fraction of the real size — the same failure this
  // pane was widened to fix, one layer down — and left a collapsed run looking
  // exactly like one still being carried whole.
  assert.match(panelJs, /for \(const m of forWire\(liveView\(\)\.tail\)\) blocks\.push\(/);
  assert.ok(
    !/for \(const m of messages\) blocks\.push\(/.test(panelJs),
    'the archive is not what a turn sends',
  );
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
});

test('choosing a conversation lets go of the dropdown before it loads, then focuses the name box', async () => {
  // Lifted and run (D139). The order is the point: the picker lets go first,
  // so a slow read cannot leave it holding focus (D255), and the name box takes
  // focus once the conversation it names is open (D269).
  const at = panelJs.indexOf('async function chooseSession(');
  assert.ok(at >= 0, 'chooseSession is in panel.js');
  const src = panelJs.slice(at, panelJs.indexOf('\n}\n', at) + 2);
  const order = [];
  const focused = [];
  const chooseSession = new Function('setPickerOpen', 'openSession', 'el', `${src}\nreturn chooseSession;`)(
    (open) => order.push(`picker:${open}`),
    async (id) => { order.push(`open:${id}`); },
    () => ({ focus: () => focused.push('name'), disabled: false }),
  );
  await chooseSession({ value: 's-2', blur: () => order.push('blur') });
  assert.deepEqual(order, ['blur', 'picker:false', 'open:s-2']);
  assert.deepEqual(focused, ['name'], 'the name box has focus after the switch');
  assert.match(panelJs, /el\('chatSession'\)\?\.addEventListener\('change', \(event\) => chooseSession\(event\.target\)\)/);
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
    // The live turns asked beside the list are waited on first (D482).
    panelJs.includes('const target = wanted ?? sessionList[0].id;\n  if (target !== session?.id) {\n    // Live turns are read beside the list, but `openSession` reads them.\n    if (beforeOpen) await beforeOpen;\n    await openSession(target);'),
    'the first conversation opens when nothing is stored',
  );
});

test('Delete asks first, and names what goes', () => {
  // The one control in the tab with nothing behind it, two buttons from New.
  assert.match(panelHtml, /id="sessionDeleteConfirm"/);
  assert.match(panelJs, /el\('sessionDelete'\)\?\.addEventListener\('click', \(\) => askDeleteSession\(\)\)/);
  // The same dialog serves Manage's rows, so it deletes what it named, not only the one on screen.
  assert.match(panelJs, /el\('sessionDeleteConfirmBtn'\)\?\.addEventListener\('click', confirmDeleteSession\)/);
  // "Are you sure?" on its own asks you to confirm something you cannot see.
  assert.match(panelJs, /const item = target \?\? \{ id: session\.id, title: session\.title, messageCount: chatCount\(messages\) \+ movedTotals\(compactions\)\.chat \}/);
  assert.match(panelJs, /el\('sessionDeleteWhat'\)\.textContent = item\.title/);
  assert.match(panelJs, /message\$\{count === 1 \? '' : 's'\} go with it/);
  // The button keeps the strong word and the agent hides, so the dialog is
  // where both halves have to be true: no way back from here, and nothing
  // erased. Asserted because a warning that overstates is still a wrong one.
  assert.match(panelJs, /there is no way back from this panel/);
  assert.match(panelJs, /the file stays in \.aida, marked hidden/);
  assert.doesNotMatch(
    panelJs,
    /Scripts it wrote stay on disk/,
    'the old copy said the scripts survive a deletion — now the conversation does too',
  );
  // The safe half has the focus, and Escape is the other Cancel.
  assert.match(panelJs, /el\('sessionDeleteCancel'\)\?\.focus\(\)/);
  assert.match(panelJs, /if \(el\('sessionDeleteConfirm'\)\?\.hidden !== false\) return;/);
});

test('Selector attaches a mark, not a guessed CSS path', () => {
  assert.match(panelHtml, /id="pickElement"/);
  assert.match(panelJs, /MSG\.BROWSER_PICK/);
  // The selector is the payload; the element's text is deliberately absent.
  assert.match(panelJs, /Element \$\{picked\.selector\} on tab \$\{pick\.id\}/);
  // A fingerprint, capped, so the element can be recognised again — not the
  // element's content, which is still one command away and still the
  // model's job to fetch.
  assert.match(tabsJs, /cut\(flat\(el\.textContent\), 80\)/);
  // Escape, a click on nothing, or a timeout are answers, not failures.
  assert.match(panelJs, /if \(!res\.data\?\.picked\) return;/);
  // And a third line for after a re-render has thrown the mark away.
  assert.match(panelJs, /If that mark is gone \(the page re-rendered\), find it by:/);
  assert.match(panelJs, /path \$\{picked\.path\}/);
  assert.match(panelJs, /text "\$\{picked\.text\}"/);
  // And the same blank line the tab attach leaves.
  assert.ok(panelJs.includes('input.value = `${line}\\n\\n${rest}`;'), 'a blank line follows the reference');
});

test('the model is told what a mark means', () => {
  const skill = readFileSync(new URL('../../capabilities/browser-control/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /data-aida-selector/);
  // The whole point: it must not be rewritten into an nth-child path.
  assert.match(skill, /Use it verbatim/);
  // A mark does not survive a reload, and guessing at a replacement is worse
  // than saying so.
  assert.match(skill, /does not survive a reload/);
  // Found again, then re-stamped, so the number keeps meaning one element.
  assert.match(skill, /setAttribute\('data-aida-selector', 'N'\)/);
  assert.match(skill.replace(/[\s]+/g, ' '), /do not give up and do not invent a selector/);
  // The Windows path trap: a non-raw string turns the backslash-a into a bell.
  assert.ok(!skill.includes(String.fromCharCode(7)), 'no control characters in the path examples');
});

test('a framed element says which frame, and a top-frame one says nothing extra', () => {
  const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');

  // The frame number joins the first line, and the frame's own URL gets a line
  // of its own with the flag spelled out — the one part of this the model
  // cannot work out from the mark.
  assert.match(panelJs, /, frame \$\{frame\.index\}/);
  assert.match(panelJs, /Frame \$\{frame\.index\}: \$\{frame\.url\} — reach it with CDP eval --frame \$\{frame\.index\}/);
  // Both are conditional on there being a frame at all: a top-frame pick is the
  // ordinary case and keeps the three lines it had, costing no extra context.
  assert.match(panelJs, /const frame = picked\.frame;/);
  assert.match(panelJs, /\$\{frame \? `, frame \$\{frame\.index\}` : ''\}/);

  // The page under "URL:" stays the page. The agent overrides the frame's own
  // location for exactly this line, so a framed pick cannot report a payment
  // provider as the page the user was looking at.
  const tabsJs = readFileSync(new URL('../src/browser/tabs.js', import.meta.url), 'utf8');
  assert.match(tabsJs, /topUrl\.get\(won\.targetId\)/);

  // And the tooltip on the tag names the frame too, since that is where you
  // check what a selector actually points at.
  assert.match(panelJs, /frame \$\{item\.picked\.frame\.index\}: \$\{item\.picked\.frame\.url\}/);
});

test('the model is told that a page is not one document', () => {
  const skill = readFileSync(new URL('../../capabilities/browser-control/SKILL.md', import.meta.url), 'utf8');
  const flat = skill.replace(/[\s]+/g, ' ');

  // The listing and the flag, because a frame cannot be named without them.
  assert.match(skill, /CDP frames/);
  assert.match(skill, /--frame/);
  // Eight subcommands now — `upload` and `dismiss` joined them — in both places
  // that count them. The file warns that a misspelled one prints usage and
  // exits successfully, so the count is load-bearing: a model that believes
  // there are six will read the usage block as a refusal rather than a typo.
  assert.equal((skill.match(/one of the eight|eight subcommands/g) ?? []).length, 2);
  assert.ok(!/(five|six|seven) subcommands|one of the (five|six|seven)/.test(skill), 'no stale count left behind');
  // The default the model relies on: it does not have to know the element is in
  // a frame, because a null or a throw is retried in the frames.
  assert.match(flat, /run again in each frame of the page . nested frames included/);
  // And the guard that keeps that safe, which it must not undo by passing a
  // flag it thinks is equivalent.
  assert.match(flat, /Pin the frame with `--frame` when the command changes something/);
  assert.match(flat, /`undefined` as done/);
  // A named frame that matches nothing is loud, not a quiet top-frame run.
  assert.match(flat, /fails with the listing if it matches nothing/);
});

test('New opens on the conversation, wherever you pressed it from', () => {
  // Starting a conversation is always a prelude to typing in one, and a fresh
  // session opening onto the Skill list or an Overview of a turn nobody has
  // written makes you go and find the transcript first.
  const block = panelJs.slice(panelJs.indexOf('async function newSession'));
  const body = block.slice(0, block.indexOf('async function deleteCurrentSession'));
  assert.match(body, /setChatSection\('conversation'\)/);
  // Through the one helper, not straight at the composer: a conversation that
  // cannot send yet has nothing to type into, and the caret goes to the choice
  // that is blocking instead. `focusChatEntry` is where that rule lives.
  assert.match(body, /focusChatEntry\(\)/);
});

test('a restored transcript still says which model wrote each reply', () => {
  // Live, the label comes from the `start` event. Reopened, it has to come from
  // the message — with five providers configured, "which model said this" is
  // the first question you ask of an answer you did not expect.
  assert.match(panelJs, /function turn\(role, text = '', modelName = '', index = null, at = null\)/);
  assert.match(panelJs, /model\.textContent = modelName;/);
  // Read from the push itself rather than from one spelling of it: this
  // assertion was pinned to a single-line object literal and broke the moment
  // the message grew a field, which is the fact it exists to protect.
  const push = assistantPush(panelJs);
  assert.match(push, /model: turnModel/);
  assert.match(panelJs, /m\.model \?\? '', i, m\.at \?\? null/);

  // And it never reaches a provider: an adapter has no use for it, and sending
  // fields a strict vendor does not expect is how turns start being rejected
  // for a reason nobody can see.
  assert.match(panelJs, /messages: forWire\(liveView\(\)\.tail\)/);
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /message model must be a string/);

  // And it survives the load. Rebuilding each message field by field is what
  // dropped it — the store knew all along which model wrote the reply.
  assert.match(panelJs, /\.\.\.\(m\.model \? \{ model: m\.model \} : \{\}\)/);
});

test('opening a conversation always shows its own name', () => {
  // `renderSessionPicker` will not overwrite the name box while it has focus,
  // so a poll cannot move the caret mid-word. Switching conversations now
  // leaves focus there, so the second switch in a row hit that guard and kept
  // the first conversation's name in the box — with a different one open, and
  // the next blur ready to save it onto that one.
  const open = panelJs.slice(panelJs.indexOf('async function openSession'));
  const body = open.slice(0, open.indexOf('function renderTranscript'));
  assert.ok(
    body.includes("const nameBox = el('sessionName');\n  if (nameBox) nameBox.value = session.title ?? '';"),
    'a switch sets the name box past the focus guard',
  );
});

test('the chat bar is a strip of controls, not a caption', () => {
  const bar = panelHtml.slice(panelHtml.indexOf('<div class="chat-bar">'));
  const block = bar.slice(0, bar.indexOf('</div>'));
  for (const id of ['page', 'multiTabBtn', 'pickElement', 'chatCompact']) {
    assert.ok(block.includes(`id="${id}"`), `${id} sits in the chat bar`);
  }
  // Quiet controls, like Compact beside them — not the filled buttons they
  // were next to Send.
  assert.ok(!/id="(page|multiTabBtn|pickElement)"[^>]*class="secondary"/.test(panelHtml));
  const rule = panelCss.match(/\.chat-bar \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /border-top: 1px solid var\(--line\)/);
  assert.match(rule, /border-bottom: 1px solid var\(--line\)/);
});


test('every tooltip in the chat bar opens away from the edge it sits on', () => {
  // The four are pushed hard against the right by an auto margin, and a bubble
  // is capped at 200px in a 345px panel — centred on Compact, most of it would
  // fall outside and be clipped by `overflow-x: hidden`. Anchored to the right
  // edge, it opens back across the panel instead.
  const bar = panelHtml.slice(panelHtml.indexOf('<div class="chat-bar">'));
  const block = bar.slice(0, bar.indexOf('<div class="attachment-bar"'));
  for (const id of ['page', 'multiTabBtn', 'pickElement', 'chatCompact']) {
    const tag = block.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
    assert.match(tag, /aria-label="/, `${id} needs a label for balloon.css to draw from`);
    assert.match(tag, /data-balloon-pos="up-right"/, `${id} opens leftward, above the bar`);
    // `title` would draw the native tooltip *as well*: a second box, on a
    // delay, saying the same thing.
    assert.ok(!/ title="/.test(tag), `${id} carries one tooltip, not two`);
  }
});

test('the header and Grab last open inward too', () => {
  // Models / Setup / Dock end the top bar, so their bubbles hang down and to
  // the left; Grab last starts its row, so its bubble goes up and to the right.
  for (const id of ['modelsBtn', 'setup', 'openSidePanelBtn']) {
    const tag = panelHtml.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
    assert.match(tag, /data-balloon-pos="down-right"/, `${id} opens below, back into the panel`);
  }
  const grab = panelHtml.slice(panelHtml.indexOf('id="relayGrabLast"'));
  assert.match(grab.slice(0, grab.indexOf('>')), /data-balloon-pos="up-left"/);
});

test('a finished reply comes back to the reader, unless the reader is reading', () => {
  // `scroll()` stops following once you have scrolled up mid-reply, which
  // leaves the view stranded in the middle of the transcript when the answer
  // lands. Every boundary goes to the end of it instead — at once, because an
  // answer that arrives while you are idle should already be on screen.
  assert.match(panelJs, /const READER_GRACE_MS = 10_000;/);
  const fn = panelJs.slice(panelJs.indexOf('function catchUp()'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /if \(!readerIsAway\(\)\) return;/);
  assert.match(body, /log\.scrollTo\(\{ top: log\.scrollHeight, behavior: 'smooth' \}\)/);
  // The comparison itself moved out when `follow()` came to need the same
  // question on every chunk of a running command. Asserted where it went
  // rather than dropped: two scrolls sharing one clock is the point, and a
  // guard that stopped checking the clock would be no guard.
  const asks = panelJs.slice(panelJs.indexOf('function readerIsAway()'));
  assert.match(
    asks.slice(0, asks.indexOf('\n}')),
    /return performance\.now\(\) - lastReaderMove >= READER_GRACE_MS;/,
  );
  // A panel just opened has no reader to defer to, and `performance.now()`
  // starts near zero — so 0 would read as "scrolled a moment ago" and the
  // first reply of a session would be the one that never caught up.
  assert.match(panelJs, /let lastReaderMove = -Infinity;/);
});

test('every boundary catches up, tool rounds included', () => {
  // A tool round lands output the reader is waiting for as much as the prose
  // around it, and an agentic turn can be nothing but tool rounds for a minute.
  const done = panelJs.slice(panelJs.indexOf("case 'done': {"));
  assert.match(done.slice(0, done.indexOf("case 'error'")), /catchUp\(\);/);
  const tool = panelJs.slice(panelJs.indexOf("case 'tool_finished': {"));
  assert.match(tool.slice(0, tool.indexOf('continueTurn();')), /catchUp\(\);/);
});

test('the catch-up watches for a reader, not for a scroll', () => {
  // Keeping the clock on the `scroll` event is the trap: the panel's own
  // scrolls raise it too, so the grace period would be reset by the very
  // movement it exists to permit, and the feature would never once fire. It
  // watches input instead — anywhere in the panel, because somebody scrolling,
  // clicking or typing anywhere is somebody using it — and in the capture
  // phase, so the Enter or click that sends is heard *before* send clears the
  // clock rather than after, which would hold the reply off for ten seconds.
  const list = panelJs.match(/const READER_INPUT = \[([^\]]*)\]/)?.[1] ?? '';
  assert.ok(!list.includes("'scroll'"), 'a scroll would reset its own grace period');
  for (const type of ['wheel', 'pointerdown', 'keydown']) {
    assert.ok(list.includes(`'${type}'`), `${type} is the reader saying no`);
  }
  const hook = panelJs.slice(panelJs.indexOf('for (const type of READER_INPUT)')).slice(0, 300);
  assert.match(hook, /document\.addEventListener\(/, 'the whole panel, not the transcript');
  assert.match(hook, /capture: true/, 'heard before the handlers that act on it');
  // Send clears it and goes to the end: what you just wrote is the latest.
  const sent = panelJs.slice(panelJs.indexOf('function readerSent('));
  assert.match(sent.slice(0, sent.indexOf('\n}\n')), /lastReaderMove = -Infinity;/);
  const ask = panelJs.slice(panelJs.indexOf('function ask('));
  // Before the turn starts, and nothing awaited in between any more: the
  // agent writes the question now, so Send does not wait on a save (D234).
  assert.match(ask.slice(0, ask.indexOf('\n}\n')), /readerSent\(\);[\s\S]*setBusy\(true\);\s*\n\s*runTurn\(\);/);
  assert.doesNotMatch(ask.slice(0, ask.indexOf('\n}\n')), /saveTranscript/);
});

test('the chat bar is two groups, and the right one stays together', () => {
  // The auto margin is on the group, not on a button. Hung on the first button
  // it depended on the context line beside it being visible — and that line is
  // hidden until a turn reports usage, so the controls sat left on a fresh
  // conversation and jumped right after the first reply.
  const rule = panelCss.match(/\.chat-bar-actions \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /margin-left: auto/);
  assert.match(rule, /flex: 0 0 auto/, 'the group is not itself squeezed');
  assert.ok(!/\.chat-bar button:first-of-type/.test(panelCss), 'the old per-button hack is gone');
  // Wrapping is what makes it a column when the panel is narrow: no breakpoint
  // to guess, and a long token count triggers it on a wide panel too.
  assert.match(panelCss.match(/\.chat-bar \{[^}]*\}/s)?.[0] ?? '', /flex-wrap: wrap/);
});

test('a tab is a reference in the draft, and only a picked element gets a tag', () => {
  // Tabs used to get a tag as well as their reference line — two copies of one
  // fact that disagreed as soon as either was edited. Page never had one.
  for (const id of ['attachTabsGroup', 'attachTabTags']) {
    assert.doesNotMatch(panelHtml, new RegExp(`id="${id}"`), `${id} is gone from the bar`);
  }
  assert.doesNotMatch(panelJs, /fillAttachGroup\('attachTabsGroup'/);
  for (const id of ['attachElementsGroup', 'attachElementTags']) {
    assert.match(panelHtml, new RegExp(`id="${id}"`), `${id} is in the bar`);
  }
  assert.match(panelJs, /const picks = attachedTabsContext\.filter\(\(item\) => item\.element\)/);
  // An empty section is not an empty label sitting in the bar.
  assert.match(panelJs, /group\.hidden = items\.length === 0;/);
});

test('an attachment can be dropped without dropping the rest', () => {
  // Clear was the only exit, so one wrong tab in a set of five cost you the
  // other four.
  assert.match(panelJs, /drop\.className = 'tag-remove';/);
  assert.match(panelJs, /drop\.setAttribute\('aria-label', `Remove \$\{label\}`\)/);
  // By identity, not by index: the sections are filtered views of one list, so
  // a position in a section is not a position in the list.
  assert.match(panelJs, /const at = attachedTabsContext\.indexOf\(item\);/);
  assert.ok(!/splice\(i, 1\)/.test(panelJs), 'a section index would remove the wrong attachment');
});

test('nothing a page chose is written to the bar as markup', () => {
  // The title, the URL and the element description are all text the page wrote.
  const fn = panelJs.slice(panelJs.indexOf('function fillAttachGroup'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(!/innerHTML/.test(body), 'the badges are built from nodes, not from markup');
  assert.match(body, /text\.textContent = label;/);
  assert.match(body, /tags\.replaceChildren\(\);/);
});

test('attaching tabs does not throw away a picked element', () => {
  // It was a plain assignment over the whole list, so a page attached after an
  // element removed the element — silently, and the composer still carried the
  // reference line telling the model to use a mark that was no longer sent.
  // Tabs no longer touch the list at all, which is the strongest form of that.
  assert.doesNotMatch(tabAttachHandler(), /attachedTabsContext\s*=/, 'the tab picker leaves the attachment list alone');
});

/** The body of the tab picker's confirm handler. */
function tabAttachHandler() {
  const start = panelJs.indexOf("el('confirmTabSelection')?.addEventListener");
  if (start === -1) return '';
  return panelJs.slice(start, panelJs.indexOf('\n});', start));
}

test('every message can be quoted, copied and branched from', () => {
  assert.match(panelJs, /function turnActions\(wrap, bubble\)/);
  for (const label of ["'Reply'", "'Copy'", "'Branch'"]) {
    assert.ok(panelJs.includes(`act(${label}`), `${label} is offered on a turn`);
  }
  // Not on the panel's own bookkeeping: there is nothing to quote in
  // "Compacted 6 messages", and nothing to branch from.
  assert.match(panelJs, /if \(role === 'user' \|\| role === 'assistant'\) wrap\.append\(turnActions/);
  /*
   * Visible, not discovered.
   *
   * This row was `visibility: hidden` until its turn was hovered, on the
   * reasoning that forty messages with three buttons each is a control panel
   * with some prose in it. That was wrong about who pays. A control you have
   * to already know about before you can find it is one most readers never
   * find — and there is no pointer to hover with on a touch screen, which is
   * what the web panel runs on, so on a phone the row was unreachable
   * outright rather than merely quiet.
   *
   * It is kept out of the way by being small and muted instead, which costs
   * the reading far less than a discoverability cliff does.
   */
  const rule = panelCss.match(/\.turn-actions \{[^}]*\}/s)?.[0] ?? '';
  assert.ok(rule, 'the rule is still there to check');
  assert.doesNotMatch(rule, /visibility:\s*hidden/);
  assert.doesNotMatch(panelCss, /\.turn:hover \.turn-actions/);
  // And still not `display: none`, which would take the row's height with it.
  assert.ok(!/\.turn-actions \{[^}]*display: none/s.test(panelCss));
});

test('Branch appears only once the message has a place in the history', () => {
  // A reply still being written is not part of the conversation yet, and there
  // is nothing to cut at.
  assert.match(panelJs, /function markTurn\(wrap, index\)/);
  // The message's id, not its position. The archive is trimmed from the front
  // at 2,000 messages, and a button holding a stale index cuts somewhere else
  // without saying so.
  assert.match(panelJs, /const id = messages\[index\]\?\.id;/);
  assert.match(panelJs, /wrap\.dataset\.msg = id;/);
  assert.match(panelCss, /\.turn-actions \.turn-act:last-child \{ display: none; \}/);
  assert.match(panelCss, /\.turn-actions\.has-branch \.turn-act:last-child \{ display: inline; \}/);
  // Marked when the reply lands, not when its bubble is created.
  const done = panelJs.slice(panelJs.indexOf("case 'done': {"));
  assert.match(done.slice(0, done.indexOf("case 'error'")), /markTurn\(t\.wrap, turnIndex\)/);
});

test('a branch carries the history up to that message, and the memory with it', () => {
  const fn = panelJs.slice(panelJs.indexOf('async function branchFrom'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // Up to *and including* the message you pressed it on, found by id.
  assert.match(body, /messages\.findIndex\(\(m\) => m\.id === id\)/);
  assert.match(body, /messages\.slice\(0, cut \+ 1\)/);
  // A compacted session keeps what the summary knew, or the branch starts out
  // having forgotten the first half of its own history.
  assert.match(body, /shortMemory: conversationSummary/);
  // And the compactions it actually holds the lines for. A group half inside
  // the cut would be a summary standing for messages sitting there in full.
  assert.match(body, /g\.covers\.every\(\(c\) => carried\.has\(c\)\)/);
  // And the original is untouched — no write to `messages` anywhere in here.
  assert.ok(!/messages\.length = 0|messages\.push|messages\.splice/.test(body), 'branching must not edit the source');
});

test('a quote keeps the whole message', () => {
  // Redundant as context — the model already has the message — so the quote is
  // for saying which part you mean, and an ellipsis through the middle of that
  // defeats it. A quote longer than you wanted can be deleted; one cut before
  // you saw it has to be found again up the transcript.
  const fn = panelJs.slice(panelJs.indexOf('function quoteInComposer'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(body.includes('.split('), 'every line of the message is quoted');
  assert.ok(body.includes('`> ${line}`'), 'each one gets a quote marker');
  assert.ok(!/slice\(0,/.test(body), 'nothing is truncated');
  // The caret lands below the quote, not against it.
  assert.match(body, /input\.setSelectionRange\(head\.length, head\.length\)/);
});

test('attaching from this machine is one control, not three', () => {
  // Browser context lives in the bar; the composer row already carries the
  // hint and Send, and three more labels there would leave no room for the
  // sentence that says how to send.
  assert.match(panelHtml, /id="attachMore"/);
  const composer = panelHtml.slice(panelHtml.indexOf('<div class="composer-context-actions">'));
  assert.ok(composer.slice(0, composer.indexOf('</div>')).includes('id="attachMore"'));
  // Anchored to the button, because the composer grows as you type and an
  // offset measured from the panel edge drifts away from it.
  assert.match(panelJs, /const box = button\.getBoundingClientRect\(\);/);
  // A menu you can only leave by choosing from it is one you cannot back out of.
  assert.match(panelJs, /if \(event\.key === 'Escape' && el\('attachMenu'\)\?\.hidden === false\) setAttachMenu\(false\)/);
});

test('a file is attached by path, and the path is all that is sent', () => {
  // Attaching the contents spends the window on something the model may not
  // need a word of — a 200KB log is most of a small model's context before the
  // question arrives. Same rule a tab follows.
  const fn = panelJs.slice(panelJs.indexOf('function fileReference'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /File on this machine: \$\{file\.path\}/);
  assert.match(body, /read it with a shell command/, 'and how to read it when needed');
  // The size is on the line because it changes what the model should do.
  assert.match(body, /formatBytes\(file\.bytes\)/);
});

test('a file line carries its name, so an upload is not only a hash (D319)', () => {
  const from = panelJs.indexOf('function fileReference(');
  const src = panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  const fileReference = new Function('formatBytes', `${src}; return fileReference;`)((n) => `${n} B`);
  assert.equal(
    fileReference({ path: '/u/20261016-1a2b3c.pdf', name: 'Q3 report.pdf', bytes: 12, ext: 'pdf' }),
    'File on this machine: /u/20261016-1a2b3c.pdf (Q3 report.pdf) · 12 B · .pdf — read it with a shell command, in parts if it is large.',
  );
  // Always, even where it repeats the end of the path.
  assert.match(fileReference({ path: '/tmp/a.log', name: 'a.log', bytes: 1, ext: 'log' }), /^File on this machine: \/tmp\/a\.log \(a\.log\) · 1 B · \.log — /);
  // A line from before names existed, or with none, reads as it did.
  assert.equal(fileReference({ path: '/tmp/x', bytes: 1, ext: null }), 'File on this machine: /tmp/x · 1 B — read it with a shell command, in parts if it is large.');
  assert.doesNotMatch(fileReference({ path: '/tmp/x', bytes: 1 }), /Get-Content/);
});

test('a mistyped path is caught before it costs a turn', () => {
  // It attaches perfectly happily and fails a turn later, having spent a
  // request and an approval card to report a typo.
  assert.match(panelJs, /const res = await send\(MSG\.FILE_STAT, \{ path \}\);/);
  const add = panelJs.slice(panelJs.indexOf("el('filePathAdd')?.addEventListener"));
  const body = add.slice(0, add.indexOf('\n});'));
  assert.ok(body.indexOf('showError(note') < body.indexOf('attachFiles('),
    'the check happens before the attach, not after');
});

test('Browse opens the machine dialog, because a file input cannot name a path', () => {
  /*
   * `<input type="file">` hands back a File with a name and no directory -
   * deliberately, and the File System Access API is no different - while what
   * Attach sends is a path the model reads with Get-Content. So the dialog has
   * to be opened by the agent, which is the half of AIDA on the machine.
   */
  assert.match(panelHtml, /id="filePathBrowse"/);
  assert.match(panelJs, /const res = await send\(MSG\.FILE_PICK, \{\}\);/);
  // The box stays: a path already in hand is quicker pasted, and not every
  // machine the agent runs on has a dialog to offer.
  assert.match(panelHtml, /id="filePathInput"/);
  assert.match(panelJs, /el\('filePathAdd'\)\?\.addEventListener/);

  // The trap `flow-ui.test.js` exists for: the worker forwards by name, so a
  // message added in the panel alone is dropped in transit without a word.
  const background = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const messages = readFileSync(new URL('../../extension/lib/messages.js', import.meta.url), 'utf8');
  assert.match(messages, /FILE_PICK:/);
  assert.match(background, /\[MSG\.FILE_PICK\]/);
  assert.match(client, /'\/files\/pick'/);
  // An MV3 worker is killed after ~30s with no extension-API activity and a
  // pending fetch is not activity - and browsing to a folder takes longer than
  // 30s often enough that the socket would be lost under the dialog.
  assert.match(background, /whileWaiting\(\(\) => agent\.pickFiles\(\)\)/);
  assert.match(background, /setInterval/);
});

test('four files are four lines, one each, with the size on it', () => {
  // A line is the unit because a line is what can be put back, removed or
  // edited on its own - which is what pressing a tag a second time needs.
  const fn = panelJs.slice(panelJs.indexOf('function fileReferences'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /files\.map\(fileReference\)\.join\('\\n'\)/);
  assert.doesNotMatch(body, /files\.length === 1/, 'no special case: one file is one line too');

  // Each line stands alone - the path, the size, and how to read it - because
  // a line put back on its own cannot rely on a heading above it.
  const one = panelJs.slice(panelJs.indexOf('function fileReference('));
  const line = one.slice(0, one.indexOf('\n}'));
  assert.match(line, /File on this machine: \$\{file\.path\}/);
  assert.match(line, /formatBytes\(file\.bytes\)/);
  assert.match(line, /read it with a shell command/);
  assert.doesNotMatch(line, /\\n/, 'one line, so it carries no newline of its own');
});

test('a file tag pressed again checks the file, and a file that is gone loses its tag', () => {
  // The same promise a selector makes: this thing is still there, and here is
  // its line back. Both are references to something outside the conversation
  // that can stop being true while the tag sits in the bar.
  const fn = panelJs.slice(panelJs.indexOf('async function recheckFile'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /send\(MSG\.FILE_STAT, \{ path: item\.path \}\)/);

  // A path that points at nothing is worse than no path: the model would act
  // on it and find out a turn later, at the cost of a request and an approval.
  assert.match(body, /attachedTabsContext\.splice\(at, 1\)/);
  // Only *gone* removes it. A file that exists but cannot be read is a
  // permission to fix, and a request that never reached the agent learned
  // nothing about the file either way.
  assert.ok(body.indexOf("res.error !== 'not_found'") < body.indexOf('splice(at, 1)'),
    'the other failures return before the removal');
  // The line goes with the tag, or the draft sends the model after a file the
  // panel has just established is not there.
  assert.match(body, /input\.value\.replace\(/);

  // Still there: the line goes back, replaced in place rather than doubled,
  // and the size is re-read because a log is a file that grows.
  assert.match(body, /Object\.assign\(item, res\.data\)/);
  assert.ok(body.indexOf('input.value.includes(before)') < body.indexOf('input.value.includes(line)'),
    'an existing line is replaced before a new one is prepended');

  // And the tag is a button for both kinds, by the same route.
  assert.match(panelJs, /: item\.file \? \(\) => recheckFile\(item\)\n\s+: item\.image \? \(\) => restoreImageLine\(item\)/);
  assert.match(panelJs, /text\.className = 'tag-reselect'/);
});

test('a dismissed dialog closes nothing and says nothing', () => {
  // Pressing Escape on the dialog is not pressing Escape on attaching: the
  // popover stays up, with the box still there for a path you would paste.
  const handler = panelJs.slice(panelJs.indexOf("el('filePathBrowse')?.addEventListener"));
  const body = handler.slice(0, handler.indexOf('\n});'));
  assert.ok(body.indexOf('if (files.length === 0)') < body.indexOf("el('filePathModal').hidden = true"),
    'the empty answer returns before the popover is closed');
});

test('the same file twice is one attachment', () => {
  // The bar is a set of things attached. The same file twice is not two
  // attachments, it is one badge you have to press the cross on twice.
  const fn = panelJs.slice(panelJs.indexOf('function attachFiles'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /const already = new Set\(/);
  assert.match(body, /files\.filter\(\(file\) => !already\.has\(file\.path\)\)/);
});

test('files are their own section, and tabs do not evict them', () => {
  assert.match(panelHtml, /id="attachFilesGroup"/);
  assert.match(panelJs, /const files = attachedTabsContext\.filter\(\(item\) => item\.file\)/);
  // The tab picker once ate other attachments by being a plain assignment over
  // the list; it does not write to the list now, so it cannot evict anything.
  assert.ok(tabAttachHandler().length > 0, 'the handler is found');
  assert.doesNotMatch(tabAttachHandler(), /attachedTabsContext\s*=/);
});

test('an image is offered only to a model that can read one', () => {
  // Per model, not per provider: one endpoint serves models that differ on
  // this. Local weights never can — none of the three has an image encoder.
  const fn = panelJs.slice(panelJs.indexOf('function modelTakesImages'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /item\.type === 'local'\) return false/);
  assert.match(body, /\.images === true/);
  // A subscription model is a bare name with no catalogue entry, and every one
  // the adapters serve reads images — so it sees unless a model says it cannot.
  // An OpenAI or a Google key's models likewise (D597, key-pictures.test.js).
  assert.match(body, /SUB_TYPES\.has\(item\.type\) \|\| SEEING_KEY_TYPES\.has\(item\.type\)\) return entry\?\.images !== false/);
  // And it is said where the attachment is, not at send time — you should find
  // out while you are still choosing a model.
  assert.match(panelJs, /function strandedImages\(\)/);
  assert.match(panelHtml, /id="attachStranded"/);
});

test('a picture is shrunk before it is sent, and the panel says so', () => {
  // Vendors stop gaining accuracy above about this and start charging for
  // pixels; 3840x2160 is roughly 1,100 tokens against 460 at 1568.
  assert.match(panelJs, /const IMAGE_MAX_EDGE = 1568;/);
  const fn = panelJs.slice(panelJs.indexOf('async function prepareImage'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /Math\.min\(1, IMAGE_MAX_EDGE \/ Math\.max\(bitmap\.width, bitmap\.height\)\)/);
  // A screenshot of text re-encoded as JPEG gets ringing around every glyph,
  // which is the content a screenshot is usually taken for.
  assert.match(panelJs, /const IMAGE_KEEP = \['image\/png', 'image\/webp'\]/);
  assert.match(body, /resized: scale < 1/);
});

test('images ride in the message and are spent by sending it', () => {
  // They travel *in* the turn rather than as a reference in its text, so
  // leaving them attached would re-send every picture on every later turn —
  // silently, and at full price each time.
  const fn = panelJs.slice(panelJs.indexOf('function composeUserContent'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /if \(images\.length === 0\) return text;/, 'a plain turn stays a plain string');
  // The picture comes first: the question arrives about something already seen.
  assert.ok(body.indexOf('type: \'image\'') < body.indexOf('type: \'text\''));
  const ask = panelJs.slice(panelJs.indexOf('function ask(text)'));
  assert.match(ask.slice(0, 900), /attachedTabsContext\.filter\(\(item\) => !item\.image\)/);
});

test('a transcript shows the picture, from data the panel made itself', () => {
  // Never `src` from anything a page or a peer sent.
  assert.match(panelJs, /img\.src = `data:\$\{part\.mediaType\};base64,\$\{part\.data\}`/);
  const rule = panelCss.match(/\.bubble-image \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /max-height: \d+px/, 'a tall screenshot must not become the whole scroller');
  assert.match(rule, /max-width: 100%/);
});

test('every message carries when it was said, and it never reaches a provider', () => {
  // A transcript reopened tomorrow should say when each turn happened, not only
  // when the session was last touched. Same shape as the model label: panel
  // bookkeeping, stored on disk, stripped at the wire.
  assert.match(panelJs, /messages\.push\(\{ id: newId\('m'\), role: 'user', content, at: Date\.now\(\) \}\)/);
  const stamped = assistantPush(panelJs);
  assert.match(stamped, /^\s*at,$/m);
  assert.match(panelJs, /\.\.\.\(Number\.isFinite\(m\.at\) \? \{ at: m\.at \} : \{\}\)/);

  // Stamped when it was written down, not when the bubble was created — an
  // agentic reply can be written over an hour and the start time would be a
  // lie. The stamp moves with each round, so the last one wins.
  const record = panelJs.slice(panelJs.indexOf('const recordTurn'));
  assert.ok(
    record.indexOf('const at = Date.now();') < record.indexOf("role: 'assistant',"),
    'the assistant turn is stamped as it is recorded',
  );

  // The wire still carries role and content only.
  assert.match(panelJs, /messages: forWire\(liveView\(\)\.tail\)/);
  assert.match(panelJs, /out\.push\(\{ role: m\.role, content: lead\.length \? withRecord\(content, lead\.join\('\\n\\n'\)\) : content \}\)/);
  assert.match(panelJs, /if \(content\) \{ out\.push\(\{ role: 'assistant', content \}\); ended\(record \? null : last, last\); \}/);
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /message at must be a timestamp in milliseconds/);
});

test('a long run says how long it has been, not only which round', () => {
  // The round number says work is happening; the clock is what decides whether
  // to press Stop, and on an hour-long run it is the only one that does.
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /type: 'tool_round', round: seen\.round, ms: Date\.now\(\) - started/);
  assert.match(panelJs, /`Round \$\{event\.round\}\$\{elapsed\(event\.ms\)\} — Stop ends it`/);

  // Coarsest unit that is still true: seconds, then minutes, then hours. The
  // ladder moved into `duration()` when the per-turn line came to need the
  // same one, so it is asserted where it went rather than dropped — and what
  // stays here is this line's own shape, the separator `elapsed` puts in front
  // of it. `turn-duration.test.js` runs both, including the 59.6s case that
  // rounds up a rung and which no source match can see.
  assert.match(panelJs, /if \(s < 60\) return `\$\{s\}s`;/);
  assert.match(panelJs, /if \(m < 60\) return `\$\{m\}m \$\{s % 60\}s`;/);
  assert.match(panelJs, /return `\$\{Math\.floor\(m \/ 60\)\}h \$\{m % 60\}m`;/);
  assert.match(panelJs, /return ` · \$\{duration\(ms\)\}`;/);
});

test('a chat tool card renders shell colour instead of printing the escapes', () => {
  // PowerShell 7 writes SGR into a pipe, so an error arrived as `[31;1m…`.
  // Flow has rendered this since it shipped, through this very function; Chat
  // never called it.
  assert.match(panelJs, /if \(raw\.includes\(ESC\)\) renderAnsi\(pre, raw\);/);

  // Buffered, because a pipe splits wherever it likes and half an escape
  // sequence is unparseable on its own.
  assert.match(panelJs, /const raw = \(rawOutput\.get\(event\.jobId\) \?\? ''\) \+ event\.text;/);
  assert.match(panelJs, /rawOutput\.set\(event\.jobId, raw\)/);

  // And the model still gets it stripped — a context window is not for colour.
  const shellTool = readFileSync(new URL('../src/tools/shell-tool.js', import.meta.url), 'utf8');
  assert.match(shellTool, /stripAnsi\(ctx\.jobs\.output\(job\)\)/);
});

test('no message cap anywhere: the context window is the limit, and a turn keeps its character guard', () => {
  // D389: the 2,000-message cap is gone from the store and both routes, so a
  // transcript one accepts the other cannot refuse by count.
  const chat = readFileSync(new URL('../src/routes/chat.js', import.meta.url), 'utf8');
  const store = readFileSync(new URL('../src/sessions/store.js', import.meta.url), 'utf8');
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  for (const [name, text] of [['chat.js', chat], ['store.js', store], ['sessions.js', sessions]]) {
    assert.ok(!/\bMAX_MESSAGES\b|\bMAX_COMPACTIONS\b/.test(text.replace(/`[^`]*`/g, '')), `${name} has no message or compaction cap`);
  }
  assert.match(chat, /^const MAX_CHARS = 4_000_000;$/m, 'the one guard a turn keeps');

  // And "too large" names what filled it, because it is usually one screenshot
  // rather than the conversation the message blames.
  assert.match(chat, /most of it is attached images/);
});

test('the live turn and the first turn are the same shape, so stamping cannot throw', () => {
  // `target()` used to fall back to a hand-built `{ wrap, bubble }`, which is a
  // copy of what `turn()` returns that nobody keeps up to date. Adding the
  // timestamp broke exactly the common case — a reply with no tool call, where
  // `live` is null — because that literal had no `when`. Stamping threw, and it
  // took the rest of the `done` handler with it: no transcript save, no
  // `finish()`, so the cursor never stopped either.
  //
  // The fix is structural rather than another field in the literal: hand back
  // the real turn, so anything `turn()` grows is something `target()` has.
  assert.match(panelJs, /const first = turn\('assistant'\);/);
  assert.match(panelJs, /const target = \(\) => live \?\? first;/);
  assert.ok(
    !/const target = \(\) => live \?\? \{/.test(panelJs),
    'target() never rebuilds a turn by hand',
  );

  // Both sources of a target come from `turn()`, which is what makes the
  // guarantee hold: `live` is assigned from it too.
  assert.match(panelJs, /live = turn\('assistant'\);/);

  // And `turn()` really does return the element the `done` handler stamps.
  // Open at the end: a turn that grows a field is a turn `target()` grows it
  // too, which is the guarantee. Pinning the exact list would make adding one
  // a test failure, which is the mistake this file has already made twice.
  assert.match(panelJs, /return \{ wrap, bubble, who, provider, model, effort, when[^}]*\};/);
});

test('a browser read goes to this browser, not to whichever the agent defaults to', () => {
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const storage = readFileSync(new URL('../../extension/lib/storage.js', import.meta.url), 'utf8');

  // Written by the launcher, because nothing inside a browser can discover the
  // port it is being debugged on.
  assert.match(storage, /debugPort: null,/);

  // Resolved once, in the one place that already loads settings. Doing it at
  // each button means five call sites, and a browser read is only correct if
  // every one of them carries a port — the one that forgets silently reads a
  // different Chrome.
  assert.match(client, /async function ownPort\(port\) \{/);
  assert.match(client, /return \(await getSettings\(\)\)\.debugPort \?\? undefined;/);

  // All four surfaces the Chat tab offers.
  for (const call of [
    /browserTabs[\s\S]{0,200}?await ownPort\(port\)/,
    /browserPage[\s\S]{0,200}?port: await ownPort\(port\)/,
    /browserPick[\s\S]{0,200}?port: await ownPort\(port\)/,
    /shotPage[\s\S]{0,200}?port: await ownPort\(port\)/,
  ]) assert.match(client, call);
});

test('the launcher names each browser after its port, and stops if it cannot', () => {
  const launcher = readFileSync(new URL('../../cdp/start-aida.ps1', import.meta.url), 'utf8');
  const setInstance = readFileSync(new URL('../../cdp/set-instance.mjs', import.meta.url), 'utf8');

  // 19222 -> 19222c, 19223 -> 19223c. It used to be left unset so the second
  // browser had to be renamed by hand, and generally was not.
  assert.match(launcher, /if \(-not \$Instance\) \{ \$Instance = "\$\{Port\}c" \}/);

  // Fatal now, headed included: the name routes relay turns *and* the port
  // beside it decides which Chrome the Chat tab reads.
  assert.match(launcher, /if \(\$nameFailed\) \{/);
  assert.ok(!/if \(\$nameFailed -and \$Instance\)/.test(launcher), 'no longer conditional on an explicit name');

  // The port is taken from the launcher's environment, not parsed out of the
  // name — the convention is a good default and a bad source of truth.
  assert.match(setInstance, /const PORT = Number\(process\.env\.CHROME_PORT\) \|\| null;/);
  assert.match(setInstance, /\.\.\.\(PORT \? \{ debugPort: PORT \} : \{\}\)/);
});

test('stopping is double-clickable too, and still leaves the browsers alone', () => {
  const bat = readFileSync(new URL('../../stop-aida.bat', import.meta.url), 'utf8');
  // The whole point: a fresh Windows install will not run an unsigned .ps1.
  assert.match(bat, /-ExecutionPolicy Bypass -File "%~dp0stop-aida\.ps1" %\*/);
  // Arguments pass through, so -Force and -AgentPort still work.
  assert.match(bat, /%\*/);
  // And it pauses on failure, or the window closes over the error.
  assert.match(bat, /pause/);
  // cmd.exe wants CRLF, which is why .gitattributes pins it for this extension.
  const attrs = readFileSync(new URL('../../.gitattributes', import.meta.url), 'utf8');
  assert.match(attrs, /\*\.bat text eol=crlf/);
});

test('stopping kills the watchdog first, and finds the window it was never looking at', () => {
  const ps1 = readFileSync(new URL('../../stop-aida.ps1', import.meta.url), 'utf8');

  // The launcher's tree is three deep — window, supervisor, listener — so the
  // window is the listener's *grandparent*. Looking at one parent found the
  // supervisor, which carries no -EncodedCommand, so the test never matched
  // and the console window was left at its -NoExit prompt every time.
  assert.match(ps1, /function Get-Ancestry\(\[int\]\$processId\)/);
  assert.match(ps1, /\$window = \$chain \| Where-Object \{ Test-LauncherWindow \$_ \}/);

  // Order is the other half. Stop-Process is a TerminateProcess, which reaches
  // Node as a non-zero exit with no signal — a crash as far as the supervisor
  // is concerned — so killing the listener first had the agent back inside a
  // second. The watchdog goes first, then what it was watching, then the window.
  const supervisorFirst = ps1.indexOf('stopping its supervisor');
  const thenAgent = ps1.indexOf('Info "stopping $($process.ProcessName)');
  const thenWindow = ps1.indexOf('closing its console window');
  assert.ok(supervisorFirst > 0, 'the supervisor is stopped at all');
  assert.ok(supervisorFirst < thenAgent, 'and before the agent it would otherwise restart');
  assert.ok(thenAgent < thenWindow, 'and the window goes last');

  // The old check slept once for 600ms, which is shorter than the supervisor's
  // 500ms backoff plus a node start — so it could report a free port into the
  // gap while the agent was on its way back up.
  assert.ok(!ps1.includes('Start-Sleep -Milliseconds 600'), 'no single sleep to race');
  assert.match(ps1, /if \(\$free -ge 2\) \{ break \}/, 'the port has to read free twice');
});

test('stopping on macOS signals rather than terminates, which is why it needs none of that', () => {
  const sh = readFileSync(new URL('../../stop-aida.sh', import.meta.url), 'utf8');
  // SIGTERM is the one exit `shouldRestart` reads as "stopped", so the
  // supervisor declines to restart and then exits on its own — nothing holds
  // its event loop once the child is gone. The .ps1 has no equivalent, which
  // is the whole reason it has to reach for the supervisor by hand.
  assert.match(sh, /kill -TERM "\$pid"/);
  const term = sh.indexOf('kill -TERM');
  const kill = sh.indexOf('kill -KILL');
  assert.ok(term > 0 && term < kill, 'TERM first, KILL only for what ignores it');
});

test('a truncated reply is continued, and the note stops naming a control that does not exist', () => {
  // The old note ended "…or give this model a larger output budget in Models."
  // The Models tab only *displays* `maxOutputTokens`; there has never been a
  // field there to change. Advice that sends the reader somewhere to do
  // something that is not there is worse than no advice.
  assert.ok(!panelJs.includes('larger output budget in Models'),
    'the note must not send anyone to a control that is not there');
  assert.ok(!panelHtml.includes('larger output budget'));

  // The continuation is reported in the hint, not in the transcript: the two
  // halves are one answer that the wire split, and a note between them would
  // break the bubble the join exists to keep whole — a code fence across the
  // seam would render as two broken blocks.
  assert.match(panelJs, /case 'continued': \{/);
  const arm = panelJs.slice(panelJs.indexOf("case 'continued': {"));
  const body = arm.slice(0, arm.indexOf('break;'));
  assert.match(body, /composer-hint/);
  assert.ok(!/turn\('note'/.test(body), 'never a note, or the answer stops being one bubble');
});

test('a reopened turn brings back its reasoning and the commands it ran', () => {
  // Rendered live and lost the moment the panel closed: the answer came back
  // and everything that explained it did not.
  assert.match(panelJs, /function drawTurns\(/);
  assert.match(panelJs, /function replayToolCard\(/);
  assert.match(panelJs, /function storableRuns\(/);

  // Recorded from the events rather than read back off the card. The rendering
  // is lossy — a status line reads `Exit 0 · output truncated` and cannot say
  // which of the two it was.
  assert.match(panelJs, /const toolRuns = new Map\(\);/);
  const push = assistantPush(panelJs);
  // Condensed when the piece finished streaming rather than read raw at save
  // time — the block when the model starts answering, the output when the
  // command exits. What is kept of a turn is decided as the turn happens.
  assert.match(push, /thinking: thinkingKept/);
  assert.match(push, /tools: storableRuns\(toolRuns\)/);
  assert.match(panelJs, /const keepThinking = \(\) => \{/);
  const finished = panelJs.slice(panelJs.indexOf("case 'tool_finished'"));
  assert.match(finished.slice(0, finished.indexOf("case 'done'")), /Object\.assign\(run, condenseRun\(run\)\)/);

  // Open on replay, like everywhere else (D239). It was folded here, on the
  // grounds that a reread is history — but a reread is also the one time the
  // reasoning can be checked against the answer it produced.
  const draw = panelJs.slice(panelJs.indexOf('function drawTurns('));
  const drawBody = draw.slice(0, draw.indexOf('\n}'));
  assert.match(drawBody, /const think = thinkingBlock\(t\.wrap\);/);
  assert.doesNotMatch(drawBody, /think\.details\.open = false/);
  // Named in the past tense, because it is: the ellipsis belongs to a block
  // still being written.
  assert.match(drawBody, /think\.summary\.textContent = 'Thinking';/);

  // A receipt, not a question: the command already ran, and offering to
  // approve it again would be a control that cannot do anything.
  const replay = panelJs.slice(panelJs.indexOf('function replayToolCard('));
  const body = replay.slice(0, replay.indexOf('\n}'));
  assert.ok(!body.includes('tool-actions'), 'no Run/Deny on something already run');
  assert.ok(!body.includes('EXEC_DECISION'));
  assert.match(body, /run\.clipped/, 'and it says when output was not kept whole');
});

test('a long transcript is drawn from its end, and says there is more above', () => {
  // Every turn now carries its reasoning and its commands, and a transcript is
  // capped at 2,000 messages — so opening an old conversation could mean
  // building tens of thousands of elements before the panel answers.
  // Ten turns since D419; it was forty messages.
  assert.match(panelJs, /const RENDER_TURNS = 10;/);
  const render = panelJs.slice(panelJs.indexOf('function renderTranscript('));
  assert.match(render.slice(0, render.indexOf('\n}')), /turnsFrom\(messages, messages\.length\)/);

  // Visible and counted. The prompt rail reads the DOM on purpose, so with a
  // window drawn it covers the drawn part — and the rule is that it must not
  // *quietly* omit prompts.
  assert.match(panelJs, /function renderEarlierControl\(\)/);
  assert.match(panelJs, /more turn/);
  assert.match(panelCss, /\.load-earlier \{/);

  // Prepending changes scrollHeight, so without compensating the view jumps by
  // the height of everything just added — further from what you were reading
  // than not loading at all.
  const earlier = panelJs.slice(panelJs.indexOf('function loadEarlier()'));
  const fn = earlier.slice(0, earlier.indexOf('\n}\n'));
  // By the line on screen, not the height added (D564): Chrome's own scroll
  // anchoring had already kept the view, and adding the height again moved it.
  assert.match(fn, /log\.scrollTop \+= anchor\.getBoundingClientRect\(\)\.top - was/);
  assert.doesNotMatch(fn, /log\.scrollHeight - was/);
  assert.match(fn, /loadingEarlier/, 'and the prepend cannot re-enter it');
  assert.match(panelJs, /renderRails\(\);/);
});

test('a turn is written down at every round, not only when it finishes', () => {
  // A turn's evidence used to exist nowhere but the DOM until `done` arrived,
  // so an hour of commands ended by a dropped connection, a closed panel or a
  // Stop left nothing behind — the shape of turn whose record is worth most is
  // exactly the shape that had none.
  assert.match(panelJs, /const recordTurn = \(\) => \{/);
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const body = ask.slice(0, ask.indexOf('\nfunction offerRetry('));

  // Every boundary calls it: both round endings, the end of the turn, the
  // error, and the disconnect that is the whole reason it exists.
  const finished = body.slice(body.indexOf("case 'tool_finished'"), body.indexOf("case 'done'"));
  assert.match(finished, /recordTurn\(\)/, 'a finished round writes itself down');
  const denied = body.slice(body.indexOf("case 'tool_denied'"), body.indexOf("case 'tool_started'"));
  assert.match(denied, /recordTurn\(\)/, 'a denied one too — it is still what happened');
  assert.match(body.slice(body.indexOf("case 'done'")), /const at = recordTurn\(\);/);
  assert.match(body.slice(body.indexOf("case 'error'")), /recordTurn\(\)/);
  assert.match(body.slice(body.indexOf('port.onDisconnect')), /recordTurn\(\)/);

  // One turn however many rounds it takes: rewritten in place, not appended.
  const record = body.slice(body.indexOf('const recordTurn'));
  // Into the turn's *own* conversation, captured when it started, rather than
  // whichever one is on screen when the round finishes.
  assert.match(record.slice(0, record.indexOf('\n  };')), /own\.messages\[turnIndex\] = message;/);
  assert.match(record.slice(0, record.indexOf('\n  };')), /turnIndex = own\.messages\.length - 1;/);
  // And **not** saved from here (D234): the agent writes this message itself
  // while the turn runs, so a panel saving its own version of the same line
  // would be a second writer for it, racing the first.
  assert.doesNotMatch(record.slice(0, record.indexOf('\n  };')), /saveTranscript\(/);
});

test('what a model says before a tool call is kept, not overwritten', () => {
  // `continueTurn` starts a fresh bubble and resets `answer`, so only the last
  // segment ever reached `messages` — which is also what was sent back on the
  // next turn. A record written at every round makes that fatal rather than
  // merely lossy: each round would overwrite the last one's words with nothing.
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const cont = ask.slice(ask.indexOf('const continueTurn'));
  assert.match(cont.slice(0, cont.indexOf('\n  };')), /if \(answer\) segments\.push\(answer\);/);
  const record = ask.slice(ask.indexOf('const recordTurn'));
  assert.match(record.slice(0, record.indexOf('\n  };')), /\[\.\.\.segments, answer\]/);
});

test('a turn cut before it spoke is kept on disk and dropped at the wire', () => {
  // Its content is empty and its commands are not. On disk that is the record;
  // on the wire an assistant message with no content is a vendor error.
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /const evidenceOnly = \(m\.role === 'assistant'/);
  assert.match(sessions, /Array\.isArray\(m\.tools\) && m\.tools\.length > 0/);
  // Dropped only when it ran nothing either. A turn that ran commands and said
  // no words is not sent as a reply, but its record is, in front of the next
  // user line (D456) — it is the thing that stops the next turn running them again.
  assert.match(panelJs, /if \(m\.role === 'assistant' && !m\.content && !m\.tools\?\.length\) continue;/);

  // And it is drawn as what it is, rather than as an empty bubble under two
  // tool cards, which reads as a reply that failed to render.
  const draw = panelJs.slice(panelJs.indexOf('function drawTurns('));
  assert.match(draw.slice(0, draw.indexOf('\n}')), /bubble-cut/);
  assert.match(panelCss, /\.bubble-cut \{/);
});

test('a reply says how many rounds it took, beside who wrote it', () => {
  // The composer hint carries the count while the turn runs and loses it the
  // moment the turn ends, which is the wrong half of a conversation's life.
  assert.match(panelJs, /function roundsLabel\(n\)/);
  assert.match(panelJs, /rounds\.className = 'who-rounds'/);
  assert.match(panelCss, /\.who \.who-rounds \{/);

  // Stored, so a reread a week later says it too.
  assert.match(assistantPush(panelJs), /\.\.\.\(rounds \? \{ rounds \} : \{\}\)/);
  const draw = panelJs.slice(panelJs.indexOf('function drawTurns('));
  assert.match(draw.slice(0, draw.indexOf('\n}')), /t\.rounds\.textContent = roundsLabel\(m\.rounds\)/);
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /message rounds must be a whole number/);

  // A later bubble carries its model and its round too: a fourth-round turn
  // labelled only "AIDA" is one you cannot tell from a fresh reply.
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const cont = ask.slice(ask.indexOf('const continueTurn'));
  assert.match(cont.slice(0, cont.indexOf('\n  };')), /live\.rounds\.textContent = roundsLabel\(rounds\)/);
  // Through `stampWho`, which is the one place all three of provider, model
  // and rung are set — a later bubble that named only the model would be the
  // fourth site to say this and the third spelling of it.
  assert.match(
    cont.slice(0, cont.indexOf('\n  };')),
    /stampWho\(live, \{ provider: turnProvider, model: turnModel, effort: turnEffort \}\)/,
  );
});

test('every turn says its date, not only its time', () => {
  // Time alone is right for a conversation you are in the middle of and wrong
  // for every other kind: a panel left open across midnight, a tab reopened
  // tomorrow, a transcript read back to work out when something ran.
  const fn = panelJs.slice(panelJs.indexOf('function stamp(at)'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /toLocaleDateString/);
  assert.ok(!/sameDay/.test(body), 'the date is not dropped for today any more');

  // Flow's history is the same clock. It is the surface most likely to be read
  // the morning after — it is built to be left going.
  const flow = panelJs.slice(panelJs.indexOf('flow-event-time'));
  assert.match(flow.slice(0, 400), /stamp\(entry\.at\)/);
  assert.match(panelCss, /grid-template-columns: 76px minmax\(0, 1fr\)/);
});

test('the transcript renders the markdown a model actually answers in', () => {
  // Wired to the renderer rather than reimplementing one here: the grammar is
  // tested in markdown.test.js, and what this file cares about is that the
  // panel puts a message through it.
  assert.match(panelJs, /import \{ copyText, renderMarkdown \} from '\.\/markdown\.js'/);
  const setBubble = panelJs.slice(panelJs.indexOf('function setBubble('));
  assert.match(setBubble.slice(0, 500), /renderMarkdown\(bubble, text\)/);
  // And the styles the rendered blocks need, sized for the panel.
  for (const rule of ['.md-p', '.md-pre', '.md-table', '.md-quote', '.md-list', '.md-link']) {
    assert.ok(panelCss.includes(rule), rule);
  }
});

test('the panel keeps its own voice out of the renderer', () => {
  // An error, a note, and "this turn ended before the reply was written" are
  // AIDA talking about the conversation, not part of it. A stray asterisk in
  // an error message must not change how the error reads.
  const turnFn = panelJs.slice(panelJs.indexOf('function turn(role'));
  assert.match(turnFn.slice(0, 8_000), /plain: role === 'error'/);
  assert.match(panelJs, /setBubble\(t\.bubble, 'This turn ended before the reply was written\.', \{ plain: true \}\)/);
});

test('what a message was written as is what Copy and Reply hand back', () => {
  // Rendering is lossy in the one direction that matters: the rendered text of
  // a table is a run of words, and of a fence is code with no fence. Copying
  // that instead of the source is how a paste stops being usable.
  const actions = panelJs.slice(panelJs.indexOf('function turnActions('));
  assert.match(actions.slice(0, 2_500), /quoteInComposer\(bubbleText\(bubble\)\)/);
  // Through the helper with the fallback, since the web panel from another
  // device is plain http and has no clipboard API to call.
  assert.match(actions.slice(0, 2_500), /copyText\(bubbleText\(bubble\)\)/);
  // And the source can be read on screen, not only pasted elsewhere.
  assert.match(actions.slice(0, 2_500), /act\('Source'/);
});

test('a reply being written is re-rendered on a clock, not on every token', () => {
  // Markdown is parsed from the whole answer each time, and an answer may run
  // to 128,000 characters across a continuation — a rebuild per token on that
  // is quadratic. The finished bubble is painted once more, so nothing depends
  // on the last tick landing.
  // Bounded by the function rather than by a byte count. This was the first
  // 6,000 characters, which is a proxy for "near the top" and not the property
  // — it broke on a comment being added above it, twice over.
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const body = ask.slice(0, ask.indexOf('\nfunction '));
  assert.match(body, /const PAINT_MS = \d+/);
  assert.match(ask, /paint\(t\.bubble, answer\);/);
  assert.match(ask, /paint\(t\.bubble, answer, \{ now: true \}\)/);
});

test('the typing caret sits at the end of the last line, not under it', () => {
  // `.cursor::after` on the bubble is an inline box after a run of block
  // children, so with markdown rendered it lands on a line of its own.
  assert.match(panelCss, /\.bubble\.md\.cursor::after \{ content: none; \}/);
  assert.match(panelCss, /\.bubble\.md\.cursor > :last-child::after/);
});

test('a tool run is a thing the record can name', () => {
  // Minted where the run first exists. `recordTurn` rewrites the turn at every
  // round boundary, so an id generated on the way to disk would be a different
  // id on every save and a compaction covering it would point at nothing.
  const runFor = panelJs.slice(panelJs.indexOf('const runFor = (jobId)'));
  assert.match(runFor.slice(0, 400), /id: newId\('t'\), jobId,/);
  // And carried, never regenerated, by the function that runs on every save.
  const condense = panelJs.slice(panelJs.indexOf('function condenseRun('));
  assert.match(condense.slice(0, 900), /\.\.\.\(run\.id \? \{ id: run\.id \} : \{\}\)/);
  assert.match(condense.slice(0, 900), /\.\.\.\(run\.jobId \? \{ jobId: run\.jobId \} : \{\}\)/);
  // And the record that describes it, once one does — dropped here, the run
  // would un-collapse on the next save of its turn.
  assert.match(condense.slice(0, 1_200), /\.\.\.\(run\.compactId \? \{ compactId: run\.compactId \} : \{\}\)/);
  // The card says which run it draws, which is how a re-attached job finds it.
  assert.match(panelJs, /card\.dataset\.run = run\.id/);
});

test('collapsing runs is a compaction of runs', () => {
  const fn = panelJs.slice(panelJs.indexOf('async function collapseRuns('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // A record, like every other compaction — not a flag on the run. One answer
  // to "is this covered", so the card and the wire cannot disagree.
  assert.match(body, /kind: 'run'/);
  // The link is written on the run, not as a reverse array on the record: it
  // travels with the thing it describes, so a branch cannot leave it dangling
  // and a trim cannot leave the record naming runs that are gone.
  // The pointer is what every reader follows, and it travels with the run.
  assert.match(body, /for \(const run of wanted\) run\.compactId = record\.id;/);
  // The record still says what it stands for, so it is legible on its own and
  // the file can be checked from either end.
  assert.match(body, /covers: wanted\.map\(\(run\) => run\.id\)/);
  assert.match(body, /previous: null/);
  // The output is condensed on the way out: a live card holds everything the
  // job printed, which on a build is megabytes.
  assert.match(body, /output: condense\(run\.output \?\? '', DESCRIBED_OUTPUT_CHARS\)\.text/);
  // Redrawn by the caller, in place. Re-rendering the log would move the thing
  // being read.
  assert.match(body, /onDone\?\.\(res\.data\.description\)/);
  assert.match(body, /saveTranscript\(\)/);
  assert.match(panelJs, /card\.replaceWith\(collapsedToolCard\(run, said\)\)/);

  // Offered only on a run that finished and that the record can name.
  assert.match(panelJs, /const summarise = Boolean\(collapsible && run\.id && run\.status\);/);
  assert.match(panelJs, /if \(summarise\) row = collapseControl\(run, card\);/);
  // The archive keeps everything: the collapsed block holds every run behind it.
  assert.match(panelJs, /for \(const run of list\) details\.append\(replayToolCard\(run, \{ collapsible: false \}\)\)/);
  assert.ok(panelCss.includes('.tool-collapsed'));
});

test('a turn of hundreds of rounds collapses in one gesture, and draws in one screen', () => {
  // Eight hundred rounds is a real turn here. Per-card collapse is not a
  // control at that scale, and eight hundred cards is not a rendering.
  // "Summarise", not "Collapse". A card folds now, and folding is what a
  // reader means by collapse — reversible, nothing lost. This asks a model
  // what the runs established and puts that in place of the output, which
  // does not come back. Two controls named the same thing, one reversible and
  // one not, is a mistake waiting for somebody in a hurry.
  assert.match(panelJs, /button\.textContent = `Summarise \$\{whole\.length\} commands`/);
  assert.doesNotMatch(panelJs, /textContent = 'Collapse'/, 'and not on the per-card control either');
  assert.match(panelJs, /const RUNS_DRAWN = \d+/);
  const draw = panelJs.slice(panelJs.indexOf('function drawRuns('));
  const body = draw.slice(0, draw.indexOf('\n}\n'));
  // Runs covered by one record are one block, not one fold each.
  assert.match(body, /runs\.filter\(\(r\) => r\.compactId === group\.id\)/);
  assert.match(body, /blocks\.push\(\[\.\.\.reasoned\(mates\), collapsedToolCard\(mates, group\.summary\)\]\)/);
  // The rest are counted and offered, never quietly dropped.
  assert.match(body, /const shown = blocks\.slice\(-RUNS_DRAWN\)/);
  assert.match(body, /Show \$\{hidden\.toLocaleString\(\)\} earlier command/);
});

test('a rejected save is said out loud', () => {
  // The failure that made this necessary: past the hundredth tool call the
  // route refused the patch, `saveTranscript` returned quietly, and the
  // transcript on disk stopped mid-turn while the panel kept showing the rest.
  const fn = panelJs.slice(panelJs.indexOf('async function flushTranscript('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(!/if \(!res\.ok\) return;/.test(body), 'a save that failed must not be swallowed');
  assert.match(body, /This conversation is not being saved/);
});

test('a branch carries a collapsed run with the turn that ran it', () => {
  // Read off the runs, which is the only direction the link is written in.
  // Otherwise a branch drops every run record and the turns it carries
  // silently regain output the model had stopped being sent.
  const fn = panelJs.slice(panelJs.indexOf('async function branchFrom('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /\(m\.tools \?\? \[\]\)\.map\(\(run\) => run\.compactId\)\.filter\(Boolean\)/);
  assert.match(body, /pointedAt\.has\(g\.id\)/);
  // And a transcript group is still carried by what it covers.
  assert.match(body, /g\.covers\.every\(\(c\) => carried\.has\(c\)\)/);
});

test('a command that outlived the panel is caught up with, not abandoned', () => {
  const fn = panelJs.slice(panelJs.indexOf('async function resumeLiveRuns('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // Exactly the runs that were started and never wrote down how they ended.
  // A subagent call is left out: it has no job to ask the agent about, and the
  // agent writes its ending itself (chat/delegate.js).
  assert.match(body, /if \(run\.jobId && !run\.status && !run\.agent\) pending\.push\(run\)/);
  // Three answers, all drawn: gone, still going, finished while nobody looked.
  assert.match(body, /markRunLost\(run\)/);
  assert.match(body, /watchResumedRun\(run, opened\)/);
  assert.match(body, /finishRunFrom\(run, job\)/);
  // The conversation can move on while the agent is answering.
  assert.match(body, /if \(session\?\.id !== opened\) return/);
  // After the transcript is on screen, never in front of it.
  assert.match(panelJs, /^\s*resumeLiveRuns\(\);$/m);

  // A swept job is an ordinary answer, not a failure: the agent forgets a
  // finished job after thirty minutes and all of them when it restarts.
  const lost = panelJs.slice(panelJs.indexOf('function markRunLost('));
  assert.match(lost.slice(0, 400), /the agent no longer has this job/);
});

test('a collapsed run fits the conversation, whatever the model quoted', () => {
  // A description is a model quoting what a command established, so it is full
  // of the things that do not wrap. A Windows path is the worst of them — no
  // spaces, no hyphens, and a backslash is not a break opportunity — and one of
  // them held the summary line rigid at 458px inside a 315px column, painting
  // over the edge of the conversation. Measured at 345px, not guessed.
  const rule = panelCss.match(/\.tool-collapsed > summary \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /overflow-wrap: anywhere/);
  // A batch is one note per fact; collapsing those newlines ran them into a
  // single paragraph, wider and harder to read than the lines they were.
  assert.match(rule, /white-space: pre-wrap/);

  // And the card takes the column's width rather than its text's. `.turn` is a
  // flex column with `align-items: flex-start`, which is right for a bubble and
  // wrong for a card — without this the card grows and `overflow-x: hidden`
  // turns that into silent clipping rather than a scrollbar.
  const stretch = panelCss.match(/\.turn > \.tool,[^{]*\{[^}]*\}/s)?.[0] ?? '';
  assert.match(stretch, /align-self: stretch/);
  assert.match(stretch, /max-width: 100%/);

  // A middot joins two things on one line; it does not introduce a list.
  assert.match(panelJs, /said\.includes\('\\n'\) \? '\\n' : ' · '/);
});

test('a collapse writes its pointer onto the run the session file holds', () => {
  // `storableRuns` builds fresh objects through `condenseRun`, so a live run
  // and its stored copy are different objects with the same contents. Setting
  // `compactId` on the live one landed on nothing that is ever saved, and the
  // record it named was orphaned the moment the turn was written down — found
  // live, on the first collapse of a turn still on screen.
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  assert.match(ask, /const kept = \(own\.messages\[turnIndex\]\?\.tools \?\? \[\]\)\.find\(\(r\) => r\.id === run\.id\)/);
  assert.match(ask, /const stored = \(own\.messages\[turnIndex\]\?\.tools \?\? \[\]\)\.filter\(\(run\) => run\.id && run\.status\)/);
  // And after the turn is written down, or there is no stored copy to find.
  const finished = ask.slice(ask.indexOf("case 'tool_finished'"));
  const body = finished.slice(0, finished.indexOf("case 'done'"));
  assert.ok(
    body.indexOf('recordTurn();') < body.indexOf('const kept ='),
    'the record has to exist before the control can point at it',
  );
});

test('collapsing twice does not pay twice, or orphan the first record', () => {
  // A second press — a double click, or a control redrawn while the first call
  // was still in flight — used to write a second record and move the runs onto
  // it, leaving the first pointed at by nothing.
  const fn = panelJs.slice(panelJs.indexOf('async function collapseRuns('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /runs\.filter\(\(run\) => run\?\.id && !run\.compactId\)/);
});

test('a turn can be run again without being asked again', () => {
  // `ask` used to be six hundred lines that began by pushing a message, so
  // there was no way to re-run a turn: calling it again would append a second
  // copy of the question the first one already failed on.
  // It takes an option now — start a turn, or pick up one already running —
  // but still takes nothing about *what* to say, which is the property here.
  assert.match(panelJs, /^function runTurn\(\{ followId = null \} = \{\}\) \{/m);
  const ask = panelJs.slice(panelJs.indexOf('function ask(text)'));
  const head = ask.slice(0, ask.indexOf('\nfunction runTurn('));
  assert.match(head, /messages\.push\(\{ id: newId\('m'\), role: 'user'/, 'ask still owns the message');
  assert.match(head, /\n  runTurn\(\);\n\}/, 'and hands the rest over');
  // Nothing below the split reads what was typed — that is what makes the
  // second entry legal.
  const body = ask.slice(ask.indexOf('\nfunction runTurn('), ask.indexOf('\nfunction offerRetry('));
  assert.ok(!/\bcomposeUserContent\b/.test(body), 'runTurn does not compose a message');

  // And the payload is read at the moment it is sent, which is why re-entering
  // sends the unanswered question rather than a duplicate of it.
  assert.match(body, /messages: forWire\(liveView\(\)\.tail\)/);
});

test('a failed turn offers to run itself again, and only when that is honest', () => {
  const fn = panelJs.slice(panelJs.indexOf('function offerRetry(wrap)'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // Only when the conversation ends with a question. A turn that broke after
  // saying something has recorded that half, so retrying would either
  // duplicate it or throw it away.
  assert.match(body, /messages\.at\(-1\)\?\.role !== 'user'/);
  // The button itself, shared with Continue's row (D364).
  const button = panelJs.slice(panelJs.indexOf('function retryButton(wrap)'));
  const press = button.slice(0, button.indexOf('\n}\n'));
  assert.match(press, /if \(turnInFlight\) return;/, 'and never on top of a running turn');
  assert.match(press, /runTurn\(\);/);

  // Offered by both endings a turn can have without a reply: a failure,
  // with Continue beside it (D364), and a dropped connection.
  // A dropped connection is continued on the same model first (D526).
  assert.match(panelJs, /const failedOn = \{ provider: turnProvider, model: turnModel \};\n\s+const said = turn\('error', explain\(event\)\)\.wrap;/);
  assert.match(panelJs, /offerRecovery\(said, event, failedOn\);/);
  assert.match(panelJs, /offerRetry\(turn\('note', 'The connection to the agent dropped/);

  // Not `.turn-actions`, which is hidden until its turn is hovered — right for
  // Copy, wrong for the one control that says what to do about a failure.
  assert.match(body, /row\.className = 'turn-retry'/);
  assert.match(panelCss, /\.turn-retry \{/);
  const rule = panelCss.match(/\.turn-retry \{[^}]*\}/s)?.[0] ?? '';
  assert.ok(!/visibility: hidden/.test(rule), 'the recovery control is visible without hovering');
});

test('a retry says what it is retrying, and does not call it a rate limit', () => {
  // Every 4xx and 5xx is asked again now, so a turn can sit still for two
  // seconds with nothing to show for it — the same hang the rate-limit
  // countdown already exists to prevent.
  const fn = panelJs.slice(panelJs.indexOf("case 'retrying': {"));
  const body = fn.slice(0, fn.indexOf('\n      }'));
  assert.match(body, /showWait\(target\(\)\.wrap, event\.waitMs, \{/);
  assert.match(body, /event\.status \? `Provider error \$\{event\.status\}`/);
  // A failure inside the stream says what kind it was (D457).
  assert.match(body, /event\.kind === 'overloaded' \? 'Provider overloaded'/);
  assert.match(body, /attempt \$\{event\.attempt\}/);
  // A 502 is not a rate limit, and saying so would be a sentence that is
  // untrue about what happened.
  assert.ok(!/Rate limited/.test(body));
  // One clock, borrowed by both, and cleared by whatever ends the turn.
  assert.match(panelJs, /function showWait\(wrap, ms, \{ lead = 'Rate limited'/);

  // The failures that used to arrive with no words at all.
  const explain = panelJs.slice(panelJs.indexOf('function explain(event)'));
  assert.match(explain, /not_a_stream:/);
  assert.match(explain, /empty_response:/);
  // And a status nobody mapped still reads as a sentence rather than as a code.
  assert.match(explain, /\^http_\\d\+\$/);
});

test('each rail ends in a dot for the newest line, which is not a message', () => {
  // The old rule hid a rail below two dots, because one dot is not a rail - it
  // points at the only thing there is. The end dot is not a message: the moment
  // there is anything to scroll, the newest line is somewhere other than where
  // you are. So both columns arrive with the first turn and stay.
  assert.match(panelJs, /rail\.hidden = !log\.firstElementChild \|\| Boolean\(el\('empty'\)\);/);
  assert.ok(!panelJs.includes('rail.hidden = stops.length < 2;'), 'the two-dot rule is gone');
  // Contents, not turns: a conversation whose messages are all behind a
  // compaction has a summary, a Show-earlier control and a scrollbar, and not
  // one `.turn`. Keyed to turns, the rail went blank beside a transcript you
  // could plainly scroll - found by opening one.
  assert.ok(!panelJs.includes("rail.hidden = !log.querySelector('.turn')"), 'and the turn rule with it');

  // On each rail that spans the conversation, rather than shared: they are
  // separate columns and your hand is already in one of them. The commands rail
  // opts out - it is scoped to one exchange, and "the newest line in the
  // conversation" is a destination outside its own subject.
  assert.match(panelJs, /if \(spec\.end !== false\) rail\.append\(endDot\(spec\)\);/);
  const end = panelJs.slice(panelJs.indexOf('function endDot(spec) {'));
  const body = end.slice(0, end.indexOf('\n}\n'));
  assert.match(body, /'prompt-dot is-end'/);
  assert.match(body, /aria-label', 'Go to the newest message'/);
  // The same scroll `catchUp()` makes, so arriving by hand and being carried
  // here by a reply land in the same place.
  assert.match(body, /log\.scrollTo\(\{ top: log\.scrollHeight, behavior: 'smooth' \}\)/);
  assert.match(body, /dot\.blur\(\);/);

  // Counted in the fitting, or a rail that filled exactly would push its own
  // end dot out of its column - and not counted on the rail that has none, or
  // the commands column would reserve room for a dot it never draws.
  assert.match(panelJs, /layoutRail\(rail, stops\.length \+ \(spec\.end === false \? 0 : 1\)\)/);
  // Lit when the foot of the transcript is on screen - the question the stop
  // dots answer, asked about a different thing.
  assert.match(panelJs, /const left = log\.scrollHeight - log\.scrollTop - log\.clientHeight;/);
  assert.match(panelJs, /'is-visible', left <= AT_BOTTOM_PX/);
  assert.match(panelJs, /const AT_BOTTOM_PX = 4;/);

  // A ring, not a disc: it is the one dot in the column that does not stand
  // for a message.
  const rule = panelCss.match(/\.prompt-dot\.is-end \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /box-shadow: inset 0 0 0 1px var\(--line\)/);
  assert.match(rule, /background: transparent/);
  // And no pseudo-element of its own - both of them belong to its balloon.
  assert.ok(!/\.prompt-dot\.is-end::/.test(panelCss), 'the balloon keeps ::before and ::after');
});

test('the working is tighter than the finding, and set apart from it', () => {
  // An answer that took six commands is six cards stacked over one paragraph.
  const tool = panelCss.match(/\n\.tool \{[^}]*\}/s)?.[0] ?? '';
  assert.match(tool, /padding: 7px 9px/);
  assert.match(tool, /gap: 6px/);
  // The card still has to look like a card, so the room came out of the
  // padding rather than out of anything that says what it is.
  assert.match(tool, /border: 1px solid var\(--line\)/);
  assert.match(tool, /background: var\(--field\)/);

  // A collapsed run is one line about a run, and should take about as much
  // room as a line.
  const collapsed = panelCss.match(/\.tool-collapsed \{[^}]*\}/s)?.[0] ?? '';
  assert.match(collapsed, /padding: 5px 7px/);

  // A turn is a 3px flex column, which is right between two cards - they are
  // one sequence - and wrong between the last card and the reply the whole
  // sequence was for.
  assert.match(
    panelCss,
    /\.turn > :is\(\.tool-group, \.tool, \.tool-collapsed, \.show-runs, \.tool-actions\) \+ \.bubble \{ margin-top: 9px; \}/,
  );
  // Every block that can stand at that join is named. The runs and their
  // "show earlier" button go in the turn's one box of commands (D226), which
  // sits before the bubble, and the Summarise control goes in beside it.
  assert.ok(panelJs.includes('addToGroup(t.wrap, more)'));
  assert.ok(panelJs.includes('for (const node of shown.flat().filter(Boolean)) addToGroup(t.wrap, node);'));
  // The Summarise control goes in the box too, not beside it (D232).
  assert.match(panelJs, /setGroupSummarize\(t\.wrap, collapseTurnControl\(/);
  const group = panelJs.slice(panelJs.indexOf('function toolGroup('));
  assert.match(group.slice(0, group.indexOf('\n}\n')), /querySelector\(':scope > \.bubble'\)\.before\(group\)/,
    'the box stands before the reply, whichever way the turn reached the screen');
});

test('a turn keeps its commands in one bordered box, live, picked up and read back', () => {
  // Three roads to the screen and one shape: the live cards, the snapshot's
  // replayed cards and the reread's cards all go through `toolGroup`.
  assert.ok(panelJs.includes('addToGroup(first.wrap, card, { open: true })'), "live, into the first bubble's box");
  // Every call builds a card that is placed — counted as a fact, not as a
  // number of spellings: the snapshot's re-asked question made it four (D257).
  const built = [...panelJs.matchAll(/(?<!function )approvalCard\(/g)].length;
  assert.ok(built >= 3);
  // One of those is inside `agentApprovalCard`, which builds a subagent's
  // approval from the same card; every call of *that* is placed instead.
  const wrapped = [...panelJs.matchAll(/(?<!function )agentApprovalCard\(/g)].length;
  assert.ok(wrapped >= 2, 'live and picked up');
  assert.equal([...panelJs.matchAll(/placeCard\(agentApprovalCard\(/g)].length, wrapped, 'every agent approval is placed');
  assert.equal([...panelJs.matchAll(/placeCard\(approvalCard\(/g)].length + 1, built, 'every live card is placed');
  assert.doesNotMatch(panelJs, /target\(\)\.wrap\.append\(card\)/, 'the snapshot no longer appends after the actions');
  const rule = panelCss.match(/\n\.tool-group \{[^}]*\}/s)?.[0] ?? '';
  assert.match(rule, /border: 1px solid var\(--line\)/);
  assert.ok(panelCss.includes('.tool-group:not(:has(> .tool-group-body > *)) { display: none; }'));
  // A finished turn is drawn again from its record, so the next sync has
  // indexed nodes to replace rather than drawing the record under them.
  const finish = panelJs.slice(panelJs.indexOf('  const finish = () => {'));
  assert.match(finish.slice(0, finish.indexOf('\n  };\n')), /settle\(\);/);
});

test('the browser skill keeps what it downloads', () => {
  const skill = readFileSync(new URL('../../capabilities/browser-control/SKILL.md', import.meta.url), 'utf8');
  const flat = skill.replace(/\s+/g, ' ');
  // A file the user asked for belongs to the user, not to the command that
  // produced it.
  assert.match(flat, /Leave what you downloaded where it landed/);
  assert.match(flat, /do not delete it when you are done with it/);
  // Nor written somewhere temporary in order to be read once.
  assert.match(flat, /do not write it somewhere temporary/);
  // The working directory is the conversation's own folder, and it is meant to
  // accumulate: the next command can use what the last one left.
  assert.match(flat, /this conversation's own folder and it is meant to accumulate/);
  // And a file nobody can find is a file that was not kept.
  assert.match(flat, /Say where the file is and what it is called/);
});

test('Overview can be read as well as inspected', () => {
  assert.match(panelHtml, /id="sentView"/);
  // A div, not a pre: the rendered view puts headings, lists and tables in
  // there, and `pre` takes phrasing content.
  assert.match(panelHtml, /<div class="sent-text" id="sentText">/);
  assert.ok(!panelHtml.includes('<pre class="sent-text"'), 'the pre is gone');

  // Rendered first: the pane is opened to find out what the model is about to
  // be handed, and what it is handed is markdown.
  assert.match(panelJs, /let sentRendered = true;/);
  // Named for what it will do, like the Source control on a message.
  assert.match(panelJs, /button\.textContent = sentRendered \? 'Source' : 'Rendered';/);

  // A repaint, not a reload. The system half costs a round trip to the agent,
  // and drawing the same text a second way must not cost what a model change
  // costs - nor show a view of a request different from the one beside it.
  const listener = panelJs.slice(panelJs.indexOf("el('sentView')?.addEventListener"));
  const handler = listener.slice(0, listener.indexOf('});'));
  assert.match(handler, /sentRendered = !sentRendered;/);
  assert.match(handler, /paintSentBody\(\);/);
  assert.ok(!/refreshSentBody/.test(handler), 'switching views asks the agent for nothing');

  // Source stays exactly the bytes it has always shown, and the rendered view
  // is composed from the same parts rather than split back out of them: a
  // message quoting a `-- label --` rule would break into blocks nobody sent.
  assert.match(panelJs, /pane\.textContent = sentSource;/);
  assert.ok(!/sentSource\.split/.test(panelJs), 'the blocks are not re-parsed out of the source');

  // The parameters are fields on the request, not prose in it, so they stay
  // monospace in both views; everything else goes through the transcript's own
  // renderer.
  assert.match(panelJs, /body\.className = 'sent-raw';/);
  assert.match(panelJs, /renderMarkdown\(body, text\);/);
  assert.match(panelCss, /\.sent-text\.is-rendered \{[^}]*white-space: normal/s);
  // And nothing in the rendered view may widen a 345px panel.
  assert.match(panelCss, /\.sent-md :is\(pre, table\) \{[^}]*overflow-x: auto/s);
});

test('Setup opens the panel as a page, at an address it does not guess', () => {
  const setupHtml = readFileSync(new URL('../../extension/options/index.html', import.meta.url), 'utf8');
  const setupJs = readFileSync(new URL('../../extension/options/options.js', import.meta.url), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));

  assert.match(setupHtml, /id="open-panel"/);
  // The address itself is on screen, so it can be copied or bookmarked - and so
  // the button has something to fall back to if it ever cannot open a tab.
  assert.match(setupHtml, /id="panel-url"/);
  assert.match(setupJs, /el\('panel-url'\)\.textContent = panelUrl;/);

  // Asked for, never written down. The id in `chrome-extension://<id>/` belongs
  // to this install and changes with the extension's key, so a spelled-out
  // address points at nothing - or at whatever else now holds that id.
  assert.match(setupJs, /chrome\.runtime\.getURL\('sidepanel\/index\.html'\)/);
  assert.ok(
    !/chrome-extension:\/\/[a-p]{32}/.test(setupJs + setupHtml),
    'no extension id is hardcoded',
  );
  // And the path it asks for is the one the manifest serves the panel from.
  assert.equal(manifest.side_panel.default_path, 'sidepanel/index.html');

  // A tab already showing it is brought forward rather than joined by a second:
  // two copies are two live ports to the agent and two views of one
  // conversation, and the new one is the one you would then be typing into.
  assert.match(setupJs, /chrome\.tabs\.query\(\{ url: panelUrl \}\)/);
  assert.match(setupJs, /chrome\.tabs\.update\(open\.id, \{ active: true \}\)/);
  // Active in its own window is invisible from another one.
  assert.match(setupJs, /chrome\.windows\.update\(open\.windowId, \{ focused: true \}\)/);
  // `tabs` is what makes that query possible; without it the URL filter matches
  // nothing and every press opens another copy.
  assert.ok(manifest.permissions.includes('tabs'), 'the query has the permission it needs');
});

test('each round reasons in its own block, and the record keeps them all', () => {
  // One block per *turn* was the bug: created at the first `thinking` event,
  // appended to for every round after it, and folded shut the moment the first
  // answer began. Reasoning done before the second command therefore landed in
  // the first round's element - above the previous answer, usually collapsed -
  // and the command it produced arrived with nothing visible in front of it.
  const continueTurn = panelJs.match(/const continueTurn = \(\) => \{[\s\S]*?\n {2}\};/)?.[0];
  assert.ok(continueTurn, 'continueTurn is where a round ends');
  // Banked before it is dropped, or the turn's record would keep only whatever
  // the last round happened to think.
  assert.match(continueTurn, /thoughts\.push\(think\.body\.textContent\)/);
  assert.match(continueTurn, /think = null;/);
  // And the next round's block is drawn against the turn being written *now*,
  // which is what puts the reasoning beside the command it produced.
  assert.match(panelJs, /think \?\?= thinkingBlock\(target\(\)\.wrap\)/);

  // The record half, run rather than read. `keepThinking` is small and closes
  // over four things, so it can be lifted out and exercised - and what matters
  // about it is arithmetic no regex can check: it is called several times per
  // round, and a pass must be counted exactly once however often that happens.
  const source = panelJs.match(/const keepThinking = \(\) => \{[\s\S]*?\n {2}\};/)?.[0];
  assert.ok(source, 'keepThinking is liftable');
  const ctx = {
    thoughts: [],
    think: null,
    thinkingKept: '',
    KEPT_THINKING_CHARS: 4_000,
    condense: (text, max) => ({ text: text.slice(0, max), cut: Math.max(0, text.length - max) }),
  };
  // Wrapped in a block, because the same context object is reused across calls
  // and a bare `const` is already declared on the second one.
  const call = () => runInNewContext(`{ ${source}\nkeepThinking(); }`, ctx);

  ctx.think = { body: { textContent: 'why I am about to run the first command' } };
  call();
  assert.equal(ctx.thinkingKept, 'why I am about to run the first command');
  // Called again inside the same round - at the tool call, and again at the
  // save that follows it - and the pass is still there once.
  call();
  assert.equal(ctx.thinkingKept, 'why I am about to run the first command');

  // The round ends: `continueTurn` banks the block and starts a fresh one.
  ctx.thoughts.push(ctx.think.body.textContent);
  ctx.think = { body: { textContent: 'why I am about to run the second one' } };
  call();
  assert.equal(
    ctx.thinkingKept,
    'why I am about to run the first command\n\nwhy I am about to run the second one',
    'a reopened turn shows both rounds of working, and can tell them apart',
  );

  // A round that reasoned nothing contributes nothing - not a blank line.
  ctx.thoughts.push(ctx.think.body.textContent);
  ctx.think = null;
  call();
  assert.ok(!ctx.thinkingKept.endsWith('\n'));
});

test('switching conversations leaves a turn running rather than ending it', () => {
  // The picker was locked while a turn was in flight, and rightly: leaving
  // would have killed the turn, and the transcript it wrote into was whatever
  // was on screen. Both stopped being true, so the lock came off.
  assert.match(panelJs, /select\.disabled = false;/);
  assert.ok(!/select\.disabled = turnInFlight;/.test(panelJs), 'the old lock is gone');

  const open = panelJs.slice(panelJs.indexOf('async function openSession(id, {'));
  const body = open.slice(0, open.indexOf('\nfunction '));

  // Detach, not stop. The distinction is the whole feature: `port.disconnect()`
  // says this reader is leaving, and Stop asks the turn to end by name.
  assert.match(body, /leaveLiveTurn\(\);/);
  assert.ok(!/TURN_STOP/.test(body), 'opening another conversation never stops a turn');
  const leave = panelJs.slice(panelJs.indexOf('function leaveLiveTurn()'));
  const leaveBody = leave.slice(0, leave.indexOf('\n}'));
  assert.match(leaveBody, /port\.disconnect\(\);/);
  assert.ok(!/TURN_STOP/.test(leaveBody), 'leaving never stops a turn');

  // And pick the incoming conversation's turn back up, after the transcript is
  // drawn — its snapshot rebuilds the bubble, and doing that first would put
  // the reply above the question.
  assert.match(body, /await reattachLiveTurn\(\);/);
  assert.ok(body.indexOf('redrawTranscript(') < body.indexOf('reattachLiveTurn()'), 'history first');
  assert.match(panelJs, /const running = liveTurns\.get\(session\.id\);/);
  assert.match(panelJs, /if \(running\) runTurn\(\{ followId: running\.id \}\);/);

  // The map is panel memory, and panel memory is wrong in the one case that
  // matters: a turn whose socket was cut has had its mark deleted already. So
  // the agent is asked first, every time a conversation is opened.
  const re = panelJs.slice(panelJs.indexOf('async function reattachLiveTurn()'));
  const reBody = re.slice(0, re.indexOf('\n}'));
  // The call, not the name: `reattachLiveTurn` itself contains `attachLiveTurn`.
  assert.ok(reBody.indexOf('await refreshLiveTurns();') < reBody.indexOf('\n  attachLiveTurn();'),
    'asked, then attached');
});

test('New in the middle of a turn leaves the turn running and the composer open (D320)', () => {
  // Found live: New while a turn ran left the new conversation's box disabled
  // and the old turn drawing into it, until another conversation was opened.
  const from = panelJs.indexOf('function leaveLiveTurn()');
  const src = panelJs.slice(from, panelJs.indexOf('\n}\n', from) + 2);
  const state = { port: null, liveTurnId: 't-1', busy: [] };
  const leaveLiveTurn = new Function('state', 'setBusy', `
    let port = state.port; let liveTurnId = state.liveTurnId;
    ${src}
    return () => { leaveLiveTurn(); state.port = port; state.liveTurnId = liveTurnId; };
  `);
  // No turn on screen: nothing to leave, and the composer is not touched.
  leaveLiveTurn(state, (b) => state.busy.push(b))();
  assert.deepEqual(state.busy, []);
  // A turn on screen: the reader goes, the turn does not, the box opens.
  let cut = 0;
  state.port = { disconnect: () => { cut += 1; } };
  leaveLiveTurn(state, (b) => state.busy.push(b))();
  assert.equal(cut, 1);
  assert.equal(state.port, null);
  assert.equal(state.liveTurnId, null);
  assert.deepEqual(state.busy, [false]);

  const start = panelJs.slice(panelJs.indexOf('async function newSession()'));
  const body = start.slice(0, start.indexOf('\n}\n'));
  assert.ok(body.indexOf('leaveLiveTurn();') > 0, 'New leaves the turn');
  assert.ok(body.indexOf('leaveLiveTurn();') < body.indexOf('session = res.data;'), 'before the new conversation is put on screen');
  assert.ok(!/TURN_STOP/.test(body), 'and never stops it');
});

test('a dropped socket does not end a turn the agent is still running', () => {
  /*
   * Measured live: a turn at round 42 lost its socket, the panel declared it
   * cut and deleted its mark, and the agent was still running it half an hour
   * later with no subscriber. Every way back was closed — the conversation
   * drew the stored assistant message, which has no words yet, so it read as
   * "This turn ended before the reply was written."
   *
   * A disconnect is a reader leaving. Whether the turn is over is a question
   * only the agent can answer, so it is asked.
   */
  const cut = panelJs.slice(panelJs.indexOf('port.onDisconnect.addListener(async () => {'));
  const body = cut.slice(0, cut.indexOf('\n  });'));

  // Written down first, whichever way the answer goes.
  assert.ok(body.indexOf('recordTurn()') < body.indexOf('await refreshLiveTurns()'));
  assert.match(body, /if \(liveTurns\.get\(own\.session\?\.id\)\?\.working\)/);
  // Picked up again when this is the conversation on screen; the mark is left
  // for the swap back when it is not.
  assert.match(body, /if \(own\.session\?\.id === session\?\.id\) attachLiveTurn\(\);/);
  // And the note claiming the turn was cut is only for a turn that really is.
  assert.ok(body.indexOf('await refreshLiveTurns()') < body.indexOf('offerRetry('),
    'the note comes after the question, not instead of it');
});

test('a conversation that is working says so, and cannot be deleted', () => {
  // A turn running in a conversation you are not looking at is invisible
  // otherwise — the silent-stop shape one level up.
  // `working`, not merely present: the map also holds turns that have finished
  // and still need reconciling into the transcript, and those get no dot.
  // Asked through `pickerBusy` (D449), which also marks a conversation held
  // as an agent or compacting; its cases are in live-refresh.test.js.
  assert.match(panelJs, /if \(liveTurns\.get\(s\.id\)\?\.working === true\) return 'Running a turn';/);
  assert.match(panelJs, /\$\{busy \? '• ' : ''\}/);
  // Deleting it would leave the turn writing into a file that is not there.
  assert.match(panelJs, /del\.disabled = liveTurns\.get\(session\?\.id\)\?\.working === true \|\| sessionList\.length <= 1;/);
});

test('a live turn and the orphan-run catch-up never drive the same card', () => {
  // Both call `finishRunFrom`, which saves. The turn's own stream wins because
  // it is the one still receiving output; `resumeLiveRuns` is for commands left
  // behind by a turn that has already ended.
  const fn = panelJs.slice(panelJs.indexOf('async function resumeLiveRuns()'));
  assert.match(fn.slice(0, fn.indexOf('\n  const pending')), /if \(liveTurns\.get\(opened\)\?\.working\) return;/);
});

test('the turn mark is cleared when the turn ends, and kept when it is only detached', () => {
  // Two endings that must not be confused: one means the conversation stopped
  // working, the other means nobody is watching it work.
  const fin = panelJs.slice(panelJs.indexOf('const finish = () => {'));
  assert.match(fin.slice(0, fin.indexOf('\n  };')), /liveTurns\.delete\(own\.session\.id\)/);

  const open = panelJs.slice(panelJs.indexOf('async function openSession(id)'));
  const body = open.slice(0, open.indexOf('\nfunction '));
  assert.ok(!/liveTurns\.delete/.test(body), 'detaching keeps the mark');
});

test('a turn names the message it writes, so picking it up rewrites rather than appends', () => {
  /*
   * All three of these were found by running it, not by reading it.
   *
   * The panel writes the conversation to disk; the agent holds the turn. So a
   * turn picked up by a second panel had no way to say which line in the
   * transcript was its own — `recordTurn` minted a fresh id and appended,
   * leaving one reply as two assistant messages, the first empty.
   */
  assert.match(panelJs, /let messageId = newId\('m'\);/, 'minted before the turn starts');
  assert.match(panelJs, /^      id: messageId,$/m, 'and used, not re-minted, when recording');
  assert.match(panelJs, /if \(snap\.messageId\) \{/, 'a snapshot names it back');
  assert.match(panelJs, /const at = own\.messages\.findIndex\(\(m\) => m\.id === messageId\);/);

  // And it has to survive the wire. `chat()` names its body fields explicitly —
  // its own comment says why — so a field added to the payload and not to the
  // body is silently dropped, which is exactly what happened.
  const client = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(client, /body: JSON\.stringify\(\{[^}]*\bmessageId\b[^}]*\}\)/);
});

test('the snapshot text lands in one place, not two', () => {
  // `recordTurn` joins `[...segments, answer]`. Putting the snapshot into both
  // is how one reply was written down as "ATTACH-OK\n\nATTACH-OK".
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const snap = ask.slice(ask.indexOf("case 'snapshot'"), ask.indexOf("case 'text'"));
  assert.match(snap, /answer = snap\.text;/);
  assert.match(snap, /segments\.length = 0;/);
  assert.ok(!/segments\.push\(snap\.text\)/.test(snap), 'never both');
});

test('a turn that ended while nobody watched is reconciled into the transcript', () => {
  /*
   * The panel is what writes a conversation to disk, so a turn that finished
   * with no reader left its answer on the agent and an assistant message with
   * empty content in the session file — a shape D157 makes legal on disk,
   * which is what made it easy to miss.
   *
   * Attaching costs one frame for a finished turn: the snapshot, then close.
   */
  assert.match(panelJs, /turn\.state === 'running' \|\| turn\.state === 'paused'\s*\n\s*\|\| \(turn\.finishedAt && \(turn\.text \|\| turn\.runs\?\.length\)\)/);
  const ask = panelJs.slice(panelJs.indexOf('function runTurn('));
  const snap = ask.slice(ask.indexOf("case 'snapshot'"), ask.indexOf("case 'text'"));
  assert.match(snap, /recordTurn\(\);/, 'the snapshot is written down, not only drawn');

  // But only a *working* conversation gets a dot, or a finished one would be
  // marked as still going.
  assert.match(panelJs, /if \(liveTurns\.get\(s\.id\)\?\.working === true\) return 'Running a turn';/);
});

test('a reopened panel finds the turn it left running', () => {
  // `loadSessions` only opens a conversation when it is not already the current
  // one — so on a reopened panel, whose stored session *is* current, the attach
  // at the end of `openSession` never ran. The picker drew its dot the whole
  // time, which is what made it look like it had worked.
  assert.match(panelJs, /function attachLiveTurn\(\) \{/);
  assert.match(panelJs, /if \(port \|\| !session\?\.id\) return;/, 'and never attaches twice');
  const chat = panelJs.slice(panelJs.indexOf("if (view === 'chat') {"));
  const body = chat.slice(0, chat.indexOf('\n  }'));
  // Asked beside the list since D482, and waited on before the open.
  assert.ok(body.indexOf('refreshLiveTurns()') < body.indexOf('loadSessions('), 'asked before a session is opened');
  assert.ok(body.includes('await loadSessions({ listed: endBoot, beforeOpen: turns });'));
  // The providers asked beside the list, drawn after the conversation as before.
  assert.ok(body.indexOf('const providers = send(MSG.PROVIDERS);') < body.indexOf('await loadSessions('));
  assert.ok(body.indexOf('await loadProviders({ answer: providers });') > body.indexOf('await loadSessions('));
  assert.match(body, /attachLiveTurn\(\);/, 'and again after, for the already-current case');
});

test('Send says Loading… before the first conversation arrives, not the page\'s own on (D544)', () => {
  // Seen in a headless Chrome over a slow link: the transcript was covered,
  // but Send was on with no title until the conversation came.
  const chat = panelJs.slice(panelJs.indexOf("if (view === 'chat') {"));
  const body = chat.slice(0, chat.indexOf('\n  }'));
  assert.ok(body.indexOf('syncChatBar();') > 0 && body.indexOf('syncChatBar();') < body.indexOf('await loadSessions('), 'drawn before the list is asked for');
  // With no conversation yet, the refusal is Loading…: Send off, that its title.
  assert.match(panelJs, /if \(!session \|\| !providersRead\) return \{ prompt: 'Loading…', detail: '', loading: true \};/);
  assert.match(panelJs, /if \(refusal\.loading\) return refusal\.prompt;/);
});

test('the line above the composer counts the send and totals the conversation', () => {
  // It used to move once per reply: usage arrives on `done`, so until then the
  // line read `- / 32,768` however much had been typed. The number is most
  // useful before you commit to a turn, which is why it sits where it does.
  assert.match(panelJs, /async function countOutgoing\(\{ provider, model \}\)/);
  assert.match(panelJs, /send\(MSG\.CHAT_COUNT, \{ provider, text: parts\.join/);
  // Through `forWire`, like the request itself: a turn sends the prose *and*
  // the evidence folded into it, and counting the prose alone would report a
  // fraction of the real request.
  assert.match(panelJs, /for \(const m of forWire\(liveView\(\)\.tail\)\) parts\.push\(m\.content\);/);
  // Counted, never estimated. A provider with no tokenizer answers null and the
  // line is left saying what it said - a number invented here would be
  // indistinguishable on screen from one that was measured.
  assert.match(panelJs, /if \(!res\.ok \|\| !Number\.isFinite\(res\.data\?\.tokens\)\) return;/);
  // After the post, not before it: a turn that waited on a round trip to the
  // agent would be slower to start for a number that is decoration.
  const post = panelJs.indexOf("port.postMessage({\n    type: 'start',\n    payload:");
  assert.ok(post > 0 && panelJs.indexOf('countOutgoing({', post) > post, 'counted after the turn is posted');

  // The cumulative half, run rather than read - it is a sum over two shapes
  // and a regex cannot check arithmetic.
  const spendOf = panelJs.match(/function spendOf\(spend\) \{[\s\S]*?\n\}/)?.[0];
  const total = panelJs.match(/function conversationSpend\(list = messages\) \{[\s\S]*?\n\}/)?.[0];
  const moved = panelJs.match(/function movedTotals\(groups\) \{[\s\S]*?\n\}/)?.[0];
  const compacting = panelJs.match(/function compactionsSpend\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(spendOf && total && moved && compacting, 'all four are liftable');
  const ctx = {};
  const sum = (list, { own = false, compactions = [], session = null } = {}) => runInNewContext(
    `{ ${spendOf}\n${moved}\n${compacting}\n${total}\nresult = conversationSpend(${own ? '' : 'list'}); }`,
    Object.assign(ctx, { list, messages: list, compactions, session, result: null }),
  ) ?? ctx.result;
  // What moved to the `.jsonl` (D583) keeps counting, on the conversation's own total.
  const movedGroup = { id: 'k-1', covers: ['m-1'], moved: { count: 1, chat: 1, spend: { in: 40, out: 2, total: 42, replies: 1 } } };
  assert.equal(sum([{ spend: { in: 100, out: 20 } }], { own: true, compactions: [movedGroup] }), 162);
  // And its compactions' own calls (D620): a record's, and those that saved none.
  const compactedGroup = { id: 'k-2', covers: ['m-2'], spend: { in: 500, out: 5 } };
  assert.equal(sum([{ spend: { in: 100, out: 20 } }], { own: true, compactions: [movedGroup, compactedGroup], session: { compactSpend: { in: 30, out: 0 } } }), 162 + 505 + 30);

  // A hosted vendor reports both halves and the turn cost both.
  assert.equal(sum([{ spend: { in: 100, out: 20 } }]), 120);
  // A local runtime reports neither, and how far its sequence moved instead.
  assert.equal(sum([{ spend: { moved: 137 } }]), 137);
  // Mixed, because a conversation can change model half way down.
  assert.equal(sum([{ spend: { in: 100, out: 20 } }, { spend: { moved: 137 } }, { role: 'user' }]), 257);
  // Nothing counted is nothing shown. Zero would be a measurement, and the
  // caller draws the tail only when there is one.
  assert.equal(sum([{ role: 'user' }, { role: 'assistant' }]), 0);
  // And, after it, what the key turns cost (D540, turn-cost.test.js).
  assert.match(panelJs, /return `\$\{total \? ` \\u00b7 \$\{total\.toLocaleString\(\)\} spent` : ''\}\$\{cost \? ` \\u00b7 \$\{costLabel\(cost\)\}` : ''\}`;/);

  // Summed over the archive rather than over what a turn sends: compaction
  // takes lines off the wire and leaves them on disk, and a total that fell
  // when you compacted would be describing the window rather than the bill.
  assert.match(panelJs, /function conversationSpend\(list = messages\)/);

  // A field is written to disk, comes back from the route, and is not there -
  // the trap `rounds` fell into. Four places, and this is all four.
  assert.match(panelJs, /\.\.\.\(turnSpend \? \{ spend: turnSpend \} : \{\}\),/);         // composed
  assert.match(panelJs, /if \(event\.spend\) turnSpend = event\.spend;/);                 // received
  assert.match(panelJs, /\.\.\.\(m\.spend && typeof m\.spend === 'object' \? \{ spend: m\.spend \} : \{\}\),/); // reloaded
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /if \(m\.spend !== undefined\) \{/);                             // validated
});

test('a third rail marks the commands of the exchange you are reading', () => {
  const html = panelHtml;
  // Outside-in, widest scope to narrowest: the answers rail is about the whole
  // conversation and holds still, the commands rail is about the one exchange
  // in front of you and moves as you scroll. The moving one sits nearer the
  // text it moves with. Order is the markup's, not the RAILS array's.
  const tool = html.indexOf('id="toolRail"');
  const aida = html.indexOf('id="aidaRail"');
  const prompt = html.indexOf('id="promptRail"');
  const logEl = html.indexOf('id="log"');
  assert.ok(aida > 0 && aida < tool && tool < logEl, 'answers outside, commands against the log');
  assert.ok(logEl < prompt, 'and yours down the other edge');

  // Scoped to one exchange, which is the whole point. A column holding every
  // command in the conversation would be a thousand dots answering a question
  // nobody asked.
  assert.match(panelJs, /stops: \(\) => toolCardsIn\(exchangeInView\(\)\)/);

  // The boundary is the *user* turn, and it has to be: while a turn is running
  // each round appends its own assistant turn with the cards between them, and
  // a reopened conversation draws one turn with every card inside it. Anchored
  // on the assistant turn, the same scroll position would show a round live and
  // a whole answer on a reread.
  const groups = panelJs.match(/function exchanges\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(groups, 'exchanges is liftable');
  assert.match(groups, /node\.classList\.contains\('turn'\) && node\.classList\.contains\('user'\)/);

  // The working first, the command second. A command answers "what ran"; the
  // reasoning answers "why", which is what you are scrolling a long run to
  // settle - and the card under the dot already shows the command verbatim, so
  // a balloon repeating it says nothing the destination does not.
  assert.match(panelJs, /label: \(node\) => reasoningFor\(node\)\?\.trim\(\)/);
  assert.match(panelJs, /\|\| node\.querySelector\('\.tool-cmd'\)\?\.textContent/);

  // And the walk stops at another command's card, or a round with no working of
  // its own would borrow the previous round's and label the dot with a reason
  // for something else.
  const reasoning = panelJs.match(/function reasoningFor\(card\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(reasoning, 'reasoningFor is liftable');
  assert.match(reasoning, /n\.matches\?\.\('\.tool, \.tool-collapsed'\) \|\| n\.classList\?\.contains\('user'\)\) break;/);
  assert.match(reasoning, /card\.previousElementSibling/);
  // A merged block is nobody's in particular. On a reread the whole reply is
  // one turn with one `thinking` string above every card, so handing it to each
  // dot would put the same paragraph on all of them - a column of identical
  // labels, strictly worse than the commands it replaced. A shared block names
  // a dot only where the turn ran a single command.
  assert.match(reasoning, /if \(owner\.querySelectorAll\('\.tool, \.tool-collapsed'\)\.length > 1\) return null;/);
  assert.match(reasoning, /owner\.querySelector\('\.thinking div'\)/);

  // Both placements of a card, because both happen.
  const cards = panelJs.match(/function toolCardsIn\(group\) \{[\s\S]*?\n\}/)?.[0];
  assert.match(cards, /node\.matches\?\.\('\.tool, \.tool-collapsed'\)/);
  assert.match(cards, /node\.querySelectorAll\('\.tool, \.tool-collapsed'\)/);

  // Overlap, not "starts inside the view" - a long run whose top has scrolled
  // past the edge is still the thing you are reading.
  assert.match(panelJs, /overlap \+= Math\.max\(0, Math\.min\(box\.bottom, view\.bottom\) - Math\.max\(box\.top, view\.top\)\);/);

  // Redrawn on a frame, and only when the subject actually changed. Every
  // scroll event would drop the balloon under the pointer and the mark showing
  // where you are - which is the one thing scrolling a long run is for.
  assert.match(panelJs, /if \(head === toolAnchor\) return;/);
  assert.match(panelJs, /requestAnimationFrame\(\(\) => \{\n {4}toolSyncQueued = false;/);
  assert.match(panelJs, /syncToolRail\(\);\n {2}paintRails\(\);/);

  // The one place the rails stop looking alike. Position said which was which
  // while there were two; with two on the left it no longer can.
  assert.match(panelCss, /\.tool-rail \.prompt-dot \{ border-radius: 1\.5px; \}/);
  // And the column stays when the exchange has no commands, because a column
  // that came and went would re-wrap every line in the transcript to do it.
  assert.match(panelCss, /\.tool-rail:empty \{ display: block; \}/);
});

test('the last thing in a turn is the answer, not a control about the working', () => {
  // The collapse offer was appended to the log, which put it below the reply -
  // so a turn that ran two commands ended with a control about the working
  // rather than with the finding, and the last thing in the transcript was not
  // the thing you asked for.
  assert.ok(
    !panelJs.includes('log.append(collapseTurnControl(stored'),
    'the offer is no longer appended past the answer',
  );
  // In the box when there is one, which there is whenever runs were stored.
  assert.ok(panelJs.includes("if (first.wrap.querySelector(':scope > .tool-group')) setGroupSummarize(first.wrap, control);"));
  assert.match(panelJs, /else if \(t\.wrap\.isConnected\) t\.wrap\.before\(control\);/);
  // A turn that ran commands and said nothing has its empty bubble removed, so
  // there is no answer for the control to sit above and the log's end is right.
  assert.match(panelJs, /else log\.append\(control\);/);
  // A reread puts it in the box as well; this is the live path agreeing with
  // the replayed one rather than a second rule.
  assert.match(panelJs, /setGroupSummarize\(t\.wrap, collapseTurnControl\(whole, \{/);
});

test('the compact button stays pressable while it is the stop', () => {
  // The bar is redrawn at every turn boundary, and it used to decide the
  // button's state from `turnInFlight || empty` alone. With the deadline gone,
  // a redraw landing mid-compaction would disable the only way out of one.
  const from = panelJs.indexOf('function syncChatBar(');
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  assert.match(
    body,
    /compact\.disabled = mine \|\| locked \? false : \(turnInFlight \|\| empty \|\| Boolean\(refused\)\)/,
    'a compaction of this conversation keeps the button pressable, because it is the stop (D237)',
  );
  assert.match(body, /const mine = ownCompaction\(\);/, 'this conversation\'s, not the panel\'s (D256)');
});

test('one click means compact or stop, decided by what is running', () => {
  const from = panelJs.indexOf("el('chatCompact')?.addEventListener('click'");
  // To the closing line, not to the first `});` — one of the calls inside
  // the handler now ends in exactly that, and slicing there cut the body in
  // half while the assertions below went on passing.
  const handler = panelJs.slice(from, panelJs.indexOf('\n});', from));
  assert.match(handler, /if \(ownCompaction\(\)\) return stopCompacting\(\)/, 'a running compaction is stopped');
  // And one running on another device is stopped from here too, named by the
  // conversation it is holding, which is the only name this panel has for it
  // (D237).
  assert.match(handler, /if \(conversationLocked\(\)\) return stopCompacting\(\{ sessionId: session\?\.id \}\)/);
  assert.match(handler, /compactChat\(\)/, 'and otherwise one is started');

  // The id is what makes a stop end *this* compaction rather than whichever is
  // running, so it has to be generated at the start and sent with the request.
  const compactFrom = panelJs.indexOf('async function compactChat(');
  const compactBody = panelJs.slice(compactFrom, panelJs.indexOf('\n}\n', compactFrom));
  assert.match(compactBody, /const id = newId\('c'\)/);
  assert.match(compactBody, /compactingHere\.set\(sessionId, id\)/);
  assert.match(compactBody, /askCompaction\(\{ sessionId, id, provider, model: selectedModel \?\? undefined \}\)/, 'the request carries it');
  assert.match(panelJs, /send\(MSG\.SESSION_COMPACT, \{ id: sessionId, compactId: id, provider, \.\.\.\(model \? \{ model \} : \{\}\) \}\)/, 'as the compaction\'s name (D489)');
  assert.match(compactBody, /compactingHere\.delete\(sessionId\)/, 'and it is cleared however the request ends');
});

test('a stopped compaction is not reported back as a failure', () => {
  // The person watching pressed Stop. Telling them "Could not compact" reports
  // their own decision to them as an error.
  const from = panelJs.indexOf('async function compactChat(');
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  // Structural, not positional: the phrase "Could not compact" also appears in
  // the comment explaining the guard, so "which comes first" answers a question
  // about the prose rather than about the code.
  assert.match(
    body,
    /if \(res\.error !== 'compact_stopped'[\s\S]{0,200}?notice\(res\.error !== 'agent_unreachable' \? `Could not compact/,
    'the notice is inside the guard, not beside it',
  );
});

test('the balloon is on the row because the group it points at clips', () => {
  // `.model-pick` draws the border for the select pair, which needs
  // `overflow: hidden` for the corners — and that clips an absolutely
  // positioned pseudo-element out of existence. A balloon set on the select
  // would be set correctly and never drawn, which is the failure with no
  // symptom. The row is the nearest ancestor that does not clip.
  const group = panelCss.match(/\.model-pick \{[^}]*\}/s)?.[0] ?? '';
  assert.match(group, /overflow: hidden/, 'the group still clips, so the row is still the host');
  assert.match(panelHtml, /<div class="chat-model" id="chatModelRow">/, 'the row is addressable');
  assert.ok(
    panelJs.includes("pinModelPrompt(el('chatModelRow')"),
    'the panel pins it to the row it just gave an id to',
  );
  // balloon.css makes every host `cursor: pointer`; this row is not clickable.
  assert.match(panelCss, /\.chat-model\[data-balloon-pos\] \{ cursor: default; \}/);
});

test('a reply is captioned with the provider and the rung, not the model alone', () => {
  // The model id does not say who answered: `claude-opus-5` arrives through
  // the Claude subscription and through an API key, a Luna through Codex and
  // through OpenRouter, and those differ in quota, cost and credential
  // ([D189](../../SUMMARIZE.md#d189)).
  assert.match(panelJs, /provider\.className = 'who-provider';/);
  assert.match(panelJs, /effort\.className = 'who-effort';/);
  // Read left to right: who, through what, on what, at what rung, how much
  // work, when. The clock keeps the far edge.
  assert.match(panelJs, /who\.append\(label, provider, model, effort, rounds, when\);/);

  // One function sets all three, at every moment a turn learns them — the
  // start event, a snapshot after reattaching, a new bubble at a round
  // boundary, and a conversation reopened from disk. They were separate lines
  // setting one element, and the fourth was added by forgetting to.
  for (const site of [
    /stampWho\(first, \{ provider: turnProvider, model: turnModel, effort: turnEffort \}\)/,
    /stampWho\(target\(\), \{ provider: turnProvider, model: turnModel, effort: turnEffort \}\)/,
    /stampWho\(live, \{ provider: turnProvider, model: turnModel, effort: turnEffort \}\)/,
    /stampWho\(t, m\);/,
  ]) assert.match(panelJs, site);

  // And it is written down, or a reopened conversation knows less than the one
  // that was on screen a moment ago.
  const push = assistantPush(panelJs);
  assert.match(push, /provider: turnProvider/);
  assert.match(push, /effort: turnEffort/);

  // Never onto the wire, for the reason every other panel field stays off it:
  // an adapter has no use for it, and a strict vendor rejects what it does not
  // expect.
  assert.match(panelJs, /messages: forWire\(liveView\(\)\.tail\)/);
  const sessions = readFileSync(new URL('../src/routes/sessions.js', import.meta.url), 'utf8');
  assert.match(sessions, /message \$\{field\} must be a string/);

  // The provider joins the model with a slash rather than sitting a gap away:
  // `codex/gpt-6-astra` reads as one fact, two spans with 6px between them
  // read as two. The rung is set apart, because it is a setting and not part
  // of the name.
  const prov = panelCss.match(/\.who \.who-provider \{[^}]*\}/s)?.[0] ?? '';
  assert.match(prov, /flex: none/, 'the provider is a word; the model id is what ellipsises');
  assert.match(panelCss, /\.who \.who-provider:not\(:empty\)::after \{\s*content: '\/';/);
  assert.match(panelCss, /\.who \.who-effort:not\(:empty\)::before \{\s*content: '· ';/);
  // Both hidden when there is nothing to say, so a line from before any of
  // this was recorded reads exactly as it did.
  assert.match(panelCss, /\.who \.who-provider:not\(:empty\)/);
});

test('a summary says what wrote it as fully as a reply does', () => {
  // The compaction record has carried both since it was first written, and the
  // caption showed `model || provider` — which made a summary the one thing in
  // the transcript that said less than it knew.
  // The provider by the name it is shown as (D377), then the model.
  assert.match(panelJs, /\[group\.provider \? providerShown\(group\.provider\) : null, group\.model\]\.filter\(Boolean\)\.join\('\/'\)/);
});

test('the working line says which figure is the phase and which is the turn', () => {
  // Two durations side by side, and nothing said which was which: the line
  // read `12s · turn 1m 3s`, so the second figure looked like a caption for
  // the first rather than a second measurement (D238).
  const from = panelJs.indexOf('function workingRow(');
  const body = panelJs.slice(from, panelJs.indexOf('\n}\n', from));
  assert.match(body, /` · this turn \$\{duration\(total\)\}`/);
  assert.doesNotMatch(body, /` · turn \$\{/, 'the bare word is gone');

  // The phase figure first, and the whole turn only once it says something
  // the phase does not — a turn one second old would otherwise print the same
  // number twice.
  assert.match(body, /clock\.textContent = `\$\{elapsed\(inPhase\)\}\$\{whole\}`/);
  assert.match(body, /total - inPhase >= 1_000 \?/);
});

test('reasoning is open, everywhere, and nothing folds it back', () => {
  // It opened while it was written and folded at the first word of the reply,
  // at every round boundary, and on a conversation read back from disk — so
  // the one thing that says what the model is doing was taken away at exactly
  // the point it became checkable against the answer (D239).
  // Made in one place, wherever it is put: above a bubble or in the box.
  const block = panelJs.slice(panelJs.indexOf('function thinkingDetails('));
  assert.match(block.slice(0, block.indexOf('\n}\n')), /details\.open = true;/);
  assert.match(panelJs, /function thinkingBlock\(wrap\) \{\n {2}const think = thinkingDetails\(\);/);

  // Not one fold left against a thinking block, on any of the three roads.
  assert.doesNotMatch(panelJs, /think\??\.details\.open = false/);
  assert.doesNotMatch(panelJs, /think\.details\.open = false/);

  // The round boundary still retires the block and banks what it said; only
  // the fold went.
  const continueTurn = panelJs.match(/const continueTurn = \(\) => \{[\s\S]*?\n {2}\};/)?.[0];
  assert.match(continueTurn, /thoughts\.push\(think\.body\.textContent\)/);
  assert.match(continueTurn, /think\.summary\.textContent = 'Thinking';/);
  assert.match(continueTurn, /think = null;/);

  // And the end of a block is marked by its label now, because the fold used
  // to be the mark. `text` arrives once per chunk, so a mark that did not
  // survive would bank the same pass on every one of them.
  const text = panelJs.slice(panelJs.indexOf("case 'text': {"));
  const body = text.slice(0, text.indexOf("case 'done'"));
  assert.match(body, /if \(think && think\.summary\.textContent === 'Thinking…'\) \{\n\s+think\.summary\.textContent = 'Thinking';\n\s+keepThinking\(\);/);

  // Nothing remembers a fold: no store, no per-message bookkeeping, nothing
  // that can disagree with what is on screen.
  assert.doesNotMatch(panelJs, /foldedThinking|thinkingFolded/);
});


test('the transcript is drawn in the order it was said, however it arrived (D242)', () => {
  // Run rather than read. The interesting part is arithmetic over a list, and
  // both functions are small and close over nothing, so they lift cleanly.
  const order = panelJs.match(/function inTimeOrder\(list\) \{[\s\S]*?\n\}/)?.[0];
  const merge = panelJs.match(/function mergeById\(theirs = \[\], mine = \[\]\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(order, 'inTimeOrder is liftable');
  assert.ok(merge, 'mergeById is liftable');
  const run = (expr, extra = {}) => runInNewContext(`${order}\n${merge}\n${expr}`, { ...extra });

  // A line said before the one above it goes back where it belongs.
  assert.equal(
    run(`inTimeOrder([{id:'a',at:100},{id:'c',at:300},{id:'b',at:200}]).map((m) => m.id).join(' ')`),
    'a b c',
  );

  // The same array back when nothing is out of order, because every draw runs
  // this and a fresh array would call every line different.
  assert.equal(run(`(() => { const l = [{id:'a',at:1},{id:'b',at:2}]; return inTimeOrder(l) === l; })()`), true);

  // A line with no time reads as "the same moment as the line above": an old
  // conversation is untouched and nothing floats to the top.
  assert.equal(
    run(`inTimeOrder([{id:'a',at:100},{id:'note'},{id:'c',at:300},{id:'b',at:200}]).map((m) => m.id).join(' ')`),
    'a note b c',
  );

  // Stable, so a question and the reply it drew stay that way in one
  // millisecond.
  assert.equal(
    run(`inTimeOrder([{id:'q',at:5},{id:'reply',at:5},{id:'older',at:4}]).map((m) => m.id).join(' ')`),
    'older q reply',
  );

  // The merge is the reason this is needed at all: a line only this panel has
  // goes on the end, which is wrong when it was typed while the other device
  // was mid-reply. Sorted on the way out.
  assert.equal(
    run(`mergeById([{id:'theirs',at:300}], [{id:'mine',at:200}]).map((m) => m.id).join(' ')`),
    'mine theirs',
  );
  // And the merge still does its own job: a line both have is taken from this
  // panel, which is the copy that changed.
  assert.equal(
    run(`mergeById([{id:'x',at:1,content:'stale'}], [{id:'x',at:1,content:'mine'}])[0].content`),
    'mine',
  );

  // Both roads into the drawn list go through it: a conversation read from the
  // agent, and a merge after a refused save.
  assert.match(panelJs, /for \(const m of inTimeOrder\(session\.messages \?\? \[\]\)\)/);
  assert.match(panelJs, /return inTimeOrder\(\[\n/);
});

test('another device starting or deleting a conversation re-reads the list (D258)', () => {
  // The frame carries no list, so the list is read again — through
  // `loadSessions`, which keeps the conversation that is open unless it is
  // the one deleted.
  assert.match(panelJs, /if \(event\?\.type === 'sessions_changed'\) \{[\s\S]{0,400}?loadSessions\(\);\s*refreshManageSoon\(\);\s*return;/);
  const at = panelJs.indexOf('async function loadSessions(');
  const body = panelJs.slice(at, panelJs.indexOf('\n}\n', at));
  assert.match(body, /const wanted = \[prefer, session\?\.id, EMBED_START, stored\]\.find\(\(id\) => id && sessionList\.some\(\(s\) => s\.id === id\)\)/,
    'the open conversation is kept while it is still in the list');
});

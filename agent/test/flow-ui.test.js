import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panelHtml = readFileSync(new URL('../../extension/sidepanel/index.html', import.meta.url), 'utf8');
const panelJs = readFileSync(new URL('../../extension/sidepanel/panel.js', import.meta.url), 'utf8');
const bridgeJs = readFileSync(new URL('../../extension/lib/bridge.js', import.meta.url), 'utf8');
const webchatJs = readFileSync(new URL('../../extension/lib/webchat.js', import.meta.url), 'utf8');
const uiCss = readFileSync(new URL('../../extension/ui.css', import.meta.url), 'utf8');
const panelCss = readFileSync(new URL('../../extension/sidepanel/panel.css', import.meta.url), 'utf8');

test('the side panel offers Flow and Chat side by side', () => {
  // This used to assert Chat had been *replaced* by Flow. It had not been:
  // `chatPanel`, the composer, the provider picker and `setView('chat')` all
  // survived — only the tab button was removed, which left a complete feature
  // with no door. Chat is a tab again, and now has a local provider behind it.
  assert.match(panelHtml, /id="flowBtn"[^>]*>Flow</);
  assert.match(panelHtml, /id="chatBtn"[^>]*>Chat</);
  // Reachable, not merely present: without these the button renders and the
  // underline never moves, which is the state this test failed to catch.
  assert.match(panelJs, /el\('chatBtn'\)\?\.addEventListener\('click', \(\) => setView\('chat'\)\)/);
  assert.match(panelJs, /\['chatBtn', 'chat'\]/);
  for (const id of [
    'flowStart',
    'flowPause',
    'flowResume',
    'flowStop',
    'flowMode',
    'flowVisiblePowerShell',
    'flowScriptDirectory',
    'flowCurrentScript',
    'flowResultScript',
    'flowOutput',
  ]) {
    assert.match(panelHtml, new RegExp(`id="${id}"`));
  }
});

test('the Flow cards fold instead of vanishing, and the poll leaves them folded', () => {
  // Each card is a <details>, so an empty one keeps its place in the layout
  // rather than removing itself and shifting the controls above it.
  for (const id of ['flowCurrent', 'flowOutputCard', 'flowHistoryCard']) {
    assert.match(panelHtml, new RegExp(`<details[^>]*id="${id}"[^>]*open>`));
    assert.match(panelJs, new RegExp(`el\\('${id}'\\)\\.classList\\.toggle\\('active'`));
  }

  // Visibility is no longer the signal, so the old hiding must be gone.
  assert.doesNotMatch(panelJs, /(current|outputCard)\.hidden =/);

  // Reasserting `open` on the 1s status poll would spring a card the user just
  // collapsed — the bug that made these cards <details> to begin with. The poll
  // path may never write it.
  const render = panelJs.slice(panelJs.indexOf('function renderFlow('));
  assert.doesNotMatch(render.slice(0, render.indexOf('\nfunction ')), /\.open = /);

  // Exactly one writer *for this card*, reached from button clicks only. Start
  // and Resume hand the settings to the run; Pause and Stop give them back.
  // Between clicks the fold belongs to the user.
  //
  /*
   * Scoped to the policy card itself, which is the only thing this is about.
   *
   * It has been narrowed twice now, and both times for the same reason: it was
   * counting a *spelling* rather than a fact. First it counted every `.open =`
   * in the file and the transcript's thinking block tripped it. Then it counted
   * every `card.open =` and the tool cards tripped it, which fold themselves
   * when their command exits and have nothing to do with Flow.
   *
   * So the question is asked the way it is meant: `flowPolicyCard` is reached
   * in exactly one place, and that place is the one writer of its fold.
   */
  const reaches = (panelJs.match(/el\('flowPolicyCard'\)/g) ?? []).length;
  assert.equal(reaches, 1, 'only one function reaches the policy card at all');
  const setter = panelJs.slice(panelJs.indexOf('function setPolicyOpen('));
  const setterBody = setter.slice(0, setter.indexOf('\n}\n'));
  assert.match(setterBody, /el\('flowPolicyCard'\)/, 'and that function is this one');
  assert.equal((setterBody.match(/\bcard\.open = /g) ?? []).length, 1, 'which writes the fold once');
  assert.match(panelJs, /function setPolicyOpen\(/);
  assert.match(panelJs, /setPolicyOpen\(false\);\s+renderFlow\(run\)/, 'Start collapses');
  assert.match(panelJs, /setPolicyOpen\(action !== 'resume'\)/, 'Resume collapses, pause\/stop open');
});

test('a tooltip is attached only to text that is actually cut off', () => {
  // Unconditionally is worse than not at all. A bubble repeating text already
  // fully on screen is noise, and each one is an absolutely-positioned ::after
  // that still counts toward the panel's scrollWidth — which is what gave it a
  // horizontal scrollbar once already.
  assert.match(panelJs, /function setTooltip\(/);
  assert.match(panelJs, /scrollWidth > node\.clientWidth/, 'measured, not guessed from length');
  assert.match(panelJs, /removeAttribute\('aria-label'\)/, 'and removed again when it fits');

  // The two model-authored strings that routinely outgrow their row.
  assert.match(panelJs, /setTooltip\(\s*el\('flowCallId'\)\.closest\('summary'\)/);
  assert.match(panelJs, /setTooltip\(el\('flowHeadText'\)/);

  // The value column is pushed to the caret by an auto margin and capped, so a
  // long id keeps its own column instead of growing back to meet the label and
  // reading as part of it. Truncation stays at the tail — the id is read from
  // its start.
  assert.match(panelCss, /summary > span \{[^}]*margin-left: auto/s);
  assert.match(panelCss, /summary > span \{[^}]*max-width: 60%/s);
  assert.match(panelCss, /summary > span \{[^}]*text-overflow: ellipsis/s);

  // The value must be free to shrink, or it pushes the disclosure arrow out
  // instead of ellipsising; the label must not, or a long id wraps it.
  assert.match(panelCss, /summary > span \{[^}]*min-width: 0/s);
  assert.match(panelCss, /summary strong \{ flex: none/);

  // The tooltip cannot sit on the element it describes: ellipsising needs
  // `overflow: hidden`, which clips the very pseudo-element balloon.css draws
  // the bubble as. Hence a separate host.
  assert.match(panelJs, /closest\('summary'\)/);
  assert.match(panelHtml, /id="flowHeadText"/);

  // And the summary must own neither pseudo-element, or `content` wins over
  // balloon's and the bubble renders as a small box holding the caret. This is
  // invisible in the DOM — the attributes are all correct — so it needs pinning
  // here rather than being left to be rediscovered.
  assert.doesNotMatch(panelCss, /\.flow-card > summary::(after|before)\s*\{/);
  assert.match(panelCss, /\.flow-caret::before \{ content/);
  assert.match(panelHtml, /class="flow-caret"/);
});

test('the state pill says how long it has said it', () => {
  // Flow has no turn timeout by design — waiting an hour for the user to answer
  // the model is correct behaviour — so the panel cannot express "stuck" as a
  // state. It expresses it as a number instead, and leaves the judgement to the
  // person reading it.
  assert.match(panelHtml, /id="flowElapsed"/);
  assert.match(panelJs, /function shortDuration\(/);
  assert.match(panelJs, /Date\.now\(\) - run\.stateSince/);

  // Under the pill, not inside it. Inside was the obvious place — the two read
  // as one fact — but measured at the real 345px it widened the pill enough to
  // push the title into it, and the title was already overlapping in the
  // longest state. The row it lives on now has nothing else competing for the
  // space, and the pill's width no longer depends on how long a run has been
  // going.
  assert.match(panelHtml, /<div class="flow-sub">[\s\S]*id="flowElapsed"/);
  assert.match(panelCss, /\.flow-head > div \{[^}]*overflow: hidden/,
    'the head must clip its title rather than paint it under the pill');

  // Nothing to freeze at the end of a run: a stopped number reads as a running
  // one.
  assert.match(panelJs, /elapsed\.hidden = !live/);
});

test('every balloon position used is one that actually exists', () => {
  // balloon.css 1.2.0 ships only up/down/left/right. A compound value like
  // `down-left` half-works: it matches the `^="down"` prefix rules, so a bubble
  // appears with an arrow and looks plausible, while missing the exact-match
  // rules that place it and settle it on hover. Nothing errors and nothing in
  // the DOM says the value was never supported.
  const balloon = readFileSync(new URL('../../extension/vendor/balloon.min.css', import.meta.url), 'utf8');
  const builtIn = new Set([...balloon.matchAll(/data-balloon-pos\s*=\s*"([^"]+)"/g)].map((m) => m[1]));
  const added = new Set([...uiCss.matchAll(/data-balloon-pos="([^"]+)"/g)].map((m) => m[1]));

  const used = new Set([
    ...[...panelHtml.matchAll(/data-balloon-pos="([^"]+)"/g)].map((m) => m[1]),
    ...[...panelJs.matchAll(/data-balloon-pos',\s*'([^']+)'/g)].map((m) => m[1]),
    ...[...panelJs.matchAll(/position = '([^']+)'/g)].map((m) => m[1]),
    // `describeControl(node, text, 'pos')` (D391), the last argument of a call.
    ...[...panelJs.matchAll(/describeControl\(.*, '((?:up|down|left|right)[a-z-]*)'\)/g)].map((m) => m[1]),
  ]);

  assert.ok(used.size > 0, 'the panel should use some tooltips');
  for (const pos of used) {
    assert.ok(
      builtIn.has(pos) || added.has(pos),
      `data-balloon-pos="${pos}" is defined neither by balloon.css nor by ui.css`,
    );
    // A compound one needs all of its rules, not a mention: the bubble and the
    // arrow anchored, and both settled on hover.
    if (!builtIn.has(pos)) {
      for (const part of ['::after', '::before', ':hover::after', ':hover::before']) {
        assert.ok(uiCss.includes(`[aria-label][data-balloon-pos="${pos}"]${part}`), `ui.css has no ${part} rule for "${pos}"`);
      }
    }
  }
});

test('ANSI output is rendered as nodes, never as markup', () => {
  // This is command output: model-authored, run against the local machine, and
  // echoing whatever a file or a web page happened to contain. Parsing it as
  // markup inside the extension's own origin is the one thing that must not
  // happen, so the renderer builds nodes and the whole panel stays free of
  // innerHTML — which makes it impossible rather than merely unlikely.
  const renderer = panelJs.slice(panelJs.indexOf('function renderAnsi('));
  const body = renderer.slice(0, renderer.indexOf('\nfunction '));

  assert.ok(body.length > 0, 'renderAnsi must exist');
  assert.match(panelJs, /renderAnsi\(el\('flowOutput'\)/, 'the output card uses it');
  assert.match(body, /createElement\('span'\)/);
  assert.match(body, /textContent = clean/);
  // Scoped to the renderer: elsewhere the panel assigns innerHTML only string
  // literals ('', 'Loading tabs…'), which carry nothing. Here the input is
  // command output, so the rule is absolute.
  assert.doesNotMatch(body, /innerHTML/);

  // Colour comes from themed variables, so it stays legible on both schemes —
  // a terminal palette assumes a black background.
  assert.match(panelJs, /var\(--ansi-/);
  assert.match(uiCss, /--ansi-red:/);
  assert.match(uiCss, /prefers-color-scheme: dark[\s\S]*--ansi-red:/);
});

test('no polled list scrolls itself on every render', () => {
  // Both histories are rebuilt by a status poll — Flow's every second, the
  // relay's every two. An unconditional scroll-to-bottom there is not a style
  // choice, it makes the list unreadable: you scroll up and are returned to the
  // end before you can finish a line. Every auto-scroll must be behind a guard.
  // One jump is exempt, and by name: `readerSent`, the move to the end when
  // you press Send. It is on no render path, and it is held there — called
  // from `ask()` alone — so the exemption cannot spread to a poll.
  const sent = panelJs.indexOf('function readerSent(');
  const sentBody = panelJs.slice(sent, panelJs.indexOf('\n}\n', sent));
  assert.match(sentBody, /^\s*log\.scrollTop = log\.scrollHeight;$/m);
  assert.equal([...panelJs.matchAll(/readerSent\(\);/g)].length, 1, 'send is the only caller');
  // And `holdLogPlace`, the transcript zoom's: it keeps the reader's place
  // across a zoom, from the zoom buttons and the wheel, never from a render
  // (D269, D305 — there is no drag to pan any more).
  const panAt = panelJs.indexOf('function holdLogPlace(');
  const panBody = panelJs.slice(panAt, panelJs.indexOf('\n}\n', panAt));
  assert.equal([...panelJs.matchAll(/(?<!function )holdLogPlace\(/g)].length, 1, 'the zoom is the only caller');
  assert.match(panelJs.slice(panelJs.indexOf('function setLogZoom(')).slice(0, 1200), /holdLogPlace\(/);
  // And `holdQueuePlace` (D475): the queue's rows, rebuilt on every update,
  // put back the same distance from their foot — the reader's place, kept.
  const queueAt = panelJs.indexOf('function holdQueuePlace(');
  const queueBody = panelJs.slice(queueAt, panelJs.indexOf('\n}\n', queueAt));
  assert.equal([...panelJs.matchAll(/(?<!function )holdQueuePlace\(/g)].length, 1, 'the queue list is the only caller');
  assert.match(queueBody, /rows\.scrollHeight \?\? 0\) - \(rows\.clientHeight \?\? 0\) - fromFoot/, 'back to where the reader was, from the foot');
  // And `recallPrompt` (D627): the message box, to its caret, on Up or Down.
  const recallAt = panelJs.indexOf('function recallPrompt(');
  const recallBody = panelJs.slice(recallAt, panelJs.indexOf('\n}\n', recallAt));
  assert.equal([...panelJs.matchAll(/(?<!function )recallPrompt\(/g)].length, 1, 'the key press is the only caller');
  const scrolls = [...panelJs.replace(sentBody, '').replace(panBody, '').replace(queueBody, '').replace(recallBody, '').matchAll(/^.*scrollTop = .*$/gm)].map((m) => m[0].trim());
  assert.ok(scrolls.length >= 3, 'expected the chat log and both histories');
  for (const line of scrolls) {
    // `readerIsAway()` is the third: a command still printing goes to the end
    // of its own output unless the reader has touched the transcript in the
    // last ten seconds. It is the same rule — the condition is on the line —
    // and not the same test as `nearBottom`, which asks about position and
    // cannot answer for content it has already been given.
    assert.match(line, /^if \((grew|nearBottom|readerIsAway\(\))\)/,
      `an unguarded auto-scroll would fight the poll: ${line}`);
  }
});

test('every error the panel shows can be dismissed', () => {
  // An error with no way to clear it becomes furniture: it sits under a row
  // that has since worked, and the reader learns to look past that whole area.
  // So no error text may be written straight into an element — it goes through
  // `showError`, which appends the control.
  const bypass = [...panelJs.matchAll(/^\s*.*textContent\s*=\s*[`'"](Could not|Cannot|[^`'"]*[Ff]ailed:)[^\n]*$/gm)]
    .map((m) => m[0].trim());
  assert.deepEqual(bypass, [], 'these write an error without a dismiss control');

  // And the control is a real button, not a styled span: it is reached by
  // keyboard or it is not reached by everyone.
  assert.match(panelJs, /close\.type = 'button';[\s\S]{0,200}className = 'error-dismiss'/);
  assert.match(panelCss, /\.error-dismiss\s*\{/);

  // A polled error needs sticky dismissal or the × is undone by the next poll,
  // which makes the control look broken. Flow, relay and the weights rows are
  // all re-rendered from state, so each has to pass a key.
  for (const keyed of [/key: `flow:/, /key: `flow-status:/, /key: `relay:/, /key: `load:/, /key: `weights:/]) {
    assert.match(panelJs, keyed, `a re-derived error must dismiss stickily: ${keyed}`);
  }
});

test('Flow UI calls the agent and the extension exposes the bind method', () => {
  assert.match(panelJs, /MSG\.FLOW/);
  assert.match(panelJs, /\/decision/);
  assert.match(panelJs, /visiblePowerShell:\s*el\('flowVisiblePowerShell'\)\.checked/);
  assert.match(bridgeJs, /'webchat\.bind'/);
  assert.match(webchatJs, /requireConversation/);
  assert.match(webchatJs, /chrome\.windows\.update\(tab\.windowId, \{ focused: true \}/);
});

test('the session id survives every hop between panel and agent', () => {
  // It is dropped silently when it is not. The worker destructures each
  // message field by name, so a field the panel adds and the handler does not
  // list simply vanishes — no error, no warning, and the turn is composed
  // against no conversation at all. Measured once for real: the Overview kept
  // showing a skill that had just been unticked, because `sessionId` reached
  // the worker and stopped there.
  // The worker's handler table, shared with the web panel (D210).
  const backgroundJs = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');
  const clientJs = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');

  // panel → worker
  assert.match(panelJs, /sessionId: session\?\.id/);
  // worker → client, for the one message that is destructured rather than spread
  assert.match(backgroundJs, /MSG\.CHAT_PREVIEW\]:\s*\(\{[^}]*sessionId[^}]*\}\)/);
  // client → agent, on both the preview and the stream
  assert.match(clientJs, /previewChat\(\{[^}]*sessionId[^}]*\}\)/);
  // By field, for the reason given below: this pinned `{ provider, system,
  // sessionId }` exactly and failed when `model` was correctly added to it.
  assert.match(clientJs, /\/chat\/preview', \{ method: 'POST', body: \{[^}]*\bsessionId\b[^}]*\} \}/);
  assert.match(clientJs, /function\* chat\(\{[^}]*sessionId[^}]*\}\)/);
  // The field, not the whole line. Pinning the exact object literal made this
  // fail the next time a field was *correctly* added beside it, which teaches
  // the wrong lesson — the guarantee is "sessionId is in the body", not "the
  // body has these five fields in this order".
  assert.match(clientJs, /JSON\.stringify\(\{[^}]*\bsessionId\b[^}]*\}\)/);
});

test('the model and the rung survive every hop too', () => {
  // The same trap again, and this is the instance that proves the guard earns
  // its keep: a conversation is bound to a model and the agent pins the turn to
  // whatever the body names, so a `model` dropped in transit is a turn quietly
  // answered by whatever the shared provider last pointed at — which is the
  // behaviour the binding exists to end ([D188](../../SUMMARIZE.md#d188)).
  const clientJs = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  const backgroundJs = readFileSync(new URL('../../extension/lib/worker-handlers.js', import.meta.url), 'utf8');

  for (const field of ['model', 'effort']) {
    assert.match(panelJs, new RegExp(`^      ${field}: `, 'm'), `panel → worker: ${field}`);
    assert.match(clientJs, new RegExp(`function\\* chat\\(\\{[^}]*\\b${field}\\b[^}]*\\}\\)`), `worker → client: ${field}`);
    assert.match(clientJs, new RegExp(`JSON\\.stringify\\(\\{[^}]*\\b${field}\\b[^}]*\\}\\)`), `client → agent: ${field}`);
  }

  // Compaction is a model call made on the conversation's behalf, so it goes to
  // the conversation's model too — and it is destructured by name in the
  // worker, which is precisely where a field goes missing.
  assert.match(backgroundJs, /MSG\.CHAT_COMPACT\]:\s*\(\{[^}]*\bmodel\b[^}]*\}\)/);
  assert.match(clientJs, /compactChat\(\{[^}]*\bmodel\b[^}]*\}\)/);
  assert.match(clientJs, /describeRun\(\{[^}]*\bmodel\b[^}]*\}\)/);
});

test('the message id survives every hop too', () => {
  // The same trap, caught by the same guard: `messageId` was added to the
  // panel's payload and not to `chat()`'s body, and vanished in transit. The
  // symptom was a conversation with two assistant messages for one reply,
  // because a panel picking a turn up could not tell which line was its own.
  const clientJs = readFileSync(new URL('../../extension/lib/agent-client.js', import.meta.url), 'utf8');
  assert.match(panelJs, /^      messageId,$/m, 'panel → worker');
  assert.match(clientJs, /function\* chat\(\{[^}]*messageId[^}]*\}\)/, 'worker → client');
  assert.match(clientJs, /JSON\.stringify\(\{[^}]*messageId[^}]*\}\)/, 'client → agent');
});

test('the composer grows by lines, not by a pixel count, and can be dragged', () => {
  // A flat 160px cap was about eight lines, which pushed the transcript off the
  // top of a 345px panel while a pasted paragraph was still being read.
  assert.match(panelJs, /const COMPOSER_ROWS = 4;/);
  // Measured from the element's own line height, so changing the font does not
  // silently change the number of lines.
  assert.match(panelJs, /line \* COMPOSER_ROWS \+ padding/);
  assert.match(panelCss, /\.composer textarea \{[^}]*resize: vertical/s);

  // A drag wins over the auto-grow and is remembered — and the two things that
  // are *not* drags stay guarded: a hidden panel lays the composer out at zero,
  // and the first real height is a baseline rather than a choice.
  assert.match(panelJs, /if \(!height\) return;/);
  assert.match(panelJs, /if \(!composerApplied\) \{/);
  assert.match(panelJs, /setSettings\(\{ composerHeight: height \}\)/);

  // And the stored height is clamped against a viewport that exists. A side
  // panel reports `innerHeight` as 0 before layout, which turned `min(150, 0)`
  // into a composer zero pixels tall.
  assert.match(panelJs, /window\.innerHeight \|\| document\.documentElement\.clientHeight \|\| 0/);
  assert.match(panelJs, /viewport \? Math\.round\(viewport \* 0\.6\) : Infinity/);
});

test('the keep-awake hold is declared, held per run, and expires by itself', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  const powerJs = readFileSync(new URL('../../extension/lib/power.js', import.meta.url), 'utf8');
  const backgroundJs = readFileSync(new URL('../../extension/background.js', import.meta.url), 'utf8');

  assert.ok(manifest.permissions.includes('power'), 'the API needs declaring to exist');

  // `system` only. `display` keeps the screen lit too, and whether Chrome
  // throttles a hidden tab enough to break a turn has not been measured — until
  // it has, asking for it would be guessing with someone else's laptop.
  assert.doesNotMatch(powerJs, /requestKeepAwake\('display'\)/);
  assert.match(panelHtml, /id="flowKeepAwake"/);

  // The hold outlives the worker that took it, so it has to be stored — and it
  // has to expire, or an agent killed outright leaves a machine awake forever.
  assert.match(powerJs, /chrome\.storage\.local\.set/);
  assert.match(powerJs, /HOLD_TTL_MS/);
  assert.match(powerJs, /releaseKeepAwake\(\)/);

  // Re-asserted by the same pair that revives the bridge, for the same reason.
  assert.match(backgroundJs, /restoreKeepAwake/);
  assert.match(backgroundJs, /KEEPALIVE_ALARM[\s\S]{0,200}restoreKeepAwake/);
});

test('the long-output switch reaches the agent, and admits when it cannot help', () => {
  const configJs = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');
  const serverJs = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const flowRoutes = readFileSync(new URL('../src/routes/flow.js', import.meta.url), 'utf8');

  // The whole chain, because a control that does not reach the agent is a
  // control that lies: markup, the value sent at Start, the route default, the
  // config default, and the value the panel reads back to seed the box.
  assert.match(panelHtml, /id="flowResultAsFile"/);
  assert.match(panelJs, /resultAsFile: el\('flowResultAsFile'\)\.checked/);
  assert.match(flowRoutes, /resultAsFile: req\.body\?\.resultAsFile \?\? ctx\.config\.flowResultAsFile/);
  assert.match(configJs, /flowResultAsFile: true/, 'on by default');
  assert.match(serverJs, /flowResultAsFile: ctx\.config\.flowResultAsFile/, 'the panel can read the default');

  // Only ChatGPT can take a file. On the other two the box would otherwise sit
  // there looking armed while a refused result is paged back in parts anyway —
  // a control that silently means nothing is worse than one that admits it.
  assert.match(panelJs, /run\.canAttach === false/);
  assert.match(panelJs, /flowResultAsFileLabel/);
});

test('the Flow site picker offers only sites Flow is allowed to drive', () => {
  const flowJs = readFileSync(new URL('../src/flow/flow.js', import.meta.url), 'utf8');

  // Two copies of the list, because the panel renders the control before it has
  // spoken to the agent. They must name the same sites, or Start refuses a
  // choice the panel just offered.
  const inAgent = flowJs.match(/FLOW_SITES = new Set\(\[([^\]]+)\]\)/)?.[1];
  const inPanel = panelJs.match(/FLOW_SITES = new Set\(\[([^\]]+)\]\)/)?.[1];
  assert.ok(inAgent && inPanel, 'both halves declare the list');
  assert.deepEqual(
    inPanel.match(/'([a-z]+)'/g).sort(),
    inAgent.match(/'([a-z]+)'/g).sort(),
    'the panel and the agent must offer the same sites',
  );
  assert.match(inAgent, /deepseek/);
  assert.match(inAgent, /gemini/);

  // The picker sends the choice, and locks once a run owns it — the site is the
  // run's binding, not a preference that can change under it.
  assert.match(panelJs, /site: el\('flowSite'\)\.value/);
  assert.match(panelJs, /el\('flowSite'\)\.disabled = live/);

  // Nothing may hardcode a site on the wire: bind, submit and poll have to
  // agree or the run binds one tab and drives another.
  assert.doesNotMatch(flowJs, /site: 'chatgpt'/);

  // The state a user reads is site-neutral now that ChatGPT is not the only one.
  assert.doesNotMatch(flowJs, /waiting_chatgpt/);
  assert.match(panelCss, /\.flow-state\.waiting_reply/);
});

test('no control in the panel is wired to nothing', () => {
  // A button that does nothing is worse than a missing one: it says the panel
  // can do something, and reports no failure when it cannot. This has happened
  // — the attachment bar's Clear lost its listener to an unrelated rewrite of
  // the function above it and stayed on screen, dead, looking exactly as it
  // always had.
  //
  // Naming the id in `panel.js` is a weak test and a cheap one. It cannot tell
  // a listener from a mention, but every way of losing a handler outright —
  // deleting it, renaming the id, moving the markup — takes the name with it.
  const ids = [...panelHtml.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length > 20, 'the panel should have plenty of buttons');
  const dead = ids.filter((id) => !panelJs.includes(id));
  assert.deepEqual(dead, [], 'these buttons are never named in panel.js');
});

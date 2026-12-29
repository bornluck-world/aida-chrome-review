# AIDA — Plan

AI assistant that lives in Chrome and can reach the local machine.

**Stack:** Node.js (Express) local agent + Chrome Extension (Manifest V3)

> **Working document, written for handover.** Open questions and unbuilt work live here. Settled decisions move to [SUMMARIZE.md](SUMMARIZE.md) with their rationale and are removed from this file — so anything still here is either a question or a thing to build.
>
> **Picking this up cold?** Read in this order: §0 (state of play), §0.1 (what is written but unproven) and §0.2 (everything open, as one index), §15 (how to get a working environment — this is the part that costs a day if you improvise), §14.2 (what's left, per phase), §10 (open questions), then §16 (traps that have already bitten, with symptoms).
>
> **Just want it running?** [docs/user-instructions.md](docs/user-instructions.md) is the five-minute path and assumes nothing. This file is why each of those steps exists.
>
> **§ references point at numbered items too.** `§10.1` is item 1 of §10, not a heading — sections that are plain numbered lists are referred to the same way as ones with subheadings.

---

## 0. State of play

### Effort for a picture — D656, 2026-12-29

[D656](SUMMARIZE.md#d656): Nano Banana 3's thinking and gpt-image-2.6's
complexity chosen in Settings → Image, on the drawboard and on generators;
xhigh and max on Sunburst and Flare. Restart the agent, reload the extension.

### Net Proxy's sub-tabs show one pane — D655, 2026-12-29

[D655](SUMMARIZE.md#d655): Outgoing and Incoming (and MCP's Server and Client)
each show their own cards alone. Reload the extension.

### Headers from the 2026-12-23 Windows captures — D654, 2026-12-23

[D654](SUMMARIZE.md#d654): Claude Code `2.1.357` and Codex `0.180.0-alpha.5.1`
in `config.json` and the fallbacks. Restart the agent.

### Sunburst and Flare on the drawboard, and Refresh — D653, 2026-12-17

[D653](SUMMARIZE.md#d653): the chip at the top is a list of who draws; ⟳ reads
the board and the keys again. Restart the agent and reload the board.

### Previews of text in older encodings — D652, 2026-12-17

[D652](SUMMARIZE.md#d652): GBK, Big5, Japanese, Korean and UTF-16 text files
are previewed as their words. Restart the agent and reload the extension.

### Attach: Chinese names through Browse — D651, 2026-12-17

[D651](SUMMARIZE.md#d651): Windows' dialog answered `???` for a Chinese name,
and macOS' could not open in a folder with one. Restart the agent. Not run on
Windows yet.

### Manage → Tunnel in the extension only — D650, 2026-12-16

[D650](SUMMARIZE.md#d650): the web panel hides it and the agent refuses it
there; Manage → MCP stays. Restart the agent and reload the extension.

### The web panel through Cloudflare — D649, 2026-12-16

[D649](SUMMARIZE.md#d649): Manage → Tunnel, a quick and a named tunnel of its
own to a listener on 8790; a secret link, then the password. MCP's tunnels are
as they were. Restart the agent and reload the extension.

### GIF and SVG from gpt-image-2.6 — D648, 2026-12-15

[D648](SUMMARIZE.md#d648): `output_format` gif or svg on gpt-image-2.6
Sunburst and Flare through an OpenAI key; the card draws an SVG and saves
it. Restart the agent and reload the extension.

### Settings → Image's OpenAI Format row — D647, 2026-12-15

[D647](SUMMARIZE.md#d647): the row by route and model; gif and svg on
gpt-image-2.6 named, not offered. Restart the agent.

### PNG or JPEG on every Gemini picture model — D646, 2026-12-15

[D646](SUMMARIZE.md#d646): `output_format` png · jpeg on the Gemini family,
asked of Google through a key, converted where not followed. Restart the
agent.

### An OpenAI key's rungs per model — D643, 2026-12-15

[D643](SUMMARIZE.md#d643): Max on GPT-6.3 Astra and eight more, sent as
max; none sent where listed. Restart the agent.

### Settings → Image's Format row — D645, 2026-12-15

[D645](SUMMARIZE.md#d645): png · svg on Nano Banana 3 through a Google key.
Restart the agent.

### SVG from generate_image on Nano Banana 3 — D644, 2026-12-15

[D644](SUMMARIZE.md#d644): `output_format: "svg"` on a Google key, an SVG
button on the card; refused through OpenRouter. Restart the agent and
reload the extension.

### Keys' prices read again — D642, 2026-12-15

[D642](SUMMARIZE.md#d642): GPT-6.3 Astra added; the models OpenAI shut down
on 11 Dec and Gemini 2.5 Flash-Lite off; Gemini 4 Argon billed as Carbon.
Restart the agent, then Refetch each key in Models → Keys.

### DeepSeek V4.1 Flash 1214 is OpenRouter's default — D641, 2026-12-15

[D641](SUMMARIZE.md#d641): added first on the shortlist (eight models) and made
the default; the other seven's prices read again. Restart the agent.

### Each light's own values, and an eye — D640, 2026-12-13

[D640](SUMMARIZE.md#d640): Brightness, Reach and Shadows in each light's
row; an eye hides a light in place of ✕; Remove light in the chosen row,
or Delete. A reload of the board is enough.

### 3D's sliders in sync — D639, 2026-12-13

[D639](SUMMARIZE.md#d639): Relight, Sun and Shadows in the bar under the
canvas and in the 3D tab follow each other. A reload of the board is
enough.

### Lamps light a scene pushed back — D638, 2026-12-13

[D638](SUMMARIZE.md#d638): a lamp's light goes as far as the scene is
deep, so lamps light a picture pushed back with Distance. A reload of the
board is enough.

### A move in 3D kept on the board — D637, 2026-12-13

[D637](SUMMARIZE.md#d637): a move in 3D that would throw something far
off the board, or make it over 10 times bigger, stops where it was fine;
no arrow along depth while it points almost at the eye; Back to its place
brings a lost picture back. A reload of the board is enough.

### Old ticks no longer block Models → API — D636, 2026-12-13

[D636](SUMMARIZE.md#d636): a tick for a model a provider's list dropped is
left out, so OpenRouter's card ticks again. Needs an agent restart and a
panel reload.

### The drawboard's Fit — D635, 2026-12-13

[D635](SUMMARIZE.md#d635): a Fit button and the 0 key, in Flat and in 3D.
A reload of the board is enough. A move in 3D that threw a picture about a
million pixels off the board is found and guarded: D637.

### OpenRouter's cost on replies and compactions — D634, 2026-12-12

[D634](SUMMARIZE.md#d634): what OpenRouter billed, after a reply's time and
in a summary's footer, summed above the composer. Needs an agent restart
and a panel reload.

### The drawboard's Made: Keep my pixels' parts too — D633, 2026-12-12

[D633](SUMMARIZE.md#d633): parts cut on the page go under Layers as
Google's split's do. Needs an agent restart.

### The drawboard: a grid and rulers — D632, 2026-12-12

[D632](SUMMARIZE.md#d632): two switches in the tools, G and R; drawn over
the board, never part of it. A reload of the board is enough.

### The drawboard's Made: a Layers filter — D631, 2026-12-12

[D631](SUMMARIZE.md#d631): Split's parts are kept in Made too, each named
what it is, under a new Layers filter. Needs an agent restart.

### The drawboard: the view, the side, labels, objects, dragging — D630, 2026-12-12

[D630](SUMMARIZE.md#d630), [docs/drawboard-handling.md](docs/drawboard-handling.md):
built, all five steps; step 4 (Find them) needs an agent restart. Not yet
tried on a real tablet.

### The drawboard's chat: generator chips readable — D629, 2026-12-12

[D629](SUMMARIZE.md#d629): the chips under the text box were white on white;
now in the page's colours, short, under one line that says what they are.

### The drawboard's new look, and eleven things to make — D628, 2026-12-11

[D628](SUMMARIZE.md#d628), [docs/drawboard-look.md](docs/drawboard-look.md):
built, all six steps. Not yet tried on a real tablet.

### The message box: Up and Down — D627, 2026-12-11

[D627](SUMMARIZE.md#d627): in an empty box, they bring back what you sent in
this conversation.

### The viewer: two fingers scroll — D626, 2026-12-11

[D626](SUMMARIZE.md#d626): on a tablet, two fingers dragged on the app's
picture in `/electron/<port>` scroll it. Not yet tried on a real tablet.

### The Agents tab: Apply and Discard — D625, 2026-12-11

[D625](SUMMARIZE.md#d625): a change on a row is drawn at once and saved only
by Apply.

### Chat List: a yellow dot for a queue — D624, 2026-12-11

[D624](SUMMARIZE.md#d624): yellow while anything waits in that
conversation's queue.

### The web panel leaves the box alone after a turn — D623, 2026-12-11

[D623](SUMMARIZE.md#d623): only the extension puts the caret back in the
message box when a turn ends.

### The drawboard's nested layers, SVG and 3D — D622, 2026-12-11

[docs/drawboard-svg.md](docs/drawboard-svg.md): layers in groups inside
groups, 3 levels by default, changeable, in from an SVG and out as one; and the same layers
in 3D, with every feature of the user's Map→3D video. Nano Banana 3 draws a
picture's maps (depth, normals, segments, background, background depth),
which cut its objects out and give them shape and light. All nine steps are
done, and the six samples made: the test on the user's Google key; the agent's side (maps, splits
and SVGs, as jobs); groups and SVG on the board; splitting a picture
into layers; the board in 3D, with lamps, and objects moved
by their handles, kept in Flat as layers or one picture; samples, Make SVG, SVGs from a
generator, and Edit this layer only; groups, shapes, splits and maps from the
chat. Not yet tried on an iPad or a Samsung tablet. The screens, in text: [docs/drawboard-svg-ui.md](docs/drawboard-svg-ui.md).

### Manage → Net Proxy and MCP as Models — D621, 2026-12-10

[D621](SUMMARIZE.md#d621): sub-tabs and folding cards with their state in
their headers; both changed from any signed-in panel, the web panel's too.
Not yet looked at in a real browser.

### A compaction's tokens and cost count — D620, 2026-12-10

[D620](SUMMARIZE.md#d620): every compaction's own summary calls are counted
as reported by the provider and priced through a key; the summary's footer,
the chat's total and Manage's total include them. A cut-off call counts
nothing. Not yet tried with a live model.

### Scheduler: Compact after — D619, 2026-12-10

[D619](SUMMARIZE.md#d619): a prompt task's **Compact after** tick, before
Then, compacts the conversation once the run is over (after its agents'
answers) and only then fires the next task. Not yet tried with a live model.

### Skills: `manage_skills`, Skills first, `aida-` names — D618, 2026-12-10

[D618](SUMMARIZE.md#d618): Chat → Skills/Capabilities with Skills first and a
Refresh; `manage_skills`, on by default, makes skills from a conversation into
`skills/<id>/`, off until ticked, and reads any skill as a tool result so the
cache stays put. The shipped skills are `aida-machine-facts` and
`aida-machine-facts-unix`. Not yet tried with a live model.

### cloudflared in the pre-installation scripts — D616, 2026-12-10

[D616](SUMMARIZE.md#d616): both installers now install cloudflared, which
D613's tunnels run. Proven by tests with stand-ins; not yet run for real on a
Mac or on this PC (CHECKLIST, feat(mcp)). [D617](SUMMARIZE.md#d617): the
Windows script no longer stops when a program it reads writes to stderr.

### AIDA as an MCP server through Cloudflare — D613, 2026-12-10

[D613](SUMMARIZE.md#d613): Manage → MCP → As MCP Server. The MCP client half
is planned below as D614, not built.

### Planned: Manage → MCP → "As MCP Client" — D614

AIDA has no MCP client: it cannot use another MCP server's tools. The plan,
agreed 2026-12-10 and kept here until it is asked for:

- **Server list** in Manage → MCP: add one by name and type — stdio (command,
  arguments, environment) or HTTP (URL, headers) — or paste an `mcpServers`
  block from Claude Desktop or Claude Code. Each kept in
  `.aida/mcp-servers/<id>.json`, like keys, since tokens live there. Added or
  changed only from this PC: a stdio server runs a program on it.
- **Each server:** on/off, Connect/Test, a status line, and its tools with
  their descriptions, each tool on or off.
- **In conversations:** enabled tools join the model's tool list as
  `mcp__<server>__<tool>`. A new `mcpToolMode` (`approve` by default, `auto`,
  `off`) decides whether each call asks first; the approval shows the server,
  the tool and the arguments.
- **Running them:** stdio servers start on first use, restart if they crash,
  stop with the agent; calls have a timeout; long results are cut; pictures in
  results reach a model that sees them.
- **Not in D614:** OAuth sign-in for remote servers that require it (D615).
- **To check first:** the API providers use AIDA's own tool list; whether the
  subscription back-ends (agy, Codex, Claude) can be handed outside tools.

### OpenRouter preset on DeepSeek V4.1 Flash 1017 at max — D612, 2026-12-10

[D612](SUMMARIZE.md#d612): `config.json`'s OpenRouter preset follows D608's shortlist.

### `CDP upload --frame` — D611, 2026-12-10

[D611](SUMMARIZE.md#d611): files attach to an input or button inside an iframe,
same-process or out-of-process, with no dialog.

### The browser skill, short — D610, 2026-12-10

[D610](SUMMARIZE.md#d610): `capabilities/browser-control/SKILL.md` keeps syntax,
facts and rules, no worked examples; 412 lines to 193.

### Three Qwen models on OpenRouter's shortlist — D609, 2026-12-10

[D609](SUMMARIZE.md#d609): Qwen4 35B A3B, its TEE twin and Qwen4 Max; seven
models in Models → API → OpenRouter.

### OpenRouter's shortlist is four models — D608, 2026-12-10

[D608](SUMMARIZE.md#d608): DeepSeek V4.1 Flash 1017 (default), V4 Pro 0813,
Amazon Ergo and Ergo (TEE); Luna, Gemini Flash and the older DeepSeeks out.

### OpenRouter's price and model list read again — D607, 2026-12-10

[D607](SUMMARIZE.md#d607): today's prices and limits on the five; GPT-6
Luna (Pro), Gemini 3.8 Flash and DeepSeek V4.1 Flash 1017 added beside them.

### Each Gemini picture model's own values; Nano Banana 3 transparent — D606, 2026-12-09

[D606](SUMMARIZE.md#d606): shapes, sizes (8K on Nano Banana 3) and 14
references by model; native transparency on Nano Banana 3; its prices.

### Fable 5.2 takes the hour-long cache — D605, 2026-12-09

[D605](SUMMARIZE.md#d605): measured on the subscription, the hour written
then read back 2 of 2; added to the models offered it.

### Claude's cache is an hour by default — D604, 2026-12-09

[D604](SUMMARIZE.md#d604): `ttl: "1h"` unless 5m is chosen, on the models
measured reading it back; Fable 5.2 not yet measured.

### Settings has a Refresh — D603, 2026-12-09

[D603](SUMMARIZE.md#d603): reads the conversation, the models and their
efforts again; the Effort boxes beside Compact and Fallback lose their label.

### Settings → Fallback has an Effort — D602, 2026-12-09

[D602](SUMMARIZE.md#d602): the rung a fallback answers at; Default is the
fallback model's own.

### A chat turn takes no browser power hold — D601, 2026-12-09

[D601](SUMMARIZE.md#d601): the agent's native hold is the only one for a
turn; the panel, the Setup tick and Flow keep `chrome.power`.

### The MCP page tools read over CDP — D600, 2026-12-09

[D600](SUMMARIZE.md#d600): `get_page_content`, `list_tabs` and `open_url` go
to Chrome's debug port, not the extension; they now work over stdio too.

### An OpenAI key's Effort is the platform's — D599, 2026-12-07

[D599](SUMMARIZE.md#d599): no `max` on an OpenAI key, medium by default; a
rung its model does not take is sent at the nearest it does, and said.

### A run going when its turn is stopped ends with it — D598, 2026-12-07

[D598](SUMMARIZE.md#d598): Stop mid-`pack_files` no longer leaves its card
reading "running"; any run with no end yet is ended as the turn was.

### An OpenAI or a Google key's chat sends its pictures — D597, 2026-12-07

[D597](SUMMARIZE.md#d597): a picture attached on an OpenAI or a Google key's
model is no longer dropped with *cannot read images*; checked live on both.

### Settings → Compact's Effort — D596, 2026-12-07

[D596](SUMMARIZE.md#d596): an Effort beside the Compact model. Default is this
chat's own effort on the Default model, and the chosen model's lowest once one
is chosen; any rung it offers can be picked.

### A scheduled command runs in the background unless Show window is ticked — D595, 2026-12-07

[D595](SUMMARIZE.md#d595): a Command task opens no PowerShell (or Terminal)
window unless its Show window box, at the right of its timing, is ticked. Off
by default; its output still comes into the conversation, and Stop ends it.

### Gemini key caching checked; two wordings — D593, 2026-12-07

[D593](SUMMARIZE.md#d593): a Gemini key's caching matches Google's page
(implicit only). Settings → Cache says Google caches by prefix, and the price
hover's storage line is marked as explicit caching's.

### `update_task` saves a time that has passed — D594, 2026-12-07

[D594](SUMMARIZE.md#d594): the model's change to a task keeps a time that has
gone by, as the Scheduler tab does, and is told it will not run at it; its task
list marks such a task as passed.

### Settings → Compact; Renew takes two presses — D592, 2026-12-07

[D592](SUMMARIZE.md#d592): a conversation can name the model that writes its
summary (Default, its own); every compaction of it uses that one. Renew in
Settings → Cache asks for a second press within 4 s.

### A compaction to fit, stopped partway, holds the message — D591, 2026-12-07

[D591](SUMMARIZE.md#d591): the queue no longer sends a message whose
compaction to fit was stopped or failed; it holds it until the conversation
fits (a Compact that finishes, or a bigger model). The line under the model
and a note in the chat say what the queue's compaction did.

### A conversation that starts with a picture — D590, 2026-12-06

[D590](SUMMARIZE.md#d590): a first line with a picture attached names the
conversation from its words, and a whole save of it no longer fails on
`first.trim`.

### An Enabled box on every key; the box in front of the title — D589, 2026-12-06

[D589](SUMMARIZE.md#d589): Models → Keys has an Enabled box on each key, as
Subs has; off, the key is not offered and answers nothing. On both tabs the
box sits in front of the title; a signed-out Sub's is greyed.

### Proxies, outgoing and incoming — D588, 2026-12-06

[D588](SUMMARIZE.md#d588), planned in [docs/net-proxy.md](docs/net-proxy.md):
Manage → Net Proxy. Outgoing sends everything the agent sends, and agy (and,
ticked, shell commands), through an HTTP, HTTPS or SOCKS5 proxy; Incoming
makes this PC an HTTP and SOCKS5 proxy on 8788 for its whitelist, less its
blacklist, with Windows' firewall rule asked for on switch-on. No login on
either side. The real firewall prompt and another PC through it are on
CHECKLIST.

### Effort on every model of an OpenAI key — D587, 2026-12-06

[D587](SUMMARIZE.md#d587): an OpenAI key's ticked models all have the Chat
effort control; before, only the first did.

### Conversations past 32 compactions — D583, 2026-12-06

[D583](SUMMARIZE.md#d583), planned in
[docs/conversation-jsonl.md](docs/conversation-jsonl.md): at 33 or more
transcript compactions, the messages of all but the newest 16 move from
`.aida/sessions/<c-id>.json` to `.aida/conversation/<c-id>.jsonl`; every
record stays, marked `moved`, and the chat's Load reads them back.

### web-mirror plan dropped — D586, 2026-12-06

[D586](SUMMARIZE.md#d586): `docs/web-mirror.md` is removed; the Electron
viewer replaces the planned `/web-mirror`.

### Renew in Settings → Cache; ids in Overview — D585, 2026-12-06

[D585](SUMMARIZE.md#d585): Settings → Cache shows the id the conversation's
requests go out under, with Renew; Overview's parameters start with the
conversation id and the cache id.

### Next waits for the first task's agents — D584, 2026-12-06

[D584](SUMMARIZE.md#d584): a next task fires once the agent tasks the run
before it queued are over and their answers taken in; a run a restart cut
counts as failed, its next held for Resume.

### Remote clipboard / Input Sender — D582, 2026-12-06

[D582](SUMMARIZE.md#d582): the viewer's bottom bar switches between Remote
clipboard (Copy, Paste) and Input Sender (Send, by `Input.insertText`).

### Short-term first in Manage → Memory — D581, 2026-12-06

[D581](SUMMARIZE.md#d581): Manage → Memory reads Short-term | Long-term and
opens on Short-term.

### No refused-WebSocket errors while the agent is down — D580, 2026-12-06

[D580](SUMMARIZE.md#d580): the live socket asks `/health` before each
handshake, so a stopped or restarting agent leaves nothing in Errors.

### A memory line you save is by user — D579, 2026-12-06

[D579](SUMMARIZE.md#d579): saving a memory line, with new words or the same,
makes it **by user**; every line but a first says by user or by model.

### Queue (n) is always there — D578, 2026-12-06

[D578](SUMMARIZE.md#d578): the Queue button beside Compact always shows,
`Queue (0)` when nothing waits; an emptied list stays open until it is closed.

### A call to a busy agent waits, and shows in Queue — D577, 2026-12-06

[D577](SUMMARIZE.md#d577): `ask_agent` into an agent running a turn of its own
waits in its queue instead of answering `busy`, and the asker's `Queue (n)`
lists every waiting call until it is answered.

### The result line opens while a command runs — D576, 2026-12-04

[D576](SUMMARIZE.md#d576): the result under the status line is open while a
command or agent call runs and folded when none does; opened, it shows the
end; a bar down its left.

### A stale test follows compaction to the agent — D575, 2026-12-04

[D575](SUMMARIZE.md#d575): `sessions.test.js` checks compaction where it has
run since D489, on the agent, and passes again.

### Every new auto-scroll behind the guard — D574, 2026-12-04

[D574](SUMMARIZE.md#d574): the result line and the compaction box follow
their end only while you are at it; four panel tests pass again.

### Hide the rows above the conversation — D573, 2026-12-04

[D573](SUMMARIZE.md#d573): a ▲/▼ button at the top right of the
conversation hides and shows the bar, the tabs and the conversation and
model rows, in Chat only.

### The latest run's result under the status line — D572, 2026-12-04

[D572](SUMMARIZE.md#d572): the running turn's status line folds, and under it
are the last three lines of the newest command's output, following the end.

### Compaction back in the dashed box — D571, 2026-12-04

[D571](SUMMARIZE.md#d571): live and saved, a compaction is the dashed box
again, with its Thinking, Steps and summary inside; D569's turn is gone.

### Stop on a parent stops its agents too — D570, 2026-12-04

[D570](SUMMARIZE.md#d570): Stop stops the agent tasks a conversation queued
that are running and pauses the rest until Resume, down the tree.

### A compaction is a turn — D569, 2026-12-04

[D569](SUMMARIZE.md#d569): live and saved, a compaction is drawn as a turn
("Compact · model"), with Thinking, Steps and the summary in a bubble.

### Compaction folds the model's memory lines into #smf1 — D568, 2026-12-04

[D568](SUMMARIZE.md#d568): the model's own short-term lines, on and never
edited by you, are written into the summary and ticked off, not removed.

### Task chains: Then and Next — D567, 2026-12-04

[D567](SUMMARIZE.md#d567): a task names one task to run when it ends, done
or failed; that task is set to Next and shows what it runs after. A chain
never holds a task twice.

### The Scheduler's help: open with no tasks — D566, 2026-12-04

[D566](SUMMARIZE.md#d566): the Scheduler's help is open while the
conversation has no tasks and folded once it has, and left as you set it in
between.

### The Scheduler's help folds — D565, 2026-12-04

[D565](SUMMARIZE.md#d565): the Scheduler's help and cron diagram are under
a fold, "How tasks work · cron", shut until opened.

### Scrolling up keeps its place — D564, 2026-12-04

[D564](SUMMARIZE.md#d564): reaching the top of a conversation loads earlier
turns and leaves the line being read where it was, instead of throwing the
view to the end.

### Compaction in the chat while it runs — D563, 2026-12-04

[D563](SUMMARIZE.md#d563): a card at the foot of the chat shows a running
compaction's model, part, reasoning (or `agy`'s token count), steps and the
summary as it is written, on every device with the conversation open.

### chat_finished: the turn's model — D562, 2026-12-03

[D562](SUMMARIZE.md#d562): the `chat_finished` log line names the model the
turn ran, not the provider's current pick.

### Overview's Now: five lines, scrolling — D561, 2026-12-03

[D561](SUMMARIZE.md#d561): Overview's Now holds at most five lines and
scrolls the rest.

### Renew on agy: the conversation's own id — D560, 2026-12-03

[D560](SUMMARIZE.md#d560): Renew on agy puts back the conversation's own
trajectory id, as a finished compaction does, not a random one.

### agy card: Update before Refresh — D559, 2026-12-03

[D559](SUMMARIZE.md#d559): on agy's Subs card Update comes before Refresh.

### Compaction in N + 1 parts, agy in several messages a run — D558, 2026-12-03

[D558](SUMMARIZE.md#d558): a compaction in parts takes about (conversation ÷
window) + 1 requests, 2M on 1M is 3; agy reads each part as several messages
in one run. Not yet run through AIDA on the real agy.

### Compaction on agy in one-message parts — D557, 2026-12-03

[D557](SUMMARIZE.md#d557): a compaction on agy is done in parts that each go
in as one agy message (150,000 characters), never as a file to read.

### Compact on agy after another model — D556, 2026-12-03

[D556](SUMMARIZE.md#d556): Compact on agy uses agy's own conversation only
when agy answered last; after another model's reply the summary is written
from the record.

### The viewer's clipboard bridge — D555, 2026-12-03

[D555](SUMMARIZE.md#d555): a bar at the bottom of `/electron/<port>/inspect/<id>`
shows the app PC's clipboard as text and sets it, so Ctrl+C and Ctrl+V in the
screencast reach the other PC, in any language.

### A page that does not answer is not taken for a dialog — D554, 2026-12-03

[D554](SUMMARIZE.md#d554): `cdp.mjs` waits up to 15 seconds for a slow page,
then says whether it is busy or idle from the renderers' CPU; only an idle one
is called a likely dialog.

### agy card: ticks kept, Run, its own address — D551–D553, 2026-12-03

Asked 2026-12-03. [D551](SUMMARIZE.md#d551): a subscription's ticks come
back when the same address signs in again. [D552](SUMMARIZE.md#d552): Run
beside Copy opens agy's installer on this PC, in normal mode.
[D553](SUMMARIZE.md#d553): the card's address comes from agy's own log.

### No compaction with a switched-off model, D549 — 2026-12-03

Reported 2026-12-03: Compact still wrote a summary with a model whose account
was switched off. Fixed: [D549](SUMMARIZE.md#d549), refused by the agent and
the panel. Then [D550](SUMMARIZE.md#d550): such a model answers nothing at
all, Send, scheduled tasks, agents and `/api` included.

### Add agent past the first, D548 — 2026-12-03

Reported 2026-12-03: Add agent stopped at one row. Fixed:
[D548](SUMMARIZE.md#d548), Add reads the held rows. Planned, waiting for a
go: Add opens a list to tick several conversations at once.

### Phase A: cache, skills, subs fixes, D536– — 2026-12-02

Asked 2026-12-02 to do the checklist's buildable items through D544,
starting with the fixes. Built: [D536](SUMMARIZE.md#d536), an agent's task
sent the same way on every turn (cache #2); [D537](SUMMARIZE.md#d537), a
stopped turn keeps its finished rounds (cache #4); [D538](SUMMARIZE.md#d538),
the skill installer's size limits; [D539](SUMMARIZE.md#d539), a card says
when its login is shared with the app. Cache #9 needed no change (moved to
watch). [D540](SUMMARIZE.md#d540), what a key's turn cost;
[D541](SUMMARIZE.md#d541), an OpenAI key budgets by its model's window;
[D542](SUMMARIZE.md#d542), the fallback for more than a rate limit.
Checklist set A (D480, D481, D483) checked on a test agent; set B in a
headless Chrome: [D543](SUMMARIZE.md#d543), Chat List's Models menu;
[D544](SUMMARIZE.md#d544), Send while the first conversation arrives;
[D545](SUMMARIZE.md#d545), Overview's Refresh reads the agents again;
[D546](SUMMARIZE.md#d546), balloons in sentence case;
[D547](SUMMARIZE.md#d547), the Image table's first column. Seen on the way: `sessions.test.js`
"none of it reaches a provider" fails on master, apart from this work.

### Codex and Claude cards say their User-Agent, D535 — 2026-12-02

Asked 2026-12-02 to show, on Codex and Claude, which User-Agent goes out
and whether config.json's is shadowed. Built: [D535](SUMMARIZE.md#d535);
the Antigravity half stays on the checklist.

### OpenAI key prices read again, D534 — 2026-12-02

Asked 2026-12-02 to re-read OpenAI's pricing and model pages, which were due
by 30 Nov. Built: [D534](SUMMARIZE.md#d534). The checklist's other easy
items that need no live check were dropped or kept on the user's word.

### Models tabs and the key search hint, D531 — 2026-12-02

Asked 2026-12-02: the Models tabs in the order Subs, API, Keys, Local, Web,
and a key card's search hint at the top right. Built:
[D531](SUMMARIZE.md#d531). Built: [D532](SUMMARIZE.md#d532), Gemini 4
prices and xhigh on a Google key; open: `XHIGH` not yet sent to Google, and
Refetch to press on each Google key. Built: [D533](SUMMARIZE.md#d533),
Subs default ticks and a rung per model; open: whether to reset the ticks
of the accounts already signed in.

### Models → Subs order, D530 — 2026-12-02

Asked 2026-12-02: the Subs cards in the order agy, Codex, Claude. The two
switched-off Antigravity subscriptions go last. Built:
[D530](SUMMARIZE.md#d530).

### Compacted before Send only past 70%, D529 — 2026-12-02

Reported 2026-12-02: a parent compacted on Send well under 70%. A turn that
ran its own tool loop was measured by every request's prompt added up.
Fixed: [D529](SUMMARIZE.md#d529).

### Conversation ids in custom headers, D527 — 2026-12-02

Agreed 2026-12-02: an endpoint's custom headers may send
`{{ conversation.<key> }}` — `routerSessionId`, `trajectoryId`,
`promptCacheKey`, `id` — and a new conversation is made with its
`routerSessionId`, which OpenRouter's `session_id` sends too. Built:
[D527](SUMMARIZE.md#d527). Then D528: messages queued during a compaction,
attachments by path, and a parent's `ask_agent` waiting in the child's line
instead of `busy`, with a guard against waiting in a circle. Built:
[D528](SUMMARIZE.md#d528).

### agy follow-ups, D519–D526 — 2026-12-02

Agreed 2026-12-02 from the user's list: D519 agy on macOS, Update and the
installer line; D520 `subs · antigravity-agy · <model>` in the picker; D521
a 4 GB heap where Node's default is lower, set by the start scripts; D522
Renew and memory with `agy`, checked live; D523 the VC++ runtime and `agy`
in the pre-installation scripts; D524 a message over 150,000 characters to
`agy` through a handover file (`agy` cuts one past ~192,000, measured);
D525 every `ask_agent` through a handover `.md` the parent writes and the
child reads; D526 a dropped connection continued three times on the same
model before the model choice. Built: [D519](SUMMARIZE.md#d519),
[D520](SUMMARIZE.md#d520), [D521](SUMMARIZE.md#d521), [D522](SUMMARIZE.md#d522),
[D523](SUMMARIZE.md#d523), [D524](SUMMARIZE.md#d524), [D525](SUMMARIZE.md#d525),
[D526](SUMMARIZE.md#d526): all built. Found on the way: `agy` shows its model
an MCP result only to ~10,000 characters, so D525's parts for an `agy` child
are 9,000.

### Google Antigravity (agy) as an AIDA model — 2026-12-02

The plan is [docs/agy.md](docs/agy.md), items D512–D517, all agreed. Built:
[D512](SUMMARIZE.md#d512), the Subs card (found, signed in, models, Connect);
[D513](SUMMARIZE.md#d513), its quota bars; [D514](SUMMARIZE.md#d514), chat
through `agy`, as an `aida` agent with none of its own tools;
[D515](SUMMARIZE.md#d515), AIDA's tools for it through MCP;
[D516](SUMMARIZE.md#d516), pictures in and out; [D517](SUMMARIZE.md#d517),
compaction. All six built; [D518](SUMMARIZE.md#d518) added what they left
out (version and sign-out note on the card, leftover runs ended at start,
Try again, AIDA's tools' arguments in the agent's prompt). What is left is
trying them in the panel after a restart (CHECKLIST). Was next: D515 AIDA's tools over
MCP, D516 the opening message and pictures, D517 compaction.

### Antigravity locked off, and Appeal — 2026-12-01

Settled in [D511](SUMMARIZE.md#d511), replacing [D510](SUMMARIZE.md#d510)'s
default. Google Antigravity IDE and CLI accounts are always disabled and
cannot be enabled; Codex, Claude, API endpoints and keys are untouched. A
signed-in Antigravity card has an Appeal button before Sign out. Remove
`locked: true` from the two descriptors to lift it. Not tried live yet.

### Add account from #m2, and Enabled on every account — 2026-11-26

Settled in [D496](SUMMARIZE.md#d496). Add account lists all four
subscriptions with the `#mN` each adds next. Every account has an Enabled box,
and a disabled one isn't offered in any picker, while a chat already on it
still sends. Not tried live yet.

### The Live mark picks up copied account records — 2026-11-26

Settled in [D495](SUMMARIZE.md#d495). Pressing the Live mark has the agent
look in `.aida/subs/` again, so an `#m2`…`#m9` record copied in by hand is in
the model picker with its ticks without a restart. Not tried live yet.

### Refetch on a Mac reads the Keychain — 2026-11-26

Settled in [D492](SUMMARIZE.md#d492). Claude Code keeps its Mac sign-in in
the login Keychain, so Claude's Refetch reads it there (read only), and the
address from `~/.claude.json`. Not tried against the real Keychain yet.

### Swap an account with #m1 — 2026-11-26

Settled in [D491](SUMMARIZE.md#d491). An `#m2`…`#m9` card has Swap where
`#m1` has Refetch: it exchanges the two accounts whole, so any account can be
the one Refetch copies into. Refused while either is busy; conversations stay
with the handle.

### Send that compacts first keeps the message — 2026-11-26

Settled in [D490](SUMMARIZE.md#d490). Text alone goes to the queue, which
compacts and sends it; with attachments the box is locked and the message is
never sent into another conversation. What the queue sends is compacted to
fit, and a scheduled prompt's fit now runs.

### A compaction survives the panel closing — 2026-11-26

Settled in [D489](SUMMARIZE.md#d489). The panel's Compact is compacted and
saved by the agent, so closing the panel or losing the connection loses
nothing; in parts, each finished part is saved, so an agent stopped partway
keeps them.

### Memory line lengths; #smf1 by Compact and Refine — 2026-11-26

Settled in [D488](SUMMARIZE.md#d488). Short-term lines after the summary are
at most 10,000 characters each, whoever writes them; long-term lines and the
summary have no limit. #smf1 has no Edit: Compact writes it and Refine
rewrites it.

### tell_parent — 2026-11-26

Settled in [D487](SUMMARIZE.md#d487). An agent working on a task may send
its asker a note, shown as `#msg` from `#a2`. A running asker takes it at its
next round; an idle one gets it with the task's answer. This replaces the
open question in D485's entry.

### The queue list fits its room; row balloons — 2026-11-26

Settled in [D486](SUMMARIZE.md#d486). The list is as tall as the room above
the chat bar and scrolls; each row has a balloon above it; "Pick a model
first" is pinned above the model row.

### An agent is told not to message the asker — 2026-11-26

Settled in [D485](SUMMARIZE.md#d485). Every agent task now ends by saying its
answer reaches the asker when it finishes, and not to message it while it
works, after an agent's progress notes reached its parent's queue as steers.
Labelling such rows, or refusing posts that don't come from a panel, is open.

### Refine on the summary — 2026-11-26

Settled in [D484](SUMMARIZE.md#d484). `#smf1` has Refine once written; the
model rewrites the summary only in a turn whose message names it. `#lmf1`
stays the person's.

### The viewer: Inactive restores the window through Windows — 2026-11-28

Settled in [D509](SUMMARIZE.md#d509). Electron would not restore its own
window; the agent finds it by the debug port's process and the page's
title, and restores it.

### The viewer: a typed size, Default for the size, Active / Inactive — 2026-11-28

Settled in [D508](SUMMARIZE.md#d508). Console gone; width × height
prefilled 1280 × 720, applied on Apply only; Default for the size;
Active / Inactive with a button that brings a minimized window back.

### The viewer: a tab clicked brings its window to the front — 2026-11-28

Settled in [D507](SUMMARIZE.md#d507). `Page.bringToFront` on a short
connection of the viewer's own.

### The viewer: an app's windows as tabs, DevTools on a button — 2026-11-28

Settled in [D506](SUMMARIZE.md#d506). `/electron/<port>/inspect/<id>`: the
windows as tabs (10 characters, a balloon with the rest), the page itself,
DevTools on a button, Console, 1280×720, Default.

### Debugging Ports: Start and Restart, kept in .aida — 2026-11-27

Settled in [D505](SUMMARIZE.md#d505). A port alone or with its program;
Start, Restart (closing every copy first), Open, Remove, from anywhere
signed in; the list in `.aida/debugging-ports.json`.

### Chat List: search by title and id, models by ticks — 2026-11-27

Settled in [D504](SUMMARIZE.md#d504).

### An app's DevTools over the LAN and Tailscale — 2026-11-27

Settled in [D503](SUMMARIZE.md#d503). `/electron/<port>` lists an app's
windows and opens its own DevTools through the agent, on the web panel's
session, for ports added in Manage → Debug ports on this PC. An app that
does not serve its own DevTools files answers 404 for now; a fallback
(downloading `chrome-devtools-frontend`) waits until one is needed.

### Renew on OpenRouter — 2026-11-27

Settled in [D501](SUMMARIZE.md#d501). OpenRouter sends `session_id`; Renew
gives a conversation one of its own.

### Renew a conversation's trajectory id or cache key — 2026-11-27

Settled in [D500](SUMMARIZE.md#d500). Renew, between the name and the arrow,
draws a new `trajectoryId` (Antigravity) or `promptCacheKey` (Codex, an
OpenAI key); off for a provider that sends neither.

### A rate limit says the provider's own words — 2026-11-27

Settled in [D499](SUMMARIZE.md#d499). The fixed "try again shortly" hid
whether it was the account's quota or the model's.

### "Ready for the model" pictures no longer say moved or deleted — 2026-11-27

Settled in [D498](SUMMARIZE.md#d498). A picture readied by its file name was
looked for again against the agent's own folder.

### "Copied" no longer sticks on a button — 2026-11-27

Settled in [D497](SUMMARIZE.md#d497). A second press while a button said
"Copied" kept that as its name.

### A conversation's pictures by link — 2026-11-26

Settled in [D483](SUMMARIZE.md#d483). Pictures are sent to a panel as links
and fetched as they scroll into view; the agent fills them back into whatever
the panel sends. Sending only the last part of a conversation was dropped:
with pictures linked, the biggest is 0.59 MB gzipped.

### The boot cover lifts once the list is in — 2026-11-26

Settled in [D482](SUMMARIZE.md#d482). Chat asks for the live turns, the list
and the providers at once; the page shows once the list is drawn, with the
conversation's own cover while it arrives.

### The web panel's files kept until they change — 2026-11-26

Settled in [D481](SUMMARIZE.md#d481). The files are addressed under the
extension's version and kept by the browser; an edit gives a new version.

### Gzip for what the agent sends — 2026-11-26

Settled in [D480](SUMMARIZE.md#d480). JSON answers, the web panel's page and
the extension files go gzipped to a client that takes it; the chat stream
never. The first of four steps for a slow first load of the web panel.

### The model may switch on a command task — 2026-11-26

Settled in [D479](SUMMARIZE.md#d479). A command task the model sets up is on
where its `run_shell` would run that command unattended, checked again at the
fire; off for the user anywhere else.

### Steer and Queue; answers reach a running turn — 2026-11-25

Settled in [D478](SUMMARIZE.md#d478). While a turn runs: Steer reaches it at
its next round, Queue waits for its own turn; agents' answers reach a running
turn too, and those waiting go as one turn. `#msg` in the list; × on an
answer waiting.

### Codex and OpenAI-compatible keep their rounds — 2026-11-25

Settled in [D477](SUMMARIZE.md#d477). A reply that ran tools on Codex or an
OpenAI-compatible key goes back next turn as the exact messages or items it
was sent as, so the cache reads on from it, as Claude's has since D463.

### Idle countdown in Manage and Overview — 2026-11-25

Settled in [D476](SUMMARIZE.md#d476). `idle compact in 9:12` on the Manage →
Chat row and in Overview → Now, ticking while shown; a model change keeps it.

### One queue per conversation — 2026-11-25

Settled in [D475](SUMMARIZE.md#d475). Scheduled fires share the agent queue;
the list is numbered in send order, 1 at the foot; a restart pauses every
queue until Resume.

### Web panel width — 2026-11-25

Settled in [D474](SUMMARIZE.md#d474). 720px unless the browser says otherwise:
a Settings card first in the web panel's top bar, or a side dragged. Web only.

### Queue in the chat bar — 2026-11-25

Settled in [D473](SUMMARIZE.md#d473). The queue opens from a Queue button
between Selector and Compact, over the foot of the chat, as tall as its rows
up to 40%; only the button closes it.

### Compaction parts on the record — 2026-11-25

Settled in [D472](SUMMARIZE.md#d472). Both compactions save `parts` and `of`;
one stopped partway names the live messages it holds part of (`partly`), shown
under the compacted block.

### Settings held until Apply — 2026-11-24

Settled in [D471](SUMMARIZE.md#d471). Ticks, agents and the rung are held
while a cache run goes on and told to the model at once; Apply, a compaction or
another model brings them into effect.

### Refresh in Overview — 2026-11-24

Settled in [D470](SUMMARIZE.md#d470). A Refresh beside *Sent to the model*
reads the run, Now, Agents and the request again from the agent.

### Apply waiting changes from Overview — 2026-11-24

Settled in [D469](SUMMARIZE.md#d469). Overview lists what waits for the next
compaction and Apply puts it into effect now, at one fresh cache write.

### Partway compaction kept — 2026-11-24

Settled in [D468](SUMMARIZE.md#d468). A compaction in parts that fails or is
stopped keeps the parts done; the next one carries on from there.

### Compact to fit the next model — 2026-11-24

Settled in [D467](SUMMARIZE.md#d467). Too big for the model it goes to, a
conversation is compacted on the next Send, in parts, before the message goes.

### Full window, earlier results kept — 2026-11-24

Settled in [D466](SUMMARIZE.md#d466). Past half the window a turn shrinks only
its own results.

### Clock only when a task needs it — 2026-11-24

Settled in [D465](SUMMARIZE.md#d465). No time on every message; the model calls
`current_time` when scheduling.

### Rung held, collapse deferred, run shown — 2026-11-24

Settled in [D464](SUMMARIZE.md#d464). Completes the plan for "only a tick or a
compaction costs the cache" (D462–D464). Open, if wanted: a warning on the
Tools, Skills and Agents tabs before a tick resets the cache.

### Tool rounds sent back as sent — 2026-11-24

Settled in [D463](SUMMARIZE.md#d463). A turn that ran tools goes back on later
turns as its rounds, so the next turn reads its whole history from the cache.
Next: D464 (rung locked until a compaction; collapse, edit and delete applied
at the next compaction; the run shown in Overview).

### Cached head — 2026-11-24

Settled in [D462](SUMMARIZE.md#d462). Tools and system text are held still from
one reset (compaction, tick, agent attached or removed, model) to the next; the
rest changes by an `[update]` on the next question. Next, as agreed: D463 sends
a turn's tool rounds back as they went; D464 locks the rung until a compaction,
applies collapse, edit and delete at the next compaction, and shows the run in
Overview.

### Cache counts in Overview — 2026-11-24

Settled in [D461](SUMMARIZE.md#d461). Overview shows what each call of the last
reply read from and wrote to the cache, and their sum; replies keep their calls.
Still open, for the user to decide: moving memory, summary, clock and drawboard
after the cached history, and counting cache reads apart in "spent".

### Tokens spent in Manage → Chat — 2026-11-23

Settled in [D460](SUMMARIZE.md#d460). Each Chat List row shows "… tokens
spent", the sum of every reply's spend over the whole archive, with in, out
and replies on hover.

### Queued agent tasks — 2026-11-23

Settled in [D459](SUMMARIZE.md#d459). `ask_agent` with `queue: true` puts the
task in the agent's queue and the asker goes on. Each answer comes back as its
own line and turn, one per turn in arrival order; the person's queued messages
(Send becomes Queue while a turn runs) go first. A queue card with Cancel;
approvals stay in the agent's conversation; saved across restarts; no limit.
Not yet tried live with real models.

### Subagent summary after 10 minutes idle — 2026-11-23

Settled in [D458](SUMMARIZE.md#d458). A subagent is summarised right after a
task only at 70% of its window; otherwise after 10 minutes idle, cancelled by
any turn in it. It belongs to its asker only while the task runs; a summary is
nobody's, everyone waits for it, and no one can stop it. The Agents tab shows
the countdown beside the count. Not yet tried live with real models.

### Retry on overload — 2026-11-23

Settled in [D457](SUMMARIZE.md#d457). Every provider now asks again a failure
inside its stream (Codex "overloaded", Claude's `error` event, Gemini and
OpenRouter error frames, a broken or empty stream) while the round has shown
nothing. An overload, in the stream or as HTTP 503/529, waits 5 s, 10 s, 15 s;
once spent it moves the turn to the conversation's fallback. Not yet seen
live against a real overload.

### Made-up command results — 2026-11-23

Settled in [D456](SUMMARIZE.md#d456). A reply's `[ran]` record leads the next
user line as AIDA's instead of opening the reply, so a model no longer reads
its own replies as starting with one. A turn that can run commands is told
results only come from tool calls, and a round whose words write a record
runs none of its calls, is marked on the reply, and a second ends the turn.

### Compact with attached pictures — 2026-11-22

Settled in [D455](SUMMARIZE.md#d455). Compaction's size check counts what
the summariser reads, each picture a one-line note, not the pictures' bytes,
so a conversation filled by screenshots can be compacted, which is what
takes them off the wire. A turn still counts them.

### The drawboard from the chat, step 3 — 2026-11-22

Settled in [D454](SUMMARIZE.md#d454). `board_draw` (brush, eraser, shapes,
fill, lasso) and `board_export` are done by the open page with its own
tools; the chat's call waits up to 15 s for it, or says it is queued. Tried
live in a browser against a throwaway agent, open and closed. The three
steps of D452 are built; a try with a real model is the user's (CHECKLIST).

### The drawboard from the chat, step 2 — 2026-11-22

Settled in [D453](SUMMARIZE.md#d453). `board_add` adds a drawing layer, a
mask, text or a Tray picture, applied by the agent with the new layer's id;
`board_place` now does the same; `board_layer` changes a text layer's words,
font, size and colour. The page draws text, and a picture that is not a
PNG, when it has the board open. Next: drawing and export from the chat
(step 3).

### The drawboard from the chat, step 1 — 2026-11-22

Settled in [D452](SUMMARIZE.md#d452). A Drawboard tick in Chat → Tools (off
until ticked) offers `board_read` (this board, or another conversation's by
id), `board_layer`, `board_generator`, `board_size`, `board_tray`, and moves
`board_place` and `board_tick` behind it. Changes that draw nothing are
applied by the agent to the board at once and queued for an open page with
their final values. Generator sections are now generators (`#g1`…), Tray
pictures `#ti1`…. Next: new layers and text (step 2), drawing and export
from the chat (step 3).

### A conversation that would not compact — 2026-11-22

Settled in [D451](SUMMARIZE.md#d451). `gemini-4-hydrogen` summarising a long
run of commands carried on the work and called `run_command`, which the
summary request does not offer, so Google ended the reply empty
(`MALFORMED_FUNCTION_CALL`) and the error said "spent the whole reply
thinking". The transcript is now fenced as a record, the instruction says
not to call anything, a part that ends early is divided and asked again (up
to three times), and the error quotes the provider's reason. Needs an agent
restart; then try Compact in that conversation.

### A failed compaction names the right model — 2026-11-22

Settled in [D450](SUMMARIZE.md#d450). A compaction that failed named the
provider's shared model in its error, not the conversation's model it had
been sent to. The request already went to the conversation's model; only the
message (and the log) named the other. Needs an agent restart.

### The live mark refreshes the model, compaction and Settings — 2026-11-20

Settled in [D449](SUMMARIZE.md#d449). A click on the live mark now applies
the open chat's name, model row and compaction from the agent whatever the
panel last saw, redraws Compact/Send, and reloads the Settings tab. The
picker's • also marks a chat working as an agent or compacting (`/sessions`
carries `workingFor` and `compacting`). Related tests only; full suite not
run.

### `toggle_memory` ticks short-term lines — 2026-11-20

Settled in [D448](SUMMARIZE.md#d448). A fifth memory tool ticks a
short-term line (`#smf2` on) on or off for its chat. Long-term ticks stay
the person's, and the summary is always sent. Related tests only; full
suite not run.

### `list_agents` uncut, without the model — 2026-11-20

Settled in [D447](SUMMARIZE.md#d447). `list_agents` no longer answers each
agent's model, and its instruction and memories come back whole: the
12,000-character cut is gone. Related tests only; full suite not run.

### Choosing an agent by its instruction and memory — 2026-11-20

Settled in [D446](SUMMARIZE.md#d446). A new tool, `list_agents`, offered
wherever `ask_agent` is, hands the asking model each agent's whole
instruction, memory and state, so it can choose which to ask. Not yet tried
with a real model.

### The Chat List says which conversation an agent works for — 2026-11-19

Settled in [D445](SUMMARIZE.md#d445). A row held as an agent (D444) gets an
blue dot and "working for ‹parent›" (or "compacting for ‹parent›").
`/manage` carries `workingFor`, and a hold beginning or ending is announced
to every device as `activity`. Related tests only; full suite not run.

### An agent belongs to its asker until its summary is written — 2026-11-19

Settled in [D444](SUMMARIZE.md#d444). A conversation asked as an agent is
held for that parent, in memory only, from the call until the summary after
the task is written. Any other conversation asking it is told `busy`, naming
the one it works for; the parent's own next call waits and goes first (two
calls in one round run one after the other). Needs an agent restart and a
panel reload.

### An agent compacts without holding up its parent — 2026-11-19

Settled in [D443](SUMMARIZE.md#d443). After a task, the agent's reply goes
to the parent, which goes on at once while the agent compacts. Only a later
call to that agent waits for the summary, and its card says so. A busy agent
still answers `busy` at once: the queue in CHECKLIST is declined again and
removed. Needs an agent restart and a panel reload.

### The drawboard from another machine — 2026-11-19

Settled in [D442](SUMMARIZE.md#d442). `/drawboard` opened from a tablet
(another machine, over the LAN or Tailscale) answered `sign_in_required`
instead of the login page: the guard for network callers let a signed-out
caller reach `/` only. It now lets `GET /drawboard` through too, which shows
the login itself; the board's calls still need the session. Needs an agent
restart.

### Drawboard, steps 2 and 3 built — 2026-11-19

Settled in [D441](SUMMARIZE.md#d441). Conversation is the panel's chat in a
frame (`/?embed=board`), chosen over moving the chat out of `panel.js` once
that measured at ~10,000 lines. The agent adds each board conversation's
context to its turns (ticked layers and masks by path, sections on), from
the drawboard or the side panel alike. Generator sections draw at once,
each its own model; every picture goes to the Tray; `board_place` and
`board_tick` are applied by the page. Tried live with real keys from the
side panel (two sections at once, a native mask and a guide); the page with
real keys is the user's to try.

### Drawboard, step 1 built — 2026-11-19

Settled in [D440](SUMMARIZE.md#d440). `/drawboard` on the agent, behind the
web login, and Manage → Image → Drawboard: one board per conversation, saved
on the agent; brushes with pressure, eraser, lasso to mask, object placement
(ids, tags, move, size, turn), fill, shapes, text with fonts, colour, zoom;
layers and masks; a placement mask; undo with no limit; ↓ PNG kept in
Manage → Image under Layer. Tried in headless Chrome with emulated pen and
touch; not yet on a real iPad or Samsung tablet. Steps 2 (Conversation) and 3
(Generator and Tray) are next. Needs an agent restart.

### Drawboard, `/drawboard`, planned — 2026-11-19

Agreed in [D439](SUMMARIZE.md#d439); the design is
[docs/drawboard.md](docs/drawboard.md). Not built. A page on the agent,
behind the web login: tools on the left, a layered canvas in the centre, and
on the right Conversation, Generator (picture sections, each with its own
model, prompt and parameters), the Tray (every picture made, each addable to
the canvas as a layer) and Layering (draggable order, mask layers, and a tick
on each layer for what is sent to the model, each as its own picture).
Made for an iPad's Apple Pencil and a Samsung S Pen first. The board's size
follows the first picture, shown and editable as W × H with a ratio, and can
be made larger. Every Generator section on draws at once, each its own
number of pictures (four sections of 2 make 8), into the Tray. Plain HTML,
CSS and JavaScript, and `perfect-freehand` for strokes. An object placement
tool: every layer an id (`#l001`…) and a number tag to choose it by, sized
and rotated on its own, with a placement mask of its own showing where each
numbered layer is. Built in three steps.

### Several pictures on a Google key, measured — 2026-11-19

Settled in [D438](SUMMARIZE.md#d438). D437 tried live on all three keys. Every
Google picture model tried refuses `candidateCount`, so a Google key makes its
pictures one a request, all at once, after one refused request. A prompt can
get 4 in one answer on two models, but slower and at the same cost. The top
stays 4; no code changed. Should it go past 4, see CHECKLIST.

### Several pictures through a key only, each vendor's way — 2026-11-18

Settled in [D437](SUMMARIZE.md#d437). `count` is offered only where an API key
draws: OpenAI's `n`, Google's `candidateCount`, and OpenRouter's `n` as far as
the model lists it. A sign-in makes one. Tried live in
[D438](SUMMARIZE.md#d438): Google's picture models refuse `candidateCount`, and
are asked one picture per request.

### Up to 4 pictures in one `generate_image` call — 2026-11-18

Settled in [D436](SUMMARIZE.md#d436). `count`, 1–4 (default 1), on every
backend: the same request sent that many times at once, each picture kept,
saved and drawn as one is. A Pictures row in Settings → Image. Tried live on
Antigravity: 2 different pictures in 13.9 s. Needs an agent restart and a
panel reload.

### A JPEG saved as `.png` is shown — 2026-11-18

Settled in [D435](SUMMARIZE.md#d435). A picture whose name says one type and
whose bytes another (a JPEG named `.png`, from a chat app) was a card saying
"No view for this kind of file"; it is now drawn as what its bytes are, in
`show_files` and every preview. Needs an agent restart.

### Compaction in parts — 2026-11-18

Settled in [D434](SUMMARIZE.md#d434). A conversation past the model's window
is compacted in halves, each from the summary before it, and a part refused as
too long is halved and asked again; nothing is kept unless every part is done.
Tried live on Antigravity with its window set to 20,000: 4 parts, every fact
kept. Needs an agent restart.

### Previews of any size — 2026-11-18

Settled in [D433](SUMMARIZE.md#d433). The 10 MB preview cap is gone: up to
32 MB comes inline as base64, as before; past it, a one-use link the panel
fetches itself. A shown card past 32 MB waits behind its eye even live.
Untried live: needs an agent restart.

### Manage → Image downloads a picture — 2026-11-18

Settled in [D432](SUMMARIZE.md#d432). ↓ on each tile and ↓ Download in the
preview save the picture as it is, under its own name, by a one-use link; a
picture sent to a model through a new `/images/link`, which takes only a
recorded path. The tile's chips are bare (↗ ⧉ ↓) in All too. A made picture's
download tried live; a sent one's waits on an agent restart.

### A picture sent to the model says "Sent for 1 turn" — 2026-11-18

Settled in [D431](SUMMARIZE.md#d431). The card's mark was "Model saw it",
which read as if the model still had the picture after that turn.

### D427–D429 tried live; `ready_images`' cards named as the pictures are — 2026-11-18

Settled in [D430](SUMMARIZE.md#d430). In a headless second Chrome (19223) on
the restarted agent: `ready_images` on Claude, Codex and Antigravity CLI, each
answering from the picture; a 4 MB picture refused on Claude with its reason;
`generate_image` from an upload and a working-folder picture; Manage → Image's
tags, filter, ⧉ and preview. One fix: the cards named an upload by its stored
name.

### `ready_images` sends the model up to 100 pictures, each as it is — 2026-11-18

Settled in [D429](SUMMARIZE.md#d429). A tool of its own, offered wherever the
chat's model reads pictures; from where `generate_image` takes pictures; held
to each backend's own limits, never resized. `show_files`' `see` is held to
the same limits (Claude's was let past it). Untried live on every backend.

### Manage → Image lists the pictures sent to a model, tagged — 2026-11-18

Settled in [D428](SUMMARIZE.md#d428). `generate_image` notes each picture it
is given in `.aida/images-used.json`; Image lists them beside the made ones,
each tagged Generated, Uploaded or Working folder, with a filter by tag. Their
tiles are read by the recorded path only.

### A picture in Manage → Image opens in a new tab — 2026-11-18

Settled in [D427](SUMMARIZE.md#d427). ⧉ beside ↗ on each tile (`⧉ Tab` in
All), and ⧉ Open in new tab in the preview, open the picture whole, read
afresh, in a new browser tab.

### One Reply on a ping's line; long memories fade — 2026-11-17

Settled in [D426](SUMMARIZE.md#d426). The quote Reply is hidden on lines
marked aside, leaving the aside's; a memory line longer than its box fades at
the foot until scrolled to the end. Both seen live in the panel.

### Three panel checks done live — 2026-11-17

Settled in [D425](SUMMARIZE.md#d425). D394, D412 and D413 looked at in a
headless second Chrome (19223) on the live agent, all passing, and their
CHECKLIST items closed. One bug found and fixed: a ping written beside a
watched conversation reset the context line to a dash.

### Scheduled pings and commands don't count as turns — 2026-11-17

Settled in [D424](SUMMARIZE.md#d424). The 10-turn window counts chat turns
only; pings and commands are drawn where they happened, at most 100 lines a
window. D394 tried live on the running agent: lines marked, the model blind to
them, counts and list order untouched.

### The mask kept to the pixel — 2026-11-17

Settled in [D423](SUMMARIZE.md#d423). After a masked edit the agent pastes
the original back wherever the mask is opaque, so outside the mask the result
is the edited picture, pixel for pixel, at its size (PNG). Measured on
Antigravity: 0 of 924,672 pixels outside the mask differed.

### A mask on Gemini — 2026-11-17

Settled in [D421](SUMMARIZE.md#d421). Gemini has no mask setting, so
`mask_image` goes to it as a black-and-white picture with words; measured on
Antigravity, 4 of 4. OpenRouter documents no mask; its Gemini models get the
same guide since [D422](SUMMARIZE.md#d422) (measured, 2 of 2), its others none.

### Manage → Image — 2026-11-17

Settled in [D420](SUMMARIZE.md#d420). The pictures an image model made, By
chat or All, as square tiles with model and `w×h · ratio · size` under each;
thumbnails load as tiles come into view; a click shows one whole; no Delete.

### Conversations open on 10 turns — 2026-11-17

Settled in [D419](SUMMARIZE.md#d419). A conversation draws its last 10 turns;
the top loads 10 more; while you're up in loaded turns nothing scrolls you
back to the end, and a sync's rebuild keeps your place.

### The model looks at a picture when it decides to — 2026-11-17

Settled in [D418](SUMMARIZE.md#d418). `show_files` takes `see: true`: the
pictures among the files are sent to the model with the result, so it sees
them in the same turn; it picks which from what the user asks. Each provider
gets them its own way. Untried live on Antigravity and the Codex backend.

### Picture cards say size and ratio — 2026-11-17

Settled in [D417](SUMMARIZE.md#d417). A made or shown picture's card says
`1536×1024 · 3:2` beside its model and bytes; the model is told the width and
height.

### OpenRouter keys — 2026-11-17

Settled in [D416](SUMMARIZE.md#d416). Model → Keys takes OpenRouter keys: every
model listed and searchable, only picture models and text-only models
tickable, OpenRouter's own prices (in, cached, cache write, out) on each row.
A text model chats through OpenRouter; a picture model draws through its Images
API with only the parameters it lists. Untried with a real key.

### A Claude chat draws only through an API key — 2026-11-17

Settled in [D415](SUMMARIZE.md#d415). In a chat whose model has no image model
(Claude, an endpoint, a local model), Settings → Image's Default says it draws
nothing, and only an API key's image model can be chosen. Borrowing a
subscription to draw for it is declined.

### Up to 32 agents, 4 at once per subscription account — 2026-11-17

Settled in [D414](SUMMARIZE.md#d414). A conversation may have 32 agents (was
8). At most 4 run at once on one subscription account (`#m1`, `#m2` each have
their own); other models share a cap of 32.

### Memory drawn as Markdown — 2026-11-17

Settled in [D413](SUMMARIZE.md#d413). Memory lines are drawn as Markdown by
default, in a chat's Memory tab and in Manage → Memory; an MD | Source switch
shows them as stored.

### Manage search cleared on a tab switch — 2026-11-17

Settled in [D412](SUMMARIZE.md#d412). Leaving Chat List, Scheduler List, Files
or Memory empties that tab's search box; a view inside a tab keeps it.

### Image parameters per backend — 2026-11-14

Settled in [D411](SUMMARIZE.md#d411). `generate_image` offers each backend its own
resolution, ratios and (on OpenAI) quality, format and compression;
transparency on Gemini is emulated by a green key. Settings → Image shows both
backends' parameters read-only, and a tool card shows the whole call.

### A mask through an OpenAI key — 2026-11-14

Settled in [D410](SUMMARIZE.md#d410). `generate_image` takes `mask_image`
where an OpenAI key draws. It is checked, then sent as `mask` on
`/v1/images/edits`. Codex and Gemini refuse it in words.

### Up to 100 reference pictures — 2026-11-14

Settled in [D409](SUMMARIZE.md#d409). `reference_images` takes up to 100,
100 MB together. Masking isn't offered: only an OpenAI key's edits take a mask.

### A picture plus a prompt — 2026-11-14

Settled in [D408](SUMMARIZE.md#d408). `generate_image` lists the chat's
pictures by path, so a model asked to change one passes it. A reference may be
a file name, a picture attached in the chat from anywhere, or one in the chat's
working folder.

### Disabled subscription models — 2026-11-14

Settled in [D407](SUMMARIZE.md#d407). A subscription model whose id contains
`disabled` is listed with its tick off and is never offered in Chat.

### Antigravity IDE as `hub` — 2026-11-14

Settled in [D406](SUMMARIZE.md#d406). IDE 2.6 says it is
`antigravity/hub/2.31.2 (…; cl=1020628950)` and sends no `x-goog-api-client`.
The backend lists the Gemini 4 models and the Orchestrator only for `hub`, so
AIDA's IDE subscription now sends the same, as captured. The CLI subscription
is unchanged and kept apart. An IDE card needs Refresh to pick it up.

### The test suite on Windows — 2026-11-14

Settled in [D405](SUMMARIZE.md#d405). The agent's suite passes on Windows on
every run: POSIX-only checks fixed, a 60 s per-file timeout (Node 23 times whole
files, and 31 run at once), and a scheduler test that removed its folder during
a save fixed.

### Subscription headers — 2026-11-14

Settled in [D404](SUMMARIZE.md#d404). `config.json` states the headers of the
installed clients: Antigravity IDE 2.6.0, CLI 1.5.8, Codex 0.169.0-alpha.11.1,
Claude 2.1.323. The IDE part was replaced by D406 (`hub`, captured). The CLI,
Codex and Claude ones are not yet captured on the wire; see CHECKLIST `fix(subs)`.

### Memory: numbered lines and Refine — 2026-11-13

Settled in [D403](SUMMARIZE.md#d403). Each memory line has a number it keeps,
`#lmfN` or `#smfN`, and the model names lines by it; Refine in a chat's Memory
tab puts a line in your message to say how the model should rewrite it.

### Memory: lists without a cap — 2026-11-13

Settled in [D402](SUMMARIZE.md#d402). A memory list holds as many lines as are
added; the model's 1,000 lines a turn stays.

### Memory: 1,000 lines — 2026-11-13

Settled in [D401](SUMMARIZE.md#d401). The model may add 1,000 memory lines a
turn and a list holds 1,000; saving facts unasked stays.

### Memory: edit, copy, order; a live try — 2026-11-13

Settled in [D400](SUMMARIZE.md#d400). Save and Cancel sit on a line's row of
facts; a summary can be copied to long-term; lines are dragged into order
(first lines pinned). A live try on Antigravity showed long-term is chosen only
when the user says so, and fixed a no-argument tool call Claude's backend
refused.

### Memory: lists, kept by the model too — 2026-11-13

Settled in [D399](SUMMARIZE.md#d399). Long-term memory is a list shared by
every chat, each line but the first ticked per chat; short-term is a list per
chat whose first line is the compaction summary. The model reads and changes
both with `list_memory`, `add_memory` (short-term by default), `update_memory`
and `remove_memory`, never a first line. Manage → Memory lists long-term, and
short-term by chat or all, with Make long-term.

### Chat: the picture and file tick says "Let model see" — 2026-11-13

Settled in [D398](SUMMARIZE.md#d398). Shorter than "Show the model next
message", on shown files and made pictures alike; a shown card's foot is one
line at side-panel width.

### Chat: a shown card fits the panel — 2026-11-13

Settled in [D397](SUMMARIZE.md#d397). A `show_files` card is never wider than
the chat; a long line scrolls sideways inside it. Its tick sits beside its
label, and its foot is one line tall per line.

### Pictures: made ones are downloads — 2026-11-13

Settled in [D396](SUMMARIZE.md#d396). `generate_image` saves to
`.aida/downloads/` with its conversation, listed in Manage → Files → Downloads
as a picture with Preview. The chat's card reads it from there; a picture made
before is still read from `uploads/`. References come from either folder.

### Subscriptions: a refused refresh says why — 2026-11-13

Settled in [D395](SUMMARIZE.md#d395). A token endpoint's refusal is read in
both shapes (OAuth's string `error`, OpenAI's object), so Codex no longer says
"[object Object]"; Claude and Antigravity use the same reader. The
intermittent "an off task does not fire" test is fixed.

### Scheduler: only a prompt is part of the chat — 2026-11-13

Settled in [D394](SUMMARIZE.md#d394). A scheduled prompt is sent, counted,
summarised, and compacted by the agent past 70% even with no panel. A ping's
and a command's lines are written aside: shown with Reply into the draft,
never sent to the model, summarised or counted. Let the model manage tasks is
on in a new conversation.

### Chat: shown previews covered on a reload — 2026-11-12

Settled in [D393](SUMMARIZE.md#d393). A turn drawn again shows each shown
file's preview behind **👁 Show preview**, read only when pressed; a file shown
live loads at once. A failed read has **Refresh**. The 10 MB cap stays.

### Chat: `show_files` shows files where they are — 2026-11-12

Settled in [D392](SUMMARIZE.md#d392). A chat shows files and pictures in the
chat from where they are on the disk; nothing is copied, and the model is told
what was shown, never its contents, unless a tick sends it. A file no longer
there is an unloaded card.

### Model → Keys: balloon descriptions — 2026-11-12

Settled in [D391](SUMMARIZE.md#d391). Every button and remark on a key card
(Rename, Replace, Refetch models, Remove, the dot, the lines, the switches, the
filters, the vendor headings) and the add form's buttons say what they do in a
balloon on hover.

### Chat: `pack_files` makes downloads — 2026-11-12

Settled in [D390](SUMMARIZE.md#d390). A chat packs files on request: one file
as it is, anything more as one zip, saved in `.aida/downloads` and offered on a
card in the chat and in Manage → Files → Downloads. Offered only where the chat
could run commands; never packs the agent's own folder.

### Chat: no length caps; command output past 256 KB in run logs — 2026-11-12

Settled in [D389](SUMMARIZE.md#d389). Messages, compactions, runs, rounds and
reasoning are uncapped; the context window (compaction at 70%) and 4,000,000
characters a turn are the limits. Command output past 256 KB goes whole to
`.aida/run-logs/<run>.log` in 1 GB parts; the model gets 256 KB and the path,
and reads the rest itself in 256 KB parts. A command is no longer killed for
printing a lot.

### Model → Keys: a type filter beside the model search — 2026-11-12

Settled in [D388](SUMMARIZE.md#d388). A key card's model list has a type
select beside its search ("chat · 40"), alone or with the search, kept per card.

### Model → Keys: context window on each model row — 2026-11-12

Settled in [D387](SUMMARIZE.md#d387). A key's model rows say `1050k ctx ·
128k out`: Google's from its model list, OpenAI's copied from its model pages
with the date read. Shown only; an OpenAI key's turns still budget 128k
(CHECKLIST).

### Chat Settings: a text fallback at the first rate limit — 2026-11-12

Settled in [D386](SUMMARIZE.md#d386). Settings → Fallback names any Chat
picker model; at the conversation's first rate limit the rest of that turn
moves to it at once, once, and the reply says "Answered by the fallback ·
<model> was rate-limited". Only a rate limit moves a turn.

### Chat Settings: who draws, the speech model; ticks by use — 2026-11-12

Settled in [D385](SUMMARIZE.md#d385). Each chat has a Settings tab: Image
(Default — the chat model's own provider, a key drawing with its first ticked
image model; Off; or any image model ticked on a key card, drawing for any
tool-calling chat model) and TTS (a ticked speech model, kept for later). The
Tools tab shows `generate_image` as an info row. A key's ticked image and
speech models leave the Chat picker, and its card's picture picker is gone.

### Model → Keys: prices from the vendors' pages — 2026-11-12

Settled in [D384](SUMMARIZE.md#d384). Each model row on a key card shows its
price per 1M tokens with its cache price (the Fast price while Fast is on, a
picture's price by size), with the rest on hover. The prices are copied from
OpenAI's and Google's pricing pages into `key-prices.js` with the day they
were read; announced changes and reroutes take over on their dates. They need
re-reading by hand (CHECKLIST, before 2026-11-30).

### Google keys: Fast, AI Studio logs, why a reply ended — 2026-11-12

Settled in [D383](SUMMARIZE.md#d383). A Google card has Fast
(`serviceTier: "priority"`; the tier that actually ran is read from the
header or the stream's usage, and the card says when it was standard — every
live call so far was). Turns and pictures send `store: false` unless the
card's logging switch is off. A Gemini reply that ends on a safety, tool or
response failure, or a blocked prompt, says why in Google's words.

### Google keys: thinking level, model stage, baseModelId — 2026-11-12

Settled in [D382](SUMMARIZE.md#d382). A Google key sends `thinkingLevel` on
Gemini 3+ from the Chat effort control (minimal…high), the dynamic budget
elsewhere, and falls back to the budget once if Google refuses a level.
Google's `modelStatus`, and a "no longer available" refusal, are kept per
model and shown on the card. `baseModelId` is sent when the list gives one.

### Model → Keys: keys kept in `.aida/keys` as `<vendor>-<name>.json` — 2026-11-12

Settled in [D381](SUMMARIZE.md#d381). Keys from Model → Keys moved from
`.aida/apikeys/key-<slug>.json` to `.aida/keys/<vendor>-<slug>.json`, and the
id, which is also the provider name, is `<vendor>-<slug>`. The plain
per-provider key files in the same folder have no extension. An endpoint's id
is numbered past any key's. The two existing keys were moved by hand.

### Model → Keys: Google AI Studio keys through Gemini — 2026-11-11

Settled in [D380](SUMMARIZE.md#d380). Add key asks for the vendor. A Google
key (`AIza…` or `AQ.…`) is checked against `GET /v1beta/models` and becomes
the provider `google-<slug>` of type `gemini-key`: the Antigravity adapter sent to
`generativelanguage.googleapis.com/v1beta/models/<m>:streamGenerateContent`
with `x-goog-api-key` and no envelope. Billed to the Cloud billing account of
the key's project, Google AI plan credits first. Every card has a Pictures
picker for its image models; a Google card has no Fast and carries the
billing and free-tier note.

### Model → Keys: OpenAI API keys through Codex — 2026-11-11

Settled in [D379](SUMMARIZE.md#d379). A fifth Model tab, **Keys**, holds any
number of OpenAI Platform keys. Each is checked against `GET /v1/models`,
kept in `.aida/keys/openai-<slug>.json` (0600, D381), shown only by its last four, and
becomes the provider `openai-<slug>` (type `codex-key`): the Codex adapter sent to
`api.openai.com/v1/responses` with the key, billed to the key's API
organization (where a Pro plan's API credits land). Every model the key lists
is shown with a kind tag and a tick; nothing is offered until ticked. Fast is
a per-key switch (`service_tier: priority` on every turn). `generate_image`
works through a key (`/v1/images/generations`, `/edits` as multipart). A
refused key and spent credit end a turn at once with the way out.

### Pictures from Codex and Antigravity — 2026-11-11

Settled in [D378](SUMMARIZE.md#d378). A Codex or Antigravity conversation's
model gets `generate_image`; the agent makes the picture with that
subscription (Codex `images/generations` or `/edits` with `gpt-image-2`;
Antigravity `generateContent` with the server-named image model, three
one-minute tries). Pictures are saved in `.aida/uploads/`, shown between the
turn's box and its reply, and reach the model only when ticked, for the next
message. References are limited to the uploads folder.

### Endpoint names and custom headers — 2026-11-11

Settled in [D377](SUMMARIZE.md#d377). An added endpoint has a `label` that can
be changed from its edit form; its id is made from the label once, at Add, and
is what the key file, ticks and bindings go by. A Custom headers field takes
JSON that is added to every request; one named like AIDA's own replaces it.
The panel shows the label everywhere via `providerShown`; `/providers` and the
logs only count the headers.

### Tabs picker search — 2026-11-11

Settled in [D376](SUMMARIZE.md#d376). The composer's Tabs picker has a search
box above its list: every word has to match a tab's title, whole URL or id,
matches are marked, and the count reads "12 of 87". It filters in the panel,
with no new request to the browser. Hidden ticks stay attached, and the
confirm button counts them. Esc clears, then closes. Enter ticks the only
match left.

### Three test fixes — 2026-10-30

Settled in [D373](SUMMARIZE.md#d373). The Windows upload test passes a real
path (`fileURLToPath`); the ask-agent stop test stops the child only once it has
written, with a new test for a child stopped before its first word; and the two
macOS dialog-app tests get 90 s of their own, with the timed one building its
app first and sizing its deadline from how long that took.

### Scheduler List: Queue and By chat beside the caption — 2026-10-30

Settled in [D372](SUMMARIZE.md#d372). The Queue / By chat switch moved from
the Scheduled tasks head to the right of its caption, in a `manage-caption-row`;
the head keeps the title, the count and Refresh, like the other Manage lists.

### Chat List: Compact state, × for Delete, last chat, Refresh — 2026-10-30

Settled in [D371](SUMMARIZE.md#d371). `/manage` rows carry `compactions`,
`compactedAt`, `toCompact` and `compactable` (the compaction route's own
`nothing_to_compact` rule), and the Chat List's Compact is greyed out, with its
status on hover, when nothing is new since the last summary. Delete is `×` at
the right of the chips line. The session list is sorted by `chattedAt`, the
last line's time, instead of `updatedAt`, which moved on every rename or model
change; the Chat tab's picker and the Agents tab follow it too. Each Manage list
has a Refresh button.

### A CDP command brings its page to the front first — 2026-10-30

Settled in [D370](SUMMARIZE.md#d370). A page in the background may answer
nothing until it is shown, so `attachToPage` (every `cdp.mjs` command that acts
on a page), the relay's CDP transport and the Tabs reader ask the page whether
it is `visible`, with a one-second limit. A hidden page, or one that does not
answer, is raised with `Target.activateTarget` before anything else is sent. A
page already showing is left alone. The probe that asks which tab is in front
and the dialog guard do not raise.

### Agents are compacted after each task — 2026-10-30

Settled in [D365](SUMMARIZE.md#d365). When an `ask_agent` call ends `done`,
the agent compacts that conversation, with its own model, or with the one that
answered when it has none. The parent gets its answer first. A call made while
that summary is being written waits for it. This completes D361 to D365.

### A failed turn can continue on another model — 2026-10-30

Settled in [D364](SUMMARIZE.md#d364). A failed turn offers **Continue with
[model]** beside Try again, on any failure from the model's side. Continue
switches the conversation's model as Apply does, then asks again, or says
"Continue from where you stopped." when part of the reply was already written.

### Scheduled prompts choose their model, or go alone — 2026-10-30

Settled in [D363](SUMMARIZE.md#d363). A prompt task can be sent with a model
of its own, for that task only, or with the conversation's (the default).
**Prompt only** sends just its text, with no instruction, history, memory,
skills or tools, and the reply still lands in the conversation. The model's
own `schedule_task` can't set either.

### Agent rows say their conversation and model — 2026-10-30

Settled in [D362](SUMMARIZE.md#d362). Under each Agents row, before the flag,
a line names the conversation and the model it answers with, including what
"its own model" is now. The tab redraws when an attached conversation's title
or model changes on any device.

### Agents can be switched off — 2026-10-29

Settled in [D361](SUMMARIZE.md#d361). Each Agents row has an on/off tick. An
agent that is off stays in the list, greyed out with its settings, and isn't
offered to the model. The other rows keep their `#aN` names. This is the first
of D361 to D365: the agent line, scheduler model and prompt only, Continue
with another model, and auto-compact after an agent task.

### Hover tooltips on the Agents tab and the Chat List — 2026-10-29

Settled in [D360](SUMMARIZE.md#d360). On hover, the Agents tab's conversation
and model pickers and the Chat List's model picker show their full text. "Its
own model" names the child's current model. The effort and cache pickers name
the model they apply to. The Chat List doesn't redraw a model cell while it's
hovered or focused.

### A compaction record names the model that wrote it — 2026-10-29

Settled in [D359](SUMMARIZE.md#d359). The summary was already written with the
conversation's own model, but the record named the provider's current default
instead. It now names the model that was asked. Earlier records keep their old
label.

### A stale web-panel page reloads itself — 2026-10-28

Settled in [D358](SUMMARIZE.md#d358). A web-panel request refused `403
csrf_failed` reloads the page, as a 401 does: a newer sign-in in another tab
had replaced the shared cookie while this page kept its old token.

### A CLI's sign-in comes in only by Refetch — 2026-10-28

Settled in [D357](SUMMARIZE.md#d357). Reading a subscription and Connect never
copy a CLI's credential file; a CLI file alone is not "connected". A refused
Codex refresh is an error (`signin_expired` on a turn), and the refresh token
is never sent as a bearer.

### Refetch greyed without a CLI — 2026-10-28

Settled in [D356](SUMMARIZE.md#d356). `GET /subs` says whether each CLI file is
on the machine (`cliFileFound`). Without it, the card's Refetch is greyed out
with "No ~/.codex/auth.json on this machine" (or Claude's file).

### Refetch only onto the same account — 2026-10-28

Settled in [D355](SUMMARIZE.md#d355). Refetch copies a CLI's tokens onto a card
only when the CLI is signed in as the card's own address. It is refused for
another address, an address it can't find out, or one that is already another
`#mN`. Claude's address is asked of Anthropic with the file's own token. To
switch accounts, sign out first.

### Codex Connect works — 2026-10-28

Settled in [D354](SUMMARIZE.md#d354). Connect on the OpenAI Codex card signs in
on OpenAI's page. The agent listens on 127.0.0.1:1455 only while the sign-in
waits, and gives the port up to a `codex login` that asks. It uses the Codex
client's id, PKCE and state. It never copies `~/.codex/auth.json`; that is
Refetch. Not yet seen against the live server.

### The Chat List compacts in place — 2026-10-28

Settled in [D353](SUMMARIZE.md#d353). Compact in Manage → Chat List runs on
the agent (`POST /sessions/:id/compact`) and opens nothing. While a
conversation is being compacted, its button is Stop.

### An amber dot while compacting — 2026-10-28

Settled in [D352](SUMMARIZE.md#d352). In the Chat List, a conversation being
compacted on any device has an amber dot and reads "compacting now".

### Compact, model, effort and cache in the Chat List — 2026-10-28

Settled in [D351](SUMMARIZE.md#d351). Each conversation in Manage → Chat List
has Compact, which opens the conversation and compacts it there, and its
model, effort and cache length to change in place, saved at once.

### New agents are created by default — 2026-10-27

Settled in [D350](SUMMARIZE.md#d350). `add_agent` creates a new conversation
unless the user asks for an existing one. Attaching on the model's own
judgement is in CHECKLIST.md.

### Add account in the Subscriptions header — 2026-10-27

Settled in [D348](SUMMARIZE.md#d348). It is one button in the header, with a
menu of the signed-in subscriptions, and is hidden on the web panel. The three
registry tests that read the real `.aida/subs` now run on a throwaway home
([D349](SUMMARIZE.md#d349)).

### Add account beside Sign out — 2026-10-27

Settled in [D347](SUMMARIZE.md#d347). On a subscription's card, Add account
is in the header next to Sign out. The web panel hides it with the rest of
that row.

### Subagents: final answer fitted to the room; update and remove — 2026-10-23

Settled in [D342](SUMMARIZE.md#d342). `ask_agent` returns only the
subagent's final answer, and measures it against the room left in the asking
turn's window. When it doesn't fit, the start and end come back with the
`.md` path and both counts. `add_agent` takes a `mode` and creates even when
`conversation` is also filled. `update_agent` repoints a row or changes its
model, and `remove_agent` takes a row off the tab. Neither renames or deletes
a conversation.

### A subagent's reply is never cut — 2026-10-23

Settled in [D341](SUMMARIZE.md#d341). `ask_agent` returns the child's whole
reply (the 8,000-character `replyChars` cap is gone). A reply over 30,000
characters is also saved whole as a `.md` file in the asking conversation's
`agent-replies/`, and its path comes back as `replyFile`.

### CVE-2026-111497 (Node's Brotli decoder) closed — 2026-10-23

Settled in [D340](SUMMARIZE.md#d340). The agent's JSON parser no longer
inflates request bodies (it ran before auth, and reached the decoder from
another machine with `host: 0.0.0.0`), and the agent runs on Node 26.12.1.
Other machines running AIDA still need Node 22.23.4 / 24.22.1 / 26.12.1 or
later.

### The messages chip on each task, in Scheduler List — 2026-10-20

Settled in [D339](SUMMARIZE.md#d339). Each task in Manage → Scheduler List
starts its bottom line with the "N messages" chip from Chat List, opening its
conversation on the Conversation tab.

### A rail dot's balloon is drawn over the transcript — 2026-10-20

Settled in [D338](SUMMARIZE.md#d338). The hover scale had trapped the balloon's
`z-index` inside the dot, so command cards covered the balloons of the two left
rails. The hovered dot is now lifted (`z-index: 11`).

### A chip to the conversation itself, in Chat List — 2026-10-20

Settled in [D337](SUMMARIZE.md#d337). Each row in Manage → Chat List has a
"N messages" chip, before "agents" and "tasks", opening the conversation on its
Conversation tab.

### The web panel is at least 360px wide too — 2026-10-20

Settled in [D336](SUMMARIZE.md#d336). The 360px minimum of D334 now applies on
the web as well. A phone narrower than that pans sideways; the page still never
scrolls up and down.

### A task's kind stays inside its row — 2026-10-20

Settled in [D335](SUMMARIZE.md#d335). In Manage → Scheduler List, a task's
kind (`Command · every …`) wraps under the conversation's name when both do not
fit, instead of squeezing the name and running out of the row.

### The side panel is at least 360px wide — 2026-10-20

Settled in [D334](SUMMARIZE.md#d334). `body.panel` has `min-width: 360px`;
dragged narrower, the panel scrolls sideways (on `html`) instead of squeezing.
The web panel on a phone is left at the phone's width.

### Dialogs from AIDA's CDP commands are answered — 2026-10-19

Settled in [D333](SUMMARIZE.md#d333). An alert, confirm, prompt or "Leave
site?" opened by `cdp.mjs eval` or `upload` is answered at once (OK or Leave by
default; `--dialog dismiss` for Cancel), and for 15 s after by a guard on that
tab. A dialog opened with nothing attached can't be closed over CDP; the command
says the page is blocked within 3 s.

### The model can read and change tasks — 2026-10-19

Settled in [D330](SUMMARIZE.md#d330). With the Scheduler tick on, the model
also gets `list_tasks` and `update_task`. Changing a command's text, shell or
time switches it off; only you can turn a command on.

### Manage → Files, and Windows tests pass — 2026-10-17

Recorded after the fact.
- [D331](SUMMARIZE.md#d331): Manage has a Files tab for `.aida/uploads`, with
  preview, a one-use download link, copy path, and Delete that hides.
- [D332](SUMMARIZE.md#d332): `npm test` passes whole on the Windows PC.

### Your own command card opens while it is last — 2026-10-16

Settled in [D329](SUMMARIZE.md#d329). A Rerun or scheduled command's card is
open, box and card, while its line is the latest row. It folds like any box
once something is said after it.

### Attachments: one flow, both panels — 2026-10-16

Settled in [D328](SUMMARIZE.md#d328).
- **Uploads:** a pasted picture (and Image…, and both captures) is uploaded
  from the side panel too, as base64 through the worker.
- **Previews:** every picture and text attachment has a preview button that
  opens a blob in a new tab, with text always opened as plain text. A file with
  no blob is previewed through `/files/preview`, the one route that returns
  contents: attached paths only, pictures and text only, 10 MB at most.
- **Tags:** an image's tag puts its line back in the draft.
- **Tests:** the Codex tests no longer read the real `.aida`.

### Markdown: anchors, footnotes, colour and diagrams — 2026-10-16

Settled in [D327](SUMMARIZE.md#d327). All six parked Markdown items are done:
- heading anchors, with `#section` links within a message;
- Setext headings;
- hard line breaks;
- syntax colour by `syntax.js`;
- footnotes and reference links;
- Mermaid diagrams, drawn in a sandboxed frame and shown as an image.

The extension needs reloading for its new `sandbox` entry.

### Claude's hour-long cache, by model — 2026-10-16

Settled in [D326](SUMMARIZE.md#d326). The 5m / 1h switch shows only on
`claude-sonnet-5-5`, `claude-opus-5-5`, `claude-haiku-5-5` and
`claude-fable-5-1`, the models measured reading their cache (D325). Other models
hide it, and a stored hour is not sent to them. Add a model to
`CACHE_TTL_MODELS` in `claude.js` once it is measured.

### Claude cache, measured live — 2026-10-16

Settled in [D325](SUMMARIZE.md#d325). `ttl: "1h"` is accepted on the
subscription with no beta header, written as an hour and read back.
`claude-opus-5` read its cache 0 of 9 times; Sonnet 5.5 (9 of 9), Opus 5.5,
Haiku 5.5 and Fable 5.1 (2 of 2 each) read every time. That is backend-side, limited to the older model,
and still on watch.

### No standing failure on macOS — 2026-10-16

Settled in [D324](SUMMARIZE.md#d324). `coveredByCapture` split a Windows path
with the platform's `basename`, which off Windows does not split on `\`. The
full suite on macOS now has no failures.

### Browse's dialog comes to the front — 2026-10-16

Settled in [D323](SUMMARIZE.md#d323). On macOS the file dialog is asked by a
small app, "AIDA Files", that `open` launches in front, with no Automation
permission. On Windows it opens on the pointer's screen and taps Alt for the
foreground when it is refused. Not yet tried on screen on either machine.

### A turn ends after its record — 2026-10-16

Settled in [D322](SUMMARIZE.md#d322). The last record of a turn is written
before the turn is marked ended, so a reader coming back on "done" gets the
whole reply. This fixes the intermittent `turn-written` failures.

### A scheduled command shows its card — 2026-10-16

Settled in [D321](SUMMARIZE.md#d321). A scheduled command still runs in a window
you can see, but its output and exit code are copied back and written into the
conversation as your line with a Rerun-style card, which the model reads. It no
longer asks for approval, and it waits for a free conversation. Not yet tried
in a real window, and the PowerShell wrapper is untested on Windows.

### New in the middle of a turn — 2026-10-16

Settled in [D320](SUMMARIZE.md#d320). New now lets go of the running turn the
way opening a conversation does (`leaveLiveTurn`), so the new conversation's
box works and the old turn carries on in its own.

### An attached file says its name — 2026-10-16

Settled in [D319](SUMMARIZE.md#d319). The line a file attaches is
`<path> (<name>) · size · .ext`, so an upload stored under a hash keeps its
name. The read hint no longer names PowerShell's Get-Content.

### Rerun on every command — 2026-10-15

Settled in [D318](SUMMARIZE.md#d318). Every finished command card has Rerun
beside Summarise. The agent runs the recorded command again in the
conversation's folder, with no model call and the click as the approval, and
writes it as the user's own line, which the model reads on the next turn.

### Codex announces its connection retries — 2026-10-15

Settled in [D317](SUMMARIZE.md#d317). A dropped connection to Codex now shows
"Could not reach the provider (attempt N)" and waits 0.4 s then 2 s, like the
other providers, instead of retrying twice in silence.

### Codex Refresh without the extension keeps its header — 2026-10-13

Settled in [D316](SUMMARIZE.md#d316). With no Codex extension installed,
Refresh no longer writes the 0.153.0 floor over the saved User-Agent, which had
the models list asked for as an old client. The floor is 0.160.0 and is sent,
never saved.

### Codex fallback catalog updated — 2026-10-13

Settled in [D315](SUMMARIZE.md#d315). `CODEX_MODELS` is now the backend's
current ten-model catalog (gpt-6.1-sol, gpt-6-astra, …, 272k/128k), used only
when the backend has never answered.

### Refresh fetches the subscription model catalog — 2026-10-13

Settled in [D314](SUMMARIZE.md#d314). Opening a card and both Refresh buttons
merge the backend's current list into `.aida/subs/<id>.json`. The backend
decides, hand-added models stay, new models arrive unticked and marked "new",
and retired ones go. Records made from CLI files no longer start with a
hand-written gpt-5.6 list ticked.

### The model adds agents and tasks itself, behind a tick — 2026-10-13

Settled in [D313](SUMMARIZE.md#d313). "Let the model add agents" (Agents tab)
offers `add_agent`, which attaches a conversation or creates one. "Let the
model add tasks" (Scheduler tab) offers `schedule_task` and `cancel_task`. Both
ticks are off by default and set per conversation. Command tasks the model adds
are saved off, and only the user can turn them on.

### A command that starts a server no longer holds the turn — 2026-10-13

Settled in [D312](SUMMARIZE.md#d312). A run ends when its shell exits
(`server &` no longer waits for the timeout). `run_shell` takes
`background: true` and hands back the first output and the pid, leaving the
command running. Stop kills the command a turn is waiting on.

### Chat API takes the bearer token too — 2026-10-08

Settled in [D311](SUMMARIZE.md#d311). `Authorization: Bearer <.aida/token>` or
`X-Aida-Password`, from anywhere; the token needs no password, a wrong one is
`401` outside the lock, and it wins when both are sent. `/api/` is the one
route that takes a token from the network.

### One turn per conversation; busy is told everywhere — 2026-10-08

Settled in [D310](SUMMARIZE.md#d310). A panel's send into a busy conversation
is refused `busy` (HTTP 409, socket error frame) and taken back; the picker's
dots move on `activity`; the fallback poll picks up a running turn.

### Stop reaches the starting device; Refresh covers everything — 2026-10-08

Settled in [D308](SUMMARIZE.md#d308) and [D309](SUMMARIZE.md#d309). A stopped
turn closes the starting device's stream at once. The live mark now also
reconciles this chat's turn with the agent and re-reads the models, chat
settings, left-behind commands and the open tab.

### Subscription model lists refreshed when stale — 2026-10-08

Settled in [D307](SUMMARIZE.md#d307). A ticked model missing from a
subscription's saved limits has the list fetched again (startup, `/providers`,
10-minute throttle); a fallback list is never saved. Fixes Codex models with no
Fast switch.

### Claude cache length 5m / 1h — 2026-10-08

Settled in [D306](SUMMARIZE.md#d306). A dropdown beside the rung, per
conversation, Claude subscription only; 1h sends `ttl: "1h"` on both
breakpoints. Not yet checked live that the subscription accepts and counts it.

### Magnifier wraps instead of panning — 2026-10-08

Settled in [D305](SUMMARIZE.md#d305). − / + enlarge the text and let it wrap to
the panel; no horizontal scroll or drag; buttons top left.

### "Always keep the display on" by default — 2026-10-08

Settled in [D304](SUMMARIZE.md#d304). The Setup box starts ticked; unticking is
stored as `false` and kept.

### Overview: Now and Agents — 2026-10-08

Settled in [D303](SUMMARIZE.md#d303). Overview shows this conversation's turn
(from the agent's turn list, so scheduled and API turns too), its subagent
calls, and its attached agents with their models, above the request.

### Screen on while in use; Setup's "always" — 2026-10-08

Settled in [D302](SUMMARIZE.md#d302). Display while the panel is open, a turn
runs (after 15 s, any kind) or a scheduled command waits for Allow; always,
when ticked on Setup. A parked turn and a Flow run hold only the machine. The
agent's hold (`desktop/awake.js`) now has `system` and `display` levels.

### Agents tab: "Its own model" alone — 2026-10-07

Settled in [D294](SUMMARIZE.md#d294). The first model option no longer names
the child's model, which went stale when the child's model changed.

### Chat API on the aida password — 2026-10-07

Settled in [D293](SUMMARIZE.md#d293). `GET /api/conversation-list` and
`POST /api/<chat-id>/conversation`, guarded by `X-Aida-Password` (the web
panel's password and lock), reachable from the network. A message runs as a
headless turn in the conversation; busy is `409`, not queued. Spec for callers:
[docs/aida-api.md](docs/aida-api.md).

### Screen kept on while the panel is open — 2026-10-07

Settled in [D292](SUMMARIZE.md#d292). The panel holds `chrome.power`
`display` over its own port (`aida/awake`) while it is open; closing it falls
back to a run's `system` hold or releases. One request per extension, so both
holds go through `settle` in `extension/lib/power.js`.

### Scheduler: on/off, ▲ ▼, description — 2026-10-07

Settled in [D291](SUMMARIZE.md#d291). `enabled` stops a task firing on its time
(Send now still works); ▲ ▼ reorder for display; `description` is an optional
label, never sent. The row's head is one line. The Scheduler's plan doc
(`docs/feat-scheduler.md`) is removed: [D287](SUMMARIZE.md#d287) holds its
decisions, D289–D291 the rest, and the README how to use it.

### Scheduler: #tN and drag to reorder — 2026-10-07

Settled in [D290](SUMMARIZE.md#d290). Rows are named `#t1`… by position and
dragged by that handle (pointer events, so a phone works too, or the arrow
keys). Display only, kept per conversation in browser storage.

### Scheduler: every, and commands — 2026-10-07

Settled in [D289](SUMMARIZE.md#d289). A task is `at` or `every` (standard cron,
local time, `chat/cron.js`) and a `prompt` or a `command`. A command runs the
picked shell in a window on every platform (`shell/terminal.js`), under the
shell approval settings, fire and forget, with nothing recorded.

### Scheduled tasks — 2026-10-06

Settled in [D287](SUMMARIZE.md#d287), on the branch `feat/scheduler`. A
conversation holds tasks, a prompt and a time each, sent by the agent's
once-a-second loop into that conversation; late is missed, never sent late;
one at a time per conversation; `.aida/scheduler.json`. A **Scheduler** tab
left of Overview. Not merged to `master` yet.

### A reload no longer loses a line being written — 2026-10-06

Settled in [D288](SUMMARIZE.md#d288). `reload()` leaves memory standing while
a write of that conversation is pending.

### The Skills tab hides the Capabilities list — 2026-10-06

Settled in [D286](SUMMARIZE.md#d286). `.section-list[hidden] { display: none; }`:
the list's `display: flex` had been outranking `[hidden]`.

### Codex's cache options — 2026-10-06

Closed in [D285](SUMMARIZE.md#d285): `prompt_cache_options` is refused on all
seven models, `prompt_cache_breakpoint` and `prompt_cache_retention` are unknown
parameters. Nothing to build; the cache stays best-effort.

### Antigravity's trajectory id — 2026-10-06

Settled in [D284](SUMMARIZE.md#d284). `request.labels.trajectory_id`, a UUIDv4
of the conversation (`trajectoryIdFor`), kept on the record as `trajectoryId`
by D283's rules. Accepted live on Gemini and Claude, cache unchanged.
`requestId` and the other labels are still on the checklist.

### Codex's cache key is a UUIDv7 — 2026-10-06

Settled in [D283](SUMMARIZE.md#d283). `promptCacheKey` on the conversation's
record, made from its id (`promptCacheKeyFor`), written at creation or on the
next turn, never from a patch; a branch gets its own. Codex sends nothing else.

### Codex's tier, rechecked — 2026-10-06

Settled in [D282](SUMMARIZE.md#d282). The agent sends `priority` only on the
conversation's own provider and model, and only where `fastModels` offers it;
before, a subagent call on another model, or a model changed without Apply,
carried `fast` along.

### The easy checklist items — 2026-10-06

Settled in [D281](SUMMARIZE.md#d281). The Agents tab's limit is `agents.maxAttached`
from config.json, via `/health`. A subagent's reply is kept whole and its card opens at
the end; a call still has no time limit, by decision. 400, 404 and 422 get one retry
(`attemptsFor`). Codex's tier is an `x1.0` / `x1.5` dropdown beside the rung.

### On a phone Enter adds a line — 2026-10-06

Settled in [D280](SUMMARIZE.md#d280). Where the only pointer is a finger, Enter
adds a line and Send sends; the hint says so. Nowhere does the Enter that picks
an input-method candidate send.

### One retry rule for every subscription — 2026-10-06

Settled in [D279](SUMMARIZE.md#d279). The Claude subscription and Antigravity
now retry every 4xx, 5xx and dropped connection on the shared ladder; each
refreshes its token and resends once on a 401 (Claude's refresh had never run —
it tested a function instead of its answer); a daily-quota refusal is still not
waited out. Claude's fallback to Haiku is an event the panel shows beside the
reply, with the row restamped, instead of a line written into the reply.
Open: whether 400, 404 and 422 should stay retried.

### In-turn compaction keeps the cached prefix — 2026-10-06

Settled in [D278](SUMMARIZE.md#d278): K2–K4 of the D270 list. Past half the
window a result is halved once (then, if still needed, sent once to the fixed
800 characters) instead of again every round; by budget, aged results are
condensed three at a time; Codex compacts against its model's own window.

### Codex Fast mode — 2026-10-06

Settled in [D277](SUMMARIZE.md#d277). Fast is `service_tier: "priority"` —
`"fast"` is refused with HTTP 400 — and was faster in four pairs of four. A
Fast switch per conversation sits in the model row for the models the backend
offers it on; Overview names it. Which tier actually ran cannot be shown: the
completion echoes `"default"` either way.

### Prompt caching by the order of the prompt — 2026-10-06

Settled in [D276](SUMMARIZE.md#d276). The system prompt is instruction →
skills → working directory, then memory → conversation summary, so a memory
change no longer re-reads the skills. Claude marks the end of the stable part
with a second five-minute breakpoint. Codex reads its cache count (the field
is `input_tokens_details`, and was misread), banks it across rounds and sends
`prompt_cache_key`; its API-key path no longer throws. Antigravity reports
`cachedContentTokenCount`. Overview draws the system as its parts with the
breakpoints, and a `cache` line. Open: `claude-opus-5` on the subscription
reads its cache about one time in four whatever is sent, where Sonnet reads it
every time.

### The official clients' request fields — 2026-10-06

Settled in [D275](SUMMARIZE.md#d275). Detection now writes the captured user
agents — Codex's `unknown` terminal, Claude's `axios/1.15.2` profile call — and
the stored records were re-recorded, so all four headers sent are the captured
ones. The billing line is `2.1.289.81d` (the suffix is derived from the first
message; AIDA keeps a fixed one). Antigravity sends the IDE's envelope fields,
the conversation as a 64-bit `sessionId`, and a Claude model's `thinkingLevel`
from its name with budget 0. Open work is tracked in [CHECKLIST.md](CHECKLIST.md), by
category, one commit per category.

### OpenRouter caches the prefix, keyed by the conversation — 2026-10-06

Settled in [D274](SUMMARIZE.md#d274), from the branch
`feat/openrouter-prompt-caching`. An OpenRouter turn in a conversation sends
the conversation's id as `session_id` in the request body, and a top-level
`cache_control: { type: 'ephemeral' }`. Cache reads and writes are normalized
and banked into `turnCached` and `turnCacheWrite`, and the gateway no longer
counts them twice.

### Claude caches its prefix, and its system prompt arrives — 2026-10-06

Settled in [D271](SUMMARIZE.md#d271), from the branch
`claude/gallant-fermat-9h7x4c`. Claude requests carry a top-level
`cache_control`; measured live, the second request reads the prefix back from
the cache. Checking it showed the **system prompt had never reached the model
on the subscription**: the billing line was prefixed to the system string, and
the backend drops that block whole. It is now its own block. `prompt_tokens`
counts the cached parts too, so the context meter and auto-compaction stay
true.

### Overview reports the request a turn sends — 2026-10-06

Settled in [D270](SUMMARIZE.md#d270). The preview carries the conversation's
rung. Codex and Claude build their bodies from `describe()`, as Antigravity
does. Claude's billing line shows in Overview's system text. The subs store no
longer writes `medium`, and the three stored rungs were removed. The remaining
prompt-cache findings in D270 are not yet acted on; the Claude one is settled
in D271.

### Transcript zoom, focus after a switch, and the host label — 2026-10-05

Settled in [D269](SUMMARIZE.md#d269). − / 100% / + at the transcript's top
right (and Ctrl/⌘ + wheel) magnify it at its 100% width, so it pans by drag,
touch or trackpad. Choosing a conversation now focuses its name box; the sync
waits only while a rename is typed, not on focus. `#model` is `#agentHost`.

### Tabs picker rows lose their minimum height — 2026-10-05

Settled in [D268](SUMMARIZE.md#d268). `#tabList .popover-item { min-height: 0; }`
lifts the 32px floor for the Tabs picker only; other popovers keep it.

### Flow reads ChatGPT's current layout — 2026-10-05

Settled in [D267](SUMMARIZE.md#d267). New reply and answer-body selectors,
and composer, Send and Stop taken as the first match on screen, because
ChatGPT keeps a hidden composer ahead of the visible one. **A full Flow run on
ChatGPT is still to be watched to completion** — the live checks so far are
read-only.

### Subagents run together, and an agent with no instruction can be given one — 2026-10-04

Settled in [D266](SUMMARIZE.md#d266). A round's `ask_agent` calls start at once
on every road and come back in the order asked; commands stay in turn, now on
local models too. The same conversation twice in a round is `busy`, and a round
over the cap waits for its own siblings. In the Agents tab a conversation with
no instruction of its own is flagged, and ↻ beside × drafts one from what it
has done.

### Any conversation can be a subagent of another — 2026-10-02

Settled in [D265](SUMMARIZE.md#d265). The Agents tab, left of Overview, lists
other conversations, each with "its own model" or one picked from the chat
picker's list. The parent's model is offered `ask_agent` and calls it on its own.
The call is a turn in the child, and only the reply comes back. Free children
only (`busy` otherwise), depth one, never more tools than the parent, at most
three running at once. A child's approvals are put to the parent's readers.

### machine-facts is off until ticked — 2026-09-30

Settled in [D264](SUMMARIZE.md#d264), reversing that part of D263. Neither
variant has an `auto` block, and the shipped `config.json` no longer names them
under `skills.chat` — that entry alone had kept them on for every model. A tick
in a conversation turns it on for any model with tools; the shell still picks
the variant.

### API and local models get tools and skills by default — 2026-09-30

Settled in [D263](SUMMARIZE.md#d263). Local models are offered tools unless
`tools: false` says otherwise, MiniCPM5 included against its measurement.
`browser-control` and `traffic-capture` lose the 200k window floor entirely, and
`machine-facts` is no longer pinned to LFM2.5. The one gate left is
`requiresTools`.

### A turn stopped while it was thinking can be saved — 2026-09-26

Settled in [D254](SUMMARIZE.md#d254). `PATCH /sessions/:id` accepts an empty
assistant line that carries runs **or** reasoning — the scribe's own rule —
so a conversation holding a turn stopped mid-thought can be saved again, and
Compact no longer ends in "This conversation is not being saved".

### Stop a compaction from anywhere — 2026-09-23

Settled in [D237](SUMMARIZE.md#d237). `POST /chat/compact/stop` takes the
compaction's name or the conversation's, so a device that did not start one
can still end it. A locked panel's Compact button says Stop and does it.

### Compaction locks the conversation — 2026-09-23

Settled in [D236](SUMMARIZE.md#d236). A running compaction is held in
`ctx.compactions`, named by its conversation, announced as
`session_compacting` and reported by `GET /sessions/:id/sync`. Send is
refused on every device while it runs, and Compact on all but the one doing
it. Released in a `finally`, with a ten-minute expiry behind it.

### Settings reach every device — 2026-09-23

Settled in [D235](SUMMARIZE.md#d235). The instruction, skills, tools,
short-term memory and the shared-memory switch are settings like the title and
the model: they move `metaAt` and are announced. The frame stays small, so a
moved timecode is the cue to re-read them — and opening Instruction, Skill,
Tools, Memory or Overview re-reads them too. A box being typed into is left
alone.

### The agent writes the turn — 2026-09-23

Settled in [D234](SUMMARIZE.md#d234). A turn with a `sessionId` writes itself:
the question before the first word of the answer, then the reply, its
commands and their output about once a second, and a last write carrying how
long it took and how it ended. No panel need be open. The panel no longer
saves what a turn produces — only edits, branches, compactions and renames.

### Tabs on the web panel — 2026-09-24

Settled in [D246](SUMMARIZE.md#d246). The served panel hides Page and
Selector, which need the page in front of you, and **not** Tabs, which asks
the agent over the bridge and lists the browser on the agent's machine. Same
label in both places; a missing bridge is reported when pressed rather than
pre-empted. Compact was never hidden.

### No sign-in from the web panel — 2026-09-24

Settled in [D247](SUMMARIZE.md#d247), which replaced
[D245](SUMMARIZE.md#d245)'s loopback carve-out. **Any** served panel hides a
subscription's Connect and Sign out; the extension keeps them. Signing in is
the extension's job — every provider's OAuth callback is loopback, so from a
phone it is the phone — and the web panel is for using what is already signed
in. One rule, `html[data-web] .sub-actions`, and the `data-remote` machinery
is gone. Refresh stays.

### What the official clients send — 2026-09-24

Settled in [D244](SUMMARIZE.md#d244), evidence in
`docs/user-agent-findings.md`. Claude uses three identities on three legs —
`axios/1.15.2` for token and profile, `claude-cli/2.1.280 (…)` for inference
and usage, `claude-code/2.1.280` for bootstrap — and AIDA's `authUserAgent` is
the profile one. The billing prefix lives in `config.subs.claude.billingHeader`,
stable part only, OAuth requests only. With no extension installed the
configured identity is returned whole, so Refresh cannot overwrite it with an
obsolete compiled one. Codex Connect is documented, not built: its redirect is
pinned to `localhost:1455` and Hydra refuses the agent's port.

### A transcript reads in the order it was said — 2026-09-24

Settled in [D242](SUMMARIZE.md#d242). Every message is stamped by **the
agent's** clock, once, when `writeMessage` first writes it down and never
again — the panel's clock is not trusted, which is what made six replies here
land before the question they answered. Both the store and the panel keep the
list in that order (`inTimeOrder`, one copy each side), so the record on disk
and the drawn transcript agree however a sync arrived. A line with no time
holds its place rather than floating to the top, so old conversations read
unchanged.

### One clock: conversations sync on a timecode — 2026-09-23

Settled in [D233](SUMMARIZE.md#d233). `rev` is gone. Every conversation
carries `at` (the transcript) and `metaAt` (title and model), both
`yyyyMMddHHmmss.ssss` in UTC from the agent's clock, strictly increasing. A
save names `baseAt`; the poll is `GET /sessions/:id/sync`; `session_changed`
and `session_meta` carry their stamp. A file with no stamp takes its mtime.

### Summarise in the command box — 2026-09-23

Settled in [D232](SUMMARIZE.md#d232). The turn's "Summarise N commands" is
inside the box: last in the body when open, on the right of the summary line
when shut, moved on `toggle`. The class is `tool-summarize` everywhere, and
its small size finally applies.

### The live mark's log — 2026-09-23

Settled in [D231](SUMMARIZE.md#d231). Hovering the live mark shows a balloon
with the state and the last 20 connection steps and live updates, timestamped,
and it updates while it is open. Heartbeats are not logged.

### Copy on every code block — 2026-09-22

Settled in [D230](SUMMARIZE.md#d230). Every `.md-pre` has a Copy button at its
bottom right that copies the block's own text. `copyText` falls back to
`execCommand('copy')` outside a secure context. That fixes copying on the web
panel over plain http, where the message Copy had always said "Blocked".

### Send is the signal — 2026-09-22

Settled in [D229](SUMMARIZE.md#d229). Send saves the question immediately, so
the other devices show it through `session_changed`. After the save lands, the
turn starts and the agent sends `turn_started` to that conversation's watchers.
An idle device catches up and streams the reply.

**Verification:** live with two contexts. The question showed on the second
device in 141 ms, and it streamed the reply from 143 ms while the sender was
still receiving it.

### The command box folds — 2026-09-22

Settled in [D228](SUMMARIZE.md#d228). The box is a `<details>` holding the
nested bordered cards. It's open while the turn runs and shut after. Its line
reads `N commands · running: <cmd>`, `N failed` or `all exit 0`. Picking up a
finished turn no longer writes the snapshot's thinner runs over the record,
which had been erasing outputs and exit codes.

**Verification:** live. The line tracked a turn with an `exit 3`. The box shut
at the end and still read `1 failed` after a reload, and the runs on disk kept
their outputs and exit codes.

### The launchers install `ws` — 2026-09-22

Settled in [D227](SUMMARIZE.md#d227). `start-aida.ps1` and `start-aida.sh`
include `ws` in the package list that decides whether `npm install` has run.
`launcher-dependencies.test.js` holds every agent dependency to both lists.

### A turn's commands are one bordered box — 2026-09-22

Settled in [D226](SUMMARIZE.md#d226). `toolGroup(wrap)` holds every command
of a turn, before the reply. The live, picked-up and reread paths all use it,
and round bubbles with nothing in them stay hidden while the turn runs. A
finished turn is redrawn once from its record (`settle()`), so every device
ends on the same shape. That also stops an in-place sync from drawing the
record under a just-finished live turn.

**Verification:** live. During the run, all commands were in one box. The
sender and a follower ended identical, with no duplicates, and a reload gave
the same shape.

### A rename or a model pick reaches every device — 2026-09-22

Settled in [D225](SUMMARIZE.md#d225). A PATCH that changes a conversation's
title, provider, model or effort sends `session_meta` with the values to every
ready socket except the writer's. Every device updates its list. The device
with that conversation open also updates its name box (unless you're typing in
it) and its model picker. `GET /sessions/:id/sync` carries the same four fields
for panels on the poll.

Starting or deleting a conversation reaches every device the same way
([D258](SUMMARIZE.md#d258)): `sessions_changed` `{ id, change }`, to every ready
socket but the writer's, and the panel re-reads its list, keeping the open
conversation unless it is the one deleted. A panel that could not hear it —
on the SSE fallback, or with its socket down — catches up from the sync mark
in the chat header, which re-reads the working dots and the list before the
transcript ([D259](SUMMARIZE.md#d259)).

**Verification:** three contexts on the web panel. The rename and model pick
reached the same-conversation device in 55 to 60 ms and the other-conversation
device's list in 55 ms, with its name box and picker untouched. A device on the
poll caught the rename in 2 s.

### A sync glides to what the other device said — 2026-09-22

Settled in [D224](SUMMARIZE.md#d224). The in-place sync redraw and a stale-save
merge (now redrawn in place, not rebuilt) end on `catchUpSoon()`. It glides
to the end when you're idle. If you touched the panel in the last 10 s, it
waits out the rest of that time and then glides.

**Verification:** two browser contexts. An idle B glided the moment A's
message landed. An active B glided exactly 10 s after its wheel, with no
instant jump in a trace of every scroll write.

### After Send the transcript follows the turn — 2026-09-22

Settled in [D223](SUMMARIZE.md#d223). Send jumps to the end and clears the
reader clock. Every turn event and paint then follows to the latest, tool
blocks included. Scrolling, clicking or typing anywhere in the panel pauses
this for 10 s (capture-phase listeners on the document). After the pause, the
working line's tick glides back even when nothing new arrives.

**Verification:** live on the web panel. Send took the view from 4,791 px above
the bottom to 0. It stayed there through thinking and output. A wheel up
mid-run was left alone for 10.7 s, then the view returned during a silent sleep.

### A finished turn always shows its duration — 2026-09-22

Settled in [D222](SUMMARIZE.md#d222). The turn's `finish()` writes the duration
onto the last bubble of the turn that is still on screen. Before, only `done`
and `ended` did, so a device that attached after the turn finished, or a reply
that ended on a command, was left with no duration until the next redraw.

**Verification:** a two-context probe. The previous panel left the follower
empty in 1 run of 4; with the fix, 7 of 7 runs were right on both sides.

### A running turn always shows it is running — 2026-09-22

Settled in [D221](SUMMARIZE.md#d221). A turn ends in a working line that
ticks every second: what it is doing (`Waiting for the model`, `Thinking`,
`Writing`, `Running <command>`, approval, retry) and how long the turn has run.
Gemini thinks on only some rounds, so this is what makes a quiet round look
alive. A following device counts from the agent's `startedAt`, using the
snapshot's `now` so a different clock doesn't matter.

**Verification:** live on the web panel with two browser contexts and a
two-command Codex turn. Every phase showed, the line stayed last in the log
and was removed at the end, and the follower's total matched the sender's.

### One conversation on two devices — 2026-09-22

Settled in [D216](SUMMARIZE.md#d216). Transcript saves carry `baseRev`, and a stale
one gets 409, then a merge by message id and one resave. An idle panel polls
`GET /sessions/:id/sync` every 3 s and reopens the conversation when it moved,
which also streams a reply the other device is getting. A picked-up turn no
longer draws its reply twice.

**Verification:** 10 tests in `session-sync.test.js`. Live with two browser
contexts: B showed A's message after about 2 s, and a frozen, stale B sending
after A kept both pairs in order.

**Open:** two local-model turns at once crash the agent (Vulkan
`ErrorDeviceLost`). Local generation needs a queue.

### The web panel on a phone — 2026-09-22

Settled in [D215](SUMMARIZE.md#d215). The served copy gets a viewport tag
(zoom locked, `viewport-fit=cover`, `interactive-widget=resizes-content`), is
sized to the visual viewport through `--aida-vh` so iOS's keyboard does not
cover the composer, pads for safe areas, uses 16px typing fields on touch
screens, and is a centered 720px column on wide screens. All of it is under
`html[data-web]`, so the extension is unchanged.

**Verification:** a test that the served page declares the viewport and the
extension's page does not. Live, emulated at 390×844, 412×915 and 1440×900,
with screenshots checked. **Not covered:** a real on-screen keyboard. Headless
Chrome has none, so keeping the composer above it needs checking on a real
phone.

### Files and images from another computer — 2026-09-22

Settled in [D213](SUMMARIZE.md#d213). In the web panel, **Browse…** uses the
browser's own file picker and uploads, and **Image…** and a pasted picture are
uploaded too. Up to 1 GB each, streamed as the request body rather than base64
in JSON. Everything lands in one flat folder, `.aida/uploads/`, as
`yyyyMMdd-HHmmss-<hash>.<ext>`, and `.aida/uploads/index.json` maps
`{ stored name: uploaded name }` beside them. The tags show the original name, and the tags and
draft lines point at the stored path, so the model reads it through the shell
like any other file. The server's `requestTimeout` is an hour. The extension is
unchanged.

**Verification:** 12 tests in `uploads.test.js`. Live over the Wi-Fi address,
in headless Chrome signed in to the web panel: a text file, a PNG and a 300 MB
file (2.5 s, digest matching `sha256sum`) were stored under time-hash names and
listed in the index. A 1.1 GB file was refused in the page, and by the agent
(413 in 4 ms, nothing written) when curl skipped the page. A real mouse click on
Browse… opened the browser's chooser, and the agent logged no `file_pick`.
**Not covered:** no
turn was sent with the upload, and pasting was not driven (it shares
`keepImage` with Image…). Uploads belong to no conversation, so deleting one
removes none; nothing yet cleans the folder.

### A capture no longer breaks what it cannot decrypt — 2026-09-22

Settled in [D212](SUMMARIZE.md#d212). A program with its own trust store, or a
pinned certificate, used to fail every call for as long as a capture ran. Two
modes now. **Left running:** `proxy/passthrough.py` passes a host through
untouched once its client refuses the certificate. The first call is lost and
later ones work, and `status` lists the hosts. `--skip RE` does the same from
the first connection. **Relaunched:** `capture.mjs run -- COMMAND` (or the
variables from `env`) starts a program trusting the capture through
`NODE_EXTRA_CA_CERTS` and a roots-plus-authority bundle, so it is decrypted.

**Verification:** 25 capture tests. Live, with a renamed `node.exe` under
`--app`: plain, the first fetch failed and the next two answered 200; under
`run`, a fresh host was decrypted with its header in `capture.log`. `--skip`
answered on the first call, and after `stop` the store held no mitmproxy CA and
no mitmdump ran. Not covered: Python `requests` and Git under `run`, only Node
was driven.

### A page is given files, and never a dialog — 2026-09-20

Settled in [D206](SUMMARIZE.md#d206). Clicking an `<input type="file">` opened a
Windows dialog no CDP command can close, and assigning a path to `input.value`
is forbidden by the spec, so there was no way through the page at all.
`cdp.mjs upload` goes underneath it with `DOM.setFileInputFiles`, by
`--selector` or by `--click`; every attach turns
`Page.setInterceptFileChooserDialog` on, so no command can leave a dialog on
screen, and it reverts by itself when the socket closes. `cdp.mjs dismiss`
closes one that is already up, through UI Automation rather than keystrokes.

### Attach opens the machine's file dialog — 2026-09-20

Settled in [D205](SUMMARIZE.md#d205). A browser file input hands back a name with
no directory, so the dialog is the agent's: `POST /files/pick` opens a WinForms
`OpenFileDialog` with `Multiselect` and answers with the same metadata
`/files/stat` does. **macOS too, since [D207](SUMMARIZE.md#d207)**: `pick.sh`
and `pick.applescript` beside `pick.ps1`, where the whole dialog is `choose
file` and the interesting part is building JSON in AppleScript so a filename
containing a newline, a quote or a backslash arrives whole. Verified live on macOS 2026-09-21: the panel in front, one path and five ⌘-clicked paths back through the whole chain in order, and Cancel answering in 4.9s as `cancelled: dismissed` — the time is the assertion, since a cancel that was not re-raised would have opened a second panel instead of returning. Linux has no arm
and `picker_unsupported` is a first class answer — the typed box stays for it,
and for a path already in hand.
Several files land as one line each, and pressing a file tag again checks the
file — putting its line back, or removing the tag when the file has gone, the
way a selector tag behaves. The folder is remembered in `panel.json`; a
dismissal is a 200.

### A skill's floor is measured against the conversation's model — 2026-09-17

Settled in [D202](SUMMARIZE.md#d202). Both Overview and the real turn gated skills
on `provider.contextTokens` — the model the provider is pointed at — so a
conversation bound to a small model could be handed a skill written for 200k.
`skillWindowFor` reads the named model's window (list entry, then the adapter's
`describe({ model })` when it answers for that model), and treats unknown as
unknown. The panel now sends `model` with the preview, threaded through the
worker, and the route falls back to the conversation's binding.

### A conversation's tick turns an off-by-default skill on — 2026-09-17

Settled in [D201](SUMMARIZE.md#d201). A session's skill list used to narrow only,
so ticking `traffic-capture` did nothing while the panel drew it as ticked. A
ticked skill is now a candidate for that conversation, still bound by surface,
`disabled`, provider pin, requirements floor and shell. `/skills` reports each
skill's `chatDefault` (`config` / `auto` / `null`) and the boxes start from it.

Overview's floor being measured against the provider's active model was closed
the same day in [D202](SUMMARIZE.md#d202).

### Antigravity: Claude and GPT-OSS get the request the IDE sends — 2026-09-17

Settled in [D200](SUMMARIZE.md#d200). Claude through Antigravity failed on every
message — sized with the *provider's* active model's output ceiling rather than
the turn's — and, once that was fixed, on every tool loop: empty text parts and
fragmented thinking replayed as blocks Anthropic refuses. The body now carries
`thinkingConfig` from the per-model `thinkingBudget` the backend publishes, with
no `temperature` beside it; thought runs are joined at replay and a signature
ends a run. Verified live on two Claude and two Gemini models through the real
shell tool.

**Open:** GPT-OSS mostly answers `MODEL_CAPACITY_EXHAUSTED` — so does the IDE —
and the backend flags `retry_model_capacity_exhausted`, which AIDA does not act
on. Retrying it is a separate decision.

### `stop-aida` actually stops it, and closes its window — 2026-09-17

Settled in [D199](SUMMARIZE.md#d199). On Windows the stopper left the launcher's
console window open **and** the agent restarted behind it. The launcher's tree is
three deep — window, supervisor, listener — and the script tested the listener's
*parent* for the window, which is the supervisor; it walks the ancestry now.
`Stop-Process -Force` reaches Node as a non-zero exit with no signal, which the
supervisor correctly reads as a crash, so the watchdog is stopped first and the
port is polled until it reads free twice rather than sampled once at 600ms.
`stop-aida.sh` needed nothing: `SIGTERM` is the one exit the supervisor treats as
stopped, and Windows has no equivalent to send.

### Ticks for Local and API, and effort only in Chat — 2026-09-17

Settled in [D198](SUMMARIZE.md#d198). A local or API model appears in the Chat
picker only once it is **ticked** on the Models tab, the same gesture a
subscription has; the list lives in `.aida/models.json`, keyed by provider, and
rides on `GET /providers` as `selected`. **Nothing is seeded** — unlike a
subscription, whose models are the point of signing in, a catalog lists what a
vendor sells. So an existing install's picker loses its local and API entries
until they are ticked, and a conversation bound to one keeps the binding and
refuses to send, exactly as an un-ticked model already did.

The tabs now read **Subs, API, Local, Web**, and the one last open is remembered
in `.aida/panel.json` beside the card folds. **Reasoning effort has left the
Models view** — it set a provider-wide default from a tab that only describes,
while Chat's control sets the rung this conversation runs at; the stored default
survives as a seed. Antigravity's stale `medium` is clamped to the rungs it can
actually send, which is what made it read "medium (not offered)" everywhere.

**Verification:** 22 tests in `model-ticks.test.js`, 13 of which fail with the
changed files stashed. One standing suite failure closed itself — the assertion
`byId.antigravity.effort === 'none'` had been failing on this machine because
the bug was reachable from the real `.aida`.

### A subscription's ticks are cleared on sign-in and sign-out — 2026-09-17

Settled in [D197](SUMMARIZE.md#d197). Reported from a fresh install: sign in and
the model does not apply until the boxes are cleared by hand. `ensureDefaultSelection`
seeds only a connection that has *never* chosen, so a previous account's tick
list was not corrected by it — it was what stopped it running. `clearSubSelection`
now runs at both edges: on the callback **before** seeding, and on logout before
the record is deleted (the store rebuilds records from CLI credential files, so
the delete alone is not enough). `models` and `limits` go; the credential and the
address stay. The **GitHub Copilot and Cursor placeholder rows are removed** —
cards that could be folded and never signed into.

**A live credential was printed by the suite again**, from `subs.test.js`'s
`withHome`, which isolated `.aida` but not `USERPROFILE`/`HOME` — the [D191](SUMMARIZE.md#d191)
trap, fixed once in another file and never applied here. Now fixed. **The exposed
Anthropic refresh token should be rotated.**

### Traffic capture is no longer about the browser — 2026-09-17

Settled in [D196](SUMMARIZE.md#d196), replacing the design below. `--mode local`
records anything already running on this machine — `--app NAME` to name
processes, none to capture every process, `--hosts` to narrow by destination,
`--system` to also point the Windows proxy setting here. Nothing is restarted
and nothing is reconfigured, so the browser-restart path and the `-ChromeArgs`
pass-through it needed are both **reverted**. The cost moved: mitmproxy's CA now
sits in the **current user's trust store** while a capture runs, removed by
`stop`, by the deadline, and by any later command once expired.

**Off by default**, alone among the shipped skills: no `auto` block, so it is
enabled only by naming `traffic-capture` in `config.skills.chat`. A capture
trusts a new certificate authority for its duration, which is not a capability a
model should acquire by being capable.

**Verification:** 18 tests; live, `--app powershell.exe` intercepted a request
that returned 200 under full certificate validation, and after `stop` the user
store held no mitmproxy CA, no mitmdump ran, and `ProxyEnable` was 0. Not
covered: `--system` end to end, and the watchdog in a shell that does not kill it.

### Traffic capture — mitmproxy as a shipped tool — 2026-09-16 (superseded by D196)

Settled in [D195](SUMMARIZE.md#d195). `proxy/capture.mjs` routes one of the AIDA
browsers through mitmproxy and records everything it sends and receives;
`capabilities/traffic-capture` documents it, the way `browser-control` documents
`cdp/cdp.mjs`. Only 19222 and 19223, and only by restarting one — `--proxy-server`
is a launch flag. The launchers gained a `-ChromeArgs` / `--chrome-args`
pass-through for it. Full bodies by default, `--redact` for the four credential
headers, files kept in the conversation workdir, a deadline enforced by both a
watchdog and every later command. **A captured browser accepts any certificate
until `stop`.**

**Verification:** 12 tests, plus a live pass on 19223 — both flags on the
browser, 5.2MB of decrypted HTTPS recorded, and after `stop` the browser back
with zero capture flags, no mitmdump, 18889 closed.

### A detached turn is picked back up — 2026-09-16

Settled in [D194](SUMMARIZE.md#d194). Switching conversations and coming back
showed "This turn ended before the reply was written" for a turn that was still
running on the agent with no subscriber. The agent was right throughout; the
panel had two faults. A cut socket ran `finish()`, which deletes the
conversation's `liveTurns` mark, and then claimed the turn was cut — a sentence
that stopped being true when the agent took ownership of turns
([D173](SUMMARIZE.md#d173)). And `openSession` attached from that map alone, so
once the mark was gone there was no way back. `openSession` now ends with
`reattachLiveTurn()` — `refreshLiveTurns()` then `attachLiveTurn()` — and a cut
records, asks the agent, and re-attaches rather than concluding. Panel-side
only; a stranded live turn is recovered by reloading the extension and opening
its conversation.

### Browser context: steps, multi-tab pick, reselect — 2026-09-16

Settled in [D193](SUMMARIZE.md#d193). The focus probe that finds "the tab in
front" bounds each tab to 1.5s, so one frozen tab no longer holds Page and Tabs
for the transport's 20s. Page and Tabs stream their steps
(`/browser/{page,tabs}/stream`, `PORT_BROWSER`): Page on a pinned balloon, Tabs
as a live log folded once the list draws. A tie between visible tabs goes to
Chrome's last-focused tab and the step says so. A pick injects into every
visible tab and the first to answer wins; a second press cancels
(`/browser/pick/cancel`), because Escape never reaches a page while the panel
has the keyboard. Clicking a selector tag reselects it (`/browser/reselect`):
tab forward, mark or clues, scroll and outline, reference back in the draft;
gone or tab closed removes the tag. **Since [D203](SUMMARIZE.md#d203) the pick
reaches every frame of those tabs**, the reference names the frame it landed in,
`CDP frames` lists them, and reselect looks in the frame it was picked in first
and then in all of them. **`CDP eval` needs no flag** ([D204](SUMMARIZE.md#d204)):
a `null` or a throw in the top frame falls through to the frames, nested
included, and `--frame` pins it for a write or to skip the search. Tabs no longer create tags.
Subscription models read images unless an entry says otherwise. Ctrl+V of a
picture attaches it when the clipboard has no plain text.

**Verification:** 13 new or rewritten tests, all failing on the previous source.
Root `npm test` 1,019 / 997 / 15 failing / 7 cancelled — failures and
cancellations identical by name to a clean checkout. Live read-only probe of
Chrome 19222 streamed every step in ~70ms.

**Unproven live:** the multi-tab overlay across two browser windows, and the
button cancel, both from the panel rather than from a script — they need 8787
restarted and the extension reloaded. The frame work of
[D203](SUMMARIZE.md#d203) was proven live end to end, including two real
third-party embeds, with the click dispatched as real browser input.

### Compaction memory persistence — verified 2026-09-11

Implemented and settled in [D192](SUMMARIZE.md#d192): compaction uses 80% of the
named model's output ceiling (floor 1,024; fallback ceiling 8,192), not its
context window. Prompt wording and automatic compaction are unchanged. Short
and long memory have no character limit; neither does a compaction's summary
record. Failed compaction memory PATCHes now show a notice. Opening a session
re-reads its JSON; ordinary get/list calls stay cached.

**Verification on this checkout:** 82/82 focused tests pass. Root npm test:
**1,010 total, 983 passing, 15 failing, 12 skipped, 0 cancelled**. The supplied
982-test baseline is historical. Unchanged HEAD (caf184d), archived separately,
reproduces 14 failures (996 total, 970 passing, 12 skipped); the fifteenth,
antigravity effort medium versus none, also reproduces on HEAD with a synthetic
subscription carrying the local effort setting. No real credential was copied
for that reproduction. These are existing header/config/environment assertions,
not compaction regressions.

**Live:** agent restarted on 8787; the user reloaded the panel, with no further
reload. Chrome 19222, dedicated session c-mtw50n2h-lych, codex/gpt-6-astra:
Compact wrote 465 characters, equal to the new compaction record. Switching to
c-mtw50n32-pvnr and back retained it. A direct JSON edit adding
“LIVE DISK EDIT VERIFIED — ” appeared in Memory on the next swap (491 chars).
Both test sessions and evidence remain available; no existing conversation was
used as test data. Automated generated-summary regressions cover 12,021 and
410,000 characters, including reopen and a fresh store.

**Recovery blocked:** c-mtw1pn8u-p4dk is absent from both this checkout's session
directory and the running agent's list. Its 12,021-character summary was not
recovered or replaced. If its JSON is supplied, PATCH compactions[0].summary into
shortMemory without a model call. Do not claim that exact live recovery passed.

**Remaining trade:** output budget does not account for remaining context room;
a nearly-full small window can still be refused. Very large summaries increase
every later system prompt. If this happens in practice, revisit prompt wording,
not a smaller truncating cap. Disk hand-edits become authoritative on opening,
not before: a save before that reload can still overwrite an unseen edit.

Local evidence: aida-temp-script/conversation-c-mtw4g1q7-ohn9/
(npm-test-final.log, targeted-tests.log, baseline-matching-config-test.log,
baseline-local-state-test.log, live-compacted-session.json,
live-edited-session.json, live-test-state.json).


Last verified: **2026-08-19**, live against a signed-in Chrome instance, and for the relay legs two.

| | Status |
| --- | --- |
| Phases 0–4 | ✅ complete — agent, auth, chat, shell+approval, two front-ends, MCP server |
| Phase 5 (delegation) | ⛔ blocked — no `codex` CLI installed |
| Phase 6 (orchestration) | ⛔ blocked — Desktop-vs-Claude-Code decision (§10.1) |
| Phase 7 / D4 relay | 🟡 works end to end; D1 and D3 blocked on no `claude` CLI. **No run has reached task completion** — §0.1 P1 |
| Chat site → shell Flow | ✅ verified live: rendered call → PowerShell exit 0 → focus restored → result in the same conversation. A result that is too big for a chat box now gets there anyway - 256 KB goes in the composer and anything heavier goes as a pasted file card, with the site's own refusals caught three ways behind that ([D137](SUMMARIZE.md#d137), [D139](SUMMARIZE.md#d139)); verified live at 200 KB and at 286,914 characters. An ordinary large paste **stays text**, because a file card takes the words out of the transcript the run reads ([D136](SUMMARIZE.md#d136)). |
| Chat surface | ✅ local weights and two hosted vendors, chosen from one dropdown; the whole outgoing **body** is visible — system, transcript and unsent draft — and the instruction editable ([D67](SUMMARIZE.md#d67), [D69](SUMMARIZE.md#d69), [D70](SUMMARIZE.md#d70), [D76](SUMMARIZE.md#d76), [D108](SUMMARIZE.md#d108)). Verified live 2026-08-15: LFM2.5 ran PowerShell from a skill and answered from stdout; OpenRouter and Agnes each answered a turn. The transcript navigates by a rail down each edge rather than by a scrollbar — your prompts on the right, AIDA's answers on the left, and an answer's dot goes to the answer rather than to the top of the work that produced it ([D107](SUMMARIZE.md#d107), [D168](SUMMARIZE.md#d168)); verified live 2026-08-18 at three prompts and at forty, and 2026-08-22 at 345px on a 64-message conversation. Context attaches as a tab, a set of tabs, or **one element you click**, which carries how to find it again after a re-render ([D112](SUMMARIZE.md#d112), [D115](SUMMARIZE.md#d115)) and sits in its own section of the attachment bar, droppable one at a time ([D125](SUMMARIZE.md#d125)); a file on the machine attaches by path, checked before it lands ([D131](SUMMARIZE.md#d131)); Delete asks first ([D111](SUMMARIZE.md#d111)). The context line counts `used / limit` and compacts itself at 70% ([D114](SUMMARIZE.md#d114)), and compaction is bounded and counted rather than a frozen label ([D127](SUMMARIZE.md#d127)) — verified live at 96% on a 1,792-token window. Attach and Compact share one bordered bar, which folds the controls onto their own row when the panel is too narrow to hold both ([D120](SUMMARIZE.md#d120), [D124](SUMMARIZE.md#d124)), and a reopened transcript still names the model that wrote each reply ([D119](SUMMARIZE.md#d119)). Any message can be quoted into the composer, copied, or branched into a new conversation that keeps the history up to it ([D128](SUMMARIZE.md#d128)). Tooltips on the panel's edges open inward ([D121](SUMMARIZE.md#d121)), and a reply that lands while you are not scrolling brings the view to it at once, tool rounds included ([D122](SUMMARIZE.md#d122), [D123](SUMMARIZE.md#d123)) — both verified live 2026-08-18. A turn now runs until the task ends or the connection drops and nothing in between: the 15s keepalive is forwarded so an MV3 worker survives a tool round, a turn still going after 15s holds the machine awake, an abnormal `stopReason` is said out loud, and a dropped port is no longer drawn as a finished reply ([D146](SUMMARIZE.md#d146)). The message cap stopped being the working limit - compaction at 70% is ([D147](SUMMARIZE.md#d147)). **A turn that fails now tries again**: every 4xx and 5xx before the first token, on a ladder short enough that retrying a bad key costs 2.4s, with the wait counted down on the turn that is waiting - and a failed turn carries a Try again that re-asks the question already at the end of the conversation rather than appending a second copy of it ([D169](SUMMARIZE.md#d169)); verified live 2026-08-23 against a stub that fails on demand, across a gateway 502, a Cloudflare 522, a challenge page served with a 200 and an empty stream. Both rails end in a dot for the newest line - a ring rather than a disc, because it is the one dot that does not stand for a message - and a rail is now shown for a conversation with anything in it rather than for one with two turns in it; the run cards are tighter and the answer is set apart from them; and Overview opens on the markdown rendered, with Source one click away and unchanged ([D170](SUMMARIZE.md#d170)); verified live 2026-08-23 at 345px on a 28-turn conversation with 87 cards. **Each round's reasoning now sits above the command it produced** rather than accumulating in the first round's block, and the record keeps every pass rather than the last one ([D172](SUMMARIZE.md#d172)); verified live 2026-08-23 on two-command turns, before and after. A *reopened* turn still shows them merged at the top, which is a change to what a run record holds rather than a fix, and is listed rather than made in passing. **The line above the composer is counted at send and carries a running total**: `/chat/count` tokenizes with the model's own vocabulary where there is one to ask and answers `null` where there is not — no estimate is ever drawn as a measurement — while `spend`, summed by the agent across every round, is kept per message so the total is derived from the archive and survives a reload, a branch and a compaction ([D173](SUMMARIZE.md#d173)). And a **third rail** marks the commands of the exchange you are reading, scoped to that exchange and following the scroll while the answers rail stays put; each dot is labelled with the *reasoning* that produced its command, falling back to the command where a round did none - and on a reread, where the record still merges a turn's working into one string, back to the commands throughout rather than putting one paragraph on every dot. Verified live 2026-08-26 at 345px: three 16px columns over a 268px log with no overflow, the commands column at 12 dots and 0 across a 40,913px transcript, and the count landing 0.15s after Send against a reply five seconds later. The hosted `in`/`out` half is verified live too, 2026-08-26 on Luna: a two-command turn is three requests, and reporting only the last understated it as 3,200 against the real 9,512 — this dialect never asked for `usage` at all, and runs its tool loop inside the adapter where the route cannot count it ([D173](SUMMARIZE.md#d173)). Every turn carries the time it was said ([D148](SUMMARIZE.md#d148)), a long run says how long it has been going ([D149](SUMMARIZE.md#d149)), and shell colour renders instead of printing as escapes ([D150](SUMMARIZE.md#d150)). A reopened turn brings back the reasoning and the commands that produced it, and a long transcript is drawn from its end with a counted control for the rest ([D155](SUMMARIZE.md#d155)) - verified live at 110 messages. A turn is written into the session at every tool round rather than at its end, so one cut by a dropped connection keeps what it ran, and a reply says how many rounds and what date it took ([D157](SUMMARIZE.md#d157)) - verified live at three rounds. **A session now keeps every line it ever held**: the transcript is an append-only archive, each compaction is a record naming the lines it covers and the compaction it was built on, and what a turn sends is derived from the two ([D163](SUMMARIZE.md#d163)) - where compaction used to empty the array and save that. A turn also keeps its *working* and sends it: reasoning, the command and its output, each condensed the moment that piece finishes streaming, folded into the message's content so a model can see what it already ran ([D164](SUMMARIZE.md#d164)). Overview finally shows the parameters - the output cap, the effort actually being sent, the thinking toggle - resolved by the same `describe()` the adapter streams with ([D165](SUMMARIZE.md#d165)). Verified live on the agent side 2026-08-21: a four-message session compacted over two of them still holds all four on disk with its group beside them, and `/chat/preview` on LFM2.5 reporting `512` out, `32,768` of window and one tool. **The panel half has not been run in a browser** - §0.2. **A turn is now the agent's rather than the request's** ([D173](SUMMARIZE.md#d173)): a disconnect means a reader left, Stop says stop by name ([D174](SUMMARIZE.md#d174)), and you can swap conversations mid-turn or close the browser entirely and pick the turn back up ([D175](SUMMARIZE.md#d175)). A command waiting on a person parks the turn rather than being denied to nobody ([D176](SUMMARIZE.md#d176)), and the machine is held awake by the agent rather than by Chrome ([D177](SUMMARIZE.md#d177)). Verified live 2026-08-25. **Delete no longer deletes.** The conversation is marked `hide: true` and kept whole in `.aida` — every line, every compaction, the instruction and the memory — while the button, the route and the dialog all still say Delete ([D180](SUMMARIZE.md#d180)). Hidden is unaddressable rather than merely unlisted, so a remembered session id cannot reopen it; the way back is to clear the flag in the file and restart the agent, which is the whole recovery surface by choice. |
| Tools on hosted models | ✅ [D72](SUMMARIZE.md#d72). A reply that meets the model's output cap is continued into the same bubble until it finishes, and the cap itself is the vendor's own rather than a flat 4,096 - refreshed from OpenRouter at startup ([D154](SUMMARIZE.md#d154)). A rate limit is waited out on the server's own terms rather than failing the turn ([D129](SUMMARIZE.md#d129)). A turn runs as many rounds as the work needs, and ends on repetition rather than on a count ([D126](SUMMARIZE.md#d126)). Verified live 2026-08-15: Luna listed the open tabs, then rewrote an `h1` and filled an input on a scratch page — confirmed by reading the DOM back independently, not from the model's account of it. |
| Launchers | ✅ Windows (`.ps1` / `.bat`) and **macOS/Linux (`.sh`)** — same five steps, same order, three stated differences ([D161](SUMMARIZE.md#d161)). Verified live on macOS 2026-08-21: Chrome on 19222 against a fresh persistent profile, the extension loaded and reloaded, the instance named `19222c` with its CDP port beside it, Setup opened, the agent detached with its real pid in `.aida/agent.pid`, `/health` reporting `relayEnabled true` and `shells: Bash (default bash)`, and `stop-aida.sh` stopping it while leaving the browser running. **Linux is unverified** — the Chrome candidates and the headless UA have a branch for it and nothing has run there. |
| Shells | ✅ **PowerShell and bash**, described rather than assumed ([D160](SUMMARIZE.md#d160)). One descriptor per shell; the platform picks the preference order and what is installed decides the answer, given twenty seconds to say so - the deadline decides whether a shell *exists*, so five was short enough for a cold `pwsh` start to read as a machine with no PowerShell on it. The tool is `run_shell` with an enum measured from the machine, and `run_powershell` still resolves to it so a stale name in a skill or a saved session cannot switch a capability off silently. A named shell that is not installed is **refused, never substituted**. Which shell ran a command is on the approval card, in the tool result and on both audit lines. Flow is pinned to one shell for a run and its setup prompt is written in that shell's language; a skill may declare `shells` and `machine-facts` is now two skills, one per shell. Screens are captured through GDI on Windows and `screencapture` on macOS. Verified live on macOS 2026-08-20: `/health` reporting bash where it reported `powershell: null`, `/exec` round-tripping `中文字 · café · 🚀` with `exit 4`, both audit lines carrying the shell, the unix skill composed and the PowerShell one left out, `/desktop/monitors` enumerating the display, and Flow refusing an absent shell before binding a tab. **No picture has been taken through `capture.sh`** — §0.1 P4. |
| Skills | ✅ one folder, per-surface scoping, and capability auto-enable ([D65](SUMMARIZE.md#d65), [D73](SUMMARIZE.md#d73)). **Gated, not rationed** ([D162](SUMMARIZE.md#d162)): a skill declares `requires`, a model that cannot meet it is refused with a reason rather than trimmed to make room, and the character budget stopped deciding anything. It had been deciding — `browser-control` reached no model at all, the 230M one and the 1.05M one alike, because it sorted last in a first-fit list. `browser-control` is also caught up with the harness it documents: six subcommands, `network`, `storage` and `frames` included, 13,221 characters — well inside the 64,000-character budget. `browser-control` reaches LFM2.5, both OpenRouter models and Agnes; MiniCPM5 and Qwen3.5 meet neither requirement and are left alone. A skill may also declare the **shells** its commands are written for, so `machine-facts` is two skills — one per shell, only ever one of them loading — and `browser-control` declares none because it runs `node` ([D160](SUMMARIZE.md#d160)). It also stopped writing the checkout path into itself: `{{AIDA_ROOT}}` is the one placeholder, and no expression language follows it. |
| Models view | ✅ **four** sources — **Web**, Local, API, and **Subs** — with the live one tinted ([D71](SUMMARIZE.md#d71)). It describes; Chat chooses. **Subs** is a subscription signed into rather than configured ([D178](SUMMARIZE.md#d178)): the first is **Google Antigravity** — named by its maker like `OpenAI Codex` and `Anthropic Claude` beside it, though the id stays `antigravity` because that is a path segment and a provider key — OAuth'd against the installed IDE, its refresh token kept `0600` in `.aida/subs/` and never in `config.json` or the extension. The tab lists the ~28 models the subscription exposes and draws live quota bars (rolling windows + per-model), refreshable on their own from a button beside the state line — the quota is spent by turns this panel never saw — **each card folded as it was left**, stored in `.aida/panel.json` rather than `chrome.storage` or the credential record, because one agent is looked at through several windows and a signed-out card has no record to hang it off ([D185](SUMMARIZE.md#d185)); absent reads as *never folded*, not as shut, so a connected card still opens on first sight — with placeholder rows for subscriptions not yet built. **A rolling window is named by the length it states**, not by where it sat in the payload: Free and Go report a single 30-day window and now read `Monthly (30-Day)` where a positional fallback used to label it `Weekly (7-Day)` — a bar that reset a month out. Plus (5-hour + weekly) and Pro x5 / x20 (weekly alone) are byte-identical to before, because their lengths were already named; a length nobody has seen is described (`Rolling (14-Day)`) rather than borrowed from a familiar one, and the endpoint-down placeholder follows the plan too instead of drawing two limits a Free account does not have. A Subs model is **selectable and answers Chat turns** ([D179](SUMMARIZE.md#d179)): Antigravity is a provider built by the registry, a checkbox per model picks which appear in the dropdown — a fresh sign-in ticks the descriptor's `defaultModels` (`gemini-3.8-flash-high`) rather than all 28, falling back to the whole list only if that model is not offered — and the adapter maps the house shape to Gemini `generateContent` (text only, `supportsTools` false for now). The **Claude consent URL now carries `state` and a PKCE challenge** ([D186](SUMMARIZE.md#d186)) — it carried neither, and Anthropic answers that with `Invalid OAuth Request — Missing state parameter` before the page is drawn. State is checked before the token request, single use, and its rejection is named on the callback page rather than reported as a token exchange that was never attempted; the page also escapes the subscription id it echoes. **The whole OAuth client is now read off the installed `anthropic.claude-code` extension** rather than copied here ([D187](SUMMARIZE.md#d187)) — client id, both endpoints and the scopes, from the same install `extension-version.js` already follows for the user agent. All four copies had gone stale or wrong at once: a mistyped client id, `claude.ai/oauth/authorize` for an endpoint now at `claude.com/cai/`, a token endpoint now at `platform.claude.com`, and the OIDC scope trio for a flow that speaks `user:*`. Resolution is recorded → installed extension → `config.subs.claude`. Claude also redirects to `http://localhost:<port>/callback`, the shape its own client uses, served from the same constant that builds the URL; everything else keeps `http://127.0.0.1:<port>/subs/<id>/callback`. **Codex's `authUrl` is the same four copied parameters and has not been run either.** The Claude leg is now correct on every value that can be read from the machine; what remains unproven is the live browser round trip itself. A sign-in can be **cancelled** while it waits: the wait is up to three minutes on something happening in another tab, so `Waiting for sign-in…` now has a Cancel beside it that drops the *watch* rather than the sign-in — the consent tab is left alone, and finishing it there still connects ([D185](SUMMARIZE.md#d185)). Failures — a revoked token, a quota exhaustion — surface as wrapping error events. Verified live on the agent: `/subs` lists Antigravity + placeholders, `login` returns a consent URL redirecting to the agent's own callback with all three scopes and `prompt=consent`, the callback answers without a token, models/quota refuse a disconnected subscription with 409. The Google calls are unit-tested against recorded shapes with a stubbed `fetch`; the browser sign-in leg is the one left to a human. **A subscription now answers a turn like any other provider**, tools and skills included: the Gemini dialect in full, the model turn replayed byte for byte because Gemini 3 refuses a continuation that has lost its `thoughtSignature` (a 400, measured live), and streaming through `streamGenerateContent` where it used to wait for the whole reply in silence ([D181](SUMMARIZE.md#d181)). Its context window and output ceiling are **read from the backend** rather than written into a catalog, which is what lets a gated skill apply — `capabilityChecks` counts an unreadable window as unmet, so a million-token model was being refused skills a smaller one gets. Verified live 2026-08-26: `run_shell` called through the real route against the live backend, exit 0, answered from the output, and `/chat/preview` offering it the same `browser-control` a hosted vendor gets. |
| Subscription identity | ✅ each subscription **writes down which client it claims to be**. `userAgent` in `.aida/subs/<id>.json`, plus `authUserAgent` for Claude, which authenticates as `claude-code` and calls the API as `claude-cli`. The record is what goes on the wire; `config.subs.<id>` is the stated default read only when the record has none; the installed client is read at **sign-in and Refresh only**, never per call; a compiled floor is under all of it. The config value is a **fallback and not a pin** on purpose — above the installed client it would make Refresh re-record the value it already had. Antigravity's header is memoised per process, so Refresh forgets it first, and its pre-existing `userAgent` override is folded into the same rule (`ideVersion` still pins which install to read). This is the header these backends end a subscription over — a 403 about permission ([D183](SUMMARIZE.md#d183)), a model list that comes back 26 long instead of 32 — so it is now editable in one line of JSON rather than only by shipping a release. A value that could not be a header (CRLF, control characters, empty) is ignored in favour of the next source down, as is a record that will not parse: a wrong setting costs the setting, not the subscription. **The trade:** a stored string names this machine's OS and CPU, so a record copied elsewhere claims the wrong platform — the D183 bug — and Refresh is the repair. |
| Chat model | ✅ **bound to the conversation**, not to the panel ([D188](SUMMARIZE.md#d188)). `provider`, `model` and `effort` live on the session record beside `instruction`/`skills`/`tools`, so switching conversation switches the model with it and two conversations hold different models at once. The turn **carries** the model: `POST /chat` names it, the route pins it once and hands the same value to every round — a tool-calling run used to re-resolve it per round, so a switch in the picker (or a second conversation on the same shared provider) moved a turn mid-flight, measured as round 1 to `gemini-3.8-flash-high` and round 2 to `claude-sonnet-4-6`. A caller that names nothing still gets the provider's own choice. A first run starts **unbound** — the picker says *Pick a model…* and the composer refuses, in one `sendRefusal` read by the button, the Enter key, the balloon and the line under the row. The instruction — *Pick a model first* — is a **balloon pinned to the model row** with `data-balloon-visible`, not summoned by hover: it is a standing condition of the conversation, so it stays up until a model is applied and comes down only then. It is pinned to the **row** because `.model-pick` is `overflow: hidden` for its border, which clips a pseudo-element out of existence — a balloon on the `select` would be set correctly and never drawn. The row carries no `role`, so the `aria-label` there does not steal the picker's accessible name; Send's `title` still carries the sentence. The line under the row keeps only what the instruction cannot say — which model a lapsed binding is still asking for — so on a first run it is absent rather than repeating the balloon. `focusChatEntry` puts the caret on the picker while the picker is what is in the way, instead of in a composer whose Enter is refused. **New** seeds from the last choice; a binding whose model is no longer offered is **held, named and blocked** rather than silently moved. Compaction and run-description go to the conversation's model too. |
| Attachments | ✅ the composer takes a file by path, checked before it lands ([D131](SUMMARIZE.md#d131)); an image in a shape that is nobody's dialect and translated per adapter, refused early for a model that cannot see ([D132](SUMMARIZE.md#d132)); and a screenshot - a dragged box or the whole scrolling page - measured in the page and taken from outside it ([D133](SUMMARIZE.md#d133)). Browser sources stay on the bar; the composer gets a paperclip. A tab is attached as its reference line only — no tag — and a selector tag finds its element again when clicked, removing itself if the element or its tab is gone ([D193](SUMMARIZE.md#d193)). A pasted picture attaches when the clipboard carries no plain text, and subscription models read images unless an entry says otherwise. |
| Desktop capture | 🟡 **on hold, at your call.** Region, active window, whole desktop and per-monitor, as a panel action and never a tool ([D134](SUMMARIZE.md#d134)). Windows goes through PowerShell and GDI, written with no P/Invoke at all because that is what Defender matches, recommending no exclusion ([D135](SUMMARIZE.md#d135)); macOS goes through `screencapture`, with three stated platform differences and one that cannot be tested for — Screen Recording permission, whose absence produces a picture of the wallpaper rather than an error ([D160](SUMMARIZE.md#d160)). Windows script side verified live including a real drag and four error paths; on macOS only `monitors` has been run, because it is the one mode that reads no pixels. The **panel-driven pass has never been run on either** - §0.1 P4. |
| Tests | **Latest, D445–D449 (to the live mark's refresh) 2026-11-20: 2,623 total, 2,609 passing, 0 failing, 14 skipped, on macOS ([D449](SUMMARIZE.md#d449)).** Previous, an agent belongs to its asker until its summary is written 2026-11-19: 2,613 total, 2,599 passing, 0 failing, 14 skipped, on macOS ([D444](SUMMARIZE.md#d444)). Previous, an agent compacts without holding up its parent 2026-11-19: 2,611 total, 2,597 passing, 0 failing, 14 skipped, on macOS ([D443](SUMMARIZE.md#d443)). Previous, drawboard steps 2 and 3 2026-11-19: 2,609 total, 2,575 passing, 0 failing, 34 skipped, on Windows ([D441](SUMMARIZE.md#d441)). Previous, drawboard step 1 2026-11-19: 2,590 total, 2,556 passing, 0 failing, 34 skipped, on Windows ([D440](SUMMARIZE.md#d440)). Previous, several pictures through a key only 2026-11-18: 2,563 total, 2,549 passing, 0 failing, 14 skipped, on macOS ([D437](SUMMARIZE.md#d437)). Previous, up to 4 pictures in one call 2026-11-18: 2,555 total, 2,541 passing, 0 failing, 14 skipped, on macOS ([D436](SUMMARIZE.md#d436)). Previous, a JPEG saved as `.png` is shown 2026-11-18: 2,543 total, 2,529 passing, 0 failing, 14 skipped, on macOS ([D435](SUMMARIZE.md#d435)). Previous, compaction in parts 2026-11-18: 2,542 total, 2,528 passing, 0 failing, 14 skipped, on macOS ([D434](SUMMARIZE.md#d434)). Previous, previews of any size 2026-11-18: 2,532 total, 2,498 passing, 0 failing, 34 skipped, on Windows ([D433](SUMMARIZE.md#d433)). Previous, Manage → Image downloads a picture 2026-11-18: 2,527 total, 2,493 passing, 0 failing, 34 skipped, on Windows ([D432](SUMMARIZE.md#d432)). Previous, "Sent for 1 turn" 2026-11-18: 2,526 total, 2,492 passing, 0 failing, 34 skipped, on Windows ([D431](SUMMARIZE.md#d431)). Previous, D427–D429 tried live 2026-11-18: 2,526 total, 2,492 passing, 0 failing, 34 skipped, on Windows ([D430](SUMMARIZE.md#d430)). Previous, `ready_images` 2026-11-18: 2,526 total, 2,492 passing, 0 failing, 34 skipped, on Windows ([D429](SUMMARIZE.md#d429)). Previous, Manage → Image lists the pictures sent to a model 2026-11-18: 2,515 total, 2,481 passing, 0 failing, 34 skipped, on Windows ([D428](SUMMARIZE.md#d428)). Previous, a picture in Manage → Image opens in a new tab 2026-11-18: 2,509 total, 2,474 passing, 1 failing, 34 skipped, on Windows; the one failing was a temporary folder Windows would not let go of (`conversation-keys`), which passes on its own, three runs of three ([D427](SUMMARIZE.md#d427)). Previous, one Reply on a ping's line and long memories fade 2026-11-17: 2,507 total, 2,493 passing, 0 failing, 14 skipped, on macOS ([D426](SUMMARIZE.md#d426)). Previous, three panel checks done live 2026-11-17: 2,505 total, 2,491 passing, 0 failing, 14 skipped, on macOS ([D425](SUMMARIZE.md#d425)). Previous, pings and commands not counted as turns 2026-11-17: 2,504 total, 2,490 passing, 0 failing, 14 skipped, on macOS ([D424](SUMMARIZE.md#d424)). Previous, the mask kept to the pixel 2026-11-17: 2,503 total, 2,489 passing, 0 failing, 14 skipped, on macOS ([D423](SUMMARIZE.md#d423)). Previous, the guide mask on OpenRouter's Gemini 2026-11-17: 2,500 total, 2,486 passing, 0 failing, 14 skipped, on macOS ([D422](SUMMARIZE.md#d422)). Previous, a mask on Gemini 2026-11-17: 2,499 total, 2,485 passing, 0 failing, 14 skipped, on macOS ([D421](SUMMARIZE.md#d421)). Previous, Manage → Image 2026-11-17: 2,497 total, 2,483 passing, 0 failing, 14 skipped, on macOS ([D420](SUMMARIZE.md#d420)). Previous, conversations open on 10 turns 2026-11-17: 2,484 total, 2,470 passing, 0 failing, 14 skipped, on macOS ([D419](SUMMARIZE.md#d419)). Previous, the model sees pictures 2026-11-17: 2,478 total, 2,444 passing, 0 failing, 34 skipped, on Windows ([D418](SUMMARIZE.md#d418)). Previous, picture size and ratio 2026-11-17: 2,466 total, 2,432 passing, 0 failing, 34 skipped, on Windows ([D417](SUMMARIZE.md#d417)). Previous, OpenRouter keys 2026-11-17: 2,459 total, 2,425 passing, 0 failing, 34 skipped, on Windows ([D416](SUMMARIZE.md#d416)). Previous, Claude draws through a key 2026-11-17: 2,443 total, 2,409 passing, 0 failing, 34 skipped, on Windows ([D415](SUMMARIZE.md#d415)). Previous, 32 agents, 4 per account 2026-11-17: 2,438 total, 2,404 passing, 0 failing, 34 skipped, on Windows ([D414](SUMMARIZE.md#d414)). Previous, memory as Markdown 2026-11-17: 2,434 total, 2,400 passing, 0 failing, 34 skipped, on Windows ([D413](SUMMARIZE.md#d413)). Previous, Manage search cleared 2026-11-17: 2,430 total, 2,396 passing, 0 failing, 34 skipped, on Windows ([D412](SUMMARIZE.md#d412)). Previous, image parameters 2026-11-14: 2,427 total, 2,393 passing, 0 failing, 34 skipped, on Windows ([D411](SUMMARIZE.md#d411)). Previous, a mask through an OpenAI key 2026-11-14: 2,417 total, 2,383 passing, 0 failing, 34 skipped, on Windows ([D410](SUMMARIZE.md#d410)). Previous, 100 reference pictures 2026-11-14: 2,415 total, 2,381 passing, 0 failing, 34 skipped, on Windows ([D409](SUMMARIZE.md#d409)). Previous, a picture plus a prompt 2026-11-14: 2,414 total, 2,380 passing, 0 failing, 34 skipped, on Windows ([D408](SUMMARIZE.md#d408)). Previous, disabled models untickable 2026-11-14: 2,410 total, 2,376 passing, 0 failing, 34 skipped, on Windows ([D407](SUMMARIZE.md#d407)). Previous, Antigravity IDE as hub 2026-11-14: 2,408 total, 2,374 passing, 0 failing, 34 skipped, on Windows ([D406](SUMMARIZE.md#d406)). Previous, Windows suite fixed 2026-11-14: 2,411 total, 2,377 passing, 0 failing, 34 skipped, on Windows, four runs in a row ([D405](SUMMARIZE.md#d405)). Previous, memory numbers and Refine 2026-11-13: 2,410 total, 2,396 passing, 0 failing, 14 skipped ([D403](SUMMARIZE.md#d403)). Previous, memory lists uncapped 2026-11-13: 2,408 total, 2,394 passing, 0 failing, 14 skipped ([D402](SUMMARIZE.md#d402)). Previous, memory limits 2026-11-13: 2,408 total, 2,394 passing, 0 failing, 14 skipped ([D401](SUMMARIZE.md#d401)). Previous, memory edit, copy and order 2026-11-13: 2,408 total, 2,394 passing, 0 failing, 14 skipped ([D400](SUMMARIZE.md#d400)). Previous, memory as lists 2026-11-13: 2,400 total, 2,386 passing, 0 failing, 14 skipped ([D399](SUMMARIZE.md#d399)). Previous, tick relabelled 2026-11-13: 2,377 total, 2,362 passing, 1 failing (the macOS dialog-app timeout, CHECKLIST; passed alone), 14 skipped ([D398](SUMMARIZE.md#d398)). Previous, shown card fits 2026-11-13: 2,377 total, 2,363 passing, 0 failing, 14 skipped ([D397](SUMMARIZE.md#d397)). Previous, made pictures in Downloads 2026-11-13: 2,376 total, 2,362 passing, 0 failing, 14 skipped ([D396](SUMMARIZE.md#d396)). Previous, token refusals in words 2026-11-13: 2,372 total, 2,358 passing, 0 failing, 14 skipped ([D395](SUMMARIZE.md#d395)). Previous, scheduler aside lines 2026-11-13: 2,366 total, 2,352 passing, 0 failing, 14 skipped ([D394](SUMMARIZE.md#d394)). Previous, shown previews covered 2026-11-12: 2,346 total, 2,332 passing, 0 failing, 14 skipped ([D393](SUMMARIZE.md#d393)). Previous, show_files 2026-11-12: 2,344 total, 2,330 passing, 0 failing, 14 skipped ([D392](SUMMARIZE.md#d392)). Previous, key card balloons 2026-11-12: 2,325 total, 2,311 passing, 0 failing, 14 skipped ([D391](SUMMARIZE.md#d391)). Previous, pack_files and Downloads 2026-11-12: 2,323 total, 2,309 passing, 0 failing, 14 skipped ([D390](SUMMARIZE.md#d390)). Previous, chat caps lifted and run logs 2026-11-12: 2,297 total, 2,283 passing, 0 failing, 14 skipped ([D389](SUMMARIZE.md#d389)). Previous, key model type filter 2026-11-12: 2,286 total, 2,272 passing, 0 failing, 14 skipped ([D388](SUMMARIZE.md#d388)). Previous, key model windows 2026-11-12: 2,285 total, 2,271 passing, 0 failing, 14 skipped ([D387](SUMMARIZE.md#d387)). Previous, chat Settings text fallback 2026-11-12: 2,280 total, 2,266 passing, 0 failing, 14 skipped ([D386](SUMMARIZE.md#d386)). Previous, chat Settings and ticks by use 2026-11-12: 2,273 total, 2,258 passing, 1 failing (the macOS dialog-app timeout, CHECKLIST; passed alone), 14 skipped ([D385](SUMMARIZE.md#d385)). Previous, key model prices 2026-11-12: 2,261 total, 2,247 passing, 0 failing, 14 skipped ([D384](SUMMARIZE.md#d384)). Previous, Google key Fast, logs and stop reasons 2026-11-12: 2,252 total, 2,238 passing, 0 failing, 14 skipped ([D383](SUMMARIZE.md#d383)). Previous, Google key thinking level and model stage 2026-11-12: 2,244 total, 2,230 passing, 0 failing, 14 skipped ([D382](SUMMARIZE.md#d382)). Previous, keys moved to `.aida/keys` 2026-11-12: 2,234 total, 2,220 passing, 0 failing, 14 skipped ([D381](SUMMARIZE.md#d381)). Previous, Google AI Studio keys 2026-11-11: 2,232 total, 2,218 passing, 0 failing, 14 skipped ([D380](SUMMARIZE.md#d380)). Previous, Model → Keys 2026-11-11: 2,212 total, 2,198 passing, 0 failing, 14 skipped ([D379](SUMMARIZE.md#d379)). Previous, pictures from Codex and Antigravity 2026-11-11: 2,181 total, 2,167 passing, 0 failing, 14 skipped ([D378](SUMMARIZE.md#d378)). Previous, endpoint names and custom headers 2026-11-11: 2,157 total, 2,143 passing, 0 failing, 14 skipped ([D377](SUMMARIZE.md#d377)). Previous, Tabs picker search 2026-11-11: 2,137 total, 2,123 passing, 0 failing, 14 skipped ([D376](SUMMARIZE.md#d376)). Previous, three test fixes 2026-10-30: 2,119 total, 2,105 passing, 0 failing, 14 skipped, in each of 3 full runs in a row ([D373](SUMMARIZE.md#d373)). Previous, Scheduler List views beside the caption 2026-10-30: 2,118 total, 2,101 passing, 3 failing (the two macOS dialog-app timeouts, CHECKLIST, and a Scheduler test that failed when a second ticked over mid-test, since fixed), 14 skipped ([D372](SUMMARIZE.md#d372)). Previous, Chat List Compact state, ×, last chat and Refresh 2026-10-30: 2,118 total, 2,101 passing, 2 failing (the macOS dialog-app timeouts and the intermittent ask-agent stop test, both in CHECKLIST; ask-agent passed 3 of 3 alone), 14 skipped ([D371](SUMMARIZE.md#d371)). Previous, CDP brings the page to the front first 2026-10-30: 2,112 total, 2,096 passing, 1 failing (macOS dialog-app timeout, CHECKLIST), 14 skipped ([D370](SUMMARIZE.md#d370)). Previous, agents compacted after each task 2026-10-30: 2,099 total, 2,083 passing, 1 failing (macOS dialog-app timeout, CHECKLIST), 14 skipped ([D365](SUMMARIZE.md#d365)). Previous, Continue with another model 2026-10-30: 2,094 total, 2,078 passing, 1 failing (macOS dialog-app timeout, CHECKLIST), 14 skipped ([D364](SUMMARIZE.md#d364)). Previous, task model and Prompt only 2026-10-30: 2,087 total, 2,071 passing, 1 failing (macOS dialog-app timeout, CHECKLIST), 14 skipped ([D363](SUMMARIZE.md#d363)). Previous, agent line 2026-10-30: 2,078 total, 2,062 passing, 1 failing (macOS dialog-app timeout, CHECKLIST), 14 skipped ([D362](SUMMARIZE.md#d362)). Previous, agents on/off 2026-10-29: 2,076 total, 14 skipped, 1–2 failing per full run, all of them known load flakes that pass alone (ask-agent stop; macOS dialog-app timeouts, see CHECKLIST) ([D361](SUMMARIZE.md#d361)). Previous, hover tooltips 2026-10-29: 2,071 total, 2,057 passing, 0 failing, 14 skipped ([D360](SUMMARIZE.md#d360)). Previous, compaction names its model 2026-10-29: 2,066 total, 2,052 passing, 0 failing, 14 skipped ([D359](SUMMARIZE.md#d359)). Previous, stale web page reloads 2026-10-28: 2,065 total, 2,051 passing, 0 failing, 14 skipped ([D358](SUMMARIZE.md#d358)). Previous, CLI sign-in only by Refetch 2026-10-28: 2,062 total, 2,048 passing, 0 failing, 14 skipped ([D357](SUMMARIZE.md#d357)). Previous, Refetch greyed without a CLI 2026-10-28: 2,059 total, 2,045 passing, 0 failing, 14 skipped ([D356](SUMMARIZE.md#d356)). Previous, Refetch only onto the same account 2026-10-28: 2,058 total, 2,044 passing, 0 failing, 14 skipped ([D355](SUMMARIZE.md#d355)). Previous, Codex Connect 2026-10-28: 2,055 total, 2,041 passing, 0 failing, 14 skipped ([D354](SUMMARIZE.md#d354)). Previous, the Chat List compacts in place 2026-10-28: 2,046 total, 2,032 passing, 0 failing, 14 skipped ([D353](SUMMARIZE.md#d353)). Previous, amber dot while compacting 2026-10-28: 2,035 total, 2,021 passing, 0 failing, 14 skipped ([D352](SUMMARIZE.md#d352)). Previous, Chat List compact and model row 2026-10-28: 2,034 total, 2,020 passing, 0 failing, 14 skipped ([D351](SUMMARIZE.md#d351)). Previous, new agents created by default 2026-10-27: 2,028 total, 2,014 passing, 0 failing, 14 skipped ([D350](SUMMARIZE.md#d350)). Previous, registry tests on a throwaway home 2026-10-27: 2,028 total, 2,014 passing, 0 failing, 14 skipped ([D349](SUMMARIZE.md#d349)). Previous, Add account in the Subscriptions header 2026-10-27: 2,028 total, 2,011 passing, 3 failing (registry tests reading the real `.aida/subs`, not this change), 14 skipped ([D348](SUMMARIZE.md#d348)). Previous, Add account beside Sign out 2026-10-27: 2,025 total, 2,011 passing, 0 failing, 14 skipped ([D347](SUMMARIZE.md#d347)). Previous, subagent answer fitted, agent update/remove 2026-10-23: 1,999 total, 1,985 passing, 0 failing, 14 skipped ([D342](SUMMARIZE.md#d342)). Previous, subagent reply whole 2026-10-23: 1,987 total, 1,973 passing, 0 failing, 14 skipped ([D341](SUMMARIZE.md#d341)). Previous, compressed bodies refused 2026-10-23: 1,985 total, 1,971 passing, 0 failing, 14 skipped ([D340](SUMMARIZE.md#d340)). Previous, messages chip on each task 2026-10-20: 1,984 total, 1,969 passing, 1 failing (the flaky ask-agent "stopping the child alone", as in D336), 14 skipped ([D339](SUMMARIZE.md#d339)). Previous, rail balloon over the transcript 2026-10-20: 1,983 total, 1,969 passing, 0 failing, 14 skipped ([D338](SUMMARIZE.md#d338)). Previous, messages chip in Chat List 2026-10-20: 1,982 total, 1,968 passing, 0 failing, 14 skipped ([D337](SUMMARIZE.md#d337)). Previous, web panel 360px minimum 2026-10-20: 1,982 total, 1,967 passing, 1 failing (the flaky ask-agent "stopping the child alone", which fails alone with or without this change; a run just before passed all), 14 skipped ([D336](SUMMARIZE.md#d336)). Previous, task kind wraps in its row 2026-10-20: 1,982 total, 1,968 passing, 0 failing, 14 skipped ([D335](SUMMARIZE.md#d335)). Previous, side panel 360px minimum 2026-10-20: 1,981 total, 1,967 passing, 0 failing, 14 skipped ([D334](SUMMARIZE.md#d334)). Previous, CDP dialogs answered 2026-10-19: 1,981 total, 1,967 passing, 0 failing, 14 skipped ([D333](SUMMARIZE.md#d333)). Previous, task read and update 2026-10-19: 1,968 total, 1,954 passing, 0 failing, 14 skipped ([D330](SUMMARIZE.md#d330)). Previous, command card open while last 2026-10-16: 1,948 total, 1,934 passing, 0 failing, 14 skipped ([D329](SUMMARIZE.md#d329)). Previous, attachments in both panels 2026-10-16: 1,947 total, 1,933 passing, 0 failing, 14 skipped ([D328](SUMMARIZE.md#d328)). Previous, Markdown extras 2026-10-16: 1,937 total, 1,923 passing, 0 failing, 14 skipped ([D327](SUMMARIZE.md#d327)). Previous, hour-long cache by model 2026-10-16: 1,919 total, 1,905 passing, 0 failing, 14 skipped ([D326](SUMMARIZE.md#d326)). Previous, Windows path read by name 2026-10-16: 1,918 total, 1,904 passing, 0 failing, 14 skipped ([D324](SUMMARIZE.md#d324)). Previous, Browse's dialog in front 2026-10-16: 1,918 total, 1,903 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D323](SUMMARIZE.md#d323)). Previous, turn ends after its record 2026-10-16: 1,914 total, 1,899 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D322](SUMMARIZE.md#d322)). Previous, scheduled command card 2026-10-16: 1,913 total, 1,898 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D321](SUMMARIZE.md#d321)). Previous, New mid-turn 2026-10-16: 1,911 total, 1,896 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D320](SUMMARIZE.md#d320)). Previous, attached file name 2026-10-16: 1,910 total, 1,895 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D319](SUMMARIZE.md#d319)). Previous, Rerun on every command 2026-10-15: 1,901 total, 1,885 passing, 2 failing (the macOS `coveredByCapture` assertion; the flaky ask-agent "stopping the child alone", 3 of 3 alone), 14 skipped ([D318](SUMMARIZE.md#d318)). Previous, Codex connection retries 2026-10-15: 1,890 total, 1,875 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D317](SUMMARIZE.md#d317)). Previous, Codex header without the extension 2026-10-13: 1,880 total, 1,865 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D316](SUMMARIZE.md#d316)). Previous, Codex fallback catalog 2026-10-13: 1,878 total, 1,863 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D315](SUMMARIZE.md#d315)). Previous, subscription catalog refresh 2026-10-13: 1,878 total, 1,863 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D314](SUMMARIZE.md#d314)). Previous, model adds agents and tasks 2026-10-13: 1,870 total, 1,855 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D313](SUMMARIZE.md#d313)). Previous, background shell commands 2026-10-13: 1,850 total, 1,835 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D312](SUMMARIZE.md#d312)). Previous, API bearer token 2026-10-08: 1,817 total, 1,802 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D311](SUMMARIZE.md#d311)). Previous, one turn per conversation 2026-10-08: 1,815 total, 1,800 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D310](SUMMARIZE.md#d310)). Previous, stop and refresh 2026-10-08: 1,811 total, 1,795 passing, 2 failing (the macOS `coveredByCapture` assertion; `ask-agent`'s "stopping the child alone", which passes alone), 14 skipped ([D309](SUMMARIZE.md#d309)). Previous, stale subscription limits 2026-10-08: 1,802 total, 1,787 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D307](SUMMARIZE.md#d307)). Previous, Claude cache length 2026-10-08: 1,798 total, 1,783 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D306](SUMMARIZE.md#d306)). Previous, magnifier wraps 2026-10-08: 1,793 total, 1,778 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D305](SUMMARIZE.md#d305)). Previous, "Always keep the display on" by default 2026-10-08: 1,793 total, 1,778 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D304](SUMMARIZE.md#d304)). Previous, Overview Now and Agents 2026-10-08: 1,792 total, 1,777 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D303](SUMMARIZE.md#d303)). Previous, screen on while in use 2026-10-08: 1,785 total, 1,770 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D302](SUMMARIZE.md#d302)). Previous, Add task stays reachable 2026-10-07 (Windows): 1,718 total, 1,710 passing, 2 failing, 6 skipped — one new in `scheduler-ui.test.js` ([D295](SUMMARIZE.md#d295)); four mutations, each caught. Both failures are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`), the NTFS mode class of [D191](SUMMARIZE.md#d191); neither touches the scheduler. Previous, agents tab own-model label 2026-10-07: 1,717 total, 1,702 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D294](SUMMARIZE.md#d294)).** Previous, chat API 2026-10-07: 1,717 total, 1,701 passing, 2 failing (the macOS `coveredByCapture` assertion; `ask-agent`'s "stopping the child alone" timing test, which passes alone), 14 skipped ([D293](SUMMARIZE.md#d293)). Previous, panel keeps the screen on 2026-10-07: 1,710 total, 1,695 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D292](SUMMARIZE.md#d292)). Previous, scheduler on/off, ▲ ▼, description 2026-10-07: 1,705 total, 1,690 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D291](SUMMARIZE.md#d291)). Previous, scheduler #tN and reorder 2026-10-07: 1,694 total, 1,678 passing, 2 failing (the macOS `coveredByCapture` assertion; `ask-agent`'s timing test, which passes alone), 14 skipped ([D290](SUMMARIZE.md#d290)).** Previous, scheduler every and commands 2026-10-07: 1,688 total, 1,673 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D289](SUMMARIZE.md#d289)).** Previous, the scheduler and the reload race 2026-10-06 (Windows, `feat/scheduler`): 1,655 total, 1,647 passing, 3 failing, 0 cancelled, 5 skipped — five new files, `scheduler-fire` (12), `scheduler-queue` (11), `scheduler-store` (7), `scheduler-routes` (6), `scheduler-ui` (13), and one new and one restated in `session-writer.test.js` ([D287](SUMMARIZE.md#d287), [D288](SUMMARIZE.md#d288)). Nineteen mutations, each caught. None of the three is in a file this touched: two are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`, [D191](SUMMARIZE.md#d191)), and the third is the D265 stop test, recorded failing before this in D266, which passed on one of these runs and failed on the others.** Previous, Antigravity's trajectory id 2026-10-06: 1,605 total, 1,589 passing, 2 failing (the macOS `coveredByCapture` assertion; `turn-written`'s intermittent test, which passed 3 of 3 alone), 14 skipped ([D284](SUMMARIZE.md#d284)).** Previous, Codex's cache key 2026-10-06: 1,603 total, 1,588 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D283](SUMMARIZE.md#d283)).** Previous, Codex's tier rechecked 2026-10-06: 1,597 total, 1,582 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D282](SUMMARIZE.md#d282)).** Previous, the easy checklist items 2026-10-06: 1,597 total, 1,582 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D281](SUMMARIZE.md#d281)).** Previous, Enter on a phone 2026-10-06: 1,589 total, 1,574 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D280](SUMMARIZE.md#d280)).** Previous, one retry rule 2026-10-06: 1,585 total, 1,571 passing, 3 failing, 7 cancelled, 4 skipped; the only new failure is `turn-written`'s timing test, which fails on HEAD too; new `retry-rule.test.js` (9); 9 mutations, all caught; live on all three subscriptions ([D279](SUMMARIZE.md#d279)).** Previous, compaction keeps the prefix 2026-10-06: 1,576 total, 1,562 passing, 3 failing, 7 cancelled, 4 skipped; no failure the baseline does not have; 5 mutations, all caught ([D278](SUMMARIZE.md#d278)).** Previous, Codex Fast mode 2026-10-06: 1,574 total, 1,559 passing; new `fast-mode.test.js` (5); 12 mutations, all caught; live on the subscription ([D277](SUMMARIZE.md#d277)).** Previous, prompt caching 2026-10-06: 1,569 total, 1,554 passing, 4 failing, 7 cancelled, 4 skipped; against the baseline only `turn-written`'s two timing tests, which fail on an unchanged HEAD; new `cache-order.test.js` (10); 14 mutations, all caught; live on all three subscriptions ([D276](SUMMARIZE.md#d276)).** Previous, official clients' request fields 2026-10-06: 1,559 total, 1,544 passing, 4 failing, 7 cancelled, 4 skipped; against the baseline the Claude configured-fallback test now passes and `turn-written`'s "a question and its reply are written by the agent" fails, as it does on an unchanged HEAD; 10 mutations, all caught; live on all three subscriptions ([D275](SUMMARIZE.md#d275)).** Previous, capabilities and installed skills 2026-10-05: 1,548 total, 1,516 passing, 7 failing; failing set a clean `master` worktree's, by name; 4 mutations, all caught ([D273](SUMMARIZE.md#d273)).** Previous, loading covers, `#aN` agents and tab order 2026-10-05: 1,535 total, 1,503 passing, 7 failing; failing set a clean `master` worktree's, by name; 3 mutations, all caught ([D272](SUMMARIZE.md#d272)).** Previous, Claude prompt caching 2026-10-06: 1,529 total, 1,514 passing, 4 failing, 7 cancelled, 4 skipped; failing set the baseline's minus `turn-written`'s timing test; 2 mutations, both caught; live on the subscription ([D271](SUMMARIZE.md#d271)).** Previous, Overview against the wire 2026-10-06: 1,528 total, 1,513 passing, 4 failing, 7 cancelled, 4 skipped; failing set the baseline's minus `turn-written`'s timing test; new `overview-wire.test.js` (9), 12 mutations, 11 caught, the twelfth equivalent ([D270](SUMMARIZE.md#d270)).** Previous, transcript zoom 2026-10-05: 1,518 total, 1,502 passing, 2 failing (the macOS `coveredByCapture` assertion, and the Claude fallback user-agent test, both failing without this change), 14 skipped ([D269](SUMMARIZE.md#d269)).** Previous, ChatGPT's current layout 2026-10-05: 1,510 total, 1,502 passing, 4 failing, 0 cancelled, 4 skipped (Windows) — three new, two in `sites.test.js` and one in `page-submit.test.js` ([D267](SUMMARIZE.md#d267)); one mutation, caught by two. None of the four is in the site or page-submit files: two are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`, [D191](SUMMARIZE.md#d191)); the D265 stop test, failing on every run since [D266](SUMMARIZE.md#d266); and `extension-version.test.js:192`, expecting `claude-cli/2.1.288` where the configured fallback is `2.1.280` after the user-agent refresh in 8c1367c.** Previous, parallel subagents and ↻ 2026-10-04: 1,508 total, 1,489 passing, 8 failing, 7 cancelled, 4 skipped — failing set identical by name to the run before, but for `turn-written`'s timing test, which fails 3 runs in 6 before the change too ([D266](SUMMARIZE.md#d266)).** Previous, subagents 2026-10-02: 1,483 total, 1,468 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped; 39 new tests, 25 mutations all caught, 22 live checks ([D265](SUMMARIZE.md#d265)).** Previous, machine-facts off until ticked 2026-09-30: 1,444 total, 1,429 passing, 1 failing (the macOS `coveredByCapture` assertion), 14 skipped ([D264](SUMMARIZE.md#d264)).** Previous, tools and skills by default 2026-09-30: 1,445 total, 1,428 passing, 6 failing, 7 cancelled — the failing set identical by name to the run before the change ([D263](SUMMARIZE.md#d263)).** Previous, URLs in the Tabs picker 2026-09-28: 1,443 total, 1,428 passing, 1 failing, 14 skipped, 0 cancelled — new file `tab-url.test.js` (5): the 250-character cut, the tooltip, Copy taking the full URL, and the row's order ([D262](SUMMARIZE.md#d262)). Six mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, closing tabs from the picker 2026-09-28: 1,438 total, 1,423 passing, 1 failing, 14 skipped, 0 cancelled — new file `browser-close-tab.test.js` (9): the agent's close against a scripted CDP session, the route, and the picker's × lifted and run ([D261](SUMMARIZE.md#d261)). Seven mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, a moving hand and a highlight hold the transcript 2026-09-28: 1,429 total, 1,414 passing, 1 failing, 14 skipped, 0 cancelled — three new in `scroll-follow.test.js`, one in `transcript-append.test.js` ([D260](SUMMARIZE.md#d260)). Five mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, the sync button reloads the list 2026-09-28: 1,425 total, 1,410 passing, 1 failing, 14 skipped, 0 cancelled — `live-refresh.test.js` updated for the two new steps and the log line ([D259](SUMMARIZE.md#d259)). Two mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, starting a conversation is announced 2026-09-28: 1,425 total, 1,410 passing, 1 failing, 14 skipped, 0 cancelled — one new in `ws-rooms.test.js` (three sockets: created, deleted, not the writer, not a no-op) and one in `chat-ui.test.js` ([D258](SUMMARIZE.md#d258)). Three mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, switching mid-turn 2026-09-28: 1,423 total, 1,408 passing, 1 failing, 14 skipped, 0 cancelled — new file `switch-mid-turn.test.js` (3); a spelling-count in `chat-ui.test.js` rewritten to count the fact ([D257](SUMMARIZE.md#d257)). Five mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, compact per conversation 2026-09-28: 1,420 total, 1,405 passing, 1 failing, 14 skipped, 0 cancelled — new file `compact-per-conversation.test.js` (3) runs `compactChat` and switches conversation mid-summary; one case added in `chat-model-binding.test.js`; four source-matching tests repointed from `compacting` ([D256](SUMMARIZE.md#d256)). Five mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, the dropdown lets go 2026-09-28: 1,417 total, 1,402 passing, 1 failing, 14 skipped, 0 cancelled — the source-matching test for D117's hand-off to the name box replaced by one that lifts `chooseSession` and runs it ([D255](SUMMARIZE.md#d255)). Two mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion. `turn-written.test.js` 'with nobody watching' failed once in three full runs under load and never alone — a timing flake, recorded rather than hidden.** Previous, a thinking-only turn saves 2026-09-26 (Windows): 1,416 total, 1,410 passing, 2 failing, 4 skipped, 0 cancelled — two new in `sessions.test.js`: a stopped turn with only reasoning is stored and read back, and the scribe's rule and the route's are pinned side by side ([D254](SUMMARIZE.md#d254)). One mutation, caught by both. The two failures are Windows' `0o666 !== 0o600`, the NTFS mode class: `web-login-lock.test.js` ([D250](SUMMARIZE.md#d250)) and `endpoints.test.js:184` ([D251](SUMMARIZE.md#d251)).** Previous, editing an endpoint 2026-09-25: 1,414 total, 1,399 passing, 1 failing, 14 skipped, 0 cancelled — eleven new, ten in `endpoints.test.js` (edit, the stored-key Test, tools on by default) and one in `openai-tools.test.js` ([D253](SUMMARIZE.md#d253)). Five mutations, each caught. The one failure is the pre-existing macOS `coveredByCapture` assertion. A zero-config test that read the developer's real `.aida` now uses a home of its own.** Previous, a disabled box on unavailable rows 2026-09-25: 1,406 total, 1,391 passing, 1 failing, 14 skipped, 0 cancelled — one new in `model-ticks.test.js`, lifting `unavailableTick` and running it ([D252](SUMMARIZE.md#d252)). The one failure is the pre-existing macOS `coveredByCapture` assertion.** Previous, endpoints from Models → API 2026-09-25: 1,405 total, 1,390 passing, 1 failing, 14 skipped, 0 cancelled — new file `endpoints.test.js` (16): the store, the routes against a fake OpenAI-compatible gateway that reasons before answering, the real extension client against the real agent, and the panel's form helpers lifted and run ([D251](SUMMARIZE.md#d251)). The one failure is the pre-existing macOS `coveredByCapture` assertion. Six mutations were run; each fails a test. `startTestAgent` now builds the config from a `home` it is given and leaves it in place — the trap recorded for it is retired.** Previous, the web login locks for good 2026-09-24: 1,389 total, 1,374 passing, 1 failing, 14 skipped, 0 cancelled — new file `web-login-lock.test.js` (14), and two pinned tests in `web-panel.test.js` rewritten rather than loosened ([D248](SUMMARIZE.md#d248)). The one failure is the pre-existing macOS `coveredByCapture` assertion. Five mutations were run; four fail, the fifth is an equivalent mutant and is named as one.** Previous, one appearance for the web panel 2026-09-24: 1,375 total, 1,371 passing, 0 failing, 4 skipped, 0 cancelled — the two remoteness tests replaced by one that also asserts the carve-out is gone from all three files ([D247](SUMMARIZE.md#d247)); two mutations each fail it.** Previous, Tabs on the web panel 2026-09-24: 1,376 total, 1,372 passing, 0 failing, 4 skipped, 0 cancelled — one new in `web-panel.test.js` ([D246](SUMMARIZE.md#d246)); the mutation fails it. **Two of ten full runs ended with one intermittent failure in `turn-written.test.js`** — a different one each time, not reproducible in isolation (6/6) or across five consecutive suites; both are timing races against the scribe’s 1,000ms write throttle. Recorded, not fixed.** Previous, no sign-in from another device 2026-09-24: 1,375 total, 1,371 passing, 0 failing, 4 skipped, 0 cancelled — two new in `web-panel.test.js` ([D245](SUMMARIZE.md#d245)). Three mutations were run; each fails a test.** Previous, the recaptured identities 2026-09-24: 1,373 total, 1,369 passing, 0 failing, 4 skipped, 0 cancelled — two new in `extension-version.test.js` and `subs-codex-claude.test.js` ([D244](SUMMARIZE.md#d244)). **Three unrelated failures on this machine were `AIDA_RELAY_ENABLED=true` left in the shell, not the change** — unset it before reading a red suite.** Previous, the live mark holds still 2026-09-24: 1,370 total, 1,366 passing, 0 failing, 4 skipped, 0 cancelled — one new in `live-refresh.test.js`, one followed to the dimming ([D243](SUMMARIZE.md#d243)). The mutation, putting the spin back, fails both.** Previous, the order it was said 2026-09-24: 1,369 total, 1,365 passing, 0 failing, 4 skipped, 0 cancelled — new file `message-order.test.js` (10), one new each in `chat-ui.test.js` and `session-sync.test.js`, and three pinned guards followed ([D242](SUMMARIZE.md#d242)). Five mutations were run; each fails the test that names it.** Previous, reasoning in each model's dialect 2026-09-23: 1,357 total, 1,342 passing, 1 failing, 14 skipped, 0 cancelled — new file `thinking-dialects.test.js` (12) and four new in `subs.test.js`, with one pinned test rewritten rather than loosened because it asserted the bug to the field ([D241](SUMMARIZE.md#d241)). Five mutations were run first; each fails one or two tests. The one failure is the same pre-existing macOS `coveredByCapture` assertion.** Previous, a dot opens what it points at 2026-09-23: 1,341 total, 1,326 passing, 1 failing, 14 skipped, 0 cancelled — two new files, `rail-reveal.test.js` (6) and `live-refresh.test.js` (10), and the wake-binding guard in `live-wake.test.js` followed to the mark's exemption ([D240](SUMMARIZE.md#d240)). Five mutations were run before the new files were believed; each fails between one and four tests. **The one failure is the platform, not the change:** `traffic-capture.test.js`'s `coveredByCapture('C:\\tools\\node.exe', ['node.exe'])`, where `basename` does not split a backslash off Windows — untouched here, and failing on a clean tree.** Previous, reasoning stays open 2026-09-23: 1,325 total, 1,321 passing, 0 failing, 4 skipped, 0 cancelled — one new in `chat-ui.test.js` and the replay guard followed ([D239](SUMMARIZE.md#d239)).** Previous, the turn’s own clock 2026-09-23: 1,324 total, 1,320 passing, 0 failing, 4 skipped, 0 cancelled — one new in `chat-ui.test.js` ([D238](SUMMARIZE.md#d238)).** Previous, stop from anywhere 2026-09-23: 1,323 total, 1,319 passing, 0 failing, 4 skipped, 0 cancelled — two new in `compact-lock.test.js`, three pinned guards followed, and a click-handler test fixed where it had been slicing half a function ([D237](SUMMARIZE.md#d237)).** Previous, the compaction lock 2026-09-23: 1,321 total, 1,317 passing, 0 failing, 4 skipped, 0 cancelled — new file `compact-lock.test.js` (5), one new in `chat-model-binding.test.js`, two pinned guards followed ([D236](SUMMARIZE.md#d236)).** Previous, settings reach every device 2026-09-23: 1,315 total, 1,311 passing, 0 failing, 4 skipped, 0 cancelled — one new in `ws-rooms.test.js` and one in `session-sync.test.js`, and the test pinning the old silence rewritten ([D235](SUMMARIZE.md#d235)).** Previous, the agent writes the turn 2026-09-23: 1,313 total, 1,309 passing, 0 failing, 4 skipped, 0 cancelled — new file `turn-written.test.js` (6), four pinned panel checks followed ([D234](SUMMARIZE.md#d234)).** Previous, the sync timecode 2026-09-23: 1,307 total, 1,303 passing, 0 failing, 4 skipped, 0 cancelled — new file `stamp.test.js` (5) and two new in `session-sync.test.js`; that file and `ws-rooms.test.js` moved off the counter ([D233](SUMMARIZE.md#d233)).** Previous, Summarise in the box 2026-09-23: 1,301 total, 1,297 passing, 0 failing, 4 skipped, 0 cancelled — one new in `tool-fold.test.js`, two pinned checks in `chat-ui.test.js` followed ([D232](SUMMARIZE.md#d232)).** Previous, the live mark’s log 2026-09-23: 1,300 total, 1,296 passing, 0 failing, 4 skipped, 0 cancelled — new file `live-log.test.js` (3) ([D231](SUMMARIZE.md#d231)).** Previous, Copy on code blocks 2026-09-22: 1,297 total, 1,293 passing, 0 failing, 4 skipped, 0 cancelled — two new in `markdown.test.js` ([D230](SUMMARIZE.md#d230)).** Previous, Send is the signal 2026-09-22: 1,295 total, 1,291 passing, 0 failing, 4 skipped, 0 cancelled — one new each in `chat-turn.test.js`, `ws-rooms.test.js` and `session-sync.test.js` ([D229](SUMMARIZE.md#d229)).** Previous, the command box folds 2026-09-22: 1,292 total, 1,288 passing, 0 failing, 4 skipped, 0 cancelled — three new in `tool-fold.test.js` ([D228](SUMMARIZE.md#d228)).** Previous, the launchers check for ws 2026-09-22: 1,289 total, 1,285 passing, 0 failing, 4 skipped, 0 cancelled — new file `launcher-dependencies.test.js` (2) ([D227](SUMMARIZE.md#d227)).** Previous, one box of commands 2026-09-22: 1,287 total, 1,283 passing, 0 failing, 4 skipped, 0 cancelled — one new in `chat-ui.test.js`, and the spacing guard names the box ([D226](SUMMARIZE.md#d226)).** Previous, a rename reaches every device 2026-09-22: 1,286 total, 1,282 passing, 0 failing, 4 skipped, 0 cancelled — four new in `ws-rooms.test.js`, and the pinned revision-answer keys in `session-sync.test.js` gained the four fields ([D225](SUMMARIZE.md#d225)).** Previous, the sync glides 2026-09-22: 1,282 total, 1,278 passing, 0 failing, 4 skipped, 0 cancelled — three new in `transcript-append.test.js` ([D224](SUMMARIZE.md#d224)).** Previous, following after Send 2026-09-22: 1,280 total, 1,276 passing, 0 failing, 4 skipped, 0 cancelled — two guards followed to the new rules in `chat-ui.test.js` and `flow-ui.test.js` ([D223](SUMMARIZE.md#d223)).** Previous, the duration on every ending 2026-09-22: 1,280 total, 1,276 passing, 0 failing, 4 skipped, 0 cancelled — no new tests; reproduced and verified live ([D222](SUMMARIZE.md#d222)).** Previous, the working line 2026-09-22: 1,280 total, 1,276 passing, 0 failing, 4 skipped, 0 cancelled — no new tests; verified live on the web panel ([D221](SUMMARIZE.md#d221)).** Previous, the socket that stays alive 2026-09-22: 1,280 total, 1,265 passing, 1 failing, 14 skipped, 0 cancelled — three new files: `live-reconnect.test.js` (11), `transcript-append.test.js` (10) and `live-wake.test.js` (6), plus one in `ws-rooms.test.js` for the `watching` ack ([D220](SUMMARIZE.md#d220)). The reconnect file drives `live.js` against a fake socket, and two mutations were run against it before it was believed — deleting the re-send on `ready` failed seven of its tests and deleting the reconnect on close failed the one that matters. Previous, the turn row and the folding tool card 2026-09-22: 1,238 total, 1,237 passing, 1 failing, 14 skipped, 0 cancelled — new file `tool-fold.test.js` (8) ([D219](SUMMARIZE.md#d219)). Previous, chat over a WebSocket 2026-09-22: 1,242 total, 1,227 passing, 1 failing, 14 skipped, 0 cancelled — five new files: `session-writer.test.js` (9) ([D217](SUMMARIZE.md#d217)), `ws-auth.test.js` (8), `ws-chat.test.js` (9), `ws-rooms.test.js` (5) and `ws-client.test.js` (8, including the cooldown that keeps a refused upgrade from being retried on every turn) ([D218](SUMMARIZE.md#d218)), plus five in `session-sync.test.js` for the revision counting changes rather than writes, the sync comparing the end of the transcript instead of the counter, and the poll going silent while the socket is alive ([D216](SUMMARIZE.md#d216)). **The one failure is `traffic-capture.test.js`, and it is the platform, not the change:** `a program outside a narrowed capture` asserts `coveredByCapture('C:\\tools\\node.exe', ['node.exe'])`, and `basename` does not split a backslash off Windows — so it fails on macOS and passes where the 0-failing baseline below was recorded. Confirmed by running it on a clean tree. The skip count differs from that baseline for the same reason: which shells the machine has.** Previous, one conversation on two devices 2026-09-22: 1,198 total, 1,194 passing, 0 failing, 4 skipped, 0 cancelled — new file `session-sync.test.js` (10) ([D216](SUMMARIZE.md#d216)).** Previous, the web panel on a phone 2026-09-22: 1,188 total, 1,184 passing, 0 failing, 4 skipped, 0 cancelled — one new test in `web-panel.test.js` holding the viewport to the served copy ([D215](SUMMARIZE.md#d215)).** Previous, one flat uploads folder 2026-09-22: 1,187 total, 1,183 passing, 0 failing, 4 skipped, 0 cancelled — one fewer, as the two conversation-folder upload tests gave way to one asserting the folder is flat ([D213](SUMMARIZE.md#d213)).** Previous, user-agent tests read config.json 2026-09-22: 1,188 total, 1,184 passing, 0 failing, 4 skipped, 0 cancelled — the eleven stale user-agent assertions now derive their expected shape from the captures in `config.json` ([D214](SUMMARIZE.md#d214)); a failure is news again.** Previous, uploads from the web panel 2026-09-22: 1,188 total, 1,173 passing, 11 failing, 4 skipped, 0 cancelled — the same eleven stale user-agent assertions; new file `uploads.test.js` (13 tests) ([D213](SUMMARIZE.md#d213)).** Previous, capture passthrough and relaunch 2026-09-22: 1,175 total, 1,160 passing, 11 failing, 4 skipped, 0 cancelled — the same eleven stale user-agent assertions; seven new tests in `traffic-capture.test.js` ([D212](SUMMARIZE.md#d212)).** Previous, how long a reply took 2026-09-21: 1,145 total, 1,120 passing, 11 failing, 14 skipped, 0 cancelled — the same eleven stale user-agent assertions ([D209](SUMMARIZE.md#d209)).** The unpaired shapes are covered because the repo's own transcripts have one — a question that ended before anything was written, so `u u a` — and `u a a`, where measuring from the question would put the first reply's time inside the second. The premise underneath both now has a test of its own, driven through the real `/sessions` route: the store takes `user` and `assistant` and refuses six other roles, which is what makes the previous line the question. The turn's own measurement is covered end to end rather than at the seam: a stub that sleeps 120ms mid-stream, asserted to report at least 100ms so a `done` stamped at the *start* of the turn could not pass, then round-tripped through `/sessions` and refused for four bad values — and the whole test fails when the `ms` is taken back out of the route. New file `turn-duration.test.js`: the unit ladder run rather than matched, including 59.6s rounding up a rung so it prints `1m 0s` and never `60s`; a reply measured past a compaction summary to the question that actually asked it; two replies against one question each measured from that question; and the four unmeasurable cases — a branch whose first line is a reply, either stamp missing, and a clock that moved — all answering nothing rather than counting from the epoch. A third pinned ladder was **followed to where it moved** rather than loosened: `chat-ui.test.js` now asserts `duration()`'s three rungs and keeps, on the old line, the separator `elapsed` still adds. Previous, a running command follows the clock 2026-09-21: 1,137 total, 1,112 passing, 11 failing, 14 skipped, 0 cancelled — the same eleven stale user-agent assertions, and no name fails that did not fail before ([D208](SUMMARIZE.md#d208)).** New file `scroll-follow.test.js`: `scroll()` and `follow()` **lifted out of `panel.js` and run side by side** against a scroller clamped the way a real one is — the same 4,000px chunk followed by one and missed entirely by the other, and the 120px cliff walked at 119 and 120 to show it is a cliff rather than a slope. Plus the grace driven on a clock the test owns (one tick inside it moves nothing, the next tick out of it goes to the end), fifty chunks not resetting the clock the panel's own scrolling would have reset, and `follow` asserted instant where `catchUp` is smooth. The wiring is checked **per `case` body** rather than file-wide, because a search for `follow()` anywhere would pass on any occurrence — verified by reverting the two call sites and watching only that test fail. Two pinned guards were **extended, not loosened**: `chat-ui.test.js` follows `catchUp`'s condition to where it moved, and `flow-ui.test.js`'s house rule gains a third named guard. Previous, the macOS file dialog 2026-09-21: 1,131 total, 1,106 passing, 11 failing, 0 cancelled — identical by name to a clean checkout (1,124 total), diffed both ways with timings stripped; the eleven are the stale user-agent assertions already recorded below ([D207](SUMMARIZE.md#d207)).** New: the macOS arm refusing with `no_bash` rather than `no_powershell`, every absent capability carrying the mark the route reads, the command line asserted by running it against a shell that echoes its own argv rather than by a regex over `pick.js` — the first attempt at that regex matched the word `script` in the parameter list and asserted nothing — `pick.sh` answering with JSON when its AppleScript is not beside it, and `/Users/x/we"ird⏎na\me⇥tab.txt` compiled through the *real* `esc` handler and back, byte for byte. Plus a dialog nobody answers being closed **with everything it spawned** — a grandchild that leaves a marker file behind is watched for, and it fails without the `spawn`/`detached` fix. Previous, no dialog from a page 2026-09-20: 1,125 total, 1,104 passing, 14 failing, 7 cancelled — identical by name to a clean checkout, diffed both ways ([D206](SUMMARIZE.md#d206)).** Previous, the file dialog 2026-09-20: 1,114 total, 1,093 passing ([D205](SUMMARIZE.md#d205)). Earlier, eval falls through to the frames 2026-09-19: 1,097 total, 1,085 passing, 11 failing, 1 cancelled — the eleven are the same user-agent assertions as before, and the cancellation is `codex and claude api fetchModels return models with limits` timing out on a real network call under load, which passes on its own ([D204](SUMMARIZE.md#d204)).** Previous, the picker reaches into frames 2026-09-18: 1,089 total, 1,078 passing, 11 failing, 0 cancelled — the same eleven user-agent assertions that were already failing, in `subs.test.js` and `sub-user-agent.test.js`, neither of which this touched ([D203](SUMMARIZE.md#d203)).** Previous, skill floor per model 2026-09-17: **1,072 total, 1,051 passing, 14 failing, 7 cancelled — no new failing name ([D202](SUMMARIZE.md#d202)).** Previous, opt-in skills 2026-09-17: **1,071 total, 1,050 passing, 14 failing, 7 cancelled — no new failing name ([D201](SUMMARIZE.md#d201)).** Previous, Antigravity bodies 2026-09-17: **1,069 total, 1,048 passing, 14 failing, 7 cancelled — no failing name that did not fail before ([D200](SUMMARIZE.md#d200)).** Previous, stop-aida 2026-09-17: **1,064 total, 1,043 passing, 14 failing, 7 cancelled — the same failing set ([D199](SUMMARIZE.md#d199)).** Previous, model ticks 2026-09-17: **1,062 total, 1,041 passing, 14 failing, 7 cancelled — no name fails that did not fail on a clean checkout, and one that did now passes ([D198](SUMMARIZE.md#d198)).** Previous, subscription ticks 2026-09-17: **1,040 total, 1,018 passing, 15 failing, 7 cancelled — the same set by name as a clean checkout, diffed both ways ([D197](SUMMARIZE.md#d197)).** Previous, capture redesign 2026-09-17: **1,038 total, 1,016 passing, 15 failing, 7 cancelled — identical by name to a clean checkout ([D196](SUMMARIZE.md#d196)).** Previous, traffic capture 2026-09-16: **1,032 total, 1,010 passing, 15 failing, 7 cancelled — failures and cancellations identical by name to a clean checkout ([D195](SUMMARIZE.md#d195)).** Previous, detached-turn recovery 2026-09-16: **1,020 total, 998 passing, 15 failing, 7 cancelled — same set by name as a clean checkout ([D194](SUMMARIZE.md#d194)).** Previous, browser context 2026-09-16: **1,019 total, 997 passing, 15 failing, 7 cancelled — identical failures and cancellations to a clean checkout (1,011 total), diffed by name; see [D193](SUMMARIZE.md#d193).** Previous — compaction verification: 1,010 total, 983 passing, 15 failing, 12 skipped, 0 cancelled; see the dated compaction entry above for baseline comparison.** Earlier verification 2026-09-11: **996 total, 985 passing, 11 failing, 0 cancelled, 0 skipped**. **The three long-standing failures are closed and none of them was a platform quirk.** Two were the mode class §6.2 records, and they were reporting a real finding all along: NTFS ignores every `0o600` this agent passes, so the token and both credential files sat at `644` ([D191](SUMMARIZE.md#d191)). The mode assertions now hold on POSIX and defer on Windows to `private-files.test.js`, where the guarantee is an ACL — including a read-back of the token, which is what caught an `icacls` call that left the files with an empty DACL and locked the owner out. The bash-script one skips, because Windows has no execute bit to assert. The third, `a skill's checkout path is filled in`, was a test that could not tell a right answer from a wrong one: it forbade `C:\Development` in the *expanded* skill body, which is exactly what `{{AIDA_ROOT}}` expands to on this machine — it now asserts the absence against the source. New: the compaction budget resolved from the turn's own model rather than from a fallback chain with no live link in it ([D190](SUMMARIZE.md#d190)), and a reply captioned with its provider and rung, stamped in one place and carried through a reopen ([D189](SUMMARIZE.md#d189)). **The 11 remaining are all upstream and all one cause:** `0905f28` changed the client user-agent shape and left the assertions on the old one — `captured-user-agents.test.js` passes against the captured traffic, so the code is the correct side and the expectations are stale. The earlier note read: verified 2026-09-11: **982 total, 972 passing, 3 failing, 7 cancelled, 0 skipped** — the three unchanged, none of them new. New file `sub-user-agent.test.js`: the four-level precedence with the direction that matters asserted outright (*Refresh records what it looked up*), Claude's two clients editable apart, a one-client subscription sending it on both legs rather than none, four unusable header values ignored including a CRLF, recording leaving the address and credential alone, sign-in driven through the real `exchangeCode`, and Refresh driven through the real route asserting the re-derived header rode the request that used it. The earlier note read: verified 2026-09-11 at **969 total, 959 passing, 3 failing, 7 cancelled, 0 skipped**. Two are the Windows-only mode class §6.2 records, both asserting a POSIX bit NTFS does not carry: `a bash script gets a shebang, no BOM, and an executable mode` (`0o755`, reported `0o666`) and `a fold is remembered in .aida, apart from the credential that may not exist` (`0o600`, same `0o666`). The third is the untraced adapter branch already named below: `claude stream handles 429 with backoff retry`. **The credential leak is closed.** `the exchange sends the verifier for the challenge that went out` had been passing a temp `home` throughout and still reading the machine's real Claude credential — comparing the fixture's `r-tok` against a live `sk-ant-…` refresh token and **printing it to stdout** as the assertion diff. `withHome` swaps `USERPROFILE` and `HOME` as well now, which is the §16 row that had been written during [D184](SUMMARIZE.md#d184) and never applied. Closing it unmasked `all subs support multimodal vision image content`, which had been passing only where `readSub` could lend it a live access token; it stores its own now. New: an unanswered profile call keeping the address and marking it unchecked, a different account replacing it on the next use of the credential, an unconfirmed sign-in leaving the token cache empty, and a fresh grant carrying its own expiry — plus the refusal to send split into an instruction and a detail, the balloon pinned to the model row and taken off again, and the caret landing on the picker while the picker is what is in the way. The prior note read: verified 2026-09-11 at **965 total, 954 passing, 4 failing**. The prior note read: verified 2026-09-10: **960 total, 944 passing, 2 failing, 14 skipped** — and the *same* count with `AIDA_HOME` pointed at an empty directory, which it was not before. **Six tests were reading the real `.aida` beside this checkout**, passing or failing by whether the developer happened to be signed in to Claude; the token path also *rewrites* the record when it refreshes, so a test run was writing to a live credential file. They have homes of their own now ([D188](SUMMARIZE.md#d188)). The two that remain fail either way and are genuine: `all subs support multimodal vision image content`, and `claude stream handles 429 with backoff retry` — the second was masked entirely by the credential, and the adapter takes its Haiku-fallback branch where the test expects a `rate_limited` event, which is **not chased down yet**. New: a turn holding its model across every round while the picker moves under it, the body naming the model without repointing the shared provider, the binding surviving a restart with `null` as the way to undo it, an unbound conversation refusing to send, and a binding that outlives what it names being held rather than silently moved. Also new: the OAuth client scraped from a bundle built the way the real one is — the production object told from the local config beside it, a partial scrape refused whole rather than half, the newest install winning and an unreadable one stepped over, and the recorded → extension → stated ordering ([D187](SUMMARIZE.md#d187)). The Claude sign-in leg is now covered where it never was: the consent URL's `state` and `S256` challenge, fresh on each Connect; a code refused for a wrong, missing or already-used state **before any network call**; the verifier sent at exchange hashing to the challenge that went out; and the callback page naming the rejection and escaping the id ([D186](SUMMARIZE.md#d186)). New: the fold stored in `.aida/panel.json` — round-tripped for a signed-out subscription and a placeholder, a `panel.json` edited into nonsense losing the fold rather than the request, `null` for a card nobody has folded, and the route taking a boolean only and an id the registry knows; plus the sign-in poll driven on a clock the test controls, including Cancel pressed while a `/subs` request is in the air ([D185](SUMMARIZE.md#d185)). **The six failures are the same six that fail on `master` without these changes** and are the environment class §6.2 records: they are in `subs-codex-claude.test.js` and reach `claudeAccessToken` for a home nothing was saved to, which only resolves on a machine whose `~/.claude/.credentials.json` carries a token — this one's does not, so they report `not_connected`. The prior note read: verified 2026-09-09: **925 total, 917 passing, 1 failing, 7 cancelled, 0 skipped**, across 60 files. **The one failure is the Windows-only mode class** and is not a defect in the thing it names: `a bash script gets a shebang, no BOM, and an executable mode` asserts `0o755` and NTFS reports `0o666`, because it has no executable bit and does not carry POSIX mode. It is the `.aida/token` gap §6.2 already records; the lesson [D160](SUMMARIZE.md#d160) taught about skipping visibly rather than passing vacuously has still not reached `scripts.test.js`. The 7 cancelled are `browser-tabs.test.js` timing out at file level and taking `mcp.test.js` subtests with it — a leaked handle rather than a failing assertion, so intermittent rather than fixed. New in `subs-codex-claude.test.js`: each Codex plan driven through the real `fetchQuota` against its own recorded payload, so a window is named by the seconds it states and Free's month stops reading as a week — the five that matter fail without the fix while plus and pro pass either way, which is the proof nothing changed for them. The test that read the real `~/.aida` and wrote a fixture email over a signed-in account's own now has a home of its own. The prior note read: verified 2026-08-26 at **824 total, 815 passing, 2 failing**, the second failure being `a refresh token round-trips at 0600` on that same NTFS mode class. New in `subs.test.js`: the Gemini dialect driven through the real adapter — a call handed back as `tool_use`, the model turn replayed byte for byte with its `thoughtSignature`, an error result reaching the model as an error, an unnameable result degrading to text, and one unreadable SSE frame not costing the rest of the answer ([D181](SUMMARIZE.md#d181)); plus `sessions.test.js` on hiding, including the documented recovery path *run* rather than described ([D180](SUMMARIZE.md#d180)). The earlier note read: verified 2026-08-25 at 765 total. Two new: `chat-turn.test.js` drives the real `/chat` against a stub that yields on a clock the test controls — a turn registered, stopped by route, detached and picked up again, and a pending approval parking it ([D173](SUMMARIZE.md#d173)–[D176](SUMMARIZE.md#d176)); `keep-awake.test.js` covers the counting and the honesty about refusal against a fake spawn, because a suite that really held a laptop awake would be a poor trade ([D177](SUMMARIZE.md#d177)). **The one failure is real and is Windows-only**: `a bash script gets a shebang, no BOM, and an executable mode` asserts `0o755` and NTFS has no executable bit, so it reports `0o666`. It passes on macOS, which is where that work was done, and it is the same class as the `.aida/token` gap §6.2 already records — the lesson [D160](SUMMARIZE.md#d160) taught about skipping visibly rather than passing vacuously has not reached `scripts.test.js`. The 2026-08-21 entry below described a 657-test run; the counts have moved since. Three new files: `compaction.test.js` (the archive survives, a group names its lines, a chain records what it superseded, the route checks the record like anything else written to disk), `evidence.test.js` (head-and-tail with the cut stated, condensing twice not counting the same cut twice, and the evidence being counted against the size limit *because* it is in the content), and `preview-parameters.test.js` (`describe()` against a **recorded request** rather than a restatement of the expression, and a local model described without being loaded). The panel's own derivations are **lifted out of `panel.js` and executed** rather than matched as source, which is the `page-submit.test.js` shape applied to a file that cannot be imported ([D139](SUMMARIZE.md#d139)). The skips are the PowerShell-only cases on a Mac that has none — they name the shell they need rather than passing vacuously, and the suite now **describes** a machine (`fakeShells`) rather than running on one, because a suite that only passes where PowerShell happens to be installed is a suite that tests the developer's laptop ([D160](SUMMARIZE.md#d160)). Two pre-existing macOS failures went with that: a Flow fixture compared a Windows path separator against a `join` that produces `/` off Windows. And `shell-tool.test.js` was made real off Windows — its command-as-a-file tests said `Write-Output` and returned early with a bare `return` when there was no PowerShell, so on a Mac they reported a tick having asserted nothing. They are about the tool path rather than about a dialect; the one that genuinely is Windows-only now skips visibly instead. Newest file: **`shells.test.js`** — the descriptor contract, that a command is one argv entry in both shells, that a named-but-absent shell resolves to nothing rather than to another one, and the routes that report or take a shell. `runner.test.js` gained the behavioural half: a real bash round trip for encoding, exit codes, a materialized script, `--noprofile`, EOF on stdin, and a process-group kill checked by watching for a grandchild's marker file that never appears. **The `browser-tabs.test.js` file-level timeout did not reproduce** on this run or the last — it is a leaked handle rather than a failing assertion, so treat it as intermittent rather than fixed; its own eighteen assertions all pass, and when it does fire it takes seven `mcp.test.js` subtests with it as `cancelled`. The 2026-08-19 entry claimed 530/530 and was wrong on any Windows clone with git's default `core.autocrlf` ([D145](SUMMARIZE.md#d145)); pinned, and they pass. `chat-keepalive.test.js` drives the real `chat()` against the exact bytes `sse.js` writes rather than reading its source ([D146](SUMMARIZE.md#d146)). Coverage also spans skills scoping and capability auto-enable, provider presets, key resolution order, model switching without a restart, streamed tool-call accumulation, the prompt preview, and the Chat tab's own markup — the prompt rail, the two button pairs, the session picker's two fixes, the delete confirmation, and the element picker, including that its injected script cleans up every listener it adds — plus three guards on the skill budget: every shipped skill must fit it alone, must still fit from a 200-character checkout path, and a trimmed skill must never be reported as used. Also: a rate limit read from the server's own headers ([D129](SUMMARIZE.md#d129)), a tool loop that ends on repetition rather than on a count ([D126](SUMMARIZE.md#d126)), an image refused before it reaches a model that cannot see ([D132](SUMMARIZE.md#d132)), `POST /files/stat` returning metadata and never contents ([D131](SUMMARIZE.md#d131)), the capture script carrying no P/Invoke and recommending no antivirus exclusion ([D135](SUMMARIZE.md#d135)), and every panel button id being named in `panel.js` ([D130](SUMMARIZE.md#d130)). **`page-submit.test.js` is the shape to copy**: it compiles `pageSubmit` from its own source and runs it against a fake page on a clock the test drives, because a source-string assertion is satisfied by the code written to satisfy it and cannot tell whether a branch is reachable ([D139](SUMMARIZE.md#d139)). |

**What works right now**, verified live rather than inferred:

```
19222 (extension "19222c")  ──┐
                           ├── AIDA agent 127.0.0.1:8787 ── relay baton
19223 (extension "19223c") ─┘

chatgpt     extension  main    READY  (signed out - no conversation id, quota-limited)
gemini      extension  main    READY  (signed out - conversation pinned, quota-limited)
deepseek    extension  main    READY  (signed in  - verified end to end)
kimi        extension  main    READY  (signed in  - verified end to end)
grok        extension  main    NOT    (permission_not_granted - needs a manual Allow)
perplexity  extension  main    NOT    (permission_not_granted - needs a manual Allow)
claude      extension  claude  READY  (signed in  - conversation pinned)
```

**A full 4-turn `chatgpt → gemini` run completes clean in ~40s**, both peers in the *same* browser. That is the first end-to-end pass: correct alternation, Gemini's conversation pinned from turn 2 and held, no timeouts. Runs can be started and controlled from the side panel (pause verified live: `running → pausing`, in-flight turn finishes), and **Ping** checks the browser transport on its own.

**Both peers may live in one browser.** Nothing special is required — turns are sequential, so the tab activation each turn needs simply alternates. A relay does not need two browsers; two browsers are for keeping two *sessions* of the same site, or two different logins, apart.

**Output is clean on the Claude and Gemini legs.** §10.6 (thinking summary relayed instead of the answer) is fixed — [D23](SUMMARIZE.md#d23) — as is Gemini relaying its own "Gemini said" a11y label ([D25](SUMMARIZE.md#d25)).

**The intermittent blocker is not code:** ChatGPT signed out answers for a while, then stalls permanently — it accepts the prompt, mounts a thinking placeholder, and never renders text ("You're using our basic model"). The quota resets after an hour or so and it works again. Sign in to make the leg dependable.

### 0.1 Pending — carried, not forgotten

P1, P2 and P4 are written and reviewed but **have never been observed working**. None is blocked on code: each needs a live condition that cannot be manufactured from this side. They are listed here so the gap stays visible, because the failure mode of an unverified path is that it gets quietly counted as done.

~~**P3 sits with them and is a decision rather than a wait.**~~ **Settled
2026-08-21** — the budget was the wrong instrument. A skill a model cannot use
is now refused with a reason rather than trimmed to make room, and the character
budget stopped deciding anything ([D162](SUMMARIZE.md#d162)). Measured before it
changed: `browser-control` was reaching **no model at all**, the 230M one and
the 1,050,000-token one alike, because it sorted last in a first-fit list.

| # | Pending | What it needs | Why it cannot be closed alone |
| --- | --- | --- | --- |
| P1 | **A relay run reaching task completion.** Turns alternate and a 4-turn run has finished (§0), but no relay has ever driven a task to its *end state*. | One dependably signed-in second peer. | The peers are not available: Gemini accepts a prompt and never speaks, DeepSeek is signed out, and Kimi/Grok/Perplexity/Claude have no tab open. Signing in is a human action in a real browser. |
| P2 | **`busy_after_reload` firing.** The *first* refusal is verified — a `busy` submit reloads the conversation and retries ([D66](SUMMARIZE.md#d66)). The second refusal, the one that gives up, has never executed. | A page that is still busy *after* a reload. | It only appears when a site pins its Stop control through a full page load. That is a site bug appearing on someone else's timetable; forcing it would mean faking `generating`, which tests the fake and not the path. |
| P4 | **The desktop capture panel pass**, now on two platforms. Region, window, desktop and per-monitor all work from the Windows script ([D134](SUMMARIZE.md#d134)); none has been taken through the panel button that calls them. The macOS script ([D160](SUMMARIZE.md#d160)) has had **only `monitors` run**, which reads no pixels — no picture has been taken through it at all. | One pass at four buttons on an unlocked machine, per platform. | Not blocked - it was interrupted. The machine locked itself mid-session, and a locked screen is the one thing this cannot photograph; the work was then put on hold. macOS adds a second reason to do it deliberately rather than in passing: Screen Recording permission cannot be probed for, and without it a capture *succeeds* and returns the wallpaper. The route, the agent side and the image pipeline are each verified, which is exactly the shape that gets counted as done. |

**Do not close P1, P2 or P4 from a test.** A unit test can assert the branch exists - several do - and that is not the same claim. P1 is done when a run reports completion against a real peer; P2 when the `busy_after_reload` error is seen in a real log; P4 when four buttons have each produced a picture, on each platform that claims to take one. Until then this table stays.

**P3 was different in kind and is why it could be closed here:** it was never
waiting on a live condition, only on somebody deciding what the budget was for.

**Standing rule these are an instance of:** the last commit shipped a supervisor whose restart log printed before the restart happened, and the restart never happened ([D88](SUMMARIZE.md#d88), §16). A path that has only been read is a path that has not been run.

### 0.2 Everything open, in one list

An index, not a second copy: each row points at the section that already holds
the reasoning. It exists because the open work is spread across five places by
the file's own structure — §0.1 for the unverified, §10 for the questions, §14.2
for the phases — and "what is left?" was becoming a question you had to read the
whole document to answer.

**Blocked on a live condition** — none of these is code.

| | | Where |
| --- | --- | --- |
| P1 | A relay run reaching task completion | §0.1 |
| P2 | `busy_after_reload` firing for real | §0.1 |
| P4 | The desktop capture panel pass, on **both** platforms. macOS has taken no picture at all — only `monitors`, which reads no pixels | §0.1 |
| | **A reopened turn shows its reasoning merged at the top**, not beside each command — the live view is fixed, the record is still one `thinking` string on the message ([D172](SUMMARIZE.md#d172)) | §16 |
| | Flow driven end to end on bash | §14.2 Phase 8 |
| | The two-browser relay re-run with a signed-in ChatGPT, and its `stop` selector confirmed | §14.2 Phase 7 |
| | Grok and Perplexity driven through a turn — both label send *Submit* | §14.2 Phase 7 |
| | The launcher run on **Linux** ([D161](SUMMARIZE.md#d161)) | §15.0 |
| | **A long tool loop driven through in-turn compaction, live.** The mechanism is in and unit-tested ([D182](SUMMARIZE.md#d182)) — the newest five results stay whole, older ones condense, and a stubbed 12-round loop compacts exactly what ages out. What has not happened is a real 20-call run on Antigravity and on an `openai-compat` model, watching `chars` in `chat_finished` stop growing while the model still finishes the task from the condensed history | §17.7 |

**Waiting on a decision** — these change what gets built, not how.

| | | Where |
| --- | --- | --- |
| §10.1 | Claude Desktop or Claude Code. Gates all of Phase 6 | §10 |
| §17.11 | **A detached turn has no deadline** — it runs until it finishes or is stopped, so a hosted model bills with nobody attached. Chosen deliberately ([D174](SUMMARIZE.md#d174)); `chat_finished` records `attached` so it is answerable after the fact. Revisit if an abandoned turn ever costs real money | §17.11 |
| §17.11 | **An agent restart while a turn is detached loses its prose.** The turn's record is in memory; Phase 6's *"Checkpoint every turn"* is where that is solved, and it is blocked on §10.1. The commands survive, through [D167](SUMMARIZE.md#d167)'s `jobId` reconnection | §17.11 |
| §17 | **Streamed prose, thinking and the approval card still follow by position**, so they still have the 120px cliff [D208](SUMMARIZE.md#d208) measured: a single paint that tall drops the follow for the rest of the turn, and only the boundary `catchUp()` recovers it. Running tools were moved to the clock; these were left, deliberately and in scope. The fix is the same shape — read the slack *before* the mutation, or hold a follow flag only reader input clears | §17 |
| §17 | **A scrollbar drag may buy no grace.** `READER_INPUT` listens for `wheel`, `pointerdown`, `touchstart` and `keydown`; whether Chrome dispatches `pointerdown` for a `::-webkit-scrollbar` drag is **not measured**. `#log` has no `tabindex`, so the keyboard cannot scroll the transcript either — which leaves the bar as the only non-wheel way to move, and a reader using it would be taken to the end at every boundary with no ten seconds of their own | §17 |
| §17 | **`loadEarlier` compensates a prepend by hand while Chrome's scroll anchoring is on.** `overflow-anchor` appears nowhere in the CSS, so the browser may already have adjusted before `scrollHeight` is read, and the `scrollTop +=` would double it. Anchoring is skipped at offset zero and the trigger is `scrollTop < 240`, so it would jump sometimes and not others. Reasoned, not measured — it needs an eye on a long transcript | §17 |
| §17 | **None of the WebSocket transport has been seen live, and it is now the default** ([D218](SUMMARIZE.md#d218), [D220](SUMMARIZE.md#d220)). Unverified specifically: whether an MV3 service worker may open `ws://127.0.0.1` with no `ws`-scheme host permission — none was added, because `ws`/`wss` are not valid schemes in a `host_permissions` match pattern and a WebSocket is not subject to CORS. If that is wrong every turn quietly falls back to SSE, paying one failed handshake a minute. Every test drives either Node's WebSocket against a real listener or a fake socket against `live.js`, which is the protocol and the lifecycle but not the browser: `new WebSocket(url, protocols)` from an MV3 worker and from the served panel, the subprotocol echo the browser *requires*, the cookie handshake, and whether a socket survives the worker being collected are all unexercised. D220 makes the recovery from each of those failures automatic rather than permanent, which is the point — but it is recovery from failures still nobody has watched happen. Set `chatTransport: 'ws'` and use it before trusting it | §17 |
| §17 | **Whether WebSocket traffic keeps an MV3 worker alive is assumed, not measured.** The heartbeat is deliberately an application `ping` message rather than a protocol ping, on the reasoning that a port message is the extension API call that resets the ~30s idle timer and a protocol pong is answered in C++ without waking JavaScript. That reasoning is sound and untested here — a turn that shells out for minutes is the case that would show it | §17 |
| §17 | **A turn that was streaming when the socket died does not re-attach itself.** The connection reconnects on its own now and rejoins its room ([D220](SUMMARIZE.md#d220)), but a *turn* subscription is not restored with it: the reader is told `ws_closed` and the panel marks the run lost. The turn itself carries on — it was never the socket's — and `follow` would pick it back up, but nothing does that automatically. The transcript catches up on the next sync, so what is lost is the live drawing of that one reply, not the reply | §17 |
| §17 | **A sync above the drawn window is still a full redraw.** The ordinary case no longer is — the two transcripts are compared and only the part that disagrees is redrawn, so the scroll position and any expanded "Show earlier" survive a message arriving from another device ([D220](SUMMARIZE.md#d220)). What still rebuilds: a line changing *above* the rendered window, and a compaction moving. Both are rare and both move every summary on screen, so rebuilding is the honest answer rather than a gap — but if a long conversation is being edited from two places at once, the jolt is still there | §17 |
| §17 | **The web panel cannot change its transport.** `chatTransport` is set on the extension's options page, which writes `chrome.storage.local`; the served panel's shim keeps its settings in `localStorage`, so the two are separate stores. Now that the default is `ws` this works in the panel's favour — it gets the socket without being told to — but a web-panel user who needs to rule the socket out has no control to do it with, and must fall back on the automatic one | §17 |
| §17 | **A wake costs a revision request, and the mouse is one of the signals.** Every presence signal — at most one every five seconds — runs a sync, which is a `GET /sessions/:id/sync` even when the socket is healthy and in its room. That is deliberate: the case the wake exists for is a connection that *says* it is fine and is not, so trusting the connection to decide would skip exactly the check that matters. The cost is one small loopback request per five seconds of somebody actively using the panel, which is less than the three-second poll it replaced — but it is not nothing, and over Tailscale from a phone it is a request over the network rather than over loopback ([D220](SUMMARIZE.md#d220)) | §17 |
| §17 | **A refresh by hand can be silently declined.** Pressing the live mark ends in `syncOpenSession({ now: true })`, which returns without doing anything while a turn is streaming, a save is waiting or in flight, or another sync is already running — and `refreshLive` logs nothing for that case, so the balloon shows the socket and the room checked and then simply stops. The connection half of the press is unaffected and is the half that matters; the transcript half may not have happened ([D240](SUMMARIZE.md#d240)) | §17 |
| §17 | **A dot opens folds and nothing closes them.** `revealStop` opens every `details` between the log and a stop and leaves them open, which is [D239](SUMMARIZE.md#d239)'s rule applied deliberately — but one dot in a forty-command box opens that box for good, and a reader who was folding as they went has to fold it again by hand. There is no undo and no record of what the dot opened ([D240](SUMMARIZE.md#d240)) | §17 |
| §17 | **Which Claude models reason adaptively is a table here, not a capability read.** `thinksAdaptively` in `claude.js` decides from the model name, so a family released next month takes a fixed budget — and comes back reasoning in silence — until someone edits it. The capability *is* published, on `GET /v1/models` under `thinking.types`; `subs/claude/api.js` keeps `max_input_tokens` and `max_tokens` from that response and discards the rest. Recording it and reading it is the fix that stops this going stale ([D241](SUMMARIZE.md#d241)) | §17 |
| §17 | **Every Antigravity model is now asked for its thoughts, including any that cannot be.** The gate is `supportsThinking: false`, which no record carries, so `thinkingConfig` goes out for all of them. A model that rejects the field fails the whole turn: nothing retries without it, and no model is known to do this — but none was being sent it before either ([D241](SUMMARIZE.md#d241)) | §17 |
| §17 | **`output_config.effort` passes AIDA's rungs through unmapped.** `xhigh` and `max` are this project's rungs; whether Anthropic's adaptive thinking accepts them is **not verified** — only `low`/`medium`/`high` are known good, and `anthropic.js` has passed them through unmapped for as long as it has existed. A user on `xhigh` may be sending a value the wire refuses ([D241](SUMMARIZE.md#d241)) | §17 |
| §17 | **"Reasoned — no summary returned" is live-only.** It is a remark about the request, deliberately kept out of the record so nothing rereads it as the model's own words — which means reopening that conversation shows the turn with no Thinking box at all, and the fact that reasoning happened is gone ([D241](SUMMARIZE.md#d241)) | §17 |
| §17 | **`coveredByCapture` splits paths with `basename`, which does not split a backslash off Windows.** Found because `traffic-capture.test.js` fails on macOS and passes where its baseline was recorded. Not fixed — it is unrelated to the work in hand, and the test is asserting the Windows behaviour the function was written for | §12 |
| §10.2 | Distribution: Web Store or unpacked | §10 |
| §10.5 | Refusal fallbacks: adapter's business or the caller's | §10 |

**Actionable now** — no dependency, just undone.

| | Why it matters |
| --- | --- |
| **`exec.test.js` skips eight tests off Windows.** Allowlist, output truncation, kill, timeout and audit completeness are all gated on `resolvePowerShell()`, so `/exec`'s policy paths are **untested on bash**. Same shape as the `shell-tool.test.js` fix in [D160](SUMMARIZE.md#d160) and not carried through to this file. | These are the paths that decide whether a command runs at all |
| **`browser-tabs.test.js` leaks a handle** and times out at file level, taking seven `mcp.test.js` subtests as `cancelled`. Has not reproduced in the last several runs | The reason the suite could exit non-zero while reporting `fail 0` |
| **Coverage for what live relay runs caught** — a turn settling on empty text, a broadcast reaching two browsers, `instance_required`, a pinned conversation id | Each was a real failure with no test |
| **Lint config** | Deferred, not blocking |
| **Two different decisions are both numbered D173**, so `SUMMARIZE.md#d173` is ambiguous: `b42624c` used it for the turn-the-agent-owns model and `fef563a` for what a turn costs. Roughly half the twelve references land on the wrong record — `openai-compat.js` and the §16 spend traps mean the second, §17.11 and the turn rows mean the first. Renumbering is mechanical but rewrites references across two authors' commits, so it is flagged rather than done | Every `#d173` link is a coin toss, and the records read as one decision |
| **The panel half of [D163](SUMMARIZE.md#d163)–[D165](SUMMARIZE.md#d165) has not been run in a browser.** The agent half is verified live — a compacted session keeping all four messages on disk with its group, and `/chat/preview` returning resolved parameters — and the panel's own derivations (`liveView`, `compactionBoundaries`, `condense`, `withEvidence`) are lifted out of `panel.js` and executed in the suite. What has *not* happened: pressing Compact in a side panel and watching the summary appear above the lines since, or reading the parameter block on screen | A derivation that is right and a pane that never draws it are the same bug to the person looking at it |
| **`browser-control` has not been driven by an Antigravity model.** The skill now *reaches* it — [D181](SUMMARIZE.md#d181) gave the adapter tools and taught it to report its context window, so `/chat/preview` offers Antigravity the same skill it offers a hosted vendor, verified live 2026-08-26. What is untested is a model actually following it: the live turn that proved the tool loop ran `run_shell` directly, not a CDP command out of the skill | Same gap as the row below, one model further along |
| **`browser-control` is unverified against a real model.** It grew from 5,444 to 10,170 characters and every command in it was run by hand against the live browser, but no model has been given the skill and asked to use it — the local models are under its floor and a hosted one spends the user's budget ([D162](SUMMARIZE.md#d162)) | A skill is instructions a model follows, and following them is the part that has not been observed |

**Blocked on missing tooling**

Phase 5 (delegation, six items) needs a `codex` CLI; Phase 6 (orchestration,
twelve items) needs §10.1 answered; D1 and D3 need a `claude` binary. All three
are listed in full in §14.2 and none is a code problem.

**Known weak points, not yet failures** — carried in §14.2 under each phase
rather than repeated here: the settle rule is still a quiet-window heuristic,
two Claude selectors break loudly rather than degrade, `maxTurns: 0` removes the
primary circuit breaker, the relay transcript is in memory only, `refusalTurn`
costs six seconds on every ChatGPT turn that is not refused, the 256 KB line is
drawn under the smallest refusal measured rather than at a discovered boundary,
and the site adapters are one file against eight third parties.

---

## 1. Why two pieces

A Chrome extension is sandboxed. It cannot spawn a process, read arbitrary files, or open a raw socket. So AIDA is split:

| Piece | Runs where | Owns |
| --- | --- | --- |
| **Extension** (MV3) | Browser | UI (side panel), page context, user intent |
| **Agent** (Express) | `127.0.0.1` on the user's machine | AI provider calls, API keys, PowerShell, filesystem |

```
┌─────────────────────── Chrome ───────────────────────┐
│  side panel (UI)  ── content script (page context)   │
│         │                                            │
│    service worker  ── the only thing that talks out  │
└─────────┼────────────────────────────────────────────┘
          │  HTTP + SSE, localhost only, bearer token
┌─────────▼──────────── Node / Express ────────────────┐
│  /chat  ── provider adapters ── Anthropic | custom   │
│  /exec  ── PowerShell runner (allowlist + approval)  │
│  keys live here, never in the extension              │
└──────────────────────────────────────────────────────┘
```

Native Messaging was considered and rejected — see [D1](SUMMARIZE.md#d1). The cost of the chosen path is a listening port, so §6 is not optional.

---

## 2. Repo layout

The shape, not the contents — §11 is every file.

```
aida-chrome/
├── PLAN.md · SUMMARIZE.md · README.md · docs/
├── config.json                # committed; shell policy, relay routing, providers, no secrets
├── skills/                    # instructions a surface may hand a model
├── agent/                     # ── Node + Express, the privileged half
│   ├── src/
│   │   ├── server.js          # app wiring, listen on 127.0.0.1
│   │   ├── middleware/        # auth, paired-origin allowlist, error shaping
│   │   ├── routes/            # one file per group in §5
│   │   ├── providers/         # the adapter layer — the only place a vendor name appears
│   │   ├── shell/             # PowerShell: resolve, run, gate, audit
│   │   ├── tools/             # what a model may call, and the guard on the loop
│   │   ├── flow/              # the ChatGPT → PowerShell loop
│   │   ├── relay/             # two-peer runs, over the extension or over CDP
│   │   ├── browser/ desktop/  # the machine and the browser, behind routes
│   │   ├── sessions/ skills/  # chat state and the instructions it may carry
│   │   ├── mcp/               # AIDA as an MCP server
│   │   └── web/               # the side panel served on the port, its password (D210)
│   └── test/                  # node:test, 45 files
├── extension/                 # ── Chrome MV3, the unprivileged half
│   ├── background.js          # service worker: all agent traffic
│   ├── lib/worker-handlers.js # the message table, shared with the web panel (D210)
│   ├── lib/sites/index.js     # ⚠ all third-party DOM coupling, in one file
│   ├── content/               # the one content script, chatgpt.com only
│   ├── sidepanel/             # Chat, Flow, Relay, Models
│   ├── web/shim.js            # chrome.* for the panel when the agent serves it
│   └── options/               # pairing, browser name, per-site grants, web password
└── cdp/                       # live verification harness — adapters are not mocked (D14)
```

Two boundaries worth keeping intact: **`agent/src/providers/` is the only place a
vendor name appears**, and **`extension/` never holds a key** — it holds the
pairing token and nothing else.

---

## 3. Provider adapter layer

The point of the layer: swapping providers is a config change, not a code change. Every adapter implements one contract and normalizes to one event stream.

```js
// providers/base.js
/**
 * @typedef {Object} Provider
 * @property {string} name
 * @property {(req: ChatRequest) => AsyncIterable<StreamEvent>} stream
 * @property {() => Promise<{ok: boolean, detail?: string}>} test
 */

// ChatRequest  { messages, system, tools, maxTokens, signal }
// StreamEvent  { type: 'text',  text }
//              { type: 'thinking', text }
//              { type: 'tool_use', id, name, input }
//              { type: 'done',  stopReason, usage }
//              { type: 'error', message, retryable }
```

Adapters normalize *to* this shape; nothing above the adapter layer knows which vendor answered.

### Built-in adapters

**`anthropic`** — official `@anthropic-ai/sdk`. Default model `claude-opus-5`. Stream with `client.messages.stream(...)`, map `content_block_delta` → `text`, and use `.finalMessage()` for the terminal `done` event. Use `thinking: { type: "adaptive" }` for anything non-trivial, `output_config: { effort: "high" }` as the default and `xhigh` for agentic/tool-heavy turns. Stream always — `max_tokens` above ~16k on a non-streaming request risks an HTTP timeout.

> Note on scope: "custom AI provider API" pulls toward provider-neutral code, while the best-supported adapter here is the first-party Anthropic SDK. The plan keeps both — `anthropic` uses the real SDK, `openai-compat` covers everything else. Say the word if you'd rather AIDA be Anthropic-only (drops the abstraction entirely) or vendor-neutral raw-HTTP everywhere (loses SDK features like typed tool use and prompt caching).

**`openai-compat`** — the escape hatch for "custom provider". Takes `{ baseUrl, apiKey, model, headers }` and speaks the widely-cloned `/v1/chat/completions` SSE shape. One adapter covers self-hosted gateways, local runtimes, and internal proxies without new code.

### Config

`config.json` at the repository root — **committed**, and never sent to the extension:

```json
{
  "defaultProvider": "anthropic",
  "providers": {
    "anthropic": { "type": "anthropic", "model": "claude-opus-5" },
    "work-gateway": {
      "type": "openai-compat",
      "baseUrl": "https://gateway.internal/v1",
      "model": "internal-large"
    }
  }
}
```

Keys come from env (`ANTHROPIC_API_KEY`, `AIDA_PROVIDER_<NAME>_KEY`), so the config file stays safe to read and diff. `GET /providers` returns names and models only — never key material.

---

## 4. Shell execution

The whole reason for a local agent, and the whole reason for §6.

**Two shells, described rather than assumed** ([D160](SUMMARIZE.md#d160)). One
descriptor per shell in `agent/src/shell/shells.js`, the same shape the provider
adapters take: PowerShell and bash today, a third is an entry in that file and
nothing else. Everything above it — jobs, policy, the tool, Flow — knows only
that a shell turns a command into argv and may want some environment set.

**Runner** — `child_process.spawn`, never `exec`, never a shell string. The
command is one argv entry, so there is no second layer of shell parsing to
escape out of:

```js
spawn(bin, shell.commandArgs(script), { cwd, env, detached: !win32 })
```

**Resolved once at startup, by probing.** The platform decides the *preference
order* — PowerShell first on Windows, bash first elsewhere — and what is
installed decides the answer, so a Windows machine with git-bash and a Mac with
`pwsh` both get what they actually have. `/health` reports `shells` and
`defaultShell`; `config.defaultShell` pins one and is a request rather than an
override, because a typo must not leave the machine with no shell at all.

`-NoProfile` / `--noprofile --norc` keep the user's profile scripts out of the
execution path. `-NonInteractive` makes a PowerShell prompt fail fast; bash needs
no equivalent, because the runner gives the child no stdin and a `read` therefore
gets EOF immediately.

**A named shell that is not installed is refused, never substituted.** A
PowerShell command handed to bash fails with `command not found`, which reads as
a broken command rather than a wrong shell — and the model then rewrites
something that was never wrong.

**The command itself does not travel on the command line.** Every command a model runs — Flow ([D141](SUMMARIZE.md#d141)), Chat and MCP ([D156](SUMMARIZE.md#d156)) — is written to a `.ps1` first and invoked by path, so argv carries a short filename. Windows caps a process command line at 32,767 characters and libuv refuses a longer one *before a process exists*, by throwing rather than by the runner's `error` event: measured at 32,439 characters of command, and 1,019 with a visible console, whose launcher base64s the command twice. A spawn refused anyway fails the job with an `exit` event; it must never throw out of `start`, which is called from `decide` before the waiting caller is released.

**Job model** — commands are long-lived, so they get IDs rather than a blocking response:

| Route | Does |
| --- | --- |
| `POST /exec` | create job → `{ jobId, status }` |
| `GET /exec/:id/stream` | SSE: `stdout` / `stderr` / `exit` events |
| `POST /exec/:id/kill` | terminate the process tree |
| `GET /exec/:id` | final status, exit code, truncated output |

Per job: configurable timeout (default 120s, hard ceiling), output cap with truncation marker, working directory pinned to a configured root.

Which shell a job ran in is on the approval card, in the tool result, and on
**both** audit lines. With one shell the command text said which interpreter ran
it; with two it does not — `rm -rf .` and `Remove-Item -Recurse .` are the same
instruction to different machines.

**Policy** (`shell/policy.js`) — four modes:

- `off` — execution disabled entirely. **This is the default on first run.**
- `approve` — every command surfaces in the side panel with the exact script text; nothing runs until the user clicks Run. Recommended day-to-day mode.
- `allowlist` — commands matching configured patterns run unattended; everything else falls back to `approve`.
- `auto` — every valid command runs unattended. Flow shows a persistent red warning while selected.

Never a blocklist — see [D4](SUMMARIZE.md#d4) for why, and for why `approve` is the working mode rather than a training-wheels one.

---

## 5. HTTP surface

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | version, `shells` (every shell that resolved) and `defaultShell`, provider count, `browsers` (attached extensions, by name) and `frontends` (paired origins — **not** a liveness signal) |
| `POST` | `/pair` | one-time token handshake (see §6) |
| `GET` | `/whoami` | which caller the request authenticated as, and `machine` — the agent's hostname, which the panel's wordmark shows ([D211](SUMMARIZE.md#d211)); here, not on `/health`, because `/health` answers anyone — mounted on the app itself, after the auth guard |
| `GET` | `/` | the side panel itself, served — or the login page, or, with no password set, a warning ([D210](SUMMARIZE.md#d210)) |
| `GET` | `/ext/*` | the panel's files (`sidepanel/`, `lib/`, `vendor/`, `web/`, `ui.css`), session only |
| `POST` | `/web/login` | password → session cookie; five wrong in a row lock it until a password is set again ([D248](SUMMARIZE.md#d248)) |
| `POST` | `/web/logout` | drop the session |
| `GET` `POST` `DELETE` | `/web/password` | status (never the hash), set, remove — **bearer token only**; set and remove end every web session |
| **Providers** | | |
| `GET` | `/providers` | configured providers, **asserted never to return key material** ([D51](SUMMARIZE.md#d51)) |
| `POST` | `/providers/:name/test` | round-trip check |
| `PUT`&nbsp;/&nbsp;`DELETE` | `/providers/:name/key` | write or remove a key file under `.aida/keys/` — never `config.json` ([D77](SUMMARIZE.md#d77)) |
| `POST` | `/providers/:name/key/test` | does this key work, before it is saved |
| `POST` | `/endpoints/test` | send one short message to an unsaved OpenAI-compatible endpoint and return the reply ([D251](SUMMARIZE.md#d251)) |
| `POST`&nbsp;/&nbsp;`DELETE` | `/endpoints`, `/endpoints/:name` | add one (URL → `.aida/endpoints.json`, key → `.aida/keys/`), or remove it with its key and tick |
| `GET`&nbsp;/&nbsp;`PUT` | `/endpoints/:name` | read one whole for the edit form, full URL included and never the key; or change its URL, model, limits and tool calls — never its key or name ([D253](SUMMARIZE.md#d253)) |
| `POST` | `/providers/:name/model` | switch model without a restart |
| `POST` | `/providers/:name/options` | per-model knobs, resolved against what the model offers ([D89](SUMMARIZE.md#d89)) |
| `POST` | `/providers/:name/download` | fetch local weights, with progress |
| `DELETE` | `/providers/:name/weights` | delete them again |
| `POST` | `/providers/:name/{load,unload}` | bring a local model up or put it down |
| `POST` | `/providers/:name/device` | GPU or CPU for a local model; persisted, then reloaded |
| **Chat** | | |
| `POST` | `/chat` | SSE stream of `StreamEvent`, including the agentic tool loop |
| `POST` | `/chat/preview` | the exact outgoing body — system, transcript, unsent draft ([D108](SUMMARIZE.md#d108)) |
| `POST` | `/chat/compact` | summarise the transcript into the prompt rather than a faked turn ([D87](SUMMARIZE.md#d87)). Runs until it finishes or until it is stopped — there is no deadline. `id` names it so it can be |
| `POST` | `/chat/compact/stop` | end a running compaction by that `id`. The partial summary is discarded, and the original request answers `409 compact_stopped` |
| `GET`&nbsp;/&nbsp;`POST`&nbsp;/&nbsp;`PATCH`&nbsp;/&nbsp;`DELETE` | `/sessions[/:id]` | chat sessions: list, create, read, rename or re-point, delete (§17) |
| `GET`&nbsp;/&nbsp;`PUT` | `/memory` | the memory file behind §17.6 |
| `GET` | `/skills` | every skill folder, **including the ones that failed to parse** — a typo in `skill.json` must not become a skill that silently never runs. Also `shells`, which is what `run_shell` would actually run |
| **Shell** | | |
| `POST` | `/exec` | create a shell job. `shell` names one; absent takes the machine default, and one that is not installed is a 400 ([D160](SUMMARIZE.md#d160)) |
| `GET` | `/exec/:id` | job snapshot |
| `GET` | `/exec/:id/stream` | SSE stream of job output |
| `POST` | `/exec/:id/decision` | approve or deny a pending command |
| `POST` | `/exec/:id/kill` | stop a job |
| `GET`&nbsp;/&nbsp;`POST` | `/policy/shell` | read or set the execution mode, within the configured ceiling |
| **The machine** | | |
| `POST` | `/files/upload?name=…` | the file itself as the body (≤ 1 GB, streamed) → `.aida/uploads/yyyyMMdd-HHmmss-<sha256:16>.<ext>`, one flat folder beside `.aida/uploads/index.json` (`{ stored: uploaded }`); answered with the metadata `/files/stat` gives, named as sent. Writes, **never returns contents**; nothing the sender says reaches the path ([D213](SUMMARIZE.md#d213)) |
| `POST` | `/files/stat` | metadata for an absolute path — size, mtime, kind. **Never contents** ([D131](SUMMARIZE.md#d131)) |
| `GET` | `/desktop/monitors` | what displays there are to choose from |
| `POST` | `/desktop/shot` | capture desktop, one monitor, the active window, or a dragged region ([D134](SUMMARIZE.md#d134)). A panel action; **not a tool** |
| **The browser** | | |
| `GET` | `/browser/tabs` | open tabs, through CDP |
| `POST` | `/browser/tabs/close` | close one listed tab; when it is the last, a new tab is opened first so the browser stays open ([D261](SUMMARIZE.md#d261)) |
| `POST` | `/browser/page` | read one page's text |
| `POST` | `/browser/pick` | click one element and get back how to find it again ([D115](SUMMARIZE.md#d115)). Every frame of every visible tab listens, and the reference names the frame when it is not the top one ([D203](SUMMARIZE.md#d203)) |
| `POST` | `/browser/shot` | photograph a dragged rectangle or the whole scrolling page ([D133](SUMMARIZE.md#d133)) |
| `GET` | `/bridge/stream?instance=<name>` | extension ⇄ agent channel — SSE down, `POST /bridge/response` back. `instance` names the browser ([D15](SUMMARIZE.md#d15)) |
| `ALL` | `/mcp` | Streamable HTTP MCP transport — 404 unless `mcp.enabled` (§12.1) |
| **Gateway** | | |
| `POST` | `/v1/messages` | the Anthropic Messages wire, for a client that speaks it (Claude Code). **Streaming is opt-in**, as on the real API: no `stream: true` returns one `message` document. Blocks are opened in the order the provider emits them, `tool_use` is relayed as a `tool_use` block whose arguments ride in an `input_json_delta`, and `thinking` is relayed only when the request enabled it. `stop_reason` and `usage` come from the provider's `done` event; `tool_choice` and `thinking.budget_tokens` are forwarded as themselves |
| `POST` | `/v1/responses` | the OpenAI Responses wire, for Codex. Streaming is opt-in here too. `input` may be a string or the item array, and a client's `function_call` / `function_call_output` items survive as themselves rather than becoming empty `user` turns. A relayed call is a `function_call` output item and the response **completes** — the client runs it and opens a new request. Each run of prose is its own message item, so text either side of a call is two items rather than one. A turn cut at the cap is `incomplete` with `incomplete_details`; content parts are `output_text` with `annotations`, and a failure is the response object in a `failed` state |
| **Flow** | | |
| `GET` | `/flow` | every Flow run |
| `POST` | `/flow/start` | bind the active ChatGPT conversation and start its protocol monitor. `shell` is fixed for the run, because the setup prompt teaches one shell's syntax ([D160](SUMMARIZE.md#d160)) |
| `POST` | `/flow/conversation` | re-bind to a different conversation |
| `GET` | `/flow/:id` | durable Flow state, current request, buffered-result flag, and history |
| `GET` | `/flow/:id/stream` | Flow state/history events over SSE |
| `POST` | `/flow/:id/{pause,stop}` | checkpoint or terminate the ChatGPT → PowerShell loop |
| `POST` | `/flow/:id/resume` | continue it, optionally changing mode or console visibility |
| `POST` | `/flow/:id/decision` | approve or deny the exact pending Flow command |
| **Relay** | | |
| `GET`&nbsp;/&nbsp;`POST` | `/relay` | list runs, or start a two-peer run (§13.5). `conversations` seeds each peer's chat id ([D16](SUMMARIZE.md#d16)); `limits.maxTurns: 0` means unlimited ([D18](SUMMARIZE.md#d18)) |
| `GET` | `/relay/sites` | probe every site adapter against its live page; available even when relay runs are disabled |
| `POST` | `/relay/open/:site` | open one selected model site in its configured browser; startup opens none; available even when relay runs are disabled |
| `POST` | `/relay/site/:site/instance` | re-point one site at a different browser. Mutates `config.relay.sites` **in place** so the routed transport sees it without a restart, and writes it back to `config.json` so it survives one ([D45](SUMMARIZE.md#d45)) |
| `GET` | `/relay/last/:site` | the reply currently on that site's page, read through `webchat.poll` so it extracts exactly as a relayed turn would. Backs *Grab last* ([D34](SUMMARIZE.md#d34)) |
| `POST` | `/relay/ping` | ping-pong between two attached browsers — transport only, no chat UI, available even when relay runs are disabled. Body `{from, to}` optional; defaults to the first two attached |
| `GET` | `/relay/:id` | one run's snapshot |
| `GET` | `/relay/:id/stream` | SSE: turns, progress, state changes; replays the transcript |
| `POST` | `/relay/:id/{pause,resume,stop,end}` | the §13.7 controls — 404 unless `relay.enabled` |

Everything except `/health`, `/pair` and the web panel's own pages and login requires `Authorization: Bearer <token>` (or a web-panel session cookie plus its CSRF header). With `host: "0.0.0.0"`, a caller from another address is held to much less — see §6.1.

All shell entry points share `visiblePowerShell` (default `true`). On Windows,
the visible runner opens a separate normal PowerShell console for each job,
mirrors its output into the job stream, records the exit code, and then waits
for Enter before closing. The command timeout ends when execution finishes,
not when the user closes the completed window. Flow may override visibility
for one run through its checkbox; `/exec`, MCP, and provider tool calls use the
configured default. Setting it to `false` retains the hidden pipe runner.

Flow calls are materialized before execution as UTF-8 `.ps1` files under
`flowScriptDirectory`, which defaults to repository-root
`./aida-temp-script`. The page cannot select the path or filename. AIDA derives
a safe, unique name from the call id, writes only after policy approval, and
invokes that file behind a UTF-8 preamble. Files are retained and gitignored so the user
can inspect exactly what ran. Job snapshots, Flow state/history, and successful
`aida_result` payloads include the script path.

**That directory is also the job's working directory** ([D44](SUMMARIZE.md#d44)),
so a relative path in a model-authored command writes there instead of into the
repository root. The page still cannot choose `cwd`; it is derived from
`flowScriptDirectory` like the script path is.

The setup prompt (`flowSetupPrompt`) names that directory and states the
constraints that follow from it — multi-line is fine, `-NonInteractive` forbids
`Read-Host`, and the folder is the model's workspace unless the user names
another location. This is protocol, not documentation: a model that assumes an
inline one-liner writes `;`-chained commands, one that assumes a terminal waits
forever, and one that assumes the repository root scatters files across the
checkout.

It also separates **the artifact from the generator**. A model writing
PowerShell that writes a file has two things in front of it and one set of
instructions, so "100 buttons, no for loop" gets applied to the script as well
as the page — 100 literal lines instead of a loop emitting 100 literal buttons.
Both readings satisfy the words; only one satisfies the request. The example is
in the prompt rather than the principle alone, because stated abstractly it is
the kind of line that gets paraphrased into uselessness.

**A command has no length cap, and neither does the body it travels in.** The
64,000-character limit and the 1mb `express.json` limit are both gone: a long
plan or document arriving as one call is ordinary work, and refusing it made
AIDA the obstacle. Note `express.json` needs its limit **passed explicitly** —
omitting the option falls back to body-parser's own 100kb, which is stricter
than what it replaced.

The only limit left is the model's own per-reply output length, since the
payload must arrive inside one assistant message to parse; a truncated reply
surfaces as `invalid_call_json`, which looks like a formatting fault rather than
a size one. The prompt therefore says to write in one call whenever it fits and
gives create-then-append as the fallback — told only to split, a model splits
everything and the removed cap buys nothing.

**The reverse direction has a limit we cannot read — so stop guessing at it.**
A result is typed into a chat composer, and the site refuses an over-long
message by leaving it there. AIDA used to pre-split at `flowResultMaxChars`
(8,000) to stay under a limit it had never measured; measured, ChatGPT accepts
**205,992 characters** in one message and Gemini 30,597, so the pre-split was
manufacturing 33-part chains for nothing ([D60](SUMMARIZE.md#d60)).

The result is now offered **whole**, and the site's own refusal picks what
happens next:

1. whole, in the composer — almost always the end of it;
2. **as an attached file** if the site refuses and can take one (ChatGPT only,
   answered by the adapter rather than a list in the agent);
3. **numbered parts the model pulls** ([D51](SUMMARIZE.md#d51)) — AIDA sends
   part 1, the model asks for the next with `{"id":"<original>","part":2}`. A
   part request carries no `command` and executes nothing.

The complete output is written to `outputPath` in the script directory before
any of it is sent, so an abandoned chain loses nothing.

`pageSubmit` now confirms a send landed rather than trusting the click — two
independent signals, composer-cleared or transcript-changed, so a site that
stops clearing its composer cannot turn every good turn into a false failure.
A refusal clears the composer and surfaces as `send_rejected`; Flow retries at
half size, then sends the verdict without output, then pauses. It never fails
and never hangs.

**The cost, accepted deliberately:** `express.json` runs ahead of the auth
middleware, so any local process can now make the agent buffer an arbitrarily
large body — a memory-exhaustion foot-gun on the loopback port. Tolerated
because the port is single-user and loopback-only (§6.1). If that stops being
true, this is the first thing to put back.

The same prompt asks for **one call per step when the task is long-running**
([D46](SUMMARIZE.md#d46)). Left alone a model emits a single script for the
whole task, which defeats the loop this feature exists to run: nothing is
observable until the script ends, one failure discards every completed stage
with it, and the model cannot adapt between steps because it only ever sees one
result. Step size is the model's decision; asking for it is ours.

The relay controls are deliberately **out-of-band from the peers themselves**: you cannot click Stop inside a chat UI that is mid-generation on AIDA's behalf, so the controls live here and in the panel/portal instead.

---

## 6. Security

A localhost port that runs PowerShell is a real attack surface. Any page in any browser can issue requests to `127.0.0.1`. These are requirements, not hardening niceties:

1. **Bind to `127.0.0.1` by default.** `0.0.0.0` is an opt-in (`"host": "0.0.0.0"` in `config.json`), changed from "never" on request so the web panel can be reached over Tailscale ([D210](SUMMARIZE.md#d210)). Nothing in between: a single LAN address would look narrower and is not. **This repository's own `config.json` sets it** (2026-09-22, on request), so a checkout run as-is listens on every interface; the code default is still loopback.
   - With every interface bound, **a caller whose socket is not loopback gets the web panel and nothing else** — the pages, the login, and the API on a session. It is refused the bearer token even when correct, and refused `/pair`, `/web/password`, MCP and the bridge even with a session. Decided on `req.socket.remoteAddress`, never on a header (`middleware/remote.js`).
   - This exposes the login page to the LAN and Wi-Fi as well as Tailscale. On Windows the first bind raises the firewall prompt for `node.exe`: allow **Private** only.
2. **Bearer token on every meaningful route.** Generated at first launch, stored in the repository-local `.aida/token`, exchanged via a short pairing code. Compare with `crypto.timingSafeEqual` over hashes, so neither value nor length leaks.
   - ✅ **Closed 2026-09-11.** The file was written `0600` and landed as `644` on NTFS, and so did `panel.json` and every subscription credential beside it — a refresh token readable by every account on the machine. `restrictToOwner` now grants the whole `.aida` directory to its owner and `S-1-5-18` and blocks inheritance, from `loadConfig`, which is the one thing that runs before anything reads the store; children already there are repaired in the same pass and later ones inherit. Owner plus SYSTEM is what `0600` means — another *user* is locked out, another process of the same user is not. Best effort: it logs and returns rather than throwing, because an agent that will not start over a permission has turned hardening into an outage ([D191](SUMMARIZE.md#d191)).
3. **Pairing flow.** For an origin the agent has **not** seen, `POST /pair` is accepted only within a short window after startup, only from a `chrome-extension://` origin, and only with the printed single-use code. The successful origin is pinned. After pairing, the token lives in `chrome.storage.local`.
   - An origin **already pinned** re-pairs with no code and no window ([D49](SUMMARIZE.md#d49)). The token is one value shared by every client, so a second Chrome profile running the same extension is a missing copy rather than a new trust decision. A different extension cannot present a pinned origin — Chrome sets it — and a local process that forges the header can already read the token off disk.
   - A request with **no code at all** from an unknown origin is refused with `code_required` and logged at no level: it is the extension's own auto-attempt, repeating on every bridge reconnect, and warning about it would bury the real rejections.
4. **CORS locked to known origins** — `chrome-extension://<id>` and the loopback forms of the agent's own origin. Explicit allowlist; no wildcard, no reflected `Origin`.
   - **Plus same-origin, at any address** ([D210](SUMMARIZE.md#d210)): an `Origin` whose host equals the request's own `Host` passes, so the web panel works at a Tailscale IP. No CORS grant is sent for it. It lets a DNS-rebinding page through this check, which is safe only because what follows still needs the token or a session cookie — host-only and `SameSite=Strict`, so never sent to the rebinding name.
   - The web panel's session cookie introduces **CSRF**, which a bearer-only API did not have. A CSRF token on state-changing routes, `SameSite=Strict` on the cookie, and the `Origin` check (§6.5) in front of both.
   - The session is only as good as the **password** behind it: scrypt in `.aida/web-password`, set from the paired Options page and never from the port, locked for good while unset.
5. **Reject cross-site requests.** Check `Origin` / `Sec-Fetch-Site` on every state-changing route so a random web page can't drive the agent even if it guesses the port. Non-simple `Content-Type: application/json` + a required auth header already blocks the simple-request path; this closes the rest.
6. **Keys never leave the agent.** The extension holds the pairing token and nothing else.
7. **Execution off by default**, `approve` as the recommended mode (§4).
8. **Structured audit log** — every command, its policy decision, exit code, and timestamp, appended to `.aida/audit.log`.

**The CDP debug port is a ninth requirement wearing the harness's clothes.** The browser runs with `--remote-debugging-port`, and anything that reaches `127.0.0.1:19222` can read every signed-in session in that profile — the httpOnly cookies included, because CDP is past TLS termination. This is not a hole in AIDA; it is a property of a debuggable browser, and it is why `cdp/cdp.mjs storage` ([D159](SUMMARIZE.md#d159)) — which exports exactly that — lives **only** in the harness. Nothing on the agent, the model, or the MCP surface reaches it, for the same reason `GET /providers` never returns a key: AIDA's relay posture is to *drive the page the user is signed into*, never to *hold the user's site logins*, and a cookie export crosses that line. The port itself is credential-equivalent; keep it on loopback, and treat a machine with it open the way you would treat one with the user logged into every one of those sites — which is what it is.


### Subscription refresh tokens — as of [D357](SUMMARIZE.md#d357)

A refresh token is the long-lived secret in `.aida/subs/<id>.json`. It is sent
only to its provider's token endpoint, to get a new access token. It is never
sent as a bearer and never sent to an API.

**For all three:**
- **One source:** only `.aida/subs/<id>.json`.
  - A CLI's file (`~/.codex/auth.json`, `~/.claude/.credentials.json`) comes
    in only by Refetch, and only onto the same account (D355).
  - Neither reading a subscription nor Connect copies one (D357).
- **On demand only:** a token is renewed when a request needs it, not on a
  timer.
- **After a 401:** one forced renewal, then one retry.
- **One renewal at a time per account:** concurrent requests share it, because
  a rotating refresh token is spent by the first use.

| | Renewed when | Rotates? | Saved | Renewal refused |
|---|---|---|---|---|
| **Antigravity** | For every access token: about hourly, after a restart, after a 401 | No, Google keeps it | The refresh token only. Access tokens stay in memory. | Error; the card and the turn say the sign-in expired. |
| **Claude** | About 1 min before `expiresAt`, or after a 401 | **Yes**, saved at once | Refresh token, access token, `expiresAt` | Re-reads the file, in case a Refetch saved a newer token, and uses that. Otherwise the current access token goes out once (its 401 forces a last renewal). Then an error. |
| **Codex** | About 1 min before the access token's `exp` (10 days measured), or after a 401 | **Yes**, saved at once with the account id | Refresh token, access token, account id | **Error** (`oauth_failed`, and `signin_expired` on a turn). Nothing is sent: neither the old token nor the refresh token (D357). |

**A login shared with a CLI** (Claude, Codex) breaks in one direction or the
other, because whoever renews first spends the shared refresh token:
- **If the CLI renews first,** AIDA's next renewal is refused and the card
  says the sign-in expired. Refetch repairs it for the same account; Connect
  gives AIDA a login of its own.
- **If AIDA renews first,** the CLI is signed out.
- **Antigravity isn't affected,** since its refresh token doesn't rotate.

Only people who press Refetch can end up sharing (CHECKLIST `fix(subs)`).

---

## 7. Extension notes

`manifest.json` essentials: `manifest_version: 3`, `permissions: ["sidePanel", "storage", "activeTab", "scripting"]`, `host_permissions: ["http://127.0.0.1:<port>/*"]`.

- **Service worker is the only network caller.** UI and content scripts message it; it holds the token. MV3 workers are killed when idle, so treat every wake as cold — reload token and config from `chrome.storage`, and never hold an SSE connection as the source of truth for job state (`GET /exec/:id` is).
- **Content script** extracts page context (selection, title, URL, readable text) on request. Not injected everywhere by default — `activeTab` + `scripting.executeScript` on user action keeps the permission ask honest.
- **Side panel** is the main UI: conversation, streaming text, and the approval prompts for §4.

---

## 8. Milestones

| # | Deliverable | Done when |
| --- | --- | --- |
| **M0** | Skeleton | `npm start` serves `/health`; extension loads unpacked and shows a side panel |
| **M1** | Pairing + auth | Token handshake works end to end; unauthenticated calls 401 |
| **M2** | Chat, one provider | `POST /chat` streams Anthropic tokens into the side panel |
| **M3** | Adapter layer | `openai-compat` added; provider switches by config alone, no code change |
| **M4** | PowerShell, approve-only | Command proposed → approved in panel → output streams live → exit code shown |
| **M5** | Policy + audit | All four modes enforced; audit log written; kill and timeout verified |
| **M6** | Page context | Selection/page text reaches the model; "explain this selection" works |

M0–M2 is the thin end-to-end slice worth building first — it proves pairing, streaming, and the SSE plumbing that everything later reuses.

---

## 9. "and etc" — candidates, not commitments

Roughly in the order I'd pick them up. Flagging these as proposals since the original brief left them open:

- **Tool use / function calling** — let the model call `run_shell`, `read_file`, `get_page_content` as structured tools instead of emitting shell text to be parsed. This is the natural home for the §4 approval gate and makes AIDA an agent rather than a chat box. Strongest candidate.
- **Conversation persistence** — history in the agent (SQLite or JSON), so sessions survive a service-worker restart.
- **Prompt caching** — on the Anthropic adapter, cache the system prompt + tool definitions. Meaningful cost win once the system prompt grows.
- **Filesystem access** — read/write under a configured root, same policy model as shell.
- **Context menu + shortcut** — right-click → "Ask AIDA about this"; keyboard shortcut to open the panel.
- **Multi-provider routing** — cheap model for classification, strong model for the main turn.
- **Local model support** — mostly free, since anything OpenAI-compatible already works via `openai-compat`.

---

## 10. Open questions

1. **Claude Desktop or Claude Code?** Gates Phase 6. Desktop can call out but can't be made to take a turn, so C3/C4 lose autonomous turns and enforceable stop. Assumed Claude Code until decided — it's a topology choice, not a setting.
2. **Distribution** — Chrome Web Store, or unpacked/internal? Store review has opinions about extensions that talk to a local shell server, and the listing will need to justify the host permission.
3. **Packaging the agent** — *answered in practice, not by decision.* `start-aida-19222.ps1` brings up the agent, its browser and the extension together, and `supervisor.js` restarts the agent when a native crash kills it ([D88](SUMMARIZE.md#d88)). What is still open is whether that becomes a login service; nothing so far has needed it.
4. **Provider strategy** — *settled by building the third one.* There are now three adapter families — `anthropic`, `openai-compat` and `local` — and the abstraction has been paid for twice over: tools took a house shape rather than a vendor's ([D72](SUMMARIZE.md#d72)) and so did image content ([D132](SUMMARIZE.md#d132)). Going Anthropic-only would now mean deleting local weights, which is not on the table. The live question is narrower: **what a capability means when only one vendor reports it**, which is why `images` and `supportsTools` are measured per model rather than inherited from a card. One exception, deliberate: an `openai-compat` model that says nothing about tools is offered them, because everything under API was either measured or added by a person for this agent — off is a stated `tools: false` ([D253](SUMMARIZE.md#d253)).
5. **Refusal fallbacks** — `claude-opus-5` can decline with `stop_reason: "refusal"`; the adapter surfaces this as an error event. Server-side `fallbacks: "default"` would auto-retry on another model inside the same call. Not wired up — decide whether that belongs in the adapter or is the caller's business.
6. ~~**Thinking summaries are indistinguishable from answers.**~~ **Settled** — a peer with visible reasoning rendered its summary in a block carrying the same class and the same `message-row` ancestry as the real reply, so "last match wins" relayed the summary; the settle rule did not help, because a thinking block settles on its own. Fixed by a completion signal rather than a selector ([D23](SUMMARIZE.md#d23)), and the reasoning is pinned in `extension/lib/sites/index.js` next to the selector it belongs to.
7. **To verify before building, not decide** — Codex CLI's non-interactive subcommand and flags against the installed version; MCP sampling support in the actual clients; whether `mcp_toolset` per-tool enablement is contractual or incidental.

---

## 11. Full folder structure

Expands §2 to every file. `†` marks files generated at runtime — not committed. `○` marks planned but unbuilt.

```
aida-chrome/
├── PLAN.md                         # this file — open questions, unbuilt work
├── SUMMARIZE.md                    # decisions already made, with rationale
├── README.md                       # setup: npm install, load unpacked, pair
├── docs/
│   ├── user-instructions.md        # the five-minute path, assumes nothing
│   ├── user-agent-findings.md      # official clients' User-Agents, as measured
│   ├── security.md○                # threat model, why approve-mode exists
│   └── providers.md○               # how to add an adapter
├── .gitignore                      # node_modules, .env, *.log, cdp/profiles/, models/
├── config.json                     # committed: shell policy, relay routing, providers (no secrets)
├── package.json                    # workspace root; scripts: start, test, chrome:*
├── start-aida-19222.ps1 / .bat / .sh   # entry point: browser A, port 19222, slot "19222c"
├── start-aida-19223.ps1 / .bat / .sh   # entry point: browser B, port 19223, slot "19223c"
├── stop-aida.ps1 / .bat / .sh      # stop the agent; the browsers keep your tabs (D151, D161)
├── sync-fork.ps1                   # pull upstream into the fork
│
├── skills/                         # ── instructions a surface may hand a model (§14.2 P8)
│   ├── browser-control/            # SKILL.md + skill.json — any shell, needs a 200k model (D162)
│   ├── machine-facts/              # PowerShell only — `shells: ["powershell"]` (D160)
│   └── machine-facts-unix/         # bash only — one of these two loads, never both
│
├── agent/                          # ── Node + Express (privileged half)
│   ├── package.json
│   ├── src/
│   │   ├── index.js                # entrypoint: load config, resolve pwsh, banner, listen
│   │   ├── supervisor.js           # restarts the agent; a native crash cannot be caught (D88)
│   │   ├── server.js               # createContext + createApp; middleware order
│   │   ├── config.js               # config.json (repo root) + env merge, loopback enforced
│   │   ├── paths.js                # where .aida, keys, scripts and models live
│   │   ├── token.js                # token generation, safeEqual, pairing window
│   │   ├── logger.js               # structured logs; redacts key-shaped values only
│   │   ├── sse.js                  # shared SSE writer: heartbeat, flush, client cleanup
│   │   │
│   │   ├── middleware/
│   │   │   ├── auth.js             # bearer token OR web-panel session + CSRF
│   │   │   ├── origin.js           # paired-origin allowlist, plus same-origin (§6.4–6.5)
│   │   │   ├── remote.js           # a network caller gets the web panel only (§6.1)
│   │   │   └── errors.js           # error → JSON, never leaks stack or key material
│   │   │
│   │   ├── routes/                 # ── one file per group in §5
│   │   │   ├── health.js           # GET  /health
│   │   │   ├── pair.js             # POST /pair — startup-window handshake
│   │   │   ├── providers.js        # the whole /providers/:name/* surface
│   │   │   ├── chat.js             # POST /chat (SSE), /chat/preview, /chat/compact
│   │   │   ├── sessions.js         # /sessions, /memory, /skills (§17)
│   │   │   ├── exec.js             # POST /exec, GET /exec/:id[/stream], /decision, /kill
│   │   │   ├── policy.js           # GET/POST /policy/shell — mode, within the ceiling
│   │   │   ├── files.js            # POST /files/stat — metadata only, never contents (D131); /files/upload (D213)
│   │   │   ├── browser.js          # /browser/{tabs,page,pick,shot} over CDP
│   │   │   ├── desktop.js          # /desktop/{monitors,shot} — panel action, not a tool (D134)
│   │   │   ├── flow.js             # the ChatGPT → PowerShell loop and its controls
│   │   │   ├── bridge.js           # extension ⇄ agent channel (SSE down, POST back)
│   │   │   └── relay.js            # two-peer runs, site routing, ping, grab-last
│   │   │
│   │   ├── providers/              # ── the adapter layer (§3)
│   │   │   ├── index.js            # registry, resolve(name) → Provider
│   │   │   ├── base.js             # Provider contract + StreamEvent typedefs
│   │   │   ├── anthropic.js        # @anthropic-ai/sdk, claude-opus-5, adaptive thinking
│   │   │   ├── openai-compat.js    # any baseUrl speaking /v1/chat/completions SSE
│   │   │   ├── local.js            # node-llama-cpp; grammar-constrained function calls
│   │   │   ├── content.js          # the house content shape, translated per adapter (D132)
│   │   │   ├── rate-limit.js       # wait a 429 out on the server's own terms (D129)
│   │   │   ├── keys.js             # .aida/keys/<name> or env — never config.json (D77)
│   │   │   ├── endpoints.js        # endpoints added from Models → API, kept in .aida (D251)
│   │   │   ├── api-catalog.js      # what each hosted model offers, measured not inherited
│   │   │   ├── model-store.js      # local weights on disk: download, delete, size
│   │   │   └── accelerators.js     # what this machine can actually run
│   │   │
│   │   ├── mcp/                    # ── AIDA as an MCP server (§12)
│   │   │   ├── server.js           # tool registration, scoped per peer identity
│   │   │   ├── stdio.js            # entrypoint clients spawn (exposed as `aida-mcp`)
│   │   │   ├── http.js             # Streamable HTTP transport mounted at /mcp
│   │   │   └── bridge.js           # worker⇄MCP request bridge + not-connected handling
│   │   │
│   │   ├── shell/                  # ── shell execution (§4)
│   │   │   ├── shells.js           # one descriptor per shell — PowerShell, bash (D160)
│   │   │   ├── resolve.js          # probe what this machine has; platform picks the order
│   │   │   ├── runner.js           # spawn, stream, timeout, kill the process tree
│   │   │   ├── jobs.js             # job registry, output cap, TTL, approval state, shell
│   │   │   ├── policy.js           # off | approve | allowlist | auto; remote ceilings
│   │   │   ├── scripts.js          # Flow calls kept as inspectable .ps1/.sh files (D141)
│   │   │   ├── ansi.js             # strip terminal control codes out of captured output
│   │   │   └── audit.js            # append-only .aida/audit.log, origin-tagged
│   │   │
│   │   ├── tools/
│   │   │   ├── shell-tool.js       # run_shell as a model tool + approval round-trip (D160)
│   │   │   └── loop-guard.js       # a turn ends on repetition, not on a round count (D126)
│   │   │
│   │   ├── skills/
│   │   │   └── index.js            # load, validate, scope per surface; a broken skill is listed
│   │   │
│   │   ├── sessions/
│   │   │   ├── store.js            # chat sessions on disk
│   │   │   └── workdir.js          # each session's working directory (§17.2)
│   │   │
│   │   ├── browser/
│   │   │   └── tabs.js             # CDP tab enumeration behind /browser/tabs
│   │   │
│   │   ├── desktop/                # ── capture outside the browser (D134, D135)
│   │   │   ├── capture.js          # spawn, parse, name the attachment, delete the PNG
│   │   │   ├── capture.ps1         # ⚠ no P/Invoke, by measurement — see its header
│   │   │   └── capture.sh          # macOS, through screencapture — same JSON contract
│   │   │
│   │   ├── flow/                   # ── ChatGPT → PowerShell (§14.2 Phase 8)
│   │   │   ├── flow.js             # the checkpointed loop, states, approvals, buffering
│   │   │   └── protocol.js         # the rendered-call format and its parser
│   │   │
│   │   ├── relay/                  # ── D4 web relay (§13.5, Phase 7)
│   │   │   ├── relay.js            # baton loop, run states, caps, pause/stop/resume
│   │   │   ├── transport.js        # per-site routing: extension vs CDP (D12)
│   │   │   └── cdp-transport.js    # CDP backend; injects the extension's page functions
│   │   │
│   │   └── web/                    # ── the side panel, served (D210)
│   │       ├── routes.js           # serves sidepanel/index.html + shim, login, lockout, CSRF
│   │       ├── password.js         # scrypt hash in .aida/web-password; status never carries it
│   │       ├── urls.js             # every address the banner can name, Tailscale labelled
│   │       └── public/             # login.html, unset.html
│   │
│   └── test/                       # node:test — 45 files, 553 passing
│       ├── helpers.js              # app fixture; closes keep-alive sockets
│       ├── auth · origin · policy · policy-route     # who may ask, and for what
│       ├── exec · runner · shell-tool · scripts · ansi · power
│       ├── chat · chat-ui · chat-keepalive · openai-tools · api-catalog
│       ├── content · rate-limit · loop-guard
│       ├── providers · local-provider · config · sessions · files-route
│       ├── skills · skill-surfaces · web-panel · worker-handlers · mcp · supervisor
│       ├── flow · flow-routes · flow-protocol · flow-ui
│       ├── relay · relay-routes · transport-routing · cdp-transport · message-skew
│       ├── shells                                    # the descriptor layer + both routes
│       ├── sites · page-submit · chatgpt-paste       # the site adapters (D14, D139)
│       └── browser-tabs · webchat-bind · webchat-tab · desktop-capture
│
├── extension/                      # ── Chrome MV3 (unprivileged half)
│   ├── manifest.json               # MV3; host_permissions per chat site (D49)
│   ├── background.js               # service worker + chrome.alarms keepalive; adds chrome-only handlers
│   ├── ui.css                      # the panel's shared styles
│   ├── vendor/                     # third-party CSS, pinned and committed
│   │   ├── balloon.min.css         # balloon.css 1.2.0 (MIT) — pure-CSS tooltips
│   │   └── balloon.LICENSE.txt     # MIT notice, kept with the file it covers
│   ├── content/
│   │   └── chatgpt-paste.js        # keeps a large paste text, on chatgpt.com only (D136)
│   ├── lib/
│   │   ├── agent-client.js         # fetch + SSE: bearer in the extension, session + CSRF in the web panel
│   │   ├── worker-handlers.js      # the message table and port loop, run by the worker and the shim
│   │   ├── bridge.js               # long-lived channel to the agent; reconnects
│   │   ├── messages.js             # typed message contract: panel/content ↔ worker
│   │   ├── storage.js              # chrome.storage.local (token, port, browser name)
│   │   ├── page.js                 # page extraction: selection, title, readable text
│   │   ├── power.js                # keep the machine awake while a run is going
│   │   ├── webchat.js              # submit/poll/stop — injects into the MAIN world
│   │   └── sites/
│   │       └── index.js            # ⚠ ALL third-party DOM coupling lives here
│   ├── sidepanel/                  # Chat, Flow, Relay, Models — panel.js, panel.css
│   │   └── markdown.js             # the transcript's renderer: parse, then build nodes (D166)
│   ├── web/
│   │   └── shim.js                 # chrome.runtime/storage for the served panel; never loaded by the extension
│   └── options/                    # pairing, browser name, per-site grants, web password
│
├── cdp/                            # ── live verification harness (D14)
│   ├── start-aida.sh               # macOS/Linux launcher: agent → chrome → extension (D161)
│   ├── start-chrome-cdp.ps1 / .bat / .js   # launch Chrome with a debug port; -Slot, -NoKill
│   ├── cdp.mjs                     # dependency-free CDP client; also `network` (D158) and `storage` — a session export (D159)
│   ├── start-aida.ps1              # shared launcher implementation (agent → chrome → extension)
│   ├── load-extension.mjs          # loads *and reloads*; reads CHROME_PORT, not CDP_PORT (§16)
│   ├── run-relay-demo.mjs          # scripted two-peer relay run
│   ├── verify-selectors.mjs        # probe an adapter against the live DOM
│   ├── verify-turn.mjs             # drive one full turn end to end
│   ├── verify-headless.mjs         # the same, with no window
│   ├── test-transport.mjs          # exercise the 19222 → aida → 19223 topology
│   ├── grant-site.mjs · inspect-page.mjs · open-options.mjs · set-instance.mjs
│   └── profiles/†                  # copied Chrome profiles — gitignored, credential-bearing
│
└── models/†                        # local weights — hundreds of MB, reproducible from a URL
```

**Runtime state** — gitignored, never committed:

```
<repo>/.aida/
├── token†                          # bearer token, generated at first launch (0600)
├── paired.json†                    # pinned pairing origins
├── audit.log†                      # every command, decision, exit code, timestamp
├── keys/†                          # one file per provider — the only key store on disk (D77)
├── endpoints.json†                 # endpoints added from Models → API — URL and model, never the key (D251)
├── sessions/†                      # chat sessions (§17)
└── memory.json†                    # the memory behind §17.6

<repo>/aida-temp-script/†           # the .ps1 every call actually ran, kept to be read (D141, D156)
```

`config.json` is deliberately **not** in that list. It holds no secrets — a
provider key comes from the environment or from `.aida/keys/<name>`, never from
`config.json`, and `GET /providers` is asserted never to return key material — so
it lives at the repository root as a committed project file that can be read,
diffed and reviewed. `.aida/` keeps only what must never be committed.

Two boundaries the layout is built to enforce, worth keeping intact as it grows:

- **`agent/src/providers/` is the only place a vendor name appears.** If `anthropic` or a base URL leaks into `routes/` or the extension, the adapter layer has stopped paying for itself.
- **`extension/` never holds a key.** It holds the pairing token and nothing else. Anything that needs a credential belongs behind an agent route.

---

## 12. AIDA as an MCP server

The agent already owns the interesting capabilities — a shell, and (via the extension) a live browser. MCP turns those into a standard surface any MCP client can consume: Claude Desktop, Claude Code, or another agent runtime. Practically no new capability, mostly a second front door onto `shell/` and the extension bridge.

### This inverts the trust direction

Worth being explicit, because it changes the threat model rather than extending it:

| | Direction | Who initiates |
| --- | --- | --- |
| §1–§7 | extension → agent → machine | The user, in a UI they're looking at |
| **MCP** | external client → agent → machine **and browser** | A model in someone else's process |

In the original design, a human is in the loop by construction — they typed something into a side panel that's open in front of them. Over MCP, the caller is an autonomous model in a process AIDA doesn't control, and the side panel may not be open, or Chrome may not be running. Everything in §12.4 follows from that.

### 12.1 Transports

Both, sharing one registration module (`mcp/server.js`) so the tool set can't drift between them:

- **stdio** (`mcp/stdio.js`) — the client spawns AIDA as a child process. This is what Claude Desktop and most desktop clients use. Authorization is implicit: if you can spawn the process, you're already the user. Config on the client side is the usual `command` + `args` entry.
- **Streamable HTTP** (`mcp/http.js`) — mounted at `/mcp` on the existing Express app. Reuses the §6 bearer token and origin checks; **no anonymous access, ever**. This is the one that needs care, since it's a listening port again.

Build against the official TypeScript SDK (`@modelcontextprotocol/sdk`), which provides the server class and both transports. Don't hand-roll the JSON-RPC framing.

### 12.2 Tools exposed

| Tool | Backed by | Notes |
| --- | --- | --- |
| `run_shell` | `shell/runner.js` | Same policy gate as `/exec`. Names a shell, or takes the machine default. Long jobs return a `jobId`. |
| `get_job_output` | `shell/jobs.js` | Poll a running job; MCP has no long-lived SSE equivalent here. |
| `kill_job` | `shell/runner.js` | |
| `get_page_content` | `browser/tabs.js` (CDP) | Tab in front: URL, title, readable text, selection. Was the extension bridge until [D600](SUMMARIZE.md#d600). |
| `list_tabs` | `browser/tabs.js` (CDP) | |
| `open_url` | `browser/tabs.js` (CDP) | http(s) only. |

Resources (read-only, no side effects) are the right shape for a couple of these — `aida://tabs` and `aida://tabs/{id}/content` as resources, with `get_page_content` kept as a tool for the explicit-fetch case. Resources are cheap for a client to enumerate; tools imply an action.

### 12.3 The extension may not be there

Browser tools depend on a live service-worker connection, and MV3 workers are killed when idle. The bridge (`mcp/bridge.js`) must handle three states distinctly, and **never hang** — a stalled MCP tool call blocks the calling model's whole turn:

| State | Response |
| --- | --- |
| Extension connected | Normal round trip, short timeout (~5s) |
| Worker asleep | Wake it, then proceed — this is the common case, not an error |
| Chrome closed / not paired | Fail fast with a clear message: *"AIDA browser tools require Chrome with the extension running."* |

Shell tools have no such dependency and stay available with Chrome closed. That asymmetry should be visible in the tool descriptions, so a client model doesn't retry a browser tool that structurally cannot work right now.

### 12.4 Security — the part that actually matters

Exposing `run_shell` to an external AI client is the highest-risk thing in this plan. The §6 controls still apply and are not sufficient on their own.

1. **MCP is off by default.** Separate flag from `AIDA_SHELL_MODE`. Enabling the agent must not silently enable an MCP shell.
2. **Separate, stricter policy for MCP-origin calls.** `mcpShellMode` defaults to `off`, is configured independently, and **cannot be set to a weaker mode than the local policy**. A user comfortable with `allowlist` in their own side panel has not thereby consented to an external model running commands unattended.
3. **The approval problem is real.** In `approve` mode the approver is a side panel that may be closed. Resolution: approval requests raise a Chrome notification and, if no extension is connected or the request isn't answered inside the window, the tool call is **denied** — not queued, not auto-approved. Failing closed is the only safe default when nobody is watching.
4. **HTTP transport requires the bearer token**, same as every other route. stdio is authorized by process spawn.
5. **Audit entries record origin** — `local` vs `mcp`, plus the client name from the MCP handshake. Without this the audit log can't answer the question that matters after an incident: who asked for this?
6. **Tool descriptions are read by a model, not a human.** Keep them factual and free of anything resembling instructions to the calling model. A description is untrusted text on the other end too.

### 12.5 The other direction — AIDA as MCP *client*

Distinct feature, easy to confuse with this one, so noting it rather than folding it in: AIDA's own model could *consume* third-party MCP servers, gaining their tools. That's how AIDA gets GitHub, Linear, or filesystem tools without writing adapters. It reuses none of §12 — different code path, different config, different risk profile. Filed as a candidate in §9, not planned here.

### 12.6 Milestone

Slots after M4, since it reuses the shell runner and its policy gate:

| # | Deliverable | Done when |
| --- | --- | --- |
| **M7** | MCP server | Claude Desktop connects over stdio, lists tools, runs an approved PowerShell command, and reads the active tab's content — with `mcpShellMode` and the fail-closed approval path both verified |

---

## 13. Supported cases

**16 cases across 4 families.** They look like a lot of surface area, but they're ~5 mechanisms wearing different hats: side-panel chat, MCP server, process spawn, broker state machine, DOM bridge. Most of the engineering is shared.

### 13.1 Index

| # | Case | AIDA's role | Status |
| --- | --- | --- | --- |
| **A1** | Side-panel chat via any configured provider | AI client | ✅ M2–M3 |
| **A2** | Chat + page context | AI client + extension | ✅ M6 |
| **A3** | Chat + PowerShell, approve-gated | AI client + shell | ✅ M4–M5 |
| **B1** | Claude Desktop → AIDA (stdio) | MCP server | ✅ M7 |
| **B2** | Claude Code → AIDA (stdio) | MCP server | ✅ M7 |
| **B3** | Any MCP client → AIDA (Streamable HTTP) | MCP server | ✅ M7 |
| **C1** | Claude → AIDA → `codex exec` (one-shot delegation) | Server + process owner | M8 — blocked, no `codex` CLI |
| **C2** | Two MCP clients into one hub | Broker | M9 |
| **C3** | Duplex loop, baton-passed | Broker + referee | M9 |
| **C4** | Auto loop with pause / stop / resume | Broker + checkpoint store | M9 |
| **C5** | AIDA consumes third-party MCP servers | MCP **client** | later |
| **D1** | ChatGPT web → extension → `claude -p` | DOM bridge (inbound) | M10 — blocked, no `claude` CLI |
| **D2** | Same flow via OpenAI API | `openai-compat` adapter | ✅ M3 (chat-only; tools unmapped) |
| **D3** | Claude → AIDA → ChatGPT web | DOM bridge (outbound) | M10 — blocked, no `claude` CLI |
| **D4** | Claude web ⇄ AIDA ⇄ ChatGPT web | DOM bridge (both peers) | ✅ M10 — verified live |
| **D5** | Chat site → AIDA → PowerShell (**Flow**) | DOM bridge + shell | ✅ verified live on ChatGPT, DeepSeek, Gemini |

### 13.2 Family A — AIDA standalone

The base product from §1–§7. Human drives the side panel, AIDA calls a provider, optionally with page context and shell access. Nothing here needs MCP.

### 13.3 Family B — AIDA as MCP server

§12 in full. One tool set, two transports, external agent drives.

**The point of family B:** neither Codex nor GPT can see your Chrome. AIDA can. Handing an external agent live browser context is the capability no other bridge in this plan provides.

### 13.4 Family C — AIDA orchestrates agents

**C1 — delegation.** AIDA exposes `delegate_to_codex(prompt, cwd)`, spawns the CLI in non-interactive mode, returns a `jobId`. Must be job + poll, never synchronous: agent runs take minutes and will blow any MCP tool timeout. Set the worker's own sandbox/approval flags explicitly rather than inheriting its user config, or AIDA's policy and the worker's disagree silently.

**C2 — broker.** Both agents connect *into* AIDA as MCP clients. Neither knows the other exists; they share a task board AIDA owns. Because nothing flows directly between them, every transition is an interception point.

**MCP is client-driven — servers cannot push.** Dispatch is therefore a pull:

```
requester:  open(peer, goal, budget)   → convId
worker:     await_turn(convId)         → blocks server-side, returns peer's message
worker:     post(convId, content)      → takes its turn, passes the baton
either:     close(convId, reason)      → AIDA may also close unilaterally
```

Same four tools for both roles, which keeps the model symmetric — either side may open.

**C3 — duplex, baton-passed.** Exactly one side holds the turn. The alternative (free-running, both active) is a merge-conflict problem in disguise once two agents share a filesystem; not built.

Idle polling costs a model turn each time, so `await_turn` blocks server-side up to ~60s before returning empty. Better still: spawn the worker per turn so there's no idle cost at all.

**C4 — auto loop with control.** See §13.7.

**C5 — AIDA as MCP client.** The inverse of family B: AIDA's own model consumes third-party MCP servers (GitHub, Linear, filesystem) instead of writing an adapter per service. Different code path, different config, different risk profile. Filed, not scheduled.

### 13.5 Family D — web bridge

No MCP. The transport is the DOM: a content script reads a chat UI's responses and types into its composer.

| | Initiator | Fragile part |
| --- | --- | --- |
| **D1** | ChatGPT web | Must prompt ChatGPT into emitting a marker block, then parse it — it drifts |
| **D3** | Claude (MCP client) | None of the above — AIDA drives, so it knows what it sent and only reads the reply |
| **D4** | Either, alternating | Two DOM surfaces to maintain instead of one |

**D5 is what actually shipped**, and it was not on the original list. It is D1's
shape — a chat site driving something local — with PowerShell in place of a CLI
that does not exist yet, which is exactly why it was buildable when D1 and D3
were not. It needs no local CLI, no marker convention beyond one JSON block, and
the peer is a site AIDA already had an adapter for.

**D3 is the least fragile**: no marker convention, no tolerant parser, and Claude Desktop works because it's the *caller*. It was nevertheless **not** built first — D4 was, because D4 needs no local CLI and D3 does ([D11](SUMMARIZE.md#d11)).

**D4 inverts the usual trade-off** — cleanest control model of anything here (both peers hold their own state server-side, so pause is "don't send" and stop is "click their stop button"), worst durability (two independently-changing DOMs, plus tab discard, worker idle-out, and session expiry). Good for a supervised session; poor as unattended infrastructure.

Shared DOM hazards, all of which must surface as loop-stopping errors rather than silent stalls:

- Selectors change on someone else's release schedule — quarantine them in one module with a loud version check
- Never parse mid-stream; wait for the stop-generating affordance to disappear *plus* a quiet period
- Composers are React-controlled — `element.value = x` does nothing. Use the native setter with a dispatched `input` event, or `execCommand('insertText')`
- **Inject into the MAIN world.** An isolated world shares the DOM but not the page's JS context, so none of the above reaches React at all — see Phase 7
- **Controls that don't exist yet.** A send button is rendered *in response to* the composer having text, so it isn't there on the tick you finish typing. Poll for it; querying immediately silently falls through to a fallback that doesn't work
- **A settled block is not necessarily the answer.** A reasoning summary can share the reply's *node*, not merely its markup, so picking a different match cannot help — extract the answer element itself ([D23](SUMMARIZE.md#d23))
- **The stop control is not a generation signal.** A site may keep it mounted while idle, which pins "still generating" true forever ([D22](SUMMARIZE.md#d22))
- Chrome discards background tabs; MV3 workers idle out. Transcript state belongs in the agent, not the worker

**D2 is the robust alternative** to D1/D3 — real function calling through the existing `openai-compat` adapter, nothing to break on a UI update. The reasons to use the DOM path anyway are (a) an existing subscription versus API billing, and (b) web-only capabilities the API doesn't expose — deep research modes, connected apps, uploaded files. (b) is a real functional argument, not just a cost dodge.

Automating either vendor's web interface sits differently under their terms than API access does. Worth knowing; it's the user's call.

### 13.6 The recurring constraint: Claude Desktop can't be driven

It can call out. It cannot be made to take a turn. This lands in three places:

| Case | Effect |
| --- | --- |
| B1, D3 | ✅ Fine — Claude is the caller |
| C3, C4 | ⚠️ Degraded — no autonomous turns, no enforceable stop |
| D1 | ❌ Blocked — use `claude -p` |

**If a case needs Claude to take a turn on command, it needs Claude Code.** That's a topology decision, not a setting, and it should be made before building family C.

### 13.7 Control model (families C and D)

Three distinct controls. Conflating stop and pause is the easy mistake — see [D13](SUMMARIZE.md#d13); built for family D in `agent/src/relay/relay.js`:

| | Acts on | Mechanism | In-flight turn | Resumable |
| --- | --- | --- | --- | --- |
| **Pause** | The loop | Flag, checked at turn boundary | **Finishes** | Yes — clean checkpoint |
| **Stop** | The turn generating right now | Kill / cancel mid-stream | Killed | Yes — replays that turn |
| **End** | The conversation | Stop + close | — | No |

**Pause does not interrupt a generating turn.** It is a flag the loop reads *between* turns; the turn in flight runs to completion and the loop stops before dispatching the next. Cutting mid-generation would leave a partial reply about to be relayed to the other peer as though it were complete, so the turn boundary is the only coherent checkpoint. To halt a runaway generation, use **stop** — it clicks the peer site's own stop control.

```
                    ┌─ Stop clicked ─┐
                    ▼                │
  running ──────────────▶ pausing ───┴──▶ paused
     ▲                       │              │
     └──── Go ───────────────┴──────────────┘
                        resume from checkpoint
```

```
while runState == running and budget remains:
    turn = await result from baton holder    # completes regardless
    checkpoint(transcript, baton, counters)  # durable, every turn
    if runState != running: break            # ← pause lands here
    dispatch(next holder, turn)
```

Checkpointing every turn means pause and crash-recovery share one code path — the resume logic gets exercised constantly instead of only during incidents.

**Stop is only enforceable where AIDA owns the process:**

| Peer | Stop |
| --- | --- |
| Spawned worker (`codex exec`, `claude -p`) | ✅ Kill the process tree |
| Web UI (D1/D3/D4) | ✅ Click its native stop button via the DOM |
| Claude Desktop | ❌ No handle. Can only return early from its pending `await_turn` |

After a stop the conversation sits in `paused`, not dead. The panel then offers **retry**, **retry with steer**, **accept partial**, or **skip**. Retry-with-steer is the one that earns its keep: see a turn going wrong at token 200, cut it, correct it, go.

**Side effects don't rewind.** A stopped worker may have written six files and run two commands. The stop response must report what actually landed — `git status` plus the §6 audit log — or resume happens against a working tree neither agent knows changed.

**Termination is the whole reason AIDA sits in the middle.** Neither agent can see the loop; each sees only its own turns and a peer that keeps agreeing. Forty turns of mutual agreement is the *default* failure mode, and both sides will report progress throughout. The circuit breaker belongs in the broker and nowhere else:

- Hard turn cap (10–20), force-close with a summary — **`maxTurns: 0` disables it** ([D18](SUMMARIZE.md#d18)); that is a supervised-only setting, because repetition detection is weakest against exactly the failure it leaves uncovered
- Wall-clock and cost ceilings, independent of turn count — wall-clock must not accrue while paused
- Progress check every N turns: are files/tests/decisions actually changing, or just the transcript?
- Deadlock detection: both peers in `await_turn` with nothing pending
- Repetition detection: near-identical posts N turns apart
- Delegation depth capped at 1 — workers cannot delegate onward

These fire whether or not anyone is watching. Pause is a human convenience; the caps are the actual safety net.

### 13.8 Capability by peer

One Chrome, one profile, one cookie jar — so browser tools carry the user's full logged-in authority. Scope per peer identity, not globally:

| | Shell | Browser | Delegate |
| --- | --- | --- | --- |
| Side panel (human) | ✅ | ✅ | ✅ |
| Web panel, served (human) | ✅ | ❌ no page access | ✅ |
| Claude via MCP | ✅ policy | ✅ | ✅ |
| Codex / GPT via MCP | ✅ stricter | ❌ | ❌ |
| Web bridge peer | ✅ approve-only | ❌ | ✅ |

The served panel is a second *shell* for the human, not a new case — A1–A3 are reachable from either front-end, so the case count stays at 15. It is the side panel itself, served by the agent behind a password ([D210](SUMMARIZE.md#d210)), with its page controls hidden, because it isn't running inside a browser it controls. **It is Chat only** (plus Models, to choose what answers): Flow, Relay and the Web model source are hidden too, since each drives the host's browser tabs. `panel.js` opens on Chat there and refuses to switch to either view (`WEB_PANEL`), so this is the panel's shape and not only CSS. The agent's `/relay` and `/flow` routes are still answered to a session.

Codex having no browser tools is a decision, not an oversight — [D7](SUMMARIZE.md#d7), which also lists the supporting measures (dedicated profile, origin allowlist, read-only default, never expose cookies, strip credential-shaped material before it enters a transcript).

MCP sessions are isolated from each other — separate transports, separate session IDs, no shared context. The browser bridge is what un-isolates them, because it's one real browser belonging to one real logged-in human.

**D3 adds an egress path** that D1 doesn't have: Claude can type arbitrary text — repo contents, page text, prior context — into your logged-in ChatGPT session. Gate it like shell if that matters.

### 13.9 Out of scope

Four exclusions, with reasons, in [D10](SUMMARIZE.md#d10).

### 13.10 Milestones

| # | Deliverable | Covers |
| --- | --- | --- |
| **M8** | Delegation | C1, D2 — spawn a worker, job + poll, policy gate applies |
| **M9** | Broker + duplex + control | C2–C4 — conversation store, baton, pause/stop/resume, safety caps |
| **M10** | Web bridge | D4 built; D1/D3 blocked on the `claude` CLI — DOM logic quarantined per site |

Build order within M10 was **D4 first**, reversing the original D3 → D1 → D4 plan: D4 turned out not to need the Phase 6 broker, and D1/D3 both need a local `claude` binary that isn't installed. Rationale in [D11](SUMMARIZE.md#d11).

---

## 14. Build order

Sorted by dependency. Phases 0–2 are strictly sequential; after that some work parallelizes (§14.4).

### 14.1 Decision gates

Answer these before the phase they block — each one changes what gets built, not just how.

Still open — each changes what gets built, not just how. Full context in §10.

| Decision | Blocks | Assumed until decided |
| --- | --- | --- |
| **Claude Desktop or Claude Code?** | Phase 6 | Claude Code (§13.6) |
| Agent packaging: `npm start` or a service? | Phase 0 | `npm start` |
| Distribution: Web Store or unpacked? | Post-M6 | Unpacked / internal |

The web bridge's scope question is settled — in scope, experimental, off by default ([D11](SUMMARIZE.md#d11)).

Decisions already made are in [SUMMARIZE.md](SUMMARIZE.md) — notably agent-with-approval ([D2](SUMMARIZE.md#d2)), which is what makes Phase 2's approval UI core rather than optional.

### 14.2 Phases

**Phase 0 — Foundation** · M0–M1 · ✅ **complete** (`npm test` — 15 passing)

- [x] Repo scaffold, npm workspaces, `node --test` wiring
- [x] Express app; **binds `127.0.0.1` explicitly** (verified via `netstat`); `GET /health`
- [x] Config loader — `config.json` + env, validated at startup; loopback host enforced
- [x] Token generation → `.aida/token`, exchanged via an 8-char single-use pairing code
- [x] `middleware/auth.js` — bearer, hash-then-`timingSafeEqual`
- [x] `middleware/origin.js` — allowlist; origin pinned on first successful pair
- [x] MV3 manifest, service worker, side-panel shell, options page with pairing UI
- [x] Pairing flow end to end
- [x] Tests: no token → 401; wrong token → 401; web origin → 403; unpaired extension → 403; code is single-use; expired window → 410
- [ ] Lint config (deferred — not blocking)
- [x] Windows ACL on the whole state directory — `restrictToOwner`, from `loadConfig` ([D191](SUMMARIZE.md#d191))

*Deviation from plan:* the origin check does **not** use `Sec-Fetch-Site`. A browser always sends `Origin` cross-origin, so the allowlist is the real control; extension workers and non-browser clients populate `Sec-Fetch-Site` inconsistently, and building on it yields false rejections plus false confidence. Requests with no `Origin` are allowed through the origin guard and still gated by the token — rationale in `middleware/origin.js`.

**Phase 1 — Chat** · M2–M3 · ✅ **complete** (`npm test` — 26 passing)

- [x] `sse.js` — shared writer: heartbeat, disconnect abort *(reused by Phase 2)*
- [x] `providers/base.js` contract + `providers/index.js` registry
- [x] `providers/anthropic.js` — SDK streaming, adaptive thinking, `claude-opus-5`, refusal handling
- [x] `POST /chat` (SSE) with request validation and abort propagation
- [x] Panel: conversation UI, streaming render, collapsed thinking, Stop, error states
- [x] `providers/openai-compat.js` — chunk-boundary-safe SSE parsing
- [x] `GET /providers`, `POST /providers/:name/test` — asserted never to return key material
- [ ] Options: provider selection *(deferred — zero-config auto-registers `anthropic` from `ANTHROPIC_API_KEY`; a picker only earns its place with more than one provider configured)*

**Bug found, worth remembering:** the first `sse.js` listened on `req.on('close')`, which fires as soon as the request *body* is consumed — immediately, for a JSON POST. Every stream aborted before it produced anything, and `close()` early-returned without calling `res.end()`, so responses hung. The disconnect-abort test passed anyway, for the wrong reason. Listen on `res.on('close')`, and track "client left" separately from "we finished."

*Checkpoint: A1 works end to end — pairing, auth, streaming, and abort.*

**Phase 2 — Local execution** · M4–M5 · ✅ **complete** (`npm test` — 44 passing)

- [x] Resolve `pwsh` → fall back `powershell.exe`; reported in `/health`
- [x] `runner.js` — `spawn` with an argv array (never `exec`), `-NoProfile -NonInteractive`, timeout, `taskkill /T` process-tree kill
- [x] `jobs.js` — registry, output cap that also stops the process, TTL sweep, approval state
- [x] `POST /exec`, `GET /exec/:id`, `GET /exec/:id/stream`, `POST /exec/:id/decision`, `POST /exec/:id/kill`
- [x] `policy.js` — `off` | `approve` | `allowlist` | `auto`, default `off`; MCP and Web ceilings clamped so neither can exceed the local mode
- [x] `tools/shell-tool.js` + agentic loop in `/chat` — the model requests, the human gates
- [x] Panel: approval card showing the command **verbatim** in monospace, live output, exit code
- [x] `audit.js` — append-only, origin-tagged (`local` today; `mcp`/`web` fields already in place)
- [x] Tests: every policy mode, denial, approval replay, truncation, kill, timeout, audit completeness

**Two fail-closed properties worth not regressing:** an unanswered approval denies after 5 minutes rather than queuing, and a client disconnect mid-approval denies rather than leaving a job that could run with nobody watching.

**Bugs found:** a malformed regex in `allowlist` threw out of policy construction — that crashes agent *startup*, so a typo in config would have taken the whole agent down; now fails closed to never-match. Separately, client errors were being reported to the caller as `internal_error` because body-parser rejections carry a status but no `code`.

*Checkpoint: A3 works. Ship-worthy as a standalone product from here.*

**Phase 3 — Page context + web portal** · M6 · ✅ **complete**

Two front-ends from here on. The extension is the privileged one (it can see pages); the portal is the always-available one (it works with no extension installed, and in any browser).

*Page context — extension only*
- [x] Content script: selection, title, URL, readable text
- [x] `activeTab` + `scripting.executeScript` on user action only — no ambient content script
- [x] Panel: a **Page** button that attaches page/selection text into the composer, visibly and editably

*Web portal — served by the agent on its own port*
- [x] Serve static UI at `GET /` on the same `127.0.0.1:<port>` as the API
- [x] `POST /portal/login` — exchange the pairing token for a session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` omitted only because it's loopback)
- [x] Extend `middleware/origin.js`: accept the portal's own origin **and** `chrome-extension://<id>`; reject everything else
- [x] CSRF token on state-changing routes — a cookie session is forgeable in ways a bearer header is not
- [x] Portal UI: chat, approval prompts, live job output — the same components the panel uses
- [x] `/health` reports connected front-ends

> **Since [D210](SUMMARIZE.md#d210)** the portal described here is gone: the agent serves the side panel itself at `/`, behind a password set from Options, and `/portal/login` no longer exists.

Rationale and consequences: [D3](SUMMARIZE.md#d3). Two build notes that follow from it — share the UI components rather than forking the approval prompt, and do not relax the origin check to make the portal work.

**Phase 4 — MCP server** · M7 · ✅ **complete**

- [x] `mcp/server.js` — single registration module, shared by both transports
- [x] stdio transport (`agent/src/mcp/stdio.js`, exposed as `aida-mcp`)
- [x] Streamable HTTP at `/mcp` — token required, 404 unless `mcp.enabled`
- [x] Shell tools: `run_shell` (was `run_powershell`), `get_job_output`, `kill_job`
- [x] Browser tools: `get_page_content`, `list_tabs`, `open_url`
- [x] `bridge.js` — SSE down, POST back; fails in ~6ms when no browser is connected
- [x] `mcpShellMode` — separate flag, defaults `off`, clamped against the local mode
- [x] Fail-closed approval when no front-end is connected
- [x] Session identity → per-peer capability scoping; tools registered per peer, not filtered later
- [x] Audit origin: `local` | `mcp` | `web`
- [x] Tests: per-peer scoping, bridge timeout/late-reply/detach, HTTP gating, CSRF

*Checkpoint: B1–B3 work. External agents get a browser.*

**Phase 5 — Delegation** · M8 · ⛔ **blocked: no `codex` CLI installed**

*Unblock first:* install Codex CLI and confirm its non-interactive invocation against **that** version — the subcommand and flags have moved between releases, so do not write against remembered syntax.

- [ ] Resolve Codex CLI; **verify the non-interactive subcommand against the installed version**
- [ ] `delegate_to_codex` — job + poll, never synchronous. An agent run takes minutes and will blow any MCP tool timeout; reuse the `shell/jobs.js` registry shape rather than inventing a second one.
- [ ] Pass worker sandbox/approval flags explicitly (don't inherit its user config) — otherwise AIDA's policy and the worker's disagree silently, and the worker's wins
- [ ] Inject browser context into the worker prompt *(the reason AIDA is in the middle — Codex cannot see your Chrome)*
- [ ] Rate + cost guard — one call is a whole agent run, not one completion
- [ ] Audit as origin `mcp` with the peer name; delegation depth capped at 1 ([D10](SUMMARIZE.md#d10))

**Phase 6 — Orchestration** · M9 · ⛔ **blocked: Desktop-vs-Claude-Code decision (§10.1)**

*Unblock first:* §10.1. It changes what gets built, not how — Desktop cannot be made to take a turn, so C3/C4 lose autonomous turns and enforceable stop entirely.

Note that **D4 shipped without any of this** ([D11](SUMMARIZE.md#d11)): web peers keep their own conversation state server-side, so the relay needed only an in-memory transcript and a baton. Phase 6 is for *process* peers, where AIDA owns the state and a pause of real duration outlives the worker.

- [ ] Conversation store — SQLite under `.aida/`; in-memory won't survive pause
- [ ] Session identity binding at handshake; strangers can't claim a role
- [ ] Broker tools: `open` / `post` / `await_turn` / `close`
- [ ] Baton state machine
- [ ] `await_turn` long-blocks ~60s server-side (idle polling costs a model turn)
- [ ] Run state: `running` | `pausing` | `paused`
- [ ] **Checkpoint every turn** — pause and crash-recovery share one path
- [ ] `pause` / `resume` / `stop` / `end` routes
- [ ] Resume with steer *(the highest-value control here)*
- [ ] Stop → kill worker, report landed side effects (`git status` + audit)
- [ ] Safety caps: turn, wall-clock (paused ≠ accruing), cost, progress, deadlock, repetition, depth ≤ 1
- [ ] Panel: conversation view, turn counter, budget, Stop/Go

**Phase 7 — Web bridge** · M10 · 🟡 **D4 works end to end** · D1/D3 blocked on the `claude` CLI

**D4 was built ahead of D1/D3** ([D11](SUMMARIZE.md#d11)). It turned out not to need Phase 6: both peers hold their own conversation state server-side, so the relay needs only a transcript and a baton — pause is "don't send", stop is "click their stop button". The safety envelope (§13.7) carries the weight instead, since neither peer can see the loop.

*Built*
- [x] Site-adapter interface — all selectors in `extension/lib/sites/index.js`, shared page functions, loud `site_layout_changed` on a failed probe
- [x] Composer injection: native setter + dispatched `input` event; `insertText` for contenteditable
- [x] Response-complete detector — stop control gone **plus** a settle window
- [x] Conversation continuity flag (`newChat`)
- [x] **D4** both peers — own baton in `agent/src/relay/relay.js` (Phase 6 not required)
- [x] Pause / resume / resume-with-steer / stop / end, out-of-band on `/relay/:id/*` — you cannot click Stop inside a chat UI that is mid-generation on AIDA's behalf ([D13](SUMMARIZE.md#d13))
- [x] **CDP transport** — peers can live in *different* Chrome instances, one port each ([D12](SUMMARIZE.md#d12))
- [x] **Per-site transport routing** — `via: extension | cdp`, both backends live at once; a dead backend reports `backendUnavailable` rather than masquerading as a denied permission
- [x] Four site adapters: ChatGPT, Claude, Gemini, DeepSeek — any two can be relay peers
- [x] `GET /relay/sites` probes each adapter against the live page, so selector rot is checkable on demand rather than surfacing as a stalled run
- [x] Tab lifecycle: stateless submit/poll so an MV3 worker death costs one poll, not the turn
- [x] Pacing (`turnGapMs`) + turn, wall-clock, and repetition caps
- [x] **Addressed bridge** — several extensions attached at once, each named; requests target one ([D15](SUMMARIZE.md#d15))
- [x] **Conversation resume** — each peer's chat id pinned per run and reopened on every turn ([D16](SUMMARIZE.md#d16))
- [x] **Side-panel relay view** — start a run (opener, partner, goal, turn limit) as well as control it: peer status with the owning browser, transcript, pause/resume/stop/end
- [x] Trusted-ish clicking: full pointer sequence, since `.click()` does not submit on Claude
- [x] **Unlimited turns** — `maxTurns: 0`, validated at run creation ([D18](SUMMARIZE.md#d18))
- [x] **Two-signal turn start** — `before` is `{count, text}`, because ChatGPT reuses its final reply node ([D19](SUMMARIZE.md#d19))
- [x] Tab selection prefers the **active** tab when a site has several open, rather than whichever `chrome.tabs.query` returned first

*Verified live* — against real signed-in pages, with the shipped page functions ([D14](SUMMARIZE.md#d14))
- [x] Full topology **in extension mode both ends**: `19222 ("19222c") → aida → 19223 ("19223c")`, two profiles, two logins, baton both ways, 4 turns
- [x] Earlier topology `19222 (extension) → aida → 19223 (CDP)` also verified
- [x] Claude — all four selectors, driven end to end; conversation id pinned and held
- [x] Pause from the side panel — `running → pausing`, in-flight turn finishes ([D13](SUMMARIZE.md#d13))
- [~] ChatGPT — composer, send, injection, and `message` verified **signed out**; `stop` and conversation-id resume still need a *signed-in* session
- [x] Gemini — all four selectors driven end to end **signed out**, and its conversation id pins and holds (`/app/<hex>`). `message` was wrong and had to be rewritten ([D25](SUMMARIZE.md#d25)); the other three guesses were correct. Now also driven end to end by **Flow**, signed in, including chaining and parted results ([D59](SUMMARIZE.md#d59)) — its `stop` is an honest generating signal, unlike Claude's
- [x] `chatgpt → gemini` in a **single browser**, 4 turns, ~40s, clean — two peers may share one instance
- [x] DeepSeek — signed in; `composer`, `send`, `message` and the conversation pattern verified through a live relay turn, and since driven end to end by Flow. `send` and `message` both had to be rewritten ([D26](SUMMARIZE.md#d26)). **`stop` is confirmed absent, not merely unverified** — fingerprinted across a whole streaming reply ([D58](SUMMARIZE.md#d58)) — so `generating` is permanently false and the turn settles on quiet alone
- [x] Kimi - signed in and verified end to end by `kimi <-> deepseek`, 4 clean turns with conversations pinned. Needed two fixes in shared code, not just selectors ([D28](SUMMARIZE.md#d28)), plus a `text` selector to keep its reasoning out of the relayed reply. `stop` still unverified
- [ ] Grok, Perplexity - adapters added from a live survey; **both label send "Submit", not "Send"** ([D29](SUMMARIZE.md#d29)). Neither has been driven through a turn: their host permissions cannot be granted from CDP, so `stop` and the conversation patterns are unconfirmed

*Remaining, in the order worth doing*

**P1 and P2 (§0.1) both sit here** — a relay run reaching task completion, and `busy_after_reload` firing for real. Neither is code; both wait on a live condition. They are tracked in §0.1 rather than as checkboxes because a checkbox invites being ticked once the code looks right.

1. **Live-test the remaining Flow controls.** Auto execution, conversation pinning, focus restoration, and result injection pass. Approve, pause during a long command, and tab-close/reopen remain to exercise manually.
2. **Fix `browser-tabs.test.js`, which times out at the file level.** All eighteen of its own assertions pass; something in it leaks a handle and keeps the event loop alive past the 15s cap, which takes seven `mcp.test.js` subtests with it as `cancelled`. Same shape as the `exec.test.js` pair that used to sit here — a test that has finished asserting and has not finished *running* — and the reason the suite reports `fail 0` while still exiting non-zero.
3. **Add coverage for what live relay runs caught.** Each of these was a real failure with no test: a turn settling on empty text; a broadcast reaching two browsers; `instance_required` when several are attached; conversation id pinned and reused across turns.
4. **Re-run the full two-browser relay with signed-in ChatGPT.**
5. **Verify ChatGPT's signed-in `stop` selector.** `/c/<id>` binding is now verified by Flow.
6. ~~**Verify or delete DeepSeek.**~~ Done — verified, and now a Flow site.
7. **D3** `ask_chatgpt` MCP tool — adapters exist; blocked on the `claude` CLI.
8. **D1** marker protocol + tolerant parser — blocked on the `claude` CLI.

*Known weak points, not yet failures*

- The **settle rule** (not generating + text stable + non-empty) is the load-bearing heuristic for "the turn is done", and it is heuristic. It now has a second start signal ([D19](SUMMARIZE.md#d19)), a generation signal separate from the stop control ([D22](SUMMARIZE.md#d22)), and a longer hold when a site reports no busy state at all ([D33](SUMMARIZE.md#d33)) - but the *completion* half is still a quiet window, and on a site like DeepSeek it is the only half there is.
- **Two selectors are now scoped tightly enough to break loudly**: Claude's `message` requires a transcript row, and its `text` is used with no `innerText` fallback. Both were deliberate — a turn that times out beats one that relays sidebar text or a reasoning summary as if a model had said it — but both mean a Claude markup change stops the leg dead rather than degrading. `GET /relay/sites` does not probe either one.
- **`maxTurns: 0` removes the primary circuit breaker.** Wall clock and repetition detection are what remain, and repetition detection is weakest against agreeable paraphrase — the actual failure mode ([D18](SUMMARIZE.md#d18)).
- **Sites can rate-limit or wall a signed-out session** part-way through a run. `turn_timeout` now names the shape of the stall ([D24](SUMMARIZE.md#d24)) but nothing detects the wall itself or pauses the run when it appears.
- **Stop and resume are only correct because a flag says so.** One loop per run is enforced by `run.looping`, not by the structure — the loop is still restartable from two entry points ([D20](SUMMARIZE.md#d20)).
- The relay's transcript is **in memory only** — an agent restart loses every run. Fine for a supervised session, not for anything unattended.

**The bug worth remembering: `chrome.scripting.executeScript` defaults to an *isolated world*.** It shares the DOM but not the page's JS context, so injected input mutated the DOM without React ever seeing it. The app's state never updated, the send control was never rendered, and `pageSubmit` fell through to its Enter fallback — which rich-text editors ignore, because a synthetic `KeyboardEvent` isn't trusted. Text appeared in the composer and **nothing was ever sent, while the call returned `ok: true`**. It surfaced a turn later as `turn_timeout`.

What made it hard to place: the *same page functions worked over CDP the whole time*, because `Runtime.evaluate` runs in the main world by default. That asymmetry made it look like a transport bug. Fix is one line — `world: 'MAIN'` — and the reasoning is pinned in `extension/lib/webchat.js` so it doesn't get "cleaned up".

**Phase 8 — Flow, the Chat workspace, and the machine** · 🟡 **built and in use**, with §0.1 P4 open

Not in the original build order. Phases 0–7 were written before there was a
product to use daily, and this is what using it asked for: somewhere to keep a
conversation, something to put in one, and a way to hand a result back to a
chat UI that was never designed to receive one.

*The shell layer* ([D160](SUMMARIZE.md#d160))

- [x] One descriptor per shell; the platform picks the preference order and what is installed decides the answer
- [x] `run_shell` with an enum measured from the machine, and `run_powershell` kept as an alias so a stale name cannot switch a capability off in silence
- [x] A named shell that is not installed is refused, never substituted
- [x] Which shell ran a command is on the approval card, in the tool result, and on both audit lines
- [x] Flow pinned to one shell per run, with a setup prompt written in that shell's language
- [x] A skill may declare the shells it is written for; `machine-facts` is two skills, one per shell
- [x] Screens through GDI on Windows and `screencapture` on macOS, same JSON contract
- [ ] **The macOS capture has never taken a picture** — only `monitors`, which reads no pixels. Part of §0.1 P4

*Flow — ChatGPT drives, the machine answers* ([D38](SUMMARIZE.md#d38))

- [x] The `aida_call` protocol and its parser, in `agent/src/flow/protocol.js` — not ChatGPT-specific; every relay site already has an adapter
- [x] Checkpointed loop: pause is a turn boundary, approvals survive a pause, results buffer while paused
- [x] Conversation-id gating, focus restored to where you were, and repository-local run state
- [x] Calls kept as inspectable `.ps1` files under `./aida-temp-script` ([D141](SUMMARIZE.md#d141)) — which Chat and MCP now do too, and which is what keeps a long command off the command line ([D156](SUMMARIZE.md#d156)); the console is hidden by default because a chain of them is a pile of windows to dismiss ([D140](SUMMARIZE.md#d140))
- [x] **A result too big for a chat box still gets there.** 256 KB goes in the composer and anything heavier goes as a pasted file card, with three independent catches behind that line ([D137](SUMMARIZE.md#d137), [D139](SUMMARIZE.md#d139))
- [x] An ordinary large paste **stays text**, because a file card takes the words out of the transcript a run reads ([D136](SUMMARIZE.md#d136))

*The Chat workspace* (§17)

- [x] Sessions on disk, each with its own working directory, plus a memory file
- [x] One dropdown over three sources — local weights, hosted vendors, and the web ([D71](SUMMARIZE.md#d71))
- [x] The whole outgoing **body** is visible and the instruction editable ([D108](SUMMARIZE.md#d108)); the context line counts `used / limit` and compacts at 70% ([D114](SUMMARIZE.md#d114), [D127](SUMMARIZE.md#d127))
- [x] Navigation by a rail of your own prompts rather than a scrollbar ([D107](SUMMARIZE.md#d107)), and a second down the other edge for AIDA's answers, going to the answer ([D168](SUMMARIZE.md#d168))
- [x] Any message can be quoted, copied, or branched into a conversation that keeps the history up to it ([D128](SUMMARIZE.md#d128))
- [x] Tools on hosted models ([D72](SUMMARIZE.md#d72)), as many rounds as the work needs, ending on repetition rather than a count ([D126](SUMMARIZE.md#d126))
- [x] A rate limit waited out on the server's own terms, with the wait shown in the bubble that is waiting ([D129](SUMMARIZE.md#d129))

*Skills* ([D65](SUMMARIZE.md#d65), [D73](SUMMARIZE.md#d73), [D85](SUMMARIZE.md#d85))

- [x] One folder, per-surface scoping, capability auto-enable; a broken `skill.json` is **listed**, not silently skipped
- [x] Flow and Relay serve skills as instructions only — a skill may request a tool, never grant one
- [x] **P3 settled**: skills are gated by what a model can do, not rationed by size ([D162](SUMMARIZE.md#d162))

*What a message can carry*

- [x] A file by path, checked before it lands; `POST /files/stat` returns metadata and **never** contents ([D131](SUMMARIZE.md#d131))
- [x] An image, in a house shape that is nobody's dialect, translated per adapter and refused early for a model that cannot see ([D132](SUMMARIZE.md#d132))
- [x] A screenshot — a dragged box or the whole scrolling page — measured in the page and taken from outside it ([D133](SUMMARIZE.md#d133))
- [x] Region, window, desktop and per-monitor capture through PowerShell and GDI, as a panel action and **never** a tool ([D134](SUMMARIZE.md#d134)); written with no P/Invoke, because that is what Defender matches ([D135](SUMMARIZE.md#d135))
- [ ] **P4: the desktop capture panel pass has never been run** — §0.1. On hold at the owner's call

*Known weak points, not yet failures*

- **The 256 KB line is drawn under the smallest refusal measured, not at a discovered boundary.** The real limit is contextual — what is full is sometimes the conversation, which is how a 2,333-character result came to be refused. Being under the line is not a promise, which is why every check behind it stays ([D139](SUMMARIZE.md#d139)).
- **`refusalTurn` costs six seconds on every ChatGPT turn that is not refused.** It polls for a refusal that usually is not there. Cheap against turns that take minutes, and worth revisiting if Flow ever runs short ones in a loop.
- **The site adapters are still one file against eight third parties.** `GET /relay/sites` makes rot checkable on demand; nothing makes it visible on its own timetable.

### 14.3 Cut lines

| Scope | Delivers |
| --- | --- |
| **Phases 0–2** | A1–A3 — a real, useful product on its own |
| **+ 3–4** | B1–B3 — external agents get browser + shell |
| **+ 5–6** | C1–C4 — orchestration, the ambitious version |
| **+ 7** | D1–D4 — cross-vendor, experimental |
| **+ 8** | the daily driver — a place to keep a conversation, and a way to hand a result back |

If Phase 6 slips, Phases 0–4 still stand alone. Nothing after Phase 2 is load-bearing for what came before.

### 14.4 Parallelizable

Once Phase 0 lands:

- Panel/options UI ∥ agent routes — the message contract is the seam
- `openai-compat` ∥ everything after Phase 1
- Phase 3 (content script) ∥ Phase 2 (shell)
- Site adapters (Phase 7) can be **spiked early** — they're the highest-uncertainty work and a two-hour prototype tells you whether D3 is a day or a week

### 14.5 Do first, regardless of phase

Cheap now, expensive to retrofit:

1. **Bind `127.0.0.1`, not `0.0.0.0`** — one line, and the whole threat model rests on it
2. **Audit origin tagging** — add the field in Phase 2 even though `mcp`/`web` don't exist yet
3. **Per-peer capability scoping as the shape of tool registration**, not a filter bolted on later
4. **Selectors isolated from day one** if Phase 7 happens at all

### 14.6 Long-running Flow tasks

Flow was built for a call that finishes in a minute. A task that runs for an
hour meets a different set of limits, and an audit of every timer between the
ChatGPT tab and the PowerShell process found six things standing in the way.
Recorded here as one list, because fixing any of them alone leaves the goal
unmet.

| # | What blocks a long run | State |
| --- | --- | --- |
| 1 | `commandTimeoutMs` was **120 s** and applies to Flow jobs — a longer step was killed mid-work, visible console and all. Now **300 s**, and validated, because a mistyped value reaches `setTimeout` as NaN and kills every command on its first tick | **Done** |
| 2 | The kill was reported as `exitCode 1` with partial output, so the model diagnosed a script bug and was killed again at the same mark. Now `error: "timeout"`, said in the payload, in the prose beside it, and in the setup prompt | **Done** |
| 3 | A poll that cannot read the page returns `undefined`, which the loop reads as "no reply yet" — silent, forever, unlogged | **Done** |
| 4 | One missed poll parks the run in `PAUSED` until a human clicks Resume; an MV3 worker restart is enough to trigger it | **Done** |
| 5 | Flow has no turn timeout by design, so "idle because the model asked a question" and "idle because it broke" looked identical. The panel now shows how long the run has held its current state — an indicator, not a deadline | **Done** |
| 6 | `focus: true` raised the whole browser window on every send | **Done** |
| 7 | The machine sleeping mid-run does not pause it, it strands it. A run now holds `chrome.power` at `system` level for its own lifetime | **Done** |

**Ordering matters.** 1 without 2 only moves the treadmill to the ten-minute
mark: the model still cannot tell a timeout from a failure, so it still retries
the command that cannot finish. And 3 without 4 converts a silent hang into a
run that parks on the first blip, which for an unattended overnight task is the
same outcome reached faster.

**The retry in 4 is for reads only.** A poll may be repeated because it costs a
round trip; `webchat.submit` may not, because a send that may already have
landed puts the message in the conversation twice — §16 has the scar. So the
grace window lives in the poll path alone, and every submit path still parks on
its first failure with the result buffered for Resume.

**Working while Chrome is in the background** is a requirement, not a nicety: a
long run is one you leave alone. The tab being active *in its own window* is
what the page needs — `composer.focus()` sets `document.activeElement` whether
or not Chrome is the foreground application — so the window is now raised only
when the call had to change which tab is showing.

**The hidden-tab throttling above is no longer a guess — it is measured, and it
bit.** An occluded window has its tabs marked hidden, and in that state Chrome
gives a page **0 `requestAnimationFrame` frames in 3 seconds** and clamps
`setTimeout` to roughly **one tick a second** (4 ticks in 3s against a requested
50ms interval). Every loop in `pageSubmit` is timer-driven, so its budgets buy
about a thirtieth of the samples they appear to. That is what produced a false
`send_rejected` on a 5,011-character setup prompt that had already landed: the
confirmation window was 3s, which bought three polls, and Gemini's transcript
does not change until 6,780ms. The window is now 15s, and the whole class of
"how many polls does this budget buy" question has to be asked in ticks, not
milliseconds, for any code that may run in a background tab.

One correction worth keeping, because the wrong version was briefly convincing:
hidden-ness does **not** by itself break a run. Every page in the automation
browser reports hidden — including a brand-new empty window — and ChatGPT and
DeepSeek have been driven to completion under exactly that condition for weeks.
Hidden costs *sampling resolution*, not correctness.

---

## 15. Getting a working environment

This is the part that costs a day if you improvise. Every step below exists because skipping it produced a failure that looked like something else.

**Cloning on Windows costs nothing extra now, and used to.** The repository
stores LF and Git for Windows checks out CRLF by default, which broke eight
tests on a first run while naming the features they cover rather than the
checkout. `.gitattributes` pins `eol=lf` ([D145](SUMMARIZE.md#d145)). An
*existing* clone made before that file landed still has CRLF on disk: `git add
--renormalize .` fixes it, and until then `npm test` will look broken in a way
nothing in the product explains.

**A fresh Windows machine first:** double-click
`pre-installation\install-windows.bat` (or run
`.\pre-installation\install-windows.ps1` yourself). It
installs Git, Node.js, Python, VS Code and the Codex extension through winget,
each from its publisher's own manifest ([D250](SUMMARIZE.md#d250)). `-DryRun`
says what it would do. No checksums of its own: a winget manifest carries the
installer's SHA-256 and winget refuses a mismatch. It installs nothing twice,
and reopening your terminal afterwards is the one step it cannot do for you.

### 15.0 On macOS and Linux

**A fresh Mac first:** `./pre-installation/install-mac.sh` installs Git,
Node.js, Python, VS Code and the Codex extension — **without Homebrew or
Xcode**, each from its vendor's own download, checked against the vendor's
published SHA-256 ([D249](SUMMARIZE.md#d249)). `--dry-run` says what it would do.
It never installs a second copy of anything already present, and never
upgrades an old one — remove an old Python first if you want the new one.

Same five steps, a different script ([D161](SUMMARIZE.md#d161)):

```sh
./start-aida-19222.sh          # agent, Chrome on 19222, extension, name, verify
./start-aida-19223.sh          # the second browser
./stop-aida.sh                 # the agent only — browsers keep your tabs
```

Resumable in the same way: run either again and it reuses a live agent and a
live CDP port, reloads the extension, and carries on. `--headless`,
`--instance`, `--no-agent` and `--agent-port` mirror the PowerShell switches;
`--foreground` runs the agent in the current terminal instead of detaching it.

**The agent detaches and logs to `.aida/agent.log`**, whose path and a `tail -f`
for it are printed at the end. That is the one place this differs from the
Windows launcher on purpose rather than by omission — see
[D161](SUMMARIZE.md#d161) for why a window of its own is the wrong mechanism
here even though the reasoning behind it holds.

**It never kills a browser**, and it only ever uses the persistent isolated
profile. Both are decisions; the same entry.

**No `.bat` counterpart is needed**, and that is exactly why those exist on the
other side: a fresh Windows install refuses to run an unsigned `.ps1`
([D61](SUMMARIZE.md#d61)), where a `.sh` needs only its executable bit, which
git records.

**Not verified on Linux.** The Chrome candidates and the headless UA have a
branch for it and nothing has run there.

### 15.1 What you need running

**The short version.** Use the two explicit launchers. Both are resumable and either can start the agent if it is not already running:

```powershell
powershell -ExecutionPolicy Bypass -File start-aida-19222.ps1
powershell -ExecutionPolicy Bypass -File start-aida-19223.ps1
```

Or double-click **`start-aida-19222.bat`** / **`start-aida-19223.bat`**, which
are the same thing with the bypass already applied. They exist for someone who
has never used the repo: a fresh Windows install refuses to run an unsigned
`.ps1` at all, and "change your machine's execution policy" is a poor first
instruction for a tool whose whole purpose is running local commands. They also
`pause` on failure, because from Explorer the window closes before an error can
be read. **[docs/user-instructions.md](docs/user-instructions.md)** is the five-minute path for a new
user; this section is the one that explains why each step is there.

The launcher finishes on the extension's **Setup** page rather than a blank tab.
That has to be a separate step after `load-extension.mjs`, not a `-Url` on the
Chrome launch, because the extension id — and so the page's URL — does not exist
until the extension is loaded (`cdp/open-options.mjs`).

It starts the agent **in its own visible PowerShell window** — deliberately, because the agent log is the only place several failures show up at all (a peer stalling, a submit falling through to the Enter fallback, a bridge that never reattached), and a hidden window means learning about them minutes later via a turn timeout. The window also stays open if the agent dies, so the error is readable.

Everything it does is re-runnable: it installs missing npm dependencies on the first run, enables relay runs for the agent started by these relay-oriented launchers, reuses an agent or a CDP port that is already live, reopens the same persistent profile, and treats an already-loaded extension as success. Manual `npm start` retains the off-by-default relay policy. Ordering is not arbitrary — dependencies first, agent before the extension, and extension after Chrome launches (`--load-extension` is ignored).

**Startup opens no model sites.** Open the panel, choose **Models**, and click a model name to open only that site in the browser that owns it. Site access itself is granted at install ([D49](SUMMARIZE.md#d49)), so there is nothing to click first — opening a tab is now the only step.

**Headless is on the shared script, not the launchers** ([D62](SUMMARIZE.md#d62)). `cdp\start-aida.ps1 -Headless -Instance <name>` runs a browser with no window; the two `.bat`/`.ps1` entry points stay headed on purpose, because the first thing a new user does is sign in and they need to see the browser they are signing into. Sign in headed once per profile before running it hidden — 2FA has nowhere to appear otherwise, and a signed-out headless browser reaches the site and simply behaves as an anonymous visitor, which fails later and less legibly than a login error. `-Instance` is effectively required headless: the name is set on the options page, which a windowless browser cannot show, so the default `19222c` would collide with the real browser ([D15](SUMMARIZE.md#d15)). Watch it from the side panel of a headed browser — `/health` reports `browserDetails` with a `headless` flag per browser, and Flow has a **Browser** setting for choosing which one runs the conversation.

The rest of this section is what it automates, and what to do when a step fails.

Three processes, in this order:

```sh
# 1. the agent
node agent/src/index.js          # prints a pairing code; note it

# 2. browser A — the one the extension already lives in
npm run chrome:debug             # port 19222

# 3. browser B — a second instance, its own profile slot
npm run chrome:claude            # port 19223, slot "19223c", -NoKill
```

The launcher (`cdp/start-chrome-cdp.ps1`) takes `-ProfileName`, `-Port`, `-Url`, `-Slot`, `-NoKill`, `-NoExtension`. Two of those are load-bearing for a two-browser setup:

- **`-Slot <name>`** gives the instance its own copy of the profile. Chrome refuses to start two instances sharing one `--user-data-dir`, so without it the second launch silently attaches to the first.
- **`-NoKill`** stops the launcher killing every running Chrome before it starts. Without it, starting browser B kills browser A — **and every other Chrome window you have open**.

`-Profile` also works as an abbreviation of `-ProfileName` (PowerShell prefix matching), which is what the `chrome:claude` script uses. The parameter is not called `$Profile` because that shadows a PowerShell built-in.

Then, **per browser**, four things that are all easy to forget:

1. **Load the extension** — `npm run chrome:load-ext` (add `CHROME_PORT=19223` for browser B). `--load-extension` is silently ignored on Chrome 150; the CDP `Extensions.loadUnpacked` command is the replacement, and its `path` must use forward slashes.
2. **Clear Chrome's review prompt.** A freshly side-loaded unpacked extension gets a *"Chrome recommends you review this extension — Keep / Remove"* banner, and **the service worker will not start until it is cleared**. Nothing about this is visible from the extension's own surfaces.
3. ~~**Name the browser**~~ — **automatic now.** The launcher derives it from the CDP port (19222 → `19222c`), writes it on every start, and **fails if it cannot** ([D152](SUMMARIZE.md#d152)). It also writes the port beside it, which is what makes the Chat tab read *this* browser ([D153](SUMMARIZE.md#d153)). The options page is still where you override it by hand.
4. **Pair it** — options page, with the code the agent printed. The code is single-use and expires in 10 minutes; restart the agent for a fresh one. **This is needed once per `.aida` directory, not once per browser:** the extension id is derived from the unpacked path, so both browsers present the same origin, and the second one takes the token by itself ([D49](SUMMARIZE.md#d49)).

Finally, open only the sites you need from **Models**. The site name opens or activates the tab; access is already granted.

The panel is reachable two ways once that is done: the toolbar icon docks it as a strip, and **Open AIDA in a tab** on the options page opens the same panel as a full page — the address is `chrome.runtime.getURL`'d rather than written down, since the extension id changes with the key, and a tab already showing it is brought forward instead of duplicated ([D171](SUMMARIZE.md#d171)); verified live 2026-08-23 from both states.

### 15.2 Confirming it is actually up

Three checks, in increasing cost. Do them in order; each one's failure points somewhere different.

```sh
curl -s localhost:8787/health        # → "browsers": ["19222c","19223c"]
curl -s -X POST -H "Authorization: Bearer $(cat .aida/token)" \
     localhost:8787/relay/ping       # → ok:true + per-hop latency
curl -s -H "Authorization: Bearer $(cat .aida/token)" \
     localhost:8787/relay/sites      # → per-peer READY / reason
```

- `browsers` missing a name → that extension's worker is dead, unpaired, or unnamed. **`frontends` is not a liveness signal** — it counts paired origins and read `1` for an entire session with nothing connected.
- `/relay/ping` (or the panel's **Ping** button) is the transport-only check: it carries a nonce to one browser and that browser's answer to the other, touching no page and no site adapter. It is deliberately step two — when a turn fails, this is what separates "the browser leg is broken" from "a chat UI is not cooperating", which otherwise costs a debugging cycle every time. A pass also proves the two are addressable as *distinct* peers, which a pair of independent pings would not.
- `/relay/sites` gives a distinct reason per failure: `extension_not_connected:<name>`, `permission_not_granted`, `no_tab`, `site_layout_changed`. These are deliberately not collapsed; each sends you somewhere different.

**And when all three pass and something is still wrong, watch the traffic**
([D158](SUMMARIZE.md#d158)). The three checks above ask the agent what it
thinks; this shows what actually left the browser:

```sh
node cdp/cdp.mjs network background.js --filter 127.0.0.1 --sse   # AIDA's own stream
node cdp/cdp.mjs network chatgpt.com --filter /backend-api/       # what a relay site does
```

It attaches to any target — a page, or the extension's **service worker**,
which is where the SSE stream to the agent lives. A request with no end is
reported as *open*, because a stream held for four minutes is the ordinary case
here and a summary that omitted it would report silence. `--sse` prints the
payloads, including the `: keepalive` comment [D146](SUMMARIZE.md#d146) added —
whose absence was the bug.

### 15.3 Config

`config.json` — the relay is **off by default**:

```json
{
  "relay": {
    "enabled": true,
    "sites": {
      "chatgpt":  { "via": "extension", "instance": "19222c" },
      "gemini":   { "via": "extension", "instance": "19222c" },
      "deepseek": { "via": "extension", "instance": "19222c" },
      "kimi":     { "via": "extension", "instance": "19222c" },
      "claude":   { "via": "extension", "instance": "19223c" }
    }
  }
}
```

`via` defaults to `extension`; a site with a `port` and no `via` is assumed CDP. `instance` only matters for extension-routed peers.

**Two peers may share an instance**, as `chatgpt` and `gemini` do above — that is a normal `chatgpt → gemini` relay inside one browser, and it works because turns are sequential. Separate instances are for keeping separate *logins* apart, not a requirement of the relay.

Config is read at **startup only**. Editing this file does nothing until the agent restarts, which is easy to lose an hour to.

**An OpenAI-compatible endpoint is added from the panel, not here**
([D251](SUMMARIZE.md#d251)). Models → API → **Add endpoint**: a name, the API
URL (the base or the full `…/chat/completions`, either works), the key, the
model id, and optionally max tokens (default 16,384, at least 256) and the
context window. **Test** sends one real message and shows the reply, so a model
that reasons first and runs out of tokens is told apart from one that answered.
**Add** stores it and ticks its model for Chat, effective at once with no
restart. **Remove** on its row takes the URL, the key and the tick. The URL is
kept in `.aida/endpoints.json` rather than here because this file is committed,
and an endpoint's URL can be as private as its key.

**edit**, left of the row's `key: file` chip, reopens the same form filled in
([D253](SUMMARIZE.md#d253)): URL, model, limits and **Tool calls** can change;
the name cannot, and the key is not there — change it from the key chip. Test
on the edit form uses the stored key. Tool calls are on by default for every
API provider; to turn them off for one model here, give its entry
`"tools": false`.

### 15.4 The initial profile copy is signed out; the AIDA profile is persistent

Chrome's App-Bound Encryption ties cookies to the profile path, so **a copied profile arrives signed out** and no amount of copying carries a login across. Sign in once inside the instance that needs it; that profile slot keeps the session for later runs.

The launcher now seeds a CDP profile only once. Every later launch reuses that same `cdp/profiles/<slot>` directory, so cookies, extension storage, pairing, and browser name survive Chrome closing and reopening. The former behavior — re-copying the live Chrome profile on every launch — overwrote the saved login with cookies the copied profile could not decrypt.

`Extensions.loadUnpacked` still does **not** survive a browser restart. The two `start-aida-*.ps1` launchers reload it automatically; if Chrome is started manually, run `npm run chrome:load-ext` again.

**The extension is reloaded on every launcher run, warm or cold** ([D42](SUMMARIZE.md#d42)). `Extensions.loadUnpacked` against an already-loaded path is a genuine reload, not a no-op — verified by marking the live service worker and watching both the marker and the `targetId` change. So re-running a launcher against a browser that is already up is the way to pick up an extension code change, and it does not need Chrome restarted.

A reload that *fails* now stops the launcher. It used to warn and continue, which left the previous build running while every later symptom pointed somewhere else.

### 15.5 Do not test into a tab a relay is using

Injecting a `pageSubmit` into the same conversation a run is polling changes the message count under it, and the run fails with `turn_timeout` five minutes later. That has already been misdiagnosed as a code bug once. Verification and live runs need separate tabs, or run one at a time.

---

## 16. Traps already hit

Each of these cost real time, and none announced itself. Symptom first, because that is how you will meet them again.

| Symptom | Cause | Where |
| --- | --- | --- |
| Registry tests count one provider too many on a machine with a second subscription account | `createRegistry` without `home` makes `extraAccounts` read the real `.aida/subs` | `agent/test/providers.test.js`, `local-provider.test.js` — fixed: `AIDA_HOME` is a throwaway folder for both files ([D349](SUMMARIZE.md#d349)) |
| The model, asked for a new agent, calls `add_agent` and is refused | It also filled `conversation`, and an `enum` on it forced an existing id; a call with both was refused | `agent/src/chat/house-tools.js`: a `mode` field, no enum, and a title means create ([D342](SUMMARIZE.md#d342)) |
| A subagent's answer overflows the asking model's window | The reply was returned whole and was the newest result, which compaction never shrinks | `agent/src/chat/delegate.js`: fitted to half the room left, with the whole reply in `agent-replies/*.md` ([D342](SUMMARIZE.md#d342)) |
| The parent's model gets a subagent's answer cut short and is told the rest is in a conversation it cannot open | `ask_agent` cut the reply at `replyChars` (8,000) | `agent/src/chat/delegate.js` — reply returned whole; over 30,000 also saved as `agent-replies/*.md` ([D341](SUMMARIZE.md#d341)) |
| Untrusted bytes reach a decompressor before any auth check | Express's `express.json` inflates `Content-Encoding: br/gzip/deflate` by default, and it is mounted before the auth middleware | `inflate: false` on the parser ([D340](SUMMARIZE.md#d340)) |
| A tooltip (balloon) is drawn under content that comes later in the page | A `transform` on its element (e.g. a hover scale) makes a stacking context, so the balloon's own `z-index` only counts inside it | Give the transformed element a `z-index` of its own ([D338](SUMMARIZE.md#d338)) |
| `cdp.mjs` says "the page did not answer for 15 seconds" | **busy**: a long script or a heavy page loading; **idle**: most likely a dialog opened while nothing of AIDA's was attached (D333), which CDP cannot answer ([D554](SUMMARIZE.md#d554)) | busy: try again, then reload; idle: close it by hand; `answerDialogs` in `cdp/cdp.mjs` |
| A confirm was accepted that should not have been | The default presses OK / Leave (D333) | Pass `--dialog dismiss` on that command; `dialogReply` in `cdp/cdp.mjs` |
| A `node cdp.mjs guard` process is running | The dialog guard for a tab AIDA acted on (D333); it leaves 15 s after the last command there | `guardDialogs` / `runGuard`; leases in the temp folder's `aida-cdp-guard` |
| Files' Download says `link_expired` | The link is a ticket for one use within a minute (D331); a second click or a slow one spends it | Press Download again; `LINK_TTL_MS` in `agent/src/routes/uploads.js` |
| A file deleted in Files is still read by a conversation | By design (D331): Delete hides it (`uploads/hidden.json`); the file and its index line stay | `hideUpload` in `agent/src/uploads.js` |
| A test file is cancelled midway on Windows, or stays open past its limit | An `unref`'d timer leaves nothing holding the loop, or an uncleared one holds it too long (D332) | Hold the loop open in the test file; clear deadlines as `withDeadline` does |
| The model changed a command task and it stopped running | By design (D330): a change to a command task's text, shell or time switches it off, and only you can turn it on | Tick the task's row in the Scheduler tab; `updateTask` in `agent/src/chat/house-tools.js` |
| A preview opens nothing | The browser's popup blocker: the click must be the person's, and the agent's reply must come back quickly enough to keep the gesture | `openBlob` in `panel.js`; a script's `.click()` is blocked ([D328](SUMMARIZE.md#d328)) |
| Preview of a typed or Browse'd file says `not_attached` | The agent only shows paths it has described as attached since it started; a restart forgets them | Attach it again; `attached` in `routes/files.js` ([D328](SUMMARIZE.md#d328)) |
| A pasted picture in the side panel is attached but "could not be saved" | The worker's messages carry no binary; over 32 MB the base64 path refuses | `uploadBlob`, `EXTENSION_UPLOAD_MAX_BYTES` ([D328](SUMMARIZE.md#d328)) |
| A subscription test fails only on one developer's machine | It built the provider with no config and read the real `.aida` | `signedInClaude` / `signedInCodex` in `subs-codex-claude.test.js` |
| A Mermaid diagram never appears, and its code stays | The frame did not start: the extension not reloaded since its manifest gained `sandbox`, or in the web panel the frame's files sent behind the session | `manifest.json` `sandbox.pages`; `DIAGRAM_FILES` in `web/routes.js` ([D327](SUMMARIZE.md#d327)) |
| A diagram's layout is squashed, or its labels overlap | Mermaid measures text, and a frame that is not laid out measures nothing | `.md-diagram-frame` is off screen and `visibility: hidden`, never `display: none` ([D327](SUMMARIZE.md#d327)) |
| A `#section` link opens nothing, or the wrong message's heading | Anchors are looked up within the clicked message by `data-anchor`, not by `id` | `follow` in `markdown.js` ([D327](SUMMARIZE.md#d327)) |
| The 1h cache switch is missing for a Claude model | Offered only on models measured reading their cache | `CACHE_TTL_MODELS` in `providers/claude.js`; `hourOffered` in `routes/chat.js` ([D326](SUMMARIZE.md#d326)) |
| A Windows path's file name is not found on macOS or Linux | `node:path`'s `basename` is the platform's, and off Windows it splits on `/` alone | Split on `/[\\/]/` where a path may be either kind, as `coveredByCapture` does ([D324](SUMMARIZE.md#d324)) |
| Browse's file dialog opens behind the browser on macOS | Run by `osascript`, whose process macOS never puts in front; the Finder route needed an Automation permission that was not always granted | `pick.sh` launches `pick.applescript` compiled as the "AIDA Files" app with `open`; it closes the app by pid on TERM ([D323](SUMMARIZE.md#d323)) |
| Browse's file dialog on Windows opens on another screen, or without the keyboard | The owner window sat at the default place, and Windows refuses a background process the foreground | `pick.ps1`: owner at `Cursor.Position`; `Request-Front` taps Alt when `ActiveForm` is not ours ([D323](SUMMARIZE.md#d323)) |
| A reply read right after its turn ended is missing its end or its duration, now and then, on a busy machine | The turn was marked ended before the scribe's last write, which waited behind a periodic write still saving | `runChatTurn`'s `finally`: `scribe.close()` before `ctx.turns.finish()` (D322) |
| A scheduled command's card shows the output with its last lines missing, or exit 0 for a failed command | The exit code written before the copy finished, or `$?` read after `tee` (the pipe's status) | `wrapperScript` in shell/terminal.js: the code inside the braces, renamed into place after the pipe (D321) |
| After New during a running turn, the new conversation's box is disabled and Stop shows | A path that puts another conversation on screen without letting go of the turn (`turnInFlight` stays true, port still drawing) | Call `leaveLiveTurn()` before the new conversation goes on screen (D320) |
| A box's one line reads "running" after its command ended and its card says Exit 0 | `redrawRun` swapped the card but never recounted the box | `redrawRun` calls `refreshGroupSummary` (D318) |
| A rerun line vanishes from what the model is sent, or reads as an empty question | A field the store keeps but the panel's message loader drops (`rerun`) | `openSessionNow` loader, `withEvidence` in panel.js and chat/wire.js (D318) |
| A Codex turn sits still for a second then fails "could not reach", with no attempt line | Its fetch loops had their own network-error retry: fixed 0.4 s, no `retrying` event | `providers/codex.js`, both loops — use `retryWaitFor` and yield `retrying` (D317) |
| Codex lists an old catalog on a PC without the Codex extension | Refresh used to write the 0.153.0 floor over the saved User-Agent, and `client_version` follows it; check `userAgent` in `.aida/subs/codex.json` | `DERIVERS.codex` and `FLOORS` in `subs/user-agent.js` ([D316](SUMMARIZE.md#d316)) |
| A subscription lists an old model catalog after Refresh | Before D314 Refresh read the saved file only, and a CLI-made record started with a hand-written list; now check `source` in the models answer (`saved`/`builtin` = backend unreachable) and, for Codex, the extension's `client_version` | `loadCatalog` in `subs/catalog.js` ([D314](SUMMARIZE.md#d314)) |
| The model says it scheduled or attached nothing, or has no such tool | The conversation's tick is off (the default), the turn is a subagent's, or the model has no tool support | `houseTools` in `chat/house-tools.js` ([D313](SUMMARIZE.md#d313)) |
| A command task the model added never runs | It is saved off on purpose; only the user's tick on its row turns it on | `schedule_task` in `chat/house-tools.js` ([D313](SUMMARIZE.md#d313)) |
| A turn stuck on "running" after a command started a localhost server | The run waited for the pipes to close, and a server started with `&` holds them; a foreground server never ends | `child.on('exit')` and `PIPE_GRACE_MS` in `shell/runner.js`; `background` and `RELEASE` in `shell/jobs.js` ([D312](SUMMARIZE.md#d312)) |
| "Not sent: … already running a turn" and the message back in the box | The conversation is busy — a turn on another device, a scheduled prompt, an API call, a subagent call, or a compaction; one turn at a time | `busyReason` in `routes/chat.js` ([D310](SUMMARIZE.md#d310)) |
| Stop on one device; the device that started the turn still shows it running | Its stream closed only when the loop let go of a model or command that had not noticed the abort; followers closed on `end` | `runChatTurn`'s `onStopped` ([D308](SUMMARIZE.md#d308)); Refresh reconciles it too ([D309](SUMMARIZE.md#d309)) |
| A subscription model has no Fast switch, or a guessed context, though the backend offers it | Its saved limits have no entry for it — the list was saved before it was listed — or a fallback catalogue was saved over the backend's | `subs/refresh.js` refetches; fallbacks carry `fallback: true` and are never saved ([D307](SUMMARIZE.md#d307)) |
| The agent's keep-awake reports lost right after its level changed | A killed process exits after `kill()` returns; the old child's exit handler ran against the new hold | `createKeepAwake` in `desktop/awake.js` — each handler checks `child === me` ([D302](SUMMARIZE.md#d302)) |
| The web panel's login is locked though nobody typed a wrong password there | A script calling `/api/` with a wrong `X-Aida-Password` counts toward the same five-strike lock (D248) — by design, one password, one lock | `routes/api.js` ([D293](SUMMARIZE.md#d293)); unlock by setting the password again in Options |
| The screen dims while a run holds the machine awake with the panel open, or a closed panel keeps the screen on | Chrome keeps one keep-awake request per extension, so a run's `system` and the panel's `display` overwrite each other if either calls `chrome.power` directly | Always go through `settle` in `extension/lib/power.js` ([D292](SUMMARIZE.md#d292)) |
| A list reorder works in the tests but throws `filter is not a function` in Chrome | `querySelectorAll` returns a NodeList, which has `forEach` but not `filter` or `map`; the tests' fake DOM returns an array. Spread it first | `numberTasks`, `startTaskDrag`, `moveTaskRow` in `panel.js` ([D290](SUMMARIZE.md#d290)) |
| A scheduled command's Terminal window ends with "Saving session… copying shared history…" | The wrapper exited, and macOS's zsh runs its session-restore hook on exit. End the wrapper in `exec "${SHELL:-/bin/sh}"`, never `exit` or a `read` | `wrapperScript` in `shell/terminal.js` ([D289](SUMMARIZE.md#d289)) |
| An `every` task fires late after a sleep, or several times at once | A tick looks only at the minute it is in; the minutes slept through are missed by design. Do not loop over the gap | `tick` in `chat/scheduler.js` ([D289](SUMMARIZE.md#d289)) |
| A question or reply vanishes a moment after the agent wrote it; nothing in the log, no panel save | `GET /sessions/:id` reloaded the file over a line still queued to disk, and the queued write then saved the older copy. `reload()` now skips while `writer.pending(path)` ([D288](SUMMARIZE.md#d288)) | `agent/src/sessions/store.js` `reload`, `sessions/writer.js` |
| A scheduled task never sent | Its time passed while the agent was off or asleep, or more than `graceSeconds` before a tick: missed by design, chip unchanged. A red chip is a fire that failed — hover for why ([D287](SUMMARIZE.md#d287)) | `agent/src/chat/scheduler.js` `tick` |
| A list stays on screen after the script sets `hidden` on it | Its own `display` rule outranks the UA's `[hidden]`. Add `<selector>[hidden] { display: none; }` after that rule | `.section-list[hidden]` in `panel.css` ([D286](SUMMARIZE.md#d286)) |
| Codex answers 400 `prompt_cache_options is not supported on this model`, or `Unknown parameter … prompt_cache_breakpoint` | Notes for the platform API, not the subscription backend: neither field exists there, on any model, nor does `prompt_cache_retention`. Send `prompt_cache_key` alone | `codex.js` request body ([D285](SUMMARIZE.md#d285)) |
| A test that two of a conversation's UUIDs are "hashed apart" passes even when they share a hash | Compared from the version digit, which differs between a v4 and a v7 on its own. Compare past it | `conversation-keys.test.js` ([D284](SUMMARIZE.md#d284)) |
| A conversation's stored `promptCacheKey` and the one made from its id disagree by a millisecond | The key's time read `createdAt`, which is taken a moment after the id. Read the time in the id; `createdAt` only for an id without one | `promptCacheKeyFor` in `sessions/keys.js` ([D283](SUMMARIZE.md#d283)) |
| Codex answers 400 `Unsupported service_tier`, or a subagent call runs at x1.5 nobody chose for it | The tier read from the conversation's provider alone. It belongs to a provider *and* a model, and only where `fastModels` offers it: decide it with `serviceTierFor` | `serviceTierFor` in `routes/chat.js` ([D282](SUMMARIZE.md#d282)) |
| The rail dots' balloons are clipped again after adding something pinned over the transcript | Anything positioned on `.log-wrap` makes it the balloons' containing block. Pin over the transcript from `.log-frame`, which wraps `#log` alone | `.log-frame` in `index.html` ([D269](SUMMARIZE.md#d269)) |
| The open conversation stops updating while the name box has focus | A guard on focus rather than on typing: focus is where a switch leaves you. Guard on `renamingSession` | `syncOpenSession`, `refreshSessionSettings` ([D269](SUMMARIZE.md#d269)) |
| Flow on ChatGPT types its opening prompt and nothing happens; no reply is ever seen | ChatGPT keeps a hidden new-chat composer ahead of the visible one, and a bare `querySelector` takes it; replies moved to `h4[data-conversation-role="assistant"]` units. Look the controls up with `shown()` and re-measure the selectors live, read-only, before changing them ([D267](SUMMARIZE.md#d267)) | `extension/lib/sites/index.js` |
| A subagent call is drawn as "Ran command" after a reload, and the agent's record of it loses `agent` | `condenseRun` names every field a run keeps when the panel saves, and did not name `agent`, so the panel's save overwrote the scribe's record. Any new field on a run must be added there | `condenseRun` in `panel.js` ([D265](SUMMARIZE.md#d265)) |
| A field the agent writes on a message (`from`) is on disk and never reaches the screen | `openSession` rebuilds each loaded message field by field, and a field it does not name is dropped on the way in. The `rounds` trap again; add the field there and to `lineKey` | `openSession` in `panel.js` ([D265](SUMMARIZE.md#d265)) |
| A subagent's approval is refused with 409 `not_awaiting_approval` | The child turn parked because nobody was reading the parent; a parked approval is answered only after a reader returns and it is asked again. Expected behaviour, not a bug | `reconsiderPause` in `chat/turns.js`, mirrored by `chat/delegate.js` ([D265](SUMMARIZE.md#d265)) |
| "This conversation is not being saved: each message needs valid content — content must not be empty", after Compact, and on every save after | An assistant line on disk with no words that the session route refused. The scribe writes a turn once it has words, runs or reasoning; a line the agent writes must be one `PATCH /sessions/:id` accepts back, because a save sends the whole archive and one bad line refuses all of it ([D254](SUMMARIZE.md#d254)) | `agent/src/routes/sessions.js` `evidenceOnly`, `agent/src/chat/scribe.js` `write` |
| An endpoint added from Models → API breaks on the next start with `missing_base_url` | A `config.json` entry under the same name wins over `.aida/endpoints.json`, and a route that persists a model or an effort writes `{ type: 'openai-compat', model }` there — **with no URL**. The model and options routes skip endpoints for exactly this reason ([D251](SUMMARIZE.md#d251)); anything new that writes provider fields to `config.json` must too | `agent/src/routes/providers.js` |
| `GET /endpoints/limits` answers 404 `not_an_endpoint` | `GET /endpoints/:name` registered before it takes `limits` as a name. It is registered after, on purpose ([D253](SUMMARIZE.md#d253)); a new fixed path under `/endpoints/` must go above the `:name` route too | `agent/src/routes/providers.js` |
| An endpoint called `openrouter` (or `agnes`) talks to the catalogue's URL, not its own | `resolveApiEntry` looks a preset up **by provider name**, so a name shared with the catalogue silently inherits its `baseUrl`. The add route refuses catalogue and subscription names | `agent/src/providers/endpoints.js` `validateEndpoint` |
| `git clone https://…` says "remote-https is not a git command" after the Mac pre-installation | The Git it installs is GitHub Desktop's standalone build, which is **not relocatable on its own**: GitHub Desktop tells it where it lives through `GIT_EXEC_PATH` / `GIT_TEMPLATE_DIR` / `PREFIX` every time it runs it. A symlink into PATH runs, reports its version, and cannot do HTTPS. The `/usr/local/bin/git` the script writes is a wrapper that sets them — replace it with a symlink and it breaks ([D249](SUMMARIZE.md#d249)) | `pre-installation/install-mac.sh` |
| A pre-installation "check" pops up the Xcode install dialog | `/usr/bin/git` and `/usr/bin/python3` are stubs whose only job is to offer the Command Line Tools; running one, even for `--version`, is what shows the dialog. They count as installed only when `xcode-select -p` succeeds, and are never run otherwise | `pre-installation/install-mac.sh` `have` |
| Windows pre-installation says Python is installed when it is not | `python.exe` and `python3.exe` in `%LOCALAPPDATA%\Microsoft\WindowsApps` are App Execution Aliases whose only job is to open the Microsoft Store. They are on PATH and `Get-Command` finds them; running one to check opens the Store, the same way the macOS stub opens the Xcode dialog. An alias counts only when a Store package stands behind it ([D250](SUMMARIZE.md#d250)) | `pre-installation/install-windows.ps1` `Test-StorePlaceholder` |
| … and the obvious fix says **winget** is missing | winget is delivered as an App Execution Alias too — 0 bytes, `Archive, ReparsePoint`, no link target, identical to the Python placeholder in every filesystem attribute. A guard written on length alone declares winget missing on the machine running it. Only the backing Store package tells them apart | `pre-installation/install-windows.ps1` `Test-StorePlaceholder` |
| Windows pre-installation installs a five-year-old Python | winget has no “latest Python”: one package per minor, `Python.Python.3.0` … `3.14`. Compared as text, **“3.9” sorts after “3.14”**, and the wrong one installs and passes every check. The minor is parsed as a number | `pre-installation/install-windows.ps1` `Get-LatestPython` |
| The web login is locked and restarting the agent does not help | Deliberate ([D248](SUMMARIZE.md#d248)). Five wrong passwords in a row lock it permanently, and the count lives in `.aida/web-password` itself, so it survives a restart. The only way back is to set a password again from the extension's Options page — which means **being at the machine the extension is paired on**. Anyone who can reach the port can put you in that position with five guesses | `agent/src/web/password.js` |
| A failed sign-in fails with a 500 instead of a 401 | Counting a failure now **writes the password record**, so a read-only or full home turns a wrong password into a write error. Before [D248](SUMMARIZE.md#d248) a failure touched no file at all. The write is temp-plus-rename, so the password itself survives either way | `agent/src/web/password.js` `write` |
| The web panel at a Tailscale or LAN address empties the composer on Send and nothing reaches the agent | A page on plain http at a non-loopback host is **not a secure context** (`http://127.0.0.1` is), and the browser withholds `crypto.randomUUID` there — the message id threw before any request. `navigator.clipboard` is withheld too | `extension/web/shim.js` — both filled in only where absent ([D210](SUMMARIZE.md#d210)) |
| A test that sets `Host` to prove same-origin at another address sees the real one | Node's `fetch` replaces `Host` with the address it connected to, silently | `agent/test/web-panel.test.js` — `rawPost` uses `http.request`, which honours it |
| The served panel goes on showing its buttons after the password is changed | The panel re-checks its status only while it is *not* ready, so a revoked session surfaces as every action failing | `agent-client.js` `endedSession` — in the web panel a 401 sends the page to sign-in, once |
| A modal file dialog is left on screen by a command that has already exited | Clicking a file input opens an OS window, and no CDP command can close one; assigning a path to `input.value` is forbidden by the spec, so there is no way through the page either | `cdp/cdp.mjs` `attachToPage` — interception at every attach, and `uploadFiles` |
| Enumerating windows finds every window except the dialog | A dialog is *owned* by the window that opened it, so it is a descendant of its owner in the UIA tree and never a child of the desktop | `cdp/dismiss-dialog.ps1` — `TreeScope::Descendants` from each top-level window |
| A file dialog has no Cancel button to press | The modern common item dialog exposes Help, Organize, New folder and search; neither `Cancel` nor `IDCANCEL` is present | `cdp/dismiss-dialog.ps1` — `WindowPattern.Close()` |
| A timeout that should fail passes silently | `setTimeout(...).unref()` does not hold the event loop open, so with nothing else pending the process exits before the rejection fires | `cdp/cdp.mjs` `uploadFiles` — the chooser deadline is referenced and cleared |
| A dialog opens behind Chrome, or opens and never returns | The agent is not the foreground process, so an unowned window cannot come to the front; and a WinForms dialog on an MTA thread hangs, which is indistinguishable from a person leaving it open | `agent/src/desktop/pick.ps1` — a topmost owner form, and `-STA` before `-File` |
| A picked file's name arrives mangled, or the answer will not parse | A macOS filename may contain a newline, a quote or a backslash, so printing one path per line and splitting them loses on exactly the names that need care | `agent/src/desktop/pick.applescript` — the JSON is built where the strings still have their edges |
| A dialog is opened and nobody ever sees it | The panel belongs to whoever dispatches `choose file`, and `osascript` is a `UIElement` — no Dock icon, never frontmost. Every AppleScript activation is *ignored* from such a process | `agent/src/desktop/pick.applescript` — `open -a Finder` through LaunchServices, then the Finder does the choosing; falls back to asking directly if Automation is refused |
| A timeout leaves the dialog on screen and two processes behind | `execFile` builds its `spawn` options from a fixed list and **drops `detached`** in silence, so the child leads no process group and a negative-pid kill names the agent's own | `agent/src/desktop/pick.js` — `spawn` with `detached`, then `killTree` |
| A platform arm is added and its missing shell reports as a failure to retry | The route decided "this machine cannot" from a list of error codes, so a code the list does not know becomes a 502 | `agent/src/desktop/pick.js` — `absent: true` on the error, read by `routes/files.js` |
| The panel is told the agent is unreachable while a dialog is still on screen | An MV3 worker dies after ~30s with no extension-API activity and **a pending `fetch` is not activity**, so the socket goes down under any call that waits on a person | `extension/background.js` `whileWaiting` |
| Attaching a file forgets which Models tab was open | Every `panel.json` setter wrote its own key over a read of the file; the third one made it a pattern worth removing | `agent/src/panel-state.js` `write()` |
| Overview and the turn disagree with the model picker about which skills apply | The floor was read from `provider.contextTokens`, the model the provider is pointed at, not the conversation's. Any per-model fact on a multi-model provider — output ceiling ([D200](SUMMARIZE.md#d200)), window ([D202](SUMMARIZE.md#d202)) — has to be read for the model the request names | `agent/src/routes/chat.js` `skillWindowFor` |
| A skill is ticked in the panel and never appears in Overview | Its manifest has no `auto` and config does not name it, and a session list used to only narrow — while the panel drew every box ticked for a conversation that had not chosen. Ticks now enable; boxes start from `/skills`' `chatDefault` ([D201](SUMMARIZE.md#d201)) | `agent/src/skills/index.js` `skillsFor` |
| A Claude model through Antigravity fails every message with `Request contains an invalid argument`, and Gemini on the same provider is fine | Limits read for the provider's *active* model rather than the turn's, so Claude was sent Gemini's 65,536 output ceiling. A reseller's models share an endpoint, not their numbers — read limits for the model the request names ([D200](SUMMARIZE.md#d200)) | `agent/src/providers/antigravity.js` `describe` |
| A Claude tool loop fails on round two with `text.text: Field required` or `thinking.signature: Field required` | Claude's parts replayed as they streamed: empty `{text:""}` parts become empty text blocks, and each thought fragment becomes its own unsigned thinking block. Join thought runs (a signature ends one) and drop empty parts at replay | `agent/src/providers/antigravity.js` `forReplay` |
| `stop-aida` reports the port free, and the agent is running a second later | `Stop-Process -Force` is a `TerminateProcess`: Node sees a non-zero exit code with **no signal**, which is a crash as far as the supervisor is concerned, so it restarts after its 500ms backoff. Stop the watchdog before the thing it watches, and poll the port rather than sampling it once ([D199](SUMMARIZE.md#d199)) | `stop-aida.ps1` |
| A process-tree test matches nothing, silently, forever | It was applied one level up when the tree is three deep. The launcher's window is the *grandparent* of the listener, because the supervisor sits between them — walk the ancestry rather than reading one `ParentProcessId` | `stop-aida.ps1` `Get-Ancestry` |
| A control reads `<value> (not offered)` on a model that has no such setting | A stored rung outlives the ladder that offered it: Antigravity's `medium` was written when the store had one shared default and survived the descriptor narrowing to `['none']`. Clamp a stored setting to what the thing can actually send — it was never chosen here ([D198](SUMMARIZE.md#d198)) | `agent/src/subs/store.js` `subEffort` |
| Two controls set the same thing and disagree on screen | One of them describes and the other applies. The Models tab's effort dial set a provider-wide *default* while Chat's sets the rung **this conversation** runs at, so the one you reached for was the one that did not apply to what you were typing. Keep the dial beside the thing that spends it | `extension/sidepanel/panel.js` `optionsRow` |
| A standing test failure is the bug somebody is about to report | `byId.antigravity.effort === 'none'` failed *only on a machine with a real `.aida`*, because that is where the stale rung was. A failure that needs the bug to be reachable is evidence, not noise — read the ones you are carrying before adding to the count | `agent/test/subs-codex-claude.test.js` |
| Signing in shows the wrong account's models, and the boxes must be cleared by hand | Defaults are seeded only for a connection that has **never chosen**, and a leftover tick list counts as having chosen — so the seeding that would fix it is exactly what the leftover prevents. Clear the selection at both edges of a sign-in, and clear it *before* seeding ([D197](SUMMARIZE.md#d197)) | `agent/src/routes/subs.js` |
| A test prints a live `sk-ant-…` refresh token in an assertion diff | A fixture that makes a throwaway `.aida` but leaves `USERPROFILE`/`HOME` real: `readSub` re-syncs from the CLI credential files under `os.homedir()` on **every** call, whatever home it was handed. Swap both. This row existed and had been applied to one test file only, which is how it happened twice | `agent/test/subs.test.js` `withHome` |
| A proxy reports success and records nothing, with empty log files | Spawned plainly, it is killed with the shell that started the capture, and the buffered log dies with it. Detach what must outlive the command — and wait for what must report, which is the opposite case and the same measurement ([D196](SUMMARIZE.md#d196)) | `proxy/capture.mjs` `start` |
| The second capture fails TLS with an SSL error where the first worked | A per-capture CA plus a trust store keyed by *subject*: every mitmproxy authority is called `mitmproxy`, so the second installs a different certificate under the same name — and a stale one from an unstopped capture sits beside it. One shared authority makes install and remove idempotent | `proxy/capture.mjs` `caDir` |
| Readiness never passes against a redirecting proxy | `--mode local` has no listener at all — that is why nothing needs reconfiguring to be captured — so a port probe reports failure while mitmproxy runs perfectly. Wait for the certificate it writes at startup; its log will not do, because writing to a file it block buffers | `proxy/capture.mjs` `waitForCert` |
| A program run to be decrypted fails on the hosts that were passed through, and after `stop` | `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `GIT_SSL_CAINFO` *replace* a trust store. Pointed at the authority alone, the program trusts nothing else. Give them the public roots plus the authority; only `NODE_EXTRA_CA_CERTS` adds ([D212](SUMMARIZE.md#d212)) | `proxy/capture.mjs` `trustBundle` |
| A new helper trips "the launcher pass-through went with the browser mode" | That guard bans `function relaunch` as a substring, so `relaunchTrust` failed it. Name helpers around it (`trustForRun`) rather than loosening the guard | `agent/test/traffic-capture.test.js` |
| A readiness probe against a proxy port never passes, and the proxy is left holding it | A proxy is not a web server: `GET /json/version` at mitmproxy comes back *"Request destination unknown"*, so an `res.ok` check fails forever. The start then throws with its own `mitmdump` still running and no state file beside it — a capture nothing can find and the next start collides with. Probe with a TCP connection, and kill what you spawned before throwing ([D195](SUMMARIZE.md#d195)) | `proxy/capture.mjs` `waitForListener` |
| A detached child does nothing at all — no output, no error, no process | A shell that runs its children in a job object takes the whole tree down when the parent exits, so `detached: true` plus `stdio: 'ignore'` is a silent no-op rather than a background task. Wait for the child; what survives is what *it* starts. Anything that must outlive the session needs a check on the next run too, not only a watchdog | `proxy/capture.mjs` `relaunch` |
| A conversation reads "This turn ended before the reply was written", and the agent is still running that turn | A cut socket ran the turn's `finish()`, which **deletes the conversation's `liveTurns` mark** — and `openSession` attached from that map alone, so nothing could ever pick the turn up again and the transcript drew the stored message, empty until the turn writes a word. Ask the agent (`GET /chat/turns`) on every open, and on a cut, before concluding anything ([D194](SUMMARIZE.md#d194)) | `extension/sidepanel/panel.js` `reattachLiveTurn` |
| Page or Tabs sits silent for up to 20 seconds, then works | The focus probe asks every tab at once and waits for all of them; with no per-call bound each inherited CDP's 20s, so one tab on an `alert`, discarded or crashing held the rest. Bound each attach and evaluate (1.5s) and skip the tab ([D193](SUMMARIZE.md#d193)) | `agent/src/browser/tabs.js` `activity` |
| Escape "sometimes" does not cancel the element picker | Escape is a `keydown` in the *page*, and focus is still in the side panel whose button started the pick — which is most of the time. Give it a cancel the panel owns: the second button press | `agent/src/browser/tabs.js` `cancelPick` |
| A new streaming feature hangs for ever on some machines, no error | An MV3 worker from before the port existed ignores `runtime.connect` to an unknown name — no message, **no disconnect**. A port client must time out waiting for its first event and call that a stale extension | `extension/sidepanel/panel.js` `browserSteps` |
| Every extension call hangs; options page stuck on "Checking…" | A **SyntaxError anywhere in the module graph** fails service-worker registration, disabling the whole extension. Only visible on the extension's *Errors* page in `chrome://extensions`. | — |
| Extension enabled, worker shows "Inactive", never starts | Chrome's **Keep / Remove review prompt** is pending (§15.1) | — |
| Prompt appears in the composer, nothing is sent; later `turn_timeout` | `executeScript` defaults to an **isolated world** — the DOM is shared, the JS context is not, so React never sees the input | `extension/lib/webchat.js` |
| Same, but only via the extension; CDP works | A **background tab cannot take focus**, so `execCommand('insertText')` writes nothing | `extension/lib/webchat.js` |
| Send control present and enabled; `.click()` returns fine; nothing happens | The button binds **pointer events**, which `.click()` never emits. Dispatch the full pointer sequence. | `extension/lib/sites/index.js` |
| Peer receives the same prompt twice and says so | A **retry on a non-idempotent call**. "Promise was collected" means the *answer* was lost, not that the send didn't happen — the SPA navigation is caused by the send. | `agent/src/relay/cdp-transport.js` |
| Run dies with `invalid_prompt` on turn 2 | A turn **settled on empty text**: `last` starts `''`, so the first poll before anything renders opens the quiet window immediately | `agent/src/relay/relay.js` |
| `turn_timeout` while the reply is visibly on screen | Chat UIs **virtualize and reuse nodes** — ChatGPT can replace the text inside its existing final reply node, so the message *count* never changes. Counting alone cannot see the turn ([D19](SUMMARIZE.md#d19)). | `extension/lib/sites/index.js` |
| Both browsers send the same prompt | `bridge.call` **broadcast** to every attached client — [D15](SUMMARIZE.md#d15) | `agent/src/mcp/bridge.js` |
| Relayed turn is a reasoning summary, not the answer | The summary and the answer are **two rows of one grid inside the same node**, so `innerText` concatenates them — no choice of *match* could fix it. Fixed by `sel.text` ([D23](SUMMARIZE.md#d23)). | `extension/lib/sites/index.js` |
| Every Claude turn hits `turn_timeout` with a complete reply on screen | claude.ai keeps **"Stop response" mounted, visible and enabled while idle**, so `generating` derived from the stop control is pinned true and nothing can ever settle ([D22](SUMMARIZE.md#d22)). | `extension/lib/sites/index.js` |
| A turn is relayed as the peer's *own earlier prompt*, and both sides carry on | `.font-claude-response` also matches **sidebar recent-chat titles** (inside an `<a>`, last in document order). A chat's title is usually its opening message, so the corruption reads as a plausible reply. | `extension/lib/sites/index.js` |
| Relayed turn is prefixed "Gemini said" / "Claude responded:" | The **accessible name shares an element with the reply**. Screen-reader labels are invisible on screen and land in `innerText`. Three sites have done this; assume the next one does too. | `extension/lib/sites/index.js` |
| Message count grows by more than one per turn | A `message` selector with a **comma over nested elements** — it reads "any of these" but matches all of them, and "last match" silently becomes "innermost" ([D25](SUMMARIZE.md#d25)). | `extension/lib/sites/index.js` |
| A spawned PowerShell window reports `The term 'X' is not recognized` | `Start-Process -ArgumentList` flattens its array into one command line and **strips embedded double quotes**, so `-Command '... = "X Y"'` reaches the child unquoted. Hand it `-EncodedCommand` (base64 UTF-16LE) instead - verbatim, no re-parsing. Note it is *non-terminating*, so later lines still run and a health check still passes: only the window shows it. | `cdp/start-aida.ps1` |
| Clicking the extension icon does nothing at all | No popup is declared, `openPanelOnActionClick` was `false`, and there is no `action.onClicked` listener - so the icon has no behaviour to fall back on. The worker now asserts the panel behaviour on every start; the preference is persistent, so setting it only on install leaves existing profiles stuck. | `extension/background.js` |
| The side panel scrolls sideways and nothing visible is too wide | A **tooltip's absolutely-positioned `::after` still counts toward its ancestors' `scrollWidth`**. balloon.css sets `white-space: nowrap`, so a one-sentence `aria-label` became a 177px line and widened the document while being invisible. Measured: `relayPing` 37px wide, `scrollWidth` 177. Cap the bubble (`white-space: normal; max-width`) rather than only hiding the overflow, or it is merely clipped instead. | `extension/ui.css` |
| The Flow event count sticks, and the history stops following new events | `history` is trimmed to `maxHistory`, so **its length pins at the cap** — 100 — and stops measuring anything. The panel showed that as the event count *and* compared it for growth to decide whether to auto-scroll, so both froze at the same moment, on exactly the long runs that need them. Count separately from the retained window. | `agent/src/flow/flow.js` |
| The panel says "Not paired" long after pairing succeeded | `refresh()` ran once at panel load and never again, so any state that resolved afterwards — a manual pair, the agent starting, the auto-pair from [D49](SUMMARIZE.md#d49) — left the panel showing a stale answer rather than a wrong one. It now re-checks while not ready, and on tab focus. | `extension/sidepanel/panel.js` |
| Non-ASCII output comes back as `?` and `�` | .NET defaults `Console.OutputEncoding` to the **ANSI code page when stdout is redirected**, which it always is here, so PowerShell encodes for a console nobody is watching. Measured on both hosts: `中文字 · café · 🚀` → `??? � caf� � ??`. The `?` are unrecoverable — the encoder replaced what it could not represent *before* Node saw it — so this cannot be fixed by decoding differently. Set `[Console]::OutputEncoding` and `$OutputEncoding` in the child. | `agent/src/shell/runner.js` |
| Output is littered with `[32;1m` and `[0m` | PowerShell 7 renders tables and error text with **ANSI colour** and writes the escapes into a pipe where nothing interprets them. Do not suppress them with `$PSStyle.OutputRendering = 'PlainText'` — that cannot be undone, and the panel renders them. Capture, then strip at the edges that cannot use colour: the `aida_result` and the spilled file (`agent/src/shell/ansi.js`). Strip *before* splitting into parts, or escapes eat a budget the model never benefits from. | `agent/src/flow/flow.js` |
| A wide table's last columns appear under a second header | With no console PowerShell assumes **120 columns** and folds the rest onto another header block — `pageMenuOpened` arriving as `pageMenuOp` + `ened`. Widen `$Host.UI.RawUI.BufferSize`; the panel and the model both soft-wrap, so a long line is the better shape. | `agent/src/shell/runner.js` |
| A multi-byte character is corrupted at random, only in long output | `chunk.toString('utf8')` per chunk. A pipe splits wherever it likes, so a 3-byte character straddling two chunks is decoded as two broken halves — invisible on short output, which is what makes it look intermittent. Use a `StringDecoder`, which holds the partial sequence. | `agent/src/shell/runner.js` |
| A balloon tooltip appears, in the wrong place | The position value is one **balloon.css does not have**. This build ships only `up`/`down`/`left`/`right`; a compound like `down-left` still matches the `^="down"` prefix rules, so a bubble with an arrow appears and looks plausible while missing the exact-match rules that place it and settle it on hover. Nothing errors. `ui.css` defines `down-right`/`up-right`, and a test now checks every position in use exists — it caught `up-right` having been broken since the day it was added. | `extension/ui.css` |
| A balloon tooltip is attached but never appears | Two causes, both invisible from the DOM — every attribute is correct. **`overflow: hidden` clips the element's own `::after`**, and that is what balloon.css draws the bubble as, so anything ellipsised cannot also host its own tooltip. And an element that already defines `::after` (a disclosure caret, say) **wins on `content`**, so the bubble renders as a small box holding the caret. Host the tooltip on a non-clipping ancestor, and leave both pseudo-elements free. | `extension/sidepanel/panel.css` |
| A reasoning model answers with nothing at all | node-llama-cpp splits a reply into **segments**, and `onTextChunk` is given only the plain ones. Qwen3.5 thinks before it answers, so every chunk was a `thought` segment, the callback fired zero times, and a model that streamed 302 chunks was reported as an empty reply. Read `onResponseChunk` and emit thoughts as `thinking` events — which the provider contract already defined and the panel already rendered ([D64](SUMMARIZE.md#d64)). | `agent/src/providers/local.js` |
| A model whose card leads with "tool use" never calls a tool | Tool support is a property of the weights **and** the chat wrapper that resolves for them, and cannot be inferred from a model card. Given one function, LFM2.5-230M called it correctly; MiniCPM5-1B wrote `name="get_secret_code"> name="room">vault` as prose, which no wrapper here parses, so the handler never ran. Hence `tools` is a *measured* catalog field, false for anything unproven. | `agent/src/providers/model-store.js` |
| A list scrolls sideways and every element measures as fitting | A balloon tooltip's `::after` counts toward its ancestors' `scrollWidth` — the same trap as [D46](SUMMARIZE.md#d46), *after* that fix, because capping the bubble at 200px made it narrower and did not stop it counting. 200px of phantom width on a 47px button: the Local list measured `scrollWidth` 545 against `clientWidth` 387 with no bounding rect crossing the edge. Also note `overflow-y: auto` makes a list its own scroll container, so it opts out of the panel-wide `overflow-x: hidden` ([D91](SUMMARIZE.md#d91)). | `extension/sidepanel/panel.js` |
| A tooltip appears with its useful half outside the window | The bubble is capped at 200px in a 345px panel, so a centred one on a button near an edge is clipped by `overflow-x: hidden` — and nothing errors, because the tooltip *did* render. Anchor anything within ~200px of an edge with `up-right` / `down-right` / `up-left`, which `ui.css` defines because balloon.css 1.2.0 ships only the four cardinals ([D46](SUMMARIZE.md#d46), [D121](SUMMARIZE.md#d121)). A `title` alongside them draws Chrome's native tooltip as well: two boxes, two delays, one row. | `extension/sidepanel/index.html` |
| An auto-scroll keyed to `scroll` never fires once | The panel's own scrolling raises `scroll` too, so a clock kept that way is reset by the movement it exists to make — and the symptom is a feature that simply never happens, with no error anywhere. Watch for *input* instead: `wheel`, `pointerdown`, `touchstart`, `keydown` ([D122](SUMMARIZE.md#d122), [D123](SUMMARIZE.md#d123)). | `extension/sidepanel/panel.js` |
| The wrong browser's extension gets reloaded | `cdp/load-extension.mjs` takes no port of its own: it goes through `cdp.mjs`, which reads **`CHROME_PORT`** and otherwise defaults to 19222. `CDP_PORT=19223 node cdp/load-extension.mjs` is accepted in full and reloads the extension in whichever browser is on 19222 — your own, if that is where it is running. It reports success, because it succeeded, somewhere else. | `cdp/load-extension.mjs` |
| A model doing real work is killed for taking too many steps | A round cap cannot tell a long job from a loop, because the number was never the signal. Eight killed a model going through a directory a file at a time, and did nothing about one stuck in three. Watch for the same call with the same arguments instead — and compare arguments **by value**, since one dialect hands over an object and the other a JSON string, and a reordered key is not a new request ([D126](SUMMARIZE.md#d126)). | `agent/src/tools/loop-guard.js` |
| A slow operation is reported as a hang | Measured: compacting one 24-message transcript took 1.8s on LFM2.5-230M, 55.7s on MiniCPM5-1B and 179s on Qwen3.5-0.8B before failing. Nothing was broken — the panel just disabled the button and wrote `Compacting…`, which is what a hang looks like. A ticking counter is worth more than the deadline beside it. Also: a local adapter turns an abort into a normal `done` rather than a throw, so a deadline checked only in the `catch` never fires for the provider it was written for ([D127](SUMMARIZE.md#d127)). | `agent/src/routes/chat.js` |
| A rate-limit reset is read in the wrong units | `X-RateLimit-Reset` means four different things: absolute Unix milliseconds (OpenRouter), absolute seconds (others), a delta in seconds, or a duration spelled `6m0s` (OpenAI). Reading ms as seconds turns a 30-second wait into a year, and `Number('6m0s')` is `NaN`, which silently becomes a guess. Prefer `Retry-After` — the only one whose units are defined — and infer the rest from magnitude against date thresholds, not round numbers ([D129](SUMMARIZE.md#d129)). | `agent/src/providers/rate-limit.js` |
| A button does nothing, and nothing says so | Rewriting a function replaced a region that happened to contain a listener registered a few lines below it. The markup kept the button, the CSS kept styling it, and it looked exactly as it always had — no error, no log, no failing test. A control wired to nothing is worse than a missing one, because it claims a capability and stays silent when it is not there. A test now asserts every button `id` in the panel markup is named in `panel.js` ([D130](SUMMARIZE.md#d130)). | `extension/sidepanel/index.html` |
| An injected script's template ships a placeholder instead of a value | A quoting layer turned `${TIMEOUT}` into literal text, which came back as `SyntaxError: missing ) after argument list` from inside somebody else's page. Tests that read the *template source* cannot see it. Export the built string and `new Function` it — exact, and free ([D133](SUMMARIZE.md#d133)). | `agent/src/browser/tabs.js` |
| A call that waits on a person is cut off by the transport | `CdpSession.send` had a flat 20s timeout while the element picker documented 45s of patience: anyone who hesitated got `Runtime.evaluate timed out`. Latent since the picker shipped, because a test never hesitates. Pass a per-call timeout past the overlay's own deadline ([D133](SUMMARIZE.md#d133)). | `cdp/cdp.mjs` |
| A screenshot of a backgrounded tab is slow or empty | Chrome throttles the renderer, so `captureBeyondViewport` on a long page intermittently exceeds the CDP timeout — which reads as "screenshots sometimes fail" rather than as a focus problem. `Page.bringToFront` first ([D133](SUMMARIZE.md#d133)). | `agent/src/browser/tabs.js` |
| A screen capture fails with "the handle is invalid" | Not a bug: a locked workstation or a disconnected remote session has no desktop to photograph, and `CopyFromScreen` reports that from deep inside GDI in words that sound like a defect. `OpenInputDesktop` is the honest test and costs nothing ([D134](SUMMARIZE.md#d134)). Also note PowerShell hands stdout back in the console encoding, so anything the user reads has to be ASCII. | `agent/src/desktop/capture.ps1` |
| Antivirus refuses to run a PowerShell script AIDA ships | A screenshot script *is* what the signature for screenshot malware describes: Defender matched `capture.ps1` as `HackTool:PowerShell/EmpireGetScreenshot.B` and blocked it at parse time, which surfaces as a `ParserError` about a file the user did not write. Removing every `DllImport` was necessary but not sufficient — it also took removing several label strings, none of which mattered alone, so it is a similarity score rather than a rule. Keep such scripts minimal, put every string that can live in Node in Node, and report the block as a block ([D135](SUMMARIZE.md#d135)). | `agent/src/desktop/capture.ps1` |
| Cancelling a site's event at `document` does not stop the site | Listener order within a phase is registration order, and the page registered first — so a capture-phase `stopImmediatePropagation` on `document` ran *after* ChatGPT's own paste handler and changed nothing. `window` is the first stop in the capture phase; blocking there is what actually prevents the site from seeing the event ([D136](SUMMARIZE.md#d136)). | `extension/content/chatgpt-paste.js` |
| A message is reported as sent and no reply ever comes | ChatGPT refuses an over-long message *server-side*, clears the composer, and writes the refusal into the transcript as a turn attributed to the **user** - so both "it landed" signals fire and the run waits forever. The limit is contextual and invisible: the send control stays enabled at 80,000 characters, 300,000 went through in a fresh conversation and 360,000 was refused in a long one. Check the transcript for the refusal after a send that appears to land, and re-offer the text as a paste so the site makes it a file ([D137](SUMMARIZE.md#d137)). | `extension/lib/sites/index.js` |
| A multi-line prompt is typed, and nothing is ever sent | What a rich-text editor reports is not what was put into it: Lexical wraps each line in its own paragraph and `innerText` puts a blank line between blocks, so three CRLF-separated digits read back LF-LF separated - two differences at once. An `includes` check then fails while the text is on screen, the wait eats the whole budget, the send control is declared missing, the untrusted-Enter fallback is ignored by Lexical, and `pageSubmit` returns `ok: true` with a warning. Compare with the whitespace removed from both sides ([D138](SUMMARIZE.md#d138)). | `extension/lib/sites/index.js` |
| A page function throws ReferenceError the first time it runs for real | Both transports inject it as `fn.toString()`, so a helper beside it in the module is simply not there. Prose at the top of `sites/index.js` says so and three commits broke it anyway, because source-text tests cannot see it and an ad-hoc live check had inlined the helpers by hand. Everything a `page*` function needs lives inside it, and a test compiles each one from its own source ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| A gauge is labelled by where it sat in the payload | A quota window is whatever `limit_window_seconds` says it is, and a reader that knows two lengths and falls through on the third names the third one anyway. Codex Free reported `2592000` — thirty days — and drew a bar headed **Weekly (7-Day)** that reset a month out: the number was right, the word was invented, and nothing errored because a label is not a computation. Name a window from the length it states, and describe an unknown length rather than borrowing a familiar name for it. | `agent/src/subs/codex/api.js` |
| A large result is typed in full and the send button never enables | ChatGPT refuses an over-long message in the browser, before any request: the control renders `aria-disabled="true"` and stays there while the text is in the composer. That is indistinguishable from a control that has not mounted unless you look for it, so the old loop fell through to the untrusted-Enter fallback and returned `ok: true` with a warning. Treat a control that renders and stays disabled as a refusal ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| A pasted file card sits staged with nothing sent | The tile renders when the paste is accepted, not when the upload finishes, and send stays disabled in between - so the press goes out against a disabled button. `.click()` does not send either, for the same reason it never did ([D133](SUMMARIZE.md#d133)). Wait for send to be enabled, then press it with the pointer sequence ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| An attachment that was sent is reported as not sent | `attach.tile` matches a sent card in the transcript as well as a staged one, so its count never returns to zero; and counting user turns fails on ChatGPT's virtualized transcript, which unmounts the oldest turn as it mounts the new one. Only a staged card has a remove button ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| A big message is reported as refused, and it already went | The site holds the text in the composer until the server accepts it, so waiting for the composer to clear is waiting for an upload. Measured: 204,800 characters stayed in the composer for 25.9 seconds after the press. A fixed 15s window called that `send_rejected` - and the failure path wipes the composer, so it reaches in and clears a message still being uploaded. Scale the window with the payload ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| Deciding whether a result is too big for a chat box | Ask for bytes, not characters: it is what the site receives, and a result full of box-drawing, CJK or emoji weighs several times its `length`. ChatGPT takes 256 KB in the composer and anything heavier goes as a pasted file card; the line is drawn under the smallest refusal measured, not at a discovered boundary, because the real limit is contextual ([D139](SUMMARIZE.md#d139)). | `extension/lib/sites/index.js` |
| A capability is missing from every model, and the skill is on disk and enabled | A **character budget deciding by first-fit** over a list ordered by config file order and then `readdirSync`. `browser-control` was dropped for the 230M model and the 1,050,000-token model alike, because it sorted last — a capability nobody chose to remove, removed by an arithmetic nobody chose. Visible only in Overview's `trimmedSkills`. Gate on what the model can do and refuse with a reason; do not ration by size ([D162](SUMMARIZE.md#d162)). | `agent/src/skills/index.js` |
| A floor is declared, and everything clears it | `match: "any"` **OR's the requirements**, so a floor beside any other clause is not a floor. `browser-control` declared `minContextTokens: 1000000` next to `requiresTools` and tools alone admitted it — measured true for a 230M model and true for a 1M model with no tools at all, which is a skill about calling a tool offered to something that cannot. A requirement is a conjunction; `requires` refuses a `match` outright. | `skills/*/skill.json` |
| A model-capability check passes on a model that cannot do the thing | It read the **model card** rather than the window AIDA opens. A local provider puts the allocated window on `contextSize` and only the card's number on `meta.contextTokens`, and [D75](SUMMARIZE.md#d75) keeps them apart because they differ by 4–8×: Qwen3.5's card says 262,144 against an allocated 32,768, so a 200,000 floor clears on the card and fails on the truth. It looks correct, because the hosted models such a floor is *for* report the same number either way. | `agent/src/routes/chat.js` |
| A test for a threshold passes with its fix reverted | The threshold was set **above both** of the two numbers it was meant to tell apart, so neither branch could reach it. Green either way — [D139](SUMMARIZE.md#d139)'s complaint, one layer up: an assertion satisfied by the code written to satisfy it. Pick fixtures that **straddle** the boundary, and check the test fails without its fix before believing it. | `agent/test/chat.test.js` |
| A launcher prints `=== ready ===` and never exits, but only when something reads its output | A **background job inherits every descriptor you did not redirect**, and one of them is the pipe your caller is reading. `cmd1 && cmd2 >log &` backgrounds the *whole list* — the redirection binds to `cmd2` alone, so the subshell keeps the script's stdout and waits for the daemon rather than exiting. Nothing hangs in a terminal, because nothing there waits for EOF; `\| tail`, `\| tee`, `$(…)` or a CI step all hang for as long as the agent lives. `exec` inside a subshell that is itself backgrounded, with all three descriptors redirected ([D161](SUMMARIZE.md#d161)). | `cdp/start-aida.sh` |
| A whole product half is missing, and nothing reports a fault | The capability was **inherited from one platform**. `resolvePowerShell()` returns null on a Mac, so `ctx.powershell` is null, `toolsFor` returns `[]`, and the shell tool, Flow, MCP shell and desktop capture are all simply absent — with `/health` answering `powershell: null`, which is a true statement about a question nobody asked. Report what there *is* ([D160](SUMMARIZE.md#d160)). | `agent/src/shell/resolve.js` |
| A command fails with `command not found` and the model rewrites it, correctly, forever | The shell was **substituted rather than refused**. A named shell that is not installed used to fall back to the default, so a PowerShell command went to bash and the error it produced described the command instead of the interpreter. Indistinguishable from a broken command from where the model sits — [D53](SUMMARIZE.md#d53)'s treadmill in a different coat. Only an *absent* request may take the default. | `agent/src/shell/resolve.js` |
| A killed job leaves its children running, and `close` never fires | `process.kill(-pid)` signals a **process group**, and a child only leads one if it was spawned `detached`. Without that the negative pid has nothing to signal, the fallback kills the shell alone, and its children keep the pipes open so the job never settles. `taskkill /T` is what does the same job on Windows, where `detached` means a console instead and must not be set. | `agent/src/shell/runner.js` |
| A shell script fails with `bad interpreter: /usr/bin/env bash^M` | Line endings, and it is [D145](SUMMARIZE.md#d145) with a more total failure: a CRLF checkout puts `\r` on the end of the shebang, so the kernel looks for an interpreter literally called `bash\r`. The error names a file the user did not write. `.gitattributes` pins `*.sh` to LF. | `.gitattributes` |
| A `.sh` is written and will not run on its own | A **UTF-8 BOM before the shebang**. It is the right thing for a `.ps1` — Windows PowerShell 5.1 reads a BOM-less file as the ANSI code page — and it is what stops the kernel seeing `#!` at all, which removes the only reason these files are kept ([D141](SUMMARIZE.md#d141)). | `agent/src/shell/scripts.js` |
| Every display comes back with no size, and the JSON has a hole in it | An **uninitialised awk variable used as a subscript is the empty string, not zero**. So `widths[n]` wrote to `widths[""]` while the loop that built the output read `widths[0]`. Nothing errors — the row is well-formed and `"width":` is simply empty. `BEGIN { n = 0 }`. | `agent/src/desktop/capture.sh` |
| A macOS screenshot is of the wallpaper, with every window missing | **Screen Recording permission**, and there is no CLI probe for it that survives SIP. The capture *succeeds*, which makes it the shape D134 is written against: a picture that is wrong rather than an error. Not guessed at in the script; the panel says what the symptom looks like instead ([D160](SUMMARIZE.md#d160)). | — |
| A shipped skill vanishes on one machine and nowhere else | Its size stopped being a property of the repository when `{{AIDA_ROOT}}` arrived — the token expands to wherever the clone lives, so a deep enough path pushes it over the 6,000-character budget, and `composeSkills` drops a skill whole rather than truncating it ([D116](SUMMARIZE.md#d116)). Name the root once, and measure the worst case rather than allowing a flat margin. | `capabilities/browser-control/SKILL.md` |
| A long reply stops mid-sentence, on a model with a million-token window | The **output** cap is a different number from the context window and nowhere near it - Luna reads 1,050,000 and writes 128,000. Three of the four hosted models declared none, so `max_tokens` fell through to a flat 4,096, a thirty-first of the real cap. Ask the vendor rather than defaulting, and continue a reply that ends on it ([D154](SUMMARIZE.md#d154)). | `agent/src/providers/api-catalog.js` |
| An error message names a control that does not exist | The truncation note said to "give this model a larger output budget in Models", and Models only ever *displayed* that number. Nothing errors, and the reader goes looking for a field that was never built - [D130](SUMMARIZE.md#d130)'s dead button, in prose. Advice has to name something that is there ([D154](SUMMARIZE.md#d154)). | `extension/sidepanel/panel.js` |
| A reopened conversation is the answers with the working removed | Reasoning blocks and tool cards were rendered from live events and belonged to the DOM alone, so closing the panel lost them. They ride on the message now, like `model` and `at` do - stored on disk, stripped at the wire ([D155](SUMMARIZE.md#d155)). Record them from the *events*: a card is a rendering, and its status line cannot say whether `Exit 0 · output truncated` was the exit or the truncation. |  `extension/sidepanel/panel.js` |
| A field is written to disk, comes back from the route, and is not there | The panel rebuilds each message field by field when a conversation loads, so a new one has to be named in *four* places — the panel's message, the route's validator, the reload list, and whatever draws it. `rounds` had three of them and reopened blank. The comment above that list says this already happened to `model` ([D119](SUMMARIZE.md#d119), [D157](SUMMARIZE.md#d157)); both halves being individually correct is why no source-string test saw it. | `extension/sidepanel/panel.js` |
| Copy hands back the rendering instead of the message | Once a bubble renders markdown, `bubble.textContent` is the *prose*: a table flattened into a run of words, a fence with its fence gone, a link with its address dropped. Nothing errors and the panel looks right — the loss only shows up in whatever the paste lands in. Keep the source beside the node and read controls from that ([D166](SUMMARIZE.md#d166)). | `extension/sidepanel/panel.js` |
| The typing caret drops onto a line of its own | `.cursor::after` is an inline box at the end of the bubble. While the bubble held one text node that put the caret after the last word; with block children it lands under a finished-looking reply. Move the rule to `> :last-child::after` ([D166](SUMMARIZE.md#d166)). | `extension/sidepanel/panel.css` |
| A render that keeps up with the stream is quadratic | Markdown is parsed from the whole answer each time, so re-rendering per token parses the reply once per token — invisible on a short answer, tens of megabytes on a continued one ([D154](SUMMARIZE.md#d154)). Paint on a clock, and once more at every boundary that ends the bubble, so nothing depends on the last tick landing. | `extension/sidepanel/panel.js` |
| A save is refused and the transcript quietly stops growing | `PATCH /sessions/:id` validates the whole body, so one message over a limit fails the *entire* save — and `saveTranscript` returned on `!res.ok` without a word. A turn past the hundredth tool call therefore froze the record mid-turn while the panel kept showing the rest, which looks exactly like everything working ([D167](SUMMARIZE.md#d167)). A cap that a real turn can cross is a cliff, not a bound; and a rejected save has to be said out loud. | `agent/src/routes/sessions.js` |
| A record that only exists at the end is not a record | Evidence was written at round boundaries, so a panel reloaded *during* a command stored every finished run and no trace of the running one — the single run worth reconnecting to. Write a run down when it starts ([D167](SUMMARIZE.md#d167)). The same shape as the turn that only recorded itself at `done` ([D157](SUMMARIZE.md#d157)); this codebase has now learned it twice. | `extension/sidepanel/panel.js` |
| A new control reuses a class another control sweeps | `renderEarlierControl` removes the first `.load-earlier` in the log before drawing its own. A per-turn "show more" button given the same class was therefore deleted on every render — no error, no missing element in the markup, just a button that was never there. | `extension/sidepanel/panel.js` |
| A pane that claims to show the request shows something smaller | Overview drew `m.content` while a turn sends `withEvidence(m)`, so it reported a fraction of the real size and could not show a collapsed run as collapsed. One derivation, two readers — the same rule the parameters block already follows ([D165](SUMMARIZE.md#d165), [D167](SUMMARIZE.md#d167)). | `extension/sidepanel/panel.js` |
| A card sized to its text paints over the edge of the conversation | `.turn` is a flex column with `align-items: flex-start`, so a child is sized to its content — right for a bubble, wrong for a card. A description quoting a Windows path has no break opportunity at all (no spaces, no hyphens, and a backslash is not one), so the summary line stayed rigid at 458px inside a 315px column. `overflow-x: hidden` on the panel then turned the overflow into silent clipping rather than a scrollbar, which is why it reads as a layout that is merely too wide. `align-self: stretch` on the card, `overflow-wrap: anywhere` on the text ([D167](SUMMARIZE.md#d167)). | `extension/sidepanel/panel.css` |
| A derived list read twice can be two different lists | `paintRail` re-queried the DOM for the elements its dots stood for, which was safe while that set could only change at a redraw. It cannot be: an assistant turn with nothing in its bubble is not an answer *yet*, so the set changes mid-stream, and a paint that re-derived it coloured dot *i* by whatever was now stop *i* and shifted every mark by one. Keep the list the view was built from ([D168](SUMMARIZE.md#d168)). | `extension/sidepanel/panel.js` |
| A flag four layers carry and none of them read | `retryableStatus()` classified a failure, `call()` stamped `retryable: true` on the error, the route forwarded it and the panel received it — and nothing branched on it. Only a 429 was ever tried again, so every gateway 502, Cloudflare 520 and dropped handshake failed on the first try while four layers carried the news that it need not have ([D169](SUMMARIZE.md#d169)). A field nobody reads is a comment with a type. | `agent/src/providers/openai-compat.js` |
| A 200 with the wrong content type is a failure, not an empty answer | A Cloudflare challenge, a captive portal and an interstitial all reply `200 text/html`. The SSE parser finds no `data:` frames in one, yields nothing, and the turn ends with an empty bubble and no error — the one failure shape indistinguishable from a model that chose to say nothing. Check the type before parsing, and treat a stream that produced no frame at all as broken rather than short ([D169](SUMMARIZE.md#d169)). | `agent/src/providers/openai-compat.js` |
| A truncated error body is not an error message | `slice(0, 300)` on a Cloudflare page yields `<!DOCTYPE html><html lang="en-US"><head><title>` and stops — the reason is at character 320. Extract rather than truncate: JSON's `error.message`, or the HTML `<title>`, which is exactly where a reverse proxy puts the whole answer ([D169](SUMMARIZE.md#d169)). | `agent/src/providers/base.js` |
| A rule about what is on screen, asked of the wrong thing | The rails were shown when the log held two `.turn` elements. Open a conversation whose every message is behind a compaction and it holds a summary, a Show-earlier control and a scrollbar - and no `.turn` at all, so both rails went blank beside a transcript you could plainly scroll ([D170](SUMMARIZE.md#d170)). Ask the log what it contains, not whether it contains the one kind of element that usually stands for content. | `extension/sidepanel/panel.js` |
| A composed string is not a structure to parse back | Overview joins its parts into one block with `── label ──` rules between them. Splitting that string to get the parts back breaks on the first message that quotes one of those rules - which is any message about this pane. Two views, both derived from the `blocks` array; neither derived from the other ([D170](SUMMARIZE.md#d170)). | `extension/sidepanel/panel.js` |
| A control appended to the log lands under the answer | `collapseTurnControl` was appended at `done`, so a turn that ran two commands ended with a control about the *working* rather than with the finding - the last thing in the transcript was not the thing you asked for. The replayed path had always drawn it before the bubble; the live one now does too ([D173](SUMMARIZE.md#d173)). | `extension/sidepanel/panel.js` |
| `querySelector` on an element still matches through that element | `block.querySelector('.thinking div')` called on the block itself matches the block's own body: the scope counts as an ancestor for a descendant combinator. Testing "is there a block inside this" before "is this a block" therefore gave the merged reasoning to the first card of a reread and to no other - one labelled dot among three, which reads as a broken rail. Put the cheap identity test first ([D173](SUMMARIZE.md#d173)). | `extension/sidepanel/panel.js` |
| A probe deadline decides existence, not speed | `resolveShells` skips a candidate that does not answer, and a descriptor whose candidates are all skipped resolves to `null` - so a slow `pwsh` start does not report a slow shell, it reports **no shell**: the tool leaves the enum, `/health` says PowerShell is absent on a machine that has it, and the model is told it cannot run commands. The deadline was five seconds against a cold .NET start with an antivirus watching; it is twenty now ([D160](SUMMARIZE.md#d160)). Raising it is cheap because an absent binary throws ENOENT at once and spends none of it. | `agent/src/shell/resolve.js` |
| A streamed reply reports no usage, and nothing is broken | The OpenAI dialect sends `usage: null` on every chunk unless the request carries `stream_options: { include_usage: true }`. Without it a turn is charged for and reports nothing, and a blank total reads as a panel that forgot to add up rather than a request that never asked ([D173](SUMMARIZE.md#d173)). | `agent/src/providers/openai-compat.js` |
| The loop you are counting may not be the loop that runs | The route sums usage per round, and the openai-compat adapter answers `tool_calls` *inside itself* - so the route's loop runs once and a three-request turn reported the third. The same shape as the round counter that read `r01` for every script on the local adapter: anything derived from "a round" has to ask which loop it is on ([D157](SUMMARIZE.md#d157), [D173](SUMMARIZE.md#d173)). | `agent/src/providers/openai-compat.js` |
| A number that is right about the window and wrong about the bill | `usage` is the *last round's*, because `done` is withheld on every round that made a tool call — correct, and it means a five-round turn reported round five while the four before it reached nobody. Occupancy and cost are different questions and the same field cannot answer both: one falls after a compaction, the other only ever rises. Sum across rounds in the agent and send them separately ([D173](SUMMARIZE.md#d173)). | `agent/src/routes/chat.js` |
| A running total is three corrections waiting to be forgotten | A counter on the session has to be fixed on reload, on branch and on compaction. Keeping the cost on each message and *deriving* the total from the archive gets all three for nothing, and a branch inherits exactly the spend of the lines it copied ([D173](SUMMARIZE.md#d173)). | `extension/sidepanel/panel.js` |
| An estimate returned from a route called `count` | Nothing in this project could tokenize, and two of the three provider kinds still cannot: the OpenAI dialect has no counting endpoint. A character-derived number returned from `/chat/count` would be indistinguishable on screen from a measured one. `null` with a `why` is the honest answer, and the line then keeps saying what it said ([D173](SUMMARIZE.md#d173)). | `agent/src/routes/chat.js` |
| A rail anchored on the assistant turn shows two different things | Live, each round appends its own assistant turn with the cards *between* them; reopened, the whole reply is one turn with every card *inside* it. The same scroll position would therefore mark one round live and a whole answer on a reread. Group from one user turn to the next — the only boundary that means the same thing in both layouts ([D173](SUMMARIZE.md#d173)). | `extension/sidepanel/panel.js` |
| Reasoning appears in the round before the one that did it | One `<details>` was created at a turn's first `thinking` event and reused for every round after it, so a model that reasoned before its *second* command wrote into the *first* round's element — above the previous answer, folded shut, several screens up — and the command it produced had nothing in front of it. The block grew 440 → 640 → 851 characters without moving. Retire a per-round element when the round ends; a thing drawn once per turn cannot mark a boundary inside it ([D172](SUMMARIZE.md#d172)). | `extension/sidepanel/panel.js` |
| A record composed from the live element only works while there is one | `keepThinking` condensed `think.body.textContent`, which held the whole turn because the block was never replaced. Give each round its own block and that same line silently keeps the last round and drops the rest — no error, a shorter field. Compose the record from the finished passes plus the live one, and bank a pass exactly once however many times the function is called ([D172](SUMMARIZE.md#d172)). | `extension/sidepanel/panel.js` |
| A config entry can override the type the agent seeded, and the provider vanishes without a word | `createContext` seeds the subscription as `{ type: 'antigravity', ...config.providers.antigravity }` — the spread comes **after**, so a `type` written in `config.json` wins. An entry naming `openai-compat` with a catalog that does not exist resolves to no `baseUrl`, the factory throws `missing_base_url`, and `build()` files it under `broken` — which contributes nothing to the dropdown and logs nothing at all. The symptom is a provider that answered turns this morning and is simply absent this afternoon; the log is silent, and the only trace is an empty key slot appearing under `.aida/keys/`. Read `config.json` before believing the adapter is at fault. | `agent/src/server.js`, `agent/src/providers/index.js` |
| A subscription is not a vendor | Antigravity resells Gemini, Claude and GPT-OSS, so stamping `vendor: 'antigravity'` on all of them put the reseller in the column the picker reserves for the maker — `subs · antigravity · claude-sonnet-4-6`. It reads as correct because the word *is* true of the connection; it is just the answer to a different question. Read the maker from the model id ([D179](SUMMARIZE.md#d179)). | `agent/src/providers/antigravity.js` |
| A platform check passes because two words happen to collide | The Antigravity `User-Agent` is Go’s `GOOS/GOARCH` — `windows/amd64`, `darwin/arm64`, `linux/amd64` — and Node’s `process.platform`/`process.arch` gets **two of the six spellings wrong**: `win32` for `windows`, `x64` for `amd64`. The two it gets right are `darwin` and `arm64`, which is precisely the pair an Apple Silicon Mac produces, so the wrong table passed every check the machine it was written on could make while sending `darwin/x64` from Windows. Measured afterwards, the platform half turns out **not** to be validated at all — the two headers return byte-identical responses — so this was a truthfulness fix, not the outage it looked like; what the backend does check is that a `User-Agent` is present and Antigravity-shaped (absent or `curl/8.0.1` is a 403) and then reads the version. Fix each platform explicitly in the test; one that reads `process.platform` proves only the row the runner sits on ([D183](SUMMARIZE.md#d183)). | `agent/src/subs/antigravity/constants.js` |
| A version read from one platform’s install path is a version nowhere else | The lookup was `/Applications/Antigravity IDE.app/Contents/Info.plist` and nothing else, so every non-Mac silently took the hardcoded fallback — which is invisible, because a fallback that produces a well-formed header looks exactly like a successful detection. The IDE is a VS Code fork, so `resources/app/package.json` is the cross-platform answer; Windows also renamed its install root from `\Programs\Antigravity\` to `\Programs\Antigravity IDE\`, so a machine that upgraded through the rename can have either and the list has to hold both ([D183](SUMMARIZE.md#d183)). | `agent/src/subs/antigravity/constants.js` |
| Detecting the truth made the product worse | The `User-Agent` version is a **capability claim, not a description of the machine**: measured live, `fetchAvailableModels` returns 26 models below a cut between `2.5.0` and `2.5.2` and 32 at or above it, the extra six being the newest tiers — including `gemini-3.8-flash-high`, this repo’s own Antigravity default. So teaching the version lookup to find the real install (`1.107.0`) replaced a fictional `2.5.5` with a true number and **silently removed six models and the configured default**. A fix that makes a value more accurate can still be a regression when something downstream was reading it as a claim. Floor it at `MIN_VERSION`, and compare segments numerically — `1.107.0` beats `1.15.8`, and string order disagrees ([D183](SUMMARIZE.md#d183)). | `agent/src/subs/antigravity/constants.js` |
| A fallback chain with no live link in it | The in-turn compaction budget read `describe().contextSize || describe().maxTokens || 128000`. `contextSize` is hardcoded `null` in all five hosted adapters and `describe()` has no `maxTokens` at all — the field is `maxOutputTokens` — so it resolved to the literal for every hosted provider while reading as a careful ordering. A chain of `||` cannot report that it fell all the way through, and the value it produced was in range and so was never questioned ([D190](SUMMARIZE.md#d190)). | `agent/src/routes/chat.js` |
| A mode argument on a platform that ignores it | Every sensitive write passes `0o600` and every directory `0o700`, with a comment saying why. NTFS reads none of it — and `644` understates the exposure, because the mode is not the mechanism: `.aida` inherited `BUILTIN\Users:(RX)` and `Authenticated Users:(M)` from the directory above it, so every account could read a paid subscription's refresh token and any authenticated one could rewrite it. `chmodSync` on Windows only toggles read-only, so nothing ever failed. One `icacls` grant on the store, from `loadConfig`, and the mode stays as the POSIX half ([D191](SUMMARIZE.md#d191)). | `agent/src/private-files.js`, `agent/src/config.js` |
| `icacls /T` on a grant empties the files it was meant to protect | `/inheritance:r /grant:r "user:(OI)(CI)F" /T` strips what children inherited, while `(OI)(CI)` on a *file* is inherit-only and grants it nothing — an **empty DACL**, unopenable by the owner. The next read was `EPERM` on the agent's own token. Grant on the directory alone, then `/reset` each child by name: `<dir>\*` is not the way to say "the children" either, because `icacls` resolved it against sibling directories and reset the store itself ([D191](SUMMARIZE.md#d191)). | `agent/src/private-files.js` |
| A test that cannot tell a right answer from a wrong one | `a skill's checkout path is filled in` asserted the *expanded* skill body contains no `C:\Development`. `{{AIDA_ROOT}}` expands to wherever the repository is, so it failed for anyone checked out there and passed for everyone else, whichever way the skill was written. Assert the absence against the source, where a hardcoded path would actually be ([D191](SUMMARIZE.md#d191)). | `agent/test/skills.test.js` |
| A label read off shared state | The `start` event sent `provider.model` — the mutable, provider-wide selection — while the turn pinned its own model two lines above. The panel writes that event into the transcript, so a conversation bound to a second model was captioned with the first, and switching the picker *in another conversation* renamed this one's reply. The turn record and the log had the right value throughout; only the thing a person reads had the wrong one. A caption is derived state: source it from what the turn decided, never from what the setting currently says ([D189](SUMMARIZE.md#d189)). | `agent/src/routes/chat.js` |
| A parameter accepted and never read | `openai-compat.stream` destructured no `model`, so a turn's binding was silently ignored and the provider-wide selection went on the wire — choosing a model for a conversation did nothing on that adapter. It hid because the caption was read off the same stale source: label and request agreed with each other and neither agreed with the picker. Measured against a stub — asked for `google/gemini-3.7-flash`, sent `openai/gpt-5.6-luna`. Everything per model (rungs, output cap, whether it can see) has to resolve against the id being *sent* ([D189](SUMMARIZE.md#d189)). | `agent/src/providers/openai-compat.js` |
| A field the store keeps and the loader forgets | Reopening a conversation rebuilds each message field by field. A field written to disk, returned by the route, and left out of that list is correct at every step and gone by the time anyone looks — which is how `rounds` was lost once already. Anything added to a stored message is added there in the same edit ([D189](SUMMARIZE.md#d189)). | `extension/sidepanel/panel.js` |
| A fire-and-forget fetch inside a path under test | `accessToken` refetches a stale address without awaiting it, so the call landed on whatever stub the test had installed and swallowed the first scripted response — a scripted 429 was answered to nobody and the turn saw the success behind it. The fixture, not the adapter, was wrong: it has to look like a real signed-in record ([D189](SUMMARIZE.md#d189)). | `agent/test/subs-codex-claude.test.js` |
| `AIDA_HOME` isolates the store, not the machine | `readSub` syncs every claude record against `~/.claude/.credentials.json` from the *real* home whatever AIDA home it was given, so a fixture came back holding the developer's own tokens — surfacing as an assertion that printed a live `sk-ant-ort01-…` into the test output. Point `HOME`/`USERPROFILE` at an empty directory too; `os.homedir()` reads them per call ([D189](SUMMARIZE.md#d189)). | `agent/test/subs-codex-claude.test.js` |
| A placeholder that passes its own validity check | The Claude credential file states no email, so a hardcoded literal filled the gap — and because it *looked* like an address, the three sites gated on `!email || !email.includes('@')` all decided it was already correct and never fetched the real one. The seed satisfied the guard that existed to replace it. Make unknown read as `null`, and gate on **which credential the value was derived from** (`emailFrom`, a hash prefix) rather than on whether it is well-formed ([D184](SUMMARIZE.md#d184)). | `agent/src/subs/store.js`, `agent/src/subs/claude/auth.js` |
| Half a credential synced | `syncWithCliCredentials` copies the tokens across when the CLI file changes but not the identity, because the file has no identity to copy. So switching accounts moved the requests and left the label — the panel named the old account while talking to the new one, and the only wrong field was the only visible one. A credential that changed is a reason to re-derive everything read *from* it ([D184](SUMMARIZE.md#d184)). | `agent/src/subs/store.js` |
| A temp `home` isolates the store, not the machine | `readSub` re-reads `~/.claude/.credentials.json` from the real home whatever AIDA home it is given, so a fixture token is silently replaced by the developer’s own and the test measures the machine it runs on. Point `HOME`/`USERPROFILE` at an empty directory too — `os.homedir()` reads them per call ([D184](SUMMARIZE.md#d184)). **Applied 2026-09-11**, and worth reading as a lesson about this table: it sat here correct and unheeded while the fixture it names compared a real `sk-ant-…` refresh token against its own and printed it to stdout. `withHome` swaps both variables now. | `agent/test/subs-codex-claude.test.js` |
| Silence is written down as a decision | `saveSub` keeps a prior field only when the new record leaves it `undefined`, so a stated `null` overwrites. `exchangeCode` computed `email` as `(await fetchEmail(…)) || … || null`, which turns one unanswered profile call into “this account has no address” — and the card that had been naming an account went blank at the moment somebody signed in. Distinguish *nothing came back* from *there is nothing*: keep the value, and clear whatever vouches for it so the next read repairs it. | `agent/src/subs/claude/auth.js`, `agent/src/subs/store.js` |
| A setting meant to help is the setting that freezes you | A stated default that outranks a derived one is the obvious shape and it cancels the feature out: `config.subs.<id>.userAgent` above the installed client means Refresh — whose whole job is to go and look again — writes back the value it already had, forever, and nothing says so. A stated value belongs *below* the thing it is a default for whenever something else exists to re-derive it. Assert the direction: the test is `Refresh records what it looked up`. | `agent/src/subs/user-agent.js` |
| A global `fetch` stub answers the test's own request | A route test that replaces `globalThis.fetch` and then calls the agent through `fetch` never reaches the agent: the stub returns a 200, the status assertion passes, and the route under test does not run. Nothing fails until a later assertion about a side effect that never happened — which reads as a broken route. Keep the real `fetch` for the leg that drives the server. | `agent/test/sub-user-agent.test.js` |
| `slice(0, n - keep)` is not empty when `n < keep` | A negative end index counts from the end, so "everything except the newest five" became "everything except the newest two" on a three-item list — a short tool loop condensed its oldest result while still under the threshold. `Math.max(0, …)`. Caught only because the test walks a loop round by round instead of checking one finished conversation, which is the shape the route actually produces ([D182](SUMMARIZE.md#d182)). | `agent/src/chat/compact-tools.js` |
| A signed reasoning blob is not decoration to strip | Gemini 3 returns a `thoughtSignature` beside its `functionCall`, and the next round is refused with a **400** if it is missing. Not a soft degradation to notice later in a log: the turn dies. Round two also *looks* like it works when the signature is dropped by accident — the model simply calls the same tool again, which reads as a confused model rather than a rejected request. Replay the model turn verbatim and merge nothing ([D181](SUMMARIZE.md#d181)). | `agent/src/providers/antigravity.js` |
| A fixture's cleanup ran while the test was still using it | `withHome` returned `fn(home)` unawaited, so its `finally` deleted the temp `.aida` at the body's *first* suspension. A one-request test passes — the provider reads its credential before the first `await` — and a two-request test fails on the second, reporting "not signed in". It reads as a broken adapter rather than a broken fixture, which is the expensive part: the bug is in the helper every test in the file shares. | `agent/test/subs.test.js` |
| Filtering the list is not hiding the thing | `list()` drops a hidden conversation from the picker and `get(id)` would still hand it over — and the panel remembers the last session it had open, so the next launch reopens exactly what was just put away. Hiding has to be a gate every accessor reads, not a filter on the one that draws ([D180](SUMMARIZE.md#d180)). | `agent/src/sessions/store.js` |
| Both pseudo-elements on that button already belong to its balloon | The end dot wanted a hairline above it, drawn as `::before`. `balloon.min.css` renders every tooltip from `::before` and `::after` on the element carrying `aria-label` - so a decoration there silently replaces the tooltip. Spacing and `box-shadow` instead ([D170](SUMMARIZE.md#d170)). | `extension/sidepanel/panel.css` |
| A field written on a live object never reaches the file | The panel keeps a live record of each run in `toolRuns` and stores a *copy* built by `condenseRun`. They have the same contents and are not the same object, so a field set on the live one — here the `compactId` naming a collapse — lands on nothing that is ever saved, and whatever it pointed at is orphaned. Take the run from `messages[turnIndex].tools`, and only after `recordTurn` has put it there ([D167](SUMMARIZE.md#d167)). | `extension/sidepanel/panel.js` |
| A control that is slow to answer is a control pressed twice | The collapse button disables itself for the call, but the redraw that follows builds a *new* button — so a second press during a slow model call wrote a second record and moved the runs onto it, paying twice and orphaning the first. Idempotence at the data, not at the widget: a run that already names a record is not described again ([D167](SUMMARIZE.md#d167)). | `extension/sidepanel/panel.js` |
| A counter that is right on one provider and stuck on another | The loop guard counts rounds of the path that hands `tool_use` back to the route. The local adapter executes calls inside its own runtime and never advances it, so `guard.rounds + 1` numbered every script in a three-call turn `r01` ([D157](SUMMARIZE.md#d157)). Anything derived from the round has to ask which path it is on. | `agent/src/routes/chat.js` |
| A test breaks because a stored object grew a field | A source-string assertion pinned to `messages.push({ role: 'assistant', content: answer, model: turnModel …})` on one line fails the moment the message carries anything more - which is the exact thing it exists to protect. Locate the push and read it ([D139](SUMMARIZE.md#d139), [D155](SUMMARIZE.md#d155)). | `agent/test/chat-ui.test.js` |
| A key is pasted into the right file and the provider stays broken | The failure is recorded **at construction**, so a provider with no key stays broken until something rebuilds it. The key dialog does; an editor does not. Matters more now the key files are created empty on purpose — the slot invites the gesture that had no listener ([D90](SUMMARIZE.md#d90)). | `agent/src/providers/index.js` |
| A dropdown shows a setting nobody chose | A `select` whose `value` matches **no option displays its first option**, silently. Gemini's effort resolved to `max` — inherited from a provider-wide `"effort"` written before the setting was per model — which is not one of its three rungs, so the panel drew `low` and looked deliberate. `knobs()` already refused to put the stale rung on the wire, so the request was correct and only the *display* was wrong, which is why it lived: a wrong request shows up in a log, a wrong dropdown only shows up to a person looking at it. Resolve against what the model offers, and render an unmatched value as `(not offered)` rather than guessing ([D89](SUMMARIZE.md#d89)). | `agent/src/providers/openai-compat.js` |
| A catalogue default can never be changed again for a user who once saved a setting | Persisting the **resolved** per-model map wrote all three models' efforts the first time any one of them was saved, filling the others in from the catalogue. Once a default is in `config.json` it is a choice, and the entry always wins over its preset. Persist only what was explicitly chosen ([D89](SUMMARIZE.md#d89)). | `agent/src/routes/providers.js` |
| A shipped, tested, verified supervisor supervises nothing | `npm start` was repointed at `supervisor.js` and the launcher every session actually uses still ran `node agent/src/index.js`. Both were true at once, so the feature was verified by hand and never active in real use. Found by reading the live process's command line. Change the entry point *and* the thing that starts it. | `cdp/start-aida.ps1` |
| Every provider in the picker is listed as "0" | The panel read `GET /providers` as an object keyed by name; it returns an **array**. `Object.keys` therefore handed back indices, and selecting one stored `"0"` as the chosen provider — a name the agent rejects. Invisible for as long as it was, because the Chat tab that shows the list had no button. | `extension/sidepanel/panel.js` |
| Changing one model's setting deletes the others | With no `providers` block, `loadConfig` invents one entry per catalogued model. Persisting a single entry ends that — the block is no longer empty — so the next start offers *only* the model that was changed. Switching LFM to CPU made MiniCPM and Qwen vanish from the picker. Materialise the whole default set when writing into an empty block. | `agent/src/config.js` |
| Top-level `await` in config deadlocks the agent | `config.js` needs the model catalog for its zero-config path, and `providers/model-store.js` needs `REPOSITORY_ROOT` from config. A cycle that plain functions tolerate becomes a hang once either side awaits at module scope. A constant with no dependencies of its own cannot participate in one — hence `paths.js`. | `agent/src/paths.js` |
| A Flow run dies with `busy` on a conversation that is plainly finished | The site left its **Stop control mounted and enabled** on a completed reply, so `pageProbe` reports `generating` forever and every submit is refused. Seen on ChatGPT; it is [D22](SUMMARIZE.md#d22) for Claude. Flow now reloads the tab once and retries — safe *only* for `busy`, which is raised by a pre-flight check before anything is typed, so unlike the general no-retry rule there is no message to duplicate. A second refusal is `busy_after_reload`, deliberately a different name. | `agent/src/flow/flow.js` |
| A reloaded page is reported as a broken adapter | After `chrome.tabs.reload`, `waitForComplete` adds a fixed 1.2s for the SPA — nowhere near enough for ChatGPT, whose composer is still absent when the next submit probes it. The submit then fails `site_layout_changed`, which sends you looking at selectors for a page that was merely still booting. Poll for the composer with a deadline instead of trusting a timer. | `extension/lib/webchat.js` |
| An allowed command never runs, and the turn hangs with no error at all | `jobs.create` **decides**; `jobs.start` **spawns**. Approval calls `start` on the way through, so `approve` mode works — but a command allowed outright (auto, or an allowlist hit) arrives already `RUNNING` with nothing having started it, and the caller then waits forever on a process that does not exist. The audit log reads `requested … allow` and then silence, which looks like the model stopped rather than the shell. `routes/exec.js` always did `if (job.state === STATE.RUNNING) ctx.jobs.start(job)`; the chat tool and the MCP tool did not. | `agent/src/tools/shell-tool.js` |
| A run hangs forever after the chat tab stops being the active one | The **site** stopped generating, not Chrome. Measured with one prompt each: ChatGPT finished a reply in 18s from a background tab, Gemini sat at `generating` with empty text for 120s and finished the instant its tab came forward. The Gemini run was headless with `--disable-background-timer-throttling` and `--disable-renderer-backgrounding` set, so no launch flag reaches this — it is the page's own reaction to being backgrounded. Hence `repliesInBackground` per site, absent meaning "keep the tab in front" ([D63](SUMMARIZE.md#d63)). | `extension/lib/sites/index.js` |
| A CDP command stops until you click on Chrome, or says a dialog is in the way when there is none | The page was hidden: a background tab, or Chrome behind another app. Chrome throttles and freezes hidden tabs and some sites pause themselves, so the page answered nothing, `Page.enable` included, which the dialog check reads as a dialog. `bringToFront` asks `document.visibilityState` with a one-second limit and raises the page with `Target.activateTarget` (a browser command, which a frozen page cannot hold up) unless it says `visible` ([D370](SUMMARIZE.md#d370)). | `cdp/cdp.mjs` |
| Tab state measured over CDP contradicts itself | Two ways. `document.visibilityState` read through `Runtime.evaluate` reported the **active** tab as `hidden` while two inactive tabs reported `visible`. And `Target.activateTarget` does not reliably change which tab a window is showing. Drive tab switching with `chrome.tabs.update` from an extension context — it is what Chrome itself uses — and judge visibility by whether the page actually did anything. | `cdp/*.mjs` |
| A headless browser is turned away from every chat site with "Just a moment…" | Cloudflare, and the only thing it is objecting to is the **word "Headless" in the UA**. Proved with a control rather than guessed: the identical run on an identically empty profile, headed, loaded the site fine. So `--user-agent` set to Chrome's own string is a *requirement* of headless mode, not a tweak — and derive it from the binary, or it will one day advertise a Chrome version that is not the one running ([D62](SUMMARIZE.md#d62)). | `cdp/start-chrome-cdp.ps1` |
| A headless browser reports itself headed, so the panel mislabels it | `navigator.userAgent` is the obvious source and is wrong, because of the row above: the UA override reaches the extension worker too, so it reads as plain `Chrome/151` in exactly the case worth detecting. Nothing inside the browser can tell. The launcher writes the flag — on **every** start, headed included, because profiles are reused and one headless run would otherwise leave a visible browser labelled hidden forever ([D62](SUMMARIZE.md#d62)). | `cdp/set-instance.mjs` |
| An extension worker is plainly running, and `chrome.runtime` is undefined | The **worker target exists a moment before its extension APIs bind**, so a single `Runtime.evaluate` straight after `Extensions.loadUnpacked` races the boot and reports the extension as broken. Retry; it answers within a second. | `cdp/verify-headless.mjs` |
| A CDP poll waits out its whole timeout watching a page that has already navigated | Evaluating against a **just-created target pins the session to its `about:blank` context**. The obvious fix for the row above — poll `Runtime.evaluate` until the API appears — therefore causes this: every later attempt re-questions the document the target has left, so `chrome.storage` never arrives and the timeout reads as a permissions failure. Wait for the target's URL, and re-attach per attempt. | `cdp/set-instance.mjs` |
| ChatGPT stops mid part-chain and says nothing at all | The last line of a non-final part read **"Stop requesting parts early only if you already have what the task needs."** The intent was permission to stop; the first two words are an order to. It was also the final line of the block, which is the line a model weights most. Observed live at part 6 of 7. The imperative must be the behaviour you want — "Do not stop here. Keep requesting…" — with the exception subordinate to it, and silence ruled out explicitly. | `agent/src/flow/protocol.js` |
| A Flow step is quietly skipped, and the transcript shows a rejection the model answered "continue" to | A rejection travelled the **result** prompt, so it arrived headed "treat this as the result of your requested call" and tailed "continue the task" — about a call that never ran. The model reads that as permission to move on. Worst where it bites hardest: the commonest rejection is a reply cut off mid-JSON, so the command was long and is now gone from both sides. Rejections get their own framing ([D55](SUMMARIZE.md#d55)). | `agent/src/flow/protocol.js` |
| A valid call is refused as "cut off", and the same call is then unreachable forever | The reply was **not** truncated — the *read* was. The turn settles after `quietMs` (1.2s) of unchanged text against a poll every 1.5s, so one pause in rendering a 20,000-character command settles on half a message. Worse, delivering the refusal re-baselines the run past the now-finished text, so the complete valid call sits in the transcript permanently behind the baseline. Measured: call 137 was a complete 20,660-character command that parses cleanly, refused because AIDA read half of it. An unclosed payload now *raises* the settle bar instead of being answered, and a refusal re-reads before it is allowed to bury the message ([D56](SUMMARIZE.md#d56)). | `agent/src/flow/flow.js` |
| `invalid_call_json` on a call that looks perfectly well-formed on screen | Three causes, none of them the JSON. The payload was **everything after the marker to the end of the message**, so one sentence of trailing prose broke it. A reply truncated by the model's own output limit was reported as bad syntax rather than as too long. And the setup prompt *asked* for "real newlines in the command string", which is invalid JSON by definition. Scan for the matching brace instead: an object that never closes is a truncated reply, one that closes and will not parse is a syntax error, and anything after it is prose. | `agent/src/flow/protocol.js` |
| The model says it issued a call, AIDA never saw one, and both sides wait | The block was not at the **start** of the message. The start anchor is deliberate — rendered text is how a model discusses a command as readily as how it issues one — but the answer to a misplaced call was silence, and silence is a deadlock. Now refused by name, and only when the payload parses and carries an `id`, so prose that merely mentions `aida_call` is still ignored. | `agent/src/flow/protocol.js` |
| Two pieces of header text share the same pixels, and nothing in the box model looks wrong | A flex child that overflows **paints outside its own box** — it does not push its siblings and it is not clipped by them. So the Flow title drew straight through the state pill, 4px of it, in one state, with every width correct and no scrollbar to hint at it. `overflow: hidden` on the container is what turns "paints over the neighbour" into "clipped at its own edge". Then choose *where* it gives: `flex-wrap` breaks between the picker and the label rather than inside the label — every alternative clipped a word instead. Measured at 345px, not guessed. | `extension/sidepanel/panel.css` |
| A Flow step is rewritten and re-run until the model gives up, each attempt failing the same way | The command **hit the time limit** and was killed, which reaches the model as a non-zero exit with partial output — indistinguishable from a script that crashed part-way. So it debugs working code, and the rewrite spends the whole limit again. `killed` cannot carry this either: it is equally true for a user stop and for the output cap. Name the timeout ([D53](SUMMARIZE.md#d53)). | `agent/src/shell/jobs.js` |
| A Flow run polls a dead tab forever, and the log says nothing at all | `chrome.scripting.executeScript` resolves with **one entry per frame it injected into**, so an empty array means it reached none — discarded tab, crashed renderer, error page. Read as `result?.result` that arrives as `undefined`, and spreading it into the poll response produces a well-formed answer meaning "nothing has happened yet". The wire log then suppresses it as an unchanged poll, so the *most* broken state is the *quietest* one. No injection is now `page_unreachable` ([D52](SUMMARIZE.md#d52)). | `extension/lib/webchat.js` |
| An unattended Flow run is found stopped, paused, hours of work left undone | A single failed poll parked it. `browser_timeout` and friends were treated as "the conversation is unavailable", which is true for a tab that was closed and wrong for an MV3 worker that restarted — the keepalive alarm is floored at 30s and the reconnect backs off to 30s, so a gap longer than the 20s bridge timeout is routine. Reads are now sat through for a minute before parking; **writes are not**, because a repeated submit double-sends ([D52](SUMMARIZE.md#d52)). | `agent/src/flow/flow.js` |
| Chrome jumps in front of whatever you are working in, once per Flow call | `webchat.submit` raised the *window* whenever `focus` was set, and Flow sets it on every send. Window focus is the operating system's; the composer only needs the document's, which `composer.focus()` gives it on the active tab of any window. Raise the window only when the tab actually had to be changed. | `extension/lib/webchat.js` |
| A Flow run goes quiet after a large result and never advances again | The site **refused the message for being too long** and left it in the composer. `pageSubmit` returned `ok` on the click, so the turn counted as sent — and Flow has no turn timeout, so it polls forever. Now caught as `send_rejected` ([D51](SUMMARIZE.md#d51)). | `extension/lib/sites/index.js` |
| A mistyped part request destroys the chain being pulled | The rejection notice went out through the same delivery path as a result, and that path *set* `pendingParts` — so a two-part error message replaced the real chain. Rejections are AIDA talking, not command output, and are never parted ([D51](SUMMARIZE.md#d51)). | `agent/src/flow/flow.js` |
| Resume works or refuses depending on which tab you were looking at | `webchat.bind` reads `chrome.tabs.query({ active: true })`, so before [D48](SUMMARIZE.md#d48) a resume was gated on the foreground tab at the instant of the click rather than on the run's own binding. Pass `tabId`/`conversationId` and it steers instead of asking. | `extension/lib/webchat.js` |
| Flow refuses a tab that is plainly showing a ChatGPT conversation | The conversation is inside a **project or custom GPT**, so the URL is `/g/g-p-<project>-<slug>/c/<uuid>` and a pattern anchored on `/c/` right after the host matches nothing. Same id, one extra segment ([D47](SUMMARIZE.md#d47)). | `extension/lib/sites/index.js` |
| A checkbox and its own label sit at opposite ends of a row | The base stylesheet's `input { width: 100% }` applies to checkboxes too: the glyph still draws at 13px but its **box is the full column**, so the text beside it starts 250px away. Nothing in the flex rules is wrong and nothing looks stretched, which is why it reads as a gap problem. Reset `width: auto` on the box ([D46](SUMMARIZE.md#d46)). | `extension/sidepanel/panel.css` |
| A list inside `<details>` ignores its height and runs on past the card's border | Chrome slots everything after `<summary>` into **`::details-content`**, so your body element is that box's child and not a flex item of the `<details>` — `flex: 1` and `min-height: 0` on it do nothing, and `overflow-y: auto` never clips because the element is as tall as its content. Give `::details-content` the flex column ([D46](SUMMARIZE.md#d46)). | `extension/sidepanel/panel.css` |
| A Flow chain advances only when you press Enter in each PowerShell window | Flow awaited `awaitExit`, which resolves when the **console closes**, not when the command exits. The exit code and full output are final at `awaiting_close`; use `awaitCommandExit` ([D41](SUMMARIZE.md#d41)). | `agent/src/flow/flow.js` |
| Pause is clicked, the Flow keeps running, and a PowerShell window opens per call | `transition()` guarded only TERMINAL, so the next progress state **overwrote `PAUSED`** — and the `if (run.state === PAUSED) return` below it could then never fire. The loop also checked for a pause only at the top of its iteration, then awaited a poll for seconds, which is exactly when the click lands ([D40](SUMMARIZE.md#d40)). | `agent/src/flow/flow.js` |
| Config edit appears to do nothing | `config.json` is read at **startup only**. Restart the agent. | `agent/src/config.js` |
| A runtime routing change is accepted and then ignored | `createRelayTransport` captures `config.relay.sites` **by reference** at startup. Setting a key on that object works; **replacing** `config.relay.sites` leaves the transport holding the old one, so the change reads back correctly from config and still routes to the previous browser ([D45](SUMMARIZE.md#d45)). | `agent/src/relay/transport.js` |
| A selector matches nothing, on every page, always | `[aria-disabled="false"]` when the site **omits the attribute entirely**. `[attr="false"]` means "explicitly says false", not "not disabled" — use `:not([attr="true"])` ([D26](SUMMARIZE.md#d26)). | `extension/lib/sites/index.js` |
| A signed-out peer stalls part-way through a session | Two different shapes, both after the free quota runs out: **ChatGPT** mounts an empty reply with a thinking placeholder and *no* stop control; **Gemini** mounts an empty reply and leaves its stop control stuck *on* — so one reads as "produced no text" and the other as "still generating". [D24](SUMMARIZE.md#d24) names both. Quota resets in about an hour. | — |
| A resumed chat accepts text but silently ignores every submit | Observed on a signed-out Gemini conversation after a few turns: composer types fine, send button present and enabled, real *and* synthetic clicks and Enter all do nothing. A fresh chat works immediately. Not an event-trust problem — a dead session. | — |
| The prompt appears in the composer two or three times over, and is never sent | `execCommand('insertText')` emits its **own** `input` event; dispatching a synthetic one as well makes editors that honour both insert twice, and the selection-replace does not clear the model, so turns accumulate ([D28](SUMMARIZE.md#d28)). | `extension/lib/sites/index.js` |
| Send is clicked, reports success, and nothing is sent | The click landed **before the editor's model caught up** with the DOM. Sites whose send button only appears once there is text hide this by accident; Kimi's is always mounted, so the poll fired instantly ([D28](SUMMARIZE.md#d28)). | `extension/lib/sites/index.js` |
| A new adapter probes READY, then every turn times out | The site may not call it "Send" - **Grok and Perplexity both use "Submit"**, so `button[aria-label*="Send" i]` matches nothing while the composer is still found ([D29](SUMMARIZE.md#d29)). | `extension/lib/sites/index.js` |
| One Flow call works, the next fails `tab_closed`, the one after works again | **Two browsers answered to the same bridge instance id.** The automation profile's stored name was the legacy `main`, which `RENAMED_INSTANCES` aliases to `19222c` — the same id the everyday Chrome uses. Both connect, each replaces the other about once a second, and wire calls round-robin between them: `tab_closed` is the *other* browser being asked about a tab id that only exists in the first, and `not_chatgpt_tab` is its active tab not being the conversation. Tell-tale in the log: `bridge_attached`/`bridge_detached` alternating with `clients: 1` on **both** lines. Six identical binds a second apart returned tab, error, tab, error. | `extension/lib/storage.js` |
| A result that plainly landed is reported `send_rejected`, and the conversation gets it twice | The post-click confirmation window was **3 seconds**, and every loop in `pageSubmit` is timer-driven. In a backgrounded tab Chrome clamps `setTimeout` to about **one tick a second**, so 3s bought three polls, not thirty — and Gemini's transcript does not change until 6,780ms. `send_rejected` then makes Flow re-split and resend. Sizing any of these budgets means counting *ticks*, not milliseconds. Now 15s ([D60](SUMMARIZE.md#d60)). | `extension/lib/sites/index.js` |
| A large Flow result costs dozens of messages, and the conversation is unusable | **Self-inflicted.** Parting happened pre-emptively at `flowResultMaxChars` (8,000) whether or not the site would have taken the whole thing — 33 parts for a 256KB output. The 8,000 was a guess at someone else's limit and was wrong by more than an order of magnitude: ChatGPT accepted **205,992 characters** in one message, Gemini 30,597. Offer it whole and let the site answer ([D60](SUMMARIZE.md#d60)). | `agent/src/flow/flow.js` |
| Gemini emits an `aida_call` and AIDA sees no call at all | Its rendered code block **replaces the language tag with a label** — ```aida_call arrives through `innerText` as `Code snippet`, ```json as `JSON`. The marker is simply not in the text, so it reads as a reply containing no call: silence on both sides. Not truncation — the payload is complete ([D59](SUMMARIZE.md#d59)). | `agent/src/flow/protocol.js` |
| A Gemini command runs but does the wrong thing, and the JSON looked fine | Gemini **markdown-processes plain prose**, and that rewrites the command. Observed live: `Write-Output "…$(PSVersionTable.PSVersion)∣Date:(Get-Date)"` — the pipe had become U+2223 DIVIDES. Worse than a parse failure, because it still runs. The marker must be prose (nothing to mangle) and the payload must be in a block (verbatim) — neither form alone is safe on that site ([D59](SUMMARIZE.md#d59)). | `agent/src/flow/protocol.js` |
| A site that can obviously attach a file reports `attach_unsupported` | The `attach` block was declared as a **sibling of `selectors`**, but every page function is handed `site.selectors` — so `pageAttach` never saw it. Sixteen milliseconds into the first live call. Unit tests do not catch a structural mistake in the object they also read. | `extension/lib/sites/index.js` |
| A message says the output is attached, and no file is there | The file tile appears **195ms** after the input is set, while the upload is still in flight; the send control stays disabled until **4,504ms**. Keying readiness on the tile alone fires the send into a disabled button. Require the tile naming *this* file **and** send enabled again ([D60](SUMMARIZE.md#d60)). | `extension/lib/sites/index.js` |
| Every `aida_call` from DeepSeek arrives cut off a few characters in | **DeepSeek truncates rendered code blocks in the DOM.** Not the model, not a length limit, not the streaming: proven with an A/B inside one message — the same JSON in a ```json fence rendered as `{"id":"probe-1","command":"Get` (30 chars) while the plain-prose copy beside it arrived whole. The entire `.md-code-block` including its Copy/Download banner was 46 characters, so nothing recovers the rest. The model reasoned about it in its own prose ("my last call was very short") and kept trying. Ask that site for the call **unfenced** — `parseAidaCall`'s rendered branch already accepts it, and it lands complete. | `agent/src/flow/protocol.js` |
| A DeepSeek turn settles half-way through the reply | The site has **no busy affordance whatsoever**. Sampled through a full generation: no stop control, no `aria-busy`, send never disabled, and `.ds-loading` present only for ~400ms *before the first token*. So `generating` is permanently false and a turn settles on silence alone. The trap is the fix: wiring `.ds-loading` up as `generating` sets `candidateEverGenerating` and **shortens** the required quiet from `quietMs * 3` to `quietMs` for the rest of the stream — the obvious use of the discovery makes settling strictly worse. Measured mid-stream pauses of ~600ms against a 3,600ms window. | `extension/lib/sites/index.js` |
| A relay turn times out with "raise turnTimeoutMs for long answers" | The stall keeps the stop control mounted, so `generating` stays true and that branch wins over the accurate one below it. A page that has produced **zero** characters is stalled, not slow — check `!seen.chars` first, and fail at 90s ([D84](SUMMARIZE.md#d84)). | `agent/src/relay/relay.js` |
| A relay run dies on `busy` seconds after starting | A peer that left its stop control mounted reports `stillWriting` forever, so every submit is refused pre-flight. Flow reloads once and retries ([D66](SUMMARIZE.md#d66)); Relay now does too. | `agent/src/relay/relay.js` |
| A relayed answer looks truncated mid-thought | The site may have **no busy affordance at all** (DeepSeek has none - confirmed by sampling), so "not generating" is vacuously true and a mid-stream pause can settle as a finished answer. Turns that never see `generating` now hold longer ([D33](SUMMARIZE.md#d33)). | `agent/src/relay/relay.js` |
| A site probes READY and still never answers | READY means **the composer was found**, nothing more. The usual cause is the account: signed out or over quota. The Models tab groups sites by whether they need one ([D30](SUMMARIZE.md#d30)) because the probe cannot see it. | - |
| ~~A permission grant silently does nothing~~ | Was: `chrome.permissions.request` raises a **native bubble CDP cannot click**, and a dismissed bubble resolves `false` rather than throwing ([D31](SUMMARIZE.md#d31)). **Removed by [D49](SUMMARIZE.md#d49)** — the sites are install-granted and nothing calls `request` any more. Kept because it is why: a bubble no script can reach is the reason the grant step had to go rather than be automated. | — |
| Access is refused for a site the manifest requires | Chrome's per-extension **Site access** control can withhold a required host, and the extension **cannot request it back** — `permissions.request` only works on optional permissions. The panel shows `withheld`; the fix is in `chrome://extensions`, not in AIDA. | `extension/lib/webchat.js` |
| Every reconnect logs `pair_rejected` | An unpaired extension auto-attempts `/pair` on each bridge retry. A missing code returns `code_required` **without a warning** for exactly this reason; if you see the warnings, something is sending a *wrong* code rather than none. | `agent/src/routes/pair.js` |
| `grant-site.mjs` says granted, the probe says `permission_not_granted` | The helper used to map site ids to origins with a ternary chain that **fell through to DeepSeek's origin** for any unknown id, so a new site verified a different site's permission. Now reads `SITES[id].permission`. | `cdp/grant-site.mjs` |
| Turn counter climbs with an **empty transcript** after using Stop then Resume | `stop()` parked the run in `PAUSED` while the turn was still polling, so `resume()` started a **second loop** over the same run; each cycle added another ([D20](SUMMARIZE.md#d20)). | `agent/src/relay/relay.js` |
| After a pause/resume the peers are answering the **opening goal** again | The next prompt lived in a `loop()` local that reinitialised on restart ([D21](SUMMARIZE.md#d21)). Never errors — both peers just answer the older question. | `agent/src/relay/relay.js` |
| `turn_timeout` on a peer that is signed out or throttled | The site **accepts the prompt, mounts a thinking placeholder, and never renders text**. ChatGPT signed out does this once the free quota is spent; the page says "You're using our basic model." | — |
| Bridge never reconnects after the agent restarts | The reconnect loop lives in the MV3 worker that died; only a `chrome.alarms` wake revives it | `extension/background.js` |
| A provider switch "works" but `/providers` keeps reporting the old model | The adapter returned `model` as a **plain property**, snapshotted when the object was built. `setModel` changed the closure variable and nothing else. The panel shows one model while messages go to another — a getter is the fix ([D67](SUMMARIZE.md#d67)). | `agent/src/providers/openai-compat.js` |
| A hosted model is offered, then 401s on the first message | `openai-compat` constructed happily with no key, because a keyless self-hosted gateway is legitimate. Known hosted presets carry `requiresKey`, so a missing key is a **startup** error naming the variable ([D68](SUMMARIZE.md#d68)). | `agent/src/providers/openai-compat.js` |
| A tool card sits on "Running…" forever with no output | In `auto` mode no `approval_required` event is sent, so `tool_started` built the card **without registering it** in `cards`; every later `tool_output` and `tool_finished` looked up a jobId the map had never seen. Display-only, and alarming: the panel is the only place a user sees what ran. | `extension/sidepanel/panel.js` |
| Press Load, and it says "Loading…" for good | The poll that re-reads provider state was gated on `activeView === 'chat'`, written when Chat was the only place provider rows appeared. In Models the tick fired and did nothing. Model was ready in ~5s; the button never learned. | `extension/sidepanel/panel.js` |
| Selecting a model in one list deselects it in another | Radios group by `name` **document-wide**, and three provider lists were in the DOM at once. One setting, two views, disagreeing on screen ([D69](SUMMARIZE.md#d69)). | `extension/sidepanel/panel.js` |
| A row highlight covers the title and stops | A model's title, facts and controls were **siblings** appended straight into the list, so a class on the first reached only the first. They are one `.provider-block` now ([D71](SUMMARIZE.md#d71)). Watch the indent: `.meta-row`/`.weights-row` pad from their own left edge, so tinting shifts a highlighted model's text 6px right of every other. | `extension/sidepanel/panel.js` |
| A renamed tab half-renamed | Changing a label without its id and state key leaves `modelsRelayBtn` driving a tab that says "Web". Cheap now, ten confusing minutes in six months. | `extension/sidepanel/index.html` |
| A tool runs the **wrong** command, with no error anywhere | Streamed `tool_calls` arrive as fragments keyed by `index`, and `arguments` is a run of string slices. Parsing before the last slice lands does not throw — `{"command":"Get-` becomes plausible truncated JSON on the next fragment boundary. Accumulate, then parse ([D72](SUMMARIZE.md#d72)). | `agent/src/providers/openai-compat.js` |
| A line you wrapped in a popover row is still clipped to one | `.popover-item span` sets `overflow: hidden; text-overflow: ellipsis; white-space: nowrap` on every span in the row, at `0,1,1` — a class of your own at `0,1,0` loses to it silently. Override at the same weight, `.popover-item .your-class` ([D262](SUMMARIZE.md#d262)) | `extension/sidepanel/panel.css` |
| A Copy button says Blocked in an automated check | The clipboard needs user activation; a click dispatched from script (`element.click()` over CDP `Runtime.evaluate`) has none. Drive it with `Input.dispatchMouseEvent` and grant `clipboardReadWrite` to read it back ([D262](SUMMARIZE.md#d262)) | checks only |
| Closing the last tab quits the browser, side panel and all | Chrome exits when its last tab closes, so "keep one open" has to open the new tab **before** closing — afterwards there is no browser to open it in. Count what is in the strip, not what the picker lists: a new-tab page keeps the browser open though nothing can be attached from it, and DevTools and extension pages do not ([D261](SUMMARIZE.md#d261)) | `agent/src/browser/tabs.js` `close` |
| A highlight in the reply still being written vanishes, and the view moves on | Known and left as it is ([D260](SUMMARIZE.md#d260)). The streaming bubble is repainted up to eight times a second (`PAINT_MS`) and each repaint replaces the selection with the contents; once it is gone `selectingInLog()` holds nothing. Highlights in finished messages are kept. The fix, if wanted, is to hold the repaint while the reader is selecting in that bubble | `extension/sidepanel/panel.js` `paint` / `selectingInLog` |
| Chrome's own `pointermove` restarts a reader clock | Chrome sends a zero-movement `pointermove` when the page scrolls under a still pointer, to update hover. Counted as a reader, it lets the panel's own scrolling reset the grace it waits on — the `scroll` trap again. Count a move only when `movementX`/`movementY` is non-zero ([D260](SUMMARIZE.md#d260)) | `extension/sidepanel/panel.js` `isReaderMotion` |
| Back in a conversation that is waiting on you, with nothing to answer | A snapshot of a running turn lists its runs, and redrawing every run as a receipt turns a pending approval into "Ran command" with no buttons — Stop becomes the only way out. The agent re-asks only after it parks the turn (fifteen seconds with no reader), so returning sooner is exactly the case that breaks. Ask `pendingQuestion` before drawing any receipt ([D257](SUMMARIZE.md#d257)) | `extension/sidepanel/panel.js` `runTurn` snapshot |
| A finished async job writes into whatever is on screen | Module variables — `session`, `messages`, `compactions`, `conversationSummary` — belong to the conversation open *now*, not the one open when the request went out. A compaction read them when its summary came back, so leaving mid-summary wrote A's summary into B ([D256](SUMMARIZE.md#d256)). Take hold of the conversation at the start (`own = { session, messages, compactions }`) and write to that; a lock heard as a room frame needs re-asking on return, because a panel that left the room never heard it lift | `extension/sidepanel/panel.js` `compactChat` |
| A model switch reports success and nothing changes downstream | Anything cached from the provider object at construction — `model`, `supportsTools`, `contextTokens` — keeps answering for the previous model. Getters, not values. | `agent/src/providers/openai-compat.js` |
| A provider states its context window and the Chat bar still shows nothing | There are **two** places the window can live, and the panel only reads one: `usageOf` and `renderContextLimit` take the size off the **picked model's entry in `models`**, never off a provider-level `contextTokens`. A hosted provider fills both, so the seam is invisible until a provider fills only one — Antigravity did, and lost the `x / y tokens` line *and* autocompact, which needs the same number as its denominator ([D179](SUMMARIZE.md#d179)). | `agent/src/providers/antigravity.js` |
| The active tab cannot be found over CDP | `Target.getTargets` has no such field, and its `attached` is about debugger sessions — false for the tab you are looking at. Ask the page. Two traps: **visible is per window**, and **the side panel is a visible page with no `windowId`** that can hold focus while the real tab reports `hasFocus() === false` ([D74](SUMMARIZE.md#d74)). | `cdp/cdp.mjs` |
| A skill turns itself on for a model you did not expect | `auto` enables by capability rather than by name, so "absent from config" no longer means off ([D73](SUMMARIZE.md#d73)). `skills.disabled` is the refusal that wins over both routes. Check it before assuming a skill is inert. | `agent/src/skills/index.js` |
| A rebuilt provider registry orphans a resident model | `createRegistry` constructs fresh provider objects. Rebuilding all of them while a local model is loaded strands its llama context — the memory is held by an object nothing references. Rebuild one entry, and dispose the old one. | `agent/src/providers/index.js` |
| The panel says `unknown_message_type` on a button that is plainly correct | An extension **page** reloads its own code; the **service worker** keeps whatever it started with. A new `MSG` type therefore reaches a worker that predates it. The panel now translates this into "reload AIDA in chrome://extensions", and a test asserts every `MSG` type has a handler. | `extension/lib/messages.js` |
| An extension page loads and never gets `chrome.storage` | On a cold start, a page created in the same second as `Extensions.loadUnpacked` never binds the extension APIs — `readyState` is `complete`, the URL is right, and `chrome.storage.local` is simply absent forever. One created moments later is fine. Discard the page and open another; polling the same one cannot work ([D78](SUMMARIZE.md#d78)). | `cdp/set-instance.mjs` |
| A route's error reaches the panel as a bare `http_502` | The extension client turns any non-2xx into an `AgentError` built from `data.error`. A route answering `{ code }` instead of `{ error }` therefore loses its reason in transit, and the panel shows the status code. Match the house shape ([D80](SUMMARIZE.md#d80)). | `agent/src/routes/providers.js` |
| A string replacement in a script silently does not match | A batch edit that "succeeded" left one of two call sites untouched, and the panel looked right until the row it governs was clicked. Grep for the new code after a scripted edit rather than trusting the exit status. | — |
| An `unref`'d timer never fires | Nothing else was keeping the loop open. The supervisor logged "restarting" and exited instead — a message about what is about to happen, printed before it did not happen. Only `unref` a timer when something else holds the process open ([D88](SUMMARIZE.md#d88)). | `agent/src/supervisor.js` |
| The agent dies mid-generation with no error at all | Twice this session: no JS exception, nothing in `audit.log`, the port simply stops listening. Both times a local model was resident on Vulkan — once mid-chat, once summarising for Compact. **No longer unproven.** On 2026-08-18 the same death was caught with its cause in the log: `ggml_vulkan: device lost on Vulkan0` followed by `local_generation_failed ... vk::Device::getFenceStatus: ErrorDeviceLost`, mid-generation on LFM2.5. So the suspicion of three earlier occurrences is confirmed rather than inferred — it is the Vulkan device, not the agent. The CPU toggle is the lever, and it holds: the run that reproduced this finished on CPU without incident. **Survivable now:** `npm start` supervises the agent and restarts it in about a second ([D88](SUMMARIZE.md#d88)). | `agent/src/providers/local.js` |
| A route reuses another's validator and inherits a rule it does not want | `/chat/compact` shared `validateBody` with `/chat`, whose "last message must be from the user" rule exists because a turn is a question. Every finished conversation ends with the assistant, so Compact failed exactly when it was useful. Validators for "a conversation" and "a question about a conversation" are different things. | `agent/src/routes/chat.js` |
| A control that edits chat history works mid-stream | `setBusy` disables the composer and swaps Send for Stop, and knows nothing about controls added later. Clear and Compact rewrite `messages` and empty the log, so pressing either during a reply strands the streaming node and then `done` pushes an assistant turn into the history that was just cleared ([D87](SUMMARIZE.md#d87)). Anything touching history has to consult the in-flight flag. | `extension/sidepanel/panel.js` |
| Inserting a statement between `if` and `else if` | A scripted edit dropped `syncChatBar();` between the two, and the panel died with `Unexpected token 'else'` — every button inert, submit silently doing nothing. `node -c` on the file catches it in a second; the browser does not tell you. | — |
| A vendor rejects a parameter that was valid a moment ago | Effort ladders are per model — six rungs on Luna, three on Gemini — so a setting survives a model switch and becomes invalid. Validate the stored value against the *selected* model and omit it rather than sending it ([D77](SUMMARIZE.md#d77)). | `agent/src/providers/openai-compat.js` |
| A reply is truncated at a sixteenth of the model's limit | `max_tokens` defaulted to a flat 4,096 while Agnes publishes 65,500. A model's own cap is used when it publishes one. | `agent/src/providers/openai-compat.js` |
| A Python one-liner silently corrupts a Windows path | `'C:\Development\aida-chrome'` in a non-raw string turns `\a` into a bell character — the path still *looks* right in a terminal, because the bell is invisible. Hit while editing SKILL.md. Use raw strings, and grep the result for control characters. | — |
| A preview of the prompt disagrees with the prompt | Skill selection depends on provider capability and config, both agent-side. Any second composition in the panel drifts. `/chat/preview` runs the same `composeSystem` and `toolsFor` the real turn runs ([D76](SUMMARIZE.md#d76)). | `agent/src/routes/chat.js` |
| `defaultProvider` is `undefined` with a perfectly valid config | It was only ever set on the **zero-config** path. A written `providers` block with no `defaultProvider` fell through to whichever provider the registry built first — dictionary order deciding the default ([D69](SUMMARIZE.md#d69)). | `agent/src/config.js` |
| Persisting one provider setting deletes the others | The zero-config path *invents* the whole provider set, so writing a single entry ends it. Hit once with device (local models), and again when the API presets joined the invented set. Any new persister must materialise the full default set first. | `agent/src/config.js` |
| A reasoning model on the OpenAI dialect returns nothing | Its thinking arrives in `reasoning_content` (Agnes) or `reasoning`, beside `content`. Read only `delta.content` and a model that thinks first looks like one that stalled — the same shape as the local Qwen adapter's empty replies. | `agent/src/providers/openai-compat.js` |
| `chrome.runtime.reload()` **uninstalls** the extension | For an unpacked extension loaded over CDP rather than from the profile, the reload leaves it `DISABLED` and the side panel closes. Recover with `cdp/load-extension.mjs`. The panel no longer needs a human to come back: `cdp.mjs eval` passes `userGesture: true`, so `chrome.sidePanel.open({ windowId })` from the options page reopens it ([D95](SUMMARIZE.md#d95)). | `cdp/load-extension.mjs` |
| A reasoning model "returns nothing" | `max_tokens` on the OpenAI dialect bounds **reasoning tokens as well as content**, so a small budget under a high effort is spent thinking and the reply arrives with `content` empty. Compaction asked for 1,024 tokens against Luna's standing `max` and reported "the model returned nothing" — true about the wire, useless about the cause. Ask for the least reasoning the model offers on any turn that is compression rather than thought ([D105](SUMMARIZE.md#d105)). | `agent/src/routes/chat.js` |
| An element's size is read before it has one (three times now — the newest is the prompt rail painting every dot dark against a zero-height scroller) | A panel that starts `hidden` is laid out **twice** — at zero, then for real — and a side panel reports `window.innerHeight` as **0** until it has been laid out at all. Both were mistaken for facts: the 0 → 38px jump was recorded as a user resize and switched the composer's auto-grow off, and clamping a stored height against `0.6 × 0` set the composer to zero pixels. Treat a zero measurement as "not yet", never as a value ([D104](SUMMARIZE.md#d104)). | `extension/sidepanel/panel.js` |
| A test edits the developer's real `config.json` | Every persister in `config.js` defaults to `configPath()` — the repository's own file — so a route that persists without being told where writes it, from a test, mid-session. Measured: the policy tests set `shellMode` to `off` in a working checkout. `loadConfig` now records `config.configFile` and routes pass it ([D101](SUMMARIZE.md#d101)). | `agent/src/config.js` |
| "Read the tab in front" reads AIDA's own side panel | The side panel is a **`page` target like any other**, and it is the target holding focus at the instant its own button is clicked. So a focus-based "active tab" resolves to the panel, and its UI text lands in the composer looking like page content. Extension, DevTools and `chrome://` targets are excluded from the tab list entirely ([D99](SUMMARIZE.md#d99)). | `agent/src/browser/tabs.js` |
| Attaching four tabs returns two, with no error | `getMultiPageContext` wrapped each read in `catch {}` — "skipped if tab cannot be scripted" — and injecting needs a host permission for that tab's URL, which AIDA has for eight sites. A partial result that looks complete is worse than a failure. Deleted; the agent reads over CDP and names each failure. | `extension/lib/page.js` |
| A new request field is ignored, and every layer looks correct | The worker destructures each message **by name**, so a field the panel adds and the handler does not list is dropped in transit — no error, and the agent answers a valid request that is merely missing something. Four hops (panel → worker → client → agent) and three fail silently by omission. Measured: `sessionId` reached the worker and stopped, so Overview kept showing a skill that had just been unticked ([D97](SUMMARIZE.md#d97)). | `extension/background.js` |
| A panel change appears to do nothing, and the panel's own code is current | The **service worker is still running yesterday's code**. Reloading the page reloads the page; the worker keeps its own copy, so a new `MSG.*` comes back as `unknown_message_type` and the feature looks unimplemented. Reload the extension (`node cdp/load-extension.mjs`) whenever a change spans `panel.js` and `background.js`. | `extension/background.js` |
| An absolutely-positioned tooltip is clipped by an ancestor it does not look related to | A balloon is drawn as `::after`, so its containing block is the nearest **positioned** ancestor — and any `overflow` on that ancestor, or between it and the tooltip, cuts the bubble down to the ancestor's box. A rail 18px wide with `overflow-y: auto` clipped its own tooltips to 18px, and one non-visible axis promotes the other, so it clipped them sideways too. Fit the content instead, and where you cannot, fall back to a native `title`, which the browser draws outside the page ([D107](SUMMARIZE.md#d107)). | `extension/sidepanel/panel.css` |
| A guard compares two values that are both `undefined` | `loadSessions` opened a conversation only `if (wanted !== session?.id)`. On a fresh profile both are undefined, so the one case that most needed a session opened was the case that opened none — the picker listed every conversation and the name box sat empty and disabled. Decide the target first, then compare *that* ([D110](SUMMARIZE.md#d110)). | `extension/sidepanel/panel.js` |
| A `<select>` re-fires `focus` after `change`, and keeps it afterwards | Chrome's native popup takes focus while open and hands it back when it closes, so a listener that expands the control on `focus` re-expands it immediately after a choice is made — key the expansion to the keys that *open* the list instead. And the `select` still holds focus after that, so a control revealed beside it is visible but dead until something moves focus there deliberately ([D110](SUMMARIZE.md#d110), [D117](SUMMARIZE.md#d117)). The picker now blurs itself on a choice and focuses nothing ([D255](SUMMARIZE.md#d255)) — handing focus to a control that can be disabled is a hand-off that silently does not happen. | `extension/sidepanel/panel.js` |
| A guard against clobbering a focused input turns on you once something else focuses it | `renderSessionPicker` refuses to overwrite the name box while it has focus, so a poll cannot move the caret mid-word. Once a session switch *left* focus there, the next switch hit that guard and kept the previous conversation's name in the box — different conversation open, next blur ready to save the wrong name onto it. A guard about protecting work in progress has to be scoped to the thing being worked on ([D119](SUMMARIZE.md#d119)). | `extension/sidepanel/panel.js` |
| Rebuilding an object field by field silently drops the field you just added | `openSession` mapped stored messages to `{ role, content }`, so the `model` written on every reply was thrown away on the way back in — the store had it, the transcript did not, and nothing anywhere errored ([D119](SUMMARIZE.md#d119)). | `extension/sidepanel/panel.js` |
| Focusing an input before its value is refreshed strands the old value | `renderSessionPicker` refuses to overwrite the name box while it has focus, so that a poll cannot move the caret mid-word. Focus it *before* the load that repaints it and the guard works against you: the previous conversation's name sits in the box with a different one open, and the next blur saves it onto the new session ([D117](SUMMARIZE.md#d117)). No longer reachable from the picker — a choice focuses nothing since [D255](SUMMARIZE.md#d255) — but the rule stands for anything else that focuses the box. | `extension/sidepanel/panel.js` |
| A generated CSS path stops matching a page that re-renders | `div > div:nth-child(3) > span` is a guess about the DOM's shape, and the pages worth pointing at are the ones that change shape. Write a mark instead — `data-aida-selector="N"` on the element — so the selector is true by construction and cannot match two things ([D112](SUMMARIZE.md#d112)). | `agent/src/browser/tabs.js` |
| A script injected as a string grows an escaping layer | The picker travels through `Runtime.evaluate` as JSON, so a backslash in it is one layer away from a syntax error *inside somebody else's page*, where nothing in this repository will report it. The script is written with no backslashes at all and a test asserts their absence. | `agent/src/browser/tabs.js` |
| An overlay is per document, and events do not cross a frame boundary | The picker put its listeners on `window` in the top frame, so the pointer over an iframe reached nothing and the click went to the frame's own page — and `elementFromPoint` could not have helped, since it stops at the boundary and returns the `<iframe>` element. Inject into every frame instead, each with its own overlay in the document that will receive the events: `position: fixed` and `getBoundingClientRect` are frame-local, so nothing has to translate coordinates ([D203](SUMMARIZE.md#d203)). | `agent/src/browser/tabs.js` |
| A frame that declines the picker must never answer | `firstAnswer` resolves on the first answer of *any* kind, so a frame that replied "not me" — a 1×1 tracking iframe, of which an ad-heavy page has a dozen — would end the pick before the user had moved the mouse. Which frames are worth an overlay is decided outside the page, from their measured size, so the ones that are not are never injected into ([D203](SUMMARIZE.md#d203)). | `agent/src/browser/tabs.js` |
| A mark minted per document is not unique per page | `mark()` took the highest `data-aida-selector` in *this* document plus one, and a cross-origin frame cannot read the top document's marks — so two frames both minted `3` and one selector named two elements. The agent is the only party that can see every frame, so it scans them all and hands each the same floor ([D203](SUMMARIZE.md#d203)). | `agent/src/browser/tabs.js` |
| A selector that names no frame reads as a selector that is gone | `querySelector` in the top frame returns `null` for a mark inside an iframe, which is indistinguishable from the element having been rebuilt — and the skill's answer to a null mark is to find the element by its clues and re-stamp it, in the wrong document. The frame travels with the mark, and `CDP eval --frame` refuses with the frame listing rather than falling back to the top frame ([D203](SUMMARIZE.md#d203)). | `extension/sidepanel/panel.js`, `cdp/cdp.mjs` |
| `undefined` is not the same miss as `null` | `CDP eval` retries in the page's frames when the top frame answers `null` or throws, which is what lets a caller reach a nested frame without knowing it is there. `undefined` must **not** join them: it is what a completed statement evaluates to, so `el.click()` would be run again in every frame. The two arrive with the same `value` over the wire and are told apart only by `subtype` — the one place where reading the value is wrong in a way nothing reports ([D204](SUMMARIZE.md#d204)). | `cdp/cdp.mjs` |
| Cross-origin and cross-site are different questions | A site is scheme plus registrable domain, and a **port is no part of one** — so `127.0.0.1:8901` and `127.0.0.1:8902` share a renderer and appear in the page's own frame tree, while `localhost` and `127.0.0.1` do not and the second gets its own target. A test page built from two ports proves only half of this; the other half needs two names ([D203](SUMMARIZE.md#d203)). | `cdp/cdp.mjs` |
| A backtick inside an injected script ends the script | The picker is one template literal, so a backtick anywhere in it — including in a comment about a selector — closes the string and the rest of the file is parsed as JavaScript. The same trap as the backslash rule one row up, and it cost a `SyntaxError` pointing at a line that was fine. | `agent/src/browser/tabs.js` |
| A skill silently stops reaching the model | `composeSkills` skips a skill **whole** when it does not fit the 6,000-character budget — no truncation, one `log.warn` — so an edit that pushes a skill over the line removes a capability with no visible symptom. Measured: two paragraphs took `browser-control` from 5,501 to 6,763 characters and it vanished, surfacing three files away as an empty system prompt. Overview now names dropped skills, and a test asserts each shipped skill fits alone ([D116](SUMMARIZE.md#d116)). | `agent/src/skills/index.js` |
| A preview reports what was *chosen* rather than what was sent | Same root as above, one layer up: `used` came from the chosen list, so Overview named two skills in a prompt that could only hold one. Anything describing a request has to be derived from the request that was built, never from the inputs to building it. | `agent/src/routes/chat.js` |
| An absolutely positioned tooltip is clipped by an ancestor it does not look related to | A balloon is drawn as `::after`, so its containing block is the nearest **positioned** ancestor — and any `overflow` between it and that ancestor cuts the bubble to that box. A rail 18px wide with `overflow-y: auto` clipped its own tooltips, sideways too, since one non-visible axis promotes the other. The fix that lasted was to stop positioning the rail at all: as a plain flex sibling the containing block is the viewport and nothing can clip it ([D113](SUMMARIZE.md#d113)). | `extension/sidepanel/panel.css` |
| A smooth scroll passes through states that trigger your own handlers | Clicking a rail dot scrolls smoothly from wherever the view was — including an end of the transcript, where the "snap the marker to this end" rule immediately took the selection back off the dot just pressed. Pin the state across a programmatic scroll and release it on `scrollend`, with a timer for the case where nothing scrolls and `scrollend` never fires ([D113](SUMMARIZE.md#d113)). | `extension/sidepanel/panel.js` |
| Renaming a browser has no effect | The name is sent when the stream *opens*, and `startBridge()` no-ops while one is running | `extension/lib/bridge.js` |
| A launcher dies reporting a message its own helper prints on success | `$ErrorActionPreference = 'Stop'` plus `2>&1` on a native command. Windows PowerShell 5.1 hands redirected stderr over as an `ErrorRecord`, and `Stop` makes it **terminating** — so the script dies on the line whatever the process exited with, and every considered error path written *below* the call is unreachable. `load-extension.mjs` writes its `chrome.runtime.reload()` fallback note to stderr and then exits 0 ([D142](SUMMARIZE.md#d142)). | `cdp/start-aida.ps1` |
| A helper waits 30s for `chrome.storage` on a page that plainly loaded | It is not AIDA's page. `Target.getTargets` returns extension workers in no useful order, and a seeded profile carries several — browser B had five, React DevTools first. The failure then blames a "Keep/Remove" review prompt, which is a real cause of a real symptom and not this one. Ask each worker `chrome.runtime.getManifest().name` ([D143](SUMMARIZE.md#d143)). | `cdp/set-instance.mjs` |
| A fault appears on the second browser only, and nothing about the second browser differs | Look in the *profile*, not the configuration. `isolated-19222c` holds one component extension; `isolated-19223c` was seeded from a real profile and holds five. Anything that enumerates extensions, tabs or targets is reading a different world in each ([D143](SUMMARIZE.md#d143)). | `cdp/profiles/` |
| A Chat tab has an empty picker and a disabled name box, and New seems dead | `loadSessions()` is the only thing that makes a fresh profile's first conversation, and it returns early on any failure — so one bad call at boot leaves `session = null` permanently. It also never cleared the notice on a later success, so the error outlived its cause and was read live above a picker that was by then working ([D144](SUMMARIZE.md#d144)). | `extension/sidepanel/panel.js` |
| `not_found` for a route that is plainly mounted in the source you are reading | A 404 is the agent saying the *caller* and *this build* disagree about the surface, and the usual reason is a stale agent still listening on 8787 — step 1 leaves an existing one alone, and `/health` reports a hardcoded version, so neither side can tell. It logged nothing at all, so the agent window had no trace either; now `route_not_found` with method and path ([D144](SUMMARIZE.md#d144)). | `agent/src/middleware/errors.js` |
| Eight tests fail on a fresh clone, each naming a feature that works | Line endings. Git for Windows defaults to `core.autocrlf=true`, the repo stores LF, and a source-string assertion written with `\n` cannot match a `\r\n` checkout. Nothing errors and nothing points at the checkout — the failures name `panel.js` features instead ([D145](SUMMARIZE.md#d145)). | `.gitattributes` |
| A long agentic turn stops on its own, with no error and at no particular round | Two silences that look the same. Either the model reported a `stopReason` nothing read — a reply cut off by the output cap parses to no tool call, so the loop ends looking like a decision — or the MV3 worker was collected mid-run and took its port and its fetch with it. A pending `fetch` is **not** activity, and while a tool runs there is no other traffic for up to the 300s command timeout ([D146](SUMMARIZE.md#d146)). | `agent/src/routes/chat.js` |
| An SSE keepalive is parsed correctly and keeps nothing alive | It has to *reach* an extension API to do anything. The chat parser dropped the `: keepalive` comment one line before it could help — `if (!line.startsWith('data:')) continue;` — so the one thing moving during a tool round moved nowhere. Forwarding it over the port is the keepalive, because the post is an API call ([D146](SUMMARIZE.md#d146)). | `extension/lib/agent-client.js` |
| A dropped connection is indistinguishable from a finished reply | `port.onDisconnect` ran `finish()`, which stops the cursor and clears the busy state — which is exactly what completion looks like. A clean end arrives as `closed` first and nulls the port, so a port still set at disconnect is the discriminator ([D146](SUMMARIZE.md#d146)). | `extension/sidepanel/panel.js` |
| `conversation too large` on a short conversation | `contentChars` counts decoded image **bytes**, and pictures share the budget with the words — one full-page screenshot filled the old 400,000 on its own. The message named the conversation, so the fix looked like deleting history that was never the cause ([D147](SUMMARIZE.md#d147)). | `agent/src/routes/chat.js` |
| Two constants that must agree, and nothing making them | `MAX_MESSAGES` was declared in the chat route *and* the session store. `contentProblem` is shared between those exact two routes so they cannot disagree about what a message is; the count was left duplicated, and a transcript one accepts and the other rejects is a conversation you can hold and never send ([D147](SUMMARIZE.md#d147)). | `agent/src/routes/chat.js` |
| Shell output arrives as `[31;1m` gibberish in Chat but renders fine in Flow | PowerShell 7 writes SGR into a pipe whatever is reading. `renderAnsi`, the CSS variables and the xterm-256 ramp were all already there and called from exactly one place — Chat never called them. Buffer before rendering: a pipe splits wherever it likes and half an escape sequence is unparseable alone ([D150](SUMMARIZE.md#d150)). | `extension/sidepanel/panel.js` |
| Page, Tabs, Selector and Screenshot read a browser you are not looking at | They reached the agent with **no port**, so `portFor()` fell back to `config.relay?.port \|\| 19222` — every panel drove browser A, including the one running inside browser B. Nothing errors, because reading *a* browser succeeds; it is simply the wrong one, and only a tab that exists in one of them tells you ([D153](SUMMARIZE.md#d153)). | `extension/lib/agent-client.js` |
| A second browser attaches under the first one's name | The launcher never passed `-Instance`, so the extension's built-in `19222c` default applied to both and the second had to be renamed by hand on the Setup page. It is derived from the CDP port now, and failing to set it is fatal — the name routes relay turns *and* the port stored beside it decides which Chrome the Chat tab reads ([D152](SUMMARIZE.md#d152)). | `cdp/start-aida.ps1` |
| A probe walks the extension workers and gets the wrong one | The same trap as [D143](SUMMARIZE.md#d143), met again while *testing* the fix for it: any ad-hoc script that takes the first `chrome-extension://` service worker reads React DevTools in a seeded profile. Ask for `chrome.runtime.getManifest().name`. | `cdp/` |
| A turn dies with `ENAMETOOLONG`, a filesystem error, having touched no file | It is `spawn`, not a path: Windows caps a process command line at 32,767 characters and the command was travelling as an argv entry — 32,439 characters through, 32,440 refused, and 1,019 with a visible console. Harmless while a reply could be 4,096 tokens; [D154](SUMMARIZE.md#d154) raised that to 128,000 and one here-string reaches it. The command is materialized to a `.ps1` now, as Flow's always was ([D156](SUMMARIZE.md#d156)). | `agent/src/tools/shell-tool.js` |
| A spawn failure the runner plainly handles takes down the caller instead | It handles the *asynchronous* half. libuv refuses an impossible command line before any process exists, so Node **throws** and `child.on('error')` never fires. The throw left `start`, left `decide` before `job.resolveDecision?.()`, and reached the route: 500 on the approval, and a chat turn waiting forever on a promise nothing would resolve ([D156](SUMMARIZE.md#d156)). | `agent/src/shell/jobs.js` |
| `chrome.runtime.sendMessage` from the service worker reaches nothing | A worker cannot deliver a message to its own listener — the send resolves with "Receiving end does not exist" even though the listener is plainly registered. Drive it from an extension *page*, which is what `set-instance.mjs` already does and says why. | `extension/background.js` |

**The meta-lesson, worth keeping:** every one of these was invisible to unit tests and most were invisible to the CDP path. **CDP working is not evidence the extension leg works** — `Runtime.evaluate` runs in the main world, in an active tab, with no permission model. The extension has none of those three advantages. Verify the leg you ship ([D14](SUMMARIZE.md#d14)).

---

## 17. Chat workspace — sessions, panels, and CDP context

Requested 2026-08-17. The Chat tab was built as one column: model picker,
instruction, transcript, composer. It has since grown a preview, a context
line, Clear and Compact, and two attachment buttons, all stacked above the
messages. This restructures it around a **session**, with the settings that
belong to a session moved off the transcript and into their own panels.

### 17.1 Shape

```
[ name            ] [▾] [New] [Delete]     <- the session: named, then picked
Model ▾                          [Apply]
[ Conversation | Instruction | Skill | Tools | Memory | Overview ]
```

The name is editable and the picker is the arrow alone until it is used, at
which point it takes the row ([D103](SUMMARIZE.md#d103)).

| Panel | Holds | Notes |
| --- | --- | --- |
| Conversation | The transcript and the composer | The only panel you type into. Page and Tabs attach an id and a URL, not page text ([D102](SUMMARIZE.md#d102)) |
| Instruction | The editable instruction, and nothing else | Was the top half of `chat-instructions` |
| Skill | Every loaded skill, selectable | PowerShell defaults to auto-approve |
| Tools | Every tool the provider could be offered, selectable | A selection can only ever narrow what the policy already allows |
| Memory | Long-term and short-term, both editable | See §17.6 |
| Overview | The whole composed body that would be sent | Was `sent-body`; a preview of a turn before it is sent |

**Why a session at all.** Three things already want one: the working directory
a script runs in, the memory that survives a Clear, and the answer to "which
conversation am I in". Sessions live agent-side, because the agent is what
creates the directory and holds the memory, and the panel is a view of them.

### 17.2 Working directory

Named per conversation rather than per run, so a chain of commands can leave
files for the next one:

- Chat: `aida-temp-script/conversation-<session-id>`
- Flow: `aida-temp-script/flow-<vendor>-<chat-id>`

Stated in the instruction the model receives, so it knows where to write.

Each command's own `.ps1` lands here too, flat, beside the files it acts on
([D156](SUMMARIZE.md#d156)) — so a listing of the working directory shows the
scripts as well as the work, which is the honest picture. Nothing prunes them:
deleting a conversation removes its `.json` and leaves the directory, because
what is in it is mostly not scripts.

Named on the local clock, after the round it ran in and what the model said it
was for ([D157](SUMMARIZE.md#d157)):

```
20260821-054836-r01-run-first-requested-command-retrieve-current-ef53b045.ps1
<yyyymmdd-hhmmss> - r<round> - <purpose, six words> - <job id, 8>
```

Flow keeps its own stem — the model's call id, which is meaningful there — and
takes the same clock.

### 17.3 Page and Tabs come from CDP

Today both read `chrome.tabs` through the extension's manifest permissions.
They move to CDP, asked of the agent:

- **Page** — the tab currently being viewed, its id shown
- **Tabs** — a picker over open tabs, each id shown

The id is the answer to "which of these three ChatGPT tabs did it read?", which
the current wording cannot express.

**Which browser** was the other half of that question, and went unasked for
longer. Every one of these — Page, Tabs, Selector, Screenshot — reached the
agent with no port, so they all read browser 19222 including the panel running
inside 19223. "The page" meant somebody else's page. The launcher now writes
this browser's own CDP port into extension storage and the client fills it in
for every browser call ([D153](SUMMARIZE.md#d153)).

### 17.4 Errors are dismissible

Every error the panel shows gets a dismiss control. An error that cannot be
cleared becomes furniture, and furniture is not read.

### 17.5 Order of work

1. ✅ Models tab: key chip is the control, empty key slots, no sideways scroll
   ([D90](SUMMARIZE.md#d90), [D91](SUMMARIZE.md#d91), [D92](SUMMARIZE.md#d92))
2. ✅ Dismissible errors ([D93](SUMMARIZE.md#d93))
3. ✅ Sessions: agent-side store, id, the picker ([D94](SUMMARIZE.md#d94))
4. ✅ The six panels ([D96](SUMMARIZE.md#d96), [D97](SUMMARIZE.md#d97))
5. ✅ Working directory in both prompts ([D98](SUMMARIZE.md#d98))
6. ✅ Page and Tabs over CDP ([D99](SUMMARIZE.md#d99))

### 17.6 Memory — settled 2026-08-17

Asked rather than assumed, because every part of it was a fork:

| | Decision |
| --- | --- |
| **Long-term** | One store, shared by every chat |
| **Short-term** | This session only |
| **Shape** | Two textboxes to begin with, both editable, refined once it is in use |
| **Written by** | AIDA, corrected by hand — not authored by hand, and not by the model through a tool |
| **Scope control** | The one shared store, with a **per-session toggle** so a throwaway session can start clean without deleting anything |
| **Sent as** | Both, in the system prompt, visible in Overview with the rest of the body |

Two consequences worth stating before building it. Memory in the system prompt
is memory in every request, so it needs a **stated cap** — a store that
silently eats a 32k local window is worse than no memory. And because AIDA
writes it, the panel has to make what was written obvious enough to correct;
an edit box nobody opens is a store nobody checks.

### 17.7 Long turns — settled 2026-08-20

A turn that runs for an hour meets a different set of limits from one that runs
for a minute, and the audit that found them is the same shape as §14.6's for
Flow. Recorded together, because fixing any one alone leaves the goal unmet.

| # | What ended a long turn early | State |
| --- | --- | --- |
| 1 | The MV3 worker was collected mid-run. A pending `fetch` is not activity, and a tool round has no other traffic for up to the 300s command timeout — so the port went, the fetch aborted, and both ends read the other as finished. The 15s SSE keepalive already existed and was discarded by the parser; it is now forwarded, and the forwarding *is* the keepalive ([D146](SUMMARIZE.md#d146)) | **Done** |
| 2 | The machine slept. A turn still going after 15s now holds `chrome.power` at `system` — taken on the ping rather than at `start`, so an ordinary question never touches the power state ([D146](SUMMARIZE.md#d146)) | **Done** |
| 3 | The model reported *why* it stopped and nothing read it. A reply truncated by the output cap parses to no tool call, so the loop ended looking like a decision ([D146](SUMMARIZE.md#d146)) | **Done** |
| 4 | A dropped connection was indistinguishable from a finished reply ([D146](SUMMARIZE.md#d146)) | **Done** |
| 5 | 200 messages is an afternoon's work, and going over dropped the oldest silently. The cap is now a backstop at 2,000 and compaction at 70% is the working limit ([D147](SUMMARIZE.md#d147)) | **Done** |
| 6 | `Round 12` said work was happening and nothing about how long it had been ([D149](SUMMARIZE.md#d149)) | **Done** |
| 7 | A turn kept its evidence only at `done`, so an hour of commands ended by a dropped connection, a closed panel or Stop left nothing behind at all. Every round writes the turn now, and a turn cut before it spoke is stored for what it ran ([D157](SUMMARIZE.md#d157)) | **Done** |
| 8 | A finished turn stopped saying how much work it had been. The round count lived in the composer hint and died with the turn; it rides on the message now, beside the model name ([D157](SUMMARIZE.md#d157)) | **Done** |

**Prose a model writes before a tool call is no longer dropped.** `continueTurn()`
starts a fresh bubble each round and resets the accumulator, so only the final
segment used to reach `messages` — which is also what was sent back on the next
turn. Writing the record every round forced the issue: each round would
otherwise overwrite the last one's words with nothing. The segments are kept
and joined ([D157](SUMMARIZE.md#d157)); the wire change — a model's own prose
coming back to it — is what made this a decision rather than a tidy-up.

**Still open, and the real ceiling for an hour-scale run.** Nothing compacts
*within* a turn. `MAX_MESSAGES` and `MAX_CHARS` are checked on the incoming body
only; the tool loop then pushes an assistant turn and a results turn every round
with nothing trimming them, so a long run grows its context until the provider
refuses it. Compaction is panel-driven and fires between turns.

That makes the model's own window the limit — 1,050,000 tokens hosted,
128k–262k local — and tool results are the bulk of it, since PowerShell output
is not small.

Left undecided rather than fixed. [D87](SUMMARIZE.md#d87) settled that a
compacted conversation lives in the prompt rather than a faked turn, and
applying that *inside* an agentic loop means deciding what a model may forget
while it is still working — a design call, not a bug fix. The cheaper stopgap is
capping how much of one tool result enters the transcript, which is a different
trade: it bounds growth without touching what compaction means.

> **The stopgap is taken, 2026-08-21** ([D164](SUMMARIZE.md#d164)). Each piece
> of a turn is condensed as it streams back — reasoning when the block ends, the
> output when the process exits — so a round adds a bounded amount to the
> transcript instead of whatever the command printed. It does **not** close this
> row: what a model may forget mid-turn is still undecided, and the evidence now
> rides on every later turn until a compaction, which spends the window sooner
> in exchange for a model that does not re-run its own commands.

> **Settled 2026-09-03** ([D182](SUMMARIZE.md#d182)). *What a model may forget
> while it is still working*: the five most recent tool results, and nothing
> else. Those are the working set it is reasoning over; older results have been
> read and acted on, so what survives of them is what their output established,
> condensed by the same rule the panel uses. Mechanical rather than
> model-written — a summarising call in front of every fifth tool call would
> spend the window it is protecting and add a failure path inside a live turn.
>
> Two constraints fixed the shape, both measured: a model turn is replayed byte
> for byte (a stripped `thoughtSignature` is a **400**, [D181](SUMMARIZE.md#d181)),
> and a result is paired to its call by id. So no entry is ever dropped or
> reordered and no assistant turn is rewritten — only the text inside an
> aged-out result changes. Covered for anthropic and antigravity through the
> route's loop and for `openai-compat` in its own; **local is out of reach**,
> because node-llama-cpp owns the history inside one `prompt()` call against a
> persistent, already-tokenised sequence. The live 20-call run is the leg still
> open, and is listed in §0.2.

### 17.8 A session's history, and what a turn carries — settled 2026-08-21

The panel's transcript was three things at once: what is on screen, what is on
disk, and what goes on the wire. Compaction proved that by destroying all three
at once — `messages.length = 0`, saved.

| | |
| --- | --- |
| **Archive** | `session.messages`, append-only, every line with an id. Never shortened by a compaction ([D163](SUMMARIZE.md#d163)) |
| **Compact groups** | `session.compactions` — one record per compaction, naming the lines it covers and the compaction it was built on |
| **Live view** | derived: the lines no group covers, under the newest summary. What is drawn, and what is sent |
| **Evidence** | each turn's reasoning and commands, condensed as they stream back and folded into the assistant message's content on the wire ([D164](SUMMARIZE.md#d164)) |
| **Runs** | each tool call carries an id, the agent's `jobId`, and — once collapsed — a `compactId` naming the `kind: "run"` record that describes it, which names them back in its `covers`. So one turn's commands can be traded for a line about what they established while its prose stays live ([D167](SUMMARIZE.md#d167)) |

`/chat/compact` takes the previous summary along with the transcript, so a
second compaction **supersedes** the first rather than being appended to it —
which is what stops a conversation's beginning becoming a description of a
description. `shortMemory` remains the working copy that rides in the system
prompt, editable under Memory; the group keeps what the model wrote.

Overview shows the whole of it: the parameters block above the body
([D165](SUMMARIZE.md#d165)), then the system text, then the live portion — not
the archive, because the archive is not what a turn sends.

### 17.9 The transcript is markdown — settled 2026-08-21

A model answers in markdown, so the Conversation panel reads it
([D166](SUMMARIZE.md#d166)). `extension/sidepanel/markdown.js` is a parser and
a node builder, in that order and kept apart: the parser is a pure function of
a string, which is what lets the grammar be tested in node.

| | |
| --- | --- |
| **Rendered** | headings, paragraphs with soft breaks, fenced code named by its language, lists to any depth, blockquotes, rules, pipe tables, and inline code, emphasis, strike and links |
| **Not rendered** | raw HTML (shown as text), images (shown as a link — a `![](url)` is a request the panel would make for whoever wrote the url), indented code blocks, reference links |
| **Plain, deliberately** | the panel's own voice: errors, notes, "this turn ended before the reply was written" |
| **Held beside the bubble** | the markdown source, in a `WeakMap`. Copy and Reply hand back the source; `Source` on a turn swaps the rendering for it and back |

Two rules that are not style choices. **Nothing reaches the page as HTML** —
every character is `textContent` or a text node, and a test asserts the file
cannot start doing otherwise, because in Flow and Relay the text being rendered
is a web page or a peer speaking through the model. And **`href` is the only
attribute a message reaches**, held by an allowlist of `http`, `https` and
`mailto`; a refused link is drawn as its own label rather than repaired.

While a reply streams, the bubble is repainted on a clock rather than per
token: markdown is parsed from the whole answer each time, and a reply may run
to 128,000 characters. Every boundary that ends a bubble paints it once more.

### 17.10 What "a long run" means — settled 2026-08-22

Two different things, needing two different answers
([D167](SUMMARIZE.md#d167)).

| | The problem | The answer |
| --- | --- | --- |
| **Long in time** | A command outlives the turn: the panel is reloaded or closed while it runs, and the job is orphaned in the agent | A run is written down when it *starts*, carrying the agent's `jobId`. Reopening the conversation asks `GET /exec/:id` once and re-attaches to the stream, which replays the buffer — so the output produced while the panel was gone arrives too |
| **Long in rounds** | A turn runs hundreds of commands. Storage refused past 100, the wire carried every output on every later turn, and the panel drew a card for each | A cap above real turns rather than inside them, and a rejected save that says so; one collapse record named by many runs through their `compactId`, emitting one block; and a per-turn render window with the rest counted and offered |

Collapsing is manual — per card, or per turn in one gesture. A run's
description is written by the summariser and says what the run *established*,
not what it was: `purpose` is already in the transcript, and "node v22.14.0" is
the line worth keeping after the output is gone.

### 17.11 A turn the agent owns — settled 2026-08-25

§17.7 fixed everything that ended a long turn *early*. This is the one it could
not reach: the turn's lifetime was the HTTP response's lifetime, so closing the
side panel — or the browser — ended it by the only mechanism there was.

| | |
| --- | --- |
| **Turn** | A registry entry with its own `AbortController`, driven fire-and-forget the way Flow drives `loop(run)`. `ctx.turns`, ids `n-` ([D173](SUMMARIZE.md#d173)) |
| **A disconnect** | Means a reader left, and nothing more ([D174](SUMMARIZE.md#d174)) |
| **Stop** | `POST /chat/turns/:id/stop`, by name. It *was* `port.disconnect()`, and it is the only circuit breaker on a loop with no round cap |
| **Attach** | `GET /chat/turns/:id/stream` — one snapshot frame, then live. Flow's shape, not `exec`'s, because a turn's output is not capped the way a shell job's is |
| **Which conversation** | Captured when the turn starts. `saveTranscript` used to read the panel's globals 600ms later ([D175](SUMMARIZE.md#d175)) |
| **Approvals** | A pending one with no reader parks the turn; coming back asks again ([D176](SUMMARIZE.md#d176)) |
| **Keep-awake** | The agent's own, one child process per hold ([D177](SUMMARIZE.md#d177)) |

**What you can do now.** Start a turn, switch conversations and work in another,
switch back and find it still writing. Close the side panel, or the whole
browser, and the turn runs on; reopen and it is picked up, or reconciled into
the transcript if it finished while you were gone.

**Verified live 2026-08-25**, on Windows against the real panel: a turn started,
the panel closed, thirty seconds with nothing attached — agent-side `state:
running`, `subscribers: 0`, the command executed, `keepAwake` held through
`SetThreadExecutionState` — then the panel reopened and the conversation held
one assistant message with the right text and its run beneath it.

**The cost, taken deliberately.** There is no detached deadline: a turn runs
until it finishes or is stopped, so a hosted model keeps billing with nobody
attached. `chat_finished` records `attached` so a turn that ended unwatched is
answerable afterwards.

**Still open.** An agent restart while a turn is detached loses its prose — the
turn's record is in memory, and PLAN's Phase 6 *"Checkpoint every turn"* is
where that is solved, blocked on §10.1. It does **not** lose the commands, which
[D167](SUMMARIZE.md#d167)'s `jobId` reconnection already covers. And the agent is
still not a second writer of session files: the panel reconciles on attach,
because `persist()` is a whole-file write with no lock or version and the panel
PATCHes `messages` wholesale every 600ms.

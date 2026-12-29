# AIDA

AI assistant that lives in Chrome and can reach the local machine.

A local Node/Express **agent** holds the provider keys and runs shell commands — PowerShell on Windows, bash elsewhere; a Chrome MV3 **extension** is the UI and the page-context surface. The extension can't spawn processes, which is why the agent exists.

- **[docs/user-instructions.md](docs/user-instructions.md) — start here if you have never run AIDA.** Pin, pair, and get one command running in about five minutes.
- [PLAN.md](PLAN.md) — architecture, the 15 supported cases, build order. Open questions and unbuilt work.
- [SUMMARIZE.md](SUMMARIZE.md) — decisions already made, with rationale.

**Status:** Phases 0–4 complete, plus the D4 web relay and Flow on three sites.

| | |
| --- | --- |
| ✅ **Agent** | auth, pairing, streaming chat through a pluggable provider layer |
| ✅ **Shell** | PowerShell and bash, probed at startup; job model, four policy modes, approval gate, audit log — **off by default** |
| ✅ **Two front-ends** | extension side panel (page context) + the same panel served by the agent, behind a password ([D210](SUMMARIZE.md#d210)), from outside too through Manage → Tunnel ([D649](SUMMARIZE.md#d649)) |
| ✅ **MCP server** | stdio + Streamable HTTP, per-peer tool scoping, fail-closed approval; Manage → MCP with Cloudflare tunnels ([D613](SUMMARIZE.md#d613)) |
| ✅ **Web relay (D4)** | `chatgpt web ⇄ aida ⇄ claude web`, across two Chrome instances, with relay controls in the side panel |
| ✅ **Flow** | a chat site emits strict `aida_call` JSON → AIDA runs the command → returns `aida_result`. Proven end to end on **ChatGPT, DeepSeek and Gemini**, on PowerShell |
| ⏳ **Delegation, orchestration** | Phases 5–6, blocked on the `codex` / `claude` CLIs |

**344 tests, all passing.** Flow protocol and per-site call forms, rendered-code
parsing, the result-delivery ladder, conversation-ID gating, the attachment
path, focus restoration, UI wiring, policy and its four ceilings, paused
approvals, result buffering, conversation-loss recovery, skills and capability
scoping, provider presets and key handling, and streamed tool-call
accumulation.

Flow is verified **live**, not only in tests. On ChatGPT a conversation emitted a
call, AIDA ran it and injected the result back into the same chat; the same full
cycle is proven on DeepSeek and on Gemini, including chaining one call to the
next and pulling an oversized result back in numbered parts. What each site
needed to get there — and what each one silently breaks — is
[D58](SUMMARIZE.md#d58), [D59](SUMMARIZE.md#d59) and [D60](SUMMARIZE.md#d60).

Handover notes, including the environment setup that is easy to get wrong, are in [PLAN.md §15](PLAN.md) and the trap list in §16.

## Run it

**Prerequisites on a new machine:** `pre-installation/install-windows.ps1`
(winget) or `pre-installation/install-mac.sh` installs what is missing —
Git, Node.js, Python, VS Code and its Codex extension, Google's Antigravity
CLI (`agy`, by Google's own installer), Cloudflare's `cloudflared` for
Manage → MCP's tunnels, and on Windows the Visual C++ runtime the local
llama models need. Each reports what is already there and installs nothing
twice; `-DryRun` / `--dry-run` only says what it would do
([D523](SUMMARIZE.md#d523), [D616](SUMMARIZE.md#d616)).

**First time, or if you just want it working:** double-click
**`start-aida-19222.bat`** and follow [docs/user-instructions.md](docs/user-instructions.md). It
starts the agent, launches Chrome with CDP, loads the extension, and lands on
the Setup page. The `.bat` exists so a fresh Windows install does not have to
change its PowerShell execution policy to try AIDA out.

**The agent on its own**, which is what the rest of this section describes:

```sh
npm install
npm start
```

`npm start` supervises the agent rather than being it. A local model can abort
the whole process from inside llama.cpp — no exception, no log line — and the
supervisor brings it back in about a second, holding no model; press **Load**
in Models to reload one. `npm run start:direct` runs the agent unsupervised
when you want a crash to stay dead for debugging.

The agent binds `127.0.0.1:8787` and prints a pairing code:

```
  AIDA agent 0.0.1
  http://127.0.0.1:8787   state: <repo>/.aida
  shell: off  (set AIDA_SHELL_MODE=approve to enable)

  Not paired yet. Open the AIDA extension options and enter:

      1JP2PKN8
```

Then load the extension: **chrome://extensions** → enable Developer mode → **Load unpacked** → select `extension/`. Open its options page, enter the code, click **Pair**.

The code is single-use and expires in 10 minutes; restart the agent for a new one.

**You do this once per `.aida` directory, not once per browser.** After an
origin is pinned, any profile running that same extension takes the token by
itself on its next bridge connection — no code, no window, nothing to click
([D49](SUMMARIZE.md#d49)). The extension id comes from the unpacked path, so a
second Chrome presents the same origin and is already trusted.

**Using more than one browser** (the relay topology): install the extension in
each and give each a distinct **Browser name** on the options page. Only the
first needs pairing by hand.
Requests are addressed to a named browser, so two browsers both called
`default` collide. `GET /health` lists what is attached.

## CDP testing

Use the two PowerShell launchers for the two persistent browser instances:

```powershell
powershell -ExecutionPolicy Bypass -File start-aida-19222.ps1
powershell -ExecutionPolicy Bypass -File start-aida-19223.ps1
```

The main browser uses port **19222** and `cdp/profiles/isolated-19222c`; the
second uses port **19223** and `cdp/profiles/isolated-19223c`. Either launcher
starts the agent if needed and reuses it otherwise. On the first run it also
runs `npm install` automatically when dependencies are missing. These two
relay-oriented launchers enable relay runs for the agent they start; a manual
`npm start` keeps the experimental relay off by default.

Both delegate to `cdp/start-aida.ps1`, which is the shared implementation; the
two files at the root are the entry points you actually run.

**At least 4 GB for the agent.** Node sizes its memory limit from the
machine's RAM — about 4 GB with 16 GB, 2 GB with 8 — so `cdp/start-aida.ps1`
and `cdp/start-aida.sh` raise a smaller default to 4 GB
(`--max-old-space-size=4096` in `NODE_OPTIONS`) and keep a larger one. A
limit you set in `NODE_OPTIONS` yourself is left as it is. The launcher says
which: "heap limit raised to 4096 MB (default was 2048 MB)" or "heap limit
4192 MB (default kept)" ([D521](SUMMARIZE.md#d521)).

The agent window is visible on purpose: its log is the only place a stalled
peer or a fallen-through submit shows up, and hiding it means finding out via a
turn timeout minutes later. Re-running is safe: it reuses a live agent or CDP
port and reopens the same persistent browser profile.

**Every run reloads the extension**, whether Chrome was already up or not, so
re-running a launcher is how you pick up an extension code change — no browser
restart needed. `Extensions.loadUnpacked` against an already-loaded path is a
real reload rather than a no-op. If the reload fails the launcher stops, because
the alternative is Chrome quietly running the previous build.

No model sites open during startup. Click the AIDA toolbar icon, select
**Models**, then click a model name to open only that site. Access is already
granted at install, so opening the tab is the only step.

The individual steps, for when one of them fails:

```sh
npm run chrome:debug                        # launch Chrome with a debug port (port 19222)
npm run chrome:debug -- -Profile Isolated   # clean profile instead of a copy of yours
npm run chrome:claude                       # second instance: port 19223, own slot, -NoKill
npm run chrome:load-ext                     # load the extension — required, see below
npm run chrome:targets                      # list targets (pages, extension service workers)
npm run chrome:verify -- chatgpt            # check an adapter's selectors against the live DOM
npm run chrome:verify-turn                  # drive one full turn end to end
npm run chrome:test-transport               # exercise the relay transport directly
npm run chrome:inspect                      # dump a page's DOM around the adapter selectors
```

**`chrome:debug` does not load the extension** — `--load-extension` is silently
ignored on Chrome 150, so the launcher no longer passes it. Run
`chrome:load-ext` after launching, every time, including after a browser
restart: `Extensions.loadUnpacked` does not persist.

Then clear Chrome's **"Keep / Remove" review prompt** on `chrome://extensions`.
A freshly side-loaded unpacked extension is flagged, and **the service worker
will not start until it is cleared** — with no symptom other than every
extension call hanging. Full setup sequence in [PLAN.md §15](PLAN.md).

### Relay transports

The relay speaks one interface; which transport backs it is config. **Extension
is the default**, one named browser per peer:

```json
{ "relay": { "enabled": true,
             "sites": { "chatgpt": { "via": "extension", "instance": "19222c" },
                        "claude":  { "via": "extension", "instance": "19223c" } } } }
```

```
19222 (extension "19222c")  ──┐          chatgpt ─┐
                           ├── AIDA ──         ├── relay baton
19223 (extension "19223c") ─┘          gemini  ─┘
```

**Two browsers are not a requirement.** Peers may share one instance — a
`chatgpt → gemini` relay runs entirely inside 19222, because turns are
sequential and the tab activation each turn needs simply alternates. Reach for
a second browser when you need two *sessions* kept apart: a second login, or
the same site signed in twice.

| `via` | Reaches | Notes |
| --- | --- | --- |
| `extension` (default) | tabs in the browser named by `instance` | needs pairing once per `.aida`; host permissions come with the install |
| `cdp` | any instance, addressed by `port` | no extension, no permission prompt; needs `--remote-debugging-port` open |

Routing is **per site**, because how a peer is reached is a property of where
that peer lives.

**Install the extension in each browser and give each a distinct name**
(options page → *Browser name*). The agent addresses bridge requests to one
named browser rather than broadcasting — with two attached and no name, a
`webchat.submit` would have *both* of them send the prompt. `GET /health`
reports which are attached:

```json
{ "browsers": ["19222c", "19223c"] }
```

`frontends` in the same response counts *paired origins*, not live connections.
It is not a liveness signal.

**CDP is the fallback**, for a browser you cannot install the extension into.
It is not a strict upgrade: it needs a debug port left open, and it has no side
panel, no approval UI, and no page context. It is also *more permissive* about
things the extension is not — see the focus note below.

> **The two legs are not equivalent, and the difference is easy to lose.**
> CDP working is *not* evidence the extension leg works — `Runtime.evaluate`
> runs in the main world, in an active tab, with no permission model, and the
> extension has none of those three advantages. Two bugs came from exactly this:
>
> - `chrome.scripting.executeScript` defaults to an **isolated world**: it
>   shares the DOM but not the page's JS context, so injected input never
>   reaches React, the send control never renders, and nothing is sent — while
>   the call still returns `ok: true`. Hence `world: 'MAIN'`.
> - **A background tab cannot take focus**, so `execCommand('insertText')`
>   writes nothing. The transport activates the tab within its window before
>   typing (not the window — that would steal your desktop focus).
>
> Both are pinned with their reasoning in `extension/lib/webchat.js`.

### Parallel instances

Every CDP tool honours `CHROME_PORT` (default 19222), so instances on different
ports are addressed independently:

```sh
npm run chrome:claude                            # second instance, port 19223, own profile slot
CHROME_PORT=19223 npm run chrome:verify -- claude # verify against that instance
CHROME_PORT=19223 npm run chrome:targets
```

Two things make parallel instances work: `-Slot <name>` gives each its own
copy of the profile (Chrome refuses to start two instances sharing one
`--user-data-dir`), and `-NoKill` stops the launcher from killing the instance
you already have running.

**The first profile copy arrives signed out.** Chrome's App-Bound Encryption
ties cookies to the profile path, so a copy cannot decrypt the original's
sessions. Sign in once inside the AIDA browser. The launcher now seeds the CDP
profile only once and reuses it on every later launch, so that login survives
Chrome closing and reopening.

The two standard launchers use isolated, persistent profiles in
`cdp/profiles/`, start Chrome with remote debugging on 19222/19223, then load
the unpacked extension.

Two Chrome behaviours worth knowing, both verified on Chrome 150:

- **`--load-extension` no longer works.** It is silently ignored — the extension
  simply never appears, and there is no error to notice.
  `--disable-features=DisableLoadExtensionCommandLineSwitch` does not restore it.
  The replacement is the CDP `Extensions.loadUnpacked` command. Its `path`
  argument must use forward slashes; a backslash path is rejected with
  "File path cannot be resolved".
- **Do not add `--remote-allow-origins=*`.** Chrome added that origin check
  specifically to stop web pages connecting to a local debug port and driving
  the browser. Node CDP clients send no `Origin` header, so they never need it.

> The profile sync copies real cookies and logins into `cdp/profiles/`. That is
> gitignored, but it is still a credential snapshot inside the project
> directory — and it gives that browser every site you are signed into, which
> is the ambient-authority problem [D7](SUMMARIZE.md#d7) exists to avoid.
> Prefer `-Profile Isolated` unless a test genuinely needs your live sessions.

The two standard launchers pass `-NoKill`, so they do not close normal Chrome
windows or the other AIDA browser. The lower-level launcher still supports the
old kill-first behavior when explicitly run without `-NoKill`.

### Running a browser headless

A browser can run with no window, so a long Flow run stops competing with
whatever else you are doing. It is opt-in and deliberately **not** offered by
the two double-clickable launchers — those stay headed, because a first-time
user has to see the browser they are signing in to. Call the shared script:

```powershell
powershell -ExecutionPolicy Bypass -File cdp\start-aida.ps1 `
    -Port 19223 -Slot 19223c -ProfileName Isolated `
    -Headless -Instance 19223c -NoKill -NoAgent
```

**Sign in headed first.** 2FA and CAPTCHAs need a window, and a headless browser
has nowhere to show them. Run the same command without `-Headless`, sign in,
close it, then relaunch headless — the profile persists, so this is once per
profile. A fresh headless profile reaches ChatGPT fine and is simply *anonymous*,
which fails later and less obviously than a login error would.

`-Instance` matters headless. The name is normally set on the options page,
which a windowless browser cannot show, so without it the browser attaches as
the default `19222c` and silently replaces the browser that already holds that
name ([D15](SUMMARIZE.md#d15)). Keep the name the same headed or headless — the
mode travels separately, and `config.json`'s routing is by name.

What `-Headless` adds, all measured rather than assumed (`node
cdp/verify-headless.mjs` re-runs the checks):

| Flag | Why |
|---|---|
| `--headless=new` | The old headless cannot load extensions at all |
| `--user-agent=...` | **Not optional.** Headless on a fresh profile was served Cloudflare's "Just a moment…" and never got past it; the identical headed run on an identically empty profile loaded fine. Chrome's own UA minus the word "Headless" was the single change that fixed it. Derived from the binary, so it cannot advertise a version that is not running |
| `--window-size=1280,900` | Headless picks a small viewport and the site adapters were written against the desktop composer |
| `--disable-background-timer-throttling` | A hidden tab measured 0 rAF frames in 3s with `setTimeout` clamped to ~1 tick/second ([§14.6](PLAN.md)). The chat SPA still has to process its own streamed reply |
| `--disable-renderer-backgrounding` | Same |
| `--disable-backgrounding-occluded-windows` | Same |

You watch a headless browser from the **side panel in a visible one**: `/health`
reports each attached browser and whether it has a window, the Models tab shows
where each site lives, and Flow's **Browser** setting picks which browser runs
the conversation. Keep at least one browser headed — with none, there is no
panel anywhere and only the HTTP API is left.

`Extensions.loadUnpacked` does work under `--headless=new` (Chrome 151): the
worker starts and `power`, `sidePanel`, `tabs`, `alarms`, `scripting` and
`storage` are all present. Two races are worth knowing if you write your own
CDP tooling against it — a worker target exists a moment before its extension
APIs bind, and evaluating against a just-created target pins your session to
`about:blank`, so a polling loop keeps questioning a document the target has
already left.

## Web relay (D4)

Two chat UIs talking to each other, with AIDA holding the baton in between.
Off by default — set `relay.enabled` in `config.json`.

```sh
curl -X POST http://127.0.0.1:8787/relay \
  -H 'Authorization: Bearer <token>' -H 'content-type: application/json' \
  -d '{"peers":["chatgpt","claude"],"goal":"Argue for and against unit tests."}'
```

When a run misbehaves, check the transport before the adapters. The panel's
**Ping** button (`POST /relay/ping`) carries a token to one browser and that
browser's reply to the other, touching no page and no chat UI:

```
main → claude → back · main 8ms → claude 7ms · 15ms round trip
```

It answers only "can these two browsers reach each other through AIDA", which
is the question every other control conflates with five more. A pass also
proves they are addressable as *distinct* peers — two independent pings would
not, and that distinction is exactly what a relay depends on.

Then check the adapters — `GET /relay/sites` probes each one against its live page,
so selector rot is something you check rather than a stalled run you diagnose:

```
chatgpt   extension  main     READY
gemini    extension  main     READY
deepseek  extension  main     READY
kimi      extension  main     NOT: permission_not_granted
claude    extension  claude   READY
```

The side panel shows the same list under its **Models** tab, which is where you
check what AIDA can reach — before starting a run, or when not relaying at all.
Clicking a model name opens that site in its configured browser; startup itself
opens none of them.
It groups sites by whether they need an account, because that predicts a
stalled turn better than anything the probe reports:

| Works without signing in | Needs an account |
| --- | --- |
| ChatGPT, Gemini | Claude, DeepSeek, Kimi, Perplexity, Grok |

Each row also carries a **browser dropdown** — `19222c` or `19223c`, named for
the CDP port each launcher owns — which re-points that site at a different
Chrome. The change routes immediately and is written back to `config.json`, so
it survives a restart ([D45](SUMMARIZE.md#d45)). It is disabled for
CDP-routed sites, which are addressed by port rather than by browser name.

There is no Grant button. All seven sites are **granted at install**
([D49](SUMMARIZE.md#d49)) — installing AIDA carries consent to drive those
logged-in sessions, which is the trade for never clicking through a permission
bubble again. A row reads `withheld` only when Chrome's own **Site access**
control is blocking it; the extension cannot request a required host back, so
that one is fixed in `chrome://extensions`.

READY is necessary, not sufficient: it means the composer was found, not that
the *reply* selector returns the reply. Gemini probed READY while its `message`
selector would have relayed Gemini's own "Gemini said" accessibility label to
the peer. Only a live turn settles that.

Each failure has its own reason rather than one collapsed "not ready" —
`extension_not_connected:<name>`, `permission_not_granted`, `no_tab`,
`site_layout_changed`. They send you to different places.

### Conversation resume

Each peer's chat id is read from its tab URL, pinned on the run the first time
it appears, and reopened on every later turn. Without it a turn lands in
whichever chat the tab happens to be showing, and the peer answers with no
memory of the exchange it is meant to be continuing — which reads as the model
being stupid rather than as a lost thread.

```json
{ "conversations": { "claude": "a00ad225-729c-42f4-b265-d40f2e09a0a5" } }
```

Seed it on `POST /relay` to continue an existing conversation instead of
starting a new one.

**A peer missing from `conversations` has no id to resume.** A signed-out
ChatGPT never leaves `https://chatgpt.com/`, so there is nothing to pin — that
is a supported state, reported as absent rather than papered over.

### Turn limits

`limits.maxTurns` defaults to 12. **`0` means unlimited**; anything else must be
an integer from 1 to 2147483646, and a bad value is rejected at run creation
with `invalid_limits` rather than behaving oddly on turn one.

Unlimited is a **supervised-only** setting. The turn cap is the primary circuit
breaker — with it off, the remaining backstops are the wall clock and
repetition detection, and repetition detection is weakest against exactly the
failure this topology produces: two models agreeing politely and at length,
forever. Neither peer can see the loop, and both will report progress
throughout.

### Controls

Available on `/relay/:id/*` and in the side panel (**Relay** in the header),
which also **starts** runs — pick the opener, the partner, a goal, and a turn
limit — and shows peer status plus the running transcript.

Open the panel by **clicking the AIDA toolbar icon**. There is no popup and no
`action.onClicked` listener: Chrome opens the side panel itself, via
`sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`, which the
service worker re-asserts on every start because the preference is persistent
and an install that once recorded `false` would otherwise keep it forever.

Three of them, and **pause is not an interrupt**:

| | Acts on | The turn generating right now |
| --- | --- | --- |
| `POST /relay/:id/pause` | the loop | **finishes**, then the loop stops |
| `POST /relay/:id/stop` | that turn | killed — clicks the peer site's own stop button |
| `POST /relay/:id/end` | the conversation | terminal |

A turn cut mid-generation leaves a partial reply about to be relayed to the other
peer as if it were complete, so the turn boundary is the only coherent checkpoint.
To halt a runaway generation, use `stop`. After a stop the run sits in `paused`,
so `resume` — optionally with a `steer` string injected into the next prompt —
still works. Full rationale in [D13](SUMMARIZE.md#d13).

### Termination is the point

Neither peer can see the loop. Each sees only its own turns and a partner that
keeps replying agreeably, so **two models being polite at each other for forty
turns is the default failure mode**, not an edge case — and both will report
progress throughout. AIDA is the only party holding both sides, so the caps live
here: turn cap (12), wall clock (20 min, not accruing while paused), per-turn
timeout, and near-identical-reply detection. The Stop button is a convenience on
top of those, not the safety net.

Turns are also spaced out (`turnGapMs`, 2.5s). Machine-cadence traffic against two
consumer chat UIs is exactly what abuse detection looks for.

### Knowing when a turn is done

Harder than it looks, and the source of most relay failures so far. A turn is
complete when the site is no longer generating **and** the reply text has held
still for a quiet window **and** it is non-empty. Each clause is there because
its absence produced a real failure:

- no generating check alone → a mid-stream pause reads as completion, and the
  peer receives half an answer as if it were final
- no quiet window → same
- no non-empty check → a reply node that exists but has not rendered settles
  instantly, and the peer is handed `""` as its next prompt

"No longer generating" is deliberately **not** "the stop button is gone".
claude.ai keeps *Stop response* mounted, visible and enabled while idle, so
reading the button's existence pins generation true forever and no turn can
ever settle. Sites that behave this way set a `generating` selector of their
own (`[data-is-streaming="true"]` for Claude); the rest fall back to the stop
control, which is correct wherever it is mounted only during generation.

Detecting the turn has *started* needs two signals rather than a message count,
because **chat UIs virtualize and reuse nodes**: ChatGPT can replace the text
inside its existing final reply node, so a whole new response arrives with the
count unchanged. The baseline is `{ count, text }` and either changing counts.

And reading the reply is not the same as reading the message node. With
extended thinking on, Claude renders its reasoning summary and its answer as
two rows of **one** grid inside a single message node, so `innerText` returns
the summary — twice, since the collapsed control repeats its own label — ahead
of the answer. Sites can name the element that holds the answer itself
(`text: '.standard-markdown'`); where one is set it is used with no fallback,
so a markup change times the turn out rather than quietly relaying the wrong
half of the message.

### Pause, stop, and resume

Pause takes effect at the **turn boundary** — the turn in flight finishes.
Stop interrupts the peer generating right now, and the interrupted turn is
*discarded*, not relayed: its counter rolls back and resuming re-asks the same
peer the same prompt, because a half-answer is not something to hand a partner.

A consequence worth knowing: since Stop decrements the turn and Resume
increments it again, **the counter reads the same before and after a stop/resume
cycle**. It is correct — the same turn really is being re-asked — but it does
look like nothing happened.

The two unwind the loop by different routes, and the difference used to matter
a great deal. Pause is observed by the loop, which exits itself. Stop parks the
run from the outside, so it now signals the in-flight turn to abandon itself and
waits for it to unwind before reporting — without that wait, a quick resume
started a *second* loop over the same run, and the turn counter climbed with
nothing being recorded.

## Which shell

AIDA probes for every shell it knows at startup and reports what it found:

```sh
curl -s localhost:8787/health | jq '{shells, defaultShell}'
# { "shells": [ { "id": "bash", "label": "Bash", "bin": "bash", "major": 3 } ],
#   "defaultShell": "bash" }
```

The **platform decides the preference order** — PowerShell first on Windows,
bash first elsewhere — and what is actually installed decides the answer, so a
Windows machine with git-bash and a Mac with `pwsh` both get what they have.
`"defaultShell": "bash"` in `config.json` pins one; naming a shell that is not
installed falls back rather than leaving the machine with none.

The model calls **`run_shell`**, whose `shell` field is an enum built from that
list. The point is less about choosing between two than about naming the
dialect: a model that can see it is writing for bash does not reach for
`Get-ChildItem`. `run_powershell` is still accepted as a name, so a skill or a
saved session written before the rename keeps working.

**A shell that is not installed is refused, never substituted.** Silently
running a PowerShell command through bash produces `command not found`, which
reads as a broken command rather than as a wrong shell — and the model then
rewrites something that was never wrong.

Which shell ran a command is on the approval card, in the tool result, and on
both audit lines: `rm -rf .` and `Remove-Item -Recurse .` are the same
instruction to different machines, so the command text alone stopped being an
answer to "what ran" the moment there were two.

**A command that does not finish — a dev server, a watcher — is run with
`background: true`.** It has no timeout. The tool waits until it has run
2 seconds and its output has been quiet for 1.5, or 15 seconds at most, then
hands back that first output and the process id and leaves it running. The card
reads "Running in the background · pid N"; the model stops it later with
`kill -- -N` (`taskkill /PID N /T /F` on Windows). A command that ends with
`server &` returns as soon as the shell exits, 0.5 s grace included, even though
the server still holds its output. Its later output is read and dropped. **Stop
kills the command a turn is waiting on**; a background job that has already been
handed back is left running.

**Output has no limit** ([D389](SUMMARIZE.md#d389)). A command's first 256 KB
is shown on its card and handed to the model, as before. Past that, all of its
output — the first 256 KB too — is written to `.aida/run-logs/<run>.log`,
continuing into `<run>.2.log`, `<run>.3.log` every 1 GB, with no ceiling, and a
command is no longer stopped for printing a lot (a foreground one still has its
timeout). The model is told the size and the log's path, and asked to read the
rest itself in parts of at most 256 KB, with a read for its shell (`dd … bs=262144
skip=1 count=1` on bash); a read that prints more is cut the same way. The card
says how much is printed while it runs, and after: "Exit 0 · 3.4 MB of output ·
all of it in …/run-logs/<run>.log". The conversation keeps the first 256 KB and
the log's path, and later turns send the first 256 KB again. Logs stay as long
as the conversation does (deleting one hides it; its files stay).

**A conversation has no length cap either.** Messages, compactions, a reply's
tool runs and rounds, and its reasoning (on the reply and on each command) are
kept whole. What keeps a conversation workable is its model's context window:
compaction at 70% of it, and a turn's older tool results shrunk once it passes
half. The one cap left is 4,000,000 characters per turn, for a model that states
no window.

**Every finished command has a Rerun button**, beside Summarise. Rerun runs the
recorded command again, unchanged, in the conversation's own folder and the same
shell; a background command is rerun in the background. No model is asked, and
the click is the approval: approve and allowlist modes don't ask again, but
execution switched off still refuses. The agent writes the run into the
conversation as your own line ("Ran a command again"), with its output and exit,
so the model reads the fresh result on the next turn as something you did. It is
offered on commands that ran, not on denied ones, subagent calls or house tools,
and it is refused while a turn is running in that conversation
(`POST /sessions/:id/rerun {jobId}`, [D318](SUMMARIZE.md#d318)).

**A conversation keeps its cache until you Apply, compact or change model.**
Its tools and system text are held as they were first sent. Anything that
changes — memory, the instruction, the drawboard, the schedule — is told to the
model in an `[update]` in front of your next message, and Overview shows the
one your next message will carry ([D462](SUMMARIZE.md#d462)). A tick (tools,
skills, the "Let the model …" boxes, an agent) is held until you press Apply:
the model is told about it at once, a tool you turned off still works until
then, and one you turned on can be called from Apply ([D471](SUMMARIZE.md#d471)). The time is not sent with every message: when you
ask for a task, the model reads it with `current_time` ([D465](SUMMARIZE.md#d465)).

**Switching to a smaller model compacts first.** When a conversation is too big
for the model you switch to (say from a 1M-window model to a 200k one), the
next Send compacts it before your message goes, in as many parts as that model
needs; the Compact button shows `part 2/5` as it goes. If it cannot be
compacted, your message stays in the box and the reason is shown. Scheduled
prompts and agent tasks do the same ([D467](SUMMARIZE.md#d467)).
"Too big" is past 70% of the model's window, measured on the last request the
previous reply made, not on the sum of every tool round's request: a turn that
called six tools at 30k each is 30k, not 180k ([D529](SUMMARIZE.md#d529)).
**While a conversation is being compacted, Send still works**
([D528](SUMMARIZE.md#d528)): here or on another device, your message is
queued, its row saying `after compacting · sent next`, and goes when the
compaction is done, ahead of any agent's answer. The line under the model
says "Being compacted — what you send now is queued and goes when it is
done."
A text-only message goes to the conversation's queue instead
([D490](SUMMARIZE.md#d490)): the box clears at once, the queue row says
`compacting to fit, then sent`, and the agent compacts and sends it, so
closing the panel or opening another conversation meanwhile loses nothing. A
message with attachments is compacted for in the panel with the box locked;
if you open another conversation before it is done, it is not sent there but
put back in its own box when you return (closing the panel before then loses
it). A message queued while a turn runs is compacted to fit the same way, and
one queued during a compaction goes as soon as the compaction ends.
While the queue compacts your message to fit, the line under the model says
so: "Compacting to fit gpt-4o's 128,000-token window — part 2 of 5. Your
message goes when it is done." **If you press Stop, or the compaction fails,
the message is not sent** ([D591](SUMMARIZE.md#d591)): it stays at the front
of the queue as `held · too big for gpt-4o`, the card says why, and a note in
the chat says what was kept. It goes once the conversation fits: press
Compact and let it finish, or choose a model with a bigger window. The queue
does not start another compaction by itself, and anything you send meanwhile
is queued behind it.

**A compaction stopped partway keeps what it finished.** If part 4 of 5 fails,
or you press Stop there, parts 1–3 are kept: their summary replaces the
messages they covered, and the rest stays as it was. Compacting again (or the
next Send) carries on from there instead of starting over
([D468](SUMMARIZE.md#d468)). The summary's footer says how far it got
(`2 of 5 parts`), and if it already holds the start of a message it did not
finish, `part of 1 more message`: that message is read again, whole, next time
([D472](SUMMARIZE.md#d472)).

**Closing the panel doesn't lose a compaction.** The agent writes the summary
and saves it itself, whichever Compact started it (the button, the automatic
one at 70%, the one before Send), so closing the panel or losing the
connection while it runs costs nothing: the conversation has its summary when
you open it again. A compaction in parts is saved after each part, so if the
agent itself is stopped partway, the finished parts are kept and the next
Compact carries on ([D489](SUMMARIZE.md#d489)).

**A compaction's own tokens and cost count.** AIDA writes a summary with a
model call of its own (the whole transcript and an instruction), so each
compaction's calls are counted as a reply's are, as the provider reported
them, over every part: one divided and asked again and one that failed
included ([D620](SUMMARIZE.md#d620)). The summary's footer says it
("gpt-6.1-sol · in 3 parts · 48,210 tokens · $0.31"), priced through a key
with the model that wrote it, or as OpenRouter billed it
([D634](SUMMARIZE.md#d634); hover for how), and the chat's "· … spent" and
Manage's total add it. A compaction that failed before saving anything still
counts what was reported. A call cut off before its provider said what it
used (a Stop, a dropped connection) counts nothing: nothing is estimated.

**Past 32 compactions, the older messages move out.** A conversation is
kept in `.aida/sessions/<id>.json`. Once it has more than 32 compactions,
the messages under all but the newest 16 move to
`.aida/conversation/<id>.jsonl`, one message a line
([D583](SUMMARIZE.md#d583)). Nothing the model is sent changes: those
messages were already summarised, and every summary stays where it was. Each
moved summary in the chat says **N messages in jsonl** with **Load**, which
shows them under it (read-only, no Branch); **Hide** puts them away. The
message count and the tokens and cost spent still include them. It is
checked when the agent starts and after every compaction; before a
conversation's first move its `.json` is copied to
`.aida/sessions/backup-<date>/`. A branch keeps the moved summaries and gets
a copy of the `.jsonl`.

**The rung is held until you Apply.** Once a conversation has sent a message,
its messages keep the reasoning effort they started with until you Apply,
compact or pick another model, because another rung would miss the cache. You
can choose a new one any time; it is held until then. A run you collapse is
sent collapsed from the next compaction or Apply on. Overview's parameters say when the current run began, how many messages it
has had, and the rung it holds ([D464](SUMMARIZE.md#d464)).

**Apply what is held without compacting.** Overview lists what is held until
Apply: your ticks (`tools off: …`, `skills on: …`, agents), a new rung, runs
collapsed since, and edits told to the model as updates. **Apply · resets the
cache** puts them into effect on your next message: the system prompt and tools
are composed again and the cache is written fresh once; nothing is summarised.
**Discard** cancels the held ticks and rung, and the cache run goes on
([D469](SUMMARIZE.md#d469), [D471](SUMMARIZE.md#d471)). When your next message
resets the cache anyway (another model, a compaction), the same place says *the
next message resets the cache* and why. **Refresh**, beside
*Sent to the model*, reads it all again from the agent
([D470](SUMMARIZE.md#d470)).

**Earlier turns are sent as they went.** A turn that ran commands goes back to
the model on later turns as its calls, their results and its reasoning, exactly
as they were first sent, rather than rewritten as a summary of what ran, so the
whole conversation is read from the cache ([D463](SUMMARIZE.md#d463)). On
Codex and OpenAI-compatible keys too, which run their commands inside the
adapter: each hands its rounds back, and they go back as the exact messages it
sent ([D477](SUMMARIZE.md#d477)). Pictures a command showed are not sent again.
A turn you stop keeps the rounds that finished before Stop, and the words
after its last command, the same way; a round cut mid-way is left out
([D537](SUMMARIZE.md#d537)).

**Overview shows what the cache did.** Under the parameters, **last reply ·
cache** lists each call the last reply made: how much of the prompt was read
back from the cache, how much was written to it (and how much of that for an
hour), what was sent uncached, the reply's length, and the share read back,
then the sum of them all. A provider that says nothing about its cache is
shown as *cache not reported* ([D461](SUMMARIZE.md#d461)).

**A model cannot act on command results it wrote itself.** What earlier
replies ran reaches the model as AIDA's record, in front of your next message
between `[record]` and `[/record]`, never inside its own replies, and it is told
that output only comes from running a command. If a reply still writes a
`[ran]`/`[output]` block of its own, none of the commands that round asked for
are run, the reply is marked **Made-up command results**, and a second time in
one turn ends the turn ([D456](SUMMARIZE.md#d456)).

**A Flow run is pinned to one shell**, chosen at Start, and its setup prompt is
written in that shell's language. The page cannot name a shell for the same
reason it cannot name a working directory or a policy mode.

**Not everything crosses.** The visible-console runner is PowerShell on Windows
only — the mechanism is `Start-Process -WindowStyle Normal` holding a window
open on a `Read-Host`, and the panel disables the checkbox elsewhere rather than
offering one that does nothing. Screen capture works on both, through GDI on
Windows and `screencapture` on macOS, and the launchers in §*Getting it running*
are Windows-only: off Windows, `node agent/src/index.js` gives you the whole
agent side without the browser half.

## Chat site → PowerShell Flow

The side panel's **Flow** tab replaces the old provider-chat navigation, and is
the first tab and the default view — it is the one that keeps running once
started, so it is what you open the panel to check. Open a signed-in
conversation whose URL carries a conversation id, make that tab active, choose a
mode, and click **Start**:

A conversation inside a **project or a custom GPT** works the same way. Its URL
carries the container in front of the conversation —
`/g/g-p-<project>-<slug>/c/<conversation-id>` — and only the conversation id is
kept, so Refresh and Start read it exactly as they do a top-level chat.

The site is a **dropdown**, not a fixed label: the `aida_call` protocol is not
ChatGPT-specific and every relay site already has an adapter. **ChatGPT,
DeepSeek and Gemini** are each proven end to end and selectable; the rest are
listed and disabled rather than hidden, so the control says where this is going
without offering something that does not work yet. A site is only added after a
live run — bind, setup prompt, call, approval, PowerShell, result, and the model
reading that result back — because a wrong-settled turn here runs a command on
this machine rather than relaying some text.

**Each site is asked for the call in the form that survives its own renderer**,
which is not a cosmetic difference. ChatGPT takes a ```aida_call fence. DeepSeek
truncates a rendered code block, so it is asked for plain text
([D58](SUMMARIZE.md#d58)). Gemini does the opposite in both directions — it
replaces a block's language tag with its own label, losing the marker, *and*
markdown-processes plain prose, which rewrote a pipe into U+2223 inside a real
command — so it gets the marker as prose and the payload in a block
([D59](SUMMARIZE.md#d59)).

```
ChatGPT DOM → AIDA extension → authenticated localhost agent → PowerShell
            ← AIDA_RESULT submitted into the same ChatGPT conversation ←
```

Start sends an in-conversation protocol instruction. ChatGPT requests work with
one strict JSON block:

````text
```aida_call
{"id":"unique-call-id","command":"Get-ChildItem","purpose":"List the working directory"}
```
````

The page cannot set mode, cwd, timeout, or any other execution option. AIDA
deduplicates call IDs, applies the configured policy, audits the exact command,
and returns a machine-readable `aida_result` as the next user message.

It also tells the model that **a user constraint describes the artifact, not the
script that builds it**. Ask for "100 buttons, no for loop" and the rule belongs
to the HTML — the page gets 100 literal buttons, and the PowerShell writing it
loops. Without that, a model applies the constraint to both and unrolls a loop
it was never asked to remove. Constraints that really are about the command
("no `Invoke-Expression`") still apply to it.

**A command has no length limit.** A long plan or document arriving as one call
is ordinary work, so neither the old 64,000-character cap nor the 1 MB request
body limit remains — refusing that case made AIDA the obstacle.

**A long result is offered whole, and only broken up if the site says no**
([D60](SUMMARIZE.md#d60)). It used to be pre-split at `flowResultMaxChars`
(8,000) whether or not the composer would have taken it, which is what produced
the long chains — 33 parts for a 256KB output, so 33 messages from AIDA and 32
replies asking for the next one. That 8,000 was a guess at someone else's limit
and it was wrong by more than an order of magnitude: measured live, **ChatGPT
accepted 205,992 characters in one message** and Gemini 30,597.

So the ladder is now, in order:

1. **The whole result, in the composer.** Almost always the end of it.
2. **As an attached file**, if the site refuses and can take one. Only ChatGPT
   can; the extension asks the adapter rather than keeping its own list. One
   message instead of a chain, and the model reads the file directly.
3. **Numbered parts**, pulled one at a time — the original mechanism, now the
   last rung and the only one available on DeepSeek and Gemini.

````text
```aida_call
{"id":"tree-1","part":2}
```
````

`id` is the original call's id. A part request carries no `command` — it
executes nothing, and one that tries to smuggle a command is refused rather than
merged. Every part carries `outputPath`, the file holding the **complete**
output, so the model can read it with PowerShell instead of pulling every part,
and nothing is lost if the chain is abandoned. Stopping early is allowed: the
model just stops asking.

`flowResultAsFile` (default on) is the switch for rung 2, with a per-run
override and a checkbox in the Flow policy card. Turning it off means a refused
result goes straight to parts.

**A refused send is no longer a silent hang.** `pageSubmit` used to report
success the moment it clicked send, so a message the site rejected as too long
left Flow polling for a reply that would never come — forever, since Flow has no
turn timeout. It now confirms the send landed (composer cleared, or the
transcript changed), clears the leftover text, and reports `send_rejected` —
which is now a *useful* answer rather than only an error, because it is what
selects the next rung of the ladder above. If every rung is refused, AIDA sends
the verdict with no output attached, then pauses with `result_undeliverable`.
The run never fails and never hangs.

The confirmation window is **15 seconds**, not the 3 it started at. Every loop
in `pageSubmit` is timer-driven, and Chrome clamps `setTimeout` in a
backgrounded tab to roughly one tick a second — so 3s bought three polls, not
thirty, and reported a 5,011-character message as refused when it had already
landed ([D60](SUMMARIZE.md#d60)).

The only ceiling left is **the model's own per-reply length**: the whole payload
has to arrive inside one assistant message to parse at all, and a reply cut off
mid-JSON surfaces as `invalid_call_json`, which reads like a formatting mistake
rather than a size one. The prompt names that, tells the model to use one call
whenever the content fits, and keeps create-then-append with `Add-Content` as
the fallback for when it does not — told only to split, a model splits
everything and the removed cap buys nothing.

The trade: `express.json` parses before authentication, so any local process can
now make the agent buffer an arbitrarily large body. That is accepted because
the port is loopback-only and single-user.

The setup instruction also asks for **one call per step on long work** — emit a
step, read its result, then decide the next one — rather than a single script
that runs the task end to end. A whole-task script is the worst shape for this
loop: the run is opaque until it finishes, a failure in the last stage throws
away every stage before it, and the model gets one wall of output to diagnose
from instead of a result it can act on ([D46](SUMMARIZE.md#d46)).

**Defaults:** the mode selector starts on **Auto** and the PowerShell window
starts **hidden** ([D47](SUMMARIZE.md#d47)). Auto is a preselection, not a
grant: `shellMode` and `webShellMode` both default to `off`, and the panel
disables every option above that ceiling and drops the selection back to
Approve — with the shipped defaults, Start is disabled outright. Auto is
reachable only because this checkout's `config.json` opts into it, and the red
AUTO banner is on by default as a result. Hidden windows are the runner
default because a Flow chain of visible ones leaves a console per call on the
desktop; tick **Visible** to opt a run back in.

Pause is a checkpoint, not OS process suspension:

- while waiting or awaiting approval, it pauses immediately;
- while PowerShell is running, the process finishes and its result is buffered;
- Resume continues the held approval, buffered result, or DOM monitor;
- Stop kills the current process tree, clears pending work, and unbinds the flow.

**The execution mode and the PowerShell window setting can both be changed while
paused**, and Resume commits them — the two controls are editable only in that
state, because nothing is in flight and the new values apply cleanly from the
next call. Changing the mode is the natural move after pausing on a call that
looked wrong: carry on, but approve each one. The config ceiling still applies,
so this can tighten a run but never loosen it beyond `shellMode`/`webShellMode`.
Windows already on screen belong to calls that already ran and are left alone.

**Last request**, **PowerShell output**, and **Flow history** are collapsible
cards rather than panes that appear and disappear. Each keeps its place in the
layout when empty, folds on click, and stays folded — the 1s status poll never
reopens one. A card holding something live is tinted green: a call in flight,
output belonging to it, or a run that has not ended.

**Last request keeps the call on screen after it finishes.** It used to blank
the instant a result arrived, which is exactly when you want to read the request
and its output together. The green tint still means *running now* rather than
*there is text here*.

The history card's **event count is the run's total**, not the length of the
list below it. The list keeps the most recent 100 and shows `342 events · last
100` once it is trimming — before, the count was the list's length, so it stuck
at 100 and the history also stopped auto-scrolling to new events, since the same
number was what told it something had arrived. The three share one
scroller, so folding the history buys room for the cards above instead of
stranding them off the bottom of the panel ([D46](SUMMARIZE.md#d46)).

**Both halves of the exchange are logged** ([D50](SUMMARIZE.md#d50)). The agent
writes `flow_wire` lines for every call it makes to the browser and every reply,
tagged with the run and call id; the extension logs the same exchange to its
service-worker console as `[aida] bridge <-` / `->`. When a run stops advancing,
the two logs together say which side went quiet — and a call present in one and
absent in the other means the bridge itself broke.

```
{"msg":"flow_wire","dir":"out","method":"webchat.submit","run":"a1f3","call":"step-3","chars":812}
{"msg":"flow_wire","dir":"in","method":"webchat.submit","run":"a1f3","call":"step-3","ok":true,"ms":1840}
```

Sizes, codes and durations only — never the prompt or the reply. Unchanged
polls are dropped, or a 1.5s poll would bury everything else within a minute;
a poll that *fails* is always logged, because that is the whole story when a run
goes silent.

**Switching tabs does not pause Flow.** The monitor polls the bound tab by id,
so looking at another tab, window, or application changes nothing. What pauses a
run is that tab itself — closed (`tab_closed`), navigated off the site
(`not_chatgpt_tab`), or moved to another chat (`conversation_changed`).

From that pause, **Resume steers the bound tab back** to its conversation and
brings it to the front ([D48](SUMMARIZE.md#d48)); you do not have to navigate
there yourself. The exception is a tab that was *closed*, where there is nothing
left to steer — then Resume falls back to the active tab, and it must be showing
the bound conversation. Matching is on the conversation id and is exact: a
different chat is refused with `conversation_changed` rather than resumed
against the wrong transcript. Because the id is what identifies a conversation,
a project rewriting `/c/<id>` into `/g/…/c/<id>` still matches.

Whenever Flow injects its setup or a PowerShell result, it reactivates the
bound tab and focuses that Chrome window first. Background polling does not
steal focus.

## Tests

```sh
npm test
```

> **Current result (2026-07-30):** 139 total, **139 passing** — no failures.
> The `exec.test.js` manual-kill and command-timeout cases that used to time
> out now pass, once PowerShell resolves (`pwsh` 7).
> Flow's protocol, rendered-code parsing, conversation-ID gating, focus restoration, UI wiring, policy clamp, paused approvals, result buffering, conversation-loss, and repository-local state tests pass, as does the pause-overwrite regression ([D40](SUMMARIZE.md#d40)).

Covers the security boundary specifically: unauthenticated requests, wrong tokens, web-page origins, unpaired extensions, code reuse, expired pairing windows, every shell policy mode, MCP per-peer scoping, and relay transport routing.

**Site adapters are deliberately not covered.** A mocked DOM fixture only asserts
that the code matches the fixture — and the fixture gets written from the same
misunderstanding as the code. Every real bug in that layer was invisible to it.
Adapters are verified by injecting the *shipped* page functions into a real
signed-in page over CDP instead ([D14](SUMMARIZE.md#d14)).

## Providers

Set `ANTHROPIC_API_KEY` and restart — the agent auto-registers an `anthropic` provider on `claude-opus-5`. Nothing else to configure.

For anything else, `config.json`:

```json
{
  "defaultProvider": "anthropic",
  "providers": {
    "anthropic": { "type": "anthropic", "model": "claude-opus-5" },
    "local": { "type": "local" },
    "ollama": { "type": "openai-compat", "baseUrl": "http://127.0.0.1:11434/v1", "model": "llama3" }
  }
}
```

### `local` — a model inside the agent

`type: "local"` loads a GGUF with
[node-llama-cpp](https://github.com/withcatai/node-llama-cpp) in the agent
process. No key, no network, no second service to start.

Three models are catalogued. **With no key and no `providers` block, all three
are offered**, so Chat has something to be on a first run rather than an empty
picker:

| `catalog` | Params | Context | Quant | Published | Notes |
| --- | --- | --- | --- | --- | --- |
| `lfm2.5-230m` | 230M | 128k | Q6_K | 2026-06-11 | 182MB. Fastest, and the weakest — it will tell you a GGUF is a video format |
| `minicpm5-1b` | 1.08B | 131k | Q4_K_M | 2026-05-24 | 656MB. Thinks briefly, then answers. The most useful of the three here |
| `qwen3.5-0.8b` | 0.8B | 262k | Q6_K | 2026-03-01 | 609MB. Reasons at length; see the warning below |

Every number above was read from the source, not recalled: sizes from a `HEAD`
against the download URL, dates from the Hugging Face API, context windows from
the model card or the GGUF header. `strengths` shown in the panel are the model
card's own claims and are labelled as such — nothing here is a benchmark run by
AIDA.

Pick one with `{ "type": "local", "catalog": "minicpm5-1b" }`, or point `file`
at your own `.gguf`. Only one model is ever resident: loading a second evicts
the first, because three sets of weights is ~1.5GB for a conversation you can
only have one of.

**Reasoning models stream their thinking.** MiniCPM5 and Qwen3.5 both think
before answering, and node-llama-cpp reports those as *segments* rather than
text — so an adapter reading only plain text sees an empty reply. Thoughts are
emitted as `thinking` events, which the panel already renders in a collapsible
block. Qwen3.5 in particular can spend a large budget reasoning: asked to say
one word it was still thinking after 2,000 tokens and answered with nothing.
Its `maxTokens` default is raised to 4,096 for that reason, and it is still the
least predictable of the three.

The weights are a separate thing from the configuration. `models/` is
gitignored and starts empty; the Chat tab shows a model as *Not downloaded*
with its size and a **Download** button, and `GET /providers` reports the same
state as `weights`. The transfer belongs to the agent rather than to the request
that started it, so closing the side panel does not cancel hundreds of
megabytes. It writes to `<name>.part` and renames only on success — a truncated
file left under the real name looks ready and then fails deep inside the GGUF
parser.

Measured on this machine: Vulkan picked up automatically, ~4s from cold to first
token, and **0.06s** on the next turn, because the model is loaded once and
held. Set `contextSize`, `maxTokens` or `temperature` on the entry to override
the defaults.

`supportsTools` is false for every local model, so `/chat` never offers them the
shell tool — a model this size handed tool definitions describes commands in
prose instead of calling them.

Each model has a **Load / Unload** button and a **GPU / CPU** switch in the Chat
tab. The device choice is written back to `config.json`, so it survives a
restart — worth having, because Vulkan has thrown `ErrorDeviceLost` here more
than once and CPU never has.

Only one model is resident at a time: loading a second evicts the first. Nothing
unloads on idle, which is why Unload exists — measured on this machine, the
agent sits at **~140MB** empty, **~850MB** holding LFM2.5, and **~1.8GB**
holding MiniCPM5, and an explicit unload returns all of it.

### Skills and capabilities

A skill teaches a model how to do a particular job, and may ask for tools it is
allowed to use. They sit on two shelves, listed on two tabs of Chat →
**Skills/Capabilities** (Skills first), and load, gate and compose identically:

- **Skills** are everything not AIDA's own: `aida-machine-facts` and
  `aida-machine-facts-unix`, any you install, and any a conversation makes, in
  `skills/`.
- **Capabilities** are AIDA's own: `browser-control` and `traffic-capture`, in
  `capabilities/`.

AIDA's own skills in `skills/` are named `aida-*` ([D618](SUMMARIZE.md#d618)),
and only those are tracked by git: everything else in `skills/` is ignored, and
no name a conversation can give a skill starts with `aida-`, so an update never
lands on a folder of yours. The two were `machine-facts` and
`machine-facts-unix` before; a tick or config line with an old name still
applies.

**Refresh**, on the tab's head, reads both folders again, for a skill copied
into `skills/` by hand or a `SKILL.md` edited there. When a skill this
conversation sends changed its name or text, it says so: the next message
starts a new cache.

```
<shelf>/<id>/SKILL.md       the instructions themselves (required)
<shelf>/<id>/skill.json     what it is, and where it may run (optional)
```

A folder with only a `SKILL.md` — the shape skills are published in — takes
`name` and `description` from its frontmatter, runs in Chat only, and is off
until ticked; it asks for the shell only when it carries files of its own.
Frontmatter never reaches the model.

**Installing.** Skills → *Install a skill* takes a GitHub link (a repository, or
a folder in one), a folder or `.zip` on the machine running AIDA, or a zip file.
Every folder holding a `SKILL.md` becomes its own `skills/<id>/`. It is two
steps: **Preview** fetches and shows each skill's whole text, and **Install**
copies exactly what was previewed — it never fetches again. An installed skill:

- is **off until ticked**, whatever its own `skill.json` says (`auto` is ignored);
- stays at the version installed — to update, remove it and install again;
- may carry scripts, and is told where its folder is (`{{SKILL_DIR}}`, or a line
  above its text), but only the model runs them, through `run_shell` and its
  approval policy. AIDA executes nothing in a skill folder;
- cannot take a capability's name, and is the only kind **Remove** deletes
  (with one a conversation made).

Limits: 25 MB per download, 5 MB and 500 files per skill, and the 64,000-character
prompt backstop. Unpacked, an archive may be at most 200 MB and 20,000 files,
checked while it is unpacked, and a folder is measured against the same before
anything is copied; a download with no stated size stops being read at 25 MB
([D538](SUMMARIZE.md#d538)). Installed folders are git-ignored.

**Made in a conversation: `manage_skills`** ([D618](SUMMARIZE.md#d618)). One AIDA
tool, on in every chat unless the Skills tab's tick (*Let the model list, read
and make skills*) turns it off, with an `action`:

| Action | What it does |
|---|---|
| `list` | Every Chat skill: id, name, description, where it came from (`aida`, `installed`, `conversation`), and whether this chat sends it |
| `read` | One skill's whole text, as a tool result |
| `create` | A new `skills/<id>/SKILL.md` from a name, a one-line description and the text, with the conversation it was made in |
| `update` | A new name, description or text, for a skill a conversation made |
| `remove` | Deletes a skill a conversation made |

Ask for one at the end of a piece of work ("make a skill from this"), and the
steps are saved for every conversation. A skill made this way is Chat only,
asks for no tool, and is **off until ticked**, like an installed one; its row
says which conversation made it. Capabilities, AIDA's own skills and installed
ones are read-only to a model. Limits: a name of 64 characters, a description
of 300, a text of 20,000, and 5 new skills a turn.

It is built not to disturb a cache. A ticked skill's text is in the system
prompt, so ticking one starts the conversation's cache again; this tool never
ticks. `read` brings a skill's text in as a tool result, appended and cached
like any other message, so a model can follow a skill nobody ticked. A skill
`create` makes is off everywhere, so no prompt changes. `update` (of the name or
text) and `remove` say how many conversations tick the skill, as their next
message starts a new cache; the description is in no prompt. The tool names no
skill in its description or schema, so making one leaves the tools as they were.

```json
{ "name": "aida-machine-facts", "surfaces": ["chat"],
  "tools": ["run_shell"], "shells": ["powershell"],
  "requires": { "requiresTools": true } }
```

Two gates, and both must pass. The **skill** declares the surfaces it can run on
— `surfaces` has no default, because silence must not grant the `flow` surface,
where a skill's text would be typed into a third-party chat site. **Config**
then says what is actually enabled:

```json
"skills": { "chat": ["aida-machine-facts"] }
```

The shipped config names none: `aida-machine-facts` has no `auto` either, so it is off
for every model until a conversation ticks it or a config names it.

Config can narrow and never widen: enabling a skill for a surface it does not
declare leaves it off, the same rule as `webShellMode`. A malformed skill folder
is skipped with a warning rather than stopping the agent.

**`shells` narrows the same way**, and for a concrete reason: a table of
PowerShell commands handed to bash is a model confidently running things that do
not exist. Absent means "any", which is right for a skill whose commands are
shell-neutral — `browser-control` runs `node`, and `node` is `node`. That is why
`aida-machine-facts` is two skills, one per shell: a skill is static prose and cannot
ask what it landed on, and only one of them can ever load on a given machine.

**A skill can also stop writing down where the repository is.** `{{AIDA_ROOT}}`
expands to this checkout's path — one placeholder and no expression language, so
a skill stays prose rather than becoming a template with its own syntax errors.
An unknown token is left as it is rather than blanked.

**Or a skill can ask for a capability instead of naming models.** Listing model
ids goes stale the moment one is added; what a skill usually needs is a model
that can call a function, not a model with a particular name:

```json
"auto": { "match": "any", "minContextTokens": 1000000, "requiresTools": true }
```

`match` defaults to `"all"`; `"any"` qualifies on a single requirement. A
capability the provider cannot report — a null context window — counts as unmet,
because unknown is not a pass, and an `auto` block with no requirements enables
nothing rather than everything. The surface gate still binds either way.

**Flow and Relay serve skills too, as instructions only.** A skill's `tools`
list means nothing there: Flow teaches the `aida_call` protocol rather than
offering tools, and a relay peer is a chat site that cannot call a function.
Both surfaces type the text into somebody else's website, which is why
`surfaces` has no default — a skill has to name `flow` or `relay` to appear
there. Relay sends it once, with the opening message.

This is the one route by which a skill reaches a model without being named, so
there is a refusal that beats both routes:

```json
"skills": { "chat": ["aida-machine-facts"], "disabled": ["browser-control"] }
```

**A skill never ships executable code.** It may only *request* tools that
already exist, and those still pass through the same approval card and
`shellMode` ceiling — a skill can ask for `run_shell` and can never grant it. Loading JS from a skill folder would be a new unreviewed execution path.

Verified end to end on the 230M model, the only local one of the three that
reliably calls tools:

```
start: model=LFM2.5-230M skills=["machine-facts"] tools=["run_shell"]
tool_started: Get-Date          tool_finished: exit=0
"The current date and time on this machine is Friday, August 14, 2026 …"
```

#### `browser-control`

The shipped skill that reads and changes pages, by driving the DevTools
Protocol from the shell — `node cdp/cdp.mjs eval "<fragment>" "<js>"`. It
needs no MCP client and no new tools: `run_shell` already reaches the CDP
client this repository ships, and the command is `node` either way, so the skill
declares no `shells` of its own. `cdp.mjs active` answers "which tab am I looking
at", and `eval` prefers the focused or visible match when several tabs match a
fragment. A page is not one document, so `cdp.mjs frames` lists a page's frames
and `eval --frame` runs in one of them — without it the top frame is all the
model can see, and an element inside an iframe reads as an element that is not
there ([D203](SUMMARIZE.md#d203)). The skill itself is short: each command's
syntax, the facts a model can't work out, and the rules, with no worked
examples ([D610](SUMMARIZE.md#d610)). `upload --frame` attaches files to an
input or button inside an iframe, same-process or out-of-process; it never falls
through to another frame, and it will not click in a frame where the file
dialog could not be switched off ([D611](SUMMARIZE.md#d611)).

**The page comes to the front first.** A tab in the background, or in a Chrome
window behind another app, may not answer until it is shown: Chrome throttles
and freezes hidden tabs, and some sites pause themselves. So every command that
acts on a page (`eval`, `upload`, `frames`, `storage`, `network`), the relay's
CDP transport and the Tabs reader first ask the page whether it is showing. A
page that is showing is left where it is. One that is hidden, or doesn't answer
within a second, has its tab selected and its window raised before anything
else is sent ([D370](SUMMARIZE.md#d370)).

**Dialogs are answered.** An `alert`, `confirm`, `prompt` or "Leave site?" that
`eval` or `upload` opens is answered at once, so it neither hangs the command nor
stays in front of your page ([D333](SUMMARIZE.md#d333)). By default it presses
OK, or Leave, the button that lets the model's action go ahead. `--dialog
dismiss` presses Cancel (Stay) instead, and `--prompt-text` types into a prompt.
- **Late dialogs.** A dialog that comes later, such as "Saved!" after a request,
  is answered by a small background guard that stays attached to that one tab
  for 15 seconds after the last command on it.
- **What the model sees.** Every answer is printed on stderr for the model to
  read.
- **Your own dialogs are left alone.** A dialog from your own browsing in other
  tabs, or after the guard has gone, is yours to answer.
- **What it can't close.** A dialog that opened while nothing was attached
  can't be closed over CDP.
- **A page that doesn't answer isn't assumed to hold a dialog.** A busy or
  loading page is just as silent, so the command waits up to 15 seconds. If the
  page still hasn't answered, it says whether the page is busy (try again, or
  reload it) or idle, which most likely means a dialog for you to close
  ([D554](SUMMARIZE.md#d554)).

Verified on Luna: it listed the open tabs, then rewrote an `<h1>` and filled an
input on a scratch page — confirmed by reading the DOM back independently
rather than trusting the model's account of it.

> **This is a wide capability.** CDP reaches every tab in a browser holding
> your signed-in sessions. A **hosted** model composing those commands answers
> to `hostedShellMode`, which **defaults to `auto`** — so once you have turned
> local execution on, a hosted model's commands run without asking. That is the
> requested behaviour and it is a real exposure; `shellMode: "off"` (the
> default) still stops everything, and the Tools panel in Chat has a dropdown
> to put this back to `approve` per machine.
> The skill's own instructions tell the model to stay off pages you did not ask
> about, but instructions are not a boundary. `"disabled": ["browser-control"]`
> is, and so is running your automation browser on a separate profile.

### When a turn fails: Continue with another model

A failed turn's card offers **Try again** (the same question on the same model,
only when no reply was written yet) and **Continue with [model] Continue**. The
second one is offered on any failure from the model's side: a usage or rate
limit, an expired sign-in, the provider down. The list is the chat picker's,
without the model that failed.

- **Continue switches the conversation's model for good**, exactly as Apply
  does, since a limit will still be there on the next turn.
- **Nothing written yet:** it asks the same question again.
- **Part of a reply or some commands written:** it sends "Continue from where
  you stopped.", drawn as **Continue**'s line rather than yours. The new model
  sees everything so far, commands and their output included.
- Not offered when the problem is the panel, the pairing or the agent itself.

**A closed connection is continued on its own first**
([D526](SUMMARIZE.md#d526)). When a turn fails because the connection to the
model dropped ("Could not reach the provider."), the panel waits 2 s and
continues on the **same** model — the question again if nothing was written
yet, "Continue from where you stopped." if part of a reply was — then 5 s and
10 s for a second and a third try. The failed turn says "Connection closed ·
continuing on ‹model› (2 of 3) in 5 s", with **Stop** to end it there. After
three, or after Stop, you get Try again and Continue with [model] as above. A
turn that finishes, or a message of your own, ends the count. Limits,
sign-ins and refusals are not retried this way; they would fail again. Only in
the conversation on screen: scheduled tasks and agents' turns are not.

### Pictures

A conversation can make pictures: its model is offered a `generate_image` tool,
and the agent makes the picture, the way each vendor's own client does
([D378](SUMMARIZE.md#d378), [findings](docs/image-generation-findings.md)).
Who draws is the conversation's **Settings → Image** ([D385](SUMMARIZE.md#d385)):

- **Default:** the chat model's own provider. A **Codex** or **Antigravity**
  sign-in draws with its own picture model. A key from Model → Keys draws with
  the first image model ticked on its card, and with none ticked isn't offered
  the tool. **Claude, an endpoint or a local model has no image model of its
  own**, so for them Default reads "Default — none: Claude has no image model
  of its own" and draws nothing; such a chat draws only with an API key's
  image model, chosen below it ([D415](SUMMARIZE.md#d415)). A Codex or
  Antigravity sign-in is never borrowed to draw for it.
- **Off:** no `generate_image` in this conversation.
- **An image model ticked on a key card**, which then draws for any chat model
  that can call tools — a local model, Claude, or Codex drawing through your
  Google key — billed to that key. An OpenRouter key's picture models draw
  this way too, each offered only the parameters it lists
  ([D416](SUMMARIZE.md#d416)).

**Effort**, beside the image model ([D656](SUMMARIZE.md#d656)), is how much
it thinks or plans before it draws, chosen by you, never by the chatting model:

- **Nano Banana 3** on a Google key: minimal, medium or high
  (`thinkingLevel`; Google refuses `low`). Measured at 1K, the same picture
  cost $0.036 at minimal, $0.038 at medium and $0.040 at high, and took 6–9 s.
- **gpt-image-2.6 Sunburst and Flare** on an OpenAI key: low, medium or high
  (`complexity`, how much it plans the picture apart from how finely it is
  drawn), and the same effort for the model that writes an SVG. 2.5 refuses
  every value, so it is greyed out there, as for any other model.
- **Default** sends nothing: Google's or OpenAI's own. Another image model
  starts it over at Default. The card says the effort a picture was made at.

The Tools tab shows `generate_image` with a tick you can't click, and says
whether it's offered and who draws, or why not.

**A picture's card** in the chat says what made it, its size and shape, and its
bytes: `gpt-image-2 · 1536×1024 · 3:2 · 1.2 MB`. The ratio is named when it is
one (`16:9`, `21:9`), reduced when that is small (`2:3`), the nearest named one
when within 2% (`≈21:9` for 1248×528), else a decimal (`2.36:1`). A picture
`show_files` puts in the chat says the same. The model is told the width and
height too, and a reopened conversation keeps them
([D418](SUMMARIZE.md#d418)). A picture made before this is measured when
drawn ([D417](SUMMARIZE.md#d417)).

- **Codex** asks `gpt-image-2` (`…/codex/images/generations`, or `/edits` to
  change a picture). About 15–30 s.
- **An OpenAI API key** (Model → Keys) asks its image model (`gpt-image-2`, …)
  on the platform (`/v1/images/generations`, or `/v1/images/edits`), billed to
  the key ([D379](SUMMARIZE.md#d379)).
- **A Google AI Studio key** asks its image model (`gemini-3.1-flash-image`,
  Nano Banana 2, …) through `:generateContent`, billed to the key. About
  10–15 s ([D380](SUMMARIZE.md#d380)).
- **Antigravity** asks the image model the server names for the account
  (`gemini-3.1-flash-image` today) through `generateContent`. Its first try
  often never answers, so each try gets a minute and there are three; about
  1–1½ minutes in all.
- **A picture plus a prompt.** Attach a picture and ask ("make this a
  watercolour", "put her on a beach"), or ask to change one made earlier: the
  model passes the picture as a reference with its prompt, and the image model
  sees both. The tool lists the conversation's pictures by path, newest first
  (attached and made, up to 8), so the model has them in front of it however
  far back they were ([D408](SUMMARIZE.md#d408)). A reference may be a path or
  just its file name. Up to 100 references a call, 20 MB each and 100 MB
  together ([D409](SUMMARIZE.md#d409)); a backend with a lower limit refuses
  the call and the model is told why. **A mask**, where an OpenAI key draws
  ([D410](SUMMARIZE.md#d410)): `mask_image`, a PNG the size of the first
  reference picture, transparent where that picture is redrawn and opaque
  where it's kept. It's checked first: a PNG, with transparency, the same size,
  and a picture to edit. **On Gemini** (Antigravity IDE and CLI, a Google key)
  there's no mask setting, so the agent sends the mask as one more picture,
  black and white (white = redraw), and tells the model what it means
  ([D421](SUMMARIZE.md#d421)). Measured on Antigravity, it changed exactly the
  marked one of two identical squares. The
  same goes for **OpenRouter's Gemini models** (`google/gemini-…`), measured
  the same way ([D422](SUMMARIZE.md#d422)); the mask counts as one of the
  model's pictures. **The mask is kept to the pixel**
  ([D423](SUMMARIZE.md#d423)): no model keeps it exactly, so when the picture
  comes back the agent pastes the original back wherever the mask is opaque.
  The result is a PNG the size of the edited picture, so with a mask
  `aspect_ratio` must be that picture's shape and `output_format` PNG, or the
  call is refused. On a Codex sign-in and OpenRouter's other models there's
  no mask: say in the prompt what to change and what to keep. Usable: a picture attached in this conversation, wherever
  it is; anything in `.aida/uploads/` or `.aida/downloads/` (made here); and
  pictures in the conversation's working folder. Any other path is refused, so
  the model can't send another file on the machine to the vendor. A new picture
  in the chat changes the tool's text, so that turn reads the cached prefix
  again from the tools on.
- **Size, shape and the rest** ([D411](SUMMARIZE.md#d411)). The model is
  offered what the drawing backend takes, and anything else is refused in
  words. Settings → Image shows both backends side by side, read-only: every
  parameter, its default, and every value, with the one that draws in this
  chat marked.
  - **Through an API key:** `count`, **up to 4 versions in one call**
    ([D436](SUMMARIZE.md#d436), [D437](SUMMARIZE.md#d437)). Left out it's 1,
    so ask for "4 versions" or "a few options" to get more. Each vendor's own
    way:
    - **OpenAI key:** one request with `n`.
    - **Google key:** one request with `candidateCount`. A model that refuses
      more than one candidate is asked one picture per request instead. The
      ones measured to refuse, every one tried (Nano Banana 3 and 2.1, Gemini
      3.1 Flash Image, 2.5 Flash Image, 3.1 Flash Lite Image, 3 Pro Image), are
      asked that way from the start, all at once, and Settings → Image's
      Pictures row says so ([D658](SUMMARIZE.md#d658),
      [D663](SUMMARIZE.md#d663), [D664](SUMMARIZE.md#d664)).
    - **OpenRouter key:** one request with `n` up to what the model lists (35
      of 68 make several, up to 4, 6 or 10). A model that makes one at a time
      gets one request per picture, sent together.

    A request that returns fewer than asked is made up once, one picture per
    request. A **Codex sign-in or Antigravity** makes one picture a call;
    asking either for more is refused in words. All the pictures appear side
    by side under the turn, each with its own **Let model see**, and are saved
    and listed like any other picture. If some fail, the rest are kept and the
    model is told how many failed and why.
  - **Gemini** (Antigravity, Google key). The tool offers the drawing
    model's own values: the one chosen in the chat's Settings, else the key's
    first ticked ([D606](SUMMARIZE.md#d606)). Settings → Image names it.
    - `resolution`: `1K` (the default), `2K`, `4K`; also `512` on 3.1 Flash
      Image and `8K` on Nano Banana 3; none on 2.5 Flash Image, which draws
      one size per shape. A 4K or 8K picture is waited for up to 6 minutes;
    - `aspect_ratio`: `1:1` `2:3` `3:2` `3:4` `4:3` `4:5` `5:4` `9:16` `16:9`
      `21:9`, and `1:4` `4:1` `1:8` `8:1` on Nano Banana 3, 2.1 and 3.1 Flash
      Image (not Pro or 2.5 Flash Image);
    - `transparent_background`: native on Nano Banana 3, which draws the
      alpha itself (a PNG); elsewhere emulated, drawn on flat green, the green
      cut out here, saved as PNG. Fine edges may keep a faint fringe;
    - `reference_images`: up to 14, a mask counting as one;
    - `output_format`: `png` or `jpeg` on every model and route
      ([D646](SUMMARIZE.md#d646)). Through a Google key it's asked of Google;
      what comes back otherwise (Gemini 2.5 Flash Image sends PNG whatever is
      asked, a sign-in and OpenRouter take no format) is converted here, and
      the model is told. Left out, the picture is kept as sent: JPEG from
      every model but 2.5 Flash Image, PNG when transparent. A JPEG can't be
      transparent, so the two together are refused. Also `svg`, on Nano
      Banana 3 through a Google key only ([D644](SUMMARIZE.md#d644)). `svg` makes the picture as an SVG as
      well, nested groups with short ids and words kept as text, the drawboard's
      request ([D622](SUMMARIZE.md#d622)): one picture a call, no mask, no
      transparent background. Both files go to Downloads; the picture's card
      gets an **SVG** button that downloads it (never opens it, so nothing in
      it runs). Asked of another model, or through OpenRouter, where Nano
      Banana 3 lists no SVG and takes no Google option, the model is told
      where one can be had. A chat's Settings → Image says it in the Gemini column's
      **Format** row: `png · jpeg`, and `· svg` on Nano Banana 3 through a
      Google key ([D645](SUMMARIZE.md#d645), [D646](SUMMARIZE.md#d646)).
      Through OpenRouter, a Gemini model is offered `png` or `jpeg` too,
      converted here, as its listing names no format.
    A model the table doesn't know yet (3.1 Flash Lite Image, which Google
    gives no table for) and an Antigravity sign-in, whose server names its
    own model, are offered every value, as before.
  - **Codex** (sign-in, OpenAI key):
    - `resolution`: `1K` `2K` `4K`, a long edge of 1024, 2048 or 3840 px,
      fitted to gpt-image-2's limits;
    - `aspect_ratio`: the ten up to 3:1;
    - `transparent_background`, native (PNG or WebP);
    - `quality`: `low` `medium` `high` `auto`, and `xhigh` and `max` on
      gpt-image-2.5 and 2.6 Sunburst and Flare through an OpenAI key
      ([D656](SUMMARIZE.md#d656)): at 1K, medium about $0.04, xhigh $0.09
      (25 s), max $0.21 (45 s). Through an OpenAI key the card says what a
      picture cost, by the tokens OpenAI counted, an SVG's author's included
      ([D657](SUMMARIZE.md#d657));
    - `output_format`: `png` `jpeg` `webp`, and `gif` and `svg` on
      gpt-image-2.6 Sunburst and Flare through an OpenAI key
      ([D648](SUMMARIZE.md#d648)). `gif` is an animated GIF: `frame_count`
      2–16 (9 if left out) and `frame_duration_ms` (200), its frames up to
      960 px a side so OpenAI's frame sheet fits. `svg` is an SVG alone, no
      PNG beside it, written by gpt-5.6-luna from the prompt, or of reference
      pictures since [D668](SUMMARIZE.md#d668) (on the drawboard too). Each is
      one picture a call, with no mask, transparency or compression. The card
      plays a GIF; it draws an SVG in its picture, saves it on a click and
      never opens it (a page would run what's in it), and it's kept in
      Downloads rather than Manage → Image. Settings → Image's **Format** row
      says what goes with each format for the drawing model and route
      ([D647](SUMMARIZE.md#d647)): transparency in PNG or WebP, a masked edit
      saved as PNG, untried on a Codex sign-in;
    - `output_compression`: 0–100, for JPEG and WebP.
  - Antigravity's `imageSize`, and the Codex sign-in's format and compression,
    aren't sent by their own clients, so they're untried there. The full table
    and its sources are in
    [docs/image-generation-findings.md](docs/image-generation-findings.md#parameters-2026-11-14).
- **The card shows the whole call**: every field the model sent, prompt
  included, where it was cut at 300 characters. The folded line is still one
  line.
- **What the model sees.** It is told where the picture was saved, not shown
  it: a picture costs input tokens on every later request it stays in. Each
  picture in the chat has a tick, **Let model see**: ticked, it
  goes with your next message as an attached picture, once, and the tick
  clears when you send.
- Pictures appear between the turn's commands and its reply, and open whole
  on a click. They are saved in `.aida/downloads/`, as the agent's other
  output is ([D396](SUMMARIZE.md#d396)), and listed in **Manage → Files →
  Downloads** as a picture, with its conversation and **Preview**. They are
  kept on the reply, so a reopened conversation shows them again. A picture
  made before 2026-11-13 stays in `.aida/uploads/` and is still drawn from
  there.

### Files shown in a chat

Ask a chat to show you something — "show me the chart", "let me see that
config" — and it calls **`show_files`** ([D392](SUMMARIZE.md#d392)):

- Each file gets a card before the reply: a picture drawn, text and code in a
  fold (the first 200 lines; **Open** has all of it, always as text), a PDF to
  open, audio and video to play, anything else with **Download**. A long line
  scrolls sideways inside the card, which never gets wider than the chat
  ([D397](SUMMARIZE.md#d397)).
- **A picture is known by its bytes, not its name** ([D435](SUMMARIZE.md#d435)).
  A JPEG saved as `.png`, as chat apps and screenshot tools often do, is drawn
  as the JPEG it is, here and in every preview. A file named as a picture that
  holds none is still only **Download**.
- **Read from where it is.** Nothing is copied into `.aida`. A file moved,
  deleted or replaced by a link is an empty card saying "Not available", with
  **Refresh** to read it again once it's put back.
- **Covered on a reload.** Reopen the panel or the conversation and each
  preview waits behind **👁 Show preview**; nothing is read until you press
  it ([D393](SUMMARIZE.md#d393)). Shown live in a turn, it loads at once.
- **The model doesn't read it, unless it decides to look.** It's told the
  name, kind and size only (and a picture's width and height). Tick **Let
  model see** to send a picture with your next message, or to put a file's
  path line in it; or just ask.
- **The model can look at a picture itself** ([D418](SUMMARIZE.md#d418)).
  When what you ask needs it to see one — "what's in this screenshot", "compare
  these two", "read the label in the photo" — it shows the picture with
  `see`, and the picture is sent to it in the same turn, so it answers
  having seen it. It chooses which: the chat's own pictures (attached or made)
  are listed in the tool for it to pick by path. Up to 4 pictures a call, each
  within the chat's model's own size (below), PNG, JPEG, WebP or GIF; for that
  turn only, as later turns have only the path. The card says **Sent for 1
  turn** ([D431](SUMMARIZE.md#d431)). Offered where the chat's model reads
  pictures: Claude, Codex, Gemini/Antigravity, OpenAI and Google keys, and an
  endpoint or OpenRouter model that takes pictures; not a local model. Other
  files are never sent this way; it reads a text file with a command.
- **`ready_images`: up to 100 pictures to the model at once**
  ([D429](SUMMARIZE.md#d429)). The same thing as a tool of its own, without
  showing files first: the model names the pictures it needs to look at and
  they're sent to it in that turn. From your uploads and attached pictures,
  pictures made here, and the chat's working folder, never anywhere else;
  offered wherever the chat's model reads pictures, with no tick and with
  commands off too. Each goes **as it is, never made smaller or converted**,
  so a picture past the model's limits isn't sent, and the model is told the
  limit and the picture's size:

  | Chat's model | Each picture | Together |
  |---|---|---|
  | Claude, Anthropic key | about 3.75 MB (5 MB once encoded); 8000 px a side, 2000 px when more than 20 go | 20 MB |
  | Codex, OpenAI key | 20 MB | 50 MB |
  | Antigravity, Google key | 14 MB | 14 MB |
  | Anything else (an endpoint, OpenRouter) | about 3.75 MB; 8000 px a side | 14 MB |

  The chat shows them as cards marked **Sent for 1 turn**, under "Ready for the
  model", each by its own name (an upload's original one,
  [D430](SUMMARIZE.md#d430)), and Manage → Image lists each, tagged where it came from. The
  Tools tab says whether it's offered.
- **Any size** ([D433](SUMMARIZE.md#d433)). Over 32 MB a card waits behind
  **👁 Show preview · 120 MB** even in a live turn, so a large file is read
  only when you ask; pressed, it's read whole and shown. The same goes for
  every preview: an attachment's Preview, Manage → Files, a made picture,
  and Manage → Image. A very large video is read whole before it plays.
- Offered where the chat can run commands, as `pack_files` is, and never for
  the agent's own folder.

### Downloads from a chat

Ask a chat for files — "zip up the report folder", "give me that log" — and it
calls **`pack_files`** ([D390](SUMMARIZE.md#d390)):

- **One file** comes as it is. **Several, or a folder**, come as one `.zip`
  that keeps the folders. The zip is named as you asked, after the folder, or
  `files.zip`.
- A card appears before the reply: **Download**, **Show in Files** and **Copy
  path**. While it packs, the command's card shows how far it has got. Stop
  ends it and keeps nothing.
- Kept in `.aida/downloads/` and listed in **Manage → Files → Downloads**,
  with the conversation that asked. Delete there removes the file.
- **No size limit.** Links inside folders are not followed and are listed as
  left out.
- **Never the agent's own folder** (keys, sign-ins, the token, settings): a
  path inside it is refused, and a folder holding it is packed without it.
  Uploads, downloads and run logs can be packed.
- **Offered only where the chat can run commands**: its model calls tools and
  running commands isn't off for it. The Tools tab shows it, under
  `generate_image`, with a tick that can't be clicked.

### The live mark

The dot beside the conversation picker says whether this panel is told about
changes as they happen: **●** green, live; **◐** reconnecting or polling;
**○** the agent isn't answering. Hover it for a log of what the connection
has been doing.

While the agent is stopped or restarting, the panel asks it `/health` before
each reconnect and opens the live connection only once it answers, so
`chrome://extensions` → Errors no longer fills with "WebSocket connection to
'ws://127.0.0.1:8787/ws/chat' failed … ERR_CONNECTION_REFUSED", one per
retry ([D580](SUMMARIZE.md#d580)). It reconnects as soon as the agent is back.

**Click it to refresh everything** for the open conversation. It checks the
connection, asks again to watch this conversation, and reloads:
- the conversation list;
- this conversation's name, model (provider, model, effort, Fast, cache) and
  whether it's being compacted, taking the agent's word over what the panel
  last saw ([D449](SUMMARIZE.md#d449));
- the transcript and its running turn;
- the accounts in `.aida/subs/`: an `#m2`…`#m9` record copied in from
  another PC is offered in the model picker with its ticks, and one deleted
  there is no longer offered, without restarting the agent. The hover log
  says which it picked up ([D495](SUMMARIZE.md#d495));
- the models, this chat's settings, and the tab on screen, Settings
  included;
- the bar under the chat: Compact or Stop, and Send.

In the conversation picker, **•** marks a chat that is busy: running a turn,
working as another chat's agent, or being compacted. The entry's tooltip
says which, where Chrome shows tooltips in the picker's list.

### Long conversations

- **Opens on the last 10 turns.** A turn is your message and everything that
  answers it, however long. Older turns are behind **Show earlier · N more
  turns** at the top. A scheduled ping or command isn't a turn: it's drawn
  where it happened but not counted, so a night of pings doesn't push your
  chat off the screen ([D424](SUMMARIZE.md#d424)). At most 100 messages and
  scheduled lines are drawn at once, however many pings there were. A ping
  arriving while you watch leaves the context line above the composer as your
  last chat turn measured it ([D425](SUMMARIZE.md#d425)).
- **Scroll to the top for 10 more**, as often as you like; the view stays on
  the line you were reading.
- **Nothing pulls you back down while you read them.** A reply arriving,
  another device writing or a sync redrawing the chat leaves the view where
  it is. Following resumes when you scroll to the end yourself, press the end
  dot, send a message or open another chat ([D419](SUMMARIZE.md#d419)).

### Memory

A conversation's **Memory** tab holds two lists of short lines
([D399](SUMMARIZE.md#d399)). Every ticked line goes into the system prompt of
every turn, long-term first:

- **Long-term** is shared by every conversation. Its first line is always sent
  and only you write it; it holds what the single long-term text held before.
  Every other line has a tick **per chat**: unticking one leaves it out of this
  conversation only. A new line is on in every chat until someone unticks it
  there. Stored in `.aida/memory.json`.
- **Short-term** is this conversation's own. Its first line is the summary
  **Compact** writes, always sent; the other lines have ticks. Stored in the
  conversation's file.
- **Edit** changes a line in place, with **Save** and **Cancel** where its
  buttons were; **Delete** takes two presses. A first line is never unticked
  or deleted. The summary, #smf1, has no Edit: **Compact** writes it, and
  **Refine** asks the model to rewrite it. **Add** under each list adds a
  line, ticked.
- **Length** ([D488](SUMMARIZE.md#d488)): a short-term line after the summary
  may be 10,000 characters, whoever writes it. Long-term lines and the summary
  have no limit. Every ticked line is sent whole with each turn, so a long one
  costs its length in input tokens every time.
- **Drag** a line by its grip (⋮⋮), or move it with the arrow keys, to change
  the order it is sent in; a first line stays on top
  ([D400](SUMMARIZE.md#d400)).
- **Copy to long-term** on a written summary adds it to long-term memory as a
  new line; the summary stays.
- **The model keeps memory too**, with `list_memory`, `add_memory`,
  `update_memory`, `remove_memory` and `toggle_memory`, while the tab's tick
  **Let the model keep memory** is on (it is by default). It adds short-term
  lines unless you say the memory is for every chat, and may save a fact you
  mention without being asked. It can't change either first line. A line it
  wrote says **by model**; one you added, or saved with Edit, its words
  changed or not, says **by user**, and Compact never folds it into the
  summary ([D579](SUMMARIZE.md#d579)). The model rewriting a line leaves who
  it is by. What it adds is sent from the next message on. It
  may add up to 1,000 lines a turn ([D401](SUMMARIZE.md#d401)); a list holds
  as many lines as are added ([D402](SUMMARIZE.md#d402)).
- **`toggle_memory`** lets the model tick a short-term line (`#smf2` on) on
  or off, as you would in the tab: off, the line is kept but not sent. It
  can't touch a long-term line's tick, which stays yours, or `#smf1`, the
  summary, which is always sent ([D448](SUMMARIZE.md#d448)).
- **Each line has a name**, `#lmf1`, `#lmf2` … for long-term and `#smf1`,
  `#smf2` … for short-term; the first line of each is 1. A line keeps its
  name when it is edited, ticked or moved, and a removed line's name is not
  given again, so a list can have gaps. The model sees the names and uses
  them ([D403](SUMMARIZE.md#d403)).
- **Refine**, in a chat's Memory tab, puts a line at the top of your message
  as `Refine memory #smf3:` with its text quoted, and switches to
  Conversation. Write how it should change and send; the model rewrites that
  line. It is shown on every line but `#lmf1`, while **Let the model keep
  memory** is ticked; on the summary, `#smf1`, once Compact has written it.
  The model rewrites the summary only in a turn whose message names `#smf1`,
  up to 8,000 characters or the summary's length if longer
  ([D484](SUMMARIZE.md#d484)).
- **MD | Source**, at the right of the tab's heading and of Manage → Memory's,
  says how lines are drawn: **MD** (the default) draws each as Markdown, the
  way a reply is; **Source** shows it exactly as stored and sent. One choice
  for both places, kept in this browser. Edit always opens the source
  ([D413](SUMMARIZE.md#d413)). A line longer than its box (about ten lines)
  fades at the foot until you scroll it to the end ([D426](SUMMARIZE.md#d426)).
- **Renew**, in **Settings → Cache** since [D585](SUMMARIZE.md#d585) (it
  was between the conversation's name and its arrow), gives it a new
  id upstream: a new trajectory on Antigravity, a new prompt cache key on
  Codex or an OpenAI key (the next turn then pays full price for its input
  once), a new session id on OpenRouter, by its key or an API endpoint at
  openrouter.ai ([D501](SUMMARIZE.md#d501)), and new ids for those an
  endpoint's custom headers send ([D527](SUMMARIZE.md#d527)). Greyed out for a
  model whose provider sends none ([D500](SUMMARIZE.md#d500)). It takes two
  presses: the first turns it to **Renew — press again**, and only a second
  within 4 seconds renews ([D592](SUMMARIZE.md#d592)).

### Chat Settings

The last of a conversation's tabs, **Settings**, holds the models that serve it
besides the one it chats with, kept on the conversation like its other settings
([D385](SUMMARIZE.md#d385)). **Refresh**, on the right of its head, reads them
all again from the agent: this conversation's choices, the models and the
efforts each offers, and what each line says. A model ticked on Model → Keys,
a config change or a choice made on another device shows at once
([D603](SUMMARIZE.md#d603)). The Effort beside Compact and beside Fallback has
no label of its own; its options say what it is:

- **Cache** ([D585](SUMMARIZE.md#d585)), first — the id this conversation's
  requests are cached under, as they send it: `prompt_cache_key` on Codex
  and an OpenAI key, `trajectory_id` on Antigravity, the agy conversation on
  agy ("none yet" before its first turn), `session_id` on OpenRouter, and
  any an endpoint's custom headers send. **Renew** beside it draws a new one
  (below); what it does is said under it. A model that sends none says so:
  Claude "none sent — Claude caches by prefix", a Gemini key "none sent —
  Google caches by prefix (implicit)" ([D593](SUMMARIZE.md#d593)). Overview's parameters start
  with the same: `conversation: c-…`, then `cache id: …`. How long Claude
  keeps it is the dropdown beside the effort in the Chat picker: **1h** by
  default on the models measured reading it back, or **5m**, which costs
  less to write ([D604](SUMMARIZE.md#d604)).
- **Compact** ([D592](SUMMARIZE.md#d592)) — the model that writes this
  conversation's summary. **Default** is the one it chats with; choose any
  model the Chat picker offers instead, and every compaction of it is written
  by that one, at its lowest effort: Compact, the one at 70%, and compacting
  to fit a smaller model. Its window sets the part size, so one with a bigger
  window takes fewer parts. A choice no longer offered (or its account
  switched off) is not used: the conversation's own model writes it again.

- **Image** — Default, Off, or an image model ticked on a key card; see
  [Pictures](#pictures). In a chat on Claude, an endpoint or a local model,
  Default draws nothing and only an API key's image model can draw
  ([D415](SUMMARIZE.md#d415)).
- **TTS** — a speech model ticked on a key card. Kept for reading replies aloud,
  which isn't built yet.
- **Fallback** — any model the Chat picker offers. At the conversation's first
  rate limit (HTTP 429, including a Codex sign-in at its usage limit) the rest
  of that turn runs on it at once, without waiting the limit out, from the
  round that was limited. Its **Effort**, to the right, is the rung it answers
  at: Default is the fallback model's own, or any rung it offers; another
  fallback model starts it over, and a rung the model does not offer is not
  sent ([D602](SUMMARIZE.md#d602)). The reply is
  stamped with the fallback and says "Answered by the fallback · gpt-5.5 was
  rate-limited". An overload moves it too, but only once its own retries are
  spent, and the reply says "was overloaded" ([D457](SUMMARIZE.md#d457)).
  Once per turn; the next turn starts on the conversation's own model again.
  Spent credit ("was out of credit"), a refused key or expired sign-in
  ("refused the key or sign-in") and a server error once the adapter's own
  retries are spent, or the connection lost ("had a server error"), move it
  too ([D542](SUMMARIZE.md#d542)). A round that has already written
  something is not moved, and a request refused as it stands (a 400, a
  model not offered) is not either: the fallback would be asked the same.

A choice whose model has since been unticked stays shown as "no longer ticked",
and the line under it says it isn't used.

### When a provider fails

Every provider (the Codex, Claude and Antigravity sign-ins, API keys, and
OpenAI-compatible endpoints such as OpenRouter) asks again on its own; the
turn shows the wait as a countdown on the reply ([D457](SUMMARIZE.md#d457)):

| What failed | Tries in all | Waits between |
|---|---|---|
| Rate limit (HTTP 429) | 3 | what the server asks, or 15 s, 30 s; over 10 min is said, not waited |
| Overloaded: HTTP 503 or 529, or the stream saying so (Codex's "servers are currently overloaded", Claude's `overloaded_error`, a Gemini or OpenRouter error frame) | 4 | 5 s, 10 s, 15 s, or what the server asks |
| HTTP 400, 404, 422 | 2 | 0.4 s |
| Any other HTTP 4xx or 5xx | 3 | 0.4 s, 2 s |
| No connection, or a stream that broke, came back empty or was a web page | 3 | 0.4 s, 2 s |

A failure inside the stream is asked again only while that round has shown
nothing: once its words, reasoning or a tool call are on screen, asking again
would say them twice, so the turn ends with "… stopped mid-reply — send again".
Codex runs its own tool rounds, so a later round is still asked again when an
earlier one has already spoken. Never asked again: a conversation too long for
the model, no quota or credit, a refused key, a refusal. A sign-in whose token
has expired is refreshed and sent again at once; the Claude sign-in still
limited after its tries moves to Haiku, once.

### Agents

Any conversation can be attached to another as a **subagent**. Open **Agents**
(right of Conversation) in the conversation that will ask, press **Add agent**, and
pick two things: which conversation, and which model it answers with here
("Its own model", or any the chat picker offers). That is all there is to set.
Changes on the tab wait for **Apply**; **Discard** drops them. When applying
resets the cache, the button says so ([D625](SUMMARIZE.md#d625)).

The asking conversation's model is then offered one tool, `ask_agent`, and calls
it on its own when a task fits. Each agent is named by its row — `#a1`,
`#a2`, `#a3`, the number the Agents tab shows beside it — and the model tells
them apart by the conversation's title and the first line of its instruction.
When that is not enough to choose by, it calls **`list_agents`**, offered
wherever `ask_agent` is: each agent's title, whole instruction, its own memory
(its summary so far and its notes), its long-term memory where that differs
from the asker's, and whether it is free now ([D446](SUMMARIZE.md#d446)).
Nothing is cut, however long, and it doesn't say which model each agent uses;
`ask_agent`'s description does ([D447](SUMMARIZE.md#d447)). The call runs as
an ordinary turn **in the other conversation**, with its own instruction,
skills, tools, memory and history. The question is marked "Asked by
‹conversation›" there, and only the final reply comes back. It also tells the
agent that its answer reaches the asker when it finishes
([D485](SUMMARIZE.md#d485)), and that to tell it something before then it
uses `tell_parent`. The agent's conversation shows the task alone, but keeps
the words it was sent beside it and sends those on every later turn, so the
next task's prompt starts with the one already cached
([D536](SUMMARIZE.md#d536)).

**Every hand-off goes through a handover file** ([D525](SUMMARIZE.md#d525)).
Before `ask_agent`, the asking model calls **`write_handover`** with the agent
and, in Markdown, everything it needs — the goal, the context it cannot see,
files, rules, what to send back. AIDA keeps it as
`handover/a1-<date>-<time>.md` in the asking conversation's folder and shows
it in that turn as a file card, so you can read exactly what the agent was
given (whether or not `show_files` is on). `ask_agent` then takes the
handover's id and a one-line task; without one, or with one written for
another agent, it is refused and nothing runs. The agent is told to read it
first with **`read_handover`**, part by part (9,000 characters a part for an
agy model, 100,000 for others); an agent whose model calls no tools gets the
whole handover in its message instead. A queued task keeps its handover.

- **`tell_parent`** ([D487](SUMMARIZE.md#d487)): a conversation working on
  another's task may send it a short note (at most 5 a task, 1,000
  characters each). It shows in the asker's Queue as `#msg` from the agent
  (`#a2`), never as **You**. A running turn takes it at its next round, read
  as "#a2 ("B") says, while it works on a task you gave it: …", and the reply
  shows it as **Note from #a2**. With no turn running it does not start one:
  it waits (`note · next round or with its answer`) and goes in with that
  task's answer, as one turn. × drops it; cancelling the task drops it too. A
  note from a waiting (not queued) call goes only into the turn waiting for
  it.

- **Compacted when full, or after 10 minutes idle.** When a call ends `done`,
  the agent compacts that conversation itself, as the Chat List's Compact
  does, so being asked again and again doesn't fill its window
  ([D458](SUMMARIZE.md#d458)):
  - At 70% of its window or more (the same line as the panel's auto-compact),
    right away.
  - Below that, after a **10-minute** countdown. Any turn in it cancels the
    countdown: its asker or another conversation asking it again, you typing
    in it, a scheduled task. So an agent asked again within 10 minutes keeps
    its whole context and nobody waits for a summary. After your own turn no
    new countdown starts; the panel's 70% rule applies as in any chat.
  - The Agents tab says it beside the count: `3 of 32 · #a1 compacts in 9:12
    · #a2 in 3:40`, then `#a1 compacting (idle)` while that summary is
    written, in every conversation that has it attached.
  - So do **Manage → Chat**, on the conversation's own row (`last … · idle
    compact in 9:12`, then `compacting (idle)`), and its **Overview → Now**
    (`Idle — no turn running. · idle compact in 9:12`, then `Compacting
    (idle)`) ([D476](SUMMARIZE.md#d476)). Each counts down by the second
    while it is on screen.
  - It uses the conversation's own model when the countdown runs out —
    changing the model meanwhile keeps the countdown and has the new one
    write it — or the one that last answered when it has none. The asking
    conversation gets its answer and goes on at once.
  - A task that stopped or failed isn't compacted and starts no countdown.
  - The countdown is kept in the agent's memory only: after a restart, the
    agent waits for its next finished task.
  - `"agents": { "idleCompactMs": 600000 }` in `config.json` sets the wait;
    `0` compacts right after every task.
- **On or off.** The tick beside `#a1` decides whether the model may ask
  that row. Unticked, the row stays, greyed out with its settings, and the
  model isn't offered it. The other rows keep their numbers, so with `#a2` off
  the model is offered `#a1` and `#a3`.
- **A busy agent is waited for, in its queue.** An agent running a turn of
  its own (typed, scheduled, the API: a command, say) is asked once that turn
  ends ([D577](SUMMARIZE.md#d577); it used to answer `busy` at once). The
  call's card says "In #a1's queue · 1st · waiting for ‹agent› to finish its
  turn", and the asking conversation's **Queue (n)** button, beside Compact,
  lists it: `#a1 hi · waiting · 1st for #a1`, then `answering this turn`,
  gone once answered. It has no Cancel: Stop on the asker ends the wait. A
  wait that would lead back to the asker (each waiting on the other) is
  still answered `busy`. Two more cases:
  - **Its own asker, while the task runs.** From the moment a conversation
    asks an agent until that task ends, the agent works for it (kept in the
    agent's memory only, never saved). Any other conversation asking it then
    waits in the agent's queue and goes once that task (and its summary, if
    one is due) is over ([D528](SUMMARIZE.md#d528)): its card says "In #a1's
    queue · 2nd · waiting for ‹agent› to finish ‹conversation›'s task". The
    same when the agent is being compacted: "…to finish compacting". Stop on
    the asker ends only its own wait. The Chat List
    shows "working for ‹conversation›" under its row. Its own
    asker waits instead, and goes first: asking it twice in one round runs
    the two one after the other ("Waiting for ‹agent› to finish its task for
    this conversation").
  - **Its summary, which belongs to nobody.** Once the task ends the agent
    belongs to no conversation. While its summary is written, whoever asks
    it waits ("…to finish compacting", or "…to finish its idle compaction");
    when it is done, the first to get in runs, and any other then finds that
    task running. Stop ends a wait, never the summary; no one can stop it.
- **Queued tasks: the asker doesn't wait** ([D459](SUMMARIZE.md#d459)). The
  model can call `ask_agent` with `queue: true`: the task joins that agent's
  queue, the call returns at once, and the asking conversation carries on, or
  ends its turn.
  - Each agent runs its queue one task at a time, first in first out,
    whenever it is free; conversations asking the same agent share its queue.
    There is no limit on how many wait. An ordinary (waiting) `ask_agent`
    into an agent with a queue joins the end of it too.
  - When a task ends, the agent is free at once and the answer goes to the
    conversation that queued it, always. If a turn is running there, the
    answer reaches it at its next round, at the end of that round's tool
    result, and is handled there ([D478](SUMMARIZE.md#d478)); the reply
    shows "Answer from #a2 ‹conversation› · round 12". Otherwise it arrives
    as its own line, "Answer from #a2 ‹conversation›", with a turn to handle
    it; answers waiting together go in as one line and one turn. That turn
    can queue more.
  - Example: a long task to A and short ones to B and C. B answers and the
    asker handles it (and may send B a follow-up) while A runs; C's answer,
    arriving during that turn, reaches it at its next call; A's comes when A
    is done.
  - A queued task's approval is asked in the agent's own conversation, as a
    scheduled task's is; the card says so, with a link to open it.
  - A task that failed or stopped still answers, saying so. One for an agent
    that was deleted answers that it is gone.
  - **One line per conversation** ([D475](SUMMARIZE.md#d475)): your queued
    messages, scheduled tasks' fires (`#sq`) and agents' answers (`#aq`) wait
    in the same queue. Your messages go first, then the rest in the order
    they came; **Send now** on a scheduled task goes right after your
    messages.
  - **Queue (n)** in the bar under the chat, between Selector and Compact,
    is always there and says how many wait — `Queue (0)` when nothing does
    ([D578](SUMMARIZE.md#d578)) — with `· approval` in colour when a task
    waits for one, or `· paused` after a restart. Click it to open the list
    over the foot of the chat ([D473](SUMMARIZE.md#d473)); it then reads
    **Close Queue**, which closes it, and nothing else does: emptied, the
    list stays open, reading "Queue · nothing waiting". The rows are numbered 1, 2, 3… in the order
    they go and drawn highest first, so **1, the next, is at the foot**; the
    list is as tall as the room above the bar, then its rows scroll under the
    heading, opened at the foot ([D486](SUMMARIZE.md#d486)). Pointing at a
    row opens a balloon above it with who, the whole text (up to 400
    characters) and where it is; over × or Cancel, what the button does.
    Each row: its number,
    `#sq` with the task's `#t` number or `#aq` with the agent's `#a` number,
    what it is, and where it is — sent next, waiting (and its place in the
    agent's line), running (and how far), waiting for approval, answered.
    Handled ones are behind **Show N handled**. **×** takes back your
    message or drops a scheduled fire's copy (the task stays); **Cancel**
    stops an agent task, **Cancel all** every one still pending; a cancelled
    task answers nothing. **Refresh** reads the list again from the agent.
  - **Steer or Queue** ([D478](SUMMARIZE.md#d478)). While a turn runs, the
    box beside Stop offers **Steer** and **Queue**; Enter queues. A steer
    reaches the running turn at its next round, after that round's tool
    result ("The user says, while you work: …"), and shows in the reply as
    "You · round 12"; if no round comes it is sent as its own turn. Queue
    waits for the turn to end and gets its own turn, as before. Both are
    `#msg` in the list, a steer reading `steer · next round`. A message
    sent with attachments is queued too, by path: files and picked elements
    by the lines already in the box, and a picture from Files → Uploads,
    where it was saved when attached, its line saying "saved here, not
    attached to this message: open it with show_files to look at it"
    ([D528](SUMMARIZE.md#d528)). An agent's
    answer still waiting has **×**, not Cancel: the agent has finished, and
    × only keeps its answer from being sent here (it stays in the agent's
    conversation).
    Stop on the asking conversation stops only its turn: queued tasks go on.
  - The Agents tab says `#a2 3 queued` beside the count, and the picker says
    when something waits for a conversation.
  - The queue is saved on the agent (`agent-queue.json`), so it survives
    closing the panel. **After an agent restart, every queue with anything in
    it is paused**: nothing is sent and no task starts, the one the restart
    stopped included (`stopped by restart`), and a held scheduled fire says
    when it fired. **Resume** in the list's heading sends it in order and
    restarts what was stopped first. Sending a message yourself still works
    while it is paused.
- **Up and Down bring back what you sent** ([D627](SUMMARIZE.md#d627)). In an
  empty message box, Up shows your last message in this conversation, Up again
  the one before, and Down the newer ones, back to an empty box. Once you
  change it, or click into it, the arrows move the caret as usual.
- **Queue a message while a turn runs.** The message box stays open during a
  turn, and Send becomes **Queue**: the message waits in the Queue list
  ("You · … · sent next", × to take it back) and is sent when the turn ends,
  ahead of any agent answer waiting. Text only; attachments stay for the next
  thing sent.
- **One level.** A conversation answering as a subagent cannot ask its own.
- **Never more than the asker.** It is offered only the tools the asking turn
  was offered.
- **Approvals come to you where you are.** A command the subagent wants to run
  is shown in the asking conversation, and Stop there stops the subagent too.
- **The final answer comes back, whole when it fits.** Only what the
  subagent wrote after its last command is returned; what it said between
  commands stays in its own conversation. The answer is measured against the
  room the asking conversation has left in its model's window (shared among
  agent calls running at the same time). When it fits, it comes back whole.
  When it does not, its start and end come back, the whole answer is saved as
  a `.md` file in the asking conversation's folder (`agent-replies/`), and the
  result gives the file's path with both counts (`context.replyTokens`,
  `context.roomTokens`). An answer over 30,000 characters is saved as a file
  even when it fits, because the saved transcript keeps only its start and
  end.
- **Limits** ([D414](SUMMARIZE.md#d414)): up to **32 agents** a conversation.
  At most **4 run at once on one subscription account**: codex #m1 runs 4 and
  codex #m2 another 4 at the same time. Agents on any other model (a key, an
  endpoint, a local model) are not held to 4; together they run up to 32 at
  once. A round asking more than a cap waits for its own calls to finish; a
  call from another conversation into a full account is told so, naming it.
  All optional in `config.json`:
  `"agents": { "maxAttached": 32, "maxRunning": 4, "maxRunningOther": 32, "idleCompactMs": 600000 }`
  (`maxRunning` is per subscription account; `maxRunningOther` follows
  `maxAttached` unless set; `idleCompactMs` is the idle wait before an
  agent's summary, `0` for right after every task).

**Let the model manage agents** is a tick under the tab's heading, off until you
tick it, per conversation. While it is on, the model is offered:

- **`add_agent`**: create a new conversation with a title and an instruction
  (`mode: "create"`, the default). A new one answers with this conversation's
  model. It attaches an existing conversation (`mode: "attach"`, by id or
  exact title) only when you ask for one.
- **`update_agent`**: point an agent at another conversation (it keeps its
  `#aN` name and model choice), or change the model it answers with
  (`provider` and `model`, or `own_model: true`). The model is told to change
  the model only when you ask.
- **`remove_agent`**: take an agent off this tab when you ask. The
  conversation itself is kept with its history, and the agents after it move
  up a number.

None of them renames or deletes a conversation. An agent added or changed is a
row like any other, and the model can ask it in the same turn. It is told
`already_attached`, `limit`, `missing` or `refused` rather than failing. A
subagent turn is offered none of them. Asking a name that is not attached
answers `missing`, with how to add it.

### Scheduler

A conversation can hold **tasks**. Open **Scheduler** (left of Overview), press
**Add task**, and fill in its row:

- **Prompt, Ping or Command.** A **prompt** is sent into the conversation as an
  ordinary message, answered by its own model, instruction, skills, tools,
  memory and working directory, as if you had typed it then. A **command** is
  run by the shell you pick, with no model, in a terminal window you can see —
  Terminal.app on macOS, your desktop's terminal on Linux, a console on Windows.
  What it prints is also copied back: it goes into the conversation as your own
  line, **Scheduled task ran a command**, with a card like a Rerun's that fills
  as the command runs and ends on its exit code. The window stays open as your shell when the
  command ends. The copy goes through a pipe, so a program that only draws
  colour or a progress bar on a terminal draws it plainly (D321).
  A **ping** (D366) sends its text and nothing else: no instruction, history,
  memory, skills, tools or files. It is for checking that a model answers.
  Its question and reply are still written into the conversation. An empty
  ping sends `ping`, and a row switched to Ping starts with that text.
- **Only a prompt is part of the chat** ([D394](SUMMARIZE.md#d394)).
  - **Ping and command lines are kept aside.** They show in the conversation,
    a little faded, with **Not sent to the model**.
  - **The model never reads them,** no compaction summarises them, and they
    don't count as messages or move the conversation up the list.
  - **Reply** on a ping's answer or a command's card puts the result at the top
    of your draft, so the model reads it once you send. It's the only Reply
    on those lines: the usual one that quotes the bubble is hidden there
    ([D426](SUMMARIZE.md#d426)).
  - **A prompt fills the window like a typed message.** Once it passes 70% of
    the model's window, the agent compacts the conversation, even with every
    panel closed.
  - **Compact after** ([D619](SUMMARIZE.md#d619)), a tick on a prompt's row
    just before **Then**: once the run is over, the conversation is compacted
    however full it is, so a repeating task starts each run from the summary
    instead of the whole history. Off unless ticked; not on pings or
    commands. The order is the run, then the compaction, then the next task:
    a chain waits for the summary, and when the prompt queued tasks for its
    agents, the compaction waits for their answers first. A failed or stopped
    run compacts nothing. A compaction that fails still lets the chain go on,
    and says so on the task's chip. It uses the task's own model when it has
    one, else the conversation's, as the 70% compaction does. The model can
    set it too (`compactAfter` in `schedule_task` and `update_task`), when
    asked; Manage → Tasks shows "compacts after".
- **A prompt's or ping's model** (D363), on the line under the head:
  "The conversation's model" (the default), or any model the chat picker
  offers. A chosen model is used for this task's sends only; the conversation
  keeps its own. If the chosen model is gone or no longer offered, the send
  fails with that reason on the task's chip, and nothing is sent with another
  model. A task the model adds itself (`schedule_task`) can be a prompt or a
  ping but can't choose a model: it follows the conversation's, and you can
  change it after.
  - With a chosen model, its **effort** and, on a Claude model that offers
    it, its **cache length** (1h or 5m) sit beside it (D375), as on an Agents
    row. Each starts at the default — the model's rung, and an hour's cache
    ([D604](SUMMARIZE.md#d604)) — and choosing another model starts both
    over. With the conversation's model there are none: the
    conversation's own effort and cache length are used.
- **At or Every.** **At** fires once, at a date and time to the second. **Every**
  takes a standard five-field cron line — `minute hour day-of-month month
  day-of-week`, in this machine's local time, with `*`, lists, ranges, steps,
  names and `@hourly`…`@yearly`; the tab draws what each field is, and the row
  shows the next time.
- **Next, for a chain** ([D567](SUMMARIZE.md#d567)). **Then** on any row picks
  a task set to **Next**, which has no time of its own: it runs when the task
  before it ends, done or failed, and says "After #t1 · …". A next task can
  have a Then of its own, so #t1 → #t2 → #t3 run in order. A Stop, or a
  command window closed by hand, ends the chain there; a next task switched
  off stops it too.
  - **The first task's agents count as its work** ([D584](SUMMARIZE.md#d584)).
    When its prompt has queued tasks for its agents (`ask_agent` with queue),
    the next task waits until each has answered, failed or been cancelled and
    their answers have had their turns, follow-ups those turns queue
    included. Meanwhile the next row says "After #t1 · … · waiting for 2
    agents". Agent tasks from your own messages don't hold it.
  - **A restart in the middle counts as a failure**: the next task is queued,
    held with everything else until you press **Resume**.
- **On or off.** The checkbox beside `#t1`, `#t2`… An off task does not fire on
  its time; **Send now** (or **Run now**) still sends it.
- **A description**, optional, for you only — never sent.

Rows can be put in any order by dragging their `#tN`, with the arrow keys on
it, or with ▲ ▼. The order is for display only, kept in this browser.

- **The agent sends it, not the panel.** A loop in the agent ticks every
  second, so a task fires with every panel closed; open the conversation later
  and the question and the reply are there.
- **Late is skipped, never sent late.** A time that passes while the agent is
  off or the machine is asleep, or more than `graceSeconds` before a tick, is
  missed. A task fires once per time; moving the time later arms it again. An
  Every occurrence that comes while the last is still waiting is skipped.
- **One at a time per conversation.** A fire waits in the conversation's
  Queue, the same one as your queued messages and its agents' answers
  ([D475](SUMMARIZE.md#d475)), behind a running turn, a compaction or a
  subagent call, and behind what came before it; it sends its prompt as it
  was when it fired. A command waits too, since its line goes in the
  conversation, but once its window is open the conversation is yours again
  while it runs. A fire still waiting when the agent restarts is held until
  you press **Resume** in the Queue list.
- **Commands run without asking.** The task is yours, so approve and allowlist
  modes don't ask again, as with Rerun. With running commands switched off they
  are still refused.
- **The chip shows when it last fired**, `2026-10-07 (Wed) 14:03:22`, or
  `never`. Red means the last fire failed, with the reason on hover: no model
  chosen, the provider refusing the turn, a command refused with commands
  switched off, or a window that could not open. A command that ran and failed is
  not a failed fire: its exit code is on its card.
- **Stored in `.aida/scheduler.json`**, written for its owner only.
- **Limits**, all optional in `config.json`:
  `"scheduler": { "maxPerConversation": 20, "maxTasks": 200, "graceSeconds": 60 }`.

**Let the model manage tasks** is a tick beside Add task, per conversation.
It's on in a new conversation (D394); conversations made before keep what they
had, and unticking turns it off. While it is on, the model is offered `schedule_task`,
`list_tasks`, `update_task` and `cancel_task`, and can add, read, change and
remove this conversation's tasks while it answers, for example when you ask it
to plan something and remind you, or to move a reminder to Friday.

- **Times.** The model writes times in this machine's local time; the
  instructions tell it the time now, after the cached part.
- **What it is told.** A time it can't read and a bad cron line are each
  refused with a reason, and so is a time already past for a new task. Changing
  a task to a time already past is saved, as in the Scheduler tab, and the
  model is told it won't run at it; its list marks such a task *passed*
  ([D594](SUMMARIZE.md#d594)).
- **Limits.** At most 5 tasks per turn, and the usual limits per conversation.
- **Prompt tasks** it adds are on and fire on their time.
- **Command tasks** it adds follow your shell settings for the model's
  commands. Where its `run_shell` would run that command without asking (auto
  mode, or an allowlist match), the task is saved on, shows **Switched on by
  the model**, and runs at its time. The settings are checked again then:
  tightened since, it is not run and its row says why. Anywhere else it is
  saved off and only you can turn it on, on its row ([D479](SUMMARIZE.md#d479)).
  Turning it on yourself, or changing what it runs, makes it yours. Send now is
  always yours.
- **Changing a command is decided again.** If the model changes the command,
  shell or time of a command task that is on, it stays on only where the
  settings would run the new one without asking, and is switched off
  otherwise. A new label alone leaves it as it was.
- **Reading.** `list_tasks` gives each task's whole text, its next and last run,
  its last error and whether it is running now. `list_tasks`, `update_task` and
  `cancel_task` are offered only once the conversation has a task.
- **Labelled.** Each task the model added shows **Added by the model** on its
  row.
- **Its own conversation only.** `list_tasks`, `update_task` and `cancel_task`
  reach only this conversation's tasks, and a subagent turn is offered none of
  them.

### Manage

**Manage**, beside Chat, lists everything at once, a tab for each: **Chat List**
(every conversation), **Scheduler List** (every task), **Files**, with
**Uploads** (what is in `.aida/uploads`) and **Downloads** (what chats packed
or drew, in `.aida/downloads`, [D390](SUMMARIZE.md#d390), [D396](SUMMARIZE.md#d396);
a picture or a single file packed has **Preview**, as an upload has, but not
a zip or an SVG, [D661](SUMMARIZE.md#d661)),
and **Memory** ([D399](SUMMARIZE.md#d399)): **Short-term**, first and open
by default ([D581](SUMMARIZE.md#d581)), every chat's lines **By chat** or
**All** together, newest first, where **Make long-term** moves a line to the
shared list and **Copy to long-term** copies a summary; or **Long-term**,
every shared line with how many chats leave it out and the chat a line came
from. In By chat a chat's lines can be dragged into order. **Image** shows the pictures an image model made ([D420](SUMMARIZE.md#d420)).
Each list redraws when something changes on any device, and
has a **Refresh** button at the right of its heading to read it again now
([D371](SUMMARIZE.md#d371)). On Scheduler List, **Queue** (tasks that are on,
soonest first) or **By chat** (every task, by conversation) sits at the right
of the line under the heading ([D372](SUMMARIZE.md#d372)). Each tab has its
own search box; leaving a tab empties its box, so a tab comes back listing
everything. The views inside a tab (Uploads/Downloads, Long-term/Short-term,
Queue/By chat) keep what is typed ([D412](SUMMARIZE.md#d412)).

**Chat List's dot** says what each conversation is doing: grey idle, green
running a turn, amber compacting, yellow while something waits in its queue
(hover says how many; [D624](SUMMARIZE.md#d624)), and blue while it works as an
agent for another conversation, where the line under it reads "working for
‹that conversation›" while that task runs ([D445](SUMMARIZE.md#d445),
[D458](SUMMARIZE.md#d458)).

**Tokens spent**: each row has a line, "1,241,779 tokens spent", the sum
over every reply the conversation has had, compacted ones included, so it only
goes up (the same total as the Chat tab's "· … spent"). Hover for in, out and
how many replies. A conversation on a local model counts how far its sequence
moved. A subagent's work counts on its own row. Its compactions' calls
(Compact, auto, idle, a task's) count too, and the hover says how many went
on compacting ([D620](SUMMARIZE.md#d620)). Nothing shows when nothing was
counted ([D460](SUMMARIZE.md#d460)).

**Image** ([D420](SUMMARIZE.md#d420)):
- **What's listed:** pictures `generate_image` made, still in
  `.aida/downloads`, and every picture sent to a model
  ([D428](SUMMARIZE.md#d428)): the pictures given to `generate_image` to work
  from, and those sent with `ready_images` ([D429](SUMMARIZE.md#d429)). An
  upload never sent anywhere isn't listed (it's in Files), nor are
  packs.
- **Tags:** each tile says where its picture came from, before the model or
  name under it: **Generated** (an image model made it), **Uploaded**
  (attached in a chat), **Working folder** (from the chat's working
  folder) or **Layer** (downloaded from a drawboard,
  [D440](SUMMARIZE.md#d440)). A picture made here and sent back to change it is one tile, the
  made one. A picture sent to a model sits under the chat that last sent it.
  **All · Uploaded · Generated · Working folder · Layer** above the search
  lists one kind; the search finds tags too. Pictures sent before this change aren't
  listed.
- **By chat** groups them under each chat's name, the chat with the newest
  picture first; **All** is one grid, newest first.
- **Square tiles,** as many across as the panel is wide. The picture is drawn
  whole, with a grey and white checkerboard where it doesn't reach and
  through anything transparent. Under it: the model, then
  `1536×1024 · 3:2 · 1.8 MB`. In All, the chat's name sits top left. **↗**
  top right opens the chat, **⧉** beside it opens the picture whole in a
  new browser tab ([D427](SUMMARIZE.md#d427)), and **↓** downloads it, the
  file as it is under its own name, at any size ([D432](SUMMARIZE.md#d432)).
  Each says what it does on hover. A picture whose chat is gone still has ⧉
  and ↓.
- **Pictures load as you scroll:** a tile reads its picture when it comes
  within a screen of the view, as a small thumbnail. Nothing is kept, so
  opening the tab or Refresh reads them again.
- **Click a picture** to see it whole, with **↗ Open chat**, **⧉ Open in
  new tab** and **↓ Download** top right. Esc, ✕ or a click outside closes
  it.
- **No Delete here.** Manage → Files → Downloads still has it.
- **Drawboard,** beside Refresh, opens the drawboard in a new tab
  ([D440](SUMMARIZE.md#d440)): see Drawboard below.
- **Size:** width and height are saved with each new picture; one made before
  that is measured from its file.

- **Order.** Conversations with a turn running come first, then the one chatted
  in most recently. That is the time of its last message, not of its last
  change, so renaming a conversation or changing its model doesn't move it up.
  The "last …" time on each row is that time too. The Chat tab's conversation
  picker and the Agents tab use the same order.
- **Compact** summarises a conversation without opening it. It is greyed out
  while a turn runs in it, when it has no messages, and when everything in it
  is already in the summary. Hover it to see how often and when it was last
  compacted, and how many messages came in since. While a summary is being
  written, the button is its Stop.
- **A conversation too big for one request is compacted in parts**
  ([D434](SUMMARIZE.md#d434)). Past the model's window (a turn that read a
  large file can take it past a million tokens), it's divided in two at the
  turn nearest the middle: the first part is compacted, then that summary
  with the second part. A part still too big is divided again, and a model
  that refuses a part as too long has that part divided and asked again.
  It's kept only if every part is done, up to 32 parts. This applies to every
  Compact: the button, this list, and the automatic one.
- **A summary that ends early is asked again in parts**
  ([D451](SUMMARIZE.md#d451)). Summarising a long run of commands, a model
  may carry on the work instead and try to run the next one; the request
  offers no tools, so the reply ends empty. The transcript now goes as a
  record not to carry on, and a part that still ends empty is divided and
  asked again, up to three times. The error then says why it ended, in the
  provider's words.
- **× deletes** a conversation. It sits at the right end of the chips line,
  asks first, and is greyed out while a turn runs and for the last
  conversation.

**Net Proxy** ([D588](SUMMARIZE.md#d588), planned in
[docs/net-proxy.md](docs/net-proxy.md)) has two halves, each its own
sub-tab, **Outgoing** and **Incoming**, laid out as Models is
([D621](SUMMARIZE.md#d621)): every block is a card that folds, its state in
its header (a dot and a few words: "On · SOCKS5h 192.168.0.230:8788",
"Listening on 0.0.0.0:8788", "No rule"), so a shut card still says what it
is doing. Each card remembers whether it was open, and the tab remembers its
sub-tab, in this browser. The **On** box in a header saves at once, on what
was saved before; an edit not yet saved stays as it is. Neither half asks
for a user or password. It can be read and changed from any signed-in panel,
the web panel's too. It is kept in `.aida/net-proxy.json`.

- **Outgoing** (cards: Proxy, No proxy for, What it covers) sends AIDA's own requests through a proxy: models, sign-ins
  and their refreshes, model lists, pictures and speech, downloads, skill
  installs, and agy. Choose **Kind** (HTTP, HTTPS, SOCKS5, or SOCKS5 with
  names resolved by the proxy), then the address and port.
  - **No proxy for**: what goes direct. It starts with this PC, the private
    blocks and `.local`.
  - **Also for commands it runs**: tick it and shell commands that read
    `HTTP_PROXY` / `HTTPS_PROXY` (curl, git, npm…) go through the proxy too.
  - **Check** asks `https://www.google.com/generate_204` through the proxy
    once and says what happened.
  - It does not apply to Chrome, the extension or the Electron apps. Proxy
    variables this PC already sets are left for agy while Outgoing is off,
    and replaced while it is on.
- **Incoming** (cards: Listener, Who may connect, Firewall, Set up the
  other PC, Recent) makes this PC an HTTP and SOCKS5 proxy, on port 8788 by
  default, for other PCs.
  - **Whitelist** says who may connect: `network` (every private address:
    LAN, Wi-Fi, Tailscale; the default), `*`, an address, a block or a span.
  - **Blacklist** blocks callers even when the whitelist lets them in.
  - It never connects to this PC itself. With **Allow any port** unticked,
    it serves ports 80 and 443 only.
  - **Recent** lists the last 50 connections: who, the host and port, and
    why one was refused.
  - On Windows, switching it on asks (through Windows' own prompt) for a
    firewall rule for the whitelist on Private networks. Switching it off
    removes the rule. The Firewall line says what the firewall does with the
    port, with Add, Update or Remove.
  - On macOS it offers Allow node. On Linux it shows the lines to run.

**MCP** ([D613](SUMMARIZE.md#d613)) is AIDA as an MCP server: other programs
(Claude Code, Codex, Claude Desktop, a Claude or ChatGPT connector) use AIDA's
tools. Its sub-tabs are **As MCP Server** and **As MCP Client** (greyed out:
not built yet, D614), and each block is a card that folds, as Net Proxy's
are ([D621](SUMMARIZE.md#d621)): Waiting for your OK, This PC, Tunnel
settings, Quick tunnel and Named tunnel. A tunnel's header has its state and
host and its **Start** or **Stop**, so it starts without opening. It can be
read and changed from any signed-in panel, the web panel's too, tunnel URLs
and cloudflared's output included. Everything is kept in
`.aida/mcp-server.json`, none of it in `config.json`.

- **This PC**: an **On** box for the agent's own `/mcp` and the stdio
  server, with the stdio line, the `claude mcp add` line and the HTTP
  address to copy.
- **Cloudflare tunnel**: the same tools from anywhere, through a URL with a
  secret in it. The tunnel reaches an MCP-only listener on `127.0.0.1:8789`
  (the **Port** box changes it), never the agent's own port.
  - **Quick tunnel**: Start gives a `https://….trycloudflare.com/mcp/<secret>`
    address to copy, and a `claude mcp add --transport http` line. The address
    and the secret are new every time it starts.
  - **Named tunnel** (optional): your own tunnel on your own domain. Create it
    in Cloudflare (Zero Trust → Networks → Tunnels) with a public hostname
    whose service is `http://127.0.0.1:8789`, then paste its token and the
    hostname. Its address stays the same; **New secret** cuts off the old URL.
  - Both can run at once, each with its own secret.
  - **What a tunnel client may use**, off by default: **Browser** (list
    tabs, read pages, open URLs in your signed-in Chrome) and **Shell** (Off,
    Ask me, Automatic; never more than your own shell setting).
  - cloudflared is not installed by AIDA: when it is missing, the tab shows
    the line that installs it.
- **Waiting for your OK** lists commands an MCP client asked to run under
  Ask me, with Allow and Deny; Manage and the MCP tab show how many wait.
  The card shows only while one waits, and opens itself when a new one
  arrives.
- Using other MCP servers' tools from AIDA (an MCP client) is planned
  ([PLAN.md](PLAN.md), D614), not built.

**Tunnel** ([D649](SUMMARIZE.md#d649)) is this web panel from anywhere,
through Cloudflare. It is apart from MCP's tunnels above: its own listener on
`127.0.0.1:8790` (the **Port** box changes it), its own secrets, its own
`.aida/tunnel.json`, and all four tunnels can run at once.

- **In the extension only** ([D650](SUMMARIZE.md#d650)): the web panel does not
  show this tab, through a tunnel, on the LAN or on this PC, and the agent
  refuses it there (`token_required`). MCP's tab stays on the web panel. So
  copy the link before you leave: away from this PC you can neither read it nor
  stop the tunnel from the tab.
- **To use it**: set the web panel's password (the extension's Options → Web
  access), press **Start**, open the **Link** once in each browser, and sign
  in. The browser is remembered for 180 days; the sign-in lasts 12 hours, as
  on the LAN.
- **Quick tunnel**: no account; a new `https://….trycloudflare.com/open/<secret>`
  link every time it starts.
- **Named tunnel** (optional): a fixed address on your own domain. Create a
  tunnel in Cloudflare (Zero Trust → Networks → Tunnels), not the one MCP
  uses, with a public hostname whose service is `http://127.0.0.1:8790`, and
  paste its token and hostname. **New secret** cuts off the old link and every
  browser it let in.
- **Without the link every address is a bare 404**, the login's too, so a
  stranger can neither see it nor lock it with wrong passwords. Past it, a
  caller is another machine, as on the LAN: no pairing, no password change, no
  `/mcp`, no bridge, no token.
- **The chat API** (`/api/`) takes the agent's token through a tunnel, not the
  password.
- **Whoever has a link and your password has the whole panel.** With your
  shell on Automatic that includes running commands on this PC.
- Chat streams as it does at home. Through a quick tunnel a command's live
  output may wait until it ends, and Cloudflare's free plan stops an upload at
  about 100 MB.
- A tunnel starts only when you press Start, and stops with the agent: after a
  restart, start it again from this PC or your own network.

> **A GPU device loss poisons the process.** Seen once with Qwen3.5 on Vulkan:
> after `ErrorDeviceLost`, every later turn failed instantly with "Eval has
> failed" until the agent was restarted. A failed generation now disposes the
> model so the next turn reloads it, which recovers without a restart.

`openai-compat` speaks the common `/v1/chat/completions` SSE shape, so one adapter covers self-hosted gateways, local runtimes, internal proxies, and any vendor shipping a compatible endpoint — **DeepSeek and Gemini both work through it with no new code**:

```json
{
  "deepseek": { "type": "openai-compat", "baseUrl": "https://api.deepseek.com/v1", "model": "deepseek-chat" },
  "gemini": { "type": "openai-compat", "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai", "model": "gemini-2.0-flash" }
}
```

Keys go in `AIDA_PROVIDER_DEEPSEEK_KEY` / `AIDA_PROVIDER_GEMINI_KEY`. A misconfigured provider is reported by `GET /providers` rather than stopping the agent from starting.

This adapter **does** map tool use, onto the OpenAI function-calling shape, and
runs the tool loop itself so the chat route stays free of vendor message
formats. Support is declared per *model* rather than per adapter — one endpoint
serves models that differ — and is recorded from what the vendor's API reports,
not from a card. A model with no `tools: true` in the catalogue is offered none,
because a model handed tools by an adapter that drops them describes commands in
prose instead of calling anything.

### Drawboard

A drawing page on the agent, at **`http://<agent>/drawboard`**, or **Manage →
Image → Drawboard** ([D440](SUMMARIZE.md#d440); the design is
[docs/drawboard.md](docs/drawboard.md)). Behind the web password, as the web
panel is, so set one first (Options); from the extension it asks for it once
in that browser. From a tablet, open `http://<agent's address>:8787/drawboard`
(with `"host": "0.0.0.0"`): signed out, it shows the login
([D442](SUMMARIZE.md#d442)). Made for a pen and fingers first: an iPad in Chrome with an
Apple Pencil, a Samsung tablet in Chrome with an S Pen. A mouse works too.

**All three steps are built** ([D440](SUMMARIZE.md#d440),
[D441](SUMMARIZE.md#d441)): the board and its layers; **Conversation**, the
chat itself; **Generator**, picture generators; and **Made**. How it looks
is [D628](SUMMARIZE.md#d628)'s.

- **Chat** is the panel's own chat, alone (no other tabs, no New or
  Delete, no Page, Tabs or Selector): its picker chooses the conversation,
  and so the board. Attach (files, images), Send and Compact are there.
  **Export → Add to the chat**, at the top, attaches the board, as one
  picture, to the message. The conversation's name there changes it too.
- **What goes with each message:** the ticked layers and masks, rendered at
  the board's size as the board changes, and the Generator sections that are
  on. The agent adds them to every turn of that conversation, so a message
  from the side panel takes the board too; there, a line under the text box
  says "Drawboard: 2 generators · 2 ticked" and opens the board. On the board,
  the line says "Goes with your message · 2 layers ticked" over a chip a
  generator, `#1 Portrait ×3` (its model in the tooltip): tap it to turn the
  generator off, hold it to open it.
- **Generator:** **+ Add generator**; each has an id (`#g1`, `#g2`…), a name, an image model (any
  picture model ticked on a key), its own prompt (the model reads it and
  writes the prompt it sends), that model's parameters (ratio, resolution,
  quality, format, transparent background) and how many pictures, 1–4.
  Every generator on draws at once when the model makes a picture: four
  generators of two make eight. One that fails (a rate limit) is said; the
  rest are kept.
- **Masks to the model:** each ticked mask goes with its name and
  description. One mask on a model that takes masks goes as the mask;
  otherwise each goes as its own guide picture. Never merged.
- **Made**, along the foot: every picture made for the board (the Tray),
  newest first; All, Pictures, Layers, Edits or SVG. Layers is what Split
  cut out, by Keep my pixels or Fill in what is hidden, each part called
  what it is ([D631](SUMMARIZE.md#d631), [D633](SUMMARIZE.md#d633)); from
  splits made since. A tap shows its id (`#ti1`,
  `#ti2`…), its generator and model, size, time and cost, the prompt used,
  the layers it was made from, **Put on the board** (fitted, centred), **In
  the chat**, and ⋯ (open, download, remove).
- **Who draws** ([D653](SUMMARIZE.md#d653)): the list at the top right, of
  what is ticked in Model → Keys: Nano Banana 3 on a Google key, or OpenAI's
  Sunburst and Flare (2.6 and 2.5) on an OpenAI key. It is for **Create**,
  **Edit this layer only** and an SVG from your words (2.6), and is kept on
  the device; a dialog can take another for once. Maps, splitting, an SVG of a
  picture, splitting and reading its words are Nano Banana 3's; an SVG of a
  picture is 2.6's too since D668. Generators have their own model.
- **Effort and Quality** beside it ([D656](SUMMARIZE.md#d656)), for the model
  chosen, kept on the device for each model: Nano Banana 3's effort (minimal,
  medium or high; medium as before), and Sunburst's and Flare's effort
  (Default, low, medium, high; 2.6 only) and quality (low to max; medium as
  before). Prices on the buttons follow the quality. Create's row has the
  same lists, for a phone, where the top ones are hidden; each dialog's
  **Drawn by** row has them too, for that once; and each generator has an
  **Effort** row, and xhigh and max in its **Quality**.
- **⟳** beside it reads the board, the conversations and your keys again: a
  model ticked since is in the list. What you changed is saved first, and the
  view and tab stay; Undo starts empty. While something is being made, or
  waits for Keep, only the keys are read. A key's own list of models is
  Refetch's, in Model → Keys.
- **Create** ([D628](SUMMARIZE.md#d628)): things the model chosen makes of the
  board, or of the chosen layer. Nothing is sent but by the black button,
  which says about what it costs. What comes back is shown over the picture,
  with a line to drag for before and after: **Keep** makes it a layer,
  **Discard** leaves the board as it was, and either way it stays in Made.
  The side is made wider or narrower by dragging its left edge, 280 px to
  half the window, and kept on the device; a double-click puts it back
  ([D630](SUMMARIZE.md#d630)). Every control says what it is in a balloon
  on hover; on a tablet, hold it half a second. Create lists what fits the view: in 3D, Relight
  and Shadows alone, in the lights set there; in Flat, the rest too. Each
  view opens on the card last open in it.
  Pictures are dragged and dropped ([D630](SUMMARIZE.md#d630)): a Made
  picture onto the board (where it lands) or into the chat; a layer, by its
  picture in Layers or moved on the board, into the chat, attached to your
  message; a picture in the chat onto the board, or **To the board** under
  it; a file from your computer onto the board; and, by mouse, a layer or a
  Made picture out to another app as a PNG. By finger, pull a Made picture
  up out of its strip; hold over the Chat tab to open it.
  - **Resize:** the board made another shape, and its empty part drawn to
    match. Your picture is not touched.
  - **Sketch:** a rough drawing made into a finished picture, in a style.
  - **Map to 3D:** a scene painted in flat colours, each named (grass, water,
    houses), made into a real place, which can open in 3D.
  - **Edit words:** the words in a picture, found and typed over. **Add
    words:** drawn in as typed, then checked. **Translate:** up to six
    languages at once. Only what changed is kept, as a layer over your
    picture.
  - **Stickers:** a thing cut out, given an edge, free: on the board, as a PNG
    or an SVG for a cutting machine, or all on a sheet. Or drawn from words.
  - **Wrap:** a logo or words bent round a thing as you move them, free; then
    blended in.
  - **Relight:** another time of day and weather; in 3D, the picture finished
    in the lights you set there.
  - **Split → Find them** ([D630](SUMMARIZE.md#d630)): beside "Objects, if
    you want to name them", the chat's own model looks at the picture and
    fills in what is in it, to change before splitting. Nothing is added to
    the chat. Not offered for a model that takes no pictures.
  - **Shadows** and **Reflect**, for a thing that is cut out or drawn round
    with the lasso: the shadow it would have where you put it, or the thing
    made of glass, a mirror, water or metal.
- **The drawboard from the chat** ([D452](SUMMARIZE.md#d452)): tick
  **Drawboard** in Chat → Tools (off until ticked) and the model can
  - **read** a board with `board_read`: this conversation's, or another
    conversation's by its id or its title (read only; a title that matches
    none or several lists those with a board, [D662](SUMMARIZE.md#d662));
    the whole board, a part (layers,
    Tray, generators, size) or one item by id (`#l003`, `#ti5`, `#g2`), and
    with `see` look at a layer's or Tray picture's pixels. It sees the
    groups, each picture's maps, and the lamps;
  - **change** this conversation's: `board_layer` (name, eye, tick,
    opacity, where it is, size, turn, a mask's colour and description, its
    place in the order, into or out of a group, delete; a text layer's words,
    font, size and colour; a shape's look; a group with all it holds),
    `board_add` (a drawing layer, a mask, text, a shape, a group, or a Tray
    picture: it answers the new layer's id; [D453](SUMMARIZE.md#d453)),
    `board_generator` (add, change, remove), `board_size` (larger only, once
    sized), `board_tray` (take a picture out), `board_place` (a Tray picture
    onto the board) and `board_tick`;
  - **draw** with the board's own tools, `board_draw`
    ([D454](SUMMARIZE.md#d454)): brush strokes (pen, pencil, marker,
    airbrush), the eraser, shapes (line, rectangle, ellipse, arrow; outline
    or filled), fill, and a lasso outline filled in (on a mask, it marks the
    area); and **export** with `board_export`: the board as it looks, or one
    layer, as a PNG kept in Manage → Image (Layer), its path back to the chat;
  - with Nano Banana 3 ticked on a Google key, **split** a picture into layers
    with `board_split` (the board must be open) and make its **maps** with
    `board_maps` ([D622](SUMMARIZE.md#d622)). Like `generate_image`, these are
    paid for and not asked about each time. The 3D view and its lamps are
    moved by you only.
  - These changes hold with the board closed; an open board shows them
    within a few seconds, and undo takes them back. A text layer, and a
    picture that isn't a PNG, are drawn by the board when it is next open.
    Drawing and exporting need the board itself: with it open, the chat
    waits up to 15 s and says what was done; closed, they wait for it to open.

- **One board per conversation,** chosen in Conversation (every conversation
  is listed; one without a board starts one). It opens the board last used.
  Saved on the agent as you draw (`.aida/drawboards/<conversation id>/`): a
  small status says Saved, Saving… or Not saved and why. A board stays when
  its conversation is deleted.
- **Tools,** left (on a phone, along the bottom), each with its key in its
  hover text: brushes (**round pen**, **pencil**, **marker**, **airbrush**;
  what the pen's pressure changes, width, opacity or both, is set per brush;
  a smoothing slider), **eraser**, **lasso** (its area becomes a new mask),
  **object placement**, **fill** (the chosen layer's own area), **shapes**
  (line, rectangle, ellipse, arrow; outline or filled), **text**, the
  **eyedropper**, **zoom**, undo and redo, and two switches
  ([D632](SUMMARIZE.md#d632)): **grid** (G) and **rulers** (R), in board
  pixels, seen over the board and never part of it; the rulers mark the
  chosen layer's span and where the pointer is. **Fit** (0), the last
  button in the zoom bar, fits the whole board to the screen; in 3D, where it
  is the bar's only button, it puts the camera back in front of the board
  ([D635](SUMMARIZE.md#d635)). Size goes from 1 px to the chosen
  layer's width. The colour: a palette, recent colours, a full picker with a
  hex box, the eyedropper.
- **Pens and fingers:** once a pen has touched the board on a device, a
  finger never draws there: one finger pans, two pinch to zoom, a two-finger
  tap undoes, a three-finger tap redoes. Until then a finger draws. A palm
  resting while the pen draws is ignored.
- **Layers:** each has an id, `#l001`, `#l002`…, never given
  again. A row shows its picture, id and name (tap the name to rename), its
  eye, its tick (what will go to the model, from step 2), and its opacity.
  Drag its grip to move it. **+ Layer** and **+ Group** are over the list,
  + picture and + mask with the tools. With **Move and choose**, the bar under
  the canvas has the chosen one's opacity and size.
- **Groups** ([D622](SUMMARIZE.md#d622)): **+ Group** puts the chosen layer in
  one; drag a row onto a group to put it in, between rows to place it; ▾
  folds it. A group is hidden, moved, sized, turned, ticked, duplicated,
  ungrouped and deleted as one thing, and groups go inside groups. With
  object placement, a tap chooses the outermost, the next tap what is inside;
  Esc lets go.
- **SVG** ([D622](SUMMARIZE.md#d622)): + picture takes one and makes its
  groups, text, shapes and pictures layers; what is unsafe in it is left out
  and said. **Export → Save as SVG** saves the board (a group's ⋯, the group) as one: kept on the device
  and in Manage → Files → Downloads. Text and shapes stay sharp at any zoom;
  a shape is a layer of its own, changed later with the shapes tool.
- **Split into layers** ([D622](SUMMARIZE.md#d622)): on a picture's ⋯ menu,
  with Nano Banana 3 ticked on a Google key. **Keep my pixels** finds the
  objects, you tap the ones you want, and each becomes a layer, with what was
  behind them filled in; **Fill in what is hidden** has the layers drawn
  again and shows them first. The price is on the button. A cut-out can be
  split again, as deep as **Levels** allows (3, or 1 to 6).
- **3D** ([D622](SUMMARIZE.md#d622)): **[ Flat | 3D ]** above the board, or the
  3 key. Pictures get their shape from maps Nano Banana 3 makes (it asks
  first, with the price) or that you drop in: a picture and its maps dropped
  together are sorted. Drag to turn, right-drag or two fingers to pan, scroll
  or pinch to zoom, W A S D Q E to fly. The **3D** tab has the maps, what is
  shown, and how the shape is made. Text and drawings stand as flat cards.
  Under **Light**: Relight darkens it all, Sun and up to eight lamps light it,
  and Shadows has things cast them, live as you move anything. A lamp's
  light reaches as far as the scene is deep, so a scene pushed back with
  Distance is lit as it was in front ([D638](SUMMARIZE.md#d638)). Relight,
  Sun and Shadows in the bar under the canvas are the same as in the 3D
  tab: moving one moves the other ([D639](SUMMARIZE.md#d639)). Each light
  in the 3D tab has its own **Brightness**, **Reach** (how far its light
  goes) and **Shadows** (how much of the Shadows it casts), and an eye to
  hide it: a hidden light gives no light and has no ball. **Remove light**
  is in the chosen light's row, or press Delete ([D640](SUMMARIZE.md#d640)).
  **Finish the light** has the model chosen draw the picture in that light.
  Tap a lamp or an object for its handles; what is moved in 3D is moved in
  Flat. A move that would throw it far off the board, or make it over 10
  times bigger, stops where it was fine and says why; an object's arrow
  along depth is not shown while it points almost at you (turn the camera,
  or use Distance) ([D637](SUMMARIZE.md#d637)). The bar above the canvas
  has its **Distance**, and **Back to its place**, which also brings a
  whole picture that is off the board back on it. Flat shows no light until **Keep as layers** (a nested group of
  pictures) or **Keep as a picture**; what it was made from is hidden.
  **Samples** in the 3D tab has six scenes with their maps ready.
- **With Nano Banana 3** ([D622](SUMMARIZE.md#d622)), from a layer's ⋯ menu:
  **Make maps**, **Make SVG** (it comes back as a group of layers) and **Edit
  this layer only**. Each says about what it costs before it is asked for. A
  generator on it can make SVGs too: **Output**.
- **Masks:** a mask is a layer drawn on with the same tools, shown half
  see-through in its own colour (changeable on its row), with a name and a
  description of what is to happen there.
- **Object placement:** each layer shows its number on the board; tap one
  to choose that layer, drag it to move, a corner to size, the knob above to
  turn, or two fingers on it. A picture placed (+ picture) is fitted
  inside the board, centred; the first one on an empty board sets the
  board's size. A placement mask outlines every placed picture and text with
  its number.
- **Text** is a layer of its own, changed by tapping it with the text tool:
  words, size, colour and font (four built in, and fonts you upload, kept in
  `.aida/fonts/` for every board).
- **The board's size:** behind the last button at the left, W × H, with a
  ratio to keep (and Levels); or drag the
  right or bottom edge or the corner. It only grows; cropping isn't in this
  version. Zoom and pan are the view only.
- **Undo** has no limit, for the board, while the page is open; a reload
  starts with none.
- **Export → Save as PNG** downloads the visible layers (not the masks) as one picture, and
  **↓ Download this layer** (a row's ⋯) one layer. Both are kept in Manage →
  Image under **Layer**.

### Known hosted endpoints

Two vendors need no `baseUrl` — they are presets in
[api-catalog.js](agent/src/providers/api-catalog.js), so naming one is enough:

```json
{
  "openrouter": { "type": "openai-compat", "catalog": "openrouter" },
  "agnes":      { "type": "openai-compat", "catalog": "agnes" }
}
```

OpenRouter offers eight models in the panel: DeepSeek V4.1 Flash 1214 (the
default), DeepSeek V4.1 Flash 1017, DeepSeek V4 Pro 0813, Amazon Ergo and Amazon
Ergo (TEE), Qwen4 35B A3B and its TEE twin, and Qwen4 Max, with their prices as
read on 2026-12-15
([D608](SUMMARIZE.md#d608), [D609](SUMMARIZE.md#d609), [D641](SUMMARIZE.md#d641)); write `model` yourself to reach any of the other
440-odd. Switching model in Models → API takes effect on the next
message — no restart, because nothing is resident for a hosted provider.
A tick for a model the list has since dropped is left out, so the rest still
save ([D636](SUMMARIZE.md#d636)).

### Endpoints you add

Models → API → **Add an endpoint** takes any OpenAI-compatible
`/chat/completions`: a name, the URL, a key and the model id. The URL is kept
in `.aida/endpoints.json` and the key in `.aida/keys/<id>`, never in
`config.json` ([D251](SUMMARIZE.md#d251)).

- **Name and id.** The name is what the endpoint is shown as, and can be
  changed at any time from its edit chip. The id is made from the name once, at
  Add (`Company GPT` becomes `company-gpt`, with `-2` on a clash), and never
  changes: the key file, `AIDA_PROVIDER_<ID>_KEY`, the Chat ticks and every
  conversation, agent and task bound to it go by the id. An endpoint added
  before names had no name and is shown by its id
  ([D377](SUMMARIZE.md#d377)).
- **Custom headers.** Optional JSON, such as `{"X-Tenant": "acme"}`, added to
  every request, Test included. A header named like one AIDA sets
  (`Authorization`, `Content-Type`) replaces it. `Host`, `Content-Length` and
  the other connection headers are refused. Values have to be printable ASCII
  on one line; at most 20 headers and 8 KB. They are stored beside the URL and
  shown in the edit form, but `/providers` and the logs only say how many.
- **The conversation's ids in a header** ([D527](SUMMARIZE.md#d527)). A value
  may hold `{{ conversation.<key> }}`, for example
  `{"X-Session-Id": "{{ conversation.routerSessionId }}"}`. The keys are
  `routerSessionId` (the session id OpenRouter gets: made for every new
  conversation, and the conversation's id for one made before), `trajectoryId`,
  `promptCacheKey` and `id` (the conversation's own). It is filled in on every
  request of the conversation, compactions included; with no conversation
  (Test, a gateway call) that header is not sent. Any other key is refused on
  Save. **Renew** gives the conversation new ones of those its headers send,
  `id` aside, and the endpoint's row says "sends conversation ids".

### API keys (Model → Keys)

The **Keys** tab holds API keys, as many as you like, from three vendors:
**OpenAI** ([D379](SUMMARIZE.md#d379)), **Google AI Studio**
([D380](SUMMARIZE.md#d380)) and **OpenRouter** ([D416](SUMMARIZE.md#d416)).
Add key asks which. Each key is one provider in the Chat picker, its cards
grouped under its vendor.

**OpenRouter keys** (`sk-or-v1-…`) are checked with OpenRouter's `/key`, and
the card lists every model OpenRouter serves (about 720), searchable and
filterable by type.
- **What can be ticked:** a model whose output is a picture, or a model whose
  only output is text. Every other model (embeddings, speech, transcription,
  video, rerank, `decisions`, and text models served only in batches) is
  listed with its box off and the reason on hover.
- **A ticked text model** is offered in the Chat picker and chats through
  OpenRouter with the key (the OpenAI-compatible adapter, with OpenRouter's
  session id and cache breakpoint).
- **A ticked picture model** is a chat's Settings → Image choice, and draws
  through OpenRouter's Images API (`POST /api/v1/images`). Each picture
  model lists the parameters it takes, and `generate_image` offers it only
  those, with only its values; a transparent background is the model's own
  where it lists one, otherwise drawn on green and cut out. What the picture
  cost comes back on its card.
- **Its credit** on the card ([D660](SUMMARIZE.md#d660)): what is left of the
  key's spending limit, or that it has none, and what it has used, as
  OpenRouter's `/key` said at the last check ("$0.25 left of its $1.00 limit ·
  $2.25 used"). Refetch reads it again.
- **Prices** on each row are OpenRouter's own, from its list when the key was
  last checked: in, cached, cache write and out per 1M tokens, and a picture
  model's picture output; the rest (a request, a web search, reasoning) on
  hover. Refetch models reads them again.
- No Fast switch: OpenRouter has no priority tier of its own.

**Google AI Studio keys** (`AIza…`, or the newer `AQ.…`) are answered by the
Antigravity adapter at the public Gemini API
(`generativelanguage.googleapis.com`, the key in `x-goog-api-key`), billed to
the Cloud billing account linked to the key's project — where a Google AI plan's
monthly credits go first — not to an Antigravity sign-in. The card lists every
model Google gives the key, with Google's own name on hover. It notes that a
project with no billing runs on the free tier,
where Google may use prompts to improve its products. An API key can't read the
credit balance or which billing account it lands on.

A Google card also has **Fast**, which asks for Google's priority tier
(75–100% above standard, a preview feature). Google may run the turn at
standard anyway; the card says when it did. And **Keep these requests out of
the project's AI Studio logs**, on by default, sends `store: false`; switched
off, the project's own logging setting decides ([D383](SUMMARIZE.md#d383)).

On Gemini 3 and later, the Chat effort control (minimal, low, medium, high) is
sent as Google's `thinkingLevel`; with none chosen the model uses its own, and
2.x and Gemma models think on a dynamic budget. Each model offers the rungs
Google lists for it: **xhigh** on Gemini 4 Hydrogen and Neon, no minimal on
Gemini 4, 3.8 Flash or 3.1 Pro, and low and high alone on 3 Pro. A rung a
model doesn't take, kept by a conversation from another model, sends none
([D532](SUMMARIZE.md#d532)).

Prices are Google's, read on 15 Dec 2026: Gemini 4 Hydrogen $1.50 in, $0.075
cached, $7.50 out per 1M tokens (on the free tier too), Neon $3 / $0.15 /
$15, Carbon $4 / $0.20 / $20. Argon is deprecated: from 15 Dec Google sends
it to Carbon and bills it as Carbon, which its price says. Gemini 2.5
Flash-Lite is off the page and shows no price. A key whose list predates
Hydrogen or Neon shows them after **Refetch models**
([D532](SUMMARIZE.md#d532), [D642](SUMMARIZE.md#d642)). A model Google calls legacy,
retired or no longer available to the key is marked so on its row, with
Google's message on hover ([D382](SUMMARIZE.md#d382)).

The Models tabs read **Subs, API, Keys, Local, Web**: Keys sits beside API,
both paid for by the token ([D531](SUMMARIZE.md#d531)).

**OpenAI keys** — one per API organization or project. Each key is its own
provider in the Chat picker (`key · <name> · openai/<model>`), answered by the
Codex adapter at `api.openai.com/v1/responses`. A key is billed to its API
organization — where a Pro plan's monthly API credits go — not to your ChatGPT
subscription, and it doesn't use up Codex limits.

- **Add key:** a name and the key. The agent checks it with
  `GET /v1/models` (free) and keeps it in `.aida/keys/<vendor>-<name>.json`, mode
  0600. The panel only ever sees `sk-…` and the last four characters.
- **Models:** every model the key lists, newest first, with a tag saying what
  it's for (chat, image, embedding, audio…), a search box, and beside it a type
  filter listing each type the key has with its count ("chat · 40"), to show
  one type at a time, alone or with the search ([D388](SUMMARIZE.md#d388)). The
  search matches the model id, its type and its name; its hint opens above
  the row, at the right, clear of the list ([D531](SUMMARIZE.md#d531)). Nothing is
  offered in Chat until you tick it. The tag is a hint only: a model that
  can't chat answers with OpenAI's own error.
- **Effort:** every ticked model has the Chat effort control, sent as
  `reasoning.effort`, with the rungs its own page lists
  ([D643](SUMMARIZE.md#d643)): **max** on GPT-6.3 Astra, GPT-6 Astra, GPT-6.1
  Sol and Terra, GPT-6 Sol and Luna and GPT-5.6; low to xhigh on GPT-6.2 Astra
  and Sol; none only where the page lists it, and then sent as `none` rather
  than left to the model's default. Any other model offers none to xhigh
  ([D599](SUMMARIZE.md#d599)); a rung a model refuses is asked once more at
  the nearest it lists. With none chosen a key runs at medium. Until
  [D587](SUMMARIZE.md#d587) only the key's first ticked model had it.
- **Enabled:** the box in front of the key's name
  ([D589](SUMMARIZE.md#d589)), ticked for a new key and for every key added
  before. Untick it and the key's models are not offered in Chat, Agents,
  the Scheduler or a chat's Settings (pictures and speech), its dot turns
  grey and its line reads "Disabled · not offered in Chat". A conversation,
  agent or task already on it answers nothing until another model is chosen
  or the box is ticked again, as a disabled subscription account
  ([D550](SUMMARIZE.md#d550)). Its ticks and Fast are kept. The choice is
  kept in the key's own file (`"disabled": true`).
- **Name** can be changed at any time; the id (`openai-personal`, `google-studio`) is fixed at Add.
  **Replace** swaps the secret after checking the new one. **Refetch models**
  asks again, and a key OpenAI now refuses turns red with OpenAI's words.
- **Hover anything on a card** — a button, the dot, a line, a switch, the
  filters — and a balloon says what it does ([D391](SUMMARIZE.md#d391)). A
  model row's price and window say theirs in its own hover.
- **Prices and windows** are OpenAI's pages, read on 15 Dec 2026: GPT-6.3
  and GPT-6.2 Astra $8 in, $0.40 cached, $40 out per 1M tokens, GPT-6.2 Sol
  $2 / $0.10 / $10, GPT-5.6 Sol $5 / $0.50 / $30. A model OpenAI has
  deprecated says when it shuts down in its price's hover; GPT-5, its Pro,
  Mini and Nano, o3 and o3 Pro shut down on 11 Dec and show no price
  ([D534](SUMMARIZE.md#d534), [D642](SUMMARIZE.md#d642)).
- **What a turn cost**: a reply through an OpenAI or Google key says it after
  its time ("Took 12s · $0.014"), priced call by call from the prompt, the
  part read from the cache and the reply, at the long-prompt or Fast price
  when that applied; the hover says how. The line above the composer adds
  the conversation's total, its compactions' cost included
  ([D620](SUMMARIZE.md#d620)). "~" marks one that is about, where calls were
  counted together. A subscription and a local model show none
  ([D540](SUMMARIZE.md#d540)). From 12 Jan 2027 Google charges cache writes
  on every Gemini 4 model at 1.25× input, but says in no usage field how many
  tokens were written, so a Gemini 4 turn from then is marked "~" and its
  hover says they are left out ([D659](SUMMARIZE.md#d659)).
- **Through an OpenRouter key**, a reply and a compaction say what
  OpenRouter billed for every request they made, tool rounds included (on
  your own provider key, that provider's bill added); "~" when OpenRouter
  did not say it for every call ([D634](SUMMARIZE.md#d634)).
- **How much a turn may hold**: a conversation through an OpenAI key budgets
  by its model's page, the most a request may be, but no more than 272,000
  tokens where the price doubles above that, so compaction (at 70%) keeps it
  under the long price: GPT-6 and GPT-5.5 budget 272,000, GPT-4.1 its
  1,047,576, GPT-4o 128,000. A model the pages do not list budgets 128,000,
  as every model did before. The window's hover says which
  ([D541](SUMMARIZE.md#d541)).
- **Fast**, per key: every turn through it is sent at the `priority` service
  tier, billed at the platform's higher priority rate. Overview shows the tier
  and who pays.
- **Ticks by use** ([D385](SUMMARIZE.md#d385)): a ticked chat model is offered
  in the Chat picker; a ticked image or speech (`…-tts`) model is offered in a
  conversation's **Settings** instead, and the card counts them apart
  ("4 of 112 ticked — 2 for Chat · 1 for pictures · 1 for speech").
- **Pictures:** `generate_image` works through a key too
  (`/v1/images/generations`, or `/v1/images/edits` to change one; on Google,
  `:generateContent` on an image model), billed to the key. A conversation on
  the key draws with the first image model ticked on it, unless its Settings
  choose another (see [Pictures](#pictures)).
- **Prices** ([D384](SUMMARIZE.md#d384)): a model row shows what it costs per
  1M tokens, `$2.00 in · $0.10 cached · $10.00 out per 1M tokens`, or a picture's price by
  size, and the Fast price while Fast is on. Hover for the rest: prompts above
  272K (OpenAI) or 200K (Google), cache writes or cache storage (Google's
  explicit caching, which AIDA doesn't use: its caching is implicit, with no
  storage fee, [D593](SUMMARIZE.md#d593)), the free tier,
  and a price change or reroute the page has announced (Gemini 4 doubles on
  1 Dec 2026; 2.5 Pro runs on 3.8 Flash from that day). The prices are copied
  by hand from [OpenAI's](https://developers.openai.com/api/docs/pricing) and
  [Google's](https://aistudio.google.com/docs/pricing) pricing pages
  (`agent/src/providers/key-prices.js`), because neither API states a price.
  The card says the date they were read, and after 90 days says they may be
  out of date. A model the page doesn't list by that id (audio, realtime,
  speech, music, `-latest` and `-preview` twins) shows no price rather than a
  guess; a dated OpenAI snapshot takes the price of the model it pins.
- **Context window** ([D387](SUMMARIZE.md#d387)): a model row says how much
  it takes and gives, `1050k ctx · 128k out`, with the exact figures, and any
  lower input limit, on hover. A Google key's come from Google's model list. An
  OpenAI key's are copied by hand from OpenAI's model pages
  (`agent/src/providers/key-windows.js`), since its API doesn't say, with the
  date they were read; a model without a page there (`gpt-5-search-api`, the
  picture, embedding, speech and moderation models) shows none. Shown only: a
  turn through an OpenAI key still budgets 128k, because a 1,050,000 window
  would let a conversation run to about 840k tokens before compacting, and
  OpenAI bills input double above 272k.
- **When it stops:** a refused key, or an organization with no credit left
  (`insufficient_quota`), ends the turn at once and says where to look
  (Model → Keys, or Billing → Credit grants on platform.openai.com). The
  credit balance itself can't be read with a project key.

### Where keys live

Two places, checked in order:

1. the environment — `ANTHROPIC_API_KEY`, or `AIDA_PROVIDER_<NAME>_KEY`
2. `.aida/keys/<name>` — one key per file, gitignored

A key added on Model → Keys sits in the same folder as a record,
`.aida/keys/<vendor>-<name>.json` (`openai-personal.json`), with its name, its
model list and its settings beside the key ([D381](SUMMARIZE.md#d381)). The
`.json` keeps it apart from a provider's plain key file, and an endpoint can't
take a key's id.

The environment wins: a variable exported for one run should not be overridden
by a file written months ago. Keys are never read from `config.json`, which is
meant to be committed. A preset with no key refuses at startup and names the
variable it wants, rather than passing and 401-ing on the first message.

> On Windows the `0600` mode on those files is a no-op — NTFS uses ACLs, so
> they land as `644`.

## Chat API

Talk to a conversation from a script, a shortcut or another program. Every call
sends one of two keys ([D311](SUMMARIZE.md#d311)):

- `Authorization: Bearer <.aida/token>` — the agent's own token. Works with no
  password set; a wrong one is `401 invalid_token` and never counts toward the
  lock. When both keys are sent, the token decides.
- `X-Aida-Password: <password>` — the web panel's password (extension →
  Options), with its lock: a wrong one counts toward the five that lock the
  login. With no password set and no token, every call is `503
  password_not_set`.

With `"host": "0.0.0.0"` these routes are reachable from other machines as
well, with either key — `/api/` is the one place the token is accepted from the
network. The full spec is [docs/aida-api.md](docs/aida-api.md).

```sh
# Conversations, newest first: id, title, provider, model, messageCount, createdAt, updatedAt
curl -s http://127.0.0.1:8787/api/conversation-list -H "X-Aida-Password: $AIDA_PASSWORD"

# Send a message; the reply comes back once the turn ends
curl -s -X POST http://127.0.0.1:8787/api/<chat-id>/conversation \
  -H "X-Aida-Password: $AIDA_PASSWORD" -H 'content-type: application/json' \
  -d '{"message":"Summarise what we did today"}'
# → { "status": "done", "reply": "…", "conversation": { "id", "title" }, "provider", "model", "turnId" }
```

A message goes in exactly as if it were typed: the conversation's own model,
effort, instruction and transcript, and the question and reply are written into
it, live in any open panel. A conversation that is running a turn, compacting,
or held by a scheduled task or a subagent call answers `409 busy` — nothing is
queued. Other refusals: `400 invalid_conversation_id` / `invalid_request`,
`404 conversation_not_found`, `409 no_model` / `model_unavailable`; a turn that
fails is `502` with `status: "failed"`. Hanging up does not stop the turn, and a
command waiting for approval holds the reply until it is answered from a panel
([D293](SUMMARIZE.md#d293)).

## Configuration

`config.json` lives at the **repository root and is committed**. It holds no
secrets — provider keys live in the environment or `.aida/keys/`, never here —
so it is safe to
read, diff, review, and paste into a bug report. `AIDA_CONFIG` points elsewhere
if you need it.

The gitignored `.aida/` keeps only what must never be committed: the bearer
`token`, `paired.json`, and `audit.log`. A `config.json` left there from an
earlier version is **no longer read**, and the agent says so on startup rather
than silently reverting you to defaults.

> Because it is committed, `shellMode` and `webShellMode` are now a property of
> the *repository*, not just your machine. Anything more permissive than
> `approve` is inherited by everyone who clones — see [D4](SUMMARIZE.md#d4).

```json
{
  "port": 8787,
  "shellMode": "off",
  "webShellMode": "off",
  "visiblePowerShell": true,
  "flowScriptDirectory": "./aida-temp-script",
  "commandTimeoutMs": 300000,
  "flowKeepAwake": true,
  "flowResultAsFile": true,
  "flowResultMaxChars": 8000,
  "pairingWindowMinutes": 10
}
```

The four Flow settings, since none of them is obvious from its name:

| | |
| --- | --- |
| `commandTimeoutMs` | how long a single command may run before it is killed — 5 minutes. Validated, because a string or a float reaches `setTimeout` as `NaN` and kills every command on its first tick |
| `flowKeepAwake` | hold the machine awake for the length of a run. On: an unattended run that sleeps is not paused, it is stranded. `system` level only, so the screen may still turn off, and the browser drops the hold by itself if the agent dies |
| `flowResultAsFile` | when the conversation refuses a long result, attach it as a file instead of paging it back in numbered parts. Only ChatGPT can take one |
| `flowResultMaxChars` | size of a part, used **only** after a result has been refused whole and a file was unavailable. Not a pre-emptive split — see [D60](SUMMARIZE.md#d60) |

`visiblePowerShell: true` opens every `/exec`, MCP, provider-tool, and Flow
command in its own normal PowerShell window — **Windows PowerShell only**; a
bash job ignores it and runs hidden, which is what it would have done anyway.
Output is still captured by AIDA,
and after execution completes the window waits at **Press Enter to close this
window**. The execution timeout no longer runs during that close pause.

**Flow does not wait for that keypress** ([D41](SUMMARIZE.md#d41)). The command's
exit code and its complete output are both known the moment the command exits,
so the result goes back to the conversation immediately and the next step starts while
the finished window sits on the desktop for you to read. Several may accumulate;
close them whenever you like. `/exec`, MCP, and provider tools still wait for
the window, because there is a caller holding a request open on the other end.

Set it to `false` for the original hidden runner. Flow also exposes this as a
per-run checkbox.

Every approved Flow call is saved as a uniquely named `.ps1` under
`./aida-temp-script` before it runs, and the Flow panel and `aida_result` show
its path. Scripts are kept for inspection and the directory is gitignored.
Change `flowScriptDirectory` to use another location; relative paths resolve
from the repository root. Denied calls never create a file.

**Output is UTF-8.** .NET defaults `Console.OutputEncoding` to the machine's
ANSI code page whenever stdout is redirected — which it always is here — so
PowerShell was encoding its output for a console nobody was looking at.
Measured: `中文字 · café · 🚀` came back as `??? � caf� � ??`. Note the two
halves of that: `café` was mangled bytes, recoverable in principle, but `中文字`
came back as literal `?` because the encoder replaced what it could not
represent. The characters were destroyed before Node saw them, which is why the
fix has to run *inside* the shell rather than in how AIDA decodes.

Each invocation is now prefixed with a preamble setting `[Console]::OutputEncoding`
and `$OutputEncoding` to UTF-8; the second is what makes native commands
(`cmd`, `git`) round-trip too. The script file itself is untouched — a preamble
inside it would break any script starting with `param()` or `#Requires`, which
must be a file's first statement — so the file is **invoked** rather than passed
to `-File`. That invocation propagates `$LASTEXITCODE`, without which an
explicit `exit 7` arrives as 1.

One deliberate difference from `-File`: a script whose last statement is a
*native* command that failed now reports that command's exit code, where
`-File` reported 0. Flow derives ok/error from the exit code, and a step whose
last command failed is not a step that succeeded.

**Colour is kept for the panel and stripped for the model.** PowerShell 7
renders `Format-Table` headers and error text with ANSI escapes and writes them
into the pipe even though nothing there will interpret them. Suppressing them at
the source with `$PSStyle.OutputRendering = 'PlainText'` is simpler, and was the
first fix — but colour cannot be recovered once dropped, and the panel can
render it. So the escapes are captured and removed at the two edges that cannot
use them: the `aida_result` the model reads, and the spilled output file. The
panel parses SGR into styled spans, themed so a terminal palette stays legible
on a light background.

Nothing is parsed as markup. The renderer builds nodes with `createElement` and
`textContent` — this is model-authored output that has run against the local
machine and may echo the contents of any file or page, so treating it as HTML
inside the extension's own origin is the one thing that must not happen.

Tables are also no longer wrapped: without a console PowerShell assumes 120
columns and folds the trailing ones onto a second header block, splitting
`pageMenuOpened` into `pageMenuOp` and `ened`. Neither this nor the colour
capture applies to a *visible* window, whose console is a real one someone is
looking at.

**That directory is also the working directory**, so a relative path in a
model-authored command writes there rather than into the repository root
([D44](SUMMARIZE.md#d44)). Files the model creates do persist between calls; only
the per-call `.ps1` is regenerated.

**The setup prompt tells the model all of this**, naming the configured
directory and the consequences that change what it may safely emit: multi-line
scripts are fine (no `;` chaining, because it is a file and not a one-liner),
the host runs `-NonInteractive` so `Read-Host` and `pause` can never return, and
the folder is its workspace — keep work there unless the user names another
location, and use an absolute path when they do. Left unsaid, models chain
one-liners, scatter output into the repository root, and occasionally wait for
input that never arrives — which surfaces as a turn timeout rather than an error.

Environment overrides: `AIDA_PORT`, `AIDA_SHELL_MODE`,
`AIDA_VISIBLE_POWERSHELL`, `AIDA_FLOW_SCRIPT_DIRECTORY`, `AIDA_HOME`.

Runtime state in the repository's gitignored `.aida/`: `token` (bearer token),
`paired.json` (pinned origins), `audit.log`, and later the conversation store.
Set `AIDA_HOME` to override this location.

## Third-party assets

The drawboard ([D440](SUMMARIZE.md#d440)) vendors
[perfect-freehand](https://github.com/steveruizok/perfect-freehand) 1.2.2 (MIT,
© 2021 Stephen Ruiz Ltd) for its pressure strokes, at
`extension/vendor/perfect-freehand.js`, and four fonts from
[Fontsource](https://fontsource.org) 5.3.0, each under the SIL Open Font
Licence 1.1 with its licence beside it in `extension/vendor/fonts/`: Inter,
Lora, JetBrains Mono and Caveat (Latin, regular).

[Three.js](https://threejs.org) 0.187.0 (MIT, © 2010–2026 three.js authors)
draws the drawboard in 3D ([D622](SUMMARIZE.md#d622)), bundled with its
OrbitControls and TransformControls at `extension/vendor/three/three.js`, its
licence beside it, loaded only when 3D is opened.

[balloon.css](https://kazzkiq.github.io/balloon.css/) 1.2.0 (MIT, © 2016 Claudio
Holanda) provides the hover tooltips in both front-ends. It is **vendored, never
loaded from a CDN**: MV3's content security policy blocks external stylesheets
outright, so a hosted link renders nothing and reports nothing.

There is one copy, at `extension/vendor/balloon.min.css`. That location is forced
by the extension — an extension page can only load resources inside its own
package — and the agent, which has no such limit, serves the same file at
`/ext/vendor/` to the web panel. Copying it twice would only create something to drift.

Tooltip text comes from `aria-label`, with `data-balloon-pos` choosing the side:

```html
<button aria-label="Re-probe adapters" data-balloon-pos="down">Refresh</button>
```

Do **not** also set `title` on the same element — the browser renders its own
native tooltip alongside the styled one, and you get both. The colours are
derived from `--fg`/`--bg` in `ui.css`, so the bubble inverts with the theme.

## Security notes

This is a localhost port that will eventually run shell commands, so a few things are load-bearing rather than incidental:

- Binds **`127.0.0.1`** by default. `"host": "0.0.0.0"` is an opt-in for reaching the web panel over Tailscale, and then a caller from another address gets **the web panel and the chat API (on its password or the token), nothing else** — refused the bearer token everywhere but `/api/`, even when correct, and refused pairing, the password routes, MCP and the bridge ([D210](SUMMARIZE.md#d210)). Config rejects any other host at startup.
- **An app's DevTools over the LAN or Tailscale** at `/electron/<port>`: an app started with `--remote-debugging-port` (Antigravity, VS Code, Chrome) lists its windows, each with Open DevTools, served by the agent from the app's own DevTools with its socket passed through. Only ports added in **Manage → Debugging Ports**; only behind the web panel's login; only `127.0.0.1` upstream. Whoever opens it can run code in that app, and over plain-http LAN the traffic is readable, so prefer Tailscale ([D503](SUMMARIZE.md#d503)). An entry is a port alone, or a port with its program — a path, and arguments that must name `--remote-debugging-port=<port>` — which **Start** runs (no shell) and **Restart** closes every copy of and runs again. All of it from this PC or a browser signed in over the LAN or Tailscale, so a signed-in browser can run a program here; the list is in `.aida/debugging-ports.json` ([D505](SUMMARIZE.md#d505)). A window's **Open** shows the window itself under a bar of the app's windows as tabs (10 characters each, the full title on hover), with a **DevTools** button to bring DevTools in beside it, and, while it is open, **Console**, **1280×720** and **⟲ Default**; **DevTools only** keeps the old page ([D506](SUMMARIZE.md#d506)). Clicking a tab also brings that window to the front in the app ([D507](SUMMARIZE.md#d507)). The bar's width × height boxes (1280 × 720 to start) lay the page out at that size on **Apply**, **⟲ Default** gives it its own size back, and **Active / Inactive** says whether the window can be seen and brings a minimized one back ([D508](SUMMARIZE.md#d508)); when the app will not restore its own window, the agent restores it through Windows ([D509](SUMMARIZE.md#d509)). The bar at the bottom, **Remote clipboard**, is a clipboard bridge for text: it shows what is on the clipboard of the PC the app runs on, so what you Ctrl+C in the app appears there to copy (**Copy** puts it on your own PC). Type or paste into it, in any language, and Ctrl+V in the app pastes it. It is read every few seconds and after a Ctrl+C in the app; your edit is sent as you stop typing and when you click back into the app ([D555](SUMMARIZE.md#d555)). **Paste** does both in one click: the box's text onto that clipboard, then Ctrl+V (Cmd+V on a Mac) in the app, where its cursor is. Click the bar's label to switch it to **Input Sender**, and back; the choice is remembered. Input Sender is a box of its own, apart from either clipboard: type or paste into it in any language, and **Send** (or Ctrl+Enter; Enter alone is a new line) writes the text where the app's cursor is, as if typed there ([D582](SUMMARIZE.md#d582)). On a tablet, a tap clicks and **two fingers** dragged on the picture scroll the app ([D626](SUMMARIZE.md#d626)).
- Every route except `/health`, `/pair`, the web panel's pages and login, and the chat API under `/api/` needs a bearer token (or a web-panel session plus its CSRF header). `/api/` takes the aida password or the bearer token, from loopback or the network ([D293](SUMMARIZE.md#d293), [D311](SUMMARIZE.md#d311)).
- **The web panel is locked until you set a password**, from the extension's Options page and never from the port. It is stored as an scrypt hash in `.aida/web-password`; five wrong tries lock the login; changing or removing it signs everyone out.
- **What the agent sends is gzipped** to a browser that takes it: the web panel's page and files, and every JSON answer — a quarter of the bytes or less over a slow link. The chat stream is not, so replies still arrive as they are written ([D480](SUMMARIZE.md#d480)). **The panel's files are kept by your browser** under the extension's version, so a reload asks the agent only for the page and its answers; any edit to the extension's files gives a new version and they load fresh ([D481](SUMMARIZE.md#d481)). **The page shows as soon as the conversation list is in**; the open conversation fills in after, and Send says Loading… until it and the models have arrived ([D482](SUMMARIZE.md#d482)). **Pictures load as you scroll to them**: a conversation is sent with each picture as a link, and the model is still sent the pictures themselves ([D483](SUMMARIZE.md#d483)).
- **The web panel is a centered column, 720px wide unless you change it** ([D474](SUMMARIZE.md#d474)). **Settings**, first in its top bar, opens a card with the width (type it, or **Reset to 720**); dragging either side of the column changes it too (double-click a side for 720, or use the arrow keys on it). It is kept in that browser only, so each device has its own, and a window narrower than it is simply filled. The Chrome side panel has no such setting: it is as wide as Chrome makes it.
- Requests carrying an `Origin` must match a paired origin. Pairing **pins** one extension rather than opening the door to all. A pinned origin re-pairs without the code ([D49](SUMMARIZE.md#d49)) — the decision was made once, and a second profile is a missing token copy, not a new extension.
- **Site access is granted at install** ([D49](SUMMARIZE.md#d49)). Installing AIDA carries consent to read and modify pages on all seven chat origins with your logged-in sessions. This was opt-in until the click-per-site cost outweighed it; it is a deliberate widening, not an oversight.
- **Shell execution defaults to `off`.** `approve` shows the exact command and runs nothing until you click Run; `allowlist` runs matching patterns unattended; `auto` runs every valid command unattended. There is no blocklist — on a language with `Invoke-Expression`, a blocklist is decoration ([D4](SUMMARIZE.md#d4)).
- **MCP execution is a separate flag** (`mcpShellMode`, default `off`) and is clamped so it can never be weaker than your local mode. Being comfortable with `allowlist` in your own side panel is not consent for an external model to run commands unattended.
- **The web panel's tunnel is another machine, not this PC** ([D649](SUMMARIZE.md#d649)). Manage → Tunnel's listener (`127.0.0.1:8790`) marks every request it hands to the agent as remote, after a secret link has let the browser in; without it, a bare 404. Its settings and its link are read and changed from the extension alone, never from a web panel ([D650](SUMMARIZE.md#d650)). A tunnel pointed at 8787 by mistake is remote too: a request carrying Cloudflare's own headers is never taken for this PC.
- **A tunnel never reaches the agent's port.** Manage → MCP's Cloudflare tunnels point at an MCP-only listener on `127.0.0.1:8789` that answers `/mcp/<secret>` and nothing else, because cloudflared connects over loopback and would otherwise look like this PC. A tunnel client gets no tools until you turn them on, and its shell is clamped by your own ([D613](SUMMARIZE.md#d613)). Anyone holding a tunnel URL has what you turned on: with Shell on Automatic, that is running commands on this PC.
- **Web Flow execution is separately capped** by `webShellMode`, also default `off`, and by `shellMode`. The Flow UI can choose a stricter mode for one run but cannot raise either ceiling. ChatGPT cannot select or change the mode.
- PowerShell jobs run **hidden by default** ([D47](SUMMARIZE.md#d47)); tick **Visible** for a run and each finished console waits at an Enter prompt. Visibility changes presentation only: approval, allowlist, timeout, output cap, process-tree Stop, and audit behavior remain enforced by the agent.
- An unanswered approval **denies** after 5 minutes, and a client disconnect mid-approval denies too. Failing closed is the only safe default when nobody is watching.
- Keys come from the environment or `.aida/keys/<name>`, never from `config.json` and never from the extension. `GET /providers` is asserted never to return key material, and the extension holds the pairing token and nothing else.

Known gap: the token file is written `0600`, which Windows does not enforce (verified as `644` on NTFS). Any local process running as you can read it. See PLAN.md §6.2.

## Layout

```
agent/                    Node + Express — keys, shell, MCP (privileged)
extension/                Chrome MV3 — UI and page context (unprivileged)
cdp/                      launchers and live-verification scripts
aida-temp-script/         every approved Flow command, as a .ps1 with its output
models/                   local GGUF weights — gitignored, downloaded on demand
start-aida-19222.bat      double-clickable start — the main browser
start-aida-19223.bat      the same for a second browser (relay only)
docs/                     user-instructions.md, first run start to finish; user-agent-findings.md, measured client traffic
```

## Provider client versions

Codex and Claude subscription requests derive their User-Agent versions from
installed VS Code extensions rather than fixed request-header literals. Claude
uses the `anthropic.claude-code` package version (including the OAuth profile
request). Codex runs the installed `openai.chatgpt` extension's bundled client
with `--version`: its marketplace version and client protocol version differ.
The Codex models `client_version` parameter uses the same resolved client version.

Discovery checks standard stable, Insiders and remote-server extension folders;
`VSCODE_EXTENSIONS` can specify a custom extensions directory and
`VSCODE_PORTABLE` adds the portable extensions directory. The newest compatible,
non-obsolete installed version wins. Directories are rechecked on requests so
extension updates need no AIDA restart; successful Codex binary version reads are
cached by file path, modification time and size. Missing or unusable installs
retain compatibility defaults (Codex 0.160.0, Claude 2.1.261). Antigravity is
unchanged. Restart AIDA once after deploying this code to load the new resolver.

**On a machine without the Codex extension, Refresh keeps the saved header.**
The User-Agent saved in `.aida/subs/codex.json` (for example one copied from a
PC that has Codex) is left as it is. The built-in `codex_vscode/0.160.0` header
is sent only when nothing is saved or configured, and it is never written to
the file. The models list asks for `client_version` from whichever header is
sent, so the catalog follows it.

**A Codex or Claude card says which User-Agent it sends** and where it came
from: the account's record (`.aida/subs/<id>.json`, written at sign-in and
Refresh), `config.json` (`subs.<type>.userAgent`), the installed client, or
AIDA's built-in default. Claude's card adds the sign-in one
(`authUserAgent`). When the record has its own and `config.json` states a
different one, an orange line says the config value is not sent and how to
send it: remove the field from the record ([D535](SUMMARIZE.md#d535)).

## Subscription model lists

Opening a subscription's card and both **Refresh** buttons ask the backend for
its current model list, and save it to `.aida/subs/<id>.json`.

- **Ticked at a first sign-in** ([D533](SUMMARIZE.md#d533)): agy
  `gemini-4-hydrogen-xhigh`, `gemini-4-neon-xhigh`, `gemini-4-carbon-high`;
  Codex `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6-luna`; Claude
  `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`. Only those the
  account serves; when it serves none of them, every model is ticked. An
  account that has already ticked keeps its own.
- **A model's own effort** ([D533](SUMMARIZE.md#d533)): `gpt-6.1-sol` runs at
  high, `gpt-6-luna` at max and `claude-opus-5-5` at high when the
  conversation has chosen no rung; the other models run at the account's
  (Codex max, Claude high). The Chat effort control shows it, and picking one
  of these models shows its rung rather than keeping the one you had.

- **The backend decides.** A model it has added appears, marked **new**, and
  stays unticked until you tick it for the Chat picker. A model it has retired
  is removed, and unticked if it was ticked. Each listed model's context,
  output size and Fast flag come from the backend, so a hand edit to a listed
  model is overwritten.
- **A disabled model can't be ticked.** A model whose id contains `disabled`
  (such as `gemini-4-carbon-disabled`) is listed, faded, with its tick switched
  off, and isn't counted in "N of M ticked". It's never offered in Chat, even
  if a file ticked it before.
- **Your own models stay.** A model you added to the file by hand, which the
  backend never listed, is kept. The file's `catalog` remembers what the backend
  last listed, which is how the two are told apart.
- **When the backend can't be reached,** the card shows the list it last gave
  and says so. The built-in list is used only when the backend has never
  answered.
- **Codex picks its catalog by `client_version`.** That is the installed Codex
  extension's version (see above), so an out-of-date extension can be given an
  older catalog.
- **New sign-ins start empty.** A subscription first set up from a CLI's
  credential file (`~/.codex/auth.json`, `~/.claude/.credentials.json`) by
  Refetch no longer starts with a built-in model list ticked. Its first read asks the
  backend and ticks the subscription's defaults.

## Google Antigravity CLI

**Google Antigravity CLI** is its own subscription, next to Google Antigravity
IDE. It signs in through Google the same way and reaches the same models, and it
presents itself as the Antigravity CLI (`agy`) rather than the IDE. Its sign-in,
accounts, model ticks and quota are separate from the IDE's.

- **Its header** is `antigravity/cli/<version> (aidev_client; os_type=…; arch=…;
  cl=…; auth_method=consumer)`. The version is read from the installed `agy`
  (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, or `~/.local/bin/agy`) at
  sign-in and on Refresh. With no `agy` installed, it claims 1.4.7.
- **Overrides** go in `config.subs["antigravity-cli"]`:
  - `userAgent` states the header outright;
  - `cliPath` points at an `agy` somewhere else;
  - `cliVersion` pins the version.
- AIDA does not read the CLI's own sign-in. Sign in from the card.

## Signing in to OpenAI Codex

Press **Connect** on the OpenAI Codex card and sign in on the OpenAI page that
opens. The sign-in is AIDA's own, so it isn't shared with the Codex CLI or app.

- **Port 1455.** OpenAI only sends the browser back to
  `http://localhost:1455/auth/callback`, the address the Codex CLI uses. The
  agent listens there only while a sign-in is waiting. It stops once the
  sign-in comes back, after 10 minutes, or when a `codex login` asks for the
  port.
- **A `codex login` already waiting** holds the port. Connect then says so
  rather than opening the page. Finish or close that login, then press Connect
  again.
- **Copying the CLI's sign-in.** AIDA never copies `~/.codex/auth.json` or
  `~/.claude/.credentials.json` by itself, not on Connect and not on a fresh
  install. A CLI's file on the machine does not count as signed in. To use the
  CLI's sign-in instead, press **Refetch**. A copied sign-in shares its
  refresh token with the CLI, so whichever renews it first signs the other
  out. The card says so in orange, naming the file it came from, until AIDA
  signs in on its own: Sign out, then Connect ([D539](SUMMARIZE.md#d539)).
- **Refetch only copies the same account.** A card that names an account
  (Codex or Claude) takes the CLI's tokens only when the CLI is signed in as
  that address. Otherwise nothing is copied and the card says which account
  the CLI is. Refetch is also refused when:
  - the CLI's address can't be found out;
  - that account is already another `#mN`.

  Signing out forgets the account's ticks only until that same address
  signs in again: its own ticks and effort come back, and another address
  starts from the defaults ([D551](SUMMARIZE.md#d551)).

  To switch accounts, sign out on the card first. Codex's address is read from
  the file's tokens. Claude's sign-in has none, so AIDA reads the address
  Claude Code keeps in `~/.claude.json` (`oauthAccount.emailAddress`, and
  nothing else from that file). Without one, it asks Anthropic, using the
  sign-in's own token while it's still valid. A card that names no account
  takes the CLI's address.
- **Claude on a Mac.** Claude Code keeps its sign-in in the login Keychain,
  not in `~/.claude/.credentials.json`, so on a Mac Refetch reads the
  Keychain entry `Claude Code-credentials` with Apple's `security` tool. It
  only reads it; nothing is written to the Keychain. The first time, macOS may
  ask whether to allow it: choose **Always Allow**, or Refetch asks again each
  time. If you press Deny, the card says "macOS did not allow reading Claude
  Code’s Keychain entry". With no Keychain entry but a credentials file, the
  file is read. Codex keeps `~/.codex/auth.json` on a Mac too. Set
  `AIDA_KEYCHAIN=off` to keep AIDA away from the Keychain. A Claude Code run
  with its own `CLAUDE_CONFIG_DIR` keeps its entry under another name, which
  isn't read.
- **No CLI on this machine.** Refetch is greyed out, with
  "~/.codex/auth.json is not on this machine" (or "Claude Code’s Keychain
  entry is not on this machine") as its tooltip. Connect doesn't need the CLI.
- **Add account** asks OpenAI for its login form, so another account can be
  entered.

## More than one account per subscription

Anthropic Claude, OpenAI Codex, Google Antigravity IDE and Google Antigravity
CLI can each be signed into
with up to nine accounts. Each account is shown as `#m1`, `#m2` and so on,
numbered within its subscription.

- **Adding one.** `#m1` is signed in with **Connect** on its own card. For
  `#m2` and up, press **Add account** in the Subscriptions header and pick
  the subscription. The menu always lists all four, each with the accounts it
  has and the one it adds next, for example `#m1 · #m2 — Adds #m3 — 2 of 9
  accounts`. The next is the lowest free number, so a removed `#m2` is
  filled first. A subscription whose `#m1` isn't signed in is greyed with
  "Sign in to #m1 on its card first", and one with nine is greyed as full
  ([D496](SUMMARIZE.md#d496)). Like Connect and Sign out, it is not shown in
  the web panel. Sign in with the other account in the page that
  opens. If your browser is already signed in to the first account, switch
  accounts on that page or open the link in a private window. Google shows its
  account chooser for you.
- **Its own card.** Each account gets a card, for example **Anthropic Claude
  #m2**, with its own model ticks, quota, Refresh and Sign out. Signing out of
  `#m2` or later removes that account.
- **Swap.** The card of `#m2` or later has **Swap** where `#m1` has Refetch,
  while both accounts are signed in. It exchanges that account with `#m1`, ticks, effort and
  quota included, so `#m1` can be any of your accounts. The first press says
  what changes and the button turns into **Confirm swap** for 8 seconds; press
  it again to swap. Conversations stay set to the handle, not the person: after
  swapping `#m2` with `#m1`, a conversation on `#m1` runs as the account that
  was `#m2`. Swap is refused while either account is answering a turn or
  renewing its sign-in; try again when it is done.
- **In the picker.** Once a subscription has two accounts, its models are
  listed once per account: `subs · claude #m1 · …` and `subs · claude #m2 · …`.
  A conversation, agent or scheduled task keeps the account it was set to.
- **Enabled.** Every card, `#m1` included, has a box in front of its name
  ([D589](SUMMARIZE.md#d589)); its hover says "Enabled — offer this account's
  models in Chat, Agents and the Scheduler". A signed-out card's box is greyed
  and unticked ("Connect first, then it can be enabled"). Untick it on a
  signed-in card and that account's models are not offered in Chat,
  Agents, the Scheduler or Manage, and the card reads "Disabled · not offered
  in Chat". Nothing else changes: ticks, quota, Refresh and Swap work as
  before. A conversation, agent or task already set to it answers nothing
  until another model is chosen or Enabled is ticked again: Send and Compact
  are off with the reason, a scheduled task fails saying why, and an agent on
  it can't be asked ([D549](SUMMARIZE.md#d549), [D550](SUMMARIZE.md#d550)).
  Its picker shows the model as "— disabled". The choice is kept in
  the account's own file, so it goes with the account when the file is copied
  or swapped ([D496](SUMMARIZE.md#d496)).
- **Antigravity is switched off.** Every Google Antigravity IDE and CLI
  account shows Enabled unticked and greyed, and its models are never
  offered, whatever its file says. It can't be ticked back on. Codex and
  Claude are unchanged, and API endpoints and keys, a Google key included,
  are not affected ([D511](SUMMARIZE.md#d511)).
- **Appeal.** A signed-in Antigravity IDE or CLI card has an **Appeal**
  button just before Sign out. It opens Google's appeal form for a suspended
  account in a new tab ([D511](SUMMARIZE.md#d511)).
- **The order of the cards.** Google Antigravity (agy), OpenAI Codex,
  Anthropic Claude, then the two switched-off Antigravity cards, IDE and
  CLI, at the bottom. Each subscription's extra accounts sit under its
  `#m1`, and Add account lists them in the same order
  ([D530](SUMMARIZE.md#d530)).
- **Google Antigravity (agy).** The first card, for Google's own Antigravity
  CLI installed on this PC. `agy` signs in itself and AIDA keeps no token:
  press **Connect** and the card shows the account `agy` is signed in as,
  read from agy's own log ([D553](SUMMARIZE.md#d553)). If
  it is not signed in, `agy` opens in a terminal window; sign in there,
  close it and press Connect again. Its models are the ones `agy models`
  lists. It has one account, so Add account leaves it out, and Sign out
  only makes AIDA forget it ([D512](SUMMARIZE.md#d512)). Its quota shows
  as four bars, Weekly and Five Hour for the Gemini models and for the Claude
  and GPT models, read from `agy` at no cost ([D513](SUMMARIZE.md#d513)).
  Tick models there and they are in the Chat picker: a turn on one runs
  `agy` on this PC, in the conversation's own folder, with none of `agy`'s
  own tools or your `agy` plugins. `agy` keeps the conversation, so each
  turn sends only what is new. It shows no reasoning, only how many tokens
  it thought for ([D514](SUMMARIZE.md#d514)). It gets AIDA's own tools, as
  any model does — memory, tasks, agents, the shell with its approval
  card, pictures — through a link that exists only while its turn runs
  ([D515](SUMMARIZE.md#d515)). Pictures you attach reach it, and with
  Settings → Image on Default it draws itself; its pictures show in the chat
  and are kept with AIDA's other downloads. On the Scheduler, a task given
  an agy model in a chat on another model (or the other way round) says that
  each run starts agy over with the whole conversation
  ([D516](SUMMARIZE.md#d516)). Compact on an agy chat asks agy itself for
  the summary, in its own conversation, keeps it as the chat's summary like
  any other, and starts a fresh agy conversation from it on the next
  message; the old one is shrunk on disk by agy, which keeps a backup
  ([D517](SUMMARIZE.md#d517)). The card shows which agy it runs ("agy
  1.5.21"), and after Sign out that agy itself is still signed in. If the
  agent stopped in the middle of an agy turn, the agy it left running is
  ended the next time the agent starts. Try again after a failed agy turn
  asks agy to answer again rather than sending the question twice
  ([D518](SUMMARIZE.md#d518)). On a Mac, Connect opens agy in Terminal to
  sign in. **Update** on the card runs agy's own updater (`agy update`) and
  shows the version before and after; it waits until no agy turn is running.
  With no agy on the PC, the card shows Google's installer line for your
  system with Copy, and **Run**, which opens it in PowerShell (Terminal on a
  Mac) on this PC in normal mode and leaves the window open; press Connect
  when it has finished ([D519](SUMMARIZE.md#d519),
  [D552](SUMMARIZE.md#d552)). In the pickers an agy model reads
  `subs · antigravity-agy · <model>`, as a subscription
  ([D520](SUMMARIZE.md#d520)). agy keeps only the first ~192,000 characters
  of a message and drops the rest silently, so a message over 150,000 — a
  long chat moved to agy, or a very large paste — goes to agy as a file in
  the conversation's `handover` folder, which agy reads part by part with
  AIDA's `read_handover`; the question stays in the message. The "Context
  sent to agy" chip names the file ([D524](SUMMARIZE.md#d524)).
- **Files.** `#m1` is `.aida/subs/claude.json`, as before. `#m2` is
  `.aida/subs/claude-2.json`, and so on.
- **Limits.**
  - The same account can't be added twice. Two copies of one sign-in would
    sign each other out.
  - **Refetch** from a CLI's credential file is for `#m1` only. To Refetch
    another account, Swap it into `#m1` first.
  - A conversation set to an account that was removed shows its model as
    unavailable until you pick another.

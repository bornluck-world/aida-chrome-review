# Checklist

Everything still open, from any round. Each heading is a commit, written as
`type(scope)`: the points under it land together as that one commit. A new item
goes under the heading it would be committed as, or starts a new one. A finished
item is removed; what was done is in SUMMARIZE.md and the git history.

`ambiguous`, `decide` and `watch` are not commits: they say what they wait on.
An `ambiguous` item waits for its meaning to be restated, a `decide` item for a
yes or no, and its mark is the work once it is decided.

The order runs from what needs an answer first, through the work that can start
now, to the work waiting on something outside the code. Within a heading, easy
comes before hard.

Difficulty, on each point:

- **easy**: one place in the code, the shape already known; an hour or two with tests.
- **medium**: several files or a new piece of UI, or one unknown to settle first; about a day.
- **hard**: a design question, live measurement or reverse engineering, or a change to how turns are sent; several days.

## decide

- **hard** · Full typesetting of maths in replies (KaTeX: about 1 MB with fonts, vendored, its own markup) — worth it only if the Unicode drawing of D301 falls short on real replies. If yes: `feat(chat)`.
- **hard** · Pictures in a tool round (cache #7): each picture is replaced by a "not sent again" note on the turn after, so the prompt from there is written to the cache once more. Suggested B: keep pictures as sent until the next compaction, capped at about 20% of the window. If yes: `perf(cache)`.

## fix(skills)

- **medium** · The installer's size problems (D273), in `agent/src/skills/install.js` (checked 2026-10-30):
  - unbounded unpacking: a 25 MB zip can inflate to about 25 GB (`inflateRawSync` with no output cap)
  - a local folder copied whole before it is checked (`cpSync`)
  - a GitHub download with no `content-length` read whole before the 25 MB check (`arrayBuffer()`); a declared length over the limit is already refused before reading

## fix(subs)

- **medium** · A record copied from the CLI's file (auto-discovery or Refetch) shares its refresh token with the Codex/Claude app. Each refresh replaces the refresh token, so whichever refreshes first breaks the other's copy: AIDA gets stuck on 401 until Refetch, or the app gets signed out. Say on the card when the login is shared, and recommend AIDA's own sign-in. Since D357 a record is copied only by Refetch, never by Connect or a first read, so only people who press it are affected. A different user in each app is not affected: AIDA refreshes only from `.aida/subs/<id>.json`
- **easy** · A `userAgent` stated in `config.json` under `subs.<type>` is never sent while the account's record (`.aida/subs/<id>.json`) has its own, because `subUserAgent` reads the record first, then config, then what it can work out from the installed client (`agent/src/subs/user-agent.js`). Seen 2026-11-11: `subs.antigravity.userAgent` says `os_type=windows`, but the IDE sends the record's `os_type=darwin`. Since D404 there is a `subs["antigravity-cli"]` entry (1.5.8), but a record made on a machine with no `agy` still says `antigravity/cli/1.4.7 (…; cl=1006008713; auth_method=consumer)`, the 1.4.7 floor, and wins over it. On the Windows machine (2026-11-14) the `antigravity` and `antigravity-2` records said `antigravity/ide/2.6.0` while config said the `hub` header (D406), and `codex-2`/`codex-3` 0.164.0-alpha.11.1 while config said 0.169.0-alpha.11.1; only Refresh moves them. The order is deliberate (D188, "A subscription writes down which client it claims to be": config is a fallback, not a pin, so Refresh can pick up a client update), so the fix is to make it visible: show on the subscription card which value is being sent and where it came from, and say when a config value is shadowed by the record. Today the only way to use the config value is to delete `userAgent` from the record by hand
- **easy** · Capture D404's headers on the wire and check each backend answers them (the IDE's was captured in D406): CLI 1.5.8 with no `cl=` (capture its build number to add to `CLI_BUILDS`), Codex 0.169.0-alpha.11.1 (a pre-release client: check the models list is not a narrower catalog), Claude 2.1.323 with `cc_version=2.1.323.81d`. They were read off the installs, not captured — D404
- **hard** · The Claude billing line's suffix: derived from the first user message (2.1.289 sent `81d`, `f4d` and `69e` in one capture, the same for the same message whatever the model); a fixed `81d` is sent for now — D275 (needs reverse engineering of the CLI first)

- **easy** · On the Mac, `agy` is at `~/.gemini/bin/agy` (1.5.5), which `cliPaths` does not look in (`agent/src/subs/antigravity/cli.js`), so the CLI's User-Agent says the 1.4.7 floor. D406 found that `~/.gemini/bin/agy` is the copy IDE 2.6 installs and runs as its own backend, not the standalone CLI, and the IDE and the CLI are kept apart. So first check whether that Mac has a standalone CLI install, and where; add that path, not the IDE's. On Windows the standalone `%LOCALAPPDATA%\agy\bin\agy.exe` is found (1.5.8, 2026-11-14) — D378, D406

## fix(cache)

- **medium** · An agent's task is stored without its framing (cache #2): saved as the short line (`check stock`) but sent with the parent's framing around it, so its next task's prompt does not extend the cached one. Store the text actually sent beside the line, as `update` is; the line still shows `check stock`, and the panel and the agent both send the framed text. One field, the same in both places, and a test.
- **medium** · A stopped turn's rounds aren't kept (cache #4): a turn you stop gets no final `done`, so its tool rounds are not kept as sent (D477) and go back as prose, missing the cache from that turn on. Keep the rounds that finished when the turn is stopped.

## test(cdp)

- **easy** · Try D370 on a real headed Chrome, which a headless one cannot show: a tab left in the background long enough to be frozen, and Chrome behind another app on macOS and Windows. Check that `cdp.mjs eval` and a relay poll go through without anyone clicking on Chrome, and that a tab already showing is not raised. On Windows, check whether the raised window comes to the front or only flashes in the taskbar — D370

## feat(subagents)

- **easy** · Try D414 live: a conversation with 6 agents on one Codex account and 2 on #m2, asked in one round: 4 run on #m1, the rest wait for them, #m2's run alongside; then the Agents tab at 32 rows ("32 of 32", Add off) and the turn's prompt size with that many — D414
- **easy** · A compaction that fails after an agent's task (D365) is only logged (`agent_compact_failed`). Show it in the child conversation too, and, if wanted, a per-agent "compact after each task" tick — D365
- **medium** · Attach mode on the model's own judgement. Since D350, `add_agent` creates a new conversation by default and attaches an existing one only when the user asks for it. For the model to pick a fitting existing conversation itself, it needs: a hint from what the conversation holds (its summary, `shortMemory`) instead of the first line of the default instruction, which most conversations share; a way to reach conversations past the 30 most recent (`AGENT_CHOICES`); and then the description changed to offer attach when one fits — D350
- **hard** · Fork mode: run a call on a copy of the child, so its history is left alone and a busy child can still be asked — D265
- **hard** · `ask_agent` for an MCP peer, outside → AIDA: Claude Code or Codex, connected to AIDA's `/mcp` server, gets a tool to ask one of AIDA's conversations and get its answer back. Today a peer gets only shell and browser tools (`agent/src/mcp/server.js`), set per peer in `config.mcp.peers`, so it needs its own per-peer switch, and a say in which conversations a peer may ask — D265
- **hard** · `ask_agent` for an MCP peer, AIDA → outside: an outside MCP server or agent attached as one of a conversation's agents (`#aN`), asked the way a conversation is. AIDA has no MCP client yet, so this starts with one: connecting, listing what the server offers, and what an answer is when it is not a chat reply — D265

## feat(drawboard)

- **easy** · Try D454 with a real model after a restart: with the board open, ask the chat to draw a shape and a stroke, to mark a mask's area with a lasso, and to export the board and show it in the chat; then with the board closed, and open it — D454
- **easy** · Try D453 after a restart: ask the chat to add a mask, a text layer (then change its words and font) and a Tray picture, with the board open and with it closed (then open it: the text and picture appear) — D453
- **easy** · Try D452 after a restart: tick Drawboard in Chat → Tools, ask the chat to read the board and another conversation's, rename a layer, move one, recolour a mask, add a generator and change its parameters, grow the board, take a Tray picture out; with the board open and closed — D452
- **easy** · After a restart, press Compact in the conversation of D451 (gemini-4-hydrogen-low, 24 lines with long command runs); it should be written, in one part or a few — D451
- **easy** · Try D446 with a real model: a conversation with two or three agents of different instructions, asked a task that only one fits by its memory; it should call list_agents, then ask that one — D446
- **easy** · Try D441's page with real keys at /drawboard (the agent side was tried live from the side panel): a picture asked in the board's chat, the Tray's tiles, + Add to layering, ↪ Go to chat, and the queued board_place and board_tick applied on opening — D441
- **easy** · Try D440 on a real iPad (Chrome, Apple Pencil) and a Samsung tablet (Chrome, S Pen): pressure, a palm resting while drawing, the two-finger tap's undo, pinch, object placement by finger, and the phone form on a phone — D440

## feat(images)

- **easy** · If `count` goes past 4 (`IMAGE_COUNT_MAX`): ask a Google key one picture a request from the start (`picturesPerRequest` 1, no `candidateCount`, which every picture model tried refuses), say so in Settings → Image's Pictures row, and measure the key's per-minute limit with 8 at once — D438
- **easy** · Try `count` on the Google key's other picture models (`gemini-2.5-flash-image`, `gemini-3.1-flash-lite-image`, the previews): whether any takes `candidateCount` — D438
- **easy** · Try D433 live after an agent restart: a 60 MB picture in Manage → Image (tile, preview, ⧉) and a 60 MB video shown by show_files (behind its eye, then plays) — D433
- **medium** · Play a large shown video as it streams, with seeking, instead of reading it whole first: a link that lasts while the card is open and answers Range requests, served only as audio or video — D433
- **easy** · After an agent restart, ↓ on a picture sent to a model (Uploaded or Working folder) in Manage → Image saves it under its own name — D432
- **easy** · Try D418 live on each backend: attach a photo and ask "what's written on it?", check the model calls show_files with `see` and answers from the picture. Untried on the wire: Antigravity (a picture part beside a function response) and the Codex backend (a picture message mid-turn); Claude, an OpenAI key and an OpenRouter vision model too — D418
- **medium** · PDFs to the model the same way (`see` on a PDF): Claude `document` blocks, Gemini `inlineData` `application/pdf`, OpenAI `input_file` — D418
- **easy** · Try ready_images live on the backends D430 did not: an Anthropic key, an OpenAI key, a Google key, OpenRouter and Antigravity IDE; and on Codex and Antigravity CLI, many pictures at once and one near their size (neither documents its limits) — D429, D430
- **easy** · Look at the picture cards' new facts (D417) at the narrowest width, light and dark: a made picture with a long model name, an old picture measured on load, a shown camera JPEG — D417
- **easy** · Try D415 live: a Claude chat's Settings → Image (Default says none), choose a Google key's and then an OpenAI key's image model, ask for a picture, and check the parameter table marks the family that draws — D415
- **easy** · The Codex client's other ways: GIF output (`output_format: "gif"`, `frame_count`, `frame_duration_ms`) and "the last N pictures in the conversation" as references (`num_last_images_to_include`) — D378
- **easy** · `generate_image` for a conversation running as another's agent (today `houseTools` offers no house tool when delegated) — D378
- **easy** · Measure how many references each backend takes (Codex sign-in `/codex/images/edits`, OpenAI `/v1/images/edits`, Antigravity and a Google key on `gemini-3.1-flash-image`), and say each limit in the tool so the model doesn't learn it from a refusal — D409
- **easy** · Try D411 live:
  - Antigravity with `resolution: "4K"` and `aspect_ratio: "21:9"`: does its backend honour `imageSize`? Check the saved picture's pixels.
  - The Codex sign-in with `quality: "high"`, `output_format: "webp"` and `output_compression: 70`: accepted, and a WebP back?
  - A Gemini cutout (a logo, a product, a person with hair): how clean the edge is, and whether the green prompt is followed. — D411
- **easy** · Look at Settings → Image's parameter table in light and dark, at the narrowest panel width: both columns readable, the drawing one marked, nothing scrolling sideways — D411
- **medium** · A Gemini cutout with a softer edge: key from the border's actual colour rather than fixed #00FF00, or ask for a second, white-background picture and difference-matte the two — D411
- **easy** · Try D410 live on an OpenAI key: attach a photo and a mask PNG with a transparent hole, ask for something in the hole, and check only that part changed — D410
- **medium** · A mask for the Codex sign-in: one test call to `/codex/images/edits` with a `mask` (`{ "image_url": "data:…" }`, as `images` takes), and offer `mask_image` there if it is honoured — D410
- **medium** · Paint a mask in the panel: a brush over a picture in the chat, saved as a PNG beside it, its path put in the message — D410
- **easy** · Try D408 live: attach a picture, ask for a change a few turns later ("make the photo a watercolour"), and check the card says "Changed a picture" on Antigravity, a Google key and Codex. If a model still draws from words alone, consider passing the picture attached to the same message by default — D408

## feat(chat)

- **easy** · Minimize Antigravity, then press **○ Inactive** in the viewer: the window comes back on the PC and the button reads **● Active**. With two Antigravity windows minimized, the one restored is the tab's — D509
- **easy** · In the viewer on Antigravity: the boxes read 1280 × 720 and nothing changes until **Apply**; type 1600 × 900 and Apply, the page is laid out at that size; **⟲ Default** gives it its own size back. Minimize Antigravity: within 3 s the button reads **○ Inactive** with a card over the page; press it and the window comes back (if it does not, note whether the agent's note appears) — D508
- **easy** · In the viewer on Antigravity with two windows open, click the other window's tab: besides the viewer switching, that window comes to the front on the PC (or flashes in the taskbar if another program is in front) — D507
- **easy** · After a restart, open `/electron/29222` with Antigravity running and click **Open** on a window: the page fills the view under a bar of its windows as tabs, each at most 10 characters; hovering one shows the full title and address in a balloon. **DevTools** brings DevTools in beside it, its tabs readable along its top; **Console** shows and hides the console; **1280×720** makes the page 1280×720 (`innerWidth` says so); **⟲ Default** puts it all back. Try it from a browser over Tailscale too — D506
- **easy** · After a restart and reload, `config.json` no longer has `electronPorts` and `.aida/debugging-ports.json` has the port. In Manage → Debugging Ports add Antigravity's path with `--remote-debugging-port=29222`; with Antigravity closed, **Start** opens it and says it answers on 29222; with it open without the flag, **Restart** (pressed twice) closes it and opens it again answering. Try Add and Start from a browser over Tailscale too — D505
- **easy** · After a reload, Manage → Chat List: typing a model name finds nothing; **Models** lists each model with its count; unticking one hides its conversations and the count says "N of M"; switching tab and back shows everything again — D504
- **easy** · After a restart and reload, with Antigravity started with `--remote-debugging-port=29222`: Manage → Debugging Ports → add 29222; it shows AntigravityIDE 1.107.0 and its windows. On another machine over Tailscale, sign in to the web panel and open `http://<this PC>:8787/electron/29222`: the windows are listed; Open DevTools on the main window opens DevTools with Elements and Console working — D503
- **easy** · After a restart and reload, on a chat with an OpenRouter model (the OpenRouter key, or an API endpoint at openrouter.ai), **Renew** is on; pressed, the conversation's file gets a `routerSessionId`, and the next turn still answers — D501
- **easy** · After a restart and reload, on a chat with an Antigravity model, press **Renew** (between the name and the arrow): it says Renewed, and the conversation's file has a new `trajectoryId` and the same `promptCacheKey`. On a Codex chat it renews `promptCacheKey` instead; on a Claude or API-endpoint chat it is greyed out and its tooltip says why — D500
- **easy** · After a reload, the next time a turn is rate limited, the red box says what the provider said after "Rate limited by the provider —" (for Antigravity, whose quota or which model, and often when it clears) — D499
- **easy** · After a restart and reload, open the conversation whose "Ready for the model" cards said moved or deleted and press Refresh or Show preview on them: each picture shows. Copy path gives its full path — D498
- **easy** · After a reload, press a shown file's Copy path twice quickly: it says Copied, then goes back to Copy path about a second later — D497
- **easy** · After a restart and reload, open the web panel's Network tab and open the conversation with the most screenshots: its `/sessions/…` answer should be well under a megabyte, and a `/pictures/…` request should appear for each picture as you scroll to it. Send a message there that asks about an earlier picture: the model should still see it. Click a picture: it opens full size — D483
- **easy** · After a reload, open the web panel on a slow link (Network tab → throttling "Slow 4G") onto a long conversation: the page should show as soon as the conversation list is in, with "Loading conversation" over the messages and Send saying Loading…, then the conversation and the model picker fill in — D482
- **easy** · After a restart, sign in to the web panel, then reload it with the Network tab open: `panel.js` and the other files under `/ext/v-…/` should say "(disk cache)" or "(memory cache)", with only the page and the agent's answers going to 8787. Edit any file in `extension/sidepanel/` and reload: the address's `v-…` should change and the files load fresh — D481
- **easy** · After a restart, sign in to the web panel on 8787 and open the browser's developer tools, Network tab: `panel.js` and the conversation's `/sessions/…` answer should say `Content-Encoding: gzip`, with a much smaller transferred size than its size — D480
- **easy** · After a restart, with the hosted shell mode on auto (or an allowlist entry for `echo`), ask the model in a conversation with "Let the model manage tasks" on to schedule `echo hi` as a command in two minutes: its row should read **Switched on by the model** and the command should run in a window at that time. With the mode on approve, the same ask should save it off, and the model should say only you can turn it on — D479
- **easy** · After a restart and reload, in a conversation that has sent a message, untick "Let the model manage tasks": the Scheduler tab should show a "held until you press Apply" note, Overview should list "held until Apply … · tools off: …schedule_task…" with Apply and Discard, and your next message's last-reply cache lines should show the whole prefix read from the cache. Ask the model what changed: it should say task tools are pending off. Press Discard: the note and the list go. Untick again and press Apply: the next message writes the cache fresh and the task tools are gone — D471
- **easy** · After a reload, open Overview and press **Refresh** beside "Sent to the model": it should read "Refreshing…" for a moment, then Now, Agents, the parameters' `cache run:` line and the waiting or reset line should be drawn again, with nothing sent — D470
- **easy** · After a restart and reload, in a conversation that has sent two messages, edit the instruction and open Overview: under the tool line it should read "waiting for the next compaction: · effort picker locked at … (Apply unlocks it) · told as an update, not yet in the system prompt: instruction". Press **Apply now · resets the cache**: the rung picker should be free again and the parameters should say the next message starts a new run. Send one: the instruction should be in the system prompt with no update in front of your message, and the last reply's cache lines should show a fresh write — D469
- **easy** · After a reload, in a conversation with the waiting line showing in Overview, untick something (a tool in Chat → Tools, a skill, or "Let the model manage tasks"): Overview should read "the next message resets the cache: · tools off: …" (or skills off, agents removed) in orange with no Apply, and the rung picker should be free. Tick it back: the waiting line and the locked picker should return — D469
- **easy** · After a restart and reload, in a conversation big enough to compact in several parts (the button reads `part 1/N`), press Stop once it reads `part 2/N` or later: the note should say "Compacted the first … messages (1 of N parts) and kept them …", a compaction marker should sit over those messages only, and pressing Compact again should start from the remaining messages (fewer parts than before) — D468
- **easy** · After a restart and reload, in a long conversation on a 1M-window model (the context line well past 200k), switch to a 200k model and send a message: the Compact button should read `Stop · part 1/N`, then `part 2/N` …, then the note "Compacted … in N parts to fit …'s 200,000-token window before sending", then your message is answered. Stop it halfway once: the message should stay in the box, unsent — D467
- **watch** · In a conversation past half its window (the context line over 50%) that runs commands, Overview's **last reply · cache** for the next message should still read most of the prompt back until the compaction at 70% — D466
- **easy** · After a restart and reload, send an ordinary message: Overview should show no `Local time now` anywhere. Then ask "remind me in two hours to stretch": the reply should call `current_time` before `schedule_task`, and the task's time should be two hours from now — D465
- **easy** · After a restart and reload, send a message, then open the rung picker beside the model: it should be greyed at the rung you sent with, its hover saying it is held until the next compaction; Overview should show `cache run: since … · 1 question`. Press Compact, and the rung picker should be free again — D464
- **easy** · After a restart and reload, on the Claude subscription, ask for something that runs a command, then ask a follow-up within five minutes: Overview's **last reply · cache** for the follow-up should read nearly all of its prompt back (only the answer and the new question written), and Overview should show the earlier turn as `[tool_use …]` and `[tool_result]` lines — D463
- **easy** · After a restart and reload, send three messages in one conversation a minute or more apart, adding a memory line between the first two: Overview's **last reply · cache** for the third should read most of its prompt back, and the second message should carry an `[update]` naming the memory line — D462
- **easy** · After a restart and reload, send two messages on the Claude subscription within five minutes, then open Overview: **last reply · cache** should list each call, the second message's first call reading most of its prompt back ("…% from cache"); a call reading 0 is a miss — D461
- **easy** · After a restart, in a conversation with commands in it, ask for something that needs a listing then a change; the reply should run the listing rather than write one, and Overview should show `[record]` lines on the user side, none inside a reply. If a model still writes a `[ran]` block, its round's calls should not run and the reply should say "Made-up command results" — D456
- **easy** · After a restart, press Compact in the conversation that said "conversation too large: 4479 KB … most of it is attached images"; it should compact, and the next turn go through — D455
- **medium** · Split a conversation's file if saves get slow: it is one JSON file rewritten whole about once a second while a reply streams, and with messages, compactions, runs and reasoning uncapped it can grow without bound (output past 256 KB is in run logs already) — D389
- **easy** · Run logs (`.aida/run-logs/`) are never removed: a conversation deleted is only hidden, and so are its logs; a command run outside a conversation (Exec, a Flow) leaves one too. A clean-up, by age or with a conversation removed for good — D389
- **easy** · A background command past 256 KB logs until it ends, with no ceiling (as asked); a server that logs heavily for days fills the disk. Watch for it — D389
- **easy** · Try `pack_files` live: a large folder (several GB, past 4 GB for ZIP64) opened in Finder/Archive Utility and Windows Explorer, a Download from the web panel on another computer, and Stop mid-pack. Tested with Python's `zipfile` and `unzip`, and ZIP64 forced on small files only — D390
- **easy** · Downloads are kept until deleted by hand in Manage → Files → Downloads, with no limit on their total size; a clean-up by age, or a total shown on the Files tab, if they pile up — D390
- **easy** · Preview a single-file download, as an upload has (a picture, text or a PDF up to 10 MB) — D390
- **easy** · Try `show_files` live: a picture, a long log, a PDF, an mp4, and a 50 MB video (Download only today); from the web panel on another computer; then move one and reopen the conversation — D392
- **easy** · Look at the covered card in the panel (light and dark, narrowest width): the 👁 cover, its balloon, and Refresh on an unloaded card; reload a conversation with several shown files and press one — D393

## feat(keys)

- **easy** · Try D416 with a real OpenRouter key: add it, check the list (about 720 models), tick a text model and chat with it (cached tokens on a second turn), tick a picture model and draw with a ratio, a resolution and a reference, then a transparent one on a model with `background` and one without; check the cost on the card against OpenRouter's activity page — D416
- **easy** · Show an OpenRouter key's credit on its card: `/api/v1/key` already returns `limit`, `limit_remaining` and `usage` at every check — D416
- **medium** · OpenRouter's other model types, if wanted: speech (`/api/v1/audio/speech`) for Settings → TTS, video, embeddings; listed but untickable today — D416
- **easy** · Look at the key card balloons in the panel at its narrowest (345px) and widest, light and dark: none clipped at the list's edges, none covering the control below while it is used — D391
- **medium** · Other vendors on Model → Keys (Anthropic keys, through the Anthropic adapter) — D379, D380
- **hard** · Google AI plan credit status for a Google key: Developer Program grants with per-grant amount, currency and expiry, the linked billing account, AI Studio's billing state, and a "needs verification" state when the Benefits page and AI Studio disagree (seen on 2026-11-11). Needs Google OAuth with Cloud Billing scopes; an API key reads none of it. The handover's states and test scenarios are the spec — D380
- **easy** · Picture sizes for a Google key: `generationConfig.imageConfig.imageSize` (`512`, `1K` default, `2K`, `4K`) and the shapes the reference lists beyond the tool's seven (`1:4`, `4:1`, `1:8`, `8:1`, `4:5`, `5:4`, `21:9`); `generate_image` would take a size and offer each backend its own shapes — D382
- **medium** · Google's Interactions API (`POST /v1beta/interactions`): the AI Studio reference now calls `generateContent`/`streamGenerateContent` "Legacy" ("existing integrations remain supported") and points new projects there (`/docs/migrate-to-interactions`). Read it and decide whether a Google key moves — D382
- **easy** · `v1` against `v1beta` for a Google key: Google's SDKs default to `v1` from November 2026; the generateContent pages still use `v1beta`, and Live, speech output and explicit caching are `v1beta` only. Check which features a key turn uses that `v1` lacks before switching `GEMINI_API` — D382
- **medium** · Show the API organization's credit balance and grant expiry on a key's card. A project key can't read billing; it needs an admin key or the billing page — D379
- **medium** · A text fallback for more than a rate limit (spent credit, a refused key, a server down), if wanted: D386 moves a turn on a 429 only, as asked — D386
- **easy** · Try live: a fallback moved to mid-turn, after tool rounds, is sent the first model's assistant turns as they came (tool calls, and any thinking signatures). Tested with scripted providers only; check each vendor pair takes the other's turns, as a model switch between turns must — D386
- **medium** · Reading replies aloud with a chat's Settings → TTS model: a 🔊 button on a reply, the voice to use, and the calls (`/v1/audio/speech` on an OpenAI key; `generateContent` with audio output on Google, raw PCM wrapped as WAV). The model is chosen and kept on the conversation, nothing speaks yet — D385
- **medium** · Budget an OpenAI key's turns by its model's window from `key-windows.js` (today 128k for every model), with a compaction line that keeps a conversation under 272k input, where OpenAI's long-context price starts — D387
- **easy** · Re-read the two pricing pages and update `key-prices.js` (`PRICES_READ`, the rows, the announced changes), and OpenAI's model pages for `key-windows.js` (`WINDOWS_READ`). Due before 2026-11-30, when GPT-5.6 Sol's promotional price ends and the page does not say what follows; a card says "may be out of date" after 90 days — D384
- **medium** · Prices the key cards don't show yet: OpenAI audio, realtime, transcription, speech and embeddings; Gemini speech, Live, transcribe, Omni video and Lyria (per minute, per song or by modality); Batch and Flex rates; data-residency uplift (+10% on OpenAI models from 2026-03-05) — D384
- **medium** · What a turn cost: tokens from a reply's usage (input, cached, output) times the key's price at the tier that ran, shown on the reply and summed per conversation — D384
- **easy** · Per-key reasoning effort and a remembered model per key (today the turn's effort applies, and the first ticked model is the default) — D379

## feat(subs)

- **easy** · Restart the agent and reload the extension. Subs shows **Google Antigravity (agy)**, signed in as your Google address; Connect on it reloads the card; its models are `agy`'s 20 with their windows, `gemini-4-hydrogen-medium` ticked; Add account does not list it — D512
- **easy** · On the agy card, the quota shows four bars — Gemini Models and Claude and GPT models, each Weekly and Five Hour — with their reset times, and Refresh reads them again — D513
- **easy** · Pick an agy model (`subs · agy · gemini-4-hydrogen-medium`) in a new chat and send two messages: both answer, the second knows the first, and the reply says "Thought for N tokens"; Stop during a reply ends it at once — D514
- **easy** · In an agy chat, ask it to remember something and to schedule a ping in two minutes: the memory line appears in the Memory tab, the task in the Scheduler, each call shown in the reply as with any model; with an agent attached, `ask_agent` works the same — D515
- **easy** · In an agy chat: attach a picture and ask what is in it — it answers from the picture; with Settings → Image on Default ask it to draw something — the picture shows as "Drawn by agy"; on the Scheduler, give a task an agy model in a non-agy chat — the warning shows under the model — D516
- **easy** · In an agy chat with a few turns, press Compact: the summary in Memory (`#smf1`) is agy's, the compaction record is `kagy-…`, and the next message starts a new agy conversation (its context chip shows the summary in the instructions, the reply knows what was said) — D517
- **easy** · The agy card reads "Connected · <address> · agy 1.5.21"; Sign out, and it reads "Not connected · agy 1.5.21 · agy itself is still signed in on this PC; Connect brings it back"; Connect brings it back — D518
- **easy** · Try D406 live: after a restart and Refresh on the IDE card, tick a Gemini 4 model and run a turn with a tool call. Check the `hub` header is answered for `streamGenerateContent` as well as the model list, and that the cached prefix is still read — D406
- **easy** · Look at a disabled model's row on a Subs card (light and dark, at the narrowest width): faded, its box off, the tooltip shown, and "N of M ticked" leaving it out — D407
- **medium** · The rest of Antigravity's request ids, as the CLI sends them on `streamGenerateContent`. The rules were settled on 2026-10-28 from the clients' own databases and a capture (`docs/user-agent-findings.md`, "`cascade_id` and `trajectory_id`"). Only `labels.trajectory_id` is sent today (D284, which also confirmed live that `request.labels` is the right place). Each new id is made from the conversation id beside `promptCacheKey` and `trajectoryId`, kept on the record by the same rules, and `sessionId` stays the int64.
  - **`requestId`**, at the top of the body: `agent/<cascade_uuid>/<send_ms>/<trajectory_uuid>/<step>`. The cascade is a second UUIDv4 of the conversation; the trajectory is `trajectoryId`.
  - **`step`** is `last_step_index + 1`, the index of the reply the request produces. Per turn: user input then the reply, +2; each tool round, +2 in the CLI (+3 in the IDE, which adds an ephemeral step, and +1 more when a checkpoint lands); a resumed CLI turn adds a system-message step first.
  - **Labels:** `cascade_id`; `root_cascade_id`, equal to `cascade_id` outside a subagent; `request_id` as `<trajectory_id>-<n>`, the count of generation requests in the trajectory; `last_step_index` as `step − 1`; `last_execution_id`, the previous turn's execution id, absent on the first turn. IDE 2.5.5 sends only `trajectory_id` and `last_step_index` of these.
  - `used_claude` (and the other `used_*` labels): `"true"` on a Claude model, `"false"` in a Flash-only conversation — sent either way.
  - **Still to prove** (findings doc, "Research to run on another PC"): that the request after a compaction checkpoint keeps the same `trajectory_id` and goes on counting (the databases say it does: one trajectory row through checkpoints); a subagent's `root_cascade_id`; fresh ids on a second machine; whether a newer IDE sends `cascade_id`.
  - Not `labels.model_enum` (`MODEL_PLACEHOLDER_M403`, and it differs per variant: M403 low, M405 high) unless `fetchAvailableModels` gives each model its enum — check by logging one entry's keys. Not the CLI's once-per-conversation `checkpoint` request, nor the telemetry calls (`recordCodeAssistMetrics`, `recordTrajectoryAnalytics`), nor the bootstrap ones (`listExperiments`, `loadCodeAssist`, `fetchUserInfo`, `fetchAdminControls`).
  - Whether any of these labels changes caching or limits was not tested; D275 measured that `sessionId` does not affect caching.
  - Tests: the `requestId` shape and step count with and without tool rounds; on the wire through a stubbed `fetch`; live two-turn run with a tool, cached tokens no worse.

## perf(cache)

- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt
- **hard** · Switching the cache between 5m and 1h (cache #3): not measured; switching may write fresh cache entries instead of reusing the ones there. Measure on Claude first, then fix only if it does.
- **hard** · 10+ parallel tool calls in one round (cache #9): Anthropic looks back only 20 blocks for the previous cache entry, so such a round can miss once. Rare; a breakpoint inside the round would cover it.

## watch

- Fallback turn starts cold (cache #5): a rate-limited turn sent to the fallback model reads its whole prompt uncached on that model. Back on the main model the cache is still there if within its lifetime (5 min or 1 h). Inherent to switching model; watch the cost.
- Idle past the cache lifetime (cache #6): after more than 5 min (or 1 h) without a message, Anthropic drops the cache and the next message writes the whole prefix again. Outside AIDA; watch whether a keep-warm is worth it.
- Intermittent: "a dialog nobody answers closes the app, which no tree kill reaches" (`agent/test/file-pick.test.js`) timed out at 45 s in the full suite on 2026-11-13 and passed alone. If it recurs, find what under load keeps the macOS dialog app from closing in time — D398
- Markdown parsing compatibility (emphasis nesting, list indentation, blockquote boundaries, table edge cases, inline-code whitespace): fix from real replies that render wrong, not toward CommonMark in the abstract — the parsers are tuned to how models write

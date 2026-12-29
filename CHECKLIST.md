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

## fix(attach)

- **easy** · On Windows, Attach → File… → Browse…, pick a file with a Chinese name in a folder with one, attach it, then Browse again: both attach under their own names, and the dialog opens in that folder. `file-pick.test.js` has a test that runs on Windows only — D651

## fix(subs)

- **easy** · Capture D404's headers on the wire and check each backend answers them (the IDE's was captured in D406): CLI 1.5.8 with no `cl=` (capture its build number to add to `CLI_BUILDS`), Codex 0.169.0-alpha.11.1 (a pre-release client: check the models list is not a narrower catalog), Claude 2.1.323 with `cc_version=2.1.323.81d`. They were read off the installs, not captured — D404

## fix(drawboard)

- **easy** · `board_read` of another conversation needs its id, and the model cannot find it from the title ("I need the conversation's ID", 2026-12-07). Let it name the conversation by title, or list the ones with a board — D452

## test(electron)

- **easy** · On the tablet, open a window from Manage → Debugging Ports and drag two fingers on it: it scrolls up, down and sideways, and one finger still taps — D626

## test(net-proxy)

- **easy** · Reload the extension, open Manage → Net Proxy: Outgoing shows its three cards alone, Incoming its five alone; Manage → MCP shows As MCP Server alone until As MCP Client is pressed — D655
- **easy** · Manage → Net Proxy → Incoming: tick On, answer Yes to Windows' prompt; the Firewall line says "Open to the whitelist on Private networks", and Windows Defender Firewall → Inbound Rules has **AIDA proxy (8788)**. Untick On: the rule is gone — D588
- **easy** · From another PC on your network, set its browser's proxy to the address the page shows (HTTP, then SOCKS5, port 8788) and open `www.google.com`: it loads both ways, and Recent lists that PC with `www.google.com:443` — D588
- **easy** · Outgoing, live turns: with your OK for a few, one Chat turn on a subscription and one agy turn through a proxy (the proxy's own log, or Incoming's Recent if it is another AIDA). Check through a proxy passed (2026-12-07, a loopback CONNECT proxy: 204, and a reason when none answers) — D588
- **easy** · On a Mac, if there is one: the Firewall line, Allow node, and Outgoing to a proxy on the LAN with Local Network on and off (off: Check says the Local Network permission) — D588

## feat(mcp)

- **easy** · Install cloudflared (`pre-installation\install-windows.bat`, or `winget install --id Cloudflare.cloudflared`), then Manage → MCP → Quick tunnel → Start: an `https://….trycloudflare.com/mcp/…` URL appears. With Browser on, `claude mcp add --transport http aida <url>` from another PC lists `list_tabs`, `get_page_content`, `open_url`; Stop, and the URL answers nothing — D613
- **easy** · With Shell on Ask me and the extension running, a tunnel client's `run_shell` appears under Waiting for your OK with the count on Manage; Allow runs it, Deny refuses it — D613
- **medium** · Named tunnel, if you have a domain on Cloudflare: create a tunnel whose public hostname's service is `http://127.0.0.1:8789`, paste its token and hostname in the tab, Start: `https://<hostname>/mcp/<secret>` answers; it stays the same after Stop and Start; New secret cuts off the old URL — D613
- **hard** · Manage → MCP → As MCP Client: a server list (stdio or HTTP, or an `mcpServers` block pasted), each server's tools offered to conversations as `mcp__<server>__<tool>` under a new `mcpToolMode`. Planned in PLAN.md (§0, D614); OAuth for remote servers later (D615) — D614
- **easy** · On a Mac without cloudflared, `./pre-installation/install-mac.sh`: the Cloudflare Tunnel client step says `cloudflared-darwin-<arch>.tgz`, checksum verified, and the version; `cloudflared --version` works in a new terminal, and Manage → MCP no longer shows the install line. Run again: only reported — D616
- **easy** · On this PC, `pre-installation\install-windows.bat` (not a dry run): it passes the Codex step even when `code.cmd` prints its crashpad warning (D617), the cloudflared step installs it through winget, then lists it in the summary; run again and it is only reported — D616

## feat(tunnel)

- **easy** · Manage → Tunnel → Quick tunnel → Start, then open the Link on a phone off your Wi-Fi: the login, then the panel; a chat streams; the address without `/open/…` is a 404 in a private window — D649
- **medium** · Named tunnel, if you have a domain on Cloudflare: a tunnel of its own, public hostname's service `http://127.0.0.1:8790`, token and hostname in the tab, Start: the link stays the same after Stop and Start; New secret cuts off a browser already in; a command's live output streams — D649
- **easy** · decide: **Start with the agent** for the named tunnel, off by default, so the panel can be reached after a restart while you are away — D649

## feat(subagents)

- **easy** · Try D414 live: a conversation with 6 agents on one Codex account and 2 on #m2, asked in one round: 4 run on #m1, the rest wait for them, #m2's run alongside. The Agents tab at 32 rows passed (2026-12-07: "32 of 32", Add off; 32 agents add about 6,200 characters to a request) — D414
- **medium** · Attach mode on the model's own judgement. Since D350, `add_agent` creates a new conversation by default and attaches an existing one only when the user asks for it. For the model to pick a fitting existing conversation itself, it needs: a hint from what the conversation holds (its summary, `shortMemory`) instead of the first line of the default instruction, which most conversations share; a way to reach conversations past the 30 most recent (`AGENT_CHOICES`); and then the description changed to offer attach when one fits — D350
- **hard** · Fork mode: run a call on a copy of the child, so its history is left alone and a busy child can still be asked — D265
- **hard** · `ask_agent` for an MCP peer, outside → AIDA: Claude Code or Codex, connected to AIDA's `/mcp` server, gets a tool to ask one of AIDA's conversations and get its answer back. Today a peer gets only shell and browser tools (`agent/src/mcp/server.js`), set per peer in `config.mcp.peers`, so it needs its own per-peer switch, and a say in which conversations a peer may ask — D265
- **hard** · `ask_agent` for an MCP peer, AIDA → outside: an outside MCP server or agent attached as one of a conversation's agents (`#aN`), asked the way a conversation is. AIDA has no MCP client yet, so this starts with one: connecting, listing what the server offers, and what an answer is when it is not a chat reply — D265

## feat(drawboard)

- **easy** · On the tablet: Sunburst chosen at the top, its Effort and Quality beside it, Quality xhigh, and Create's button says about $0.09; on the phone the same lists are in Create's row; an Edit this layer dialog's row starts at them, and a change there is for that once — D656
- **easy** · On the tablet: choose Sunburst or Flare in the list at the top, Relight a picture and see it lie over the one it was made from; tick another model in Model → Keys and press ⟳: it is in the list — D653
- **medium** · Try gpt-image-2.6 at what is Nano Banana 3's alone: a depth map and a segments map in the colours asked for, and an SVG of a picture (an edit's form has no known shape for `svg.model`). Each that holds goes in `can` in `board-jobs.js` — D653
- **easy** · Try Fit on the iPad and the Samsung tablet, in Flat after a pinch and in 3D after turning the camera: the button at the end of the zoom bar — D635
- **easy** · On the tablet, in the 3D tab's Light, with two lights: each one's Brightness, Reach and Shadows change only it; its eye hides it and its ball; tap a row, then Remove light — D640
- **easy** · On the tablet, in 3D, drag Relight in the bar under the canvas with the 3D tab open beside it: its Relight moves too — D639
- **easy** · On the board whose Original is pushed back 9 times, in 3D with Relight up and Sun low: do its two lamps show now, and does + Add light light it as near a lamp should? — D638
- **easy** · On the tablet, in 3D, drag an object's handles with the camera turned a little (about 20°) and then well aside (about 60°): no arrow along depth at first, then it shows; drag it hard towards you and it stops, saying why — D637
- **easy** · Try the grid and rulers on the iPad and the Samsung tablet: the two switches along the bottom, the lines over a light and a dark picture, and the rulers as you pinch and pan — D632
- **easy** · Split a picture for real both ways and see each part in Made → Layers, named as Split named it: Keep my pixels (about $0.05 at 1K, the maps) and Fill in what is hidden (about $0.22, the cost on the first part alone); put one back on the board, and drag one into the chat — D631, D633
- **easy** · Try D630 on the iPad and the Samsung tablet: the side's edge dragged, a label shown by a hold, a Made picture pulled up onto the board, a Layers picture held over the Chat tab and let go in the chat, and a picture dragged from the desktop or Files onto the board — D630
- **easy** · Try Split's Find them for real on this chat's model (a subscription: Claude or Codex), on a street scene and on a part cut out of one, and see the names are ones Split finds — D630
- **easy** · Try D628 on the iPad and the Samsung tablet, upright and on its side: the tools along the bottom, the side drawer, the before/after line and a wrapped graphic dragged by finger, and how fast 3D is with Shadows on (Light → Shadows) — D628
- **easy** · Try Reflect's Mirror, Water and Metal for real ($0.05 each); only Glass has been — D628
- **easy** · Try D622 on the iPad and the Samsung tablet: moving a group by finger, an imported SVG, and 3D (turning, a lamp's handles, how fast) — D622
- **easy** · Try D440 on a real iPad (Chrome, Apple Pencil) and a Samsung tablet (Chrome, S Pen): pressure, a palm resting while drawing, the two-finger tap's undo, pinch, object placement by finger, and the phone form on a phone — D440

## feat(images)

- **easy** · In a chat, Settings → Image on Nano Banana 3 with Effort high, then ask for a picture: the card says "high effort". The same with Sunburst 2.6 at low; with Flare 2.5 the Effort is greyed out — D656
- **easy** · Whether a Codex sign-in takes `complexity`, xhigh and max (its own client sends none): one picture each, then offer them there too — D656
- **easy** · `complexity` on 2.6 changed neither tokens nor time in one measurement (low, high and none, 1449 output tokens each, 2026-12-29): compare the pictures, and say what it does if it can be seen — D656
- **easy** · Ask for an SVG in chat with Nano Banana 3 on a Google key ("an apple icon as an SVG"): the PNG shows, the card has SVG, the file downloads and opens in an editor with nested groups — D644
- **easy** · Raise the OpenRouter key's limit to at least $1 and Refetch it (its list predates Nano Banana 3), then rerun the one test: chat completions with `image_config.task: "SVG_LAYERING"`. If an SVG comes back, offer `svg` through OpenRouter too — D644
- **medium** · An SVG through the Antigravity sign-in: whether its backend takes `SVG_LAYERING` — D644
- **easy** · Ask for a PNG in chat on the Antigravity sign-in and through OpenRouter with a Gemini model ("a lemon icon as a PNG"): the card's file is a `.png` and the model says it was converted — D646
- **easy** · If Google adds WebP, or a compression setting, to `responseFormat.image`, offer them on Gemini; neither is documented or offered today — D646
- **easy** · Ask for an animated GIF and an SVG in chat with gpt-image-2.6 on the OpenAI key ("a bouncing ball as a GIF", "a boat icon as an SVG"): the GIF plays in the card, the SVG is drawn in it, a click saves it, nothing opens — D648
- **medium** · An SVG from reference pictures (`/v1/images/edits`, multipart): how `svg.model` is sent in a form, then allow `reference_images` with `svg` — D648
- **easy** · Cost an OpenAI picture on a key from `usage` (image tokens) and an SVG's `svg_usage` (its author's tokens): no OpenAI picture is costed today — D648
- **easy** · A GIF or an SVG through the Codex sign-in: whether its backend takes them (the Codex client sends `gif` for its animations) — D648
- **easy** · The OpenAI key still lists chatgpt-image-latest, gpt-image-1.5 and gpt-image-1-mini, which OpenAI shut down on 1 Dec 2026: Refetch the key in Models → Keys and check they drop off — D647
- **easy** · A Google key asks one picture a request from the start (`picturesPerRequest` 1, no `candidateCount`): every picture model tried refuses it — gemini-3.1-flash-image (D437), and gemini-2.5-flash-image, gemini-3.1-flash-lite-image and gemini-3-pro-image-preview (HTTP 400 *Multiple candidates is not enabled for this model*, 2026-12-07) — so each count above 1 now spends one refused request first. Say so in Settings → Image's Pictures row — D438
- **medium** · Play a large shown video as it streams, with seeking, instead of reading it whole first: a link that lasts while the card is open and answers Range requests, served only as audio or video — D433
- **easy** · Try D418 live on Antigravity, Codex and Claude, with the shell on: `show_files` is offered only where the chat can run commands. On the OpenAI, Google and OpenRouter keys with the shell off (2026-12-07) the models looked with `ready_images` instead and read the picture; Claude Haiku said it was "shown above" when nothing was shown — D418
- **medium** · PDFs to the model the same way (`see` on a PDF): Claude `document` blocks, Gemini `inlineData` `application/pdf`, OpenAI `input_file` — D418
- **easy** · Try ready_images live on Antigravity IDE, and on Codex and Antigravity CLI with many pictures at once and one near their size (neither documents its limits). Passed on the OpenAI, Google and OpenRouter keys (2026-12-07: three at once, all read) — D429, D430
- **easy** · Look at the picture cards' facts (D417) for an old picture measured on load and a shown camera JPEG (`show_files`, so with the shell on). A made picture with a long model name passed at 360 px, light and dark (2026-12-07) — D417
- **easy** · Try D415 on a Claude subscription chat: Settings → Image's Default says it draws nothing. Choosing a Google key's and then an OpenAI key's image model, drawing with each, and the table marking who draws passed (2026-12-07, in an OpenRouter chat) — D415
- **easy** · The Codex client's other ways: GIF output (`output_format: "gif"`, `frame_count`, `frame_duration_ms`) and "the last N pictures in the conversation" as references (`num_last_images_to_include`) — D378
- **easy** · Measure how many references the Codex sign-in (`/codex/images/edits`) and Antigravity take, and say each backend's limit in the tool. An OpenAI key (`/v1/images/edits`) and a Google key (`gemini-3.1-flash-image`) each took 16 and 40 small references without refusing (2026-12-07); whether all are used cannot be seen — D409
- **easy** · Try D411 live:
  - Antigravity with `resolution: "4K"` and `aspect_ratio: "21:9"`: does its backend honour `imageSize`? Check the saved picture's pixels.
  - The Codex sign-in with `quality: "high"`, `output_format: "webp"` and `output_compression: 70`: accepted, and a WebP back?
- **medium** · A Gemini cutout with a softer edge: key from the border's actual colour rather than fixed #00FF00, or ask for a second, white-background picture and difference-matte the two — D411 Seen 2026-12-07: on curly hair (gemini-3.1-flash-image) the background is gone but a green fringe stays along the hair.
- **easy** · An OpenAI key's mask edit keeps everything outside the hole (measured: 0.00 mean change, 2026-12-07) but the hole is filled without continuing the picture: a red bird on black inside a yellow sign. Try telling the model to match the surroundings, or send the picture with the hole filled from its neighbours — D410
- **medium** · A mask for the Codex sign-in: one test call to `/codex/images/edits` with a `mask` (`{ "image_url": "data:…" }`, as `images` takes), and offer `mask_image` there if it is honoured — D410
- **medium** · Paint a mask in the panel: a brush over a picture in the chat, saved as a PNG beside it, its path put in the message — D410
- **easy** · Try D408 on Antigravity and Codex: attach a picture, ask for a change a few turns later ("make the photo a watercolour"), and check the card says "Changed a picture". Passed on a Google key (2026-12-07: the photo went as the reference) — D408

## feat(chat)

- **easy** · Minimize Antigravity, then press **○ Inactive** in the viewer: the window comes back on the PC and the button reads **● Active**. With two Antigravity windows minimized, the one restored is the tab's — D509
- **easy** · In the viewer on Antigravity: the boxes read 1280 × 720 and nothing changes until **Apply**; type 1600 × 900 and Apply, the page is laid out at that size; **⟲ Default** gives it its own size back. Minimize Antigravity: within 3 s the button reads **○ Inactive** with a card over the page; press it and the window comes back (if it does not, note whether the agent's note appears) — D508
- **easy** · In the viewer on Antigravity with two windows open, click the other window's tab: besides the viewer switching, that window comes to the front on the PC (or flashes in the taskbar if another program is in front) — D507
- **easy** · After a restart, with the hosted shell mode on auto (or an allowlist entry for `echo`), ask the model in a conversation with "Let the model manage tasks" on to schedule `echo hi` as a command in two minutes: its row should read **Switched on by the model** and the command should run at that time, in the background (D595: a window only with Show window ticked), its output in the chat. With the mode on approve, the same ask should save it off, and the model should say only you can turn it on — D479
- **watch** · In a conversation past half its window (the context line over 50%) that runs commands, Overview's **last reply · cache** for the next message should still read most of the prompt back until the compaction at 70% — D466
- **easy** · After a restart and reload, on the Claude subscription, ask for something that runs a command, then ask a follow-up within five minutes: Overview's **last reply · cache** for the follow-up should read nearly all of its prompt back (only the answer and the new question written), and Overview should show the earlier turn as `[tool_use …]` and `[tool_result]` lines — D463
- **easy** · After a restart and reload, send two messages on the Claude subscription within five minutes, then open Overview: **last reply · cache** should list each call, the second message's first call reading most of its prompt back ("…% from cache"); a call reading 0 is a miss — D461
- **easy** · After a restart, in a conversation with commands in it, ask for something that needs a listing then a change; the reply should run the listing rather than write one, and Overview should show `[record]` lines on the user side, none inside a reply. If a model still writes a `[ran]` block, its round's calls should not run and the reply should say "Made-up command results" — D456
- **medium** · Split a conversation's file if saves get slow: it is one JSON file rewritten whole about once a second while a reply streams, and with messages, compactions, runs and reasoning uncapped it can grow without bound (output past 256 KB is in run logs already) — D389
- **easy** · A background command past 256 KB logs until it ends, with no ceiling (as asked); a server that logs heavily for days fills the disk. Watch for it — D389
- **easy** · Open a `pack_files` zip past 4 GB in Finder/Archive Utility and in Windows Explorer, and Download one from the web panel on another computer. Passed 2026-12-07: a 4.5 GB folder made a ZIP64 zip that `unzip -t` and Python's `zipfile` read clean, and Stop mid-pack kept nothing — D390
- **easy** · Preview a single-file download, as an upload has (a picture, text or a PDF up to 10 MB) — D390
- **easy** · `show_files` from the web panel on another computer: a picture, a log and a video shown and downloaded there. On this machine it passed 2026-12-07 (picture, log, PDF, mp4, 60 MB video, a moved file) — D392

## feat(keys)

- **easy** · Send one turn at Max on GPT-6.3 Astra through an OpenAI key, and one at none on GPT-5.6 Luna: both answer with no "sent at" line; the first's reasoning tokens well above an xhigh turn's — D643
- **medium** · Persistent mode on GPT-6.3 Astra (left for later, 2026-12-15): `reasoning.experimental.persistent.deadline: "24h"` with no effort, the hosted `clock` tool and `background: true`, followed by its resumable stream; a live card with its deadline, Stop as a cancel, "Keep going" by `configuration_update`. Needs `store: true` for that turn — D643
- **medium** · Pro mode (`reasoning.mode: "pro"`) on supported GPT-5.6 and GPT-6 models (not GPT-6.3 Astra): "aggregates the model work", more tokens; offer it beside Effort — D643
- **easy** · Send a reply with a tool round, and press Compact, on an OpenRouter chat model: the cost after "Took …" and in the summary's footer should match those requests on OpenRouter's activity page (in your browser) — D634
- **easy** · Models → API → OpenRouter: the picker lists eight models, DeepSeek V4.1 Flash 1214 chosen. Send one message on it at effort none, one on DeepSeek V4.1 Flash 1017, one on DeepSeek V4 Pro 0813, one each on Amazon Ergo and Ergo (TEE) (Effort greyed out), and one each on Qwen4 35B A3B, its TEE twin and Qwen4 Max with a picture attached: all answer — D607, D608, D609, D641
- **easy** · Check D416's costs on the cards against OpenRouter's activity page (in your browser). The rest passed (2026-12-07): 689 models listed, a text model's second turn read 15,585 of 15,609 tokens from cache, a picture at 3:2 high with a transparent background (native on gpt-image-2.5-flare) and one with a reference and a transparent background where the model has none (emulated, cut out on flux-3-image) — D416
- **easy** · Show an OpenRouter key's credit on its card: `/api/v1/key` already returns `limit`, `limit_remaining` and `usage` at every check — D416
- **medium** · Other vendors on Model → Keys (Anthropic keys, through the Anthropic adapter). Left for now (2026-12-02). Found then: `providers/anthropic.js` answers with its configured model whatever a turn names, and sends no `cache_control`, so it needs a per-turn model and Claude's caching (as `claude.js` does) first; then the key vendor (`/v1/models` for the list and windows), Anthropic's prices with cache-write rates for D540's cost, and the Add form — D379, D380
- **medium** · Show the API organization's credit balance and grant expiry on a key's card. A project key can't read billing; it needs an admin key or the billing page — D379
- **easy** · Try live: a fallback moved to mid-turn, after tool rounds, is sent the first model's assistant turns as they came (tool calls, and any thinking signatures). Tested with scripted providers only; check each vendor pair takes the other's turns, as a model switch between turns must — D386
- **medium** · Reading replies aloud with a chat's Settings → TTS model: a 🔊 button on a reply, the voice to use, and the calls (`/v1/audio/speech` on an OpenAI key; `generateContent` with audio output on Google, raw PCM wrapped as WAV). The model is chosen and kept on the conversation, nothing speaks yet — D385
- **medium** · Prices the key cards don't show yet: OpenAI audio, realtime, transcription, speech and embeddings; Gemini speech, Live, transcribe, Omni video and Lyria (per minute, per song or by modality); Batch and Flex rates; data-residency uplift (+10% on OpenAI models from 2026-03-05) — D384
- **easy** · From 12 Jan 2027 Google charges cache writes on every Gemini 4 model at 1.25× its input price (the page's notice, read 2026-12-15); the Gemini 4 rows say "Implicit caching only" and price no write, so a turn's cost will read low after that day. Add the write rate as a dated change — D642
- **easy** · OpenAI's GPT-6.2 Sol page says the API refuses effort none; check whether an OpenAI key's Effort box offers none on it, and take it off if so — D642
- **easy** · OpenAI's access-gated models (GPT-6 and 5.6 Cyber, the Healthcare and Law configurations, GPT-6 Rosalind, Rosalind Research and Discovery) are on the pricing page but not in the table; add them if a key ever lists one — D642

## feat(subs)

- **easy** · Restart the agent and reload the extension. Subs shows **Google Antigravity (agy)**, signed in as your Google address; Connect on it reloads the card; its models are `agy`'s list with their windows, `gemini-4-hydrogen-xhigh`, `gemini-4-neon-xhigh` and `gemini-4-carbon-high` ticked on a first sign-in (D533); Add account does not list it — D512
- **easy** · On the agy card, the quota shows four bars — Gemini Models and Claude and GPT models, each Weekly and Five Hour — with their reset times, and Refresh reads them again — D513
- **easy** · Pick an agy model (`subs · agy · gemini-4-hydrogen-medium`) in a new chat and send two messages: both answer, the second knows the first, and the reply says "Thought for N tokens"; Stop during a reply ends it at once — D514
- **easy** · In an agy chat, ask it to remember something and to schedule a ping in two minutes: the memory line appears in the Memory tab, the task in the Scheduler, each call shown in the reply as with any model; with an agent attached, `ask_agent` works the same — D515
- **easy** · In an agy chat: attach a picture and ask what is in it — it answers from the picture; with Settings → Image on Default ask it to draw something — the picture shows as "Drawn by agy"; on the Scheduler, give a task an agy model in a non-agy chat — the warning shows under the model — D516
- **easy** · In an agy chat with a few turns, press Compact: the summary in Memory (`#smf1`) is agy's, the compaction record is `kagy-…`, and the next message starts a new agy conversation (its context chip shows the summary in the instructions, the reply knows what was said) — D517
- **easy** · The agy card reads "Connected · <address> · agy 1.5.21"; Sign out, and it reads "Not connected · agy 1.5.21 · agy itself is still signed in on this PC; Connect brings it back"; Connect brings it back — D518

## perf(cache)

- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt
- **hard** · Switching the cache between 5m and 1h (cache #3): not measured; switching may write fresh cache entries instead of reusing the ones there. Measure on Claude first, then fix only if it does.

## feat(browser)

- **easy** · With the short skill, ask a small local model to read a page's headings and click a button: it writes the full `node …/cdp/cdp.mjs` command and returns a value — D610
- **easy** · On a site whose file input or "add files" button sits inside a nested iframe, ask a model to attach a file: it runs `upload --frame`, the file lands, and no Windows dialog opens — D611

## watch

- More than 20 blocks in one turn (cache #9, restated 2026-12-02): Anthropic looks back at most 20 positions from a breakpoint for the previous cache entry, but a run of `tool_use` blocks counts as one position and so does a run of `tool_result` blocks, so parallel calls in a round never cause it. What still can is a single message of more than about 20 other blocks (a question with 20+ pictures attached): its request misses once, then caches again. If it is seen, put a breakpoint about 15 blocks into that message.
- Fallback turn starts cold (cache #5): a rate-limited turn sent to the fallback model reads its whole prompt uncached on that model. Back on the main model the cache is still there if within its lifetime (5 min or 1 h). Inherent to switching model; watch the cost.
- Idle past the cache lifetime (cache #6): after more than 5 min (or 1 h) without a message, Anthropic drops the cache and the next message writes the whole prefix again. Outside AIDA; watch whether a keep-warm is worth it.
- Intermittent: "a dialog nobody answers closes the app, which no tree kill reaches" (`agent/test/file-pick.test.js`) timed out at 45 s in the full suite on 2026-11-13 and passed alone. If it recurs, find what under load keeps the macOS dialog app from closing in time — D398
- Markdown parsing compatibility (emphasis nesting, list indentation, blockquote boundaries, table edge cases, inline-code whitespace): fix from real replies that render wrong, not toward CommonMark in the abstract — the parsers are tuned to how models write

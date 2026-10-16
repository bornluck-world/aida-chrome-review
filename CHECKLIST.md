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

- **medium** · Queue a call to a busy child instead of answering `busy` at once (declined in D265; D266 queues only a turn's own siblings for a slot) — D265. If queued: `feat(subagents)`.
- **hard** · Full typesetting of maths in replies (KaTeX: about 1 MB with fonts, vendored, its own markup) — worth it only if the Unicode drawing of D301 falls short on real replies. If yes: `feat(chat)`.

## fix(skills)

- **medium** · The installer's three size problems (D273), all still in `agent/src/skills/install.js`, and now on `master`:
  - unbounded unpacking: a 25 MB zip can inflate to about 25 GB (`inflateRawSync` with no output cap)
  - a local folder copied whole before it is checked (`cpSync`)
  - a GitHub download read whole before the 25 MB check (`arrayBuffer()`)

## feat(manage)

- **medium** · A files previewer under the Manage tab, for `.aida/uploads/` only: list what is there with the name each file was uploaded as (`uploads/index.json`), its size and date, and preview it (image, text, PDF), opened the same blob way in a new tab. Agent side:
  - `GET /uploads` lists from the index;
  - `GET /uploads/:stored` serves one file, by a stored name the index holds and nothing else. No paths, no `..`, nothing outside `UPLOADS_DIR` (`agent/src/uploads.js`).

## fix(subs)

- **medium** · A record copied from the CLI's file (auto-discovery or Refetch) shares its refresh token with the Codex/Claude app. Each refresh replaces the refresh token, so whichever refreshes first breaks the other's copy: AIDA gets stuck on 401 until Refetch, or the app gets signed out. Say on the card when the login is shared, and recommend AIDA's own sign-in. A different user in each app is not affected: AIDA refreshes only from `.aida/subs/<id>.json`
- **hard** · The Claude billing line's suffix: derived from the first user message; a fixed `81d` is sent for now — D275 (needs reverse engineering of the CLI first)

## feat(subagents)

- **medium** · Per-agent "ask me first" (a card to allow each call) and "only when mentioned" (`@name`) modes; today every call is automatic — D265
- **hard** · Fork mode: run a call on a copy of the child, so its history is left alone and a busy child can still be asked — D265
- **hard** · `ask_agent` for an MCP peer, outside → AIDA: Claude Code or Codex, connected to AIDA's `/mcp` server, gets a tool to ask one of AIDA's conversations and get its answer back. Today a peer gets only shell and browser tools (`agent/src/mcp/server.js`), set per peer in `config.mcp.peers`, so it needs its own per-peer switch, and a say in which conversations a peer may ask — D265
- **hard** · `ask_agent` for an MCP peer, AIDA → outside: an outside MCP server or agent attached as one of a conversation's agents (`#aN`), asked the way a conversation is. AIDA has no MCP client yet, so this starts with one: connecting, listing what the server offers, and what an answer is when it is not a chat reply — D265

## feat(subs)

- **medium** · The rest of Antigravity's request ids (needs a capture first, for how tool rounds count), as the IDE sends them on `streamGenerateContent`. `labels.trajectory_id` is sent since D284, which also confirmed live that `request.labels` is the right place. Each new id is made from the conversation id beside `promptCacheKey` and `trajectoryId`, kept on the record by the same rules, and `sessionId` stays the int64.
  - **`requestId`**, at the top of the body: `agent/<cascade_uuid>/<timestamp_ms>/<trajectory_uuid>/<step_index>`. The cascade is a second UUIDv4 of the conversation, and the trajectory is `trajectoryId`. The step index goes up by 2 per tool-free turn (71, 73, 75…) and is the number of steps already in the trajectory; how tool rounds count is not captured, so settle that first. Placement is from the six-request table, not yet sent live.
  - `request.labels.last_step_index`: the step index minus 1 (`"74"` beside step 75).
  - `request.labels.used_claude: "true"` on a Claude model; whether a Gemini turn sends `"false"` or nothing is not captured.
  - Not `labels.model_enum` (`MODEL_PLACEHOLDER_M403`, and it differs per variant: M403 low, M405 high) unless `fetchAvailableModels` gives each model its enum — check by logging one entry's keys. Not the telemetry calls (`recordCodeAssistMetrics`, `recordTrajectoryAnalytics`), nor the bootstrap ones (`listExperiments`, `loadCodeAssist`, `fetchUserInfo`, `fetchAdminControls`).
  - Not captured: whether a compaction starts a new trajectory — if it does, add the compaction count to what `trajectoryId` is made from.
  - Tests: the `requestId` shape and step count; on the wire through a stubbed `fetch`; live two-turn run, cached tokens no worse.

## perf(cache)

- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt

## test

- **hard** · The standing failures: the 0600 permission tests on Windows, the bridge tests, the MCP tests, `browser-tabs`, the late-reply-after-timeout test. Waits on `npm test` output from the Windows PC: `cd agent && npm test > test-out.txt 2>&1`, then the failing lines

## watch

- Browse's file dialog in front (D323), not yet tried on screen: click Browse on the Mac and on the Windows PC. The dialog changes take effect without restarting the agent; only the five-minute cleanup needs a restart. On Windows, check the cursor is still in the chat box after picking (the Alt tap)
- Markdown parsing compatibility (emphasis nesting, list indentation, blockquote boundaries, table edge cases, inline-code whitespace): fix from real replies that render wrong, not toward CommonMark in the abstract — the parsers are tuned to how models write

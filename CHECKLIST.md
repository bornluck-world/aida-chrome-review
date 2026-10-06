# Checklist

Everything still open, from any round. Each heading is a commit, written as
`type(scope)`: the points under it land together as that one commit. A new item
goes under the heading it would be committed as, or starts a new one. A finished
item is removed; what was done is in SUMMARIZE.md and the git history.

`decide` and `watch` are not commits: they say what they wait on. A `decide`
item's mark is the work once it is decided.

Difficulty, on each point:

- **easy**: one place in the code, the shape already known; an hour or two with tests.
- **medium**: several files or a new piece of UI, or one unknown to settle first; about a day.
- **hard**: a design question, live measurement or reverse engineering, or a change to how turns are sent; several days.

## decide

- **medium** · Try GPT-5.6+ `prompt_cache_options` / `prompt_cache_breakpoint` on the Codex backend (not in `codex.exe`'s request schema) — D276. Only if a live request accepts them: `feat(cache)`.
  - The shape, from notes not yet checked live: `prompt_cache_options: { mode, ttl }` at the root of the body; `mode` is `"implicit"` (the default, a breakpoint at the end of the latest eligible message) or `"explicit"` (cache only up to marked items; none marked caches nothing); `ttl` such as `"30m"` replaces `prompt_cache_retention`.
  - Per item in `input`: `prompt_cache_breakpoint: { mode: "explicit" }`, best at the end of the instruction or the tool list. Lookup: at most 2 before the latest developer message, 50 in the whole prompt.
  - Measure first: does the subscription backend answer 200 or 400 to each, and does a `ttl` or an explicit breakpoint raise cached tokens on a second turn over today's `prompt_cache_key` alone? Codex itself stays implicit, so if nothing improves, close this.
- **medium** · Give a subagent call a token or cost cap; today it has none — D265. If added: `fix(subagents)`.
- **medium** · Queue a call to a busy child instead of answering `busy` at once (declined in D265; D266 queues only a turn's own siblings for a slot) — D265. If queued: `feat(subagents)`.

## feat(subagents)

- **hard** · Fork mode: run a call on a copy of the child, so its history is left alone and a busy child can still be asked — D265
- **medium** · Per-agent "ask me first" (a card to allow each call) and "only when mentioned" (`@name`) modes; today every call is automatic — D265
- **hard** · `ask_agent` for an MCP peer — D265

## perf(cache)

- **easy** · Codex's `prompt_cache_key` is a UUIDv7, not the raw `c-…` conversation id, as the official client sends — decided. Stored on the conversation's record as `promptCacheKey` (`.aida/sessions/<id>.json`), and derived from its AIDA id: the timestamp from `createdAt`, the rest from a hash of the id, so it is the same on every device. Written when the conversation is created; one written before this gets its key on its next turn, derived the same way. A subagent's child has its own. A branch is a new conversation with its own id, so it gets a new key, derived from that id; the key is the agent's to write, never taken from a patch, so the copied lines do not carry the source's. Both Codex paths (subscription and API key) send it. Nothing else: no `thread_id`, `session_id` or `turn_id` on Codex — decided. Existing conversations miss the cache once. Overview's `cache:` line says `prompt_cache_key = UUIDv7 of the conversation`. Tests: stable, distinct, valid v7 with the right timestamp; on the wire through a stubbed `fetch`; live two-turn run, cached tokens on the second no worse.
- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt

## fix(skills)

- **medium** · The installer's three size problems (D273), all still in `agent/src/skills/install.js`, and now on `master`:
  - unbounded unpacking: a 25 MB zip can inflate to about 25 GB (`inflateRawSync` with no output cap)
  - a local folder copied whole before it is checked (`cpSync`)
  - a GitHub download read whole before the 25 MB check (`arrayBuffer()`)

## feat(subs)

- **medium** · Antigravity's conversation ids, as the IDE sends them on `streamGenerateContent`. Derived from the conversation id beside `sessionIdFor` (no migration; a subagent's child gets its own); `sessionId` stays the int64.
  - `request.labels.trajectory_id`: a UUIDv4 of the conversation, fixed for its life — settled. Six captured requests (`224916` Flows 12, 15; `233338` Flows 00, 03, 11, 14) carry one cascade (`280947c9-…`) and one trajectory (`c0646383-…`) across two sessions 45 minutes apart and four model switches, so neither time nor a model change starts a new one. The cascade is the conversation itself; the trajectory a second UUIDv4 derived from it, never the cascade's. Stored on the record as `trajectoryId` beside `promptCacheKey`, by the same rules: written at creation (or on the next turn for an older conversation), derived from the AIDA id, never from a patch, new for a branch. Not captured: whether a compaction starts a new trajectory — if it does, add the compaction count to what it is derived from.
  - `requestId`, at the top of the body: `agent/<cascade_uuid>/<timestamp_ms>/<trajectory_uuid>/<step_index>`, the cascade a second UUIDv4 of the conversation.
  - `request.labels.used_claude: "true"` on a Claude model; whether a Gemini turn sends `"false"` or nothing is not captured.
  - `request.labels.last_step_index`: settle what a step is first (AIDA's nearest is its count of model rounds).
  - Not `labels.model_enum` (`MODEL_PLACEHOLDER_M403`) unless `fetchAvailableModels` gives each model its enum. Not the telemetry calls (`recordCodeAssistMetrics`, `recordTrajectoryAnalytics`), nor the bootstrap ones (`listExperiments`, `loadCodeAssist`, `fetchUserInfo`, `fetchAdminControls`).
  - First check these lines against the raw body of Flow 00 (`capture-20261005-233338`): the summary they came from disagrees with D275's capture on `userAgent` (`"antigravity"` in the body; the long `antigravity/ide/2.5.5 (…)` is the header) and leaves out `requestType` and `systemInstruction.role`, so the placement is not yet trusted.
  - Overview lists the ids sent. Tests: stable per conversation, distinct across, valid v4, the `requestId` shape; on the wire through a stubbed `fetch`; live two-turn run, cached tokens no worse.

## fix(subs)

- **hard** · The Claude billing line's suffix: derived from the first user message; a fixed `81d` is sent for now — D275

## test

- **medium** · `turn-written.test.js`: "a question and its reply are written by the agent" and "the reply is on disk while it is still being written" fail intermittently, on an unchanged HEAD too
- **hard** · The standing failures: the 0600 permission tests on Windows, the bridge tests, the MCP tests, `browser-tabs`, the late-reply-after-timeout test

## watch

- `claude-opus-5` on the subscription reads its cache about one time in four (12 of 49) whatever is sent; Sonnet 9 of 9. Backend-side; re-measure later — D276
- "limit reset command" — never clarified; ask what was meant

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

- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt

## fix(skills)

- **medium** · The installer's three size problems (D273), all still in `agent/src/skills/install.js`, and now on `master`:
  - unbounded unpacking: a 25 MB zip can inflate to about 25 GB (`inflateRawSync` with no output cap)
  - a local folder copied whole before it is checked (`cpSync`)
  - a GitHub download read whole before the 25 MB check (`arrayBuffer()`)

## feat(subs)

- **medium** · The rest of Antigravity's request ids, as the IDE sends them on `streamGenerateContent`. `labels.trajectory_id` is sent since D284, which also confirmed live that `request.labels` is the right place. Each new id is made from the conversation id beside `promptCacheKey` and `trajectoryId`, kept on the record by the same rules, and `sessionId` stays the int64.
  - **`requestId`**, at the top of the body: `agent/<cascade_uuid>/<timestamp_ms>/<trajectory_uuid>/<step_index>`. The cascade is a second UUIDv4 of the conversation, and the trajectory is `trajectoryId`. The step index goes up by 2 per tool-free turn (71, 73, 75…) and is the number of steps already in the trajectory; how tool rounds count is not captured, so settle that first. Placement is from the six-request table, not yet sent live.
  - `request.labels.last_step_index`: the step index minus 1 (`"74"` beside step 75).
  - `request.labels.used_claude: "true"` on a Claude model; whether a Gemini turn sends `"false"` or nothing is not captured.
  - Not `labels.model_enum` (`MODEL_PLACEHOLDER_M403`, and it differs per variant: M403 low, M405 high) unless `fetchAvailableModels` gives each model its enum — check by logging one entry's keys. Not the telemetry calls (`recordCodeAssistMetrics`, `recordTrajectoryAnalytics`), nor the bootstrap ones (`listExperiments`, `loadCodeAssist`, `fetchUserInfo`, `fetchAdminControls`).
  - Not captured: whether a compaction starts a new trajectory — if it does, add the compaction count to what `trajectoryId` is made from.
  - Tests: the `requestId` shape and step count; on the wire through a stubbed `fetch`; live two-turn run, cached tokens no worse.

## fix(subs)

- **hard** · The Claude billing line's suffix: derived from the first user message; a fixed `81d` is sent for now — D275

## test

- **medium** · `turn-written.test.js`: "a question and its reply are written by the agent" and "the reply is on disk while it is still being written" fail intermittently, on an unchanged HEAD too
- **hard** · The standing failures: the 0600 permission tests on Windows, the bridge tests, the MCP tests, `browser-tabs`, the late-reply-after-timeout test

## watch

- `claude-opus-5` on the subscription reads its cache about one time in four (12 of 49) whatever is sent; Sonnet 9 of 9. Backend-side; re-measure later — D276
- "limit reset command" — never clarified; ask what was meant

# Checklist: D275–D279 (wire parity, prompt caching, Fast mode, compaction, retries)

Worked on `claude/panel-capabilities-skills`. `[x]` is done and verified; `[ ]` is
not done yet; `[ ] (later)` is deliberately left for a later round, and stays
unticked until it is done.

Decisions this rests on (from the 2026-10-06 captures and the handover):

| # | Item | Decision |
|---|---|---|
| 1 | Claude billing suffix | Derived from the first user message (`81d`, `f4d`, `69e` seen); keep a fixed `81d` for now |
| 2 | Antigravity `sessionId` | Send it per the API spec; it does not control caching |
| 3 | Antigravity `thinkingLevel` | `-low`/`-medium`/`-high` → `LOW`/`MEDIUM`/`HIGH`, Claude models only, budget 0; others send a budget and no level |
| 4 | Codex cached-token field | `input_tokens_details` (plural): `cached_tokens`, `cache_write_tokens` |
| 5 | Codex `prompt_cache_key` | Accepted; send the conversation id |
| 6 | GPT-5.6+ `prompt_cache_options` | Only if a live request accepts it |
| 7 | Codex Fast mode | `service_tier`, omitted when off; value settled live |
| 8 | Claude `scope: global` | Not sent |
| 9 | Claude TTL | 5 minutes everywhere |
| 10 | 1-hour markers on the API-key path | Not needed |
| 11 | Flow 18's 404 | No action; unexplained one-message `POST /v1/messages` |

## Step 0

- [x] Commit the popover row-height change on its own (`4ffae86`)
- [x] Remove the `ChatGPT-Account-Id` and plan type from `docs/user-agent-findings.md`

## D275 — the official clients' request fields

- [x] Claude fallback version and default user agent `2.1.289` / `agent-sdk/0.3.289`
- [x] Claude billing line `cc_version=2.1.289.81d; cc_entrypoint=claude-vscode;`, with the suffix's origin in its comment
- [x] Codex fallback package version `26.930.51102`
- [x] Antigravity envelope `userAgent: 'antigravity'`, `requestType: 'agent'`
- [x] Antigravity `request.sessionId`: signed 64-bit hash of the conversation id, as a string
- [x] Antigravity `thinkingLevel` from the model suffix, Claude models only, budget 0, through `describe()`
- [x] Detection yields the captured strings (Codex `unknown`, Claude profile `axios/1.15.2`, models request keeps the suffix); stored records re-recorded. `config.json` pins kept: they are the capture record the tests read
- [x] Tests, mutation check, full suite against the baseline
- [x] Live turn on Claude, Codex, Antigravity (Claude `-low` and Gemini)
- [x] SUMMARIZE.md D275, PLAN.md

## D276 — cache control, and Overview's order

- [x] System order: instruction → skills → working directory, then long memory → conversation summary
- [x] Claude: stable system block with `{type:'ephemeral'}`, memory its own block after it, top-level marker kept; no `ttl`, no `scope`, no extra beta flags
- [x] Claude: the uncommitted 1-hour usage parsing dropped
- [x] Antigravity: `cachedContentTokenCount` reported as cache reads
- [x] Codex: `input_tokens_details` read (old name as fallback), cached reads and writes banked across rounds; the API-key path's `ReferenceError` fixed
- [x] Codex: `prompt_cache_key` = conversation id
- [x] Overview: system shown as labelled parts in wire order with the cache marker; a `cache` parameter line
- [x] Tests, mutation check, full suite against the baseline
- [x] Live: Claude second request reads the cache, and after a memory edit still reads the stable part; Codex accepted with the key and reports cached tokens; Antigravity reports cache reads
- [x] SUMMARIZE.md D276, PLAN.md
- [ ] (later) `claude-opus-5` reads its cache about one time in four whatever is sent (Sonnet every time); backend-side, re-measure later
- [ ] (later) GPT-5.6+ `prompt_cache_options` / `prompt_cache_breakpoint`, only if the backend accepts them

## D277 — Codex Fast mode

- [x] Live: `"fast"` vs `"priority"` — `"fast"` is HTTP 400, `"priority"` accepted and faster (10.7 s vs 14.4 s median); the echo says `"default"` either way
- [x] `codex.js` sends `service_tier: "priority"` only when on; `describe()` reports it
- [x] Panel: Fast toggle per conversation on Codex models that offer a speed tier; followed across devices
- [ ] (later) Transcript shows the tier that ran — the echo says `"default"` even when `priority` ran, so there is nothing true to show yet
- [x] Tests, mutation check, full suite
- [x] SUMMARIZE.md D277, PLAN.md

## D278 — compaction keeps the cache (K2–K4)

- [x] K2: tool results are not halved again on every round past half the window
- [x] K3: the OpenAI-dialect loops shorten aged results in batches
- [x] K4: Codex reads its context window from the model
- [x] Tests, mutation check, full suite
- [x] SUMMARIZE.md D278, PLAN.md

## D279 — one retry rule

- [x] Antigravity and the Claude subscription retry on the shared ladder, connection errors included
- [x] Antigravity refreshes and resends on a 401; Claude's refresh, which never ran (`!isApiKey` tested the function), now does
- [x] Claude's fallback to Haiku is said beside the reply (a `model_fallback` event; the row restamped) instead of written into it; the "Claude Pro tier" wording goes
- [x] Tests, mutation check, full suite
- [x] SUMMARIZE.md D279, PLAN.md
- [ ] (later) Decide whether 400, 404 and 422 stay retried (the current rule) or are exempted

## Later, no number yet

Everything still open after D275–D279, in one place. The `(later)` items in the
sections above are repeated here.

**Decisions**

- [ ] (later) Whether 400, 404 and 422 stay retried (the shared rule's choice, ~2.4 s each) or are exempted — D279
- [ ] (later) Whether to try GPT-5.6+ `prompt_cache_options` / `prompt_cache_breakpoint` on the Codex backend (not in `codex.exe`'s request schema) — D276

**Prompt caching**

- [ ] (later) `claude-opus-5` on the subscription reads its cache about one time in four (12 of 49) whatever is sent; Sonnet 9 of 9. Backend-side; re-measure later — D276
- [ ] (later) K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- [ ] (later) K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt
- [ ] (later) The billing line's suffix formula (derived from the first user message; a fixed `81d` is accepted) — D275

**Codex Fast mode**

- [ ] (later) Show on a turn which tier ran — the completion echoes `"default"` even when `priority` ran — D277

**This branch**

- [ ] (later) The skill installer's three size problems (D273): unbounded unpacking (a 25 MB zip can inflate to ~25 GB), a local folder copied whole before it is checked, a GitHub download read whole before the 25 MB check
- [ ] (later) Land this branch on `master` once those are fixed
- [ ] (later) Delete the remote `claude/gallant-fermat-9h7x4c` (its commit is on `master` as `dffa8e7`)

**Tests**

- [ ] (later) `turn-written.test.js`: "a question and its reply are written by the agent" and "the reply is on disk while it is still being written" fail intermittently, on an unchanged HEAD too
- [ ] (later) The baseline's standing failures: the 0600 permission tests on Windows, the bridge tests, the MCP tests, `browser-tabs`, the late-reply-after-timeout test

**Standing, from before this round**

- [ ] (later) Rotate the Anthropic refresh token that was exposed earlier
- [ ] (later) "limit reset command" — never clarified

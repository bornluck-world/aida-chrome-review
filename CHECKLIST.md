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

- **easy** · Retry 400, 404 and 422 (the shared rule's choice, about 2.4 s each) or exempt them — D279. If exempted: `fix(providers)`.
- **medium** · Try GPT-5.6+ `prompt_cache_options` / `prompt_cache_breakpoint` on the Codex backend (not in `codex.exe`'s request schema) — D276. Only if a live request accepts them: `feat(cache)`.
- **medium** · Give a subagent call a token or cost cap; today it has none — D265. If added: `fix(subagents)`.
- **medium** · Queue a call to a busy child instead of answering `busy` at once (declined in D265; D266 queues only a turn's own siblings for a slot) — D265. If queued: `feat(subagents)`.

## feat(subagents)

- **hard** · Fork mode: run a call on a copy of the child, so its history is left alone and a busy child can still be asked — D265
- **medium** · Per-agent "ask me first" (a card to allow each call) and "only when mentioned" (`@name`) modes; today every call is automatic — D265
- **hard** · `ask_agent` for an MCP peer — D265

## feat(codex)

- **easy, blocked** · Show on a turn which tier ran. Blocked: the completion echoes `"default"` even when `priority` ran, so there is nothing true to show yet — D277

## perf(cache)

- **hard** · K7: the panel re-sends a turn's tool rounds flattened to prose (`withEvidence`), so the next turn misses the cache from that turn's first reply
- **hard** · K8: local models share one sequence, so a conversation switch or a subagent on the same model re-reads the whole prompt

## fix(skills)

- **medium** · The installer's three size problems (D273), all still in `agent/src/skills/install.js`:
  - unbounded unpacking: a 25 MB zip can inflate to about 25 GB (`inflateRawSync` with no output cap)
  - a local folder copied whole before it is checked (`cpSync`)
  - a GitHub download read whole before the 25 MB check (`arrayBuffer()`)

## fix(subagents)

- **easy** · The panel caps Add agent at a fixed 8 (`MAX_AGENTS` in `panel.js`), so raising `agents.maxAttached` changes nothing on screen; read the limit from the agent — D265
- **easy** · No time limit on a call, so a stuck child holds the parent's turn until Stop; add `agents.maxSeconds` — D265
- **easy** · The parent's saved card keeps 4,000 characters of the reply (`KEPT_OUTPUT_CHARS`) while its model received up to 8,000 (`agents.replyChars`) — D265

## fix(subs)

- **hard** · The Claude billing line's suffix: derived from the first user message; a fixed `81d` is sent for now — D275

## test

- **medium** · `turn-written.test.js`: "a question and its reply are written by the agent" and "the reply is on disk while it is still being written" fail intermittently, on an unchanged HEAD too
- **hard** · The standing failures: the 0600 permission tests on Windows, the bridge tests, the MCP tests, `browser-tabs`, the late-reply-after-timeout test

## chore

- **easy** · Land `claude/panel-capabilities-skills` on `master` (8 commits ahead, none behind), after `fix(skills)` above
- **easy** · Rotate the Anthropic refresh token that was exposed earlier (by hand, outside the repo)

## watch

- `claude-opus-5` on the subscription reads its cache about one time in four (12 of 49) whatever is sent; Sonnet 9 of 9. Backend-side; re-measure later — D276
- "limit reset command" — never clarified; ask what was meant

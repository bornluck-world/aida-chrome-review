# agy — Google Antigravity CLI as an AIDA model

**Status: built**, D512–D518 (the Subs card, quota, chat, AIDA's tools, pictures, compaction, and what those left out), 2026-12-02; follow-ups D519–D526 the same day (macOS, Update and the installer line, the picker's name, a message too long for `agy`, handovers between agents; §9). Where building measured a better way than this plan, the part says **(built, D5xx)**; SUMMARIZE.md has each item as built. D514 changed the plan where it measured better ways; those parts are marked **(built, D514)**. Written 2026-12-02 from the Antigravity CLI docs,
`agy` 1.5.21's own `--help`, and a live probe on this PC on the user's
Antigravity account (with their OK). Decision numbers D512–D517 are proposed
and will be taken in order when each item is built. No credential, token or
account address is recorded here.

AIDA runs Google's own `agy` binary in print mode (`agy -p`), one process per
turn. It does **not** use the locked Antigravity subscriptions of
[D511](../SUMMARIZE.md#d511) and holds no token of its own: `agy` signs in,
makes its own calls and keeps its own conversation. AIDA keeps what it keeps
for every conversation: the transcript, memory, tasks, agents and tools.

---

## 1. What `agy` is on this PC

| System | Path | Version | Note |
|---|---|---|---|
| Windows | `%USERPROFILE%\.gemini\bin\agy.exe` | 1.5.21 | `agy.version.json` beside it; kept current by the auto-updater |
| Windows | `%LOCALAPPDATA%\agy\bin\agy.exe` | older (2026-11-26) | an earlier install, with a `.old` copy left by an update |
| macOS (D519) | `~/.gemini/bin/agy` | 1.5.21 | `agy.version.json` beside it; not on `PATH` |

On Windows neither folder is on `PATH`; the Antigravity IDE's `bin` on
`PATH` holds `antigravity-ide`, not `agy`. `agy` has no `--version`: the
version is the one in `agy.version.json`.

Its own data: `~/.gemini/antigravity-cli/` (`conversations/<id>.db`, one
SQLite file per conversation; `settings.json`; logs; `brain/<id>/`, where it
also saves an MCP result too long to show its model, §8). Sign-in is kept in
the system's keyring (the Windows Credential Manager), not in a file.
`~/.gemini/google_accounts.json` `active` names the signed-in account.

Installed by Google's own line (D523 runs it in the pre-installation
scripts; the card shows it where there is no `agy`, D519):
`irm https://antigravity.google/cli/install.ps1 | iex` in PowerShell,
`curl -fsSL https://antigravity.google/cli/install.sh | bash` on macOS and
Linux.

---

## 2. What the probe established

All on `gemini-4-hydrogen-low` unless said. About 125k input tokens in all.

### 2.1 Commands that cost nothing

| Command | Answer |
|---|---|
| `agy models` | 20 models, `slug<TAB>label`: Gemini 4 Neon / Carbon / Hydrogen at low–xhigh, Orchestrator (Neon, Carbon, Argon), Claude Opus 5.5 and Sonnet 5.5 at low/medium/high. No context window. |
| `agy -p /usage --output-format json` | 0 tokens, `num_turns: 0`. `command.data.groups[]`, each with `name`, `description` (the models in it) and `buckets[]`: `id` (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`), `window` (`weekly`, `5h`), `remaining_fraction`, `reset_time`, `description`. |
| `agy -p /help --output-format json` | The slash commands print mode accepts: `agents`, `changelog`, `config`, `credits`, `effort`, `help`, `hooks`, `model`, `permissions`, `plugin`, `skills`, `usage`. **No `/compact`.** |
| `agy -p /permissions --output-format json` | The rules by scope (`project`, `shared`, `global`). This PC's shared scope allows `command(powershell)`. |
| `agy -p "…" --conversation <unknown id>` | `status: ERROR`, `error: conversation "<id>" not found`, exit 1, 0 tokens. |

A leading `/` from Git Bash becomes a path (`C:/Program Files/Git/usage`) and
is sent to the model as a prompt. The agent spawns `agy` directly, never
through a shell, so this cannot happen there.

### 2.2 A turn in `stream-json`

One JSON object per line:

```
{"event":"init","conversation_id":"…","init":{"model","cwd","tools":[60 names],"permission_mode":"request-review"}}
{"event":"step_update","step_update":{"conversation_id","step_index","state":"ACTIVE|DONE|ERROR","step_type":"user_input|system_message|agent_response|tool|checkpoint","text_delta"?,"tool_info"?,"usage"?,"duration_seconds"?}}
{"event":"result","result":{"conversation_id","status","response","duration_seconds","num_turns","usage",…,"denied_actions"?}}
```

- `text_delta` on `agent_response` steps is the reply in pieces.
- A `tool` step carries `tool_info: {name, parameters, output | error}`.
- A finished model step carries its own `usage`:
  `input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens`,
  `total_tokens`.
- **`result.usage` is the whole conversation's**, summed across turns (34,857
  after three turns = 15,850 + 2,293 + 16,714), and `num_turns` counts the
  conversation's turns. A turn's own usage is the sum of its steps'.
- `agy` puts a `system_message` step into every turn after the first. Its
  text, read from `agy`'s own log, is a notice that "All your subagents and
  background tasks have been stopped due to server restart" — each `-p` run
  starts its own `agy` server, so every resumed turn gets it.
- **No thinking text anywhere.** The stream carries only `thinking_tokens`;
  `agy`'s own logs (`brain/<id>/.system_generated/logs/transcript.jsonl`
  and `transcript_full.jsonl`: `USER_INPUT`, `PLANNER_RESPONSE`,
  `SYSTEM_MESSAGE`, each with `content`, `model` and token counts) hold the
  reply and no reasoning; nor does the conversation's database
  (`conversations/<id>.db`, table `steps`: the reply and a binary blob).
- **Nor does `agy acp`.** Three ACP sessions (`initialize`, `session/new`,
  `session/set_model`, `session/prompt`): Hydrogen Low thought 40 tokens,
  Neon High 253, Claude Sonnet 5.5 Low 0; each sent one
  `agent_message_chunk` and **no `agent_thought_chunk`**, only
  `usage.thoughtTokens`. So `agy` gives no thinking text in either mode.
- What ACP does offer beyond `-p`, for later: `_meta.antigravity.systemPrompt
  .append`, `promptCapabilities.image: true`, `mcpServers` per
  `session/new`, `session/load`/`resume`/`list`, `auth.logout`, and
  permission requests sent to the client.
- A refused permission does not stop the run: the tool step ends `ERROR`,
  `result.denied_actions` lists it, stderr explains, exit 0.

### 2.3 Continuing a conversation

- `--conversation <id>` continued it from a new process: asked in the next
  run, the model recalled the word given in the first.
- It also worked **from another working folder**.
- `agy` makes the id; it refuses one it did not make (2.1). Every id seen
  was a UUIDv4 (8 of 8).

### 2.4 The cache

Google's, on the server, automatic. Nothing in `agy` sets or extends it.

| Turn in one conversation | Gap since the turn before | Sent | From cache |
|---|---|---|---|
| 1 (new) | — | 15,850 | 0 |
| 2 (new process) | ~1 min | 16,094 | 13,801 (86%) |
| 3 (new process) | ~15 min | 16,714 | 0 |
| 4 (new process) | 15 s | 16,955 | 14,665 (86%) |
| 5 (new process) | 5 min 14 s | 17,196 | 14,906 (87%) |
| 6 (another folder) | > 15 min | 17,496 | 0 |

- It carries across processes, so one `agy -p` per turn loses nothing.
- It lasts at least 5 minutes and less than about 15.
- It is per conversation: a new conversation's first call read nothing, even
  a minute after another with the same tools.
- Every conversation starts at about 16k tokens of `agy`'s own prompt and 60
  tools.
- Not known: whether a change of folder, model or effort mid-conversation
  costs the cache (turn 6 was past 15 minutes anyway).

### 2.5 MCP tools

- A server in `<workspace>/.agents/mcp_config.json` was started by `agy` and
  its tool called as `call_mcp_tool {ServerName, ToolName, Arguments}`.
- An environment variable set on `agy` **reached the MCP server** it started.
- Without a rule the call is refused (`mcp(aidaprobe/probe_env)`).
  `--settings '{"permissions":{"allow":["mcp(regex:aidaprobe/.*)"]}}'` is
  still refused; `"mcp(aidaprobe/probe_env)"` — the exact tool — is allowed.
  `--settings` holds for that run only and is never saved.

### 2.6 Pictures

- No image flag on `-p`. `--input-format stream-json` takes `text` blocks
  only; any other block ends the session with an error (headless docs).
  Paste (Ctrl+V: PNG, JPEG, GIF, WebP, BMP, TIFF, SVG; MP4, MOV, WebM, AVI)
  is the interactive prompt box's alone.
- **A picture on disk works.** Asked "Look at the image @pic.png in this
  folder. What text is written in it?", `agy` called its own `read_file` on
  the PNG, unasked (inside the working folder), and answered "ZEBRA 47",
  correct. One more model step; the picture's share of its 3,441 new tokens
  is roughly 1–2k (13,824 more came from cache).
- An `@path` in a `-p` prompt is plain text: the model reads the file with
  its tool, it is not attached.
- **`agy` draws pictures** ("Generate a simple picture: a red circle on a
  white background"). It hands the job to a built-in subagent through
  `invoke_subagent`, seen as a `step_type: "subagent"` step with
  `subagent_info.subagents[]`: `type_name: "image-generator"`,
  `initial_prompt`, its own `conversation_id`, `log_uri` (its
  `transcript.jsonl`) and `workspace_uris`.
- The pictures land in `~/.gemini/antigravity-cli/brain/<the parent's
  conversation id>/` (beside `.system_generated/`, `.user_uploaded/`,
  `scratch/`), not in the working folder: two 1024×1024 JPEGs,
  `red_circle_<ms>.jpg` and `red_circle_pure_white_<ms>.jpg`; the answer
  named the second. The parent's three steps used ~21k tokens (14k cached);
  the picture's own cost is not in `usage`.

- **A picture from an MCP tool reaches the model.** A dummy tool returning
  `[{type:'text'}, {type:'image', mimeType:'image/png', data}]`: `agy`
  wrote the picture to `brain/<id>/.system_generated/steps/<n>/media_0.png`,
  put "[Resource offloaded to file:///…]" in the tool output, and the model,
  told not to read any file, answered "ZEBRA 47". No `read_file` step. So
  `ready_images` works through MCP as it is.

### 2.7 The browser

- `agy`'s browser tools go through the Chrome DevTools MCP server, which
  attaches to a Chrome already running with remote debugging switched on
  in `chrome://inspect/#remote-debugging` (Chrome 144+, an Allow prompt)
  ([docs/commands/browser](https://antigravity.google/docs/commands/browser/)).
  No setting, flag or variable names a port, host, Chrome path or profile
  (settings schema, CLI reference).
- The binary holds an internal `browserCdpPort` (`browser_cdp_port`), but
  `--settings '{"browserCdpPort":19222}'` is refused:
  `unknown setting "browserCdpPort"`, exit 1. Chrome on 19222 (Chrome 156)
  was not touched: 9 pages before and after.
- So `agy` cannot be pointed at the user's Chromes on 19222/19223.

### 2.8 Context windows

- `agy models` gives none. The docs give one: Gemini 4 Neon "Up to 512K
  tokens" ([docs/models](https://antigravity.google/docs/models/)).
- **AIDA already holds them**: the `limits` of the Antigravity records,
  `.aida/subs/antigravity.json` and `antigravity-cli.json`, stored when
  those accounts were signed in, have `contextTokens` and `maxOutputTokens`
  for all 20 `agy` models (41 models in all):
  - Gemini 4 Neon, Carbon, Hydrogen (every effort), Orchestrator and
    Orchestrator (Neon): 1,048,576 in, 262,144 out;
  - Orchestrator (Argon): 1,048,576 in, 65,536 out;
  - Claude Opus 5.5 and Sonnet 5.5: 1,000,000 in, 128,000 out.
- Read from the local file only: the subscriptions stay locked (D511) and
  nothing is asked of Google. Neon's stored 1,048,576 is twice the docs'
  512K.

### 2.9 Not tested

- Whether `agy` condenses a long conversation by itself (`checkpoint` steps),
  and what such a step carries. Finding out means filling a conversation,
  perhaps a million tokens or more. Still not tested (Q4).
- ~~How to deny `agy`'s own tools~~: a custom agent with `tools: []`
  (D514).
- ~~`agy conversations compact <id> --yes`~~: the flag goes before the id,
  `compact --yes <id>` (D517).
- ~~Switching the user's plugins off for one run only~~:
  `.agents/plugins.json` `exclude` in AIDA's conversation folder (D514).
- ~~`--conversation` with the message on stdin~~: works (D514).
- ~~How long `agy` waits on one MCP call~~: 3 minutes (D515).
- ~~How long a message, and how long an MCP result, `agy` takes~~: about
  192,000 and 10,000 characters (D524, §8).
- ~~`agy acp --login`~~ tried in D512: it prints Google's link (redirect
  `antigravity.google/oauth-callback`) and waits for the code to be pasted
  into it; it opens no browser.
- Exit code of a stopped run.

---

## 3. Design

```
AIDA chat turn ──► agy/provider.js ──spawn──► agy --input-format stream-json --output-format stream-json
                        ▲     cwd = the conversation's working folder           (message on stdin)
                        │     --agent aida (.agents/agents/aida.md: tools: [], system text as its prompt)
                        │     [--conversation <trajectoryId>] --model <id>
                        │     --settings {permissions: allow mcp(aida/<tool>)}   [D515]
                        │     env AIDA_AGY_TURN = <this turn's token>            [D515]
                        │                         │ call_mcp_tool aida/<tool>
                        │                         ▼
   turn's executeTool ◄── /mcp/turn (token-bound) ◄── node agent/src/mcp/agy-stdio.js
   (dispatchTool: approval cards, limits, scribe — as for any model)
```

### 3.1 One `agy` process per turn (built, D514)

- Spawned with no shell, `cwd` the conversation's working folder, the
  message on stdin (`--input-format stream-json --output-format
  stream-json`), `--agent aida`, `--model <id>` (the id carries the effort).
- Only what `agy` has not seen is sent; `agy` holds the history
  (`message.js`, `planTurn`, and `.aida-agy.json` in the folder: continue
  only while `agy` holds exactly what AIDA sent it).
- `step_update` lines become AIDA's events: `agent_response` text →
  `text`; `tool` steps → read-only tool chips (ran by `agy`, kept with their
  output in the transcript, cut to the usual tool limits); the turn's summed
  step usage → `done`.
- Stop kills the process. `--print-timeout` is not used; AIDA's own turn
  limits apply.
- A run that ends `ERROR` becomes an `error` event with `agy`'s message.
  "authentication required" says to sign in on the agy card.

### 3.2 The conversation id: `agy` makes it, AIDA stores it as `trajectoryId`

Every record already has a `trajectoryId`, derived from its own id at creation
(`trajectoryIdFor`, D284). For an `agy` conversation:

| Stored `trajectoryId` | Meaning | The turn |
|---|---|---|
| equals `trajectoryIdFor(session.id)` | no `agy` conversation yet | `agy -p` with no `--conversation`, the opening message (3.4); `init.conversation_id` is stored as `trajectoryId` |
| anything else | `agy`'s id | `agy -p --conversation <trajectoryId>` |

- Stored by a new `ctx.sessions.adoptTrajectory(id, value)`, which takes only
  a UUIDv4 (anything else would be replaced by `ensureKeys`). A non-v4 id is
  logged (`agy_id_not_v4`) and kept for this agent run only.
- **"Not found"** is only a safety net (a conversation removed in `agy`, or an
  old Renew id): the turn starts a new `agy` conversation and stores its id.
- **Renew** (D500) on an `agy` conversation puts the derived value back, so
  the next turn starts a new `agy` conversation. `RENEWED_BY_TYPE.agy =
  'trajectoryId'`.
- **A branch or a subagent's child** has its own derived value, so its own
  `agy` conversation, started from its own transcript.
- **Back from another model, always a new `agy` conversation (Q14)**: if
  the conversation's last reply was not from `agy`, the derived value is put
  back and `agy` starts again with instruction, memory and a recap of the
  transcript since the last compaction. Never a continuation of the old one
  with only the missed turns, so `agy` never holds a history that differs
  from AIDA's record. The old one is kept and shrunk as after a compaction
  (Q2).
- **From `agy` to another model** (OpenRouter, say): the other model is sent
  AIDA's record as for any switch — instruction, memory, the transcript
  since the last compaction, the `agy` turns' replies and the AIDA tool
  calls they made. `agy`'s own prompt and `system_message` steps were never
  AIDA's and are not missed; no thinking text was kept, so none is
  replayed. A transcript too big for the new model is compacted first
  (D467) — by `agy`, its conversation being the current one, as
  `kagy-<id>`. A compaction made while on the other model closes the `agy`
  conversation too.
- **Fallback in a turn**: `agy` out of quota hands the turn to the
  conversation's fallback from AIDA's record; what `agy` did so far stays
  recorded; the next `agy` turn follows the rule above.
- `labels.trajectory_id` is only sent by the locked Antigravity path; nothing
  there changes.

### 3.3 Compaction: a summary from `agy`, a new `agy` conversation, the same AIDA conversation

```
AIDA conversation (one id, one transcript)
 ├─ agy conversation A   turns 1…n
 │   └─ Compact: one more A turn asking for the summary (tools denied, mostly cached) → #smf1
 │      trajectoryId ← the derived value
 ├─ agy conversation B   opens with instruction + memory (#smf1) + the next message
 │   └─ B's id → trajectoryId
 └─ … at the next compaction, the same
```

- **The summary is `agy`'s.** One `agy -p --conversation A` turn with AIDA's
  compact instruction and every tool denied. `agy` sees its whole context,
  its own tool output included, which AIDA's record holds only in part. Right
  after a turn it is ~86% cached.
- **Fallback: AIDA's own compaction** from its record, as today, split into
  parts when too big (D434), when that turn fails (too long, refused,
  signed out).
- **Renew (D560)** puts the derived id back, as a finished compaction does,
  not a random one: the next turn starts a new `agy` conversation with a
  recap; A is left on disk, not shrunk, and no record is added.
- **Only when `agy` answered last (D556).** After another model's reply (a
  fallback's included), A holds none of its turns, so the summary is written
  from the record by the agy model, and A is still closed.
- **A part as several messages in one run (D558, replacing D557's
  one-message parts).** The summary from the record goes to `agy` as one
  stdin line per ~150,000 characters, each a turn of the same run, the last
  answered with the summary, so a part sized to the window goes in whole
  (measured: two lines of 150,000 read whole; two text blocks in one message
  cut at ~192,000). A `checkpoint` in that run divides the part and asks
  again.
- **Shown in the chat while it runs (D563).** `agy` gives no reasoning text,
  so the card says how many tokens it thought (from its steps' `usage`), its
  steps say which message it is reading ("agy is reading message 2 of 3")
  and when it condensed its context, and its reply is shown as it is
  written (the "OK"s, then the summary).
- **A is kept, and shrunk (Q2; built, D517).** Once the summary is saved,
  `agy conversations compact --yes <A>` shrinks A on disk — the flag before
  the id, measured — and `agy` keeps the original as a backup in its
  `conversations_precompact/`; `--undo <A>` restores it. A compact that fails (A still `active`, say) is logged and
  left; nothing else waits on it.
- **The compaction record's id is `kagy-<A's id>`**, the `agy` conversation
  it closed, in place of `k-<random UUID>`
  ([routes/chat.js](../agent/src/routes/chat.js), `compactStoredSession`).
  - Its own prefix, because a random `k-<UUIDv4>` and `k-<agy id>` would look
    the same: `kagy-` says from the id alone, in the file or a log, that it
    closed an `agy` conversation and which. Still `k`-led, the compaction
    letter (`c-`, `m-`, `n-`, `t-` are taken, [turns.js](../agent/src/chat/turns.js)).
  - Unique: a compaction closes its `agy` conversation, so each is compacted
    once. 41 characters, under `ID_LIMIT` (64). No code reads the prefix;
    the one check, `^k-<uuid>$` in `session-compact.test.js`, is for an
    ordinary compaction and stays.
  - The `previous` chain of records is then the chain of `agy` conversations,
    with no other field; deleting an old one (Q2) reads its id from there.
  - `k-<random>` as today when the conversation has no `agy` conversation
    (derived `trajectoryId`), and for a compaction stopped partway (D468),
    which leaves A open and to be compacted again.
  - Built (D517): AIDA's fallback summary closes A too, but its record is
    an ordinary `k-<random>`: `kagy-` says `agy` wrote it.
- What is seen is what AIDA shows for any conversation: the compaction line,
  `#smf1` in Memory, and the record, which says who wrote the summary. The first turn after it shows a folded **Context sent**: exactly
  what B opened with.
- **The meter**: the last model step's `input_tokens + cache_read_tokens`
  over the model's window (Q3, 2.8):
  1. the `contextTokens` AIDA stored for that model id in the Antigravity
     records' `limits` (`subLimits`), read from the file only, as stored;
  2. else a size the user enters per model in Settings.
  No window, no meter and no automatic compaction — AIDA's rule
  ([auto-compact.js](../agent/src/chat/auto-compact.js)).
- **Automatic** at 70%, as for every model, straight after the turn while
  the cache is warm. Scheduled and agent turns follow D394 and D365.
- The compaction lock and Stop work as today: Stop kills `agy`, nothing is
  written.
- A `checkpoint` step from `agy` is marked in the transcript ("agy condensed
  its context here", with its text if it has any). AIDA does nothing about
  it.

### 3.4 Instruction and memory (built, D514: changed from the plan)

`agy` has no system-prompt flag, but an agent's body is the system prompt of
a conversation it starts, kept for that conversation's life (measured).

- **AIDA's composed system text** (instruction, memory, skills, folder) is
  the `aida` agent's body when an `agy` conversation starts. That is AIDA's
  own head (D462): it holds until a reset, so a head reset starts a new
  `agy` conversation.
- **What changes in between** (a memory line, a task) rides on the next
  line as AIDA's update note, as for every model — no separate "Memory
  changed" block.
- **The opening message** of a new `agy` conversation is a recap of the
  transcript so far (when there is one), then the new lines.
- **Context sent** (D516): the opening message, kept on that turn as a chip.

### 3.5 AIDA's tools, unchanged

A conversation on an `agy` model is offered exactly the tools it would have
on any model, under the same gates and through the same `executeTool`:

| Group | Tools |
|---|---|
| Agents | `ask_agent`, `tell_parent`, `list_agents`, `add_agent`, `update_agent`, `remove_agent` |
| Memory | `list_memory`, `add_memory`, `update_memory`, `remove_memory`, `toggle_memory` |
| Tasks | `schedule_task`, `list_tasks`, `update_task`, `cancel_task`, `current_time` |
| Files and pictures | `show_files`, `pack_files`, `generate_image`, `ready_images`, `board_*` |

- **The relay (built, D515).** MCP server `aida` is `node
  agent/src/mcp/agy-stdio.js`. It reads `AIDA_AGY_URL` and `AIDA_AGY_TURN`
  from its environment and talks to a server of that turn's own on
  127.0.0.1 (`agy/tools.js`) — not a `/mcp/turn` route as first planned —
  which answers only that token, lists that turn's tools and `check_tool`,
  and sends each call to the turn's `executeTool`. Both end with the turn;
  neither is in any file.
- **Slow tools (built, D515)**: `agy` waits 3 minutes on one MCP call
  (measured). Past 2.5 minutes a call answers "still running" with an id,
  and `check_tool` waits for it again.
- **Where it is declared (Q5).** Only in AIDA's own conversation folder,
  `<flowScriptDirectory>/conversation-<id>/.agents/mcp_config.json`, written
  before each turn if missing or changed. That folder is always the turn's
  working folder ([workdir.js](../agent/src/sessions/workdir.js)), so
  nothing global is touched and the user's own `agy` sessions never see it.
  Without `flowScriptDirectory` there is no folder: an `agy` turn is refused
  in words, as `run_shell` is.
- **Allowed per run**: `--settings` lists `mcp(aida/<tool>)` for each tool,
  exactly (2.5).
- **Same list every turn.** A tool that is gated off at that moment
  (`tell_parent` outside an agent task, memory with Memory unticked) stays
  listed and answers "not available in this turn", so the tool list — and
  the cached prefix — does not change between turns. To be measured.
- **`agy`'s own copies are denied** per run: `schedule`, `manage_task`,
  `define_subagent`, `manage_subagents`, `send_message`, `manage_inbox`.
  Tasks and agents then go through AIDA and show in AIDA.
  `invoke_subagent` stays allowed: it is how `agy` draws a picture (2.6).
  Every other `agy` tool is denied as well (3.6).
- **Steers.** In AIDA a message typed during a turn, or a `tell_parent` note,
  joins the running turn at its next round. An `agy -p` run takes no input
  once started, so: waiting steers are added to the result of the next AIDA
  tool `agy` calls; with none called, they go in as the next turn's message
  when this turn ends.
- **Scheduled tasks and `ask_agent`** already run through `runChatTurn` with
  the conversation's model, so an `agy` conversation is fired and asked like
  any other.

### 3.6 `agy`'s own tools: AIDA's where AIDA has one (Q6–Q9)

`agy` has 60 tools of its own (2.2). Where AIDA has the same job, `agy`'s is
denied in every AIDA run and AIDA's is offered through MCP, so the approval
card, Rerun, shell mode, the browser in the user's Chrome, tasks and agents
are AIDA's.

| `agy` tools | Job | In AIDA's runs |
|---|---|---|
| `run_command`, `send_command_input`, `command_status` | shell | denied → `run_shell` (Q6, Q8); this PC's `command(powershell)` allow is overridden |
| `browser_*`, `open_browser_url`, `read_browser_page`, `capture_browser_screenshot`, `click_browser_pixel`, `execute_browser_javascript`, `list_browser_pages`, `capture_browser_console_logs` | `agy`'s own browser | denied → AIDA's browser control (Q9) |
| `schedule`, `manage_task` | timers | denied → `schedule_task` and the rest |
| `define_subagent`, `manage_subagents`, `send_message`, `manage_inbox` | agents | denied → `ask_agent` and the rest |
| `invoke_subagent` | built-in subagents; how `agy` draws | allowed only when `agy` draws (Q10) |
| `view_file`/`read_file`, `list_dir`, `find_by_name`, `grep_search` | read files | denied (Q7) → `run_shell`; pictures through `ready_images` (3.7) |
| `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `sed_file`, `notebook_edit`, `notebook_execution` | edit files | denied (Q7) → `run_shell` |
| `search_web`, `read_url_content` | the web | denied (Q7) → AIDA's browser control |
| `generate_image`, `run_workflow`, `search_marketplace`, `list_plugin_accounts`, `list_resources`, `read_resource`, `delete_knowledge`, `list_permissions` | the rest | denied (Q7) |
| `ask_question`, `ask_permission`, `ask_custom_permission`, `finish`, `wait`, `wait_5_seconds` | `agy`'s own working, not a feature | kept |
| `call_mcp_tool` | how AIDA's tools are called | kept, allowed for `aida/<tool>` only |

So an `agy` turn works through AIDA's tools alone: `run_shell`, the browser
control, memory, tasks, agents, `show_files`, `pack_files`, `ready_images`,
the board, and `generate_image` when the Image setting names a model.

**Browser (Q7, Q9).** `agy`'s would have been kept if it could drive the
user's Chromes on 19222/19223. It cannot (2.7): it attaches only through
Chrome's own `chrome://inspect` switch, and its internal port setting is
refused. Denied; AIDA's browser control drives those Chromes.

- **How they are denied (built, D514)**: the `aida` agent in the
  conversation folder, `tools: []`, run with `--agent aida`. Measured:
  `run_command` and `search_web` "not available", MCP tools still called;
  a name `agy` does not know refuses the run, so the list is enforced. Deny
  rules could not do it: most of these tools have no permission action.
  With no tools and no plugins a turn starts at ~2.5k tokens, not ~16k.
- `invoke_subagent`, for drawing (Q10), would be the agent's one tool when
  the Image setting is Default (D515/D516, to be measured).
- No per-conversation permission choice is offered any more: what `agy` may
  do is fixed by this table.

### 3.7 Pictures

- **Into `agy` (built, D516)**: the picture is saved in the conversation
  folder (`pictures-in/<hash>`), named in the message, and the model looks
  at it with AIDA's `ready_images` over MCP, whose picture reaches it (2.6). A message with pictures gets a line naming them
  as the conversation names its pictures ("Pictures attached: … — look at
  them with ready_images"); the model calls it, as it calls `read_file`
  otherwise, one step more. `agy`'s file tools stay denied (3.6), and
  nothing is copied into a folder `agy` reads. Old pictures are not sent
  again. Files that are not pictures are named the same way and read with
  `run_shell`.
- **From `agy`**: `show_files` over MCP (3.5), so pictures land in AIDA's
  conversation as they do for any model.
- **Who draws (Q10)** follows the chat's Image setting, `pictureRoute`
  ([images.js](../agent/src/chat/images.js)): a chosen key or model draws
  through AIDA's own `generate_image` over MCP, as today, and
  `invoke_subagent` is denied; **Default** means the chat model's own
  provider, here `agy`, so `generate_image` is not offered and `agy`'s
  image-generator subagent draws.
- **Drawn by `agy` (built, D516)**: with `generate_image` as the `aida`
  agent's one tool, `agy` draws directly (not through the image-generator
  subagent, which it does not find with `invoke_subagent` alone), into
  `brain/<id>/<name>_<ms>.jpg`; those are saved as AIDA's downloads and
  shown as "Drawn by agy". After each turn AIDA looks in `brain/<trajectoryId>/` for picture
  files new since the turn began (top level only; not `.system_generated`,
  `.user_uploaded`, `scratch`) and copies them into the conversation's
  pictures, so they show and link as any picture made in AIDA. The
  `subagent` step is a chip, "Image Generator", with its prompt.
- **Not supported**: video, and picture bytes in stream-json input.

### 3.8 Every AIDA feature, mapped

Status: **planned** (in 3.1–3.7), **free** (works with no `agy` code, because
it runs through `runChatTurn` or the scribe), **new** (added by this
section), **open** (needs the user's choice, section 6).

| AIDA feature | With `agy` | Status |
|---|---|---|
| Chat turn, Stop, model, effort | 3.1 | planned |
| Conversation continued | `agy`'s id as `trajectoryId` (3.2) | planned |
| Compact, auto-compact, meter | 3.3 | planned |
| Instruction, memory | Opening message, Memory changed (3.4) | planned |
| Agents: `ask_agent`, `tell_parent`, queue, steers | MCP, steers on the next tool result (3.5) | planned |
| Tasks (scheduler, cron) | MCP tools; a due task runs the turn as usual | planned |
| `show_files`, `pack_files`, board tools | MCP | planned |
| Pictures in | named in the message, seen through `ready_images` (3.7) | planned |
| Quota, sign-in, models | 3.9 | planned |
| Transcript, live view on every device, rooms, `/api/{chatId}/conversation`, web panel, relay | the provider's events go through the scribe and the turn like any model's | free |
| Working folder | `cwd`; a changed folder still finds the conversation (2.3) | free |
| **Skills** | A skill is instruction text plus names of existing tools. Its text joins the opening message; a skill switched on or off later sends a "Skills changed" block, as memory does. Its tools come through MCP like the rest. | new |
| **Instruction edited mid-conversation** | An "Instruction changed" block on the next turn, with the new text | new |
| **Files attached** (not pictures) | Named in the message by path, read with `run_shell` | new |
| **Thinking** | `agy` streams no thinking text, only `thinking_tokens`: a `thinking` event with `stated: true` ("thought for N tokens") | new |
| **Spend record** (D461) | Each model step's usage, cache reads included, written as one call. Quota, not money: no price. | new |
| **Cached head** (D462) | Not used: `agy` holds the head | new |
| **Branch** from a message | A branch has its own derived `trajectoryId`, so a new `agy` conversation with a recap up to that message | new (follows 3.2) |
| **Try again** after a failed turn | Built (D518): failed after `agy` took the run → "Please answer my last message again." in the same conversation; refused before → the question as usual | built |
| **History changed** (a message deleted, a compaction undone, a conversation restored) | The derived `trajectoryId` is put back: a new `agy` conversation with a recap of the history as it now is | new |
| **Model switched inside `agy`** (Gemini ↔ Claude) | Measured (D518): a new model resets AIDA's head, so `agy` starts a new conversation with the recap and answers from it (Hydrogen → Claude Sonnet answered right). `--model` on a continued conversation is never asked. | checked |
| **Fallback** on a limit (D385, D467) | A run that fails on quota becomes `rate_limited`, with the reset time from `/usage`, so the conversation's fallback takes over as for any provider. Falling back *to* an `agy` model starts its `agy` conversation with a recap. | new |
| **Overload retry** | `agy` retries itself; AIDA does not ask again on top | new |
| **Enabled tick** on the card (D496) | As any subscription | new |
| **Shell** (`run_shell`: approval cards, shell mode, jobs, Rerun) | AIDA's `run_shell` through MCP only; `agy`'s `run_command` denied (Q8) | decided |
| **Browser tools** (the user's Chrome through the extension) | AIDA's through MCP; `agy`'s `browser_*` denied (Q9) | decided |
| **`generate_image`** | By the Image setting (Q10): a chosen key or model, AIDA's `generate_image` through MCP; Default, `agy`'s image-generator subagent, its pictures picked up from `brain/<id>/` (3.7) | decided |
| **`ready_images`** (pictures sent back to the model to look at) | MCP, as it is: an image block in a tool result reaches the model (2.6) | tested |
| **More than one Google account** | `agy` has one sign-in per Windows user. `-p` has no `--app-data-dir` (`acp` has). One account only. | limit |
| **The user's own `agy` customizations** | Every run loads `~/.gemini/AGENTS.md`, `GEMINI.md`, skills, plugins, hooks and MCP servers, and the working folder's `.agents/`. `-p` has no switch to leave them out (`acp` has `--include-default-customizations`). Shown on the card as "your agy settings apply". | limit |
| `--json-schema` structured output | No AIDA feature uses it | not needed |
| **Lines AIDA writes outside an `agy` turn** | A scheduled command's output (D321), a Rerun's result, the `[ran]` record that leads the next user line (D456), an agent's queued answer (D459), a `tell_parent` note, a steer that missed the run: none is another model's reply, so no new `agy` conversation (Q14), but `agy` never saw them. The next `agy` message carries, in order, every line [wire.js](../agent/src/chat/wire.js) would send after `agy`'s last reply, as wire.js writes it. Lines written aside (a ping's, D394) are not sent, as for any model. | new |
| **Ping** (a scheduled prompt sent alone, D363/D366) | No history, no instruction: a one-off `agy` conversation with no `--conversation`, its id not stored in `trajectoryId`, so the chat's own `agy` conversation is untouched | new |
| **A scheduled prompt with its own model** (D363, D375) | Q14 applies; the task form and `schedule_task` warn when one side is `agy` and the other is not (Q16) | new |
| **Overview** | Says what an `agy` run is: `agy` version, model id, working folder, conversation id (`trajectoryId`), the run's allow and deny lists, plugins off | new |
| **Cache length (D306), Fast (D277, D383)** | Not on `agy`: hidden for an `agy` model | new |
| **`ready_images` limits** (D429) | `agy`'s own are not stated: the Antigravity backend's limits in [picture-limits.js](../agent/src/chat/picture-limits.js) | new |
| **An agent's idle compaction** (D458, 10 minutes) | Usually past the cache's 5–15 minutes, so that summary turn reads the conversation uncached once | noted |

### 3.9 Running `agy` safely

Found missing on review, 2026-12-02.

1. **The message goes in on stdin, not the command line.** Windows caps a
   command line at 32,767 characters, and an opening message with a recap
   can be far longer. So a turn runs as `--input-format stream-json
   --output-format stream-json`, one `{"event":"user","message":{…}}` line on
   stdin, then stdin closed (2.2 docs: no `-p` in this mode, a `result` per
   line). It also ends quoting problems. Built (D514). Stdin has a limit of
   its own: `agy` keeps the first ~192,000 characters of a message, so one
   over 150,000 goes as a handover file (D524, §8).
2. **Slow AIDA tools versus `agy`'s MCP timeout.** An AIDA tool can wait
   minutes: an approval card for `run_shell`, an `ask_agent` that runs a
   whole turn elsewhere, a picture being drawn. If `agy` gives up on an MCP
   call sooner, the tool runs on in AIDA and the model is told it failed.
   To test with a tool that sleeps; if there is a limit, a long call
   answers "still running, call `check_tool` with this id" before it, and
   `check_tool` (an AIDA tool for `agy` alone) returns the result when
   ready.
3. **Stop ends the whole tree.** `agy` starts its own language server and
   the MCP relay; on Windows killing the parent leaves them running. Stop,
   a turn limit and the agent shutting down end the tree (`taskkill /T /F`
   on Windows, the process group elsewhere). Left-over `agy` processes from
   an agent that died are ended at start.
4. **How many at once.** Each run is a large process with its own language
   server. Scheduled tasks and agents can start several together: at most
   `agy.maxRuns` (default 3) run at a time, the rest wait their turn and
   say so.
5. **The relay runs on the agent's own Node** (`process.execPath`), never
   whatever `node` is on `PATH`. `/mcp/turn` answers only on loopback.
6. **`agy` updates itself.** `agy.version.json` can change between turns.
   The card shows the version; an event or field the provider does not know
   is logged and skipped, never fatal; a run whose output cannot be read
   at all says so with the version.
7. **Effort.** `agy`'s model ids carry the effort (`gemini-4-neon-high`),
   so each id is a model of its own in the picker and the subscription has
   no rung (`efforts: ['none']`), as the Antigravity subscription does today
   ([subs/antigravity/constants.js](../agent/src/subs/antigravity/constants.js)).
   Built so in D512.
8. **Other platforms.** Found also at `~/.gemini/bin/agy` and on `PATH` on
   macOS and Linux; the tree kill and paths follow the platform. Checked
   on macOS (D519, D522): models, quota, turns, AIDA's tools, Renew,
   memory, Compact. Linux not tried.
9. **A deleted AIDA conversation** is only hidden, so its `agy`
   conversations are left as they are, and one brought back carries on in
   its own (Q15).

### 3.10 Sign-in and quota

- **Found** in this order: a setting (`agy.path`), `~/.gemini/bin/agy.exe`,
  `%LOCALAPPDATA%\agy\bin\agy.exe`, `PATH`; the newest wins.
- **A card "Antigravity (agy)"** on Subs: version, signed in or not (from
  `agy models`), the account (from `google_accounts.json` `active`).
- **Connect** (built, D512): signed in, the card reloads; not, `agy` opens
  in a terminal window on the PC and signs in itself — `cmd /c start` on
  Windows, Terminal on macOS (D519); on Linux the card says to run `agy`.
- **Sign out** (built, D512, D518): AIDA forgets `agy`; `agy` itself stays
  signed in, and the card says so. Connect brings it back.
- **Update** (built, D519): `agy update`, Google's updater, with the
  version before and after on the card; refused while an `agy` turn holds a
  run slot (Windows will not replace a program in use).
- **Not installed** (D519): the card shows the installer line for the
  system, with Copy; AIDA never runs it.
- **Quota** from `agy -p /usage --output-format json`, at no cost: a bar per
  bucket (Gemini weekly and 5-hour, Claude/GPT weekly and 5-hour) with its
  reset time, refreshed like the other subscriptions' quota.
- **Models** from `agy models`, kept a while, in the Chat picker as
  `subs · antigravity-agy · <model>` (D520; the provider is still `agy`).
  Effort is in the model id (3.9 item 7).

---

## 4. Files: a wrapper, the UI untouched

`agy` comes in as a fifth subscription and a provider, through the shapes
the panel already draws: a descriptor in `subs/index.js` (the Subs card,
Sign in, Enabled, effort), a record in `.aida/subs/agy.json` (status, model
ticks, `limits` for the meter), `/subs/agy/quota` (the bars), and the
provider registry (the picker). Under `extension/`, two small changes only
(agreed 2026-12-02): `agy` is left out of the Add account menu, and the task
form warns under its model picker when the task's model and the chat's
differ and one of them is `agy` (Q16).

The rest of the card needs nothing: Refetch shows only with `cliFile`, Swap
only on a second account, Appeal only with `appealUrl`; Connect opens the
`authUrl` the agent returns; Enabled, Refresh, model ticks, quota bars and
the meter read what the agent sends.

```
agent/src/agy/                     NEW — everything agy-specific
├─ index.js         the descriptor's auth and api                                            [D512]
├─ provider.js      createAgyProvider: the chat provider                                     [D514]
├─ find.js          the binary: agy.path, ~/.gemini/bin, %LOCALAPPDATA%\agy\bin, PATH; version from agy.version.json
├─ cli.js           one short command (models, /usage, conversations compact), no shell      [D512]
├─ run.js           one run: spawn (no shell), message on stdin (stream-json), env AIDA_AGY_TURN,
│                   tree kill on Stop, agy.maxRuns queue, stderr kept for errors
├─ events.js        stream-json lines → AIDA events: text, thinking (stated), tool chips, done (steps' usage
│                   summed), error, rate_limited (with /usage's reset time); unknown lines logged, skipped
├─ status.js        signed in (`agy models`), the account (google_accounts.json `active`); keeps
│                   .aida/subs/agy.json: email, ticks, `limits` copied from the Antigravity records — no
│                   token; Connect signed out opens `agy` in a terminal window to sign in (built, D512:
│                   `agy acp --login` waits for the code to be pasted back, which the panel cannot do)
├─ usage.js         `agy -p /usage --output-format json` → { windows, models }, the shape the bars draw
├─ models.js        `agy models` → ids, families, effort ↔ id
├─ workspace.js     the conversation folder's .agents/agents/aida.md (tools: [], the system text) and
│                   .agents/plugins.json (plugins out, Q11) [D514]; .agents/mcp_config.json (the aida
│                   relay) and the run's --settings allowing mcp(aida/<tool>) [D515]
├─ message.js       planTurn: continue agy's conversation only while it holds exactly what AIDA sent
│                   (.aida-agy.json), else start one with a recap; the lines since agy's last reply  [D514]
├─ compact.js       the summary turn (tools denied), kagy-<id>, then `agy conversations compact <id> --yes`
└─ pictures.js      pictures agy drew, picked up from brain/<id>/ into the conversation

agent/src/mcp/
├─ turn.js          NEW — /mcp/turn: loopback only; a live turn's token → that turn's tools and executeTool
└─ agy-stdio.js     NEW — the relay agy starts, on the agent's own Node

agent/src/                         SMALL EDITS — hooks into what exists, no UI
├─ subs/index.js        the `agy` descriptor (label, efforts; one account: Add account, Refetch, Swap
│                       answer "agy has one sign-in"; Sign out = AIDA forgets, agy stays signed in)
├─ routes/subs.js       login and quota for a subscription with no token of its own
├─ providers/index.js   FACTORIES.agy
├─ sessions/store.js    adoptTrajectory (UUIDv4 only)
├─ sessions/keys.js     RENEWED_BY_TYPE.agy, and putting back the derived trajectoryId
├─ routes/chat.js       compactStoredSession hands an agy conversation to agy/compact.js; kagy- ids
├─ chat/house-tools.js  schedule_task's warning when the task's model and the chat's differ (Q16)
├─ server.js            mounts /mcp/turn
└─ config.js            agy defaults: path, maxRuns 3, plugins false

extension/sidepanel/panel.js       TWO SMALL EDITS
├─ subsToAdd()         leave a one-sign-in subscription (`agy`, `singleAccount: true` from /subs) out of the Add account menu
└─ the task form       "This model differs from the chat's; each run starts agy over with the
                       whole conversation." under the model picker, when one side is agy (Q16)

agent/test/                        NEW
├─ fixtures/fake-agy.mjs   answers models, /usage, conversations compact, and turns from
│                          recorded stream-json
└─ agy-*.test.js           one file per item (D512–D517)
```

**What the untouched UI changes in the plan** — each part that needed a new
control is carried by something the panel already draws:

| Planned | Without touching the UI |
|---|---|
| A Log in button | the card's own **Sign in** |
| Quota bars | the card's bars, from `/subs/agy/quota` |
| Window field in Settings | dropped: the stored limits cover all 20 models; a model with none has no meter |
| Plugins switch on the card (Q11) | `agy.plugins` in `config.json` |
| **Context sent**, folded | a tool chip, `agy_context`, on that turn, which the panel already folds |
| The `checkpoint` marker | a tool chip, `agy_checkpoint` |
| Q16's warning on the task form | on the form (one of the two UI edits), in `schedule_task`'s answer, and as the note on each fired turn |
| `agy` in the Add account menu | left out (the other UI edit) |
| Overview's `agy` lines | the log only (`agy_run`); Overview shows what it shows for any subscription |
| Cache length and Fast hidden | already so: the panel offers them only to the types that have them |

## 5. Items

One commit each; every one updates PLAN.md, SUMMARIZE.md, CHECKLIST.md and,
where seen, README. Tests use a fake `agy`: a Node script that answers
`models`, `/usage`, and `-p` with recorded `stream-json`.

| # | Item | Main files |
|---|---|---|
| D512 ✔ | Find `agy`; the `agy` descriptor and its Subs card: signed in, account, **Connect** | `agy/find.js`, `agy/cli.js`, `agy/status.js`, `agy/models.js`, `agy/index.js`, `subs/index.js`, `subs/store.js`, `routes/subs.js`, `panel.js` (`subsToAdd`) |
| D513 ✔ | Quota bars from `/usage` | `agy/usage.js`, `agy/index.js` |
| D514 ✔ | Chat through `agy`: the provider, `trajectoryId` adoption (3.2), models, effort, stop, tool chips, `agy`'s tools denied per 3.6; stdin input, tree kill, `agy.maxRuns`, unknown events skipped (3.9); thinking as stated, spend record, Try again, fallback and `rate_limited`, Enabled tick (3.8) | `providers/agy.js`, `sessions/store.js` (`adoptTrajectory`), `sessions/keys.js` |
| D515 ✔ | AIDA tools over MCP: `/mcp/turn` (loopback only), `agy-stdio.js` on the agent's Node, the MCP timeout and `check_tool` if needed (3.9), per-run allow and deny rules, the user's plugins off per run (Q11), steers into tool results; shell, browser and pictures made as Q8–Q10 settle | `mcp/turn.js`, `mcp/agy-stdio.js`, `routes/chat.js` |
| D516 ✔ | Opening message; Memory, Instruction and Skills changed; Context sent; pictures in through `ready_images` (3.7); branch and history changes restart with a recap; lines written between `agy` turns forwarded; ping in a one-off conversation; the Q16 warning (3.8) | `providers/agy.js`, `chat/wire.js`, `chat/pictures.js` |
| D517 ✔ | Compaction: `agy`'s summary, fallback, new `agy` conversation, meter, `checkpoint` marker | `routes/chat.js` (`compactStoredSession`), `chat/auto-compact.js` |
| D518 ✔ | What D512–D517 left out: version and sign-out note on the card, leftover runs ended at start, Try again, the tools guide | `agy/run.js`, `agy/tools.js`, `subs/index.js` |
| D519 ✔ | macOS: Connect in Terminal; **Update** (`agy update`); the installer line where there is no `agy` | `agy/status.js`, `agy/update.js`, `routes/subs.js`, `panel.js` |
| D520 ✔ | The picker: `subs · antigravity-agy · <model>` | `panel.js` (`SUB_TYPES`, `subProviderName`) |
| D521 ✔ | The agent's heap at least 4 GB (start scripts), for long `agy` and agent turns | `cdp/start-aida.ps1`, `cdp/start-aida.sh` |
| D522 ✔ | Renew and memory, checked live on macOS; held by a test | `test/agy-renew-memory.test.js` |
| D523 ✔ | `agy` (and the VC++ runtime) in the pre-installation scripts | `pre-installation/` |
| D524 ✔ | A message over 150,000 characters as a handover file, read in 9,000-character parts (§8) | `agy/fit.js`, `chat/handover.js`, `agy/provider.js` |
| D525 ✔ | Every `ask_agent` through a handover; `agy` as parent and child (§9) | `chat/handover.js`, `chat/delegate.js`, `chat/house-tools.js`, `agy/tools.js` |
| D526 ✔ | A dropped connection continued three times on the same model, any model | `panel.js` |

### Tests (with the fake `agy`)

- D512: each place it is found, newest wins; signed out when `models` says
  "authentication required"; Connect opens `agy` in a terminal; nothing printed
  from the keyring or the accounts file but the address.
- D513: buckets to bars; a `/usage` that fails shows "unavailable".
- D514: events mapped; `result.usage` ignored for the turn, steps summed; the
  derived id starts a conversation and the new id is stored; a stored id is
  passed with `--conversation`; "not found" starts again; a non-v4 id is not
  stored; Renew puts the derived value back; Stop kills; no shell used.
- D515: `/mcp/turn` refuses a dead or wrong token; a call reaches the turn's
  `executeTool` with an approval card; allow rules list exactly the turn's
  tools; gated tools stay listed and refuse; a steer rides on the next tool
  result.
- D516: the opening message holds instruction, memory and recap; Memory
  changed only on change.
- D517: the summary turn denies all tools; fallback on failure; derived
  value put back; the next turn opens with `#smf1`; Stop writes nothing; the
  record is `kagy-<agy id>` when finished, `k-<random>` when stopped partway
  or never on `agy`; two compactions in a row give two different `kagy-` ids.

### Live, after each item (small turns, Hydrogen Low)

- D514: two turns in one AIDA conversation, the second continuing the first.
- D515: `add_memory` and `schedule_task` from `agy`, seen in AIDA's Memory
  and Tasks; `ask_agent` to another conversation.
- D517: Compact, then a turn that recalls something only `#smf1` holds.
- Whether a fixed AIDA tool list keeps the cache, turn to turn.
- `--model` changed on the same conversation (Gemini → Claude): accepted,
  and whether the cache survives.
- A picture `agy` draws shows in the AIDA conversation (if Q10 keeps
  `agy`'s own).

---

## 6. Questions for the user

Answered 2026-12-02 unless marked open.

| # | Question | Answer |
|---|---|---|
| Q1 | Who writes the summary? | **`agy`**, asked in its own conversation; AIDA takes the text as `#smf1`. AIDA writes it from its record only when that fails. |
| Q2 | After a compaction, keep or delete the old `agy` conversation? | **Keep.** Ask it for the summary, AIDA takes the summary, then `agy conversations compact <id> --yes` shrinks the old one on disk (agy keeps a backup; `--undo` restores). |
| Q3 | Where does a model's window come from? | **AIDA's own**: the stored Antigravity `limits` (`contextTokens`), which hold all 20 (2.8), as stored (Neon too, 1,048,576); a Settings field only for a model not there. |
| Q4 | Run the long test to see `agy` condense by itself? | **No**, marked untested. |
| Q5 | Where does the `aida` MCP entry live? | **Only in AIDA's own conversation folders**: `<flowScriptDirectory>/conversation-<id>/.agents/mcp_config.json`, written before a turn. Never `agy mcp add`, nothing global. |
| Q6 | This PC's `agy` allows `command(powershell)` | **AIDA's shell**: `agy`'s commands are denied in AIDA's runs. |
| Q7 | `agy`'s own tools | **AIDA's tools only** (3.6): `show_files`, `pack_files`, `ready_images` and the rest through MCP. `agy`'s browser would be kept only if it could drive 19222/19223; it cannot (2.7), so denied. Every other `agy` tool denied. |
| Q8 | Shell | **AIDA's `run_shell` only.** |
| Q9 | Browser | **AIDA's browser control**; `agy`'s `browser_*` denied. |
| Q11 | The user's 12 `agy` plugins (`~/.gemini/config/plugins`) load in every `-p` run | **Off for AIDA's runs by default**, the user's own `agy` untouched: find a per-run way (`--settings`, or a `.agents/` file in AIDA's conversation folder). A setting on the `agy` card switches them back on. If no per-run way exists, they stay on and the card says so. |
| Q12 | Live checks while building | **Standing OK**: a few small turns on Hydrogen Low per item. |
| Q13 | Probe leftovers (13 `agy` conversations, 2 pictures, scratch folders) | **Left** as they are. |
| Q14 | Back to `agy` after another model | **Always a new `agy` conversation** with a recap (3.2), never the old one plus the missed turns. |
| Q15 | An AIDA conversation is deleted: its `agy` conversations? | **Kept, untouched.** Delete only hides the conversation (`ctx.sessions.hide`, [routes/sessions.js](../agent/src/routes/sessions.js)), so it can come back; brought back, it carries on in the `agy` conversation its `trajectoryId` names. |
| Q16 | A scheduled prompt whose task names another model than the conversation's (D363) | **Q14 as it is, with a warning.** Each such fire costs an `agy` restart (an `agy` task in an OpenRouter chat opens a new `agy` conversation with the full recap every time; an OpenRouter task in an `agy` chat makes the next `agy` turn start over). The task form, and `schedule_task`'s answer to a model, say so: "This model differs from the chat's; each run starts agy over with the whole conversation." |
| Q10 | Pictures made | **By the chat's Image setting** (`pictureRoute`): Default, the chat model's own provider, which here is `agy`, so `agy`'s image-generator subagent draws (3.7); a chosen key or model, AIDA's own `generate_image` through MCP, by that API, as today. |

---

## 7. After building (D518)

- **Live-found**: `agy`'s model guessed AIDA's tools' argument names on the
  first call (`content` for `add_memory`'s `text`). A guide in the `aida`
  agent's prompt naming each tool's arguments fixed it; each tool is now
  called once.
- **Added**: the agy version and a sign-out note on the card; `agy` runs a
  dead agent left ended at the next start; Try again asking `agy` to answer
  again.
- **Still not checked live**: `agy`'s quota-exhausted wording, `agy`
  condensing on its own, automatic compaction at 70%, Linux; `agy update`
  itself (it would replace the installed `agy`) and the Terminal sign-in
  window on macOS (it was signed in already). macOS was checked in D519
  and D522.

## 8. Limits measured after (D524)

- **One message**: `agy` keeps the first ~192,000 characters on stdin and
  drops the rest with no error (whole at 190,000, cut from 200,000, the cut
  always after line 3,428 of the probe). Not 30,000. AIDA sends a message
  over 150,000 (`agy.messageChars`) as a handover file instead.
- **One MCP result**: `agy` shows its model about 10,000 characters (9,900
  shown, 10,600 and up saved to `brain/<id>/.system_generated/steps/…/
  output.txt` and pointed to, which the `aida` agent cannot open). So
  `read_handover` gives `agy` 9,000-character parts
  (`agy.handoverPartChars`). A 300,000-character message: 34 parts, about a
  minute, read whole.
- **The cost**: each part is one more model round, so a handover is for the
  rare message that needs it. A short message is sent as it is, and served
  exactly as before: `read_handover` is offered only to a run that has one.

## 9. Handovers between agents, with `agy` (D525)

Every `ask_agent` now goes through a handover: the parent writes it with
`write_handover` (a `.md` in its conversation folder's `handover/`, shown in
its turn as a file card), then `ask_agent` names it; the child reads it with
`read_handover`. The same files and tool as §8; what is particular to `agy`:

- **`agy` as the parent.** Measured: its model called `ask_agent` first, was
  refused for want of a handover, then wrote one (54 s). The `aida` agent's
  guide (`toolsGuide`) now ends, where both tools are offered: "Before every
  ask_agent call, call write_handover for that agent first, and pass the id
  it returns as ask_agent's handover." Then it wrote first (41 s). The line
  is in the agent's prompt, so adding it started those `agy` conversations
  over once.
- **`agy` as the child.** Its `read_handover` reaches the turn's own tool
  through MCP, which reads the parent's file in 9,000-character parts. The
  provider's own `read_handover` (§8) answers only for an id in the child's
  folder; any other id goes to the turn's tool.
- **Live**: an `agy` parent handed a 40-line release spec to an `agy` child
  (Hydrogen Medium); the parent's handover was 47 lines, the child called
  `read_handover` once and used the codename, date and build number found
  only in the file.


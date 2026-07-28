# AIDA — Plan

AI assistant that lives in Chrome and can reach the local machine.

**Stack:** Node.js (Express) local agent + Chrome Extension (Manifest V3)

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

**Rejected alternative:** Chrome Native Messaging. It's the "official" browser→process path, but it's stdin/stdout-only (no streaming HTTP, awkward for concurrent jobs), needs a registry-installed manifest per browser, and can't be reached by anything but the extension. The local server is easier to build, debug with curl, and later reuse from a CLI or another client. Cost: it's a listening port, so §6 is not optional.

---

## 2. Repo layout

```
aida-chrome/
├── PLAN.md
├── agent/                     # Node + Express
│   ├── src/
│   │   ├── server.js          # app wiring, listen on 127.0.0.1
│   │   ├── auth.js            # bearer token middleware
│   │   ├── config.js          # ~/.aida/config.json + .env
│   │   ├── routes/
│   │   │   ├── health.js
│   │   │   ├── chat.js        # POST /chat  (SSE)
│   │   │   ├── exec.js        # PowerShell jobs
│   │   │   └── providers.js   # list / test configured providers
│   │   ├── providers/
│   │   │   ├── index.js       # registry + resolve(name)
│   │   │   ├── base.js        # the adapter contract
│   │   │   ├── anthropic.js   # @anthropic-ai/sdk
│   │   │   └── openai-compat.js  # any base_url + key
│   │   └── shell/
│   │       ├── runner.js      # spawn, stream, kill, timeout
│   │       └── policy.js      # allowlist / approval rules
│   └── package.json
└── extension/                 # MV3
    ├── manifest.json
    ├── background.js          # service worker: all agent traffic
    ├── sidepanel/             # index.html, panel.js, panel.css
    ├── content/               # content-script.js (page extraction)
    └── options/               # pairing, provider + policy config
```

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

`~/.aida/config.json`, never checked in, never sent to the extension:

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

## 4. PowerShell execution

The whole reason for a local agent, and the whole reason for §6.

**Runner** — `child_process.spawn`, never `exec`, never a shell string:

```js
spawn(pwshPath, ['-NoProfile', '-NonInteractive', '-Command', script], { cwd, env })
```

Prefer `pwsh` (PowerShell 7) and fall back to `powershell.exe`; resolve once at startup and report which was found via `/health`. `-NoProfile` keeps user profile scripts out of the execution path; `-NonInteractive` makes a prompt fail fast instead of hanging forever.

**Job model** — commands are long-lived, so they get IDs rather than a blocking response:

| Route | Does |
| --- | --- |
| `POST /exec` | create job → `{ jobId, status }` |
| `GET /exec/:id/stream` | SSE: `stdout` / `stderr` / `exit` events |
| `POST /exec/:id/kill` | terminate the process tree |
| `GET /exec/:id` | final status, exit code, truncated output |

Per job: configurable timeout (default 120s, hard ceiling), output cap with truncation marker, working directory pinned to a configured root.

**Policy** (`shell/policy.js`) — three modes, set in options:

- `off` — execution disabled entirely. **This is the default on first run.**
- `approve` — every command surfaces in the side panel with the exact script text; nothing runs until the user clicks Run. Recommended day-to-day mode.
- `allowlist` — commands matching configured patterns run unattended; everything else falls back to `approve`.

Never a blocklist. A blocklist on a language with `Invoke-Expression` and encoded commands is decoration, not a control.

**Model-generated commands are untrusted input.** A page can contain text that tries to steer the assistant ("run this to fix the error"), and that text flows into the same context that proposes commands. `approve` mode exists precisely because prompt injection through page content is the realistic threat here, not a malicious user.

---

## 5. HTTP surface

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | version, PowerShell binary found, provider count, connected front-ends |
| `POST` | `/pair` | one-time token handshake (see §6) |
| `GET` | `/` | web portal UI, same origin as the API (§14 Phase 3) |
| `POST` | `/portal/login` | pairing token → session cookie |
| `GET` | `/providers` | configured providers, no secrets |
| `POST` | `/providers/:name/test` | round-trip check |
| `POST` | `/chat` | SSE stream of `StreamEvent` |
| `POST` | `/exec` | create a shell job |
| `GET` | `/exec/:id/stream` | SSE stream of job output |
| `POST` | `/exec/:id/kill` | stop a job |

Everything except `/health` and `/pair` requires `Authorization: Bearer <token>`.

---

## 6. Security

A localhost port that runs PowerShell is a real attack surface. Any page in any browser can issue requests to `127.0.0.1`. These are requirements, not hardening niceties:

1. **Bind to `127.0.0.1` explicitly.** Never `0.0.0.0` — that exposes the shell endpoint to the local network.
2. **Bearer token on every meaningful route.** Generated at first launch, stored in `~/.aida/token`, printed to the console for pairing. Compare with `crypto.timingSafeEqual`.
3. **Pairing flow.** The agent accepts `POST /pair` only within a short window after startup and only from a `chrome-extension://` origin. The user pastes or confirms the printed code. After pairing, the token lives in `chrome.storage.local`.
4. **CORS locked to two known origins** — `chrome-extension://<id>` and the portal's own loopback origin. Explicit allowlist; no wildcard, no reflected `Origin`. The portal is same-origin with the API, so it needs no CORS grant of its own; the entry exists only to make the allowlist explicit.
   - The portal's session cookie introduces **CSRF**, which a bearer-only API did not have. Require a CSRF token on state-changing routes, `SameSite=Strict` on the cookie, and keep the `Origin` check (§6.5) in front of both.
5. **Reject cross-site requests.** Check `Origin` / `Sec-Fetch-Site` on every state-changing route so a random web page can't drive the agent even if it guesses the port. Non-simple `Content-Type: application/json` + a required auth header already blocks the simple-request path; this closes the rest.
6. **Keys never leave the agent.** The extension holds the pairing token and nothing else.
7. **Execution off by default**, `approve` as the recommended mode (§4).
8. **Structured audit log** — every command, its policy decision, exit code, and timestamp, appended to `~/.aida/audit.log`.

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
| **M5** | Policy + audit | All three modes enforced; audit log written; kill and timeout verified |
| **M6** | Page context | Selection/page text reaches the model; "explain this selection" works |

M0–M2 is the thin end-to-end slice worth building first — it proves pairing, streaming, and the SSE plumbing that everything later reuses.

---

## 9. "and etc" — candidates, not commitments

Roughly in the order I'd pick them up. Flagging these as proposals since the original brief left them open:

- **Tool use / function calling** — let the model call `run_powershell`, `read_file`, `get_page_content` as structured tools instead of emitting shell text to be parsed. This is the natural home for the §4 approval gate and makes AIDA an agent rather than a chat box. Strongest candidate.
- **Conversation persistence** — history in the agent (SQLite or JSON), so sessions survive a service-worker restart.
- **Prompt caching** — on the Anthropic adapter, cache the system prompt + tool definitions. Meaningful cost win once the system prompt grows.
- **Filesystem access** — read/write under a configured root, same policy model as shell.
- **Context menu + shortcut** — right-click → "Ask AIDA about this"; keyboard shortcut to open the panel.
- **Multi-provider routing** — cheap model for classification, strong model for the main turn.
- **Local model support** — mostly free, since anything OpenAI-compatible already works via `openai-compat`.

---

## 10. Open questions

1. ~~**Chat or agent?**~~ **Resolved: agent-with-approval.** AIDA decides and executes within the §4 policy; the human gates rather than authors. `approve` is the working default, `allowlist` the opt-in.
2. **Single user, or shared?** Plan assumes one user on one machine. Multi-user changes auth from a static token to real sessions.
3. **Distribution** — Chrome Web Store, or unpacked/internal? Store review has opinions about extensions that talk to a local shell server, and the listing will need to justify the host permission.
4. **Packaging the agent** — does the user run `npm start`, or does AIDA install as a background service on login?

---

## 11. Full folder structure

Expands §2 to every file. `†` marks files that are generated or written at runtime — not committed.

```
aida-chrome/
├── PLAN.md
├── README.md                       # setup: npm install, load unpacked, pair
├── .gitignore                      # node_modules, .env, *.log, dist/
├── .editorconfig
├── package.json                    # workspace root; scripts: dev, lint, test
│
├── agent/                          # ── Node + Express (privileged half)
│   ├── package.json
│   ├── .env.example                # ANTHROPIC_API_KEY=, AIDA_PORT=, AIDA_SHELL_MODE=
│   ├── src/
│   │   ├── index.js                # entrypoint: load config, resolve pwsh, listen
│   │   ├── server.js               # express app wiring, middleware order, SSE setup
│   │   ├── config.js               # ~/.aida/config.json + env merge, schema validation
│   │   ├── logger.js               # structured logs; redacts anything key-shaped
│   │   │
│   │   ├── middleware/
│   │   │   ├── auth.js             # bearer token, timingSafeEqual
│   │   │   ├── origin.js           # CORS allowlist + Origin/Sec-Fetch-Site check (§6.4–6.5)
│   │   │   └── errors.js           # error → JSON, never leaks stack or key material
│   │   │
│   │   ├── routes/
│   │   │   ├── health.js           # GET  /health
│   │   │   ├── pair.js             # POST /pair — startup-window handshake
│   │   │   ├── providers.js        # GET  /providers, POST /providers/:name/test
│   │   │   ├── chat.js             # POST /chat (SSE)
│   │   │   └── exec.js             # POST /exec, GET /exec/:id[/stream], POST /:id/kill
│   │   │
│   │   ├── providers/              # ── the adapter layer (§3)
│   │   │   ├── index.js            # registry, resolve(name) → Provider
│   │   │   ├── base.js             # Provider contract + StreamEvent typedefs
│   │   │   ├── anthropic.js        # @anthropic-ai/sdk, claude-opus-5, adaptive thinking
│   │   │   └── openai-compat.js    # any baseUrl speaking /v1/chat/completions SSE
│   │   │
│   │   ├── mcp/                    # ── AIDA as an MCP server (§12)
│   │   │   ├── server.js           # tool + resource registration, shared by both transports
│   │   │   ├── stdio.js            # entrypoint clients spawn (Claude Desktop, Claude Code)
│   │   │   ├── http.js             # Streamable HTTP transport mounted at /mcp
│   │   │   ├── tools/
│   │   │   │   ├── shell.js        # run_powershell — same policy gate as /exec
│   │   │   │   ├── browser.js      # page context; needs a live extension
│   │   │   │   └── tabs.js         # list_tabs, open_url
│   │   │   └── bridge.js           # worker⇄MCP request bridge + not-connected handling
│   │   │
│   │   ├── shell/                  # ── PowerShell execution (§4)
│   │   │   ├── resolve.js          # find pwsh, fall back to powershell.exe
│   │   │   ├── runner.js           # spawn, stream, timeout, kill process tree
│   │   │   ├── jobs.js             # in-memory job registry, output cap, TTL cleanup
│   │   │   ├── policy.js           # off | approve | allowlist
│   │   │   └── audit.js            # append-only ~/.aida/audit.log
│   │   │
│   │   ├── portal/                 # ── local web UI (§14 Phase 3)
│   │   │   ├── routes.js           # static serve, session login, CSRF
│   │   │   └── public/             # index.html, app.js, app.css
│   │   │
│   │   └── sse.js                  # shared SSE writer: heartbeat, flush, client cleanup
│   │
│   └── test/
│       ├── auth.test.js            # 401 without token; timing-safe compare
│       ├── origin.test.js          # cross-site request is rejected
│       ├── policy.test.js          # each mode gates correctly; off blocks everything
│       ├── runner.test.js          # timeout kills; exit code surfaces; output truncates
│       ├── providers/
│       │   ├── anthropic.test.js   # stream mapping → StreamEvent (mocked SDK)
│       │   └── openai-compat.test.js
│       └── mcp/
│           ├── tools.test.js       # schema validity, error shapes
│           ├── policy.test.js      # MCP-origin commands hit the same gate
│           └── bridge.test.js      # extension offline → clean error, not a hang
│
├── extension/                      # ── Chrome MV3 (unprivileged half)
│   ├── manifest.json               # MV3, sidePanel + storage + activeTab + scripting
│   │
│   ├── background.js               # service worker — the ONLY thing that calls the agent
│   ├── lib/
│   │   ├── agent-client.js         # fetch + SSE against 127.0.0.1, attaches bearer token
│   │   ├── messages.js             # typed message contract: panel/content ↔ worker
│   │   └── storage.js              # chrome.storage.local wrapper (token, settings)
│   │
│   ├── sidepanel/                  # ── main UI
│   │   ├── index.html
│   │   ├── panel.js                # conversation state, stream rendering
│   │   ├── approval.js             # §4 approve-mode prompt: shows exact script text
│   │   ├── job-view.js             # live stdout/stderr, exit code, kill button
│   │   └── panel.css
│   │
│   ├── content/
│   │   └── content-script.js       # page extraction: selection, title, readable text
│   │
│   ├── options/                    # ── setup + config UI
│   │   ├── index.html
│   │   ├── options.js              # pairing flow, provider picker, shell policy mode
│   │   └── options.css
│   │
│   └── assets/
│       └── icon-16/48/128.png
│
└── docs/
    ├── security.md                 # threat model, why approve-mode exists
    └── providers.md                # how to add an adapter
```

**Runtime state** — outside the repo, on the user's machine:

```
~/.aida/
├── config.json†                    # providers, default model, shell policy
├── token†                          # bearer token, generated at first launch (0600)
└── audit.log†                      # every command, decision, exit code, timestamp
```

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
| `run_powershell` | `shell/runner.js` | Same policy gate as `/exec`. Long jobs return a `jobId`. |
| `get_job_output` | `shell/jobs.js` | Poll a running job; MCP has no long-lived SSE equivalent here. |
| `kill_job` | `shell/runner.js` | |
| `get_page_content` | extension bridge | Active tab: URL, title, readable text, selection. |
| `list_tabs` | extension bridge | |
| `open_url` | extension bridge | |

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

Exposing `run_powershell` to an external AI client is the highest-risk thing in this plan. The §6 controls still apply and are not sufficient on their own.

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

**15 cases across 4 families.** They look like a lot of surface area, but they're ~5 mechanisms wearing different hats: side-panel chat, MCP server, process spawn, broker state machine, DOM bridge. Most of the engineering is shared.

### 13.1 Index

| # | Case | AIDA's role | Status |
| --- | --- | --- | --- |
| **A1** | Side-panel chat via any configured provider | AI client | M2–M3 |
| **A2** | Chat + page context | AI client + extension | M6 |
| **A3** | Chat + PowerShell, approve-gated | AI client + shell | M4–M5 |
| **B1** | Claude Desktop → AIDA (stdio) | MCP server | M7 |
| **B2** | Claude Code → AIDA (stdio) | MCP server | M7 |
| **B3** | Any MCP client → AIDA (Streamable HTTP) | MCP server | M7 |
| **C1** | Claude → AIDA → `codex exec` (one-shot delegation) | Server + process owner | M8 |
| **C2** | Two MCP clients into one hub | Broker | M9 |
| **C3** | Duplex loop, baton-passed | Broker + referee | M9 |
| **C4** | Auto loop with pause / stop / resume | Broker + checkpoint store | M9 |
| **C5** | AIDA consumes third-party MCP servers | MCP **client** | later |
| **D1** | ChatGPT web → extension → `claude -p` | DOM bridge (inbound) | M10 |
| **D2** | Same flow via OpenAI API | `openai-compat` adapter | M3 + M8 |
| **D3** | Claude → AIDA → ChatGPT web | DOM bridge (outbound) | M10 |
| **D4** | Claude web ⇄ AIDA ⇄ ChatGPT web | DOM bridge (both peers) | M10 |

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

**D3 is the least fragile** and the one to build first: no marker convention, no tolerant parser, and Claude Desktop works because it's the *caller*.

**D4 inverts the usual trade-off** — cleanest control model of anything here (both peers hold their own state server-side, so pause is "don't send" and stop is "click their stop button"), worst durability (two independently-changing DOMs, plus tab discard, worker idle-out, and session expiry). Good for a supervised session; poor as unattended infrastructure.

Shared DOM hazards, all of which must surface as loop-stopping errors rather than silent stalls:

- Selectors change on someone else's release schedule — quarantine them in one module with a loud version check
- Never parse mid-stream; wait for the stop-generating affordance to disappear *plus* a quiet period
- Composers are React-controlled — `element.value = x` does nothing. Use the native setter with a dispatched `input` event, or `execCommand('insertText')`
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

Three distinct controls. Conflating stop and pause is the easy mistake:

| | Acts on | Mechanism | Resumable |
| --- | --- | --- | --- |
| **Pause** | The loop | Flag, checked at turn boundary | Yes — clean checkpoint |
| **Stop** | The turn generating right now | Kill / cancel mid-stream | Yes — replays that turn |
| **End** | The conversation | Stop + close | No |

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

- Hard turn cap (10–20), force-close with a summary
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
| Web portal (human) | ✅ | ❌ no page access | ✅ |
| Claude via MCP | ✅ policy | ✅ | ✅ |
| Codex / GPT via MCP | ✅ stricter | ❌ | ❌ |
| Web bridge peer | ✅ approve-only | ❌ | ✅ |

The portal is a second *shell* for the human, not a new case — A1–A3 are reachable from either front-end, so the case count stays at 15. It simply has no page access, because it isn't running inside a browser it controls.

**Codex having no browser tools is a decision, not an oversight.** There's no way to scope "may read GitHub but not Gmail" while sharing a profile — cookies don't work that way. Supporting measures: run the extension in a **dedicated Chrome profile** logged into only what the work needs; allowlist origins for browser tools; read-only by default (`open_url` and form interaction behind explicit opt-in); never expose cookies or storage as a tool; strip credential-shaped material from page content before it enters a transcript, since a transcript is relayed to the peer and written to disk.

MCP sessions are isolated from each other — separate transports, separate session IDs, no shared context. The browser bridge is what un-isolates them, because it's one real browser belonging to one real logged-in human.

**D3 adds an egress path** that D1 doesn't have: Claude can type arbitrary text — repo contents, page text, prior context — into your logged-in ChatGPT session. Gate it like shell if that matters.

### 13.9 Out of scope, by choice

- **Free-running concurrent duplex** — baton only
- **Multi-user** — static token assumes one machine, one person
- **Delegation depth > 1** — loop protection
- **Driving Claude Desktop programmatically** — not possible; use Claude Code

### 13.10 Milestones

| # | Deliverable | Covers |
| --- | --- | --- |
| **M8** | Delegation | C1, D2 — spawn a worker, job + poll, policy gate applies |
| **M9** | Broker + duplex + control | C2–C4 — conversation store, baton, pause/stop/resume, safety caps |
| **M10** | Web bridge | D3 first, then D1, then D4 — DOM logic quarantined per site |

Build order within M10 matters: **D3 → D1 → D4**, easiest and most useful first.

---

## 14. Build order

Sorted by dependency. Phases 0–2 are strictly sequential; after that some work parallelizes (§14.4).

### 14.1 Decision gates

Answer these before the phase they block — each one changes what gets built, not just how.

| Decision | Blocks | Status |
| --- | --- | --- |
| Chat, or agent-with-approval? | Phase 2 | ✅ **Decided — agent-with-approval.** AIDA decides and executes within a policy; the human gates, not authors |
| **Claude Desktop or Claude Code?** | Phase 6 | Open — assumed Claude Code; Desktop can't take a turn on command (§13.6) |
| Web bridge in scope at all? | Phase 7 | Experimental, quarantined, not shipped by default |
| Agent packaging: `npm start` or a service? | Phase 0 | `npm start` |
| Distribution: Web Store or unpacked? | Post-M6 | Unpacked / internal |

### 14.2 Phases

**Phase 0 — Foundation** · M0–M1 · *everything depends on this*

- [ ] Repo scaffold, workspaces, lint/test wiring
- [ ] Express app; **bind `127.0.0.1` explicitly**; `GET /health`
- [ ] Config loader — `~/.aida/config.json` + env, schema-validated
- [ ] Token generation → `~/.aida/token` (0600), printed at startup
- [ ] `middleware/auth.js` — bearer, `timingSafeEqual`
- [ ] `middleware/origin.js` — CORS allowlist + `Sec-Fetch-Site` check
- [ ] MV3 manifest, service worker, side-panel shell, options page
- [ ] Pairing flow end to end
- [ ] Tests: unauthenticated → 401; cross-site request rejected

**Phase 1 — Chat** · M2–M3

- [ ] `sse.js` — shared writer: heartbeat, flush, client cleanup *(reused by Phase 2)*
- [ ] `providers/base.js` contract + registry
- [ ] `providers/anthropic.js` — streaming, adaptive thinking, `claude-opus-5`
- [ ] `POST /chat` (SSE)
- [ ] Panel: conversation UI, streaming render, error states
- [ ] `providers/openai-compat.js`
- [ ] `GET /providers`, `POST /providers/:name/test` — never returns key material
- [ ] Options: provider selection

*Checkpoint: A1 works. This is the thin end-to-end slice that proves pairing, auth, and streaming.*

**Phase 2 — Local execution** · M4–M5

- [ ] Resolve `pwsh` → fall back `powershell.exe`; report in `/health`
- [ ] `runner.js` — spawn (never `exec`), `-NoProfile -NonInteractive`, timeout, kill process tree
- [ ] `jobs.js` — registry, output cap + truncation marker, TTL cleanup
- [ ] `POST /exec`, `GET /exec/:id/stream`, `POST /exec/:id/kill`, `GET /exec/:id`
- [ ] `policy.js` — `off` | `approve` | `allowlist`; **default `off`**
- [ ] Panel: approval prompt showing the script **verbatim**
- [ ] Panel: live stdout/stderr, exit code, kill button
- [ ] `audit.js` — append-only, origin-tagged
- [ ] Tests: each policy mode gates; timeout kills; output truncates

*Checkpoint: A3 works. Ship-worthy as a standalone product from here.*

**Phase 3 — Page context + web portal** · M6 · *prerequisite for browser tools in Phase 4*

Two front-ends from here on. The extension is the privileged one (it can see pages); the portal is the always-available one (it works with no extension installed, and in any browser).

*Page context — extension only*
- [ ] Content script: selection, title, URL, readable text
- [ ] `activeTab` + `scripting.executeScript` on user action only
- [ ] Panel: "ask about this page / selection"

*Web portal — served by the agent on its own port*
- [ ] Serve static UI at `GET /` on the same `127.0.0.1:<port>` as the API
- [ ] `POST /portal/login` — exchange the pairing token for a session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` omitted only because it's loopback)
- [ ] Extend `middleware/origin.js`: accept the portal's own origin **and** `chrome-extension://<id>`; reject everything else
- [ ] CSRF token on state-changing routes — a cookie session is forgeable in ways a bearer header is not
- [ ] Portal UI: chat, approval prompts, live job output, kill — the same components the panel uses
- [ ] `/health` reports which front-ends are currently connected

**Why both:** the panel dies with the browser profile and can't be reached from another machine on the box; the portal has no page access but survives independently and is the natural home for long-running conversation controls (Phase 6) and for using AIDA with no extension at all. Shared UI components, two shells — don't fork the approval prompt.

**Security note:** serving a UI on a loopback port means any local page can *attempt* to reach it. The §6 controls all still apply and the origin check must now allow exactly two origins, not one. A cookie session additionally opens CSRF, which a bearer-only API did not have — hence the token above. Do not relax the origin check to make the portal work.

**Phase 4 — MCP server** · M7

- [ ] `mcp/server.js` — single registration module, shared by both transports
- [ ] stdio transport
- [ ] Streamable HTTP at `/mcp` — token required, no anonymous access
- [ ] Shell tools: `run_powershell`, `get_job_output`, `kill_job`
- [ ] Browser tools: `get_page_content`, `list_tabs`, `open_url`
- [ ] `bridge.js` — three states (connected / worker asleep / Chrome closed); **never hang**
- [ ] `mcpShellMode` — separate flag, defaults `off`, cannot be weaker than local policy
- [ ] Fail-closed approval when no panel is connected
- [ ] Session identity → per-peer capability scoping (§13.8)
- [ ] Audit origin: `local` | `mcp` | `web`
- [ ] Tests: tool schemas, MCP-origin policy, extension-offline → clean error not a hang

*Checkpoint: B1–B3 work. External agents get a browser.*

**Phase 5 — Delegation** · M8

- [ ] Resolve Codex CLI; **verify the non-interactive subcommand against the installed version**
- [ ] `delegate_to_codex` — job + poll, never synchronous
- [ ] Pass worker sandbox/approval flags explicitly (don't inherit its user config)
- [ ] Inject browser context into the worker prompt *(the reason AIDA is in the middle)*
- [ ] Rate + cost guard — one call is a whole agent run

**Phase 6 — Orchestration** · M9 · *gated on the Desktop/Code decision*

- [ ] Conversation store — SQLite under `~/.aida/`; in-memory won't survive pause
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

**Phase 7 — Web bridge** · M10 · **build D3 → D1 → D4**

- [ ] Site-adapter interface — **all selectors in one module per site**, loud version check
- [ ] Composer injection: native setter + dispatched `input` event *(`.value = x` silently does nothing)*
- [ ] Response-complete detector — stop affordance gone **plus** quiet period; never parse mid-stream
- [ ] **D3** `ask_chatgpt` — sync for fast turns, async job for reasoning/research
- [ ] Conversation continuity flag (new chat vs continue)
- [ ] **D1** marker protocol + tolerant parser, origin-scoped to the peer tab only
- [ ] **D4** both peers — reuses the Phase 6 baton unchanged
- [ ] Tab lifecycle: discard, worker idle-out, session expiry → loop-stopping errors, not silent stalls
- [ ] Pacing / rate limiting

### 14.3 Cut lines

| Scope | Delivers |
| --- | --- |
| **Phases 0–2** | A1–A3 — a real, useful product on its own |
| **+ 3–4** | B1–B3 — external agents get browser + shell |
| **+ 5–6** | C1–C4 — orchestration, the ambitious version |
| **+ 7** | D1–D4 — cross-vendor, experimental |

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


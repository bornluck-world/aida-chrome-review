# Findings: official client User-Agents, Cache-Control, and AIDA live verification

## Latest capture: 2026-10-06

These observations supersede the older Codex, Claude, and Antigravity findings in the historical sections below.

Interception was performed with zero application restarts using process-scoped socket redirection (`proxy/capture.mjs`, mitmproxy 12.2.3) covering `codex.exe`, `claude.exe`, `Code.exe`, `Antigravity IDE.exe`, and `language_server_windows_x64.exe`. Requests, responses, unredacted headers, and streaming SSE tokens were recorded across multiple full turns in both VS Code and Antigravity IDE.

### Claude Code VS Code extension (v2.1.289)

The official Claude Code VS Code extension (`anthropic.claude-code-2.1.289-win32-x64`) was captured during multi-turn interactive conversation turns on `POST https://api.anthropic.com/v1/messages?beta=true`.

| Method | Endpoint path | User-Agent |
| --- | --- | --- |
| POST | `/v1/messages?beta=true` | `claude-cli/2.1.289 (external, claude-vscode, agent-sdk/0.3.289)` |
| GET | `/api/claude_cli/bootstrap` | `claude-code/2.1.289` |
| GET | `/api/oauth/profile` | `axios/1.15.2` |
| GET | `/mcp-registry/v0/servers` | `claude-cli/2.1.289 (external, claude-vscode, agent-sdk/0.3.289)` |
| POST | `mcp-proxy.anthropic.com/v1/mcp/...` | `claude-cli/2.1.289 (external, claude-vscode, agent-sdk/0.3.289)` |

#### Prompt Caching & Headers on `POST /v1/messages`
- **Beta Headers:** The request included `anthropic-beta` with:
  `claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,extended-cache-ttl-2025-04-11,...`
- **Cache-Control Structure:**
  - Breakpoints are placed on system blocks and the latest user turn:
    `cache_control: { "type": "ephemeral", "ttl": "1h" }`
  - Global instructions include `scope: "global"`:
    `cache_control: { "type": "ephemeral", "ttl": "1h", "scope": "global" }`
- **Billing Header:**
  Carried as `system[0]`:
  `x-anthropic-billing-header: cc_version=2.1.289.81d; cc_entrypoint=claude-vscode; ...`
- **Wire Cache Hit Evidence:**
  Captured SSE responses proved 1-hour KV prompt caching:
  - Turn 1 (`claude-sonnet-5-5`): `cache_creation: { "ephemeral_1h_input_tokens": 43415 }`, `input_tokens: 4`, `cache_read_input_tokens: 0`.
  - Turn 2 (`claude-sonnet-5-5`): `cache_read_input_tokens: 43543`, `cache_creation: { "ephemeral_1h_input_tokens": 128 }`, `input_tokens: 4`.
  - Opus turn (`claude-opus-5-5`): `cache_read_input_tokens: 28914`, `cache_creation: { "ephemeral_1h_input_tokens": 10180 }`.
  - Agent turn (`claude-fable-5-1`): `cache_read_input_tokens: 26232`, `cache_creation: { "ephemeral_1h_input_tokens": 15433 }`.

---

### Antigravity IDE (Gemini, Claude, GPT-OSS)

Multi-turn conversations were captured from Antigravity IDE across all model families calling `POST https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse`.

#### Request Identity & Envelope
- **User-Agent:** Identical across all model families:
  `antigravity/ide/2.5.5 (aidev_client; os_type=windows; arch=amd64)`
- **Top-Level Body Fields:**
  `{ "project": "aicode-consumers", "userAgent": "antigravity", "requestType": "agent", "model": "...", "request": { ... } }`
- **Session ID & KV Prompt Cache Binding:**
  Every model turn carried an int64 session identifier inside the nested request:
  `sessionId: -3750763034362895579`
  Every captured turn carried the same `sessionId` (int64 string), and the IDE's analytics echo it back as `usage.responseHeader.sessionID`. In the binary's protobuf schema it is field 13 of `google.cloud.aiplatform.master.GenerateContentRequest`, tagged `LLM_SESSION_ID`. **Nothing shows that it controls caching.** Every captured request had it, so there is no request without it to compare. Cache hits fit Google's implicit prefix caching.

#### Per-Model Wire Observations & Cache Hits
1. **`claude-sonnet-5-5-low`**:
   - Request `generationConfig`: `{ "maxOutputTokens": 128000, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 0, "thinkingLevel": "LOW" } }`
   - Response `usageMetadata`: `promptTokenCount: 43864`, `candidatesTokenCount: 42`, **`cachedContentTokenCount: 14722`**
2. **`claude-sonnet-5-5-high`**:
   - Request `generationConfig`: `{ "maxOutputTokens": 128000, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 0, "thinkingLevel": "HIGH" } }`
   - Response `usageMetadata`: `promptTokenCount: 44130`, `candidatesTokenCount: 33`, **`cachedContentTokenCount: 36333`** (Hit 36k cached prefix tokens)
3. **`gemini-3.8-flash-high`**:
   - Request `generationConfig`: `{ "maxOutputTokens": 65536, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": -1 } }`
   - Response `usageMetadata`: `promptTokenCount: 29787`, `candidatesTokenCount: 24`, `thoughtsTokenCount: 168`, **`cachedContentTokenCount: 20366`**
4. **`gpt-oss-120b-medium`**:
   - Request `generationConfig`: `{ "maxOutputTokens": 32768, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 8192 } }`
   - Response `usageMetadata`: `promptTokenCount: 25483`, `candidatesTokenCount: 78`, **`cachedContentTokenCount: 256`**

---

### OpenAI Codex VS Code extension (v26.930.51102 / CLI v0.160.0)

Traffic from the installed Codex extension (`openai.chatgpt-26.930.51102-win32-x64`, bundled CLI `codex-cli 0.160.0`) was captured on:
- `GET https://chatgpt.com/backend-api/codex/models?client_version=0.160.0`
- `POST https://chatgpt.com/backend-api/codex/analytics-events/events`
- `POST https://chatgpt.com/backend-api/ps/mcp`

#### Captured Identities & Headers
- **Models & Telemetry User-Agent:**
  `codex_vscode/0.160.0 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.930.51102)`
- **MCP User-Agent:**
  `codex-mcp-client/0.160.0`
- **Headers:** `ChatGPT-Account-Id` (the account's id, omitted here) and a Bearer OAuth JWT whose client is `app_EMoamEEZ73f0CkXaXp7hrann`.
- **Transport details:**
  VS Code's extension host (`Code.exe`) performs model listings and telemetry over HTTPS using the Windows system certificate store. The bundled backend client `codex.exe` uses direct TLS socket communication for inference (`/backend-api/codex/responses`). Neither capture contains any `/backend-api/codex/responses` traffic, because that connection was not intercepted. The cache counts that were captured come from turn telemetry: `cached_input_tokens` and `cache_write_input_tokens`. AIDA's parser (`codex.js`) reads `usage.input_token_details.cached_tokens`, but no capture has confirmed that field.

---

### Prompt caching: request keys, response fields, and AIDA comparison

Flow numbers are per capture and are numbered independently, so each is prefixed with the capture (`224916` or `233338`).

#### What turns caching on, per client (from the captures)

| Client | Cache directive in request | Identifier sent | Cache reported in response |
| --- | --- | --- | --- |
| Claude Code | `cache_control` on blocks: `{type:"ephemeral", ttl:"1h"}`, plus `scope:"global"` on the global system block (`233338` Flow 19: `system[2]`, `system[3]`, `messages[45].content[0]`) | none: the cache key is a hash of the prefix | `input_tokens` (uncached only), `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_creation.ephemeral_1h_input_tokens` |
| Codex | none captured (no `/responses` body in the captures) | n/a | telemetry: `cached_input_tokens`, `cache_write_input_tokens` |
| Antigravity | **none**: `cachedContent` (field 9) and `implicitCacheConfig` (field 17) both exist in the schema and are never sent | `request.sessionId`, `labels.trajectory_id` (tracking; not shown to drive caching) | `usageMetadata.cachedContentTokenCount`; `promptTokenCount` is the total including cached tokens |

`233338` Flow 19 (Claude, sonnet-5-5): `input_tokens 4`, `cache_creation_input_tokens 128`, `cache_read_input_tokens 43415`.

Antigravity `recordTrajectoryAnalytics` reports which upstream served each turn, and every one shows cache reads (`233338`):

| Flow | apiProvider | model enum | inputTokens | cacheReadTokens |
| --- | --- | --- | --- | --- |
| 2 | API_PROVIDER_ANTHROPIC_VERTEX | M403 (sonnet-5-5-low) | 29142 | 14722 |
| 5 | API_PROVIDER_ANTHROPIC_VERTEX | M405 (sonnet-5-5-high) | 7797 | 36333 |
| 13 | API_PROVIDER_OPENAI_VERTEX | GPT_OSS_120B_MEDIUM | 25227 | 256 |
| 16 | API_PROVIDER_GOOGLE_GEMINI | M318 (gemini-3.8-flash-high) | 9421 | 20366 |

Here `inputTokens + cacheReadTokens = promptTokenCount`, so the analytics `inputTokens` field counts uncached input only. In capture `224916`, Flow 12 had no cache count and Flow 15 had 14722.

#### Cache invalidation and tool loops (from the vendor docs read on 2026-10-06)
- Both vendors cache by prefix. Any change invalidates that point and everything after it. Claude's order is tools -> system -> messages; changing tools invalidates all of it.
- Claude: writes happen only at breakpoints, reads look back at most 20 blocks, and there are at most 4 breakpoints. TTL is 5 min or 1 h, refreshed on each hit and counted from the start of the request.
- OpenAI: from GPT-5.6 on, the controls are `prompt_cache_options.{mode,ttl}` and `prompt_cache_breakpoint`. `prompt_cache_key` is optional (routing and accounting); older models use `prompt_cache_retention`. Compaction, non-append tool changes, and extending the last message all break reuse.
- Tool loops: each round resends the previous prompt plus `tool_use` and `tool_result`, so the earlier prefix is read from cache. In `233338`, Antigravity Flow 0 -> Flow 3 cache grew from 14722 to 36333. Keep the `tools` array fixed and append-only.

#### Codex Fast mode (`service_tier`)
- `233338` Flow 29 (`/codex/models`): `service_tiers: [{id:"priority", name:"Fast", description:"1.5x speed[, increased usage]"}]`, `additional_speed_tiers: ["fast"]`, `default_service_tier: null`. On gpt-6.1-sol and gpt-6-astra the description says "2x speed".
- Telemetry `event_params.service_tier`: `233338` Flow 75 = `default`, Flow 76 = `fast` (same model, gpt-6.1-sol). Capture `224916` Flows 52 and 57 both show `default`.
- **Not seen on the wire:** the request-body key. The text inside `codex.exe` names `service_tier: "fast"` / `"priority"`. The webview's ChatGPT conversation request sends `service_tier: u ?? void 0`, which leaves the key out when no tier is chosen. Treat "Fast -> `service_tier` in the body" as likely but unconfirmed until a `/responses` request is captured.

#### AIDA vs upstream (code as of 2026-10-06, read-only review)

| Provider file | Request | Usage mapping | Gap |
| --- | --- | --- | --- |
| `claude.js` | top-level `cache_control {ephemeral, ttl:1h}` when fewer than 4 breakpoints; caller's block marks kept | `prompt_tokens = input + creation + read`; Anthropic fields passed through | uses automatic placement, not Claude Code's block layout; no `scope:"global"` |
| `codex.js` | no `prompt_cache_*`, no `service_tier` | `cache_read_input_tokens` <- `input_token_details.cached_tokens` | parser field not wire-verified; Fast not supported |
| `antigravity.js` | `project:"aicode-consumers"` (`constants.js`, overridable via `subs.antigravity.project`), `userAgent`, `requestType:"agent"`, `sessionId` hashed to int64 (FNV-1a); Claude models get `thinkingLevel:"LOW"` | `cachedContentTokenCount` -> `cache_read_input_tokens` and `prompt_tokens_details.cached_tokens` | changes are **uncommitted** (`git diff`); `thinkingLevel` is fixed at LOW while the IDE sends HIGH for `-high` models |
| `openai-compat.js` | OpenRouter only: `session_id` + `cache_control {ephemeral}` | `prompt_tokens_details.{cached_tokens,cache_write_tokens}` mapped to Anthropic names | OpenAI platform `prompt_cache_*` keys not sent |

### Evidence Files (2026-10-06)

Preserved in `<repo>\aida-temp-script\conversation-c-mttc2ev3-1hqc`:
- `capture-20261005-224916\flows.mitm` (3.93 MB) & `capture.log` (3.57 MB) — Initial comprehensive capture across all three tools.
- `capture-20261005-233338\` — the multi-turn capture behind the prompt-caching, Fast-mode and AIDA comparison findings above.

  | File | Size | Contents |
  | --- | --- | --- |
  | `flows.mitm` | 3,370,199 B | **Use this one.** Full requests and responses, including SSE bodies. Read it with `mitmproxy.io.FlowReader`. |
  | `capture.log` | 4,395,952 B | mitmdump text log. **Incomplete:** the dumper hit `UnicodeEncodeError: 'charmap'` (emoji in a response) and skipped printing some flows. |
  | `mitmdump.err` | 0 B | empty |
  | `state.json` | 536 B | capture settings (below) |

  `state.json`: listen port `18889`; apps `codex.exe`, `claude.exe`, `Code.exe`, `Antigravity IDE.exe`, `language_server_windows_x64.exe`; hosts `chatgpt.com | api.openai.com | *.anthropic.com | (daily-)cloudcode-pa.googleapis.com`; `passthrough:false`, `redact:false`, `caInstalled:true`, `system:false`. It ran for about 6 minutes (started `1791243218173`, stopped `1791243580666`; the deadline was 30 min).

  **Contains live credentials** (`redact:false`): unredacted `Authorization: Bearer` tokens and OAuth JWTs appear in both `capture.log` and `flows.mitm`. Do not share or commit either file.

  Flows cited in this document:

  | Flow | Request | Used for |
  | --- | --- | --- |
  | 0, 3, 11, 14 | Antigravity `POST /v1internal:streamGenerateContent?alt=sse` (sonnet-5-5-low, sonnet-5-5-high, gpt-oss-120b-medium, gemini-3.8-flash-high) | request shape, `sessionId -3750763034362895579`, `cachedContentTokenCount` 14722 / 36333 / 256 / 20366 |
  | 2, 5, 13, 16 | Antigravity `POST /v1internal:recordTrajectoryAnalytics` | `apiProvider`, `inputTokens`, `cacheReadTokens`, `responseHeader.sessionID` |
  | 17 | Claude `POST /api/event_logging/v2/batch` | — |
  | 18 | Claude `POST /v1/messages?beta=true` -> 404 | `message[0].content[0].cache_control {ephemeral, 1h}` |
  | 19 | Claude `POST /v1/messages?beta=true` -> 200 | block-level `cache_control` incl. `scope:"global"`; usage 4 / 128 / 43415 |
  | 29 | Codex `GET /backend-api/codex/models?client_version=0.160.0` | `service_tiers`, `additional_speed_tiers`, `default_service_tier` |
  | 75, 76 | Codex `POST /backend-api/codex/analytics-events/events` | `service_tier` `default` vs `fast`; `cached_input_tokens 8064`, `cache_write_input_tokens 0` (Flow 76) |

  No `/backend-api/codex/responses` flow is in this capture.

---

## Latest capture: 2026-09-24

These observations supersede the older Codex and Claude UA values in the historical findings below. Antigravity was not recaptured.

### Claude: successful login through inference

The official VS Code extension was relaunched through `capture.mjs run --detach`, allowing its child processes to trust the capture CA without disabling TLS verification. Login and a subsequent "hi" request succeeded. Captured endpoint-specific identities:

| Method | Endpoint path | User-Agent |
| --- | --- | --- |
| POST | `/v1/oauth/token` | `axios/1.15.2` |
| GET | `/api/oauth/profile` | `axios/1.15.2` |
| POST | `/v1/messages` | `claude-cli/2.1.280 (external, claude-vscode, agent-sdk/0.3.280)` |
| GET | `/api/oauth/usage` | `claude-cli/2.1.280 (external, claude-vscode, agent-sdk/0.3.280)` |
| GET | `/api/claude_cli/bootstrap` | `claude-code/2.1.280` |

An account email was present in captured JSON; it is deliberately omitted here. MCP requests used `claude-code/2.1.280 (claude-vscode, agent-sdk/0.3.280)`, which is not the inference or profile identity.

In AIDA, `subs.claude.authUserAgent` is selected by `fetchEmail()` for `/api/oauth/profile`. It has been updated to `axios/1.15.2`. Despite the setting name, `tokenRequest()` does not explicitly use this setting; it explicitly sets only Content-Type. Capturing the official token UA does not establish that AIDA sends it.

A later full-body capture (`capture-20260924-023850`) decoded one successful official `POST /v1/messages` request (HTTP 200). Its `system` array contained:

```text
x-anthropic-billing-header: cc_version=2.1.280.af7; cc_entrypoint=claude-vscode; ...
```

The omitted suffix held per-request correlation identifiers (`cch`, previous request, prompt ID and turn origin); those values are not reusable configuration. AIDA now records the stable prefix in `subs.claude.billingHeader`, uses the same captured prefix as its compiled fallback, and still inserts it only for OAuth/subscription requests. API-key requests remain untouched. This verifies the official wire value but does not independently prove the older `2.1.261.a78; cc_entrypoint=sdk-cli` marker caused a server rejection.

### Codex

Both `GET /backend-api/codex/responses` and `GET /backend-api/codex/models` used:

```text
codex_vscode/0.155.0-alpha.16.3 (Windows 10.0.26200; x86_64) unknown (VS Code; 26.917.62051)
```

`unknown` is literal captured text, not a placeholder. Unlike the older observation below, the models request included the extension suffix. AIDA's models helper strips that suffix, so updating config alone does not establish models-request parity. The observed GET does not justify changing AIDA's POST streaming transport.

### Codex Connect follow-up: captured login and redirect port findings

The VS Code/Chrome sign-in capture `capture-20260924-010539\capture.log` showed `POST /oauth/revoke` returning 200, authorization/account selection succeeding, an authorization-code token exchange returning 200, then an optional API-key token exchange returning 401 (`invalid_subject_token`: `Invalid ID token: missing organization_id`). Both token requests were form-encoded (`application/x-www-form-urlencoded`); no explicit User-Agent was sent on them. The failing request used `requested_token=openai-api-key` and an ID-token subject. This is not evidence of a UA rejection, nor proof that AIDA's subscription login needs that optional API-key exchange.

Captured authorization parameters included:
- Client ID: `app_EMoamEEZ73f0CkXaXp7hrann`
- Scopes: `openid profile email offline_access api.connectors.read api.connectors.invoke`
- PKCE: `code_challenge_method=S256` with random verifier
- Authorization flags: `id_token_add_organizations=true`, `codex_cli_simplified_flow=true`, `originator=codex_vscode`, `source_surface_stable_id` (UUIDv4)
- Redirect URI: strictly pinned to `http://localhost:1455/auth/callback` (or `127.0.0.1:1455`).

Testing verified that OpenAI's Hydra authorization server strictly enforces pre-registered redirect URLs for this client. Supplying AIDA's agent port (e.g. `http://localhost:8787/auth/callback`) is rejected by Hydra with:
> *The 'redirect_uri' parameter does not match any of the OAuth 2.0 Client's pre-registered redirect urls.*

A live test with a standalone port 1455 listener failed because the browser authorization code arrived with an expired/mismatched single-use state from an earlier process rather than the running listener, aborting before reaching the token endpoint.

Per user instruction, the experimental Codex Connect code modifications in AIDA were revoked, leaving the codebase clean while retaining these protocol and port findings. Codex generation continues to function directly via OpenAI's backend endpoint (`https://chatgpt.com/backend-api/codex/responses`) using stored credentials (auto-discovered from `~/.codex/auth.json` or AIDA's store) without invoking `codex.exe`.

### Configuration and verification limits

`config.json` now records:

- `subs.codex.userAgent`: the Codex identity above.
- `subs.claude.userAgent`: `claude-cli/2.1.280 (external, claude-vscode, agent-sdk/0.3.280)`.
- `subs.claude.authUserAgent`: `axios/1.15.2`.
- `subs.claude.billingHeader`: `x-anthropic-billing-header: cc_version=2.1.280.af7; cc_entrypoint=claude-vscode;`.

These are official-client capture findings, not new AIDA live-provider tests. Saved subscription UA values take precedence over config, so these edits alone do not prove which headers an already-running AIDA instance sends. No saved subscription records or provider source were changed in this update. Experimental Codex Connect code changes were revoked in favor of documenting protocol findings.

### Capture scope, cleanup and evidence

Captures used process-scoped interception restricted to vendor hosts. The successful Claude run covered `claude.exe` and `Code.exe`, with `anthropic.com`, `claude.ai`, and `claude.com` included. mitmproxy's CA was temporarily trusted in the Windows user trust store; stopping capture confirmed its removal. VS Code must also be fully exited and reopened normally to clear inherited capture-trust environment variables; that restart has not been verified.

Unlike the historical metadata-only captures below, these captures retained request/response bodies. `--redact` masked authorization, cookie, set-cookie and x-api-key headers and omitted `flows.mitm`; OAuth bodies may still contain tokens and personal data. Do not publish the logs without review.

Evidence under `C:\Development\aida-chrome\aida-temp-script\conversation-c-mtsjs7hr-iywo`:

- `capture-20260924-002553\capture.log` — Codex responses/models UAs and initial Claude MCP traffic.
- `capture-20260924-003106\capture.log` — Claude inference UA.
- `capture-20260924-005259\capture.log` — successful relaunched Claude login, token/profile UAs, email presence and inference.
- `capture-20260924-023850\flows.mitm` — decoded successful Claude inference body and billing marker; contains raw credentials and message content.

## Historical findings: 2026-09-11

The following sections describe the earlier capture and tests only; their cleanup statements and version values do not describe the 2026-09-24 capture.

## Scope and evidence

Recorded on this Windows machine on 2026-09-11. Versions below are observations, not permanent constants. Official-client traffic was captured with a temporary localhost HTTPS proxy; only method, host, URL path and User-Agent were saved. Query strings, authorization headers, bodies and tokens were not recorded. Session identifiers are omitted in this document.

The proxy was stopped and both IDEs reopened without its temporary environment. No system-wide proxy or certificate trust changes were made.

## Claude Code VS Code extension

Observed API User-Agent:

```text
claude-cli/2.1.267 (external, claude-vscode, agent-sdk/0.3.267)
```

Used for `POST /v1/messages`, `GET /api/oauth/usage`, `/v1/ultrareview/quota`, `/mcp-registry/v0/servers`, and notification preferences on `api.anthropic.com`.

Other extension requests used `claude-code/2.1.267`: bootstrap, event logging, session worker/events/bridge, archive and unarchive. These identify different request helpers, not terminal versus VS Code. Some auxiliary requests used Bun or Axios defaults. OAuth profile traffic was not observed.

AIDA now derives the extension version and reads the Agent SDK version from the installed extension. Its API header matches the captured value; the profile header remains `claude-code/2.1.267`. Removed `?beta=true` from the messages endpoint at the user's request. Because the official capture omitted query strings, it did not establish whether the official client uses that parameter. The separate `anthropic-beta` header was not removed.

## Codex VS Code extension

Observed responses User-Agent:

```text
codex_vscode/0.153.4 (Windows 10.0.19045; x86_64) vscode/1.136.2 (VS Code; 26.903.71938)
```

The models request used the same base identity without ` (VS Code; 26.903.71938)`. The Codex client version is distinct from the extension package version. Auxiliary MCP traffic used `codex-mcp-client/0.153.4`.

Official `/backend-api/codex/responses` requests were captured as GET. They may be WebSocket handshakes, but upgrade headers were not recorded. AIDA retains POST streaming; changing transports is not justified by this capture alone.

AIDA now derives the client, extension, OS and VS Code versions, including VS Code's versioned Windows installation directory. Models requests omit the final extension suffix. The `client_version` parser recognizes both `codex/` and `codex_vscode/` prefixes.

## Antigravity IDE

Two official request identities were observed:

```text
antigravity/ide/2.5.5 (aidev_client; os_type=windows; arch=amd64)
antigravity/2.5.5 windows/amd64 google-api-nodejs-client/10.3.0
```

IDE-client traffic included loadCodeAssist, listExperiments, fetchUserInfo, fetchAvailableModels, retrieveUserQuotaSummary and fetchAdminControls. Some bootstrap/onboarding requests used the Google Node client identity. Both `cloudcode-pa.googleapis.com` and `daily-cloudcode-pa.googleapis.com` appeared.

The official generation request was NOT captured. AIDA now uses the observed IDE-client format, including for generation; its successful live test below verifies acceptance, not exact parity with the official generation request. The app package's `1.107.0` version is not the captured backend identity version `2.5.5`.

## AIDA live tests after changes

Fresh Node processes loaded AIDA's actual provider implementations and local configuration. A fetch wrapper recorded outgoing method, host, path, User-Agent and actual response status while forwarding real requests. These were not mocks or official-client proxy captures. Prompt: `Reply only OK.`

| Provider | Endpoint | Status | Output / completion |
| --- | --- | --- | --- |
| Codex | POST chatgpt.com/backend-api/codex/responses | 200 | `OK`, end_turn |
| Claude | POST api.anthropic.com/v1/messages | 200 | `OK.`, end_turn |
| Antigravity, initial 32-token budget | POST daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent | 200 | `Constraint`, length limit |
| Antigravity, 1024-token retest | same generation endpoint | 200 | `OK`, end_turn |

Antigravity OAuth token refresh also returned 200. Credentials were not logged. Each generation request sent the updated identity shown above. Query strings were omitted from this test log; AIDA retains Antigravity's `alt=sse` parameter.

## State and limitations

- Saved subscription headers were refreshed. Stored values take priority; sign-in or Refresh re-derives them, rather than necessarily changing on every request.
- Two new captured-header regression tests pass; `git diff --check` passed during the update. This is not a full-suite pass claim.
- Live tests loaded fresh processes; they do not prove an already-running AIDA server has reloaded the changed code. Restart that server to load source changes.
- No proxy was needed for the AIDA live tests. Official captures and actual-install verification were Windows-only; Mac/Linux exact identity formats remain unverified.
- The changes are local; this work has not been committed or pushed.

## Evidence files

Preserved in `<repo>\aida-temp-script\conversation-c-mttc2ev3-1hqc`:

- `claude-live-user-agent-paths.jsonl` — official Claude capture.
- `codex-antigravity-live-paths.jsonl` — official Codex and Antigravity capture.
- `test-all-providers.mjs` and `provider-live-tests.json` — three-provider live test.
- `test-antigravity-retest.mjs` and `antigravity-live-retest.json` — successful larger-budget retest.

Raw captured paths can contain session identifiers; do not publish those files without review.

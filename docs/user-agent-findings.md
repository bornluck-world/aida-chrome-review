# Findings: official client User-Agents, Cache-Control, and AIDA live verification

## Latest capture: 2026-12-23 — Windows: Claude Code 2.1.357, Codex 0.180.0-alpha.5.1 (`VS Code; 26.1218.51550`)

Re-checked the Claude Code and Codex VS Code extensions on this Windows 11 machine (`10.0.26300`, x64) via local-redirect traffic capture after updating `anthropic.claude-code` (`2.1.325` → `2.1.357`) and with `openai.chatgpt` on `26.1218.51550` (`codex-cli 0.180.0-alpha.5.1`).

### How it was captured
- **Tool:** `node C:\Development\aida-chrome\proxy\capture.mjs` in local redirect mode (`--app Code.exe --app codex.exe --app claude.exe --hosts "chatgpt\.com|openai\.com|anthropic\.com|datadoghq\.com" --no-passthrough --for 15m`).
- **VS Code restart:** Stopped existing `Code.exe` (still running obsolete `openai.chatgpt@26.1111.21308` and `anthropic.claude-code@2.1.325`) and relaunched via `capture.mjs run --detach` with `TERM_PROGRAM` and `TERM_PROGRAM_VERSION` cleared so Codex would emit `unknown` instead of a shell-inherited `vscode/<ver>` segment.
- **Prompts:** Sent `"reply ok"` in a fresh Claude Code session (`claude-sonnet-5-6`) and `"reply ok"` in a fresh Codex chat (`gpt-6-luna`).
- **Cleanup & state:** Capture stopped cleanly (`certutil -user -verifystore Root mitmproxy` → `NTE_NOT_FOUND`), unredacted capture folder `capture-20261223-104034` deleted after extracting non-secret headers, and `Code.exe` restarted normally without capture CA environment variables.

---

### Claude Code 2.1.357 (VS Code extension `anthropic.claude-code@2.1.357`)

| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `POST /v1/messages?beta=true` (`main`, `claude-sonnet-5-6`) | `api.anthropic.com` | 200 | `claude-cli/2.1.357 (external, claude-vscode, agent-sdk/0.3.357)` |
| `GET /api/oauth/organizations/<org>/{plugins/list-plugins,skills/list-skills,marketplaces}`, `GET /api/directory/server-urls`, `GET/PATCH /api/oauth/account/settings`, `GET /v1/code/local/memory/local/status`, `GET /v1/privacy-consents/checkup`, `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200/202/304 | `claude-cli/2.1.357 (external, claude-vscode, agent-sdk/0.3.357)` |
| `POST /v1/mcp/mcpsrv_...`, `POST /api/artifacts/mcp` | `mcp-proxy.anthropic.com` / `api.anthropic.com` | 200 | `claude-code/2.1.357 (claude-vscode, agent-sdk/0.3.357)` |
| `GET /api/claude_cli/bootstrap`, `GET /api/claude_code_penguin_mode`, `GET /api/oauth/profile`, `GET /v1/mcp_servers`, `POST /api/eval/...`, `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200 | `claude-code/2.1.357` |
| `HEAD /api/hello`, `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200 | `Bun/1.5.0` |
| `POST /api/event_logging/v2/batch` (×3), `POST /api/v2/logs` (×3) | `api.anthropic.com` / `http-intake.logs.us5.datadoghq.com` | 200/202 | `axios/1.15.2` |

- **`billingHeader` prefix in `/v1/messages` (`system[0].text`):**
  - Fresh `"reply ok"` session (`cc_prompt_index=1; cc_turn_index=1; cc_exact_input=true;`): `x-anthropic-billing-header: cc_version=2.1.357.b80; cc_entrypoint=claude-vscode;`
- **`authUserAgent`:** `axios/1.15.2` confirmed live on Anthropic event logging (`200`) and Datadog intake (`202`), and still inlined as `"axios/1.15.2"` in `anthropic.claude-code-2.1.357-win32-x64/extension.js`. (`GET /api/oauth/profile` was observed with `claude-code/2.1.357`.)
- **Diff vs `config.json`:** `2.1.346` / `0.3.346` / `2.1.346.329` → `2.1.357` / `0.3.357` / `2.1.357.b80`; `authUserAgent` unchanged (`axios/1.15.2`).

---

### Codex (`openai.chatgpt@26.1218.51550`, bundled `codex-cli 0.180.0-alpha.5.1`)

| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `GET /backend-api/codex/responses` (WebSocket upgrade, `gpt-6-luna`) | `chatgpt.com` | 101 | `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown (VS Code; 26.1218.51550)` |
| `GET /backend-api/wham/settings/user`, `GET /backend-api/ps/plugins/suggested/codex`, `GET /backend-api/ps/plugins/installed`, `POST /backend-api/ps/apps/batch`, `POST /backend-api/codex/analytics-events/events` | `chatgpt.com` | 200 | `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown (VS Code; 26.1218.51550)` |
| `GET /backend-api/codex/models?client_version=0.180.0` | `chatgpt.com` | 200 | `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown` (`originator: codex_vscode`, `version: 0.180.0-alpha.5.1`) |
| `GET /backend-api/wham/accounts/check`, `POST /backend-api/wham/statsig/bootstrap`, `GET /backend-api/ps/plugins/installed` | `chatgpt.com` | 200 | `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown` |
| `POST /backend-api/ps/mcp` | `chatgpt.com` | 200/204 | `codex-mcp-client/0.180.0-alpha.5.1` |
| `POST /otlp/v1/metrics` | `ab.chatgpt.com` | 202 | `OTel-OTLP-Exporter-Rust/0.31.0` |
| Webview calls (`/wham/usage`, `/settings/user`, `/accounts/check/v4-2023-04-27`, `/subscriptions`) | `chatgpt.com` | 200 | `Mozilla/5.0 ... Code/1.151.1 Chrome/150.0.7871.250 Electron/43.8.13 Safari/537.36` |

- **Note on `/backend-api/codex/responses` headers:** WebSocket upgrade (`openai-beta: responses_websockets=2026-02-06`) continues to send `x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content`, `x-codex-exclude: tools,usage.attribution`, `x-codex-beta-features`, `x-codex-window-id`, `x-codex-turn-metadata`, `x-codex-routing-hint`, and `x-codex-installation-id`.
- **Note on `/backend-api/codex/models`:** Query string sent `client_version=0.180.0` (without `-alpha.5.1`) while `User-Agent` and `version` sent `0.180.0-alpha.5.1`; AIDA's live check with `client_version=0.180.0-alpha.5.1` also returned `200` (`13` models).
- **Diff vs `config.json`:** `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1209.32027)` → `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1218.51550)` (keeping `Windows 10.0.19045` in `config.json` per preference while documenting this PC's `10.0.26300` capture).

### Applied & AIDA live verification (2026-12-23)
- Updated `config.json` (`subs.claude`, `subs.codex`), compiled fallbacks (`agent/src/subs/extension-version.js`, `agent/src/providers/claude.js`), tests (`captured-user-agents.test.js`, `extension-version.test.js`, `sub-user-agent.test.js`, `subs-codex-claude.test.js`), and refreshed `.aida/subs/{claude,codex}.json` via `recordSubUserAgents`.
- **Tests:** 393/393 passing across all 15 UA/subscription/Claude/capture test files.
- **Live checks (status/counts only):**
  - `codex`: `fetchModels` (`200`, `13` models) and `fetchQuota` (`200`, `2` windows) succeeded with `codex_vscode/0.180.0-alpha.5.1 (Windows 10.0.26300; x86_64) unknown (VS Code; 26.1218.51550)`.
  - `claude`: `fetchModels` (`200`, `16` models) and `fetchQuota` (`200`, `2` windows) succeeded with `claude-cli/2.1.357 (external, claude-vscode, agent-sdk/0.3.357)`.

---

## Latest capture: 2026-12-12 — Windows: Claude Code 2.1.346, Codex 0.177.3 (`VS Code; 26.1209.32027`)

Re-checked the Claude Code and Codex VS Code extensions on this Windows 10 machine (`10.0.19045`, x64) via local-redirect traffic capture. Both extensions auto-updated during the capture session (`anthropic.claude-code` `2.1.340` → `2.1.346`; `openai.chatgpt` `26.1204.51411` → `26.1209.22210` → `26.1209.32027`).

### How it was captured
- **Tool:** `node <repo>\proxy\capture.mjs` in local redirect mode (`--app Code.exe --app codex.exe --app claude.exe --hosts "chatgpt\.com|openai\.com|anthropic\.com|datadoghq\.com" --no-passthrough --for 10m`).
- **VS Code restart:** Stopped existing `Code.exe` (running `2.1.340` / `26.1204.51411`) and relaunched via `capture.mjs run --detach` with `TERM_PROGRAM` and `TERM_PROGRAM_VERSION` cleared so Codex would emit `unknown` instead of a shell-inherited `vscode/<ver>` segment.
- **Prompts:** Sent `"reply ok"` in a fresh Claude Code session (`claude-haiku-5-5`) and `"reply ok"` in a fresh Codex chat (`gpt-6.2-sol`), plus observed active existing-session turns during startup.
- **Cleanup & state:** Capture stopped cleanly (`certutil -user -verifystore Root mitmproxy` → `NTE_NOT_FOUND`), unredacted capture folder `capture-20261212-141225` deleted after extracting non-secret headers, and `Code.exe` restarted normally without capture CA environment variables.

---

### Claude Code 2.1.346 (VS Code extension `anthropic.claude-code@2.1.346`)

| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `POST /v1/messages?beta=true` (`main` + `auxiliary`, ×4) | `api.anthropic.com` | 200 | `claude-cli/2.1.346 (external, claude-vscode, agent-sdk/0.3.346)` |
| `GET /api/oauth/organizations/<org>/{plugins/list-plugins,skills/list-skills,marketplaces}`, `GET /api/directory/server-urls` | `api.anthropic.com` | 200/304 | `claude-cli/2.1.346 (external, claude-vscode, agent-sdk/0.3.346)` |
| `POST /v1/mcp/mcpsrv_...`, `POST /api/artifacts/mcp` | `mcp-proxy.anthropic.com` / `api.anthropic.com` | 200 | `claude-code/2.1.346 (claude-vscode, agent-sdk/0.3.346)` |
| `GET /api/claude_cli/bootstrap`, `GET /api/claude_code_penguin_mode`, `GET /v1/mcp_servers`, `POST /api/eval/...`, `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200 | `claude-code/2.1.346` |
| `HEAD /api/hello`, `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200 | `Bun/1.4.6` |
| `POST /api/v2/logs` (×7) | `http-intake.logs.us5.datadoghq.com` | 202 | `axios/1.15.2` |

- **`billingHeader` prefix in `/v1/messages` (`system[0].text`):**
  - Fresh `"reply ok"` session (`cc_prompt_index=1; cc_turn_index=1;`): `x-anthropic-billing-header: cc_version=2.1.346.329; cc_entrypoint=claude-vscode;`
  - Resumed `"hi opus 5.5 high"` session (`main` + `auxiliary`): `x-anthropic-billing-header: cc_version=2.1.346.501; cc_entrypoint=claude-vscode;`
  - Confirms the 3-hex suffix tracks the conversation's first user message while the stable prefix is `x-anthropic-billing-header: cc_version=2.1.346.329; cc_entrypoint=claude-vscode;`.
- **`authUserAgent`:** `axios/1.15.2` observed live on Datadog intake (`202`). In `anthropic.claude-code-2.1.346-win32-x64/extension.js`, axios is now inlined as `"axios/1.15.2"` rather than `"axios/"+<var>`, so `extension-version.js` checks both forms.
- **Diff vs `config.json`:** `2.1.332` / `0.3.332` / `2.1.332.caf` → `2.1.346` / `0.3.346` / `2.1.346.329`; `authUserAgent` unchanged (`axios/1.15.2`).

---

### Codex (`openai.chatgpt@26.1209.32027`, bundled `codex-cli 0.177.3`)

| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `GET /backend-api/codex/responses` (WebSocket upgrade, `gpt-6.2-sol`) | `chatgpt.com` | 101 | `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1209.32027)` |
| `GET /backend-api/wham/accounts/check`, `GET /backend-api/wham/settings/user`, `GET /backend-api/ps/plugins/suggested/codex`, `POST /backend-api/ps/apps/batch`, `POST /backend-api/codex/analytics-events/events` | `chatgpt.com` | 200 | `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1209.32027)` |
| `GET /backend-api/codex/models?client_version=0.177.3` | `chatgpt.com` | 200 | `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown` (`originator: codex_vscode`, `version: 0.177.3`) |
| `GET /backend-api/ps/plugins/installed` | `chatgpt.com` | 200 | `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown` |
| `POST /backend-api/ps/mcp` | `chatgpt.com` | 200/204 | `codex-mcp-client/0.177.3` |
| `POST /otlp/v1/metrics` | `ab.chatgpt.com` | 202 | `OTel-OTLP-Exporter-Rust/0.31.0` |
| Webview calls (`/wham/usage`, `/settings/user`, `/accounts/check/v4-2023-04-27`) | `chatgpt.com` | 200 | `Mozilla/5.0 ... Code/1.150.0 Chrome/150.0.7871.250 Electron/43.8.13 Safari/537.36` |

- **Note on `/backend-api/codex/responses` headers:** New headers observed on the WebSocket upgrade include `x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content`, `x-codex-exclude: tools,usage.attribution`, and `x-codex-installation-id`.
- **Note on `/backend-api/codex/models`:** Both `26.1209.22210` (`0.177.1`) and `26.1209.32027` (`0.177.3`) omitted `(VS Code; ...)` on `/codex/models` and `/ps/plugins/installed`, while sending `(VS Code; 26.1209.32027)` on `/codex/responses`, `/wham/*`, and analytics.
- **Diff vs `config.json`:** `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1120.50957)` → `codex_vscode/0.177.3 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1209.32027)`.

### Applied & AIDA live verification (2026-12-12)
- Updated `config.json` (`subs.claude`, `subs.codex`), compiled fallbacks (`agent/src/subs/extension-version.js`, `agent/src/providers/claude.js`), tests (`captured-user-agents.test.js`, `extension-version.test.js`, `sub-user-agent.test.js`, `subs-codex-claude.test.js`), and refreshed `.aida/subs/{claude,codex,codex-2,codex-3}.json` via `recordSubUserAgents`.
- **Tests:** 274/274 passing across all 14 UA/subscription/Claude test files.
- **Live checks (status/counts only):**
  - `claude`: `fetchQuota` (`/api/oauth/usage`) succeeded (`fallback: false`, `windows: 2`); `fetchModels` (`/v1/models`) returned `unauthorized: true` (`fallback: true`).
  - `codex-2` & `codex-3`: `fetchModels` (`5` and `13` models, `fallback: false`) and `fetchQuota` (`1` and `2` windows, `fallback: false`) succeeded; `codex` account returned `oauth_failed` on token refresh.

---

## Latest capture: 2026-11-27 — Windows: Claude Code 2.1.332, Codex 0.171.0-alpha.13.2, Antigravity `hub/2.35.1` & `cli/1.5.18`

Re-checked all four `config.json` `subs` clients on this Windows 10 machine (`10.0.19045`, x64) via local-redirect traffic capture. `config.json` itself and `agent/src/subs/` were not modified in this pass; differences against `config.json` are documented below.

### How it was captured
- **Tool:** `node <repo>\proxy\capture.mjs` with mitmproxy in local redirect mode (`--app` scoped; no system proxy setting changed).
- **VS Code restart:** VS Code was initially running older extension processes (`anthropic.claude-code` `2.1.327`, `openai.chatgpt` `26.1111.21308`), even though `2.1.332` and `26.1120.50957` were already installed on disk. `Code.exe` was stopped and relaunched with the capture CA environment variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`) pointing to `.aida/proxy-ca/`, loading `anthropic.claude-code@2.1.332` and `openai.chatgpt@26.1120.50957`.
- **Why `--redact` was dropped for the final runs:** `--redact` pipes `mitmdump`'s stdout through the `capture.mjs start` Node process (`pipeRedacted`), which exits/breaks when the shell command ends and stops `mitmdump`. Running without `--redact` lets `mitmdump` write directly to disk detached.
- **Captures used:**
  1. `capture-20261126-223729`: `--app Code.exe --app claude.exe --app codex.exe --app "Antigravity IDE.exe" --app agy.exe`.
     - Ran `agy.exe` (`capture.mjs run -- C:\Users\user\.gemini\bin\agy.exe -p "reply ok" --output-format text --print-timeout 20s`), sent one prompt in Antigravity IDE, and sent one prompt in Codex (`gpt-6.2-sol`).
     - `api.anthropic.com` was added to `passthrough.txt` mid-run after a dual-stack IPv6/IPv4 Happy Eyeballs socket close (`connection closed early` while `HEAD /api/hello` by `Bun/1.4.6` succeeded 200), preventing decryption of Claude's `/v1/messages` in this capture.
  2. `capture-20261126-223953`: `--app claude.exe --app Code.exe --no-passthrough`.
     - Sent one prompt in Claude Code `2.1.332` (`claude-opus-5-5`). `mitmdump`'s `dumper.py` raised `UnicodeEncodeError: 'charmap' codec can't encode character '\u2192'` when writing the body to `capture.log`, so the request/response bodies and `x-anthropic-billing-header` were inspected directly from `flows.mitm`.
- **Earlier baseline captures in the same session (pre-VS-Code-restart, `2.1.327` & `26.1111.21308`):** `capture-20261126-222941` and `capture-20261126-223302` observed `claude-cli/2.1.327 (external, claude-vscode, agent-sdk/0.3.327)` (with `cc_version=2.1.327.28e`) and `codex_vscode/0.169.0-alpha.11.1 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1111.21308)`.
- **Cleanup & state:** Capture stopped; `mitmproxy` CA verified removed from the Windows user Root store (`certutil -user -verifystore Root mitmproxy` → `NTE_NOT_FOUND`). Capture directories remain under `aida-temp-script/conversation-c-mwy4dtrc-k1ch/` (`capture-20261126-222941`, `capture-20261126-223302`, `capture-20261126-223516`, `capture-20261126-223729`, `capture-20261126-223953`); the unredacted ones (`223729`, `223953`) hold raw credentials/bodies and should be deleted when no longer needed. VS Code should also be restarted normally to drop inherited capture CA environment variables.

---

### Claude Code 2.1.332 (VS Code extension `anthropic.claude-code@2.1.332`)

#### Observed endpoints and `User-Agent`s
| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `POST /v1/messages?beta=true` (`main` + `auxiliary`, ×2) | `api.anthropic.com` | 200 | `claude-cli/2.1.332 (external, claude-vscode, agent-sdk/0.3.332)` |
| `POST /v1/mcp/mcpsrv_...` (×2) | `mcp-proxy.anthropic.com` | 200 | `claude-code/2.1.332 (claude-vscode, agent-sdk/0.3.332)` |
| `POST /api/event_logging/v2/batch` | `api.anthropic.com` | 200 | `claude-code/2.1.332` |
| `HEAD /api/hello` | `api.anthropic.com` | 200 | `Bun/1.4.6` |
| `POST /api/v2/logs` | `http-intake.logs.us5.datadoghq.com` | 202 | `axios/1.15.2` |

#### `POST https://api.anthropic.com/v1/messages?beta=true` headers (`main` turn)
- `Accept: application/json`
- `Content-Type: application/json`
- `Authorization: Bearer <redacted>`
- `User-Agent: claude-cli/2.1.332 (external, claude-vscode, agent-sdk/0.3.332)`
- `anthropic-version: 2023-06-01`
- `anthropic-dangerous-direct-browser-access: true`
- `anthropic-dispatch-id: v2d`
- `x-app: cli`
- `x-claude-1p-request-class: main` (`followup-generation` on the auxiliary follow-up call)
- `x-claude-code-request-class: main` (`auxiliary` on the follow-up call)
- `x-claude-code-prompt-id: <uuid>` (present on `main`; omitted on `auxiliary`)
- `x-claude-code-sandy-plover: []`
- `X-Claude-Code-Session-Id: <uuid>`
- `x-client-request-id: <uuid>`
- `Accept-Encoding: gzip, deflate, br, zstd`
- **Stainless SDK headers:**
  - `X-Stainless-Arch: x64`
  - `X-Stainless-Lang: js`
  - `X-Stainless-OS: Windows`
  - `X-Stainless-Package-Version: 0.128.0`
  - `X-Stainless-Retry-Count: 0`
  - `X-Stainless-Runtime: node`
  - `X-Stainless-Runtime-Version: v26.12.1`
  - `X-Stainless-Timeout: 600`
- **`anthropic-beta` on `main` (20 entries):**
  `claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,context-management-2025-06-27,prompt-caching-scope-2026-01-05,per-turn-control-2026-07-01,mid-conversation-tool-changes-2026-07-01,inline-tools-2026-09-15,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,mid-conversation-system-clear-at-2026-08-21,effort-2025-11-24,dangerous-tool-use-2026-09-03,thinking-binding-controls-2026-08-01,thinking-display-updates-2026-08-18,afk-mode-2026-01-31,extended-cache-ttl-2025-04-11,cache-diagnosis-2026-04-07,message-threads-2026-08-12`
- **`anthropic-beta` on `auxiliary` (`followup-generation`, 21 entries):**
  Drops `afk-mode-2026-01-31`, adds `server-side-fallback-2026-07-01` and `fallback-credit-2026-06-01`.

#### `POST /v1/messages?beta=true` body, billing marker, and cache usage
- **Top-level keys (`main`):** `model`, `messages`, `system`, `tools` (17), `metadata` (`user_id`), `max_tokens` (`128000`), `thinking` (`{"type":"adaptive","display":"updates"}`), `context_management` (`{"edits":[{"type":"clear_thinking_20251015","keep":"all"}]}`), `safeguards` (`dangerous_tool_use` with `classifier_context`), `data_flow`, `output_config` (`{"effort":"max"}`), `thread` (`{"type":"create"}`), `diagnostics`, `stream` (`true`).
  - `auxiliary` swaps `thread` for `fallbacks: "default"`.
- **`billingHeader` prefix in `/v1/messages` (`system[0].text`):**
  - `main`: `x-anthropic-billing-header: cc_version=2.1.332.caf; cc_entrypoint=claude-vscode; cch=cec32; cc_prev_req=req_011ChSLoeCnBQbVoQqea3bC6; cc_prompt_id=4714ada3-6c7c-43fc-a91d-a57ba8432593; cc_turn_origin=human; cc_prompt_index=5; cc_turn_index=5;`
  - `auxiliary`: `x-anthropic-billing-header: cc_version=2.1.332.caf; cc_entrypoint=claude-vscode; cch=49d9a; cc_prev_req=req_011ChSLwS2XMiZM5M91bZWaM;`
  - Prefix for config: `x-anthropic-billing-header: cc_version=2.1.332.caf; cc_entrypoint=claude-vscode;`
- **`system` cache layout (4 blocks, `claude-opus-5-5`):**
  - `system[0]`: billing line, no `cache_control`
  - `system[1]` (94 chars, `"You are Claude Code, Anthropic's official CLI..."`): no `cache_control`
  - `system[2]` (2,699 chars): `{"type":"ephemeral","ttl":"1h","scope":"global"}`
  - `system[3]` (9,365 chars): `{"type":"ephemeral","ttl":"1h"}`
- **SSE `usage`:**
  - `main`: `input_tokens: 4`, `cache_read_input_tokens: 44637`, `cache_creation_input_tokens: 12` (`ephemeral_1h_input_tokens: 12`), `output_tokens: 473` (`thinking_tokens: 319`).
  - `auxiliary`: `input_tokens: 506`, `cache_read_input_tokens: 44649`, `cache_creation_input_tokens: 475` (`ephemeral_1h_input_tokens: 475`), `output_tokens: 212` (`thinking_tokens: 210`).
- **`authUserAgent`:** `axios/1.15.2` observed live on telemetry (`http-intake.logs.us5.datadoghq.com`) and confirmed in `anthropic.claude-code-2.1.332-win32-x64/extension.js` (`"axios/"+...` with `1.15.2`). `/api/oauth/profile` was not triggered because the extension was already signed in.
- **Diff vs `config.json`:** `2.1.330` / `0.3.330` / `2.1.330.047` → `2.1.332` / `0.3.332` / `2.1.332.caf`; `authUserAgent` unchanged (`axios/1.15.2`).

---

### Codex (`openai.chatgpt@26.1120.50957`, bundled `codex-cli 0.171.0-alpha.13.2`)

#### Observed endpoints and headers
| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `GET /backend-api/codex/responses` (WebSocket upgrade, model `gpt-6.2-sol`) | `chatgpt.com` | 101 | `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) vscode/1.143.1 (VS Code; 26.1120.50957)` |
| `GET /backend-api/ps/plugins/tooling-state/turtle` | `chatgpt.com` | 200 | `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) vscode/1.143.1 (VS Code; 26.1120.50957)` |
| `GET /backend-api/ps/plugins/suggested/codex?scope=GLOBAL&includeInstalled=false` | `chatgpt.com` | 200 | `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) vscode/1.143.1 (VS Code; 26.1120.50957)` |
| `POST /backend-api/codex/analytics-events/events` | `chatgpt.com` | 200 | `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) vscode/1.143.1 (VS Code; 26.1120.50957)` |

#### WebSocket `/backend-api/codex/responses` handshake headers
- `Connection: Upgrade`, `Upgrade: websocket`, `Sec-WebSocket-Version: 13`, `sec-websocket-extensions: permessage-deflate; client_max_window_bits`
- `user-agent: codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) vscode/1.143.1 (VS Code; 26.1120.50957)`
- `originator: codex_vscode`
- `version: 0.171.0-alpha.13.2`
- `openai-beta: responses_websockets=2026-02-06`
- `x-codex-beta-features: remote_compaction_v2`
- `x-codex-routing-hint: model=gpt-6.2-sol`
- `x-client-request-id: <uuid>`, `session-id: <uuid>`, `thread-id: <uuid>`, `x-codex-window-id: <uuid>:0`
- `x-codex-turn-metadata`: JSON object containing `installation_id`, `session_id`, `thread_id`, `agent_name`, `turn_id`, `window_id`, `window_number`, `context_window_id`, `request_kind` (`"turn"`), `history_initialization` (`"cold_resume"`), `root_turn_id`, `thread_source` (`"user"`), `turn_trigger` (`"composer"`), `sandbox` (`"windows_elevated"`), `sandbox_mode` (`"workspace-write"`), `auto_review_enabled`, `node_repl_auto_review_required`, `node_repl_disabled`, `turn_started_at_unix_ms`, `analytics_enabled`, `client_type` (`"extension"`), `in_space`, `model` (`"gpt-6.2-sol"`), `reasoning_effort` (`"high"`), `source` (`"codex"`), `workspace_kind` (`"project"`).
- `chatgpt-account-id`, `authorization`, `cookie` (all sent; omitted).
- **101 response headers of note:** `x-codex-websocket-max-message-bytes: 134217728`, `x-models-etag`, `x-oai-request-id`, `x-openai-proxy-wasm: v0.1`.
- **Plugin GET requests** also send `oai-product-sku: codex`, `accept: */*`, `accept-encoding: zstd,gzip`.
- **Diff vs `config.json`:** `config.json` had `unknown (VS Code; 26.1120.50957)`. The `vscode/1.143.1` terminal segment in this capture was a shell-relaunch artifact (`TERM_PROGRAM=vscode`, `TERM_PROGRAM_VERSION=1.143.1` inherited from AIDA's shell when restarting `Code.exe`), analogous to Mac's `Apple_Terminal/455.1`; a normally launched VS Code sends `unknown`, so `config.json` keeps `unknown (VS Code; 26.1120.50957)`.

---

### Antigravity IDE (`Antigravity IDE 1.107.0` / `ideVersion 2.8.0`)

`Antigravity IDE.exe` spawns `C:\Users\user\.gemini\bin\agy.exe --hub --hub-port=... --app_data_dir=antigravity`, which handles all Google API calls.

#### Observed endpoints and `User-Agent`
| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `POST /v1internal:streamGenerateContent?alt=sse` | `daily-cloudcode-pa.googleapis.com` | 200 | `antigravity/hub/2.35.1 (aidev_client; os_type=windows; arch=amd64; cl=1029496841)` |
| `GET /v1internal/cascadeNuxes?page_size=1000` | `daily-cloudcode-pa.googleapis.com` | 200 | `antigravity/hub/2.35.1 (aidev_client; os_type=windows; arch=amd64; cl=1029496841)` |
| `GET /v1alpha:fetchConfig` | `aicode.googleapis.com` | 200 | `antigravity/hub/2.35.1 (aidev_client; os_type=windows; arch=amd64; cl=1029496841)` |

#### Headers & `streamGenerateContent` payload shape
- **Request headers:** `Authorization: Bearer <redacted>`, `Content-Type: application/json`, `Accept-Encoding: gzip`, `User-Agent: antigravity/hub/2.35.1 (aidev_client; os_type=windows; arch=amd64; cl=1029496841)` (no `x-goog-api-client`).
- **Top-level body keys:** `project` (`"aicode-consumers"`), `requestId` (`"agent/<cascade_id>/<unix_ms>/<trajectory_id>/25"`), `model` (`"gemini-4-carbon-high"`), `userAgent` (`"antigravity"`), `requestType` (`"agent"`), `request`.
- **`request` keys:** `contents`, `systemInstruction` (`role: "user"`, 1 part), `tools`, `labels`, `generationConfig` (`{"maxOutputTokens": 262144, "thinkingConfig": {"includeThoughts": true, "thinkingLevel": "HIGH"}}`), `sessionId`.
- **Observed `request.labels`:** `cascade_id`, `root_cascade_id`, `trajectory_id`, `request_id` (`"<trajectory_id>-10"`), `last_step_index` (`"24"`), `last_execution_id` (`<uuid>`), `model_enum` (`"MODEL_PLACEHOLDER_M427"`), `used_claude` (`"false"`), `used_claude_conservative` (`"false"`), `used_non_gemini_model` (`"false"`).
- **Diff vs `config.json`:** `config.json` had `antigravity/hub/2.35.2 ... cl=1030252320`; the installed IDE's hub process on this machine sent `2.35.1` (`cl=1029496841`).

---

### Antigravity CLI (`C:\Users\user\.gemini\bin\agy.exe` `1.5.18`)

#### Observed endpoints and `User-Agent`
| Request | Host | Status | `User-Agent` |
| --- | --- | ---: | --- |
| `POST /v1internal:loadCodeAssist` (`{"metadata":{"ideType":"ANTIGRAVITY"}}`) | `daily-cloudcode-pa.googleapis.com` | 200 | `antigravity/cli/1.5.18 (aidev_client; os_type=windows; arch=amd64; cl=1030252320; auth_method=consumer)` |
| `POST /v1internal:fetchAdminControls` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:fetchUserInfo` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:retrieveUserQuotaSummary` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:fetchAvailableModels` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:listExperiments` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:writeTrajectoryAcls` (`{"trajectoryId":"<uuid>"}`) | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `POST /v1internal:streamGenerateContent?alt=sse` | `daily-cloudcode-pa.googleapis.com` | 200 | same |
| `GET /v1alpha:fetchConfig` | `aicode.googleapis.com` | 200 | same |
| `GET /v1alpha:fetchLicenses` | `aicode.googleapis.com` | 200 | same |

#### Headers & `streamGenerateContent` payload shape
- **Request headers:** `Authorization: Bearer <redacted>`, `Content-Type: application/json`, `Accept-Encoding: gzip`, `User-Agent: antigravity/cli/1.5.18 (aidev_client; os_type=windows; arch=amd64; cl=1030252320; auth_method=consumer)` (no `x-goog-api-client`).
- **Top-level body keys:** `project` (`"aicode-consumers"`), `requestId` (`"agent/<cascade_id>/<unix_ms>/<trajectory_id>/1"`), `model` (`"gemini-4-neon-high"`), `userAgent` (`"antigravity"`), `requestType` (`"agent"`), `request`.
- **`request` keys:** `contents`, `systemInstruction` (`role: "user"`, 1 part), `tools`, `labels`, `generationConfig` (`{"maxOutputTokens": 262144, "thinkingConfig": {"includeThoughts": true, "thinkingLevel": "HIGH"}}`), `sessionId`.
- **Observed `request.labels` (turn 1):** `cascade_id`, `root_cascade_id`, `trajectory_id`, `request_id` (`"<trajectory_id>-0"`), `last_step_index` (`"0"`), `model_enum` (`"MODEL_PLACEHOLDER_M532"`), `trajectory_source` (`"CORTEX_TRAJECTORY_SOURCE_CLI"`), `used_claude` (`"false"`), `used_claude_conservative` (`"false"`), `used_non_gemini_model` (`"false"`).
- **Diff vs `config.json`:** `1.5.8` → `1.5.18`, and the string now includes `cl=1030252320;` before `auth_method=consumer` (matching `cl=1030252320` in `config.json`'s `antigravity` entry).

## Latest capture: 2026-11-26 — macOS: Claude Code 2.1.330, Codex 0.171.0-alpha.13.2, Antigravity `hub/2.35.2`

The first captures on a Mac (Darwin x86_64, macOS 15.7.9, VS Code 1.148.0), run under the plan below. The versions were then applied to `config.json`, the compiled floors and the tests (D494; see *What was applied* at the end). The stored records were not touched: Refresh writes them.

### How it was captured
- **Tool:** `proxy/capture.mjs` with mitmproxy 11.0.2 on Python 3.10.9 (`.aida/proxy-venv`). This Mac's default `python3` is 3.7.9, which can only install mitmproxy 5.3.0, so the venv was rebuilt with `python3.10`.
- **CA on macOS:** `capture.mjs` gained a darwin branch. It trusts the CA in the login keychain, user domain (`security add-trusted-cert -r trustRoot -k login.keychain-db`), and removes it by SHA-1 with its trust setting (`security delete-certificate -Z <sha1> -t`). macOS asks for the account password at both steps.
- **Redirector:** local mode needs the "Mitmproxy Redirector" network extension. It sat in `[activated waiting for user]` and intercepted nothing until it was switched on in *System Settings → General → Login Items & Extensions*.
- **Captures,** all `--redact`, so no `flows.mitm`:
  1. `capture-20261126-113301`: `--app claude --app codex --app "Code Helper (Plugin)"`, Anthropic and OpenAI hosts. One "hi" in Claude Code.
  2. `capture-20261126-113902`: `--app codex --app "Code Helper (Plugin)" --app agy --app "Antigravity IDE Helper (Plugin)"`, `chatgpt|openai|cloudcode-pa` hosts. VS Code and the Antigravity IDE were quit, `agy` and `codex` killed, and both apps relaunched with `capture.mjs run --detach`. One "hi" in Codex and one in an Antigravity chat. It was stopped automatically 15 s after both had been seen.
- **Who trusted the keychain CA:** the running `claude` did. The running `codex` and the IDE's `agy` server did not: `chatgpt.com`, `chat.openai.com` and `daily-cloudcode-pa.googleapis.com` were passed through until those two were restarted with `SSL_CERT_FILE` and `NODE_EXTRA_CA_CERTS` from `capture.mjs run`.
- **Cleanup:** each capture stopped, 0 mitmproxy certificates left in the login keychain, no `mitmdump` left. `stop` does not end the capture's watchdog process; those were killed by hand. Both apps were then quit and reopened normally.
- **Files kept**, in `aida-temp-script/conversation-c-mwxdmawj-iflk/`: `capture-20261126-113301/capture.log` (Claude) and `capture-20261126-113902/capture.log` (Codex and Antigravity). Credential headers are masked, but the bodies hold the prompts and replies. Do not commit them.

### Claude Code 2.1.330 (`claude` program, `api.anthropic.com`)
| Request | `User-Agent` |
| --- | --- |
| `POST /v1/messages` (×2, both 200) | `claude-cli/2.1.330 (external, claude-vscode, agent-sdk/0.3.330)` |
| `POST /api/event_logging/v2/batch` | `claude-code/2.1.330` |

- **Billing line:** the first text block of `system` on both `/v1/messages` requests: `x-anthropic-billing-header: cc_version=2.1.330.047; cc_entrypoint=claude-vscode;`. The suffix changed from `.81d` (2.1.323) to `.047`, so it does not follow from the version.
  - **The rest of the line is per request:** `cch=…; cc_prev_req=…; cc_prompt_id=…; cc_turn_origin=…; cc_prompt_index=…; cc_turn_index=…;`. The values were not read. The first four were seen on 2026-09-24, and `cc_prompt_index` and `cc_turn_index` are new. Like the others, they name one request, so only the prefix up to `cc_entrypoint` belongs in the config.
- **The extension auto-updated to 2.1.332 within the hour.** The deriver reads the installed version, so a machine with the extension says `2.1.332`. The config and the compiled floor hold the captured `2.1.330`.
- **No platform in the header,** so the Mac string is the Windows string.
- **The SDK version follows the extension:** `0.3.330`.
- **`anthropic-beta`,** 20 entries: `claude-code-20250219, oauth-2025-04-20, interleaved-thinking-2025-05-14, context-management-2025-06-27, prompt-caching-scope-2026-01-05, per-turn-control-2026-07-01, mid-conversation-tool-changes-2026-07-01, inline-tools-2026-09-15, advisor-tool-2026-03-01, thinking-token-count-2026-05-13, advanced-tool-use-2025-11-20, mid-conversation-system-clear-at-2026-08-21, effort-2025-11-24, dangerous-tool-use-2026-09-03, thinking-binding-controls-2026-08-01, thinking-display-updates-2026-08-18, afk-mode-2026-01-31, extended-cache-ttl-2025-04-11, cache-diagnosis-2026-04-07, message-threads-2026-08-12`. Also `anthropic-version: 2023-06-01` and `x-app: cli`.
- **Cache:** `ttl: "1h"` on the breakpoints. The second call read 36,442 tokens and wrote 1,947 (`ephemeral_1h_input_tokens`). Model `claude-opus-5-5`.
- **Not seen:** `/api/oauth/profile`, `/api/oauth/usage` and `bootstrap`. The session was already signed in. `authUserAgent` (`axios/1.15.2`) is not reconfirmed.

### Codex: extension 26.1120.50957, bundled `codex` 0.171.0-alpha.13.2 (`chatgpt.com`)
| Request | `User-Agent` |
| --- | --- |
| `GET /backend-api/codex/models?client_version=0.171.0` | `codex_vscode/0.171.0-alpha.13.2 (Mac OS 15.7.9; x86_64) unknown (VS Code; 26.1120.50957)` (1 of 2) |
| `GET /backend-api/codex/responses` (the turn; model `gpt-6-luna`) | `codex_vscode/0.171.0-alpha.13.2 (Mac OS 15.7.9; x86_64) Apple_Terminal/455.1 (VS Code; 26.1120.50957)` |
| `codex/models` (other), `analytics-events`, `wham/accounts/check` | the same `Apple_Terminal/455.1` form |
| `ps/plugins/installed` | the same, without ` (VS Code; …)` |
| `ps/mcp` | `codex-mcp-client/0.171.0-alpha.13.2` |
| `wham/usage`, `wham/accounts/check`, `accounts/check` (the webview) | VS Code's Electron browser string, `… Code/1.148.0 Chrome/150.0.7871.250 Electron/43.8.10 …` |

- **The OS segment on Mac is `Mac OS 15.7.9; x86_64`,** where Windows sends `Windows 10.0.19045; x86_64`.
- **AIDA's deriver got the Mac number wrong.** It used `os.release()`, the Darwin kernel's `24.6.0`, where the client sends the macOS version `15.7.9` (read from `SystemVersion.plist`). It was fixed with the header update (D494).
- **`Apple_Terminal/455.1` is an artifact of this capture.** It is the terminal segment, filled from the environment because VS Code was relaunched from a shell. The one request from before the relaunch, and every Windows capture, has `unknown` there. A normally opened VS Code sends `unknown`; that is the value to use.
- **`originator: codex_vscode`** on 29 requests. `version: 0.171.0-alpha.13.2` on 3.
- **`/codex/responses` was a `GET`** again, as on 2026-09-11 and 2026-09-24, so probably a WebSocket.
- **Compared with `config.json`:** `0.169.0-alpha.11.1` → `0.171.0-alpha.13.2`, `26.1111.21308` → `26.1120.50957`, and the platform segment as above.

### Antigravity IDE 2.8.0 (`agy` server and plugin host, `daily-cloudcode-pa.googleapis.com`)
Every call carried one header:

`antigravity/hub/2.35.2 (aidev_client; os_type=darwin; arch=amd64; cl=1030252320)`

This covered `streamGenerateContent` (×2), `loadCodeAssist` (×3), `fetchUserInfo` (×2), `fetchAvailableModels`, `listExperiments`, `retrieveUserQuotaSummary` and `cascadeNuxes`.
- **Still `hub`,** and the IDE's own version (`ideVersion` 2.8.0) is again not the number sent.
- **`hub` and `cl` both moved:** `2.31.2` → `2.35.2` and `1020628950` → `1030252320`. Neither is in a file read so far, so this still comes only from the wire.
- **`os_type=darwin`, `arch=amd64`** on this Intel Mac. Whether Apple silicon sends `arm64` is unknown.
- **No `host_path`** on any call this time, `cascadeNuxes` included. On 2026-11-14 that call carried `host_path=vscode/0.0.1`.
- **No `x-goog-api-client`,** as on 2026-11-14.
- **Model-list body:** `"project": "aicode-consumers"`, as AIDA sends since D406.

### Not captured
- **`agy` CLI 1.5.18** (`antigravity-cli`). The one `agy -p` turn ran before the redirector was enabled, and the next one was passed through. Its header, `cli/1.5.18`, and its `cl=` are still unknown.

### Against `config.json` before the update
| Sub | `config.json` before | Captured on this Mac |
| --- | --- | --- |
| `claude.userAgent` | `claude-cli/2.1.323 (external, claude-vscode, agent-sdk/0.3.323)` | `claude-cli/2.1.330 (external, claude-vscode, agent-sdk/0.3.330)` |
| `claude.billingHeader` | `… cc_version=2.1.323.81d; cc_entrypoint=claude-vscode;` | `… cc_version=2.1.330.047; cc_entrypoint=claude-vscode;` |
| `codex.userAgent` | `codex_vscode/0.169.0-alpha.11.1 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1111.21308)` | `codex_vscode/0.171.0-alpha.13.2 (Mac OS 15.7.9; x86_64) unknown (VS Code; 26.1120.50957)` |
| `antigravity.userAgent` | `antigravity/hub/2.31.2 (aidev_client; os_type=windows; arch=amd64; cl=1020628950)` | `antigravity/hub/2.35.2 (aidev_client; os_type=darwin; arch=amd64; cl=1030252320)` |
| `antigravity-cli.userAgent` | `antigravity/cli/1.5.8 (…; os_type=windows; …)` | not captured |

`config.json` is shared with Windows machines. Pasting the Mac strings there would make a Windows machine claim `darwin` and `Mac OS` (D183). The versions (`2.1.330`, `.047`, `0.171.0-alpha.13.2`, `26.1120.50957`, `hub/2.35.2`, `cl=1030252320`) are platform-free. The platform words belong to the derivers.

### What was applied (D494)
- **`config.json`,** with the captured versions and the platform words it already had (Windows), as the tests require (`configUserAgent('antigravity')` equals the `win32` derivation):
  - `claude.userAgent`: `claude-cli/2.1.330 (external, claude-vscode, agent-sdk/0.3.330)`
  - `claude.billingHeader`: `x-anthropic-billing-header: cc_version=2.1.330.047; cc_entrypoint=claude-vscode;`
  - `codex.userAgent`: `codex_vscode/0.171.0-alpha.13.2 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1120.50957)`
  - `antigravity.userAgent`: `antigravity/hub/2.35.2 (aidev_client; os_type=windows; arch=amd64; cl=1030252320)`
  - `antigravity-cli` and `claude.authUserAgent`: unchanged, as neither was captured.
- **Compiled floors:**
  - `HUB_VERSION` `2.35.2` and `HUB_BUILD` `1030252320` (`antigravity/constants.js`).
  - `FALLBACK` Claude `2.1.330` and Codex `0.171.0-alpha.13.2`, and the Claude fallback header (`extension-version.js`).
  - `CLAUDE_BILLING_HEADER` `.047` (`providers/claude.js`).
- **The Codex deriver on a Mac** now reads the macOS version from `/System/Library/CoreServices/SystemVersion.plist` (`osVersion`), so this Mac derives `(Mac OS 15.7.9; x86_64)`, as captured. Windows and Linux keep `os.release()`.
- **What a machine sends:** the stored record if it has one; otherwise `config.json`; Refresh re-derives the record with this machine's platform. On this Mac the IDE derives `os_type=darwin; arch=amd64`, and Codex derives `Mac OS 15.7.9`.
- **Still to do** (plan step 5): restart the agent, press Refresh on each sub, and make one live call each. Then capture `agy` 1.5.18 for `antigravity-cli`.

---

## Plan: refresh the headers from the installed clients — 2026-11-26 (steps 1–4 and 6 done for Claude, Codex and the IDE; step 5 and the `agy` CLI open)

Goal: make the `User-Agent` AIDA sends match the Claude Code and Codex VS Code extensions and the Antigravity IDE and `agy`, as installed now. This part is a plan only. Nothing below has been run or changed, and the "Installed now" numbers are read from this Mac's files, not from the wire.

### Where it stands

`config.subs` (the fallback in `user-agent.js`'s order: stored record, then config, then installed client, then compiled floor) against what is installed on this Mac (Darwin x86_64, macOS 15.7.9, VS Code 1.148.0):

| Sub | `config.json` now | Installed now | Gap |
| --- | --- | --- | --- |
| `claude` | `claude-cli/2.1.323 (external, claude-vscode, agent-sdk/0.3.323)`, billing `cc_version=2.1.323.81d` | extension `anthropic.claude-code` 2.1.330 | 7 patch versions behind; SDK version assumed to track the extension (`0.3.330`), not read yet |
| `codex` | `codex_vscode/0.169.0-alpha.11.1 (Windows 10.0.19045; x86_64) unknown (VS Code; 26.1111.21308)` | extension `openai.chatgpt` 26.1120.50957, bundled `codex` 0.171.0-alpha.13.2 | client, extension and OS segments all differ |
| `antigravity` (IDE) | `antigravity/hub/2.31.2 (aidev_client; os_type=windows; arch=amd64; cl=1020628950)` | `Antigravity IDE.app` `ideVersion` 2.8.0 | the `hub` name and `2.31.2` came from the wire (2026-11-14); `2.8.0` is not the number sent |
| `antigravity-cli` | `antigravity/cli/1.5.8 (…; os_type=windows; arch=amd64; auth_method=consumer)` | `~/.gemini/bin/agy` 1.5.18 | version behind; `cl=` unknown for 1.5.18, so none is sent |

Two things in the config are Windows-only: `os_type=windows` and `Windows 10.0.19045`. They were captured on Windows, and the doc says Mac and Linux formats are unverified.

### Rules that shape the plan

- **A header is only trusted from the wire.** The IDE's own version (`2.8.0`) is not what it sends (`hub/2.31.2`), and `agy`'s `cl=` build is in no file we can read. So a version read from disk is a guess until a capture agrees.
- **A stored record outranks `config.json`.** Editing config alone changes nothing for an account that already has `.aida/subs/<id>.json`. Sign-in or Refresh re-derives the record from the installed client. A running agent needs a restart to load source changes.
- **Capture first, change second.** `CAPTURE` is `node <repo>/proxy/capture.mjs`. Always `--redact`, scoped to the app and to the vendor host, then `stop`, and confirm the CA is out of the trust store.

### Steps

1. **Baseline (read-only, no capture).**
   - Record the installed versions above, and how each is read: `package.json` for the two extensions, `codex-package.json` for the bundled Codex, `agy.version.json` / `agy --version`, `product.json` for the IDE.
   - Read `agent/src/subs/extension-version.js` and `agent/test/captured-user-agents.test.js` to see which of them are derived and which are pinned by a test.
2. **Capture each client on this Mac.** One capture per client, so each log answers one question.
   - Claude Code: `CAPTURE start --app Code.exe`-style process name for the Mac's VS Code helpers, `--hosts "anthropic\.com" --redact --for 10m`. Send one message. Read only the `User-Agent` of `POST /v1/messages`, `GET /api/oauth/usage`, `/api/claude_cli/bootstrap`, plus the `system[0]` billing line.
   - Codex: same shape with `--hosts "chatgpt\.com"`. Read the `User-Agent` of `/backend-api/codex/models`. Open question: whether the OS segment on Mac reads `Mac OS 15.7.9; x86_64` or something else — this is exactly what the capture is for.
   - Antigravity IDE: `--hosts 'cloudcode-pa\.googleapis\.com'`, quit nothing, open a chat. Read `fetchAvailableModels`, `loadCodeAssist` and `streamGenerateContent` headers: client name, version, `cl=`, `os_type`, `arch`, and whether `host_path` or `x-goog-api-client` is back.
   - `agy` CLI 1.5.18: `agy -p "Reply with the single word: ok"` under the same capture. Read the version, `cl=` and `auth_method`.
   - Process names on macOS differ from the Windows `.exe` names used in earlier captures; list them with `ps` before the first `start`, and say if `--app` cannot be matched.
3. **Compare** each captured header with the config value and the derived value. Make a table like the 2026-11-14 one. Note any client whose header does not follow the installed version (the IDE case).
4. **Apply, only what the wire showed.**
   - `config.json` `subs.*.userAgent` (and `claude.billingHeader`, `claude.authUserAgent`) get the captured strings. Keep `os_type`, `arch` and the OS segment as captured on the Mac, and say so, since the config used by a Windows machine would then claim the wrong platform. If one config must serve both, leave the platform words to the derivers and set only the version parts.
   - If a deriver is wrong on Mac (platform word, VS Code version, `cl=` table in `antigravity/cli.js` / `constants.js`), change that code and add the captured string to `captured-user-agents.test.js`.
   - Do not touch `.aida/subs/*.json` by hand; use Refresh.
5. **Verify.**
   - Run `captured-user-agents.test.js` and `sub-user-agent.test.js`.
   - Restart the agent, press Refresh on each of the four subs, and read the stored record for the new string.
   - Live check, one cheap call each, printing only status and counts: Claude `POST /v1/messages`, Codex `/models`, Antigravity IDE and CLI `fetchAvailableModels`. A 403 here is the header, not the token (D183).
6. **Document.** Add a dated "Latest capture" section above this one with the real captured strings, the platform each came from, what the live calls returned, and where capture files were deleted.

### Risks and open points

- **No `claude`, `codex` or `agy` on PATH here.** The extensions' bundled binaries and `~/.gemini/bin/agy` are the only copies, so versions are read from files, not from `--version`, except `agy`.
- **The Antigravity header is the one most likely to move without a visible version change**, as on 2026-11-14 (`ide` → `hub`). Compare names first and numbers second.
- **A model list can change with the header.** On 2026-11-14 the client name decided whether Gemini 4 appeared. After step 4, compare the model count for each Antigravity sub with what it listed before.
- **Mac evidence is new.** Every captured string in this document is from Windows. Until step 2 is done, nothing about the Mac's `os_type`, `arch` or OS segment is known.
- **Credentials.** Captures are `--redact`, so no `flows.mitm`. Quote one header at a time, never a file.

---

## Latest capture: 2026-11-14 — Antigravity IDE 2.6.0 says it is `hub`

Two redacted captures on Windows (`proxy/capture.mjs start --app agy.exe --app "Antigravity IDE.exe" --hosts 'cloudcode-pa\.googleapis\.com' --redact`):
- **Credentials:** masked, and no raw flow file was written.
- **Read:** only headers, request bodies without prompts, and the model list.
- **Cleanup:** both were stopped afterwards, the CA confirmed out of the user trust store (0 left), and their folders deleted.

### The install

- **IDE 2.6.0:** `product.json` has `ideVersion: "2.6.0"`, while `package.json` and `product.json` `version` hold VS Code's `1.107.0`.
- **Its own agent backend:** the IDE carries an extension, `extensions/agy` (`google-antigravity` 0.0.1), that starts `~/.gemini/bin/agy.exe` (1.5.8 here) as a local server.
  - That binary is installed by the IDE, apart from a standalone CLI install (`%LOCALAPPDATA%\agy\bin\agy.exe`).
  - It outlives the IDE: quitting and reopening the IDE left the old server running with its fetched model list, and the first capture saw no model-list request for that reason.
- **Nothing to read the header from:** the IDE's install contains neither `2.31.2` nor `1020628950`.

### Requests captured

All to `daily-cloudcode-pa.googleapis.com`, and **no `x-goog-api-client` on any of them** (it was `gl-go/1.28` before).

| Call | `User-Agent` |
| --- | --- |
| `fetchAvailableModels`, `streamGenerateContent`, `writeTrajectoryAcls`, `fetchUserInfo`, `listExperiments`, 3 of 4 `loadCodeAssist` | `antigravity/hub/2.31.2 (aidev_client; os_type=windows; arch=amd64; cl=1020628950)` |
| `agentPlugins`, `cascadeNuxes`, `retrieveUserQuotaSummary`, 1 of 4 `loadCodeAssist` | the same, with `; host_path=vscode/0.0.1` before the `)` |

Which process sent which call isn't in the log. The `host_path` calls look like the editor's own panels.

### The model list

- **Request body:** `fetchAvailableModels` was sent `{"project": "aicode-consumers"}`. AIDA sent `{}`.
- **What the response holds:**
  - **33 models.**
  - **"Recommended" order:** `gemini-4-argon-{medium,high,low}`, `gemini-4-hydrogen-{high,xhigh,medium,low}`, `gemini-pro-orchestrator-g1-pro` ("Orchestrator (Argon)"), `gemini-3.8-flash-{high,medium,low}`, `claude-opus-5-5-{low,medium,high}`, `claude-sonnet-5-5-{low,medium,high}`, `gpt-oss-120b-medium`, `gemini-4-carbon-disabled` (marked disabled).
  - **Also listed:** `gemini-flash-worker-agy`, new since the last list AIDA had kept.
  - **Default:** `defaultAgentModelId` is `gemini-4-argon-medium`.
- **Top-level keys:** `models`, `defaultAgentModelId`, `agentModelSorts`, `commandModelIds`, `tabModelIds`, `imageGenerationModelIds`, `mqueryModelIds`, `webSearchModelIds`, `commitMessageModelIds`, `audioTranscriptionModelIds`, `experimentIds`, `tieredModelIds`, `sharedModelExperiments`.

### What decides the list

`fetchAvailableModels` was asked live with each header, from two accounts:

| `User-Agent` | Account A | Account B |
| --- | --- | --- |
| `antigravity/ide/2.6.0 (…)`, with or without `x-goog-api-client` | 23, no Gemini 4 | 19, no Gemini 4 |
| `antigravity/ide/3.0.0 (…)` | 23, no Gemini 4 | — |
| `antigravity/cli/1.5.8 (…; auth_method=consumer)` | 31, Gemini 4 Argon and Hydrogen | 22, Gemini 4 only as `-disabled` |
| `antigravity/hub/2.31.2 (…; cl=1020628950)`, with or without `host_path` | 33, as the IDE's list above | 22, Gemini 4 only as `-disabled` |

So the client name decides, not the version, and Account B's `-disabled` entries are the account's, not the header's.

### What AIDA sends now (D406)

The IDE subscription:
- **Header:** sends `antigravity/hub/2.31.2 (aidev_client; os_type=…; arch=…; cl=1020628950)` on every call, without `host_path`.
- **`x-goog-api-client`:** not sent.
- **Model-list body:** `{"project": "aicode-consumers"}`, for the model list and the image call's model lookup.

The CLI subscription is unchanged and still reads the standalone `agy`.

## `cascade_id` and `trajectory_id` — 2026-10-28 (local files, no capture)

This is read from three sources:
- the conversation databases the IDE and CLI keep on disk;
- enum names decoded from `agy.exe` 1.4.7;
- four live `agy` turns run on 2026-10-28 (see *Tested 2026-10-28* below).

After the user approved it, three more turns were captured on the wire (see *Captured 2026-10-28* below). Items still marked **To prove** need wire evidence from another PC (see *Research to run on another PC* below).

### Where the ids live
- Each conversation is a SQLite file: `~/.gemini/antigravity-ide/conversations/<cascade_id>.db` for the IDE and `~/.gemini/antigravity-cli/conversations/<cascade_id>.db` for the CLI. Its `brain/<cascade_id>/` folder has the same name.
- The table `trajectory_meta (trajectory_id, cascade_id, trajectory_type, source)` maps the trajectory to its cascade.
- The table `steps (idx, step_type, status, has_subtrajectory, …)` holds the trajectory's steps in order.
- `gen_metadata` has **one row per generation request**, and each row holds the `labels` that request sent. This is the client's own log of them.
- `executor_metadata` has one row per turn (an "execution").
- Other tables: `parent_references`, empty in every file; `trajectory_metadata_blob`, `battle_mode_infos`.

### What the databases show
Every file on this PC was read: 9 IDE conversations and 3 CLI conversations. Only ids and integers were read.

| | IDE (9 files) | CLI (3 files) |
| --- | --- | --- |
| `cascade_id` equals the file name | 9 of 9 | 3 of 3 |
| `trajectory_meta` rows per file | 1 | 1 |
| `trajectory_type` | 4 = `CORTEX_TRAJECTORY_TYPE_CASCADE` | 4 = `CASCADE` |
| `source` | 1 = `CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT` | 17 = `CORTEX_TRAJECTORY_SOURCE_CLI` |
| UUID version of both ids | 4 | 4 |

**The databases match the wire.** Both ids of each conversation captured on 2026-10-07 are the same pair in the database:

| Chat | File (`cascade_id`) | `trajectory_meta.trajectory_id` | Captured `labels.trajectory_id` |
| --- | --- | --- | --- |
| A | `280947c9-d590-4740-b020-17cb34be73ab` | `c0646383-fa7c-408e-b79e-e923988d2da3` | same |
| B | `a8a002c4-4e39-46d7-8083-4082876b7cee` | `7a490d37-3e89-42fe-9a10-d18f5dcd1c4e` | same |

So, as far as these files show:
- **A cascade is one conversation, and its id names the file.** The IDE called it the conversation id (2026-10-07). The CLI sends it as `labels.cascade_id` and `labels.root_cascade_id`, and as `requestId`'s second segment.
- **A trajectory is the cascade's step log, with one trajectory per cascade.** That holds even for the longest file (528 steps, three checkpoints, see below).
- **The two ids are separate UUIDv4s.** The trajectory id is not derived from the cascade id in any visible way. Whether either is random (`uuid.New`) or made from something is **to prove**: two installs are needed to tell.

### What the step number in `requestId` is
In `agent/<cascade_id>/<ms>/<trajectory_id>/<step>`, `step` is **the index the planner response this request produces will take in `steps`**. `labels.last_step_index` is the index of the step just before it.

**Samples.** For a captured sample, see *Captured 2026-10-28* below. The two here are rebuilt from the real ids in this PC's databases, because the earlier capture files were deleted. The `<ms>` value is the `.db` file's modification time, so it is close to the request time but not the sent value.

The CLI's first turn, conversation `8a0ab73d…` from the second 2026-10-27 capture (steps `0:USER 1:PLAN`):
```json
"requestId": "agent/8a0ab73d-1019-44ea-a01e-9c102946bff2/1793047535277/053cd4f0-000b-47f0-b3ca-54050c9f803c/1",
"labels": {
  "trajectory_id": "053cd4f0-000b-47f0-b3ca-54050c9f803c",
  "cascade_id": "8a0ab73d-1019-44ea-a01e-9c102946bff2",
  "root_cascade_id": "8a0ab73d-1019-44ea-a01e-9c102946bff2",
  "request_id": "053cd4f0-000b-47f0-b3ca-54050c9f803c-0",
  "last_step_index": "0"
}
```
`model_enum` and the `used_*` labels are left out of this sample.

The IDE, Chat A's last captured turn (steps `92:USER 93:PLAN`; captured step 93):
```json
"requestId": "agent/280947c9-d590-4740-b020-17cb34be73ab/1791399974067/c0646383-fa7c-408e-b79e-e923988d2da3/93",
"labels": { "trajectory_id": "c0646383-fa7c-408e-b79e-e923988d2da3", "last_step_index": "92" }
```
IDE 2.5.5 also sent `last_execution_id`, `model_enum` and the `used_*` labels, which are left out here.

The next request inside an IDE tool round, for the same conversation: after `93:PLAN` calls a tool, the steps are `94:RUN_COMMAND 95:EPHEMERAL 96:PLAN`, so the request carries `…/c0646383-…/96` and `last_step_index: "95"`. The `last_step_index` is confirmed by Chat B's `gen_metadata` (13, 16, 19, … in a tool run). The `requestId` step segment still needs a capture. In the CLI there is no ephemeral step, so the same round is `…/95` (see *Tested 2026-10-28*).

These step types were decoded from the `CORTEX_STEP_TYPE` enum in `agy.exe`:

| # | Name | # | Name |
| ---: | --- | ---: | --- |
| 14 | `USER_INPUT` | 21 | `RUN_COMMAND` |
| 15 | `PLANNER_RESPONSE` | 5 | `CODE_ACTION` |
| 90 | `EPHEMERAL_MESSAGE` | 8 | `VIEW_FILE` |
| 101 | `SYSTEM_MESSAGE` | 9 | `LIST_DIRECTORY` |
| 17 | `ERROR_MESSAGE` | 23 | `CHECKPOINT` |
| 98 | `CONVERSATION_HISTORY` | 99 | `KNOWLEDGE_ARTIFACTS` |

The evidence:
- **Chat A**, indices 82–93: `USER PLAN USER PLAN …`, with every `PLANNER_RESPONSE` on an odd index. The steps captured on the wire were 83, 85, …, 93: exactly those planner responses.
- **Chat B**, indices 81–93: `USER SYSTEM PLAN USER PLAN …`. The captured steps 83–93 are again the planner responses. At step 83 the step before is `SYSTEM_MESSAGE` (82), not the user input, so `last_step_index` is "the previous step", whatever its type.
- **The CLI's first turn** is `0:USER 1:PLAN`. Its wire carried step `1` and `last_step_index: "0"`.
- **Tool rounds use up indices.** That is why both chats stood at 83 although their histories differ. Chat A got there through many `USER`/`ERROR_MESSAGE` pairs and plain turns. Chat B got there through tool rounds like `4:PLAN 5:RUN 6:CHECKPOINT 7:EPHEMERAL 8:PLAN 9:USER 10:EPHEMERAL 11:PLAN 12:RUN 13:EPHEMERAL 14:PLAN`. **Errors use up indices too.**
- **So in the IDE a tool round's next request carries step +3**: the tool step, an `EPHEMERAL_MESSAGE`, then the planner response. Add 1 if a checkpoint lands between them.
  - Chat B's `gen_metadata` confirms it: `last_step_index` 3, 7 (+4, with checkpoint 6), then 10, 13, 16, 19, 22, 25, …
  - **The CLI is +2:** it writes no ephemeral step (see *Tested 2026-10-28*).

### Tested 2026-10-28: live `agy` turns and the client's own request log
Four `agy -p` runs on `gemini-3.8-flash-high` in an empty scratch folder. The first started conversation `f805f6c7-2780-400e-becb-feb8e5403c05`, and the other three resumed it with `--conversation`:
1. reply "one";
2. reply "two";
3. list the folder. The tool needed the `command` permission, which print mode refuses, so it stopped at the tool step;
4. read `alpha.txt`, which ran the tool and answered.

The conversation's steps: `0:USER 1:PLAN | 2:USER 3:SYS 4:PLAN | 5:USER 6:SYS 7:PLAN 8:GENERIC(refused) | 9:USER 10:SYS 11:PLAN 12:GENERIC 13:PLAN`. Its `gen_metadata` (labels per request; `<T>` is trajectory `b669f52c-e79b-4d06-b538-f440c63e91f5`, `<C>` is the cascade):

| Request | Turn | `last_step_index` | Step (= its `PLAN`) | `request_id` | `last_execution_id` |
| ---: | ---: | ---: | ---: | --- | --- |
| 0 | 1 | 0 | 1 | `<T>-0` | none |
| 1 | 2 | 3 | 4 | `<T>-1` | turn 1's execution |
| 2 | 3 | 6 | 7 | `<T>-2` | turn 2's |
| 3 | 4 | 10 | 11 | `<T>-3` | turn 3's |
| 4 | 4 (after the tool) | 12 | 13 | `<T>-4` | turn 3's |

`cascade_id` and `root_cascade_id` are `<C>` on every request, and `trajectory_id` is `<T>` on every request.

What this proves, from the client's own record:
- **The ids hold for the whole conversation.** One cascade and one trajectory for all four runs, even though each run was a new `agy` process resuming the conversation.
- **`request_id` is `<trajectory_id>-<n>`, where `n` counts the generation requests in the trajectory** (0, 1, 2, …). It is not a retry count.
- **`last_step_index` is the index of the step before the planner response this request produces.** That makes `requestId`'s step `last_step_index + 1`.
- **A CLI tool round is +2:** `PLAN → tool step → PLAN`, with no `EPHEMERAL_MESSAGE`. A refused tool still uses up its index (step 8).
- **A resumed CLI turn writes a `SYSTEM_MESSAGE`** between the user input and the reply (steps 3, 6, 10), which uses up an index.
- **`last_execution_id` is the previous turn's execution id, not a new one per request.**
  - Each `executor_metadata` row and every step of a turn carry that turn's execution UUID.
  - Request 1 sends turn 1's id, and both requests of turn 4 send turn 3's id.
  - The first turn has no previous execution, so it sends none. That is why the 2026-10-27 single-turn captures showed no such label.
  - The IDE's files agree: in Chat A, both requests of the tool round at 60 → 62 share one id, and so do all five requests of Chat B's second turn.

**The bridge to the wire.** The labels stored for the two conversations captured on 2026-10-27 (`8a0ab73d…`, `f5f2ca08…`) are exactly what that capture recorded:
- `request_id` `<T>-0`;
- `last_step_index` `"0"`;
- `cascade_id` equal to `root_cascade_id`.

For the IDE, Chat A's stored `last_step_index` values 82, 84, …, 92 (requests 22–27) are the six requests captured on 2026-10-07 at steps 83–93. So `gen_metadata` is a faithful log of the labels sent. The top-level `requestId` is not stored, so it was captured next.

### Captured 2026-10-28: `requestId` on the wire
A redacted capture of `agy.exe` (`proxy/capture.mjs start --app agy.exe --redact --for 10m`), over three `agy -p` runs on `gemini-3.8-flash-high`:
1. a new conversation, `b39a9e24-d886-4a1e-8da9-4b6eb76fd5b2`: reply "one";
2. `--conversation b39a9e24…`: reply "two";
3. `--conversation b39a9e24…`: read `alpha.txt` with the file tool and reply with its contents.

Only `requestType`, `model`, `requestId`, the id labels and each response's `Date` header were read. The capture was then stopped, its CA confirmed out of the user trust store (0 left, proxy setting off), and its folder deleted.

The steps: `0:USER 1:PLAN | 2:USER 3:SYS 4:PLAN | 5:USER 6:SYS 7:PLAN 8:GENERIC 9:PLAN`. Here `<C>` is the cascade, `<T>` is the trajectory `e3b1dbd0-0a3b-4d96-8632-18051b2c3e5d`, and `<exec N>` is turn N's execution id.

| # | `requestType` | `requestId` | `request_id` | `last_step_index` | `last_execution_id` |
| ---: | --- | --- | --- | ---: | --- |
| 0 | `checkpoint` (`gemini-3.5-flash-lite`) | `checkpoint/bb976a06-ab46-4e0f-96e1-6c5fa11a8145` | — (no labels) | — | — |
| 1 | `agent` | `agent/<C>/1793130470153/<T>/1` | `<T>-0` | 0 | none |
| 2 | `agent` | `agent/<C>/1793130478086/<T>/4` | `<T>-1` | 3 | `<exec 1>` |
| 3 | `agent` | `agent/<C>/1793130484499/<T>/7` | `<T>-2` | 6 | `<exec 2>` |
| 4 | `agent` (after the tool) | `agent/<C>/1793130488300/<T>/9` | `<T>-3` | 8 | `<exec 2>` |

Request 1 in full:
```json
"requestId": "agent/b39a9e24-d886-4a1e-8da9-4b6eb76fd5b2/1793130470153/e3b1dbd0-0a3b-4d96-8632-18051b2c3e5d/1",
"labels": {
  "trajectory_id": "e3b1dbd0-0a3b-4d96-8632-18051b2c3e5d",
  "cascade_id": "b39a9e24-d886-4a1e-8da9-4b6eb76fd5b2",
  "root_cascade_id": "b39a9e24-d886-4a1e-8da9-4b6eb76fd5b2",
  "request_id": "e3b1dbd0-0a3b-4d96-8632-18051b2c3e5d-0",
  "last_step_index": "0",
  "model_enum": "MODEL_PLACEHOLDER_M318",
  "used_claude": "false",
  "used_claude_conservative": "false",
  "used_non_gemini_model": "false"
}
```

Proven on the wire:
- **The `requestId` step segment is `last_step_index + 1`** on every request: 1, 4, 7, 9. That is the index of the `PLAN` step the request produces.
- **A CLI tool round is +2** (7 → 9).
- **`requestId`'s second segment is the cascade and its fourth is the trajectory,** the same on every turn of the conversation, resumed or not.
- **The `<ms>` segment is the request's own send time.** It is new on each request, including the one after the tool (3.8 s later). Each value is 0.7–1.5 s before that response's `Date` header, which has one-second resolution.
- **The wire labels match the conversation's `gen_metadata` exactly,** for all four `agent` requests.
- **The `used_*` labels are `"false"`** in a Flash-only conversation. In the IDE's they were `"true"` on Flash turns too, because those conversations had used Claude before.
- **The `checkpoint` request is sent once per conversation, before its first turn,** not once per turn. The 2026-10-27 runs each started a new conversation, so each had one. Its UUID appears in no file under `~/.gemini/antigravity-cli`, so it is a fresh id per checkpoint request.

### Checkpoints (compaction) keep the trajectory
- Every conversation that ran a tool has one `CHECKPOINT` early: index 6, or 20 in Chat A.
- The longest IDE conversation (`5b5c3eef…`, 528 steps) has two more checkpoints. Each is followed by `CONVERSATION_HISTORY` and `KNOWLEDGE_ARTIFACTS` steps, at 262/269–270 and 507/509–510, which look like a compaction.
- That file still holds **one** trajectory row, so a checkpoint does not start a new trajectory in the database.
- **To prove:** that the request after a checkpoint still sends the same `trajectory_id` and keeps counting `step`. This answers the open CHECKLIST item "whether a compaction starts a new trajectory": the databases say no.
- The CLI's `checkpoint` request (`requestId: "checkpoint/<uuid>"`, `gemini-3.5-flash-lite`) is sent once per conversation, before its first turn (*Captured 2026-10-28*). It leaves **no** `CHECKPOINT` step in the CLI files. The enum also has `CORTEX_TRAJECTORY_TYPE_CHECKPOINT` (6). Whether that request is its own trajectory is **to prove**.

### Labels: the CLI against the IDE
| Label | CLI 1.4.7 (2026-10-27) | IDE 2.5.5 (2026-10-07, as recorded below) |
| --- | --- | --- |
| `trajectory_id` | yes | yes |
| `cascade_id` | yes | no (absent from its `gen_metadata` too) |
| `root_cascade_id` | yes, equal to `cascade_id` | no |
| `request_id` | `<trajectory_id>-<n>`, the request count in the trajectory | no |
| `last_step_index` | `step − 1` | `step − 1` |
| `last_execution_id` | the previous turn's execution; none on the first turn | the same |

- **`root_cascade_id`.** The enum has `CORTEX_TRAJECTORY_SOURCE_SUBAGENT` (16) and `CORTEX_STEP_TYPE_INVOKE_SUBAGENT` (127). So `root_cascade_id` is probably the top conversation's cascade when a subagent runs in its own cascade, and equal to `cascade_id` otherwise. **To prove.**
- **The suffix in `request_id`** counts generation requests: proven above.

### What AIDA sends (unchanged)
- **Sent:** only `labels.trajectory_id`, a UUIDv4 made from the conversation id and fixed for its life (D284). That fits "one trajectory per cascade, kept through checkpoints".
- **Not sent:** `cascade_id`, `root_cascade_id`, `request_id`, `last_step_index` and the top-level `requestId`.
- **To send them as the CLI does, AIDA would need five things:**
  - a second UUIDv4 per conversation for the cascade;
  - `root_cascade_id` equal to it, at least for non-subagent turns;
  - a step count that follows the CLI's rules: user input, a system message on a resumed turn, the planner response, then +2 per tool round;
  - a count of generation requests for `request_id`;
  - a UUID per turn, sent as `last_execution_id` on the next turn's requests.

  Nothing was changed. D275 measured that `sessionId` does not affect caching, and whether these labels affect anything was not tested.

### Research to run on another PC
**Offline, with no capture.** This checks that the file layout is not specific to this machine.
1. List the ids of every conversation. This reads ids only, never prompt text:
   ```
   python -c "import sqlite3,glob,os; [print(os.path.basename(p)[:-3], *sqlite3.connect(f'file:{p}?mode=ro',uri=True).execute('select trajectory_id,cascade_id,trajectory_type,source from trajectory_meta').fetchall()) for p in glob.glob(os.path.expanduser('~/.gemini/antigravity*/conversations/*.db'))]"
   ```
   Expect `cascade_id` equal to the file name, one row per file, type 4, and source 1 (IDE) or 17 (CLI).
2. Read one conversation's step order:
   ```
   python -c "import sqlite3,sys; print([r for r in sqlite3.connect(f'file:{sys.argv[1]}?mode=ro',uri=True).execute('select idx,step_type from steps order by idx')])" <file.db>
   ```
3. Read the labels each generation request sent. This reads protobuf map entries `0a <len> key 12 <len> value`:
   ```
   python -c "import sqlite3,sys,re; [print(i,{m[1].decode():b[m.end():m.end()+m[2][0]].decode() for m in re.finditer(rb'\x0a.(trajectory_id|cascade_id|root_cascade_id|request_id|last_step_index|last_execution_id)\x12(.)',b,re.S)}) for i,b in sqlite3.connect(f'file:{sys.argv[1]}?mode=ro',uri=True).execute('select idx,data from gen_metadata order by idx')]" <file.db>
   ```
   Run a few `agy -p` turns first, resuming with `--conversation <cascade_id>`, including one that reads a file. Expect the table in *Tested 2026-10-28*.

**With a capture** (`proxy/capture.mjs start --app agy.exe --redact --for 10m`). Afterwards, compare each request's `requestId` and `labels` against that conversation's `.db`.

The labels are already proven from `gen_metadata`, and that can be repeated offline on the other PC by running `agy` turns and reading `gen_metadata`. What still needs the wire:

4. **Several turns in one CLI conversation, one with a tool.** Done on this PC (*Captured 2026-10-28*); repeat it there to see that it is not machine-specific.
5. **A long conversation that reaches a `CHECKPOINT`.** The request after it should carry the same `trajectory_id`, with `step` continuing.
6. **Two new conversations, on two PCs if possible.** Confirm both ids are fresh UUIDv4s each time and unrelated to anything else on the machine.
7. **A subagent, if the CLI starts one.** Compare `root_cascade_id` with `cascade_id`, and check whether a new `.db` and a `parent_references` row appear.
8. **The current IDE version.** Check whether it now sends `cascade_id`, `root_cascade_id` and `request_id`; IDE 2.5.5's `gen_metadata` holds none of them.

Never paste a capture file: it holds credentials in full.

---

## Latest capture: 2026-10-27 — Google Antigravity CLI (`agy`)

This adds the Antigravity CLI. The 2026-10-06 IDE, Claude and Codex findings below still stand.

Two captures of `agy.exe` with `proxy/capture.mjs start --app agy.exe --redact --for 10m`:
- **First capture:** `agy -p "Reply with the single word: ok"` (answered `ok`) and `agy models`. Only request lines, `Host` and `User-Agent` were read.
- **Second capture:** the same prompt on `--model gemini-3.8-flash-high` and on `--model claude-sonnet-5-5-high`. Only the structure of the generation bodies was read (see *Generation body* below).

Each capture was stopped, its CA was confirmed removed from the user trust store, and its folder was deleted: **no capture files are kept.**

### The install
- **Binary:** `%LOCALAPPDATA%\agy\bin\agy.exe`, version `1.4.7` (`agy --version`), installed 2026-10-27. It is **not on PATH**.
- **Settings and logs:** `~/.gemini/antigravity-cli/` (`log/`, `cache/`, `conversations/`, `brain/`), beside `~/.gemini/antigravity-ide/` and `~/.gemini/antigravity/`.
- **What it is:** an agent CLI, like Claude Code, with print mode (`-p`), `--model`, `--effort`, MCP and plugins. The log shows the same Go language server as the IDE (`Language server version: 1.4.7`).
- **Sign-in:** there is no `login` subcommand; it signs in interactively. Its log before sign-in reads `You are not logged into Antigravity`. After sign-in, `agy models` lists 13 models: Gemini 4 Argon and Gemini 3.8 Flash at low, medium and high; Claude Opus 5.5 and Sonnet 5.5 at low, medium and high; and GPT-OSS 120B Medium.

### Requests captured
| Count | Request |
| ---: | --- |
| 6 | `POST /v1internal:loadCodeAssist` |
| 6 | `POST /v1internal:retrieveUserQuotaSummary` |
| 4 | `POST /v1internal:listExperiments` |
| 3 | `POST /v1internal:fetchUserInfo` |
| 2 | `POST /v1internal:fetchAvailableModels` |
| 2 | `POST /v1internal:streamGenerateContent?alt=sse` |
| 2 | `POST /v1internal:fetchAdminControls` |
| 1 | `POST /v1internal:writeTrajectoryAcls` |
| 6 | `POST /log` |
| 4 | `GET /v1alpha:fetchConfig` |
| 3 | `GET /oauth2/v2/userinfo` |
| 2 + 2 | `POST /api/client/register`, `GET /api/client/features` (a feature-flag service at `34.54.84.110`) |

The `v1internal:*` calls are the IDE's calls on the IDE's host. No token refresh happened during the capture: the stored access token was still valid.

### Request identity
- **Host:** `daily-cloudcode-pa.googleapis.com`, the same as the IDE's.
- **User-Agent:** identical on `streamGenerateContent`, `fetchAvailableModels` and `loadCodeAssist`:
  `antigravity/cli/1.4.7 (aidev_client; os_type=windows; arch=amd64; cl=1006008713; auth_method=consumer)`
  - Compared with the IDE's `antigravity/ide/2.5.5 (aidev_client; os_type=windows; arch=amd64)`, it differs in three ways: `cli` replaces `ide`, the version is the CLI's own, and it adds `cl=<build>` and `auth_method=consumer`.
  - In the binary the header is a runtime format (`%s/%s (%s)`, `os_type=%s`, `cl=%d`, `auth_method=%s`), so the exact string comes only from the wire. `1006008713` is in the binary's build data, not next to the format.
- **No `x-goog-api-client`.** The IDE sends `gl-go/1.28`; the CLI sends none.
- Other headers on `fetchAvailableModels` and `loadCodeAssist`: `Content-Type: application/json`, `Accept-Encoding: gzip`, `x-cloudaicompanion-trace-id: <16 hex>`.

### Sign-in client
- `agy.exe` contains the IDE's OAuth client id. This was checked as a boolean against the id in `agent/src/subs/antigravity/constants.js`, and no id was printed.
- It holds 3 distinct `*.apps.googleusercontent.com` ids. The IDE's `language_server_windows_x64.exe` holds 2, and both of those are among the CLI's 3.
- Which of the three the CLI's own sign-in uses was not seen, because no token request was captured.

### AIDA live verification (2026-10-27)
`POST /v1internal:fetchAvailableModels` was sent with AIDA's stored Antigravity token (signed in through the IDE's client) under the CLI's header. Only status codes and counts were printed:

| `User-Agent` | `x-goog-api-client` | Result |
| --- | --- | --- |
| CLI header above | not sent (as the CLI) | HTTP 200, 26 models |
| CLI header above | `gl-go/1.28` | HTTP 200, 26 models |

So an IDE-client token is accepted under the CLI's identity. AIDA's 26 is the backend's whole list; `agy models` shows 13 of them.

### What AIDA sends now (D345)
- **A new subscription,** `antigravity-cli` ("Google Antigravity CLI"), on the IDE's sign-in, host and `v1internal:*` calls. It has its own records (`.aida/subs/antigravity-cli*.json`), accounts, ticks and quota.
- **Its header:** `antigravity/cli/<version> (aidev_client; os_type=…; arch=…; cl=…; auth_method=consumer)`.
  - The version comes from `agy --version` at sign-in and Refresh, with a floor of `1.4.7`.
  - `cl=` is sent only for a version whose build was captured (`1.4.7` → `1006008713`); any other version sends no `cl`.
  - Overrides go in `config.subs["antigravity-cli"]`: `userAgent`, `cliPath`, `cliVersion`.
- **No `x-goog-api-client`** on any of its calls.
- **Its body** is the IDE's body shape, which differs from the CLI's in the ways listed in the next section, except one: its Claude turns send `thinkingLevel` with no `thinkingBudget`, as the CLI does (D346).

### Generation body (second capture, 2026-10-27)
Two `agy -p` turns, each a new conversation: one on `gemini-3.8-flash-high`, one on `claude-sonnet-5-5-high`. Each turn sent two `streamGenerateContent` requests: an `agent` request (the turn) and a `checkpoint` request. Bodies were read for structure only. Prompt and system text were counted, not read, and ids were compared as booleans.

#### The `agent` request, against what AIDA sends
| Field | CLI 1.4.7 | AIDA (the IDE's shape, for both subscriptions) |
| --- | --- | --- |
| Envelope | `project: "aicode-consumers"`, `model`, `userAgent: "antigravity"`, `requestType: "agent"` | Same |
| `requestId` (top level) | `agent/<cascade_id>/<ms time>/<trajectory_id>/<step>`; step `1` on a conversation's first turn | Not sent |
| `systemInstruction` | `role: "user"`, 31,231 characters | `role: "user"`, AIDA's own prompt |
| `tools` | 12 entries, one function declaration each | One entry holding every declaration |
| `toolConfig` | None | None unless a turn sets a tool choice. This matches the CLI; the IDE sent `VALIDATED` (2026-10-07). |
| `sessionId` | `-3750763034362895579` on both turns: the FNV-1a empty-input constant, as the IDE sends | FNV-1a of the conversation id (D275) |
| `labels` | `trajectory_id`, `cascade_id`, `root_cascade_id`, `request_id`, `last_step_index: "0"`, `model_enum` (`M318` flash-high, `M405` sonnet-high), `used_claude`, `used_claude_conservative`, `used_non_gemini_model` | `trajectory_id` only (D284) |
| Flash `generationConfig` | `{ "maxOutputTokens": 65536, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": -1 } }` | Same |
| Claude `generationConfig` | `{ "maxOutputTokens": 128000, "thinkingConfig": { "includeThoughts": true, "thinkingLevel": "HIGH" } }`. **No `thinkingBudget`.** | Since D346, the same on the CLI subscription; the IDE subscription still adds `"thinkingBudget": 0`, as the IDE sent (2026-10-07) |

How the ids relate, on both turns:
- `cascade_id` equals `root_cascade_id`.
- `trajectory_id` is a different UUID.
- `requestId`'s second segment is the `cascade_id` and its fourth the `trajectory_id`.
- `labels.request_id` is `<trajectory_id>-0`.
- The two `-p` runs had different cascades: each run is its own conversation.

There is no `last_execution_id` label: it names the previous turn's execution, and these were first turns (see the 2026-10-28 section).

#### The `checkpoint` request
One per run here, because each run was a new conversation. *2026-10-28: it is one per conversation, before the first turn.* AIDA sends nothing like it.
- **Envelope:** `model: "gemini-3.5-flash-lite"`, `requestType: "checkpoint"`, `requestId: "checkpoint/<uuid>"`.
- **Body:** no `tools` and no `labels`. The system prompt is 520 characters and `sessionId` is the same constant.
- **`generationConfig`:** `{ "thinkingConfig": { "includeThoughts": true, "thinkingLevel": "LOW" } }`, with no `maxOutputTokens`.

#### Differences that could matter
- **Claude's `thinkingBudget: 0`.** The CLI leaves it out, and the IDE sent it. **Matched (D346):** AIDA's CLI subscription now leaves it out too, and its IDE subscription keeps it. Overview reads `level HIGH · signed` for the CLI and `level HIGH · budget 0 · signed` for the IDE.
- **The rest are fidelity only:** `requestId`, the extra labels, the `checkpoint` request, tools split per entry, and `sessionId`. D275 measured that `sessionId` does not affect caching. Whether the others affect anything was not tested.

### Not pursued
- **Quota:** whether the CLI's quota is separate from the IDE's for the same Google account (both read `retrieveUserQuotaSummary`). Not needed, by decision.
- **Sign-in:** the CLI is for Google AI Pro and Ultra accounts only (stated by the user), so it is a sign-in of its own. AIDA's CLI card signs in on its own. Which of the binary's three OAuth clients the CLI uses, and its token-request shape, were not captured. AIDA uses the IDE's client, which the backend accepts under the CLI's header (above).

---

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

#### AIDA's Claude subscription cache, measured live (2026-10-16)

These requests were sent by AIDA's own adapter (`claude.js` `stream()`), not by Claude Code:
- the billing line as `system[0]`;
- `systemBlocks` with breakpoints at the end of the stable system block and at the end of the request;
- `anthropic-beta: claude-code-20250219,oauth-2025-04-20` and nothing else: **no `extended-cache-ttl` beta**.

Each run used a large, fixed system prefix with a fresh nonce, and the requests were sent one after another. The usage was read from the raw SSE (`message_start` and `message_delta`). See D325.

**`ttl: "1h"` without the beta header** (`claude-sonnet-5-5`, both breakpoints `{ "type": "ephemeral", "ttl": "1h" }`):

| Request | Status | `ephemeral_5m_input_tokens` | `ephemeral_1h_input_tokens` | `cache_read_input_tokens` |
| --- | --- | --- | --- | --- |
| 1 | 200 | 0 | 41430 | 0 |
| 2 | 200 | 0 | 0 | 41430 |

The hour is accepted as is, counted as an hour, and read back. Claude Code sends `extended-cache-ttl-2025-04-11`, but it is not required.

**Cache reads per model** (five-minute breakpoints; "read" counts the requests after the first that read the prefix back):

| Model | Read | Prefix |
| --- | --- | --- |
| `claude-sonnet-5-5` | 9 of 9 | 54930 |
| `claude-opus-5-5` | 2 of 2 | 52230 |
| `claude-haiku-5-5` | 2 of 2 | 54930 |
| `claude-fable-5-1` | 2 of 2 | 52230 |
| `claude-opus-5` | **0 of 9** | 50430, written again on every request |

On `claude-opus-5`, `input_tokens` was 2 on the first request and 49 on every later one, although the bytes sent were the same. So the server adds something from the second request on. D276 measured this model at 12 of 49; it is now 0. It is backend-side: the same request layout is read back on every other model.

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

  **It is a constant (2026-10-07 captures).** `-3750763034362895579` is `0xcbf29ce484222325` read as a signed 64-bit integer: the FNV-1a 64-bit offset basis, which is what FNV-1a returns for an empty input. Two unrelated conversations (no history in common, different conversation and trajectory ids) sent this same value on all 12 generation requests across the three captures, on Gemini and Claude alike. So the IDE hashes nothing, and the value names no conversation, window or install. AIDA sends FNV-1a of the conversation id (`sessionIdFor`, D275) — a different number per conversation, which the IDE never sends. D275 measured that the field does not affect caching, so the difference is fidelity only.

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

### Antigravity follow-up captures (2026-10-07)

Three captures of Antigravity IDE, two conversations, 12 `streamGenerateContent` requests. Flow numbers count from 0, as `mitmproxy.io.FlowReader` yields them (the convention of the evidence table below). Every turn was a short text prompt; **no reply in any of the three called a tool.**

- **Chat A**: conversation `280947c9-d590-4740-b020-17cb34be73ab`, trajectory `c0646383-fa7c-408e-b79e-e923988d2da3` (the same conversation as D284's captures).
- **Chat B**: conversation `a8a002c4-4e39-46d7-8083-4082876b7cee`, trajectory `7a490d37-3e89-42fe-9a10-d18f5dcd1c4e`.

| Capture | Flow | Chat | Model | Step | Prompt | Cached | Thoughts |
| --- | ---: | :---: | --- | ---: | ---: | ---: | ---: |
| `183427` | 05 | A | `gemini-3.8-flash-high` | 83 | 30,059 | 0 | 163 |
| `183427` | 09 | B | `claude-sonnet-5-5-high` | 83 | 50,902 | 0 | — |
| `185430` | 01 | A | `gemini-3.8-flash-high` | 85 | 30,334 | 0 | 166 |
| `185430` | 08 | A | `gemini-3.8-flash-high` | 87 | 30,621 | 28,505 | 62 |
| `185430` | 11 | A | `gemini-3.8-flash-high` | 89 | 30,793 | 28,495 | 84 |
| `185430` | 14 | B | `claude-sonnet-5-5-high` | 85 | 51,255 | 14,722 | — |
| `185430` | 17 | B | `claude-sonnet-5-5-high` | 87 | 51,560 | 51,143 | — |
| `185430` | 20 | B | `claude-sonnet-5-5-high` | 89 | 51,746 | 51,448 | — |
| `190457` | 01 | A | `gemini-3.8-flash-high` | 91 | 31,305 | 0 | 80 |
| `190457` | 03 | A | `gemini-3.8-flash-high` | 93 | 31,497 | 28,477 | 60 |
| `190457` | 06 | B | `gemini-3.8-flash-high` | 91 | 36,712 | 0 | 123 |
| `190457` | 08 | B | `gemini-3.8-flash-high` | 93 | 36,959 | 32,484 | 35 |

"Cached" is `cachedContentTokenCount`, 0 where the response left it out; "Step" is the last segment of `requestId`.

#### Matches what AIDA sends
- Envelope `userAgent: "antigravity"`, `requestType: "agent"`, `project`; `systemInstruction.role: "user"`.
- Flash: `{ "maxOutputTokens": 65536, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": -1 } }`. `-1` is the budget `fetchAvailableModels` states for `gemini-3.8-flash-high`; `-low` states 1000 and `-medium` 4000.
- Claude: `{ "maxOutputTokens": 128000, "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 0, "thinkingLevel": "HIGH" } }`. The model list states no budget for Claude, and a numeric `thinkingLevel` per variant (1 low, 2 medium, 3 high) that agrees with the name's suffix, which AIDA reads.
- `labels.trajectory_id`, one per conversation (D284).

#### Differs from what AIDA sends
1. **`sessionId`** — the constant above; AIDA sends a per-conversation hash.
2. **`toolConfig: { "functionCallingConfig": { "mode": "VALIDATED" } }`** on every request. AIDA sends no `toolConfig` unless a turn sets a tool choice, which leaves the backend default (`AUTO`). Untested whether AIDA's requests accept it.
3. **`tools`**: 14 entries, one function declaration each. AIDA sends one entry holding every declaration. Both are valid.
4. **`requestId`** at the top of the body, which AIDA does not send:
   `agent/<conversationId>/<timestampMs>/<trajectoryId>/<step>`
   - `conversationId`: the conversation's UUID, also its `brain/<id>` directory named in the system prompt.
   - `trajectoryId`: the same value as `labels.trajectory_id`.
   - `step`: +2 per turn without tools (83 → 85 → … → 93 in both chats), each chat keeping its own count while the two were interleaved. `labels.last_step_index` is always `step − 1`.
   - **How a tool round counts is not known.** The two chats are unrelated (no history in common; Chat B's history as sent to Flash holds 23 function calls, Chat A's holds 1), yet both stood at step 83 when first captured. Either tool calls do not advance the step or the equality is a coincidence. A capture of a turn that runs a tool would settle it. *2026-10-28: the conversation databases settle it apart from that capture. Tool steps do use up indices, and the equality is a coincidence. See `cascade_id` and `trajectory_id` at the top.*
5. **The rest of `labels`**, which AIDA does not send:
   - `last_execution_id`: a new UUID on every request here, because every captured request began a new turn. *2026-10-28: it is the previous turn's execution id, shared by every request of a turn (see the top section).*
   - `model_enum`: the model's `model` field from `fetchAvailableModels` (`MODEL_PLACEHOLDER_M318` flash-high; Claude M400–M402 opus low/medium/high, M403–M405 sonnet low/medium/high).
   - `used_claude`, `used_claude_conservative`, `used_non_gemini_model`: `"true"` on Flash turns as well as Claude ones — they record that the conversation has used such a model, not what this request runs.

#### Cache behaviour
- **Gemini caches a fixed prefix, not the previous prompt.** From the second turn on, about 2,100–4,500 tokens at the end stayed uncached, and the cached count did not grow turn to turn (28,505 → 28,495 → 28,477 in Chat A). Google's implicit cache decides where it stops; nothing in the body moves it.
- **Claude through Antigravity caches nearly the whole previous prompt**: 99.2% and 99.4% on turns 2 and 3.
- **Switching model starts over**: Chat B's first Flash turn (`190457` Flow 06) read 0, the next 32,484 of 36,959.
- **A resumed conversation starts cold**: Chat A after a gap (`183427` Flow 05, `190457` Flow 01) read 0.
- Chat B's first Sonnet turn in `185430` read 14,722 tokens left by an earlier Claude call; which one is not shown.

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

- `capture-20261007-183427\`, `capture-20261007-185430\`, `capture-20261007-190457\` — the Antigravity follow-up captures above (two conversations, 2 + 6 + 4 generation requests). `183427` scoped to `Antigravity IDE.exe` and `language_server_windows_x64.exe`; the other two also had `Code.exe`, `claude.exe` and `codex.exe` in scope, and only Antigravity flows are cited. Read with `mitmproxy.io.FlowReader`: each `capture.log` is incomplete (the same `charmap` error), and in `183427` it printed neither generation body.

  | Capture | `flows.mitm` | `capture.log` |
  | --- | ---: | ---: |
  | `183427` | 939,700 B | 1,303,214 B |
  | `185430` | 2,485,418 B | 2,092,613 B |
  | `190457` | 687,424 B | 580,001 B |

  Also `redact:false`: **they contain live credentials.** Do not share or commit them.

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

**Superseded by D354 (2026-10-28):** Connect is built. The agent listens on 127.0.0.1:1455 for the length of a sign-in and sends the parameters above, with `originator=codex_vscode`; `source_surface_stable_id` is not sent. Not yet seen working against OpenAI's live server.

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

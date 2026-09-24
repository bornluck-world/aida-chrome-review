# Findings: official client User-Agents and AIDA live verification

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

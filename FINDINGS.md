# Findings: official client User-Agents and AIDA live verification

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

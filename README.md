# AIDA

AI assistant that lives in Chrome and can reach the local machine.

A local Node/Express **agent** holds the provider keys and (later) runs PowerShell; a Chrome MV3 **extension** is the UI and the page-context surface. The extension can't spawn processes, which is why the agent exists.

- [PLAN.md](PLAN.md) — architecture, the 15 supported cases, build order. Open questions and unbuilt work.
- [SUMMARIZE.md](SUMMARIZE.md) — decisions already made, with rationale.

**Status:** Phases 0–1 complete — agent, auth, pairing, and streaming chat through a pluggable provider layer. No shell execution yet (Phase 2).

## Run it

```sh
npm install
npm start
```

The agent binds `127.0.0.1:8787` and prints a pairing code:

```
  AIDA agent 0.0.1
  http://127.0.0.1:8787   state: ~/.aida
  shell: off  (set AIDA_SHELL_MODE=approve to enable)

  Not paired yet. Open the AIDA extension options and enter:

      1JP2PKN8
```

Then load the extension: **chrome://extensions** → enable Developer mode → **Load unpacked** → select `extension/`. Open its options page, enter the code, click **Pair**.

The code is single-use and expires in 10 minutes; restart the agent for a new one.

## Tests

```sh
npm test
```

Covers the security boundary specifically: unauthenticated requests, wrong tokens, web-page origins, unpaired extensions, code reuse, and expired pairing windows.

## Providers

Set `ANTHROPIC_API_KEY` and restart — the agent auto-registers an `anthropic` provider on `claude-opus-5`. Nothing else to configure.

For anything else, `~/.aida/config.json`:

```json
{
  "defaultProvider": "anthropic",
  "providers": {
    "anthropic": { "type": "anthropic", "model": "claude-opus-5" },
    "local": { "type": "openai-compat", "baseUrl": "http://127.0.0.1:11434/v1", "model": "llama3" }
  }
}
```

`openai-compat` speaks the common `/v1/chat/completions` SSE shape, so one adapter covers self-hosted gateways, local runtimes, internal proxies, and any vendor shipping a compatible endpoint — **DeepSeek and Gemini both work through it with no new code**:

```json
{
  "deepseek": { "type": "openai-compat", "baseUrl": "https://api.deepseek.com/v1", "model": "deepseek-chat" },
  "gemini": { "type": "openai-compat", "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai", "model": "gemini-2.0-flash" }
}
```

Keys go in `AIDA_PROVIDER_DEEPSEEK_KEY` / `AIDA_PROVIDER_GEMINI_KEY`. Tool use is not mapped for this adapter yet, so these are chat-only. Keys are read from the environment only — `ANTHROPIC_API_KEY`, or `AIDA_PROVIDER_<NAME>_KEY` for a named provider. A misconfigured provider is reported by `GET /providers` rather than stopping the agent from starting.

## Configuration

`~/.aida/config.json` — safe to read and diff; **no secrets belong here.**

```json
{
  "port": 8787,
  "shellMode": "off",
  "pairingWindowMinutes": 10
}
```

Environment overrides: `AIDA_PORT`, `AIDA_SHELL_MODE`, `AIDA_HOME`.

Runtime state in `~/.aida/`: `token` (bearer token), `paired.json` (pinned origins), later `audit.log` and the conversation store.

## Security notes

This is a localhost port that will eventually run shell commands, so a few things are load-bearing rather than incidental:

- Binds **`127.0.0.1`**, never `0.0.0.0`. Config rejects a non-loopback host at startup.
- Every route except `/health` and `/pair` needs a bearer token.
- Requests carrying an `Origin` must match a paired origin. Pairing **pins** one extension rather than opening the door to all.
- Shell execution defaults to `off` and is not implemented yet.

Known gap: the token file is written `0600`, which Windows does not enforce. See PLAN.md §6.2.

## Layout

```
agent/        Node + Express — keys, shell, MCP (privileged)
extension/    Chrome MV3 — UI and page context (unprivileged)
```

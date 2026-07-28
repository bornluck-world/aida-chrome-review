# AIDA

AI assistant that lives in Chrome and can reach the local machine.

A local Node/Express **agent** holds the provider keys and (later) runs PowerShell; a Chrome MV3 **extension** is the UI and the page-context surface. The extension can't spawn processes, which is why the agent exists.

- [PLAN.md](PLAN.md) — architecture, the 15 supported cases, build order. Open questions and unbuilt work.
- [SUMMARIZE.md](SUMMARIZE.md) — decisions already made, with rationale.

**Status:** Phase 0 complete — agent, auth, pairing. No chat or shell execution yet.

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

## Configuration

`~/.aida/config.json` — safe to read and diff; **no secrets belong here.**

```json
{
  "port": 8787,
  "shellMode": "off",
  "pairingWindowMinutes": 10
}
```

Environment overrides: `AIDA_PORT`, `AIDA_SHELL_MODE`, `AIDA_HOME`. Provider keys come from the environment only (`ANTHROPIC_API_KEY`), never the config file.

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

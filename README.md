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

## CDP testing

```sh
npm run chrome:debug                 # launch Chrome with a debug port + load the extension
npm run chrome:debug -- -Profile Isolated   # clean profile instead of a copy of yours
npm run chrome:targets               # list targets (pages, extension service workers)
npm run chrome:load-ext              # (re)load the extension into a running Chrome
npm run chrome:verify -- chatgpt     # check a site adapter's selectors against the live DOM
```

### Relay transports

The relay speaks one interface; which transport backs it is config:

```json
{ "relay": { "enabled": true, "transport": "cdp",
             "sites": { "chatgpt": { "port": 9222 }, "claude": { "port": 9223 } } } }
```

| `via` | Reaches | Notes |
| --- | --- | --- |
| `extension` (default) | tabs in the one browser the extension runs in | needs pairing + a granted host permission per site |
| `cdp` | any instance, addressed by port | no extension, no permission prompt |

Routing is **per site**, because how a peer is reached is a property of where
that peer lives. The intended topology is a home browser that keeps the
extension, with remote peers reached over CDP:

```
9222 (extension) ── AIDA agent ── CDP ──▶ 9223
```

**Only `cdp` can relay between two browsers.** `chrome.tabs` is scoped to the
browser the extension lives in, so an extension in Chrome A can never see tabs
in Chrome B — which is what you need when each peer is signed into a different
account. CDP also has no MV3 worker to die mid-turn.

### Parallel instances

Every CDP tool honours `CHROME_PORT` (default 9222), so instances on different
ports are addressed independently:

```sh
npm run chrome:claude                            # second instance, port 9223, own profile slot
CHROME_PORT=9223 npm run chrome:verify -- claude # verify against that instance
CHROME_PORT=9223 npm run chrome:targets
```

Two things make parallel instances work: `-Slot <name>` gives each its own
copy of the profile (Chrome refuses to start two instances sharing one
`--user-data-dir`), and `-NoKill` stops the launcher from killing the instance
you already have running.

**Copied profiles arrive signed out.** Chrome's App-Bound Encryption ties
cookies to the profile path, so a copy cannot decrypt the original's sessions
— no amount of copying carries a login across. Sign in once inside the
instance that needs it; that profile slot keeps the session for later runs.

The launcher copies a chosen Chrome profile (default: `ZteBornluck`, resolved by
display name) into `cdp/profiles/`, starts Chrome with `--remote-debugging-port=9222`,
then loads the unpacked extension.

Two Chrome behaviours worth knowing, both verified on Chrome 150:

- **`--load-extension` no longer works.** It is silently ignored — the extension
  simply never appears, and there is no error to notice.
  `--disable-features=DisableLoadExtensionCommandLineSwitch` does not restore it.
  The replacement is the CDP `Extensions.loadUnpacked` command. Its `path`
  argument must use forward slashes; a backslash path is rejected with
  "File path cannot be resolved".
- **Do not add `--remote-allow-origins=*`.** Chrome added that origin check
  specifically to stop web pages connecting to a local debug port and driving
  the browser. Node CDP clients send no `Origin` header, so they never need it.

> The profile sync copies real cookies and logins into `cdp/profiles/`. That is
> gitignored, but it is still a credential snapshot inside the project
> directory — and it gives that browser every site you are signed into, which
> is the ambient-authority problem [D7](SUMMARIZE.md#d7) exists to avoid.
> Prefer `-Profile Isolated` unless a test genuinely needs your live sessions.

The launcher also kills every running Chrome process before starting, so close
anything you care about first.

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

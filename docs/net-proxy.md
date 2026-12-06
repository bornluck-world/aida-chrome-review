# Plan D588 (net-proxy): proxies — AIDA through a proxy, and AIDA as a proxy (HTTP and SOCKS5)

Status: **built** 2026-12-06 ([D588](../SUMMARIZE.md#d588)). Written 2026-12-06.
The real firewall prompt and another PC through Incoming are CHECKLIST
items (`test(net-proxy)`).

Asked:
- "allow aida to add proxy; aida -> proxy ip -> real url";
- "aida as proxy from another pc (192.168.0.230)/www.google.com";
- "socks need to support too";
- "no need username and password, only the on off will do": no login on
  either side;
- the settings in **Manage → Net Proxy**, shown first as a text mockup.

**Every address in this plan is an example.** `192.168.0.230` stands for
"the other PC" and `192.168.0.12` for "this PC"; nothing is built in. The
proxy address (Outgoing) starts empty and is whatever you type; the "set
its proxy to" lines are this PC's own addresses as the agent finds them.

## What is there today

- No proxy anywhere. Everything the agent sends to the internet goes through
  Node's built-in `fetch`: every provider (Codex, Claude, Antigravity, keys,
  endpoints, OpenRouter), the sign-ins and their refreshes,
  Keys' checks and model lists, local model downloads (`model-store.js`),
  skill installs from GitHub. No outbound WebSocket (`wss://`) is made.
- Node here is 23.7; its `fetch` is undici 6.21 inside Node, not importable,
  and Node 23 has no switch to make `fetch` read `HTTPS_PROXY`. But
  `agent/package.json` allows Node 20 and later, and the installers install
  the current Node LTS (24 or later, which carries undici 7 or later), so
  the undici inside Node differs from PC to PC.
- Programs the agent starts (agy, shell commands) make their own
  connections, and use whatever proxy the system gives them. agy's turns
  and its model list (`agy models`) are such a program, not `fetch`.
  ("Antigravity CLI", the subscription, is the agent's own `fetch`.)
- Chrome, the extension, the relay and the Electron viewer go through
  Chrome's or the app's own network; none of this changes them.

## Part A — AIDA → a proxy → the real URL

**One proxy for what the agent itself sends to the internet — its own
`fetch` and agy, and with a box ticked the shell commands the model runs**
(2026-12-06: "fetch + agy for outgoing", then "need too" for the
commands), off by default.

- **Kinds**: `http://`, `https://` (TLS to the proxy itself), `socks5://`
  (names resolved on this PC) and `socks5h://` (names resolved by the proxy;
  the default for SOCKS, so a lookup does not leak around it). No user or
  password: a proxy that asks for a login is not supported. SOCKS4 is not
  offered.
- **How**: the dependency `undici`, **using its own `fetch`**, not Node's.
  A dispatcher from one undici version handed to the `fetch` of another
  can break, and the Node in use varies (above); undici's own `fetch` with
  its own dispatcher is one version, whatever Node is installed.
  - At start the agent puts one small wrapper in `globalThis.fetch` that
    passes each call on to the `fetch` of the moment: Node's own while
    Outgoing is off (as today), undici's with the proxy dispatcher while
    it is on. Callers that kept a reference to `fetch` when they were
    built (the Anthropic SDK client, provider objects) hold the wrapper,
    so a change reaches them too, with no change to any caller.
  - HTTP/HTTPS: undici's `ProxyAgent` (a `CONNECT` tunnel for `https://`
    targets, an absolute URL for `http://` ones).
  - SOCKS5: an undici `Agent` whose `connect` opens the TCP connection
    through the proxy with AIDA's own SOCKS5 client (greeting offering
    "no login" only, `CONNECT` by name or address), then TLS over it for an
    `https://` target. Its own code, about a hundred lines, sharing the
    protocol parts with Part B's server; no `socks` package.
- **Never through it**: `localhost`, `127.0.0.0/8`, `::1`, and the **No
  proxy for** list, which starts as the same private addresses as
  Incoming's `network` (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
  `169.254.0.0/16`, Tailscale's `100.64.0.0/10`, IPv6 `fc00::/7` and
  `fe80::/10`) plus `.local`. So the panel ↔ agent traffic, CDP, the
  Electron apps and a local endpoint (Ollama, LM Studio) stay direct, on a
  LAN, Tailscale or IPv6 address alike.
- **Not to itself** (a loop): Save refuses an Outgoing address that is this
  PC (loopback or one of its own addresses) at Incoming's port while
  Incoming is on — "That is this PC's own Incoming proxy: its connections
  would come back to it". Switching Incoming on while Outgoing points there
  is refused with the same words. Check says it too.
- **Proxy settings already on this PC** (`HTTPS_PROXY` and the like, set by
  the system or the user): with Outgoing **off**, AIDA's own requests stay
  direct, as today, and agy and shell commands keep those variables as
  they find them. With Outgoing **on**, AIDA's settings replace them for
  agy, and for shell commands when their box is ticked. The page shows
  them when there are
  any: "This PC also sets HTTPS_PROXY=…; AIDA's own requests do not use it
  unless Outgoing is on"
- **Programs the agent starts**:
  - **agy** always (below): `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`
    (and the lower-case forms), added when it starts.
  - **Shell commands the model runs** only with **Also for commands it
    runs** ticked (off by default): `HTTP_PROXY`, `HTTPS_PROXY`,
    `ALL_PROXY` and `NO_PROXY` (and the lower-case forms), added to each
    command as it starts. **Only commands that read these settings go
    through the proxy**: `git` over HTTPS, `npm`, `pip`, `curl`, `wget`
    mostly do (some only for an HTTP proxy, not SOCKS — the page says so
    beside the box); `ssh` (so `git` over SSH), `ping` and a Node script
    using Node's own `fetch` do not, and stay direct.
  - The variables are **never set on the agent itself**, so nothing else
    it starts (the Electron apps, Chrome) sees them.
- **Changes take effect at once**: the dispatcher is swapped; a request
  already streaming finishes where it started.
- **If the proxy is down**: requests fail with what the proxy or the
  connection said ("the proxy asks for a login, which AIDA does not send",
  "could not reach the proxy at 192.168.0.230:8788"), not a bare
  `fetch failed`; nothing falls back to a
  direct connection on its own.
- **Check**: asks `https://www.google.com/generate_204` through the proxy and
  shows ok or the error and how long it took. It is a call to Google, so it is
  only made when pressed.

### agy

Asked: "outgoing for agy?", then "test first on agy". agy is Google's own
program, started once per turn (and for `agy models`); its calls to Google
never pass through the agent's `fetch`, so the dispatcher cannot reach them.
The way in is its environment — and **it works, over HTTP and SOCKS5**
(tested 2026-12-06, below).

- **What it is**: a Go program (go1.28, from the binary's metadata). It
  reads `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (Go's
  `net/http.ProxyFromEnvironment`), not `ALL_PROXY`.
- **What it gets**:
  - HTTP / HTTPS proxy: `HTTPS_PROXY` = `HTTP_PROXY` = the proxy's URL.
  - SOCKS5: `HTTPS_PROXY` = `HTTP_PROXY` = `socks5://host:port`. Go sends
    the **name** to the proxy (measured: `socks5 www.googleapis.com:443`,
    never an address), so it behaves as `socks5h` does.
  - `NO_PROXY`: the No-proxy list in Go's form
    (`localhost,127.0.0.0/8,::1,10.0.0.0/8,…,fc00::/7,fe80::/10,.local`).
    Go never proxies
    loopback anyway, so the MCP server agy starts for AIDA's tools
    (`agy-stdio.js`, talking to `127.0.0.1`) stays direct either way.
- **Tested** (2026-12-06, with the user's OK, on their Antigravity account;
  agy 1.5.21 on Windows): a local logging proxy that records only the
  host:port each connection asks for and the bytes, never content;
  `agy models` and one short turn (`agy -p "Reply with the single word
  OK." --output-format json`), each run three ways:

  | Run | `agy models` | one turn |
  |---|---|---|
  | HTTP proxy, forwarding | exit 0, the list | exit 0, `SUCCESS`, 1 turn |
  | SOCKS5 proxy, forwarding | exit 0, the list | exit 0, `SUCCESS`, 1 turn |
  | HTTP proxy refusing every connection | exit 1 | exit 1, "Eligibility check failed: Post …/v1internal:loadCodeAssist: Forbidden" |

  - **Everything went through the proxy**: with every connection refused,
    agy failed at once rather than succeeding some other way, so nothing
    went around it (no direct connection, no gRPC path ignoring it). The
    worry that gRPC would refuse a SOCKS proxy did not apply.
  - **The hosts it asked for** (HTTP `CONNECT` and SOCKS5 alike, all port
    443): `daily-cloudcode-pa.googleapis.com` (the model calls and
    `loadCodeAssist`, most of the bytes), `aicode.googleapis.com` (on a
    turn), `www.googleapis.com` and `oauth2.googleapis.com` (sign-in),
    `play.googleapis.com` (agy's own reporting), `lh3.googleusercontent.com`
    (the account picture), and agy's auto-updater (a `*.run.app` address).
  - **Times**: `agy models` about 2 s and a turn 5–6 s through the proxy on
    this PC, as without one.
- **On the page**: "agy: through the proxy (HTTP_PROXY / HTTPS_PROXY), HTTP
  and SOCKS5" — no warning needed.
- **If the proxy is down**, agy's own words come back as the turn's error
  (as above: "Eligibility check failed … Forbidden"), and the page's Check
  says the proxy is the cause.

## Part B — AIDA as a proxy for another PC

The other PC (e.g. `192.168.0.230`) sets its browser or system proxy to this
PC, and reaches `www.google.com` through AIDA.

- **Its own listener**, port **8788**, separate from the agent's 8787, off by
  default. It listens on every interface (or one chosen address) even while
  the agent itself stays on `127.0.0.1`.
- **HTTP and SOCKS5 on the same port**: the first byte tells them apart
  (`0x05` is SOCKS5; a letter is HTTP). SOCKS4 is refused.
  - HTTP: `CONNECT host:port` (HTTPS, tunnelled; AIDA never sees inside)
    and plain `http://` requests (forwarded, hop-by-hop headers dropped,
    any `Proxy-Authorization` a client sends never passed on).
  - SOCKS5: the "no login" method only; `CONNECT` by name, IPv4 or IPv6;
    `BIND` and `UDP ASSOCIATE` refused. So it works from Chrome and Edge,
    which cannot send a SOCKS5 login.
- **No user or password.** On/Off is the switch; **who may use it is a
  whitelist and a blacklist** (2026-12-06: "need a whitelist, default is
  all on the network, support * = all ips; else block; blacklist too").
  - **Whitelist** — who may connect. Default: `network`. Anyone not on it
    is closed before a byte is read.
  - **Blacklist** — who may not, **even inside the whitelist**: one address
    or a range carved out of an allowed one. Default: empty. **Blacklist
    wins**, whatever the order.
  - **An entry** is one of:
    - `network` — every private address: `10.0.0.0/8`, `172.16.0.0/12`,
      `192.168.0.0/16`, `169.254.0.0/16`, Tailscale's `100.64.0.0/10`,
      IPv6 `fc00::/7` and `fe80::/10`;
    - `*` — every address, the internet included (the page warns: "anyone
      who can reach port 8788 can use this PC as a proxy");
    - one address: `192.168.0.230`, `fd7a::12`;
    - a block: `192.168.0.0/24`;
    - a span: `192.168.0.100-192.168.0.150`.
    One per line; a line that is none of these is refused on Save, naming
    the line. An IPv4 caller reaching an IPv6 socket (`::ffff:192.168.0.5`)
    is matched as `192.168.0.5`.
  - **Examples**:
    - whitelist `network`, blacklist `192.168.0.77` — everyone on the LAN
      but that one PC;
    - whitelist `192.168.0.0/24`, blacklist `192.168.0.100-192.168.0.150`
      — that subnet but not that span;
    - whitelist `*`, blacklist `203.0.113.0/24` — everyone, but not that
      block.
  - **An empty whitelist** lets nobody in; the page says so ("Whitelist is
    empty: nobody can connect") rather than refusing to save.
  - **Changes apply at once** to new connections; one already open is left
    to finish (Recent marks it).
- **Never to this machine**: a request to `127.0.0.1:8787` would reach the
  agent as a local caller and pass its network guard (D210). So a target
  that resolves to loopback, any of this PC's own addresses, link-local
  (`169.254.*`, `fe80::`) or `0.0.0.0` is refused — checked on the address
  it resolves to and connects to, not the name, so a DNS answer cannot
  steer around it. Other LAN machines are allowed (that is what a proxy is
  for); there is no box to refuse them (2026-12-06: "no need").
- **Ports**: **Allow any port** is ticked by default (2026-12-06), so SSH,
  mail and the like work through it too; unticked, only 80 and 443.
- **Limits**: 64 connections at once, 10 per client; an idle tunnel closes
  after 5 minutes.
- **What it keeps**: the last 50 connections in memory (when, who, kind,
  host:port, bytes each way, how it ended) for the page. Never a URL path,
  header or body. Started, stopped and refused connections are logged with
  the same fields.
- **Chained**: Part B's AIDA may itself use Part A, so its connections go
  out through its own upstream proxy. Incoming relays raw connections, not
  `fetch` requests, so the dispatcher cannot carry them: it opens each one
  through the upstream itself — an HTTP `CONNECT` client for an HTTP or
  HTTPS upstream, the SOCKS5 client for a SOCKS one (both in
  `agent/src/net/`, shared with Part A's SOCKS `connect`); a plain
  `http://` request is sent through the upstream as one `CONNECT` tunnel
  too. Outgoing's No-proxy list applies: a target on it goes direct. The
  "never to this machine" check is made before, on the name's address as
  this PC resolves it (and again for `socks5`; with `socks5h` the
  upstream resolves, so the name is checked here first).

## Firewall for 8788

### Windows

Asked: "auto add firewall to 8788?". Yes, at switch-on, with one Windows
prompt.

- **Why it is needed**: Windows Defender Firewall drops inbound
  connections to `node.exe` unless a rule allows them. The first time
  `node.exe` listens on the LAN, Windows asks once (the "allow `node.exe`"
  dialog the web panel's set-up already mentions); a program rule made
  there allows *every* port node opens, and Cancel there leaves a *block*
  rule.
- **Not silent**: a firewall rule needs an administrator. The agent runs as
  you, so it asks Windows to run one command elevated, and Windows shows
  its own UAC prompt (Yes / No). Nothing is changed without that Yes.
- **When**: switching **Incoming** on with no AIDA rule asks for it; so does
  a change of port or whitelist (the rule is replaced to match). The
  blacklist is AIDA's own: a change there needs no prompt and applies at
  once.
  Switching Incoming off asks to remove it. **Add rule** / **Remove rule**
  on the page do the same by hand. No answers No: the proxy still starts,
  and the page says the firewall may drop connections.
- **The rule**, narrow on purpose:
  ```powershell
  New-NetFirewallRule -DisplayName "AIDA proxy (8788)" -Group "AIDA" `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8788 `
    -RemoteAddress <the whitelist> -Profile Private -Program "<node.exe in use>"
  ```
  `<the whitelist>` as Windows writes it: `network` becomes the private
  blocks (`10.0.0.0/8,172.16.0.0/12,…`), `*` becomes `Any`, an address,
  block or span goes as it is (Windows takes all three). TCP 8788 only,
  only from the whitelist, only on **Private**
  networks (a café's Wi-Fi is Public), only for the `node.exe` the agent
  runs on. Found again by its group `AIDA`, never by guessing at other rules.
- **What the page reads** (`Get-NetFirewallRule`, no administrator needed):
  - "Firewall: open to the whitelist on Private networks (rule AIDA proxy
    (8788))";
  - "Firewall: the rule is for an older whitelist. [Update rule]";
  - "Firewall: no rule — connections may be dropped. [Add rule]";
  - "Firewall: `node.exe` is **blocked** on Private networks (a Cancel on
    Windows' prompt) — a block wins over any allow, so the rule cannot open
    it. Remove the block in Windows Defender Firewall → Allowed apps";
  - "Firewall: `node.exe` is allowed on every port (from the 8787 prompt) —
    8788 is open without AIDA's rule; AIDA's own lists still decide who
    is served";
  - "This network is Public: the rule is for Private networks only. Mark it
    Private in Windows' network settings."
- **Linux**: not changed by AIDA; the page shows the line to run,
  for `ufw` (Ubuntu, Debian) one `sudo ufw allow from <entry> to any port
  8788 proto tcp` per whitelist block (a span written as the blocks that
  cover it; `*` as `sudo ufw allow 8788/tcp`); for `firewalld` (Fedora,
  RHEL) one `sudo firewall-cmd --permanent --add-rich-rule='rule family=ipv4
  source address=<block> port port=8788 protocol=tcp accept'` per block
  (`*` as `--add-port=8788/tcp`), then `sudo firewall-cmd --reload`. The
  page shows the one whose command it finds.

### macOS

Asked: "how about mac?". macOS has a different firewall: it allows or
blocks **programs**, not ports or addresses.

- **What it is**: the Application Firewall (System Settings → Network →
  Firewall). **Off by default.** When on, by default it lets signed
  software accept connections — and the Node that `install-mac.sh` installs
  (nodejs.org's `.pkg`, `/usr/local/bin/node`) is signed, so most Macs need
  nothing. An unsigned `node` (built locally, some package managers) gets
  macOS' own "Do you want the application node to accept incoming network
  connections?" on first listen.
- **What the page reads** (`socketfilterfw --getglobalstate`,
  `--getblockall`, `--getallowsigned`, `--getappblocked <node>`, no
  password needed):
  - "macOS firewall is off: 8788 is reachable on the network; AIDA's
    whitelist and blacklist decide who is served";
  - "macOS firewall is on and lets `node` in" (signed, or listed allowed);
  - "macOS firewall blocks `node`. [Allow node]";
  - "macOS firewall blocks all incoming connections — no program can be let
    in while that is on. Turn it off in System Settings → Network →
    Firewall → Options".
- **Allow node**: asks macOS to run, as administrator,
  `socketfilterfw --add <node>` then `--unblockapp <node>`, through
  `osascript … with administrator privileges` — macOS shows its own password
  / Touch ID prompt, the Mac's UAC. Asked automatically at switch-on only
  when the page would say "blocks `node`"; otherwise nothing to do. Cancel
  leaves the proxy running and says so.
- **No port or address rule**: the Application Firewall cannot name 8788 or
  `192.168.0.230`, and letting `node` in lets in every port it listens on
  (8787 too, which the remote guard still holds to the web panel, D210).
  So on a Mac, **AIDA's whitelist and blacklist are the fence**.
  `pf` could filter by port and address, but it is off by default, its
  rules are rewritten by macOS updates, and a wrong one can cut the Mac off
  the network: not used.
- **Local Network permission (macOS 15 and later)** — the bigger catch, and
  for **outgoing**, not incoming: a program reaching a LAN address
  (`192.168.0.230`, Part A's proxy; or Part B forwarding to another LAN
  machine) needs **Local Network** permission, granted to whatever started
  AIDA (Terminal, iTerm, VS Code). macOS asks once ("… would like to find
  and connect to devices on your local network"); refused, connections
  fail with `EHOSTUNREACH` ("No route to host"). AIDA cannot grant it; it
  says it: "macOS kept AIDA off the local network: System Settings →
  Privacy & Security → Local Network → turn on Terminal", on Check and on
  a failed request, instead of a bare error.
- **After a Node update**: the new `.pkg` is signed by the same developer,
  so "lets signed software in" still covers it; a hand-allowed unsigned
  `node` at a new path shows "blocks `node`" again.

### Both

- **Tests never run it**: the elevated command goes through a seam the
  tests replace; no test or probe raises a UAC prompt or a macOS password
  prompt, or touches either firewall.

## The example

```
PC A — AIDA, Part A: socks5h://192.168.0.230:8788
  → PC 192.168.0.230 — AIDA, Part B: on (PC A is on its network)
     → www.google.com
```

Each part works alone too: Part A with any proxy (Squid, a company proxy,
an SSH `-D` tunnel), Part B for any browser or OS on the other PC.

## Manage → Net Proxy

A new tab after Debugging Ports: `Chat List · Scheduler List · Files ·
Memory · Image · Debugging Ports · Net Proxy` (2026-12-06: "[Proxy] ->
[Net Proxy]"). Read again on each open and after
each save.

```
┌ Manage ───────────────────────────────────────────────────────────────┐
│ Chat List  Scheduler List  Files  Memory  Image  Debugging Ports      │
│ [Net Proxy]                                                           │
├───────────────────────────────────────────────────────────────────────┤
│ Outgoing — AIDA's own requests through a proxy              [ On  ●○] │
│                                                                       │
│   Kind      [ SOCKS5 (names resolved by the proxy) ▾ ]                │
│             HTTP · HTTPS · SOCKS5 · SOCKS5 (names by the proxy)       │
│   Address   [ 192.168.0.230        ] : [ 8788 ]                       │
│   [ ] Also for commands it runs (shell) — only commands that read     │
│       HTTP_PROXY / HTTPS_PROXY (git over HTTPS, npm, pip, curl);      │
│       some take an HTTP proxy only, not SOCKS                         │
│   No proxy for                                                        │
│             [ localhost, 127.0.0.0/8, ::1, 10.0.0.0/8,             ]  │
│             [ 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16,       ]  │
│             [ 100.64.0.0/10, fc00::/7, fe80::/10, .local           ]  │
│                                                                       │
│   [Save]  [Check]   ✓ through 192.168.0.230:8788 · 204 · 182 ms       │
│   Applies to: models, sign-ins, model lists, downloads, skill         │
│   installs, agy (HTTP and SOCKS5, tested). Not Chrome or the          │
│   extension.                                                          │
├───────────────────────────────────────────────────────────────────────┤
│ Incoming — this PC as a proxy for other PCs                 [ Off ○●] │
│                                                                       │
│   Listen on [ every address ▾ ] : [ 8788 ]   HTTP and SOCKS5          │
│   Whitelist — who may connect; anyone else is blocked                 │
│             [ network                                            ]    │
│             [                                                    ]    │
│             network = every private address (LAN, Wi-Fi,             │
│             Tailscale) · * = every address · 192.168.0.5 ·            │
│             192.168.0.0/24 · 192.168.0.100-192.168.0.150              │
│   Blacklist — blocked even when the whitelist lets them in            │
│             [ 192.168.0.77                                       ]    │
│             [ 192.168.0.100-192.168.0.150                        ]    │
│   [✓] Allow any port (unticked: 80 and 443 only)                      │
│                                                                       │
│   [Save]                                                              │
│   Firewall: open to the whitelist on Private networks                 │
│             (rule "AIDA proxy (8788)")          [Remove rule]         │
│   On the other PC, set its proxy to:                                  │
│     HTTP    192.168.0.12 : 8788   (no login)                          │
│     SOCKS5  192.168.0.12 : 8788   (no login)                          │
│                                                                       │
│   Recent · 3 now open                                                 │
│   10:42:07  192.168.0.230  SOCKS5  www.google.com:443   ↑2.1k ↓48k  open │
│   10:41:55  192.168.0.230  HTTP    www.google.com:443   ↑1.8k ↓31k  closed │
│   10:40:31  192.168.0.77   —       —                    refused: blacklist │
│   10:40:12  203.0.113.9    —       —                    refused: not in whitelist │
│   10:39:58  192.168.0.230  HTTP    127.0.0.1:8787       refused: this PC │
└───────────────────────────────────────────────────────────────────────┘
```

- **The address to type on the other PC** is this PC's LAN addresses, as the
  agent's start-up lines list them for the web panel.
- **From the web panel on another machine** (D210): the tab is shown
  read-only, and its controls say "Change this on the PC AIDA runs on".
  Turning a proxy on, or pointing AIDA's traffic somewhere else, is a
  change only this PC makes (the `/net-proxy` routes join `LOCAL_ONLY` for changes).
- **Recent** updates while the tab is open (an `activity`-style frame), the
  newest first.

## Storage and routes

- **`.aida/net-proxy.json`**, mode 0600 (no secrets in it now, but it decides
  where AIDA's traffic goes and who may use this PC as a proxy):
  ```json
  { "out": { "on": true, "kind": "socks5h", "host": "192.168.0.230", "port": 8788,
             "noProxy": ["localhost", "…"], "shell": false },
    "in":  { "on": false, "listen": "0.0.0.0", "port": 8788,
             "whitelist": ["network"], "blacklist": ["192.168.0.77"],
             "anyPort": true } }
  ```
  Not in `config.json`.
- **Routes** (loopback only for changes):
  - `GET /net-proxy` — both halves, Incoming's addresses to type and whether
    it is listening;
  - `PUT /net-proxy/out`, `PUT /net-proxy/in` — save; Incoming starts or stops its
    listener at once;
  - `POST /net-proxy/out/check` — the Check;
  - `GET /net-proxy/in/recent` — the Recent list.
- **At start**: Outgoing applied before the first provider is built;
  Incoming listening if on. A port already taken is said on the page and in
  the log, and the agent starts anyway.

## Checks, when built

- **Outgoing** (all against local test servers, nothing on the internet):
  an HTTP proxy, an HTTPS proxy and a SOCKS5 proxy each see a provider's
  request with the proxy on and none with it off; `socks5h` sends the name,
  `socks5` the address; a proxy that asks for a login is said as that
  (HTTP 407, SOCKS5 no acceptable method); nothing on the
  No-proxy list goes through; a swap mid-stream leaves the stream alone;
  agy gets the variables, in Go's form, `socks5://` for SOCKS; a shell
  command gets them only with the box ticked (`curl` and `git` over HTTPS
  through a local test proxy, ticked and not); an Electron app gets none
  (the agent's own environment unchanged); the `fetch`
  wrapper: a client built before a switch follows it, off gives back
  Node's own `fetch`; an address that is this PC's own Incoming refused on
  Save and on switching Incoming on; this PC's own `HTTPS_PROXY` left alone
  with Outgoing off (AIDA direct, agy keeps it) and replaced with it on; a
  Tailscale or IPv6 private endpoint direct.
- **agy through a proxy**: done before building (section agy above);
  rerun once Outgoing is built, AIDA's own settings giving agy its
  variables — again real turns on your account, so again with your OK.
- **Incoming**: the lists — `network` serves each private block and
  closes a public address; `*` serves both; one address, a block and a
  span each match their edges and not one past; a blacklisted address or
  span inside an allowed block closed; blacklist wins over `*`; an empty
  whitelist closes everyone; `::ffff:` callers matched as IPv4; a bad line
  refused on Save, named; a change applied to the next connection, not
  one open. Then a SOCKS5 client offering only a login method
  refused, one offering "no login" served; `127.0.0.1:8787`, this PC's own LAN
  address and a name that resolves to loopback refused; port 22 served by
  default and refused with Allow any port unticked; HTTP `CONNECT`, plain HTTP and SOCKS5 each reach a
  local test server; limits and idle close; Recent holds hosts, never
  paths.
- **Both**: two throwaway agents on this PC, A's Outgoing pointed at B's
  Incoming over SOCKS5 and HTTP, a stub provider's request travelling
  through B, and B's Incoming chained to a third local proxy (HTTP and
  SOCKS5 upstream) with a target on B's No-proxy list going direct; the
  panel in headless Chrome showing Manage → Net Proxy, Save,
  Check against a local target, Recent filling in.
- **Firewall**: with the seam, switch-on asks for the rule once with the
  port, addresses, profile and program above; a port or list change
  replaces it; switch-off removes it; No leaves the proxy running and says
  so; each status line from made-up `Get-NetFirewallRule` answers (none,
  ours (the private ranges), node blocked, node allowed everywhere, Public
  network), the Linux line for `ufw` and for `firewalld`, and from
  made-up `socketfilterfw` answers (off, on and signed, node blocked, block
  all); `EHOSTUNREACH` said as the Local Network permission.
- **Not without an OK**: a Check against google.com, a real provider
  through a proxy, or the real firewall (the UAC prompt is yours to
  answer, so that is a CHECKLIST item).
- **CHECKLIST**: switch Incoming on, answer Yes to Windows' prompt, see the
  rule in Windows Defender Firewall; then from another PC on your network,
  set
  the browser's proxy to this PC and open `www.google.com`, over HTTP and
  over SOCKS5. On a Mac, if there is one: the firewall line, Allow node,
  and Part A to a LAN proxy with Local Network on and off.
- **Where the code goes**: `agent/src/net/` (outgoing, incoming, socks5,
  firewall). Not the repo's `proxy/` folder, which is the mitmproxy capture
  tool for the traffic-capture skill and stays as it is.
- **Docs**: README (a Net Proxy section), SUMMARIZE, PLAN.

## Open

Nothing.

## Decided

- **Outgoing applies to everything the agent sends** (2026-12-06, the
  recommended answer, taken with "both plan need to proceed to
  development"): one proxy for every provider, key, sign-in and download;
  no choice per provider or key.

- **`undici`** is added as a dependency (2026-12-06: "undici@6 dependency
  is OK"), **with its own `fetch`** behind a wrapper, so it need not match
  the undici inside Node (2026-12-06: "use recommendations", after Node
  20+ and the installers' current LTS were found to vary).
- **The code goes in `agent/src/net/`** (2026-12-06), not the repo's
  `proxy/` folder.
- **No user or password**, Outgoing or Incoming (2026-12-06: "no need
  username and password, only the on off will do").
- **Incoming: a whitelist, default everyone on the network, and a
  blacklist** (2026-12-06: "allow everyone in network", then "need a
  whitelist, default is all on the network, support * = all ips; else
  block; blacklist too; in a whitelist range, 1 specific ip can be block
  or specific range can be block"). Blacklist wins.
- **Outgoing is `fetch` + agy, and shell commands with a box** (2026-12-06:
  "fetch + agy for outgoing correct", then "need too for only commands
  that read the proxy settings"): the box is off by default; with it
  ticked, commands that read `HTTP_PROXY` / `HTTPS_PROXY` go through the
  proxy, others stay direct. The variables are added to agy and those
  commands as they start, never on the agent itself, so the Electron apps
  and Chrome never see them.
- **Not to itself**: Outgoing may not point at this PC's own Incoming
  (2026-12-06).
- **Proxy variables already set** on this PC: kept with Outgoing off,
  replaced with it on (2026-12-06).
- **No proxy for** starts as Incoming's `network` blocks, Tailscale and
  IPv6 included (2026-12-06).
- **Incoming ports and LAN** (2026-12-06: "Allow any port (default
  tick)"; "Refuse the LAN too … no need"): any port by default; no box to
  refuse LAN targets. This PC itself is still always refused.
- **Left on their own network, not proxied** (2026-12-06: "no need proxy for
  them"): a subscription's sign-in page in Chrome, Relay's web chats, and
  the Electron apps. They go through Chrome's or the app's own network, as
  now; AIDA changes nothing there and the page does not offer to. AIDA's
  own part of a sign-in (the token exchange and every refresh) is the
  agent's `fetch`, so it does follow Outgoing.
- **Covered by Outgoing**: every Sub (Codex, Claude, Antigravity,
  Antigravity CLI through the agent's `fetch`; agy through its environment,
  tested), every Key (OpenAI, Google AI Studio, OpenRouter), every API
  endpoint on the internet (the Anthropic SDK uses the global `fetch` too),
  pictures, speech, model lists, local model downloads. An endpoint on this
  PC or the LAN stays direct by the No-proxy list.

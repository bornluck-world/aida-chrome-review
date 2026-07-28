# AIDA — Decisions

Settled decisions, moved out of `PLAN.md` so that file stays a working document.

**Convention:** open questions and unbuilt work live in `PLAN.md`. Once something is decided or done, it moves here with its rationale and is removed there. Reopening a decision means editing this file, not silently doing something else.

| # | Decision | Date |
| --- | --- | --- |
| [D1](#d1) | Local HTTP agent, not Chrome Native Messaging | 2026-07-28 |
| [D2](#d2) | Agent-with-approval, not propose-only chat | 2026-07-28 |
| [D3](#d3) | Two front-ends: extension + local web portal | 2026-07-28 |
| [D4](#d4) | Execution off by default; `approve` is the working mode | 2026-07-28 |
| [D5](#d5) | Baton-passed duplex, not free-running | 2026-07-28 |
| [D6](#d6) | Stateless workers — spawn per turn | 2026-07-28 |
| [D7](#d7) | Browser tools scoped per peer; Codex gets none | 2026-07-28 |
| [D8](#d8) | Scope fixed at 15 cases, 4 families | 2026-07-28 |
| [D9](#d9) | Web bridge build order: D3 → D1 → D4 | 2026-07-28 |
| [D10](#d10) | Explicitly out of scope | 2026-07-28 |

---

## D1
### Local HTTP agent, not Chrome Native Messaging

A Chrome extension can't spawn a process, so something local has to. Two ways to reach it.

**Chosen:** a Node/Express server on `127.0.0.1`.

**Rejected:** Chrome Native Messaging — the "official" browser→process path, but stdio-only (no streaming HTTP, awkward for concurrent jobs), requires a registry-installed manifest per browser, and is reachable only by the extension.

**Why:** easier to build, debuggable with `curl`, and reusable later from a CLI or another client. The cost is a listening port, which is what makes §6 of the plan non-negotiable rather than nice-to-have.

## D2
### Agent-with-approval, not propose-only chat

**Chosen:** AIDA decides and executes within a policy. The human *gates*; they don't author.

**Rejected:** propose-only — AIDA suggests commands, the user copies and runs them.

**Why:** propose-only pushes the work back to the human and makes the shell integration decorative. Gating preserves human control at the point that matters (before execution) without making the user the transport. Consequence: the approval UI is core product, not a debug affordance.

## D3
### Two front-ends: Chrome extension + local web portal

**Chosen:** the agent serves a web UI on its own port *in addition to* the extension side panel. Shared UI components, two shells.

**Why:** the panel dies with the browser profile and can't be reached from elsewhere on the box; the portal survives independently, needs no extension installed, and is the natural home for long-running conversation controls. The panel keeps what the portal structurally can't have — page access.

**Consequences:** the origin allowlist holds exactly two entries. A cookie session introduces CSRF, which a bearer-only API did not have — hence the CSRF token and `SameSite=Strict`. The portal is a second *shell*, not new cases; the count stays at 15.

**Do not** relax the origin check to make the portal work. That is the tempting shortcut and it is the wrong one.

## D4
### Execution off by default; `approve` is the working mode

**Chosen:** `off` | `approve` | `allowlist`, defaulting to `off`. MCP-origin execution is a *separate* flag that cannot be set weaker than the local one.

**Rejected:** a blocklist of dangerous commands. On a language with `Invoke-Expression` and encoded commands, a blocklist is decoration.

**Why:** page content flows into the same context that proposes commands, so prompt injection — not user error — is the realistic threat. Being comfortable with `allowlist` in your own side panel is not consent for an external agent to run commands unattended.

## D5
### Baton-passed duplex, not free-running

**Chosen:** exactly one side holds the turn; AIDA hands it over on `post()`.

**Rejected:** both agents active concurrently.

**Why:** two agents writing one filesystem is a merge-conflict problem wearing an AI costume. Baton is serializable, debuggable, and sufficient for every case that motivated duplex.

## D6
### Stateless workers — spawn per turn

**Chosen:** spawn the worker per turn (`codex exec`, `claude -p`); it works, reports, exits.

**Rejected:** a long-lived worker session held across turns.

**Why:** three things fall out of it at once — resume works (nothing to preserve; re-spawn with the transcript), stop is enforceable (AIDA owns the PID), and idle polling costs nothing. A long-lived session survives none of a pause of real duration: process gone, context gone.

## D7
### Browser tools scoped per peer; Codex gets none

**Chosen:** tools registered per session identity, not globally. Codex/GPT peers get shell (stricter policy) and no browser access.

**Why:** one Chrome, one profile, one cookie jar. There is no way to scope "may read GitHub but not Gmail" while sharing a profile — cookies don't work that way. Browser tools carry the user's full logged-in authority, so the only real control is *who gets them at all*.

This is a decision, not an oversight. Supporting measures: dedicated Chrome profile, origin allowlist on browser tools, read-only by default, never expose cookies as a tool, strip credential-shaped material before page content enters a transcript.

## D8
### Scope fixed at 15 cases, 4 families

A standalone, B MCP server, C orchestration, D web bridge. Catalogued in `PLAN.md` §13.

**Why fixed:** they're ~5 mechanisms wearing different hats — side-panel chat, MCP server, process spawn, broker state machine, DOM bridge. Naming the set prevents the case count from drifting every time a new topology comes up; new topologies should map onto an existing mechanism or justify a new one.

## D9
### Web bridge build order: D3 → D1 → D4

**Why this order:**

- **D3** (Claude → AIDA → ChatGPT web) is least fragile — AIDA drives, so there's no marker convention to drift and no tolerant parser to write. Also the one case in family D where Claude Desktop works, because Claude is the *caller*.
- **D1** adds the marker protocol, which is the fragile part.
- **D4** adds a second DOM surface — best control model of anything in the plan, worst durability.

## D10
### Explicitly out of scope

| Excluded | Reason |
| --- | --- |
| Free-running concurrent duplex | See [D5](#d5) |
| Multi-user | Static token assumes one machine, one person. Multi-user means real sessions. |
| Delegation depth > 1 | Loop protection — workers cannot delegate onward |
| Driving Claude Desktop programmatically | Not possible. It can call out; it cannot be made to take a turn. Use Claude Code. |

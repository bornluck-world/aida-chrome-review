# proxy/

`capture.mjs` records the HTTP and HTTPS traffic of anything running on this
machine, through [mitmproxy](https://mitmproxy.org). It is the counterpart of
`cdp/` — machinery the repository ships so a skill can be a page of instructions
rather than a program. The skill that drives it is `skills/traffic-capture`.

**The skill is off by default.** It has no `auto` block, so no model switches it
on by being capable enough — using it puts a certificate authority in the user's
trust store, and that is not a capability to acquire by accident. Tick it on a
conversation's Skills tab to use it there, or name `traffic-capture` in
`config.skills.chat` to have it everywhere. The helper below is a command like
any other and needs no skill to run.

```
node proxy/capture.mjs start [--app NAME] [--hosts RE] [--system] [--for 10m] [--redact]
node proxy/capture.mjs status
node proxy/capture.mjs show [--lines 40] [--grep S]
node proxy/capture.mjs stop
```

## How it captures

**Local redirect mode** (`--mode local`) takes traffic out of the socket layer,
so a program that is already running is recorded as it stands: nothing is
restarted, no proxy setting written, no environment variable set. `--app` narrows
it to named processes; with none, it is every process on the machine. Verified
here without administrator rights.

An earlier version could only capture AIDA's own browsers, by restarting one with
`--proxy-server`. Local mode makes that `--app chrome.exe` with none of the cost,
so the browser path and the launcher pass-through it needed are both gone.

`--system` additionally points the Windows proxy setting at the capture and adds
a `regular` proxy for it to reach — a redirector listens nowhere, so there would
otherwise be no address to name. It is put back by `stop`.

## What it changes, and what undoes it

| change | undone by |
| --- | --- |
| mitmproxy's CA added to the **current user's** trust store | `stop`, the deadline, or any later command once expired |
| the Windows proxy setting (`--system` only) | the same, restored to the value read before it changed |
| a `mitmdump` process | the same |

The CA is the invasive one: until it is removed, anything it signs is trusted by
every program reading the Windows store. It is one authority, shared by every
capture and kept in `.aida/proxy-ca` — per-capture authorities collide, because
the store is keyed by subject and they are all called `mitmproxy`.

**The files hold credentials.** Bodies are recorded in full by decision, so
`Authorization` headers and cookies are in them, and nothing sweeps them.
`--redact` masks the four credential headers in `capture.log` and writes no
`flows.mitm` — a flow file cannot be redacted without an addon, and a
half-redacted file invites being shared.

## Notes from running it

- **Readiness is the certificate, not a port.** A local redirector has no
  listener, so probing one reported failure while mitmproxy ran perfectly. Every
  mode writes its CA at startup, which is the signal used. The log cannot be:
  writing to a file, mitmdump block buffers, so its first lines take seconds to
  reach disk.
- **The proxy is spawned detached and the deadline is checked by every command.**
  Spawned plainly it dies with the shell that started the capture — measured —
  and a watchdog spawned the same way can die too. A trusted CA left in the store
  is not something to leave to one process.
- Some clients carry their own trust store and ignore Windows': Node, Python
  `requests`, MSYS curl. They fail TLS while captured rather than being recorded.
- Tests: `agent/test/traffic-capture.test.js`.

## Restoring by hand

`state.json` in the capture directory records what was changed. If everything
else has gone, `certutil -user -delstore Root mitmproxy` removes the authority,
and the proxy setting is under
`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`.

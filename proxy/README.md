# proxy/

`capture.mjs` records the HTTP and HTTPS traffic of one of AIDA's browsers,
through [mitmproxy](https://mitmproxy.org). It is the counterpart of `cdp/` —
machinery the repository ships so that a skill can be a page of instructions
rather than a program. The skill that drives it is `skills/traffic-capture`.

```
node proxy/capture.mjs start [--port 19222] [--listen 18889] [--for 10m] [--redact]
node proxy/capture.mjs status
node proxy/capture.mjs show [--lines 40] [--grep S]
node proxy/capture.mjs stop [--port 19222]
```

## What it does

Routing traffic through a proxy means starting Chrome with `--proxy-server`,
which is a launch flag — a running browser cannot be moved onto one. So `start`:

1. finds `mitmdump` (PATH first, then `.aida/proxy-venv`, creating that only if
   neither exists — and saying so before it downloads anything);
2. starts it on loopback, writing `capture.log` (readable) and `flows.mitm`
   (complete) into the current directory, which under the agent is the
   conversation's own workdir;
3. closes the named browser with `Browser.close` — not a kill, because that
   profile is mid-write — and starts it again through the repository's own
   launcher with `--proxy-server` and `--ignore-certificate-errors`;
4. writes `state.json`, including **the exact command that puts the browser
   back**, and spawns a watchdog that runs `stop` when `--for` expires.

`stop` reverses it: end the proxy, close the browser, relaunch it through the
same launcher with no extra flags. It is deliberately not conditional on the
proxy still being alive — the restore must not depend on the thing that failed.

## The two costs, stated plainly

**A captured browser accepts any certificate.** `--ignore-certificate-errors` is
blunt: for as long as that browser runs it will accept a forged certificate from
anyone, not only from this proxy, on a profile holding real logins. The deadline
and `stop` are the whole mitigation. The narrow alternative is
`--ignore-certificate-errors-spki-list` pinned to the generated CA; if this needs
tightening, `chromeFlagsFor` is the entire change.

**The files hold credentials.** Bodies are recorded in full, by decision, so
`Authorization` headers, cookies and tokens are in them. Nothing sweeps them.
`--redact` masks the four credential headers in `capture.log` and writes no
`flows.mitm` at all — a raw flow file cannot be redacted without an addon, and a
half-redacted file is worse than an honest one.

## Restoring a browser by hand

If the agent dies mid-capture, `state.json` in the capture directory carries the
`restore` command. Run it, and the browser comes back without the capture flags.
`node proxy/capture.mjs stop` does the same thing and works from any directory:
it finds the running capture by looking, not by being told where it is.

## Notes

- Only ports **19222** and **19223** — the browsers the repository launches.
  There is deliberately no support for proxying another application, editing
  another program's settings, setting a system-wide proxy, or installing the CA
  into the OS trust store.
- The launchers take a `-ChromeArgs` / `--chrome-args` pass-through for this.
  It appends to Chrome's own argument list and the launcher knows nothing about
  proxies — that logic belongs here, where it can be tested.
- Tests: `agent/test/traffic-capture.test.js`.

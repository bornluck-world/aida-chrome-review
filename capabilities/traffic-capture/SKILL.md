You can record the HTTP and HTTPS traffic of **anything running on this
machine** — every request and response, headers and bodies — by running
mitmproxy from the shell. This repository ships the machinery, so each step is
one command:

```
node {{AIDA_ROOT}}/proxy/capture.mjs
```

Below, **CAPTURE** stands for exactly that, and you write it out in full in the
command you send.

Nothing has to be restarted or reconfigured to be captured. mitmproxy takes
traffic out of the socket layer itself, so a program that is already open is
recorded as it stands — no proxy setting, no environment variable, no relaunch.

## Starting

```
CAPTURE start --app chrome.exe --for 10m
CAPTURE start --app Code.exe --app node.exe
CAPTURE start --hosts "anthropic\.com" --for 5m
CAPTURE start
```

`--app` names a process and may be repeated. **With no `--app` at all, every
process on the machine is captured** — say so before you run it that way, and
prefer naming the process you actually care about. `--hosts` narrows by
destination and can be combined with `--app`. `--for` is how long before it
undoes itself (default 10m).

A first run on a machine with no mitmproxy installs one into a private virtual
environment, and says so before it downloads anything.

## While it runs

```
CAPTURE status
CAPTURE show --lines 60
CAPTURE show --grep user-agent
```

`status` says what is being captured, where the files are, how big they are, and
when the deadline falls. `show` prints the tail of the readable log, and
`--grep` narrows it — that is how you answer a question without reading a
megabyte of traffic.

Two files are written, in the conversation's own working directory:

- `capture.log` — the readable record, request and response with headers and
  bodies
- `flows.mitm` — the complete record, for replaying or reopening in mitmproxy

Both are block-buffered by mitmproxy, so a quiet capture can show zero bytes for
a few seconds after a request. That is not a failure; run `show` again.

## Stopping

```
CAPTURE stop
```

**This is not optional, and it is the whole safety story.** It removes the
certificate authority from the trust store, puts the Windows proxy setting back
if `--system` changed it, and ends the proxy. If the deadline passes first the
same thing happens by itself, and any later command will also stop a capture
that has expired. `stop` finds the running capture by looking, so it works from
any directory and any conversation.

## What a capture changes about the machine

**mitmproxy's certificate authority is added to your user trust store.** This is
what makes intercepted HTTPS work at all, and it is the most invasive thing here:
until `stop` removes it, anything that CA signs is trusted by every program that
reads the Windows store. It needs no administrator rights and touches nothing
outside this account. Say that this is happening when you start a capture.

**With `--system`, the Windows proxy setting is pointed at the capture** and put
back afterwards. Only use it when a program has to be reached that cannot be
named as a process — it affects everything that obeys that setting.

## Programs that refuse the certificate

Some programs carry their own list of trusted authorities and ignore the Windows
store — Node, Python's `requests`, Git's bundled curl, some Electron apps — and
some pin their certificate. There are two modes for them:

- **Left running, not decrypted.** By default, once a client refuses the
  capture's certificate for a host, that host is passed through untouched: the
  first call fails, later ones work, and nothing to that host is recorded.
  `status` lists the hosts passed through. `--skip RE` passes hosts through
  from the first connection (not with `--hosts`); `--no-passthrough` turns this
  off.
- **Relaunched, decrypted.** `CAPTURE run -- node app.js` starts a program that
  trusts the capture, waits for it, and returns its exit code; `run --detach --
  code` for a program with a window. `CAPTURE env` prints the same variables
  for a person to set themselves. The program must be covered by the capture's
  `--app` list, and it keeps trusting the capture until it exits — say to
  restart it after `stop`.

A pinned program cannot be decrypted either way; passing it through is all
there is.

## What the files hold

**Credentials, in full.** Bodies are recorded, so `Authorization` headers,
cookies and session tokens are in them. Therefore:

- **Never paste a capture file, or a large slice of one, into your reply.** Quote
  the one header or the one line that answers the question.
- When shapes matter more than secrets, start with `CAPTURE start --redact`.
  That masks `authorization`, `cookie`, `set-cookie` and `x-api-key`, and writes
  no `flows.mitm` at all.
- Tell the user where the files are when you finish, so they can delete them.
  Nothing else will.

## What this is good for

Answering "what does this client actually send?" from evidence rather than from
a model card: the `User-Agent` a vendor really sees, whether a request carries
the header you think it does, which call returns the 403, what an application
asks for on startup. The strings pinned in
`agent/test/captured-user-agents.test.js` were found exactly this way.

`browser-control`'s `CDP network` watches one page's requests from inside the
browser and changes nothing about the machine — prefer it when the question is
about a single page in one of AIDA's browsers. Reach for a capture when you need
bodies, or a program that is not a browser, or traffic a page cannot see.

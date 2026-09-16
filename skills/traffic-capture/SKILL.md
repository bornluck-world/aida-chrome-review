You can record the HTTP and HTTPS traffic of one of the user's AIDA browsers —
every request and response, headers and bodies — by running mitmproxy from the
shell. This repository ships the machinery, so each step is one command:

```
node {{AIDA_ROOT}}/proxy/capture.mjs
```

Below, **CAPTURE** stands for exactly that, and you write it out in full in the
command you send.

**Only the AIDA browsers can be captured**, the ones on ports **19222** and
**19223**. Routing traffic means starting Chrome with `--proxy-server`, which is
a launch flag — a browser that is already running cannot be moved onto a proxy.
So starting a capture **restarts that browser**. Its logins are on the profile
and survive; **its open tabs do not**. Say which instance you are about to
restart, and wait for the user to agree, before you start one.

There is no way here to capture anything else — not another application, not the
whole machine. If the user asks for that, say so rather than improvising a
system proxy or editing another program's settings.

## Starting

```
CAPTURE start --port 19223 --for 10m
```

`--port` picks the browser (default 19222). `--for` is how long before it stops
itself (default 10m; `30s`, `2h` also work). `--listen` moves the proxy off
18889 if something else has it.

It prints where the files are going and when it will stop. First run on a
machine with no mitmproxy installs one into a private virtual environment, and
says so before it downloads anything.

## While it runs

```
CAPTURE status
CAPTURE show --lines 60
CAPTURE show --grep user-agent
```

`status` is where the files are, how big they are, and when the deadline falls.
`show` prints the tail of the readable log; `--grep` narrows it to lines
containing a string, which is how you answer a question without reading a
megabyte of traffic.

Two files are written, in the conversation's own working directory:

- `capture.log` — the readable record, request and response with headers and
  bodies
- `flows.mitm` — the complete record, for replaying or reopening in mitmproxy

## Stopping

```
CAPTURE stop --port 19223
```

**This is not optional.** It ends the proxy and restarts the browser without the
capture flags. The capture files are kept.

If the deadline passes first, the same thing happens by itself. `stop` works
from any directory and restores the browser even when the proxy has already
died.

## What a capture costs, and what it holds

**A captured browser accepts any certificate.** That is what
`--ignore-certificate-errors` does, and it is on a profile holding the user's
real logins. It is true from `start` until `stop`, and it is the reason the
deadline exists. Do not leave a capture running after you have the answer.

**The files hold credentials.** Bodies are recorded in full, so `Authorization`
headers, cookies and session tokens are in them. Therefore:

- **Never paste a capture file, or a large slice of one, into your reply.** Quote
  the one header or the one line that answers the question.
- When the user only needs shapes rather than secrets, start with
  `CAPTURE start --redact`. That masks `authorization`, `cookie`, `set-cookie`
  and `x-api-key`, and writes no `flows.mitm` at all.
- Tell the user where the files are when you finish, so they can delete them.
  Nothing else will.

## What this is good for

Answering "what does this client actually send?" from evidence instead of from a
model card: the `User-Agent` a vendor is really seeing, whether a request
carries the header you think it does, which call returns the 403, what an
extension asks for on startup. The strings pinned in
`agent/test/captured-user-agents.test.js` were found exactly this way.

`browser-control`'s `CDP network` watches one page's requests from inside the
browser and needs no restart — prefer it when the question is about a single
page's calls. Reach for a capture when you need bodies, or traffic the page
itself cannot see, or the requests an extension makes.

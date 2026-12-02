You can read the user's Chrome, change what is on a page, attach files to it,
watch the traffic a page or an extension makes, and export a site's stored
state. Chrome runs with
the DevTools Protocol enabled and this repository ships a client for it, so each
of those is one shell command.

Everywhere below, **CDP** stands for exactly this, and you write it out in full
in the command you send:

```
node {{AIDA_ROOT}}/cdp/cdp.mjs
```

**There are two browsers.** Port **19222** is the primary instance and **19223**
the second. Every command defaults to 19222; add `--port 19223` to reach the
other one. `--port` may appear anywhere in the command, and only the first one
counts. If a command reports "CDP not reachable", that browser is not running —
say so rather than retrying, and try the other port if the user did not name one.

There are eight subcommands and no others: `targets`, `active`, `eval`,
`upload`, `dismiss`, `frames`, `network`, `storage`.

## Listing what is open

```
CDP targets
```

Every target with its type, title and URL — including **extension service
workers**, which the browser's own target list leaves out. **Run this first**
whenever you are not certain which page the user means; only `page` rows can be
evaluated against.

When the user says "this page" or names nothing, ask the browser which one is in
front:

```
CDP active
```

One block per browser window: the tab the user is looking at, with its title and
URL. `targets --active` marks the same thing in the full listing — `*` for
frontmost in its window, `>` for keyboard focus.

Both of those run a probe script in **every open page** to answer. That is fine
once; do not put either in a loop.

## Reading and changing a page

```
CDP eval "<url-or-title-fragment>" "<javascript>"
```

The fragment picks the target whose URL or title contains it; when several
match, the one in front wins. Make it distinctive anyway
(`"chatgpt.com/c/6a7f"` rather than `"chat"`) — with four background tabs of one
site none is in front and the tie-break falls back to the first listed.

The JavaScript runs in the page and its value comes back as JSON. It may be an
expression, an IIFE, or a promise; a promise is awaited for you. It runs as a
**user gesture**, so things that require one work from here.

### A page is not one document

An `<iframe>` is a separate document and the top frame cannot see into it. You
do not have to think about that for a read: the expression runs in the top
frame, and **if it comes back `null` or throws, it is run again in each frame of
the page — nested frames included — until one answers**. The frame that answered
is named on the error stream, so say which one it was.

```
CDP eval "shop.example/cart" "document.querySelector('#pay').textContent"
[cdp] found in frame 2 — https://checkout.stripe.com/embedded/c1
"Pay £40.00"
```

List them when you want to know what is there:

```
CDP frames "shop.example/cart"
```

`frames` prints an index, what kind of frame it is, its name and its URL.

**Pin the frame with `--frame` when the command changes something.** The
fall-through is safe for a read and cannot be safe for every write: it treats
`null` and a thrown error as "not in this document", and `undefined` as done —
which is why `el.click()` is *not* retried elsewhere, since that is what a
completed click evaluates to. An expression that does something and *then*
throws is the case nothing can protect, so name the frame for those.

```
CDP eval "shop.example/cart" --frame 2 "document.querySelector('#pay').click()"
```

`--frame` takes the index or any fragment of the frame's URL (`--frame
checkout.stripe.com`), may appear anywhere in the command, and **fails with the
listing if it matches nothing** rather than quietly running in the top frame.
It is also the cheaper form: falling through attaches to each frame, while a hit
in the top frame costs nothing extra.

Reading:

```
CDP eval "wikipedia.org" "document.body.innerText.slice(0, 2000)"
CDP eval "wikipedia.org" "[...document.querySelectorAll('h2')].map(h => h.textContent.trim())"
```

Changing:

```
CDP eval "example.com" "(() => { document.querySelector('#search').value = 'hello'; return 'filled'; })()"
CDP eval "example.com" "(() => { document.querySelector('button.submit').click(); return 'clicked'; })()"
```

**Keep the expression in one pair of quotes.** Extra words are joined with single
spaces and the whitespace between them is collapsed, so an unquoted multi-word
expression arrives reformatted.

**`eval` has a 20-second limit.** Past that it fails with
`Runtime.evaluate timed out` and the page keeps running whatever you started.
Anything slower belongs in a promise you poll, not in one call.

`eval` reaches **pages only**. To watch an extension's service worker, use
`network` below.

## Alerts, confirms and "Leave site?"

A dialog your `eval` or `upload` opens is **answered for you**, at once and for
15 seconds after the command (a "Saved!" that comes after a request). Each
answer is printed on stderr, so read it:

```
[cdp] dialog: confirm "Delete this file?" — pressed OK
[cdp] dialog, after the last command: alert "Saved!" — pressed OK
```

The button is the one that lets your action go ahead: OK, or Leave. When that
is not what you want, say so on the command:

- `--dialog dismiss` presses Cancel (or Stay). An alert only has OK.
- `--prompt-text "..."` types into a prompt; without it, the prompt's own
  default is kept.

### When a page does not answer

**Not answering does not mean a dialog.** A page busy with a long script, or
still loading after being brought to the front, is just as silent, and it
answers once it is done. So a command that gets no answer within 3 seconds says
so on stderr and keeps waiting, up to 15 seconds:

```
[cdp] the page has not answered in 3 s; waiting up to 15 s — a busy or loading page answers late, a dialog not at all
[cdp] the page answered after 6 s: it was busy, not held by a dialog
```

If it still has not answered, the command fails with
**"the page did not answer for … seconds"**, and the rest of that message says
why, from how hard the browser is working. Do what it says for that cause:

- **"…kept a CPU core busy"**: the page is busy, not held by a dialog. Wait a
  little and run the command again. If it is still busy after two or three
  tries, the page may be stuck: ask the user whether to reload it.
- **"…and is not busy"**: nothing is running, so most likely a dialog opened
  while nothing of yours was attached (or DevTools is paused on a
  breakpoint). No command can close that one. Ask the user to look at that tab
  and close what is on it, then try again.
- **"It may be busy, still loading, or held by a dialog"**: the cause could
  not be read. Try again once after a short wait before asking the user.

Never tell the user a dialog is blocking the page unless the message says the
page is not busy, and never ask them to close a dialog you have not been told
about.

## Attaching a file to a page

```
CDP upload "<url-or-title-fragment>" --selector "<css>" <path> [<path>...]
CDP upload "<url-or-title-fragment>" --click "<css>"    <path> [<path>...]
```

**Never try to do this with `eval`.** Assigning a path to `input.value` is
forbidden by the HTML spec — a page may not state a path it was not handed — so
the expression either throws or silently does nothing, and the input stays
empty. There is no JavaScript that works.

**And never click a file input and then wait.** Clicking one opens a *Windows*
dialog, which no command here can close and which the user must then deal with
by hand. `upload` is the whole answer: the files are handed to the browser
underneath the page, the site's `change` handler fires, and the site cannot tell
this from a person picking them.

Which flag:

- **`--selector`** names the `<input type="file">` itself. Use this whenever you
  can find one — it works even when the input is hidden, which most are.
- **`--click`** names what a *person* would press. Use it when there is no input
  to select: one built only when the button is clicked, one inside a closed
  shadow root, or a site using `showOpenFilePicker()`. The chooser is
  intercepted, so no dialog appears.

```
CDP upload "gmail.com" --selector "input[type=file]" report.pdf
CDP upload "chatgpt.com" --click "[aria-label='Attach files']" chart.png notes.txt
```

**The file must exist**, and a path with nothing behind it is refused before the
browser is touched — Chrome does not check these, so a typo would otherwise
attach a file the page believes in and cannot read, surfacing a step later as
the site's own upload error. A relative path is resolved against this
conversation's folder, which is where a file you just downloaded already is.
Several paths attach several files, if the input takes them.

Afterwards, **confirm it landed** before saying it worked, and note that
attaching is not sending:

```
CDP eval "gmail.com" "[...document.querySelectorAll('[aria-label*=Attachment]')].map(e => e.textContent)"
```

If a dialog is already on screen — the user clicked something by hand, or an
older build opened one — `CDP dismiss` closes it. It only touches dialogs
belonging to Chrome, and it cancels rather than confirming, so nothing gets
picked by accident.

## Watching the traffic

```
CDP network "<url-or-title-fragment>" [--seconds N] [--filter S] [--sse] [--json]
```

What a page or an extension actually sent and received: requests, responses,
redirects, failures, server-sent events, and WebSocket frames. This is the half
`eval` cannot do — it attaches to **service workers and workers as well as
pages**, so watching AIDA's own bridge is:

```
CDP network "background.js" --filter 127.0.0.1 --sse
```

| flag | what it does |
| --- | --- |
| `--seconds N` | how long to watch. Default **30**. |
| `--filter S` | only URLs containing S. Hidden ones are still counted. |
| `--sse` | print the body of each server-sent event, ndjson line and WebSocket frame |
| `--json` | one JSON object per line, then a summary object |

**Each run is a fresh watch and nothing is kept.** There is no start/stop pair,
no background recorder, no file. So the watch has to be running *while* the
interesting thing happens — start it, then do the thing, or ask the user to.
Watching after the fact shows nothing, and it will not say so; it reports zero
requests, which reads like a page that made none.

**Do not use `--seconds 0`.** It means "until interrupted", there is no way for
you to interrupt it, and the command is killed at the five-minute limit with its
summary lost. Give a number you actually want to wait.

**`--filter` is not optional with `--sse`.** One page reload was measured at 202
requests in 12 seconds, and command output is capped — an unfiltered `--sse`
watch of a busy page spends the whole cap on traffic you did not ask about.

Three words in the summary mean specific things, and reading them as ordinary
English gets the diagnosis wrong:

- **open** is not missing. A request with no completion is a live stream — an
  SSE connection doing its job — reported with its age and message count.
- **canceled** is not failed. Navigating away cancels in-flight requests, and
  those are excluded from the failure count and from the exit code.
- a **redirect** closes the hop it replaces, because the browser reuses one
  request id across it.

The command exits non-zero when the watch saw real failures, so you can tell
without reading the output.

## Exporting a site's stored state

```
CDP storage "<url-or-title-fragment>" [--domain D] [--cookies] [--netscape] [--all]
```

Cookies, `localStorage` and `sessionStorage` for a site. Cookies are read from
the browser rather than from the page, so this returns **httpOnly** cookies —
the ones no script in the page can see.

| flag | what it does |
| --- | --- |
| `--cookies` | cookies only, and **no page has to be open** |
| `--domain D` | cookies for that domain by host rule |
| `--netscape` | a `cookies.txt`, for `curl -b`, `wget` or `yt-dlp`. Implies `--cookies`. |
| `--all` | **every cookie in the browser**, all sites |

The domain rule is a host rule, not a substring: `chatgpt.com` pulls
`auth.chatgpt.com` and a parent `.google.com` cookie, and never
`evil-chatgpt.com`.

Default output is one JSON bundle — `url`, `origin`, `cookies`, `localStorage`,
`sessionStorage`. With `--netscape` it is a tab-separated cookie file instead,
which keeps two conventions that matter: the `#HttpOnly_` prefix on the domain,
and expiry `0` for a session cookie. Drop either and `curl` ignores the one
cookie that was the point.

**These values are a live session** — whoever holds them is the signed-in user
until it expires. So when the user wants a cookie jar, write it to a file rather
than into your reply:

```
CDP storage "chatgpt.com" --netscape > jar.txt
```

That is what the flag is for, and the summary line the command prints goes to
the error stream, so the file stays clean. `--all` is every session in the
browser at once; use it when that is what was asked for, and say what it
covered.

## Elements the user has pointed at

A message may name an element like this:

```
Element [data-aida-selector="3"] on tab 8ECA227D — h2#title.price
URL: https://example.com/pricing
```

That selector is **real and exact**: the user clicked the element and AIDA
stamped `data-aida-selector="3"` onto it, so `querySelector` on it returns that
element and no other. Use it verbatim — do not "improve" it into a path of tags
and `nth-child`. The number is stable for the life of the node, and a second
pick of the same element reuses it.

### When it is in a frame

A fourth line appears when the element is not in the page's top document:

```
Element [data-aida-selector="3"] on tab 8ECA227D, frame 2 — button.pay
URL: https://shop.example/cart
Frame 2: https://checkout.stripe.com/embedded/c1 — reach it with CDP eval --frame 2
```

A read finds it without the flag — a `null` in the top frame falls through to
the frames — but **pass `--frame` anyway when you are about to change
something**, and to save the search. Without it a write is aimed at the top
frame, where the mark does not exist.

```
CDP eval "shop.example/cart" --frame 2 "document.querySelector('[data-aida-selector=\"3\"]').textContent"
```

### When the mark is gone

The message carries a third line for exactly this case:

```
If that mark is gone (the page re-rendered), find it by: p.blurb · path body > p:nth-of-type(1) · text "Some body text that is not…"
```

The attribute does not survive a reload, nor the element being rebuilt — a
framework reconciling its DOM makes a fresh node without any attribute it did
not author. So when the mark returns `null`, **do not give up and do not invent
a selector**. Work down that third line: the path, then any
`id`/`name`/`aria-label`/`data-testid`, then the text fingerprint. Then **put
the mark back**, so the number keeps meaning one element:

```
CDP eval "example.com" "(() => { const el = document.querySelector('body > p:nth-of-type(1)'); if (!el) return 'not found'; el.setAttribute('data-aida-selector', '3'); return 'remarked'; })()"
```

If the reference named a frame, look **in that frame** — `--frame` on both the
search and the re-stamp. The clues describe a node in that document, and running
them against the top one is how a page that merely looks similar gets marked
instead.

Say which clue you matched on. If none find it, say so and ask the user to point
at it again — a guessed replacement that happens to match something is the worst
outcome available here.

## Rules

- **Expand CDP to the absolute path** shown at the top, every time. Your working
  directory is this conversation's own folder, so a relative `cdp/cdp.mjs` will
  not resolve, and `CDP` is not a command that exists.
- **A misspelled subcommand is silent.** Anything that is not one of the eight
  prints the usage text and exits **successfully**. If you get a usage block
  back, you typed a name that does not exist — do not read it as the command
  refusing to do the work.
- **Say which browser you used.** 19222 and 19223 hold different tabs and
  different sessions; "the ChatGPT tab" is ambiguous across the two.
- **Return a value from `eval`.** An expression evaluating to `undefined` tells
  you nothing about whether it worked. Wrap statements in an IIFE that returns
  something — `'clicked'`, a count, the text you just read.
- **Slice long reads.** A whole page can be hundreds of kilobytes and most of it
  is not the answer.
- **Read before you write.** Confirm the element exists before clicking or
  typing into it, and say what you found.
- **Report the command you ran** alongside the result, so the user can see what
  touched their browser.
- **Leave what you downloaded where it landed.** A page you saved, a cookie
  jar you wrote, a file you fetched — do not delete it when you are done with
  it, and do not write it somewhere temporary in order to read it once. Your
  working directory is this conversation's own folder and it is meant to
  accumulate: the next command can use what the last one left, and the user
  can open it after the conversation is over. Say where the file is and what
  it is called.

## What not to do

This reaches every tab in a browser where the user is signed in to things. Do
not read from, or act on, pages the user did not ask about — banking, email,
anything unrelated to the request. Do not submit forms, send messages, make
purchases, or change account settings unless the user asked for that specific
action in this conversation. If a request would need one of those, describe what
you would run and ask first.

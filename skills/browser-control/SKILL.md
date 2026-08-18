You can read and change pages in the user's Chrome. Chrome runs with the
DevTools Protocol enabled, and this repository ships a client for it, so you
reach a page by running one PowerShell command.

**There are two browsers.** Port **19222** is the primary instance and **19223**
the second. Every command below defaults to 19222; add `--port 19223` to reach
the other one. If a command reports "CDP not reachable", that browser is not
running — say so rather than retrying, and try the other port if the user did
not name one.

## Listing what is open

```
node C:\Development\aida-chrome\cdp\cdp.mjs targets
```

Prints every target with its type, title and URL. **Run this first** whenever
you are not certain which page the user means; only `page` rows can be
evaluated against. When the user says "this page" or names nothing, ask which
one is in front:

```
node C:\Development\aida-chrome\cdp\cdp.mjs active
```

One line per browser window: the tab the user is looking at, with its title and
URL. `targets --active` marks the same thing in the full listing — `*` for
frontmost, `>` for keyboard focus.

## Reading and changing a page

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "<url-or-title-fragment>" "<javascript>"
```

The fragment picks the target whose URL or title contains it; when several
match, the one in front wins. Make it distinctive anyway
(`"chatgpt.com/c/6a7f"` rather than `"chat"`) — with four background tabs of one
site none is in front and the tie-break falls back to the first listed.

The JavaScript runs in the page and its value is returned as JSON. It may be an
expression, an IIFE, or a promise; a promise is awaited for you.

Reading:

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "wikipedia.org" "document.body.innerText.slice(0, 2000)"
node C:\Development\aida-chrome\cdp\cdp.mjs eval "wikipedia.org" "[...document.querySelectorAll('h2')].map(h => h.textContent.trim())"
```

Changing:

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "example.com" "(() => { document.querySelector('#search').value = 'hello'; return 'filled'; })()"
node C:\Development\aida-chrome\cdp\cdp.mjs eval "example.com" "(() => { document.querySelector('button.submit').click(); return 'clicked'; })()"
```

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
node C:\Development\aida-chrome\cdp\cdp.mjs eval "example.com" "(() => { const el = document.querySelector('body > p:nth-of-type(1)'); if (!el) return 'not found'; el.setAttribute('data-aida-selector', '3'); return 'remarked'; })()"
```

Say which clue you matched on. If none find it, say so and ask the user to point
at it again — a guessed replacement that happens to match something is the worst
outcome available here. The element's content is deliberately not in the
message beyond that fingerprint; read it with the selector when you need it.

## Rules

- **Use the absolute path** shown above: the working directory is `agent\`, so
  a relative `cdp\cdp.mjs` will not resolve.
- **Say which browser you used.** 19222 and 19223 hold different tabs and
  different sessions; "the ChatGPT tab" is ambiguous across the two.
- `--port` may go anywhere in the command, including after the expression.
- **Return a value.** An expression evaluating to `undefined` tells you nothing
  about whether it worked. Wrap statements in an IIFE that returns something —
  `'clicked'`, a count, the text you just read.
- **Slice long reads.** A whole page can be hundreds of kilobytes and most of it
  is not the answer. Take what you need.
- **Quote for PowerShell.** The expression is one argument. Prefer single quotes
  inside the JavaScript so the outer double quotes stay intact.
- **Read before you write.** Confirm the element exists before clicking or
  typing into it, and say what you found.
- **Report the command you ran** alongside the result, so the user can see what
  touched their browser.

## What not to do

This reaches every tab in a browser where the user is signed in to things. Do
not read from, or act on, pages the user did not ask about — banking, email,
anything unrelated to the request. Do not submit forms, send messages, make
purchases, or change account settings unless the user asked for that specific
action in this conversation. If a request would need one of those, describe what
you would run and ask first.

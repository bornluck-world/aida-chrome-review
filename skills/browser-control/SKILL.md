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
you are not certain which page the user means. Only rows of type `page` can be
evaluated against.

When the user says "this page", "the current tab" or names nothing at all, ask
which one is in front:

```
node C:\Development\aida-chrome\cdp\cdp.mjs active
```

One line per browser window: the tab the user is looking at, with its title and
URL. `targets --active` marks the same thing in the full listing — `*` for
frontmost, `>` for keyboard focus.

Both accept the port, so this is how you check the second browser:

```
node C:\Development\aida-chrome\cdp\cdp.mjs active --port 19223
```

## Reading and changing a page

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "<url-or-title-fragment>" "<javascript>"
```

The fragment picks the target whose URL or title contains it. When several
match, the one in front wins — focused first, then visible — but make the
fragment distinctive anyway (`"chatgpt.com/c/6a7f"` rather than `"chat"`),
because with four background tabs of the same site none is in front and the
tie-break falls back to the first one listed.

The JavaScript runs in the page and its value is returned as JSON. It may be an
expression, an IIFE, or a promise; a promise is awaited for you.

Reading:

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "wikipedia.org" "document.title"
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

That selector is **real and exact**. The user clicked the element in their
browser and AIDA stamped `data-aida-selector="3"` onto it, so
`document.querySelector('[data-aida-selector="3"]')` returns that element and no
other. Use it verbatim. Do not "improve" it into a CSS path built from tags and
`nth-child` — the mark is stable across re-renders in a way a path is not.

```
node C:\Development\aida-chrome\cdp\cdp.mjs eval "example.com/pricing" "document.querySelector('[data-aida-selector=\"3\"]').textContent.trim()"
```

The number is stable for the life of the page: `3` is the same element every
time it is mentioned, and a second pick of the same element reuses `3` rather
than minting a new number. It does **not** survive a reload — if the selector
matches nothing, say so and ask the user to point at it again rather than
guessing at a replacement.

The element's content is deliberately *not* in the message. Read it with the
selector when you need it.

## Rules

- **Use the absolute path** shown above. The agent's working directory is
  `agent\`, so a relative `cdp\cdp.mjs` will not resolve.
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
- **Read before you write.** Query for the element and confirm it exists before
  clicking or typing into it, and say what you found.
- **One page at a time.** If the fragment could match several targets, list
  targets first and use a more specific fragment.
- **Report the command you ran** alongside the result, so the user can see what
  touched their browser.

## What not to do

This reaches every tab in a browser where the user is signed in to things. Do
not read from, or act on, pages the user did not ask about — banking, email,
anything unrelated to the request. Do not submit forms, send messages, make
purchases, or change account settings unless the user asked for that specific
action in this conversation. If a request would need one of those, describe what
you would run and ask first.

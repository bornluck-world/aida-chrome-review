# AIDA — first run

Get from nothing to "ChatGPT runs a PowerShell command on my machine" in about
five minutes.

**What you need first:** Windows, [Node.js](https://nodejs.org) 20 or newer,
Google Chrome, and a ChatGPT account.

> **What you are switching on.** AIDA lets a chat website run PowerShell on this
> computer. Every command needs your approval until you turn that off. Read
> step 9 before you change it.

---

## 1. Start AIDA

Double-click **`start-aida-19222.bat`** in this folder.

Two windows open: a terminal that must stay open, and a Chrome window on AIDA's
**Setup** page. Leave both alone for now.

Use the `.bat`, not the `.ps1` — a fresh Windows install refuses to run
unsigned PowerShell scripts, and you should not have to change your machine's
execution policy to try something out.

*(`start-aida-19223.bat` starts a second, separate browser. You only need it to
have two models talk to each other. Skip it.)*

## 2. Pin the extension

In Chrome's toolbar, click the **puzzle-piece** icon, find **AIDA**, and click
the **pin** beside it.

The AIDA icon now sits in the toolbar. You will use it constantly, and unpinned
it is three clicks away every time.

## 3. Open the panel

Click the **AIDA** icon. The side panel opens on the right.

## 4. Pair

Pairing is what lets the extension talk to the agent on your machine. Nothing
works before it.

1. Look at the terminal window from step 1. Near the top it prints:
   `Pairing code (if you need to re-pair): XXXXXXXX`
2. In the panel, click **Setup** (top right).
3. Type the code into **Pairing code** and click **Pair**.

The dot turns green and reads **Connected and paired**. Close the Setup tab.

**If the code is rejected**, it has expired — codes last ten minutes after the
agent starts. Close the terminal, run the `.bat` again, and use the new code.

## 5. Open ChatGPT from the Models tab

In the panel, click the **Models** tab, then **Refresh**, then click
**ChatGPT** in the list.

Open it this way rather than typing the address yourself — the click opens the
tab AIDA will drive, in the browser AIDA is attached to. A ChatGPT tab in your
everyday Chrome is invisible to it.

`READY` beside a site means AIDA found the message box. It does not mean the
site will answer — that still needs an account.

## 6. Sign in and say hi

In the new ChatGPT tab, sign in if you are not already, then send any message —
`hi` is fine.

This matters more than it looks. AIDA can only attach to a conversation that
**has an address**: a brand-new chat sits on `chatgpt.com/` with no ID until the
first message, and Flow will refuse to start on it. One message gives the URL a
`/c/<id>` and makes it bindable.

## 7. Point Flow at that conversation

Back in the panel, click the **Flow** tab, then **Refresh** (top right of the
Flow card).

It reads the conversation ID off whichever tab is in front, so **leave the
ChatGPT tab as the active tab** while you click it. You should see the ID appear
under the title.

## 8. Start

Click **Start**.

AIDA sends ChatGPT one setup message explaining how to ask for a command. Watch
the state pill change from `idle` to `waiting_reply`. ChatGPT replies with
something like "Understood."

## 9. Ask for something

In the ChatGPT tab, type a real request:

> Use an aida_call to tell me my PowerShell version and the current date.

ChatGPT replies with a command block. The panel shows it with a **Run** button —
**nothing executes until you click it.** Read the command, then click **Run**.

The output goes back into the conversation and ChatGPT continues from it. That
is the whole loop.

**About approval.** `approve` is the default and asks every time. `allowlist`
and `auto` are in the Flow policy card; `auto` runs whatever the model writes,
without asking. It is genuinely useful for a long unattended job and genuinely
dangerous otherwise. The panel turns the policy line red while it is on.

---

## Use it from another device

The same panel, in any browser — a phone over Tailscale, say.

1. Open the extension's **Options** and, under **Web access**, set a password.
   Until you do, the web panel stays locked and says so.
2. In `config.json` add `"host": "0.0.0.0"`, then restart AIDA. The terminal
   lists every address it can be opened at; the Tailscale one is labelled.
   Windows asks whether to allow `node.exe` through the firewall — allow
   **Private** networks only.
3. On the other device open `http://<that address>:8787/` and sign in.

From another device you get Chat only, plus Models to choose what answers.
Flow, Relay, Page, Tabs, Selector and screenshots are hidden, because they all
drive this computer's browser, and a page opened on another device shouldn't
start that.

Files and images you attach there come from the device you're on. They're
uploaded into `.aida/uploads/<conversation>/` on this computer, and the chat
refers to them by that path, the same way it refers to any file here. Each is
saved under a name like `20260922-091002-46e7f0e8bf58109b.pdf` (when it arrived,
plus a hash of its contents); `.aida/uploads/index.json` lists what each one was
called. A path you type is still a path on this computer. Uploads are capped at
1 GB each.

Pairing, the password and the token can only ever be used from this computer.

---

## When it does not work

| What you see | What it is |
| --- | --- |
| Panel says the agent is unreachable | The terminal from step 1 was closed. Run the `.bat` again. |
| "That code was not accepted" | The pairing code expired — ten minutes. Restart the agent for a new one. |
| The web panel says "No password is set" | Step 1 of *Use it from another device*: set one in Options → Web access. |
| "Too many wrong passwords" | Five wrong tries lock sign-in for a minute, longer each time. Wait, or change the password from Options. |
| Start refuses: "conversation with a conversation ID" | Step 6. The chat has no `/c/<id>` yet — send one message in it. |
| Start refuses: "Make a ChatGPT conversation the active tab" | The ChatGPT tab was not in front when you clicked. Click the tab, then Refresh. |
| Extension is off, worker "Inactive" | Chrome is showing a **Keep / Remove** review prompt for the unpacked extension. Open `chrome://extensions`, click **Keep**, then re-run the `.bat`. |
| Calls fail at random — works, fails, works | Two browsers are answering to the same name. Setup → **Browser name** must be unique per browser (`19222c` and `19223c`). The **Open chrome://inspect** button on that page shows what is actually attached. |
| ChatGPT replies but AIDA never reacts | The tab was closed or navigated away. Bring the conversation back and click **Refresh**. |

## Where things are

- **Commands that ran** — `aida-temp-script/`, one `.ps1` per call, with its
  output beside it. Nothing is hidden from you.
- **Settings** — `config.json`. Execution is off by default and the agent
  listens on `127.0.0.1` unless you set `"host": "0.0.0.0"`.
- **The full design and every trap already hit** — `../PLAN.md`, and `../SUMMARIZE.md`
  for why each decision went the way it did.

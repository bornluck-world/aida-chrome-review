# Scheduler — plan

Status: **built**, on the branch `feat/scheduler`, and recorded as
[D287](../SUMMARIZE.md#d287) — which also lists where the build departs from
this plan. A store race found while verifying it is
[D288](../SUMMARIZE.md#d288). Repeating times (cron) and command tasks run in
a window were added after, as [D289](../SUMMARIZE.md#d289): see
[Every, and commands](#every-and-commands-d289).

## What it is

A conversation can hold tasks. Each task is **a prompt and a time**. When the
time comes, the prompt is sent into that conversation as if the user had typed
and sent it then: an ordinary user message, answered by the conversation's own
model with its own settings. Each task also has **Send now**, which sends its
prompt immediately.

The agent sends tasks, not the panel. A loop starts with the agent and checks
every second, so tasks fire whether or not a side panel is open.

## Decisions

| Question | Decided |
|---|---|
| Where it lives in the panel | A **Scheduler** tab, directly left of Overview: … Agents · Scheduler · Overview |
| What a task sends to | The conversation it was added in, and no other |
| How it sends | As a person would: a plain user message, no chip, through the conversation's model, effort, tier, skills, tools, memory and working directory |
| What fires it | A loop the agent starts at launch, ticking every second |
| Where tasks are stored | `.aida/scheduler.json`, one file for every conversation; session records are not changed |
| How many tasks | As many as wanted, up to the configured limit |
| Clashing times | A queue per conversation: one task runs at a time, in order |
| Missed while the agent was off or asleep | **Missed**: never sent late |
| What the chip shows | Only the **last fire time**, or `never` |
| Repeating | `at` fires once; `every` repeats on a standard cron line (D289) |
| What a task holds | A **prompt** sent to the model, or a **command** run in a window (D289) |
| Copying | **Copy** duplicates a task, in the same conversation only |
| Editing | Any time, saved as you type |
| Send now | Sends immediately; the scheduled time is left as it is and still fires |
| What a queued task sends | The prompt **as it was when it fired**, not as it is when its turn in the queue comes |
| Finished tasks | Kept until removed; nothing is cleared automatically |

## Every, and commands (D289)

Each task now has two choices beside its text.

| | Choices |
|---|---|
| **When** | `at` — once, at a date and time, as before. `every` — on each minute a standard five-field cron line names, in the agent machine's **local time** |
| **Kind** | `prompt` — sent into the conversation as a user message, as before. `command` — run directly by a shell, with no model, in a window the user can see |

### Every

- **Cron:** `minute hour day-of-month month day-of-week`, with `*`, lists,
  ranges, steps (`*/15`, `10-50/10`, `5/20`), month and day names, Sunday as `0`
  or `7`, and `@hourly` / `@daily` (`@midnight`) / `@weekly` / `@monthly` /
  `@yearly` (`@annually`). When day-of-month and day-of-week are both
  restricted, either matching is enough, as in standard cron. Parsed by
  `agent/src/chat/cron.js`, with no dependency.
- **Fires at second 0** of each named minute, under the same window and grace
  as `at`. After a sleep, only the minute the loop wakes in can fire; the ones
  slept through are missed, never caught up.
- **No overlap:** an occurrence that comes while the task's last one still
  waits in the queue is skipped, not queued behind it, and is not a fire.
- **The row shows the next fire time** under the cron box; a bad line is
  refused with the reason (`hour 25 is out of range (0-23).`).

### Commands

- **Run by the picked shell** — any shell the machine has, or its default —
  in the conversation's working directory, from a saved script there.
- **Under the shell approval settings** (`shellMode`, origin `local`): off
  refuses it, `approve` asks, the allowlist and `auto` let it through. When it
  asks, the task's row shows **Allow** and **Deny**, answered through the same
  route as the chat's approval card; an approval nobody answers is denied
  after the usual five minutes.
- **Fire and forget, in a visible window, on every platform.** The window opens
  and the agent is done: no output captured, no exit code, nothing waited for.
  After the command the window stays open as the user's own shell, so the output
  sits above a prompt and nothing is printed after it:
  - macOS: Terminal.app, by opening a `.command` file (`open -a Terminal`, no
    Automation permission needed);
  - Linux: the first of `x-terminal-emulator`, `gnome-terminal`, `konsole`,
    `xfce4-terminal`, `kitty`, `alacritty`, `xterm` found;
  - Windows: a console window of its own — PowerShell with `-NoExit`, bash
    through the same wrapper.

  Written as `agent/src/shell/terminal.js`, reached through the job system's
  new `visibleTerminal` option.
- **Nothing is recorded:** no message, no tool card, no output in the
  conversation, and the model never sees it. The chip shows the fire time, red
  with the reason when it was refused, denied, unanswered, or the window could
  not open. How the command ends is not known, so it is never an error.
- **It does not wait for the conversation to be free:** it never touches the
  transcript. It still waits its turn behind the task before it in the queue,
  which moves on as soon as the window is open.

## Behaviour

### A task's fire

A task **fires** in one of two ways:

- **On time.** On a tick where its `at` has come — `previousTick < at <= now` —
  and it is at most `graceSeconds` (60) late.
- **On Send now.**

Firing does three things at that moment:

1. **Takes a copy of the prompt** into a queue entry. Later edits do not change
   what that entry sends.
2. **Sets `lastFiredAt`** to now. That is what the chip shows. If the
   conversation is busy, the message itself goes out later.
3. **On time only, sets `firedFor = at`**, so the same time never fires twice.

### Missed

A time that passed while the loop was not running is **missed**, and never
sent. That covers:

- the agent being off;
- the machine being asleep;
- a tick arriving more than `graceSeconds` after `at`.

On startup, the first tick's `previousTick` is the moment the agent started, so
anything due before then is out of the window. A miss changes nothing on the
task: the chip keeps its last fire time.

### The queue

- **One queue per conversation.** Entries run **one at a time**, in fire order.
  Tasks firing on the same tick go in order of `at`, then `createdAt`.
- **An entry runs only when the conversation is free:**
  - no turn running or paused;
  - not compacting;
  - no subagent call running in it.

  Until then it waits. That is the queue for clashing times, and for a task due
  mid-turn.
- **Different conversations run side by side,** as they do today.
- **A scheduled turn claims the conversation while it runs,** the same way a
  subagent call does. An `ask_agent` call into it gets `busy`, and a waiting
  task does not start under a subagent call.
- **Send now goes to the front** of its conversation's queue. The next tick sends
  it if the conversation is free, so at most a second later.
- **A task has at most one entry waiting.** Send now on a task already queued does
  not add a second one; the button reads **Queued**.
- **Removing a task removes its waiting entry,** so nothing is sent. An entry
  already running finishes.

### Editing

- **The prompt and the time save as you type,** about half a second after the
  last keystroke.
- **A time changed to a later one arms the task again,** because `firedFor` no
  longer matches. That includes a task that has already fired.
- **A time in the past is refused** when it is set. It could only ever be missed.
- **Every change reaches every open panel** live.

### Copy

Copy adds a new task in the **same conversation**, with the same prompt and
time, which the user then changes. The new task has never fired. The panel only
ever lists the open conversation's tasks, so a copy cannot land in another
conversation.

### When a fire fails

| Case | Result |
|---|---|
| The conversation has no model bound | Not sent; nothing is answered on a guess (D188). The chip shows the fire time in red, with the reason on hover (`lastError`) |
| The provider fails the turn | The question is written and the reply records the failure, as for a typed message. The chip is red, with the reason |
| The turn needs approval for a shell command | The usual approval card. With no panel open the turn parks until the conversation is opened, as today |
| The conversation is hidden or deleted | Its tasks stop firing, and a waiting entry is dropped |

## Data: `.aida/scheduler.json`

```json
{
  "tasks": [
    {
      "id": "t-mtb1x2y3-4k5m",
      "sessionId": "c-mta0aq10-mzdj",
      "kind": "prompt",
      "text": "Summarise what changed in the repo today.",
      "shell": null,
      "when": "at",
      "at": 1791280800000,
      "cron": null,
      "createdAt": 1791240601471,
      "updatedAt": 1791240601471,
      "firedFor": null,
      "lastFiredAt": null,
      "lastError": null
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | `t-` plus the time in base 36, then four random characters, the same shape as a conversation id |
| `sessionId` | The conversation it sends into. Set at creation and never changed |
| `kind` | `prompt` or `command` (D289) |
| `text` | The prompt it sends, or the command it runs. Not empty, and capped at the length `/chat` accepts for a question. A task saved before D289 has `prompt` instead, and is read as a prompt |
| `shell` | A command's shell, or null for the machine's default. Always null on a prompt |
| `when` | `at` or `every` (D289) |
| `at` | For `at`: when, as epoch milliseconds, in whole seconds. The panel converts from local time. Null for `every` |
| `cron` | For `every`: the cron line, as typed. Null for `at` |
| `firedFor` | The `at`, or the cron minute, it last fired on time for. A different `at` arms it again |
| `lastFiredAt` | When it last fired, on time or by Send now. The chip shows this |
| `lastError` | Why the last fire failed, or null |

- **Written atomically,** with the same writer as the session files, at **0600**,
  because prompts are private.
- **Read once at startup.** A file that will not parse is logged and set aside,
  not thrown, the same rule as a session file.
- **Queue entries are not stored.** They live in memory. After a restart a
  waiting entry is gone, which is the same "missed" rule.
- **A branch is a new conversation,** so the source's tasks do not follow it.

`config.json`:

```json
"scheduler": { "maxPerConversation": 20, "maxTasks": 200, "graceSeconds": 60 }
```

## Agent

### `agent/src/chat/scheduler.js` (new)

- **`createScheduler(ctx, { now, every })`:** loads the file and starts the loop
  (`setInterval(tick, 1000)`, unref'd so it never holds the agent open). `now`
  and `every` are injectable, so tests step a fake clock one tick at a time.
- **`tick()`:**
  1. Find each task due in the window and fire it.
  2. For each conversation with entries waiting, start the first if the
     conversation is free.
- **`fire(task, how)`:** the snapshot, `lastFiredAt`, and `firedFor` on time;
  then it saves and announces.
- **`run(entry)`:** sends the snapshot through the shared runner. On a failure it
  writes `lastError`.
- **`add`, `update`, `remove`, `copy`, `sendNow`, `list(sessionId)`:** what the
  routes call. Each one checks, saves and announces.

### `agent/src/chat/headless-turn.js` (new, taken out of `delegate.js`)

The part of `askAgent` that runs a turn in a conversation with no panel:

- builds the body from the conversation's record: provider, model, effort,
  `system`, and `wireMessages(session)` plus the new user line;
- runs it through `runChatTurn` with a stream that goes nowhere;
- the scribe writes the question and the reply, and `announceTurn` / `announce`
  show them live to anyone viewing.

Two callers:

- `askAgent` passes the framed task and `question.from`;
- the scheduler passes the prompt as it is, with `question.scheduled = taskId`
  kept on the record (not drawn), so a message can be traced to its task.

Subagent calls behave exactly as before.

### Routes (`agent/src/routes/scheduler.js`, new)

| Route | Does |
|---|---|
| `GET /scheduler?sessionId=c-…` | That conversation's tasks |
| `POST /scheduler` | Add: `{ sessionId, prompt, at }`. Refused for an unknown or hidden conversation, an empty prompt, a past time, or past a limit |
| `PATCH /scheduler/:id` | Edit `prompt` and/or `at`. A past `at` is refused |
| `POST /scheduler/:id/copy` | Copy into the same conversation |
| `POST /scheduler/:id/send-now` | Send now |
| `DELETE /scheduler/:id` | Remove, and drop its waiting entry |

- **Each answer carries the task's live state** — `queued`, `running` or neither
  — beside the stored fields.
- **Every change is announced** as a `scheduler_changed` frame naming the
  conversation, so every open panel on it redraws.

### Startup

`server.js` creates the scheduler after the session store and the providers, and
stops its loop on shutdown.

## Panel

### `index.html`

- A `chatTabScheduler` "Scheduler" button between Agents and Overview.
- A `chatSchedulerPanel` section: a head with a count ("3 tasks"), one line of
  note, a `schedulerList`, and an **Add task** button.

### `panel.js`

- **`CHAT_SECTIONS`** gets `['scheduler', 'chatTabScheduler', 'chatSchedulerPanel']`
  before `overview`. Opening the tab loads the open conversation's tasks.
- **`renderScheduler()`** draws one row per task:
  - a textarea for the prompt;
  - `<input type="datetime-local" step="1">` for the time, to the second;
  - the chip: the last fire time (`14:03:22 · 6 Oct`), or `never`; red with the
    reason on hover when `lastError` is set;
  - **Send now**, reading **Queued** or **Sending** while an entry waits or runs;
  - **Copy** and **×**.
- **Add task** adds a row with an empty prompt and a time one minute ahead. It is
  disabled at the limit.
- **Edits save after 500 ms** of quiet. A refused past time shows the reason and
  puts the row back.
- **Redraws** on `scheduler_changed` for the open conversation, and when another
  conversation is opened. A row being typed in is not overwritten from outside
  until it loses focus, the same guard as `renamingSession`.
- **A sent message** reaches the transcript like any turn run with no panel
  attached (the live-wake path). There is no chip on it.

### `panel.css`

The rows, the chip and its red tone, and a `[hidden]` rule for every new list
(D286).

## Files

| File | Change |
|---|---|
| `agent/src/chat/scheduler.js` | new: the loop, the queue, firing, the file |
| `agent/src/chat/headless-turn.js` | new: the panel-less runner, taken out of `delegate.js` |
| `agent/src/chat/delegate.js` | uses the shared runner; claims are shared with the scheduler |
| `agent/src/routes/scheduler.js` | new: the six routes |
| `agent/src/config.js` | `scheduler` limits, validated |
| `agent/src/server.js` | creates and stops the scheduler, mounts the routes |
| `agent/src/ws/server.js` | the `scheduler_changed` frame |
| `extension/sidepanel/index.html`, `panel.js`, `panel.css` | the tab, the rows, the chip |
| `extension/` messaging | the scheduler requests through the background, as the session ones go |
| `README.md`, `SUMMARIZE.md` (D287), `PLAN.md` | docs, the Tests row, pitfalls |

## Tests

Lift-and-run (D139) with a fake clock that steps the loop one tick at a time,
and a fake provider. Each test is mutation-checked.

- **`scheduler-fire.test.js`:**
  - fires in its window, once;
  - missed after a restart, across a sleep, and past `graceSeconds`;
  - a time moved later fires again, and the same time never fires twice;
  - Send now leaves `at` as it is, and the scheduled time still fires afterwards;
  - `lastFiredAt` is the moment of firing, not of sending.
- **`scheduler-queue.test.js`:**
  - two tasks at the same second run one after the other, by `at` then
    `createdAt`;
  - a busy conversation (turn, compaction, subagent call) holds the entry until
    it is free;
  - Send now goes to the front, and a second click adds nothing;
  - a prompt edited after the fire does not change what the entry sends, and the
    next fire sends the edit;
  - removing a task drops its waiting entry;
  - a hidden conversation's entry is dropped;
  - a scheduled turn makes `ask_agent` into that conversation answer `busy`.
- **`scheduler-store.test.js`:** the file round trip, 0600, an unreadable file set
  aside, the limits.
- **`scheduler-routes.test.js`:** each route and each refusal; `scheduler_changed`
  announced.
- **`scheduler-ui.test.js`:**
  - the tab sits left of Overview;
  - each row has exactly the six controls;
  - the chip shows the last fire time, `never`, and red on an error;
  - edits are debounced;
  - Add is disabled at the limit;
  - a row being typed in is not overwritten.
- **Regression:**
  - `ask-agent.test.js` passes unchanged on the shared runner;
  - the full `npm test`, where the only failure allowed is the macOS
    `coveredByCapture` one.

### Live

On the scratchpad harness: a separate agent on a temporary home, a fake gateway,
and headless Chrome on 9337. Never 8787 or 19222.

1. The Scheduler tab sits left of Overview. Add two tasks 10 s apart and two at
   the same second: all four send, the pair one after the other, and each chip
   shows its time.
2. A task due mid-turn shows **Queued**, then sends when the turn ends.
3. Send now sends at once. The task's scheduled time still fires later.
4. Close the panel, let a task fire, reopen it: the question and reply are there.
5. Stop the agent across a task's time and start it again: the task is missed,
   and its chip is unchanged.
6. Edit a prompt while its entry is queued: the queued send is the old prompt.

## Not in v1

- Copying a task into another conversation.
- Running a missed task late.
- A queue that survives a restart.
- Attachments on a task.

# Plan D583: over 32 compactions, the older ones' messages move to JSONL

Status: **built** 2026-12-06 ([D583](../SUMMARIZE.md#d583)).
Written 2026-12-06, revised the same day (fifth version: the gaps found
in a check of every reader and writer of a conversation's messages, below
under "What else has to change").

Asked, in steps:
- "chat need to move to jsonl ./aida/conversation/<c-id>.jsonl", for every
  conversation (the 1,000-message condition removed);
- "keep only 32 compaction k?-<id>; check on every aida start / click
  compact; when click compact + over 32 compact, keep latest 16 compaction,
  but not removing compaction portion from session, just move lines to
  jsonl";
- "all compaction in session json stay k = [m,m,m] ids, but real message is
  moved out from that file to jsonl";
- "<c-id>.json messages (covers) -> to jsonl; at compactions: [{ id, …,
  mark to jsonl }]"; the count is `covers.length`;
- `kind: "run"` records are ignored: the `k-` compactions cover everything
  (asides and the messages holding the runs included).

## Measured (ids, flags, sizes and counts only; no content read)

- 86 conversations; the most compactions any has is 17, so **nothing moves
  on the first start**. A conversation is touched only once it passes 32.
- A transcript compaction (`k-…`) covers message ids (`m-…`) only: every
  live line up to where it ends, scheduled asides included (D424). Runs live
  inside their message's `tools`, so they travel with it.
- No message is in two compactions' `covers`. A line removed later is still
  named in `covers` (it is a record of what was summarised).

## The layout

- **`.aida/sessions/<c-id>.json`**: as today, saved as today (rewritten
  whole); fewer messages once some have moved.
- **`.aida/conversation/<c-id>.jsonl`**: made at a conversation's first
  move. One message per line, as stored in the `.json`, pictures inline as
  they are there. Each move adds its messages at the end, in order; lines
  already there are never rewritten.

## The move

- **When**: every agent start, and at the end of every compaction (Compact
  clicked, and the automatic ones: the scheduler's, the 70% one, the one
  before a send that would not fit). A compaction in parts saves its record
  after each part (D489); the check runs once, when the whole compaction has
  finished, not at each part.
- **One at a time**: the check takes the conversation's compaction lock
  (`ctx.compactions`), so a check at start and a compaction never run on the
  same conversation together; a conversation compacting at start is checked
  when its compaction ends.
- **Rule**: counting transcript compactions by kind (`kind` absent or
  `transcript`; ids `k-…` and agy's `kagy-…` alike), at **33 or more**,
  every one but the newest 16 that has not moved yet has its messages moved:
  those its `covers` names that are still in the `.json`. `kind: "run"`
  records are not counted, not moved and not marked; they stay as they are.
- **Every compaction record stays in the `.json`**, `covers` and `summary`
  included. A moved one gets a mark:

  ```json
  { "id": "k-…", "covers": ["m-…", "m-…"], "summary": "…", "previous": "k-…",
    "moved": { "to": "jsonl", "at": 1765012345678, "count": 37, "chat": 35,
               "spend": { "in": 0, "out": 0, "total": 0, "replies": 0, "cost": { "usd": 0, "approx": true } } } }
  ```

  - `to`: where its messages are; the path is always
    `.aida/conversation/<c-id>.jsonl`, so none is stored.
  - `at`: when they moved.
  - `count`: how many lines moved (asides included). Counted at the move,
    because `covers` still names lines removed earlier, so `covers.length`
    can be more than Load finds.
  - `chat`: the same without asides, which is what the conversation's
    message count adds (the list counts no asides, `chatCount`).
  - `spend`: the moved messages' spend, added up at the move the way the
    totals add it (`in` + `out`, else a local model's own figure, in
    `total`), and `cost` (D540) when any was priced. The totals only go up,
    so they keep counting it.
- **Order, so nothing is lost**:
  1. Before a conversation's first move, its `.json` is copied to
     `.aida/sessions/backup-<date>/<c-id>.json` (start-up reads only the
     `.json` files in `sessions/`, so the folder is not taken for one).
  2. The messages are added to the `.jsonl`, and the write is flushed.
  3. Only then is the `.json` saved without them, the records marked,
     flushed.
  4. The transcript's timecode (`at`) moves, and the open panels are told,
     as a save does (`ctx.live.announce`): they read the conversation again,
     and a save from one that has not is refused as stale (409).
  A crash between 2 and 3 leaves the messages in the `.json` and the records
  unmarked; the next check moves them again, skipping any already in the
  `.jsonl` (by id), so none is there twice.

## What you see

- **The model**: nothing changes; the moved messages were already covered,
  and the records still say so.
- **The panel**: every summary block still shows (moved ones at the top,
  oldest first). The newest 16 open their messages with "Show earlier" as
  now. A moved one says **"N messages in jsonl"** (N from `moved.count`)
  with **Load**, which reads them from the `.jsonl` (new route
  `GET /sessions/:id/moved/:kid`) to show under it; not kept loaded, and
  **Branch** is not offered on them.
- **Totals**: the conversation's message count adds `moved.chat`; Manage's
  spend (`spentOf`) and the Chat tab's (`conversationSpend`,
  `conversationCost`, worked out in the panel from its own messages) add
  `moved.spend`.

## What else has to change

Found by checking every reader and writer of a conversation's messages.

- **A save can't bring them back.** A panel saves the whole conversation
  (`patchTranscript`), and one refused as stale merges with what the agent
  has (`mergeById`): a line only it has goes back on the end, and its own
  copy of a record wins. A panel open before a move would put the moved
  messages back in the `.json` and drop the marks. So:
  - **the store** (`update`) drops any given message a moved record covers,
    and keeps every record's `moved` mark whatever a save sends, as it keeps
    the agent's own fields on a line today (`keepOwn`);
  - **the panel's merge** skips lines a moved record covers, and takes the
    agent's mark.
- **Branch** happens in the panel: a new conversation, then a save of the
  lines up to the one branched from, with the records whose `covers` it
  carries (`covers.every(carried.has)`). Moved records are kept as well
  (their messages are all older than any line still in the `.json`), and
  the save names where it came from (`movedFrom: <id>`, like
  `picturesFrom`), so the agent copies the `.jsonl` to the new one.
- **Load's pictures**: the route sends pictures as links, as
  `GET /sessions/:id` does (D483), and `GET /sessions/:id/pictures/:ref`
  also looks in the `.jsonl` when the `.json` has no such picture.
- **Load's shown files**: a file card in a loaded message opens its record;
  `shownRecord` also looks in the `.jsonl`.
- **Uploads**: Manage → Files, saying which conversations use an upload
  (`transcriptsOf`), reads the `.jsonl` too.
- **Left as they are**: a turn writes its lines one at a time
  (`writeMessage`), so it never writes moved messages back; what is sent
  uses only lines no compaction covers; Rerun, the scheduler's asides, the
  drawboard and the pictures the model is listed look at recent lines only.

## A conversation's files

- **Delete** deletes no file (it sets `hide: true`); a deleted conversation
  is not checked, so its `.json` stays as it was, and both files are kept.
- **Branch**: as above; the new conversation gets the records as they are,
  marks included, and a copy of the `.jsonl`.
- **An older agent** reads the `.json` and never sees the moved messages;
  their summaries still stand for them. The backup has them whole.

## Checks, when built

- Store tests: 32 left alone; 33 at start and at Compact: the oldest 17's
  messages in the `.jsonl` in order, all 33 records still in the `.json`,
  the 17 marked, what is sent unchanged; a second move adds below the first;
  a crash between the two writes (no duplicates); asides move with their
  compaction; run records untouched and not counted; `kagy-` records
  counted; a compaction in parts checked once, at its end; a line removed
  earlier (`count` less than `covers.length`); spend, cost and message count
  after a move; a deleted conversation untouched; the backup made once.
- A stale save: a panel's whole save holding moved messages and unmarked
  records leaves the `.json` as moved and the marks on; the panel's merge
  after a 409 does not add them back; the move moves `at` and announces.
- Branch: moved records kept, the `.jsonl` copied, its pictures filled.
- The routes: Load returns the record's messages in order, pictures as
  links that open; nothing for an unmoved record or another conversation;
  a shown file in a loaded message opens; Manage → Files names a
  conversation whose upload is only in its `.jsonl`.
- A throwaway agent with made-up conversations (never the user's), the panel
  in headless Chrome: compact past 32, the blocks, Load, a second panel open
  during the move saving after it, Branch, reload, restart.
- Docs: README (where conversations are stored), SUMMARIZE, PLAN, CHECKLIST.

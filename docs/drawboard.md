# Drawboard — `/drawboard`

**Being built now:** nested layers, SVG and 3D, on Nano Banana 3
([drawboard-svg.md](drawboard-svg.md), D622). Where it differs from this
page, it is right.

**Built, all three steps:** step 1 ([D440](../SUMMARIZE.md#d440)), the page,
the board, its tools, pens and layers; steps 2 and 3
([D441](../SUMMARIZE.md#d441)), the Conversation, Generator and Tray. Agreed
with the user on 2026-11-19 ([D439](../SUMMARIZE.md#d439)); what the build
does differently from the design below is in "Step 1, as built" and "Steps 2
and 3, as built", at the end.

A drawing page served by the agent: tools on the left, the canvas in the
centre, a conversation on the right whose model draws through
`generate_image`, into a Tray from which a picture is added to the
canvas as a layer. Made for a tablet and a pen first: an iPad in
Chrome with an Apple Pencil, and a Samsung tablet or phone in Chrome with an
S Pen. A mouse on the PC works, but is not what it is designed around.

## Where it lives

- **A page on the agent,** `GET /drawboard`, served the way the web panel is
  (`agent/src/web/routes.js`): behind the web password and its session cookie
  and CSRF token, no bearer token in the page. A tablet reaches it as it
  reaches the web panel today (on the network, or over Tailscale). On the PC
  the same address opens in a tab.
- **Its files** are under `extension/drawboard/`, served behind the session
  like the panel's (`/ext/...`), so the extension could later open the page
  from its own origin too. v1 is the web page only.
- **Opening it,** two ways (the user's answer):
  - **typing the address,** `http://<agent>/drawboard`, in Chrome;
  - **Manage → Image → Drawboard,** a button beside Refresh, in the side
    panel and the web panel, opening the page in a new tab.

  Either opens the board last used; the conversation selector changes it.
  From the extension, the page asks for the web password once in that
  browser, as the web panel does.
- **The chat is the panel's own, in a frame** (the user's choice, D441): the
  Conversation tab frames the web panel at `/?embed=board`, which shows the
  chat alone. No chat code is moved or copied, so every fix to the chat
  reaches the board at once. The canvas, tools and layers are a module of
  their own.
  - **First chosen, then changed:** moving the chat out of `panel.js` into
    shared modules. Measured before starting, the chat was about 10,000 of
    its 20,109 lines across 15 sections sharing its global state
    (`session` alone 269 times), and 69 test files read those functions by
    name: a large rewrite of working code. Asked again, the user chose the
    frame.
  - **Not chosen:** a board mode inside `panel.js` loaded by the board page,
    and a chat rewritten for the board.

## Libraries

Settled with the user: **plain HTML, CSS and JavaScript, and
`perfect-freehand`**, nothing else. (3D, later, has Three.js: D622.)

- **Plain**, as the panel is (no framework, no build step): the page, the
  four tabs, the layer list and its dragging, the Tray, the move, scale and
  rotate handles. Each layer is its own `<canvas>`.
- **[`perfect-freehand`](https://github.com/steveruizok/perfect-freehand)**
  (MIT, no dependencies) for strokes: it turns a pen's points and pressure
  into a smooth, tapered outline. Vendored under `extension/vendor/` with its
  licence, as Mermaid is.
- **Not used:** Konva and Fabric.js (their own event handling would fight the
  pen and palm handling, for handles that are a day's work by hand); tldraw
  and Excalidraw (React apps with their own interface and format).

## Layout

| Left | Centre | Right |
|---|---|---|
| Tools: a narrow rail of icons | The canvas: the layer stack, panned and zoomed | Four tabs: **Conversation · Generator · Tray · Layering** |

- **Landscape tablet and the PC:** three columns. The right column is about a
  third of the width and can be dragged narrower or hidden.
- **Portrait and phones:** the canvas keeps the screen. The tools become a
  strip along the bottom edge, and the right column a drawer pulled in from
  the side. **On a phone everything works** (the user's answer), compact:
  every tool, tab and setting, nothing hidden.
- **Saving shows** as a small status in a corner: "Saved", "Saving…", or
  "Not saved: <why>".
- Light and dark as the panel is.

### Left: tools

Brushes, eraser, lasso, **object placement**, fill, shapes, text, colour,
size and opacity, zoom, undo and redo. One tool is active at a time, chosen
on the rail. On a mask layer the same tools draw the mask.

- **Brushes** (the user chose all four). **What pressure changes is a
  setting on each brush:** width, opacity, or both (by default width for the
  round pen, pencil and marker, both for the airbrush).
  - **Round pen,** the default: one smooth, tapered stroke
    (`perfect-freehand`).
  - **Pencil:** thin and slightly grainy, at a fixed opacity, for sketching.
  - **Marker:** flat and semi-transparent; one stroke is even where it
    crosses itself, and strokes laid over each other build up colour.
  - **Airbrush:** a soft-edged spray; pressure sets how much paint goes on.

  The round pen is `perfect-freehand`'s outline; the other three are drawn
  by stamping along the stroke (a grain for the pencil, a soft dot for the
  airbrush), plain canvas work.
- **Lasso:** draw round an area of the board, and it becomes a **new drawn
  mask layer** (the next `#l` id) of that shape, ready for its name and
  description. That is all the lasso does in v1.
- **Fill:** fills the touched area of the chosen layer with the colour; on a
  mask, fills the mask there. The area is found **from the chosen layer
  alone** (the user's answer), not from what other layers show.
- **Shapes:** line, rectangle, ellipse and arrow, drawn on the chosen layer
  in the colour and width. A switch on the tool draws a rectangle or ellipse
  as an **outline** (in the width) or **filled**. The arrow has a **filled
  triangle** head at its end.
- **Size:** from 1 px **up to the width of the chosen layer** (the user's
  answer), for every brush, the eraser and shape lines.
- **Text: an editable layer of its own** (with its `#l` id). Tap it later to
  change the words, size, colour or font, and move, size and rotate it as a
  placed object. Sent to the model, it is drawn as pixels like any layer.
  - **Fonts, built in and uploaded** (the user's answer): a few bundled
    with the page, so a board looks the same on every device (a sans, a
    serif, a mono and a handwriting face, each under the SIL Open Font
    Licence, vendored with its licence); and the user's own font files
    (TTF, OTF, WOFF2) uploaded to the agent, kept in `.aida/fonts/`, offered
    on every board.
- **Smoothing:** a slider, from off to strong, for the round pen, pencil and
  marker. Stronger trails the pen a little and gives cleaner lines.
- **Keys on the PC:** B brush, E eraser, L lasso, V object placement, F fill,
  S shapes, T text, I eyedropper, Ctrl+Z undo, Ctrl+Shift+Z redo, space and
  drag to pan, [ and ] for size. **Each tool's button says its key in its
  title** (its hover text, "Brush (B)").
- **Colour** (all three asked for):
  - a **palette** of swatches, and the **recent** colours used;
  - a **full picker**: hue and a square, and a hex code box;
  - an **eyedropper**: tap the canvas to take the colour there.

- **Eraser:** a stroke like the brush's, its width from the pen's pressure.
  On a picture layer it makes what it passes over transparent; on a drawn
  mask it takes the mask away there. It acts on the chosen layer only.
  Undo brings back what it took.

### Object placement and layer tags

- **Every layer has an id,** `#l001`, `#l002`, `#l003`…, given when it is made
  and never reused, even after the layer is deleted (`#l1000` follows
  `#l999`).
- **With the object placement tool,** each layer shows a numbered tag on the
  canvas (1, 2, 3… its id's number), at its top-left corner, so the layer can
  be found where it is.
- **Tapping a tag chooses that layer.** It gets handles of its own:
  - **size:** drag a corner, or pinch on it, to scale that layer alone (the
    ratio kept; an edge handle to stretch);
  - **rotate:** the handle above it, or a two-finger twist on it;
  - **move:** drag inside it.

  Other layers are not touched. Tapping a tag where layers overlap chooses
  the one whose tag it is, whichever is on top.
- **Placing a picture** is done with this tool: a file, an upload or a made
  picture (from Attach, Manage → Image, a picture in the history, or the
  Tray) becomes a new layer with the next id and its tag, to size, rotate
  and move, then fixed in place by choosing another tool.
- **The ids are how layers are named everywhere:** in the layer list (beside
  the layer's name), in the composer ("make `#l003` a cat"), and in what is
  sent to the model (each ticked layer named by its id and name).
- **The placement mask** (the user: "object placement is another 1 mask to
  handle"): object placement keeps a mask of its own, one per board, made
  when the first object is placed. It shows each placed layer's area (its
  outline, as sized and rotated) with its number tag, and follows every
  move, resize and rotation. It is not painted by hand. Like any layer it
  has an id and a tick; ticked, it goes to the model as a picture of where
  each numbered layer is (see Layering).

## Right: Conversation

Like the chat tab today, with less on it:

- **At the top:** the conversation selector, to choose which conversation
  (and so which board) is open. It lists **all conversations**, as the side
  panel does; choosing one that has no board starts a new board for it, and the text model selector, as today. **No
  New and no Delete** here: conversations are made and removed in the side
  panel.
- **The history,** as the chat tab shows it: turns, tool calls, made pictures.
- **The composer:** the text box, **Attach** (files, images) and **Send**, as
  today, and **Compact**. Attach has no page, tabs or element-selector items.
- **Under the text box:** the Generator sections that will go with the next
  message, as chips (see Sending). Each says the section's **name, image model
  and number of pictures** ("Anime · gpt-image-2 · ×2"). Tap one to switch
  that section off for the next message; long-press to open it in Generator.

## Right: Generator

Picture settings, kept as sections:

- **+ Add section** makes one. Each section has a name and its own **prompt
  configuration**:
  - an **image model**: any picture model ticked on a key, as a chat's
    Settings → Image offers today;
  - a **prompt**: what this section is for (a style, a subject, what to
    keep). It is shown to the text model, which writes it into the prompt it
    sends as it judges best; the agent adds nothing itself (the user's
    answer);
  - that model's **parameters**: ratio, resolution, quality, format,
    transparent background… the same table Settings → Image shows for it
    today (`agent/src/chat/image-params.js`);
  - **Pictures:** how many this section makes each time, 1–4 (`count`, as
    D436/D437 send it for that key).
- **The Generator tab is how many pictures one Send makes:** every section
  that is on draws, all at once. Four sections of 2 pictures each make 8
  pictures together. The tab shows the total ("8 pictures a time").
- A section can be renamed, changed, put on or off for the next message, and
  removed.
- **Sections are kept per board** (the user's answer): each board has its
  own, not shared with other boards.
- **A new board starts with one section,** made from the conversation's
  Settings → Image: its image model, 1 picture, no prompt, ready to edit.

## Sending: how the composer and the sections become a picture

The user said: the Send button, like a normal conversation; the text model
decides.

1. **Send** sends the text box, the attachments, and the sections that are on
   (their names, prompts and parameters), as one message.
2. **The text model decides.** It may only talk ("what if the sky were
   darker?") and make no picture. When it draws, it calls `generate_image`.
3. **One `generate_image` call draws with every section that is on, at
   once** (the user's answer: the Generator tab sets how many pictures one
   Send makes). The call takes `sections`, one `{ name, prompt }` for each
   section that is on: **the model writes each section's prompt itself**,
   having been shown that section's own prompt, and decides how to use it.
   For each, the agent uses the section's image model and parameters and
   asks for its number of pictures. All sections' requests go together.
   - Today a conversation has one picture route (its Settings → Image); a
     board has one per section, listed in the tool's description so the model
     knows what will be drawn.
   - **Some failing keeps the rest** and says which section failed and why,
     as several pictures do today (D436). Nothing is retried or queued: with
     8 asked and one section's model rate-limited for its 2, the Tray gets 6
     and the reply says the 2 were refused, with the key's own reason.
   - No section on: the conversation's own Settings → Image, as today.
4. **The ticked layers and masks** go in as paths, not pixels (see Layering:
   the tick is what is sent to the model). They are saved as files when the
   message is sent, and their paths, ids and (for masks) names and
   descriptions are in the message. The model passes the layers as
   `reference_images`. Nothing ticked: no picture of the board goes.
   - **Masks, several at once:** in a board conversation `generate_image`
     takes `masks`, a list of `{ path, name, description }`, beside today's
     single `mask_image`; the agent sends each as the backend takes it (see
     Layering). A change to the tool, made in step 3.
5. **Every picture made goes to the Tray** (named after its section and
   number, "Anime 1", "Anime 2"…), and also into the history, grouped by
   section, as made pictures are today. None goes onto the canvas by itself.

### Sent from the side panel too

**The board goes with every message in its conversation, from either
place** (the user: "those mask is generate in real time, so both will see
the same mask"). The layers and masks are saved as the board changes, so a
message sent in the same conversation from the side panel or the web panel
carries the board's sections that are on and its ticked layers and masks,
as they are at that moment, and its pictures go to the board's Tray (and
the chat), as from the drawboard.

**Said in the side panel** (the user's yes): in a conversation that has a
board, a small line under the side panel's (and web panel's) text box says
what will go with the message, "Drawboard: 2 sections · 2 ticked", so a
message there never carries the board unseen. Tapping it opens the board.

### What the model sees of the board

**Only when it asks** (the user's answer). The message carries the canvas's
path, not its pixels. To look, the model calls `ready_images` on that path,
which sends the pixels for that turn only, as everywhere else.

### What the model can do on the board

**Place and tick** (the user's answer), through two house tools offered only
in a board conversation:

- **`board_place`:** puts a Tray picture on the canvas as a new layer (the
  next id), fitted inside the board and centred, as **+ Add to layering**
  does; it may give the layer a name.
- **`board_tick`:** ticks or unticks layers and masks by id (`#l003`), so
  what goes with the next picture is set by the model too.

**Without asking** (the user's answer): neither asks for permission. Each is
seen on the board at once, and each is a step the canvas's undo can take
back. The model does not draw, erase or move layers itself.

## Right: Tray

Every picture the Generator has made for this board, newest first, **as a
grid under each Send** (the user's answer): each Send a group headed by its
time and message, its pictures in a grid beneath, by section.

- **Each picture shows** (all four, the user's answer):
  - its **section and image model**;
  - its **size, time taken and cost** (where the key reports one);
  - the **prompt used**, as sent to the image model;
  - the **references used**: small pictures of the layers and masks that
    went with it, with their ids.
- **↪ Go to chat** (a button on each): opens the Conversation tab and
  scrolls to the turn that made it.
- **+ Add to layering:** puts it on the canvas as a new layer, above the
  selected one, **scaled to fit inside the board and centred**, ready to
  move, size and rotate with its handles (as placing a picture). It stays in
  the Tray, so it can be added again.
- Open large, download, and remove from the Tray (the file stays in
  Manage → Image and Downloads, as every made picture does).
- **Kept for good:** the Tray never clears itself; a picture leaves it only
  when removed.

## Right: Layering

- **The layer list, its sequence draggable:** drag a layer up or down to
  change the order it is drawn in. Tap a row to choose it (the chosen layer
  is what the tools act on). Each row shows (all four, the user's answer):
  - a **thumbnail** of the layer;
  - its **id and name** (`#l003 Photo`), the name edited by tapping it;
  - its **eye** (show/hide) and its **tick** (sent to the model), side by
    side;
  - an **opacity slider**, always on the row (not on a mask's row: a
    mask's overlay is fixed, below).

  Delete is on the row's menu.
- **The tick is what is sent to the model:** each layer, mask layers too, has
  a tick. When a message is sent, the ticked layers and the ticked mask go
  with it (see Sending); the unticked stay on the board only. The tick is
  apart from show/hide.
  - **Each ticked layer is its own picture** (the user's answer), not merged:
    three ticked layers go as three references, in the layer order, each
    named by its id and name (`#l003 Photo`), so the model and the user can
    both say "the cat in `#l003`".
  - Each is saved at the board's size, so they line up, transparent where
    the layer is empty.
  - **The reference limit covers all of it** (the user: "the reference
    image is the limit of the masks and base image"). What is ticked counts
    against the drawing model's number of reference pictures:

    | Ticked | Counts as |
    |---|---|
    | Each picture layer (the base images) | 1 reference |
    | The placement mask | 1 reference, on every backend |
    | One drawn mask alone, on an OpenAI key | 0: it goes as the request's own `mask` field |
    | Each drawn mask otherwise | 1 reference: its own guide picture (D421) |

  - **Masks are never merged** (the user: "each mask have different
    purpose"). Each ticked drawn mask goes as its own picture, labelled with
    its id, name and description (`#l005 Sky — make this a sunset sky`), so
    the model can tell them apart and use each for its own change.
  - **On an OpenAI key,** the request's `mask` field takes one mask. With one
    drawn mask ticked, it goes there, and the key changes only that area, as
    today. With two or more, none goes in that field: each goes as a guide
    picture, as on Gemini, and the area outside them is not kept pixel for
    pixel.
  - **The limits:** AIDA's own top is 100 pictures, 20 MB each and 100 MB
    together (`MAX_REFERENCES`, `images.js`). Each model's own is lower:
    OpenRouter lists it per model (`maxReferences`), and a mask's guide
    already checks for room (D421); the OpenAI and Google keys' numbers are
    not measured yet (D409).
  - **Said before sending:** under the ticks, "4 of 6 references" for each
    Generator section that is on, as each section may draw with a model of
    its own. A section past its model's limit is marked; sent anyway, that
    section is refused with the reason and the others still draw (as with a
    rate limit).
- **Two kinds of mask:**
  - **Drawn masks:** **+ Mask** adds a new layer for drawing a mask. While a
    mask layer is chosen, the drawing tools (brush, eraser, fill, lasso)
    draw on the mask, shown as a coloured overlay over the board, each mask
    its own colour: **given in turn from a set** (red, blue, green…),
    **half see-through, fixed** (the user's answer), and **changeable** in
    colour by a swatch on the mask's row.
    - **Each has its own name and description:** the name, as any layer's
      ("Sky", "Dog"), shown in the layer list and beside its tag; the
      description, what is to happen there ("make this a sunset sky", "put a
      sleeping dog here"), written on the mask layer and sent with it. A
      board may have as many masks as it needs, each for a different
      change.
  - **The placement mask:** object placement's own (see Object placement and
    layer tags), kept by the tool, not drawn. Ticked, it goes as one more
    reference picture, named as where each numbered layer is, on every
    backend. **Always shown** over the board, outlines and numbers, with its
    eye to hide it like any layer (the user's answer).
- **A ticked drawn mask,** when sent, is saved as a picture the image model
  takes:
  - **OpenAI key** (`maskKind` `native`): a PNG the canvas's size, transparent
    where the picture may change.
  - **Gemini, and OpenRouter's Google models** (`guide`): shown to the model
    as a second picture marking the area (D421).
  - **Others:** no mask (the tool says so, as today).
- **Placing a picture:** with the object placement tool (see Object
  placement and layer tags). No cutting out of objects in v1.

## Touch and pens

The part to get right first. Pointer Events throughout; nothing listens to
`touch*` or `mouse*` events.

- **The canvas** has `touch-action: none`, so the browser neither scrolls nor
  zooms the page while drawing.
- **Pressure:** `pointerType: 'pen'` with `pressure` (and `tiltX`/`tiltY`
  where given). The same API carries the Apple Pencil in iPad Chrome (WebKit)
  and the S Pen in Chrome on Android. A mouse draws at a fixed pressure.
- **Smooth lines:**
  - every point of a fast stroke from `getCoalescedEvents()`, and less lag
    from `getPredictedEvents()`, each used where the browser has it (iPad
    Chrome is WebKit underneath, so detected, not assumed);
  - a stroke drawn as a pressure-shaped outline: `perfect-freehand` (MIT,
    small), vendored under `extension/vendor/` like the panel's libraries.
- **Palm and fingers:** while a pen is down, or for a moment after, a touch
  never draws. Fingers pan with one, pinch-zoom and rotate with two, undo with
  a two-finger tap, redo with three.
- **Pens are ordinary pointer input** (the user: Chrome only, the standard
  events will do). Nothing is built for the S Pen's side button or Apple
  Pencil hover, double-tap or squeeze; tools are switched on the tool rail.
- **Speed:** each layer is its own canvas, the stroke being drawn is on a
  scratch canvas on top, and only that is redrawn while drawing. Device pixel
  ratio is respected, up to a size limit for large boards on a tablet.
- **Text selection, long-press menus and the iOS magnifier** are turned off
  over the canvas and tools.

## The board's size

- **It follows the first picture:** the first picture placed on an empty
  board (from the Tray, or any other) sets its width and height.
- **W × H is shown and editable,** in pixels, at the top of the canvas.
- **A ratio can be put:** a ratio list (`1:1`, `4:3`, `3:2`, `16:9`, `9:16`…,
  and Free) beside W × H; with one chosen, changing W changes H to match.
- **Expandable:** the board can be made larger at any time (by W × H, or by
  dragging an edge or corner); existing layers keep their place, and the new
  area is empty.
- **No largest size** (the user's answer). Each full-size layer takes
  W × H × 4 bytes of memory (8192 × 8192 is 256 MB), so a very large board
  with many layers can be more than a tablet holds; when the browser cannot
  make a layer that large, the board says so and keeps its size.
- **Zoom and pan** are the view only, never the board's size: pinch or the
  zoom tool, two fingers or the space bar and a drag to pan, fit-to-screen and
  100% in the tools.
- An empty board before any picture has a starting size (1024 × 1024) so it
  can be drawn on at once; the first picture placed still sets the size, as
  long as nothing has been drawn yet.
- **Transparent underneath:** a new board has no background layer; a
  checkerboard shows through, and what is sent or exported keeps the
  transparency. A background is a layer like any other, added if wanted.

## Export

Three ways out (the user's answer):

- **Download PNG:** the visible layers flattened into one PNG at the board's
  size.
- **Download a layer:** any one layer as its own PNG, from the layer list.
- **To the chat:** the flattened board attached to the composer, as an
  attached picture is today, to send with the next message.

**Where they are kept: Manage → Image only.** Each export is saved on the
agent and listed in Manage → Image, not in Manage → Files → Downloads, under
a new origin and filter, **Layer**, beside Uploaded, Generated and Working
folder (D428). The layer pictures saved when a message is sent (the ticked
layers and masks) are tagged Layer there too.

## Stored on the agent

- **One board per conversation,** under `.aida/drawboards/<conversation id>/`:
  - `board.json`: size, the next layer id, layers (id, name, kind, order,
    visibility, tick, opacity, position, scale, rotation), the Generator
    sections, and the Tray (each picture's
    path in Downloads, its section and Send);
  - a PNG per layer.
- Saved a moment after each change, so a reload, a second device or the next
  day opens it as it was.
- **Open in two places at once** (the iPad and the PC): **no live sync**
  (the user's answer). Each saves its own changes; the other sees them when
  reopened. Two drawing at once: the last save wins.
- **Undo** (the user: "canvas part no need save; layer save wins;
  generation wins"):
  - **On the canvas only, with no limit** (the user: "the undo no limit;
    just apply on the canvas"): strokes, fills, shapes, text, moves and layer
    changes, as far back as the visit goes, kept in the page and never
    saved. A reload or another device starts with none. Nothing outside the
    canvas is undone: not a message, a Generator section or the Tray.
  - **To keep it light on a tablet,** each step keeps only what it changed:
    the rectangle a stroke touched, before and after, not a copy of the
    layer; moves, sizes and rotations as numbers.
  - **The saved layers win:** what was last saved to the agent is the board.
  - **Generation wins:** undo never takes back a picture made; the Tray keeps
    every one. Adding one to the layers is a step that can be undone; the
    picture stays in the Tray.
- **Removing a conversation keeps its board** (the user's answer): the
  board's folder stays on disk, with its layers and its Tray list. It is not
  opened again; what it made stays findable in **Manage → Image** (Layer and
  Generated).

## Build order

1. **The page, canvas, tools, pens and layers:** `/drawboard` behind the
   login, the three columns and their phone form, drawing with pressure on an
   iPad and a Samsung tablet, layers, placing a picture, saving and loading.
   Tried live on both devices before going on.
2. **Conversation:** the panel's chat in a frame, alone (D441); the ticked
   layers and masks rendered and their paths in each turn's context.
3. **Generator and Tray:** sections with their number of pictures, chips
   under the text box, `generate_image` drawing with every section on at
   once, each picture into the Tray, + Add to layering; masks to each
   backend.

## Open

Nothing: every question asked so far has its answer above.

## Step 1, as built

[D440](../SUMMARIZE.md#d440), 2026-11-19. Where it differs from the design
above, or settles what the design left open:

- **Files:** `agent/src/boards.js` (the store), `agent/src/routes/boards.js`
  (`/boards/...`), the page in `agent/src/web/routes.js` (`/drawboard`);
  `extension/drawboard/`: `index.html`, `board.css`, `board.js` (the page),
  and pure `geometry.js`, `paint.js`, `history.js`, `api.js`.
- **The calls:** `GET /boards/last`; `GET`/`PUT /boards/:id`;
  `GET`/`PUT /boards/:id/layers/:layer` (a PNG as the body, only for a layer
  the saved board has); `POST /boards/:id/exports?name=` (a PNG, kept in the
  board's `exports/`, recorded with origin `layer`); `GET`/`POST
  /boards/fonts`, `GET /boards/fonts/:file`. All behind the token or the web
  session with its CSRF token.
- **A finger draws until a pen is seen** on that device (remembered in the
  browser); after that a finger only pans, pinches and taps. Without a pen
  (a phone, a finger on a tablet), one finger draws and two move the view.
- **Fingers don't turn the view:** two fingers pan and zoom it. A twist
  turns the chosen layer, with object placement, when the fingers start on it.
- **Corners size a layer evenly** (its ratio kept); there is no edge handle
  to stretch it.
- **The board grows from its right and bottom** (W × H, or dragging the
  right edge, bottom edge or their corner). Picture layers and masks that lie
  flat on the board grow with it, so its new area can be drawn on; a moved,
  sized or turned layer keeps its own size.
- **The first picture sets the board's size** only while nothing has been
  drawn; before that, an empty board is 1024 × 1024, and while it is still
  empty W × H may also be made smaller.
- **Placing a picture** in step 1 is from the device: **+ Picture** in
  Layering, or with object placement. From the Tray, Manage → Image or the
  history comes with steps 2 and 3.
- **↓ PNG** (the visible layers flattened, masks and the placement mask left
  out) and **↓ Download this layer** (a row's ⋯: the layer at the board's
  size, as it sits on it).
- **Zoom** is also a tool (tap to zoom in, Alt-tap out), and buttons: −,
  Fit, 100%, +. The board stays fitted to the window until it is zoomed or
  panned by hand.
- **Not yet tried on a real iPad or Samsung tablet;** tried in headless Chrome
  with emulated pen (pressure), touch and mouse input.

## Steps 2 and 3, as built

[D441](../SUMMARIZE.md#d441), 2026-11-19, in one commit (the two share the
agent's board context and the page's saving). Where they differ from the
design above, or settle what it left open:

- **The Conversation tab** frames `/?embed=board&c=<id>`: the web panel with
  everything but the chat hidden (the bar, the workspace and chat tabs, New
  and Delete, Page, Tabs, Selector, the screenshot items). The agent lets
  that one view be framed by its own pages only (`frame-ancestors 'self'`);
  everything else stays unframeable. The chat's own picker is the
  conversation selector: choosing another opens its board. The frame and
  the board talk by `postMessage` on the agent's origin only.
- **The board goes with every message, from either place,** because the
  agent adds it: when a turn starts in a conversation that has a board, its
  system text ends with the board's context (its size, each ticked layer
  and mask by path, the sections on with their models, counts, parameters
  and prompts). A side panel message in the same conversation gets the same.
- **Renders for the model:** the page keeps each ticked layer rendered at
  the board's size in the board's `send/` folder, as the board changes
  (`l002.png`; a mask as `l005-mask.png`, transparent where the picture may
  change, and `l005-guide.png`, white there on black; the placement mask as
  `l003-placement.png`, outlines and numbers on white). Unticking a layer
  removes its render. The paths are the live files, not a copy per message.
  `generate_image` and `ready_images` read pictures from there in the board's
  conversation, and Manage → Image tags them Layer.
- **`generate_image` in a board conversation with a section on** takes
  `sections` (`{ name, prompt }`, each section's prompt written by the
  model), `reference_images`, and `masks` by id (as `l005`). It is offered
  even where the chat itself does not draw. Each section is one
  `makeImage`, all at once, with its own image model, parameters and count.
  One mask on a model that takes one goes as its mask; otherwise each mask
  goes as its own guide picture after the references, said by number with
  its name and description. Never merged. With no section on,
  `generate_image` is as it was.
- **The Tray** is the agent's (`tray.json`): every picture made in a board
  conversation, with its section, model, prompt as sent, references, size,
  time, cost (a request's shared among its pictures), its Send's time, and
  the person's last words (the Send's heading). It is served only from
  Downloads. The page reads it every few seconds while open.
- **`board_place` and `board_tick`** are queued by the agent (`ops.json`)
  and applied by the page, which holds the board while it is open, as
  undoable steps; a save that has not seen a queued action is refused, so
  the page applies it first. A board that is closed gets them when opened.
- **Generator:** a section's model is any picture model ticked on a key
  (the chat's Settings → Image list); its parameters are that model's
  family's column of the Settings → Image table, `count` only where a key
  makes several (`GET /boards/params`). A new board's first section, from
  the conversation's Settings → Image, is not saved until something on the
  board changes, so opening a conversation in the drawboard does not give it
  a board.
- **Chips:** in the board's chat, under the text box, a chip a section on
  (name · model · ×count) and how many layers are ticked; a tap turns that
  section off, holding it opens it in Generator. The side panel and web
  panel say "Drawboard: N sections · N ticked", which opens the board.
- **→ Chat** attaches the visible layers, as one picture, to the message
  being written in the board's chat, and keeps it under Layer.
- **References in the Tray** show each layer as it is now, by its id.
- **↪ Go to chat** scrolls the chat to the picture; one further up than the
  chat shows is said.
- **Not tried with a real key yet** on the board; the agent's side was
  tested with fake image models, the page in headless Chrome against a test
  agent with no keys.

## The drawboard from the chat (D452)

A tick in Chat → Tools, **Drawboard**, off until ticked (`session.autoBoard`),
offers the board tools; the board's context goes with each message either
way.

| Tool | Own board | Another conversation's |
|---|---|---|
| `board_read`: all, a part (board, layers, tray, generators) or one item by id; `see` for a layer's or Tray picture's pixels | ✓ | ✓ by its id, read only |
| `board_layer`: name, eye, tick, opacity, centre, scale, rotation, a mask's colour and description, a shape's look, move (top, bottom, above, below, into a group, out of it), delete; a group with all it holds (D622) | ✓ applied now | — |
| `board_generator`: add, change, remove; checked against its image model | ✓ applied now | — |
| `board_size`: larger only once sized | ✓ applied now | — |
| `board_tray`: remove | ✓ | — |
| `board_add`: paint, mask, text, a Tray picture (D453), a shape, a group (D622) | ✓ applied now | — |
| `board_draw`: brush, eraser, shapes, fill, lasso (D454) | ✓ by the page | — |
| `board_export`: the board or a layer as a PNG (D454) | ✓ by the page | — |
| `board_split`: a picture into layers, paid for (D622) | ✓ by the page, open only | — |
| `board_maps`: a picture's maps, paid for (D622) | ✓ by the agent | — |
| `board_place`, `board_tick` | ✓ applied now | — |

**Ids:** layers `#l001`…, Tray pictures `#ti1`…, generators `#g1`… (sections
until D452: `s1` is read as `g1`, a default "Section 1" as "Generator 1").

**Changes the agent applies itself.** The page holds the board while it is
open and saves all of it, so a write behind it would be overwritten. So a
change is applied to `board.json` and queued in `ops.json` in one
synchronous step, with its final values and `applied: true`. An open page
takes it within 3 s (each a step undo can take back; a mask's colour is
painted again, as its pixels may be in the old one); applying it twice
changes nothing more. A save from a page that has not taken it is refused
(409) until it has. A board never opened keeps its last 500 queued actions,
the agent's own going first.

**New layers (D453).** The agent gives the id (`nextId`), writes the
layer, and queues an `add` with every layer it made (a placement mask too,
for the first text or picture) and where (`above`). A paint layer or a mask
needs no pixels. A Tray picture that is a PNG is copied as the layer's
pixels; any other is drawn by the page from the Tray (`from.tray`). A text
layer's size is estimated; the page draws it with its font, measures it and
sets the true size, its centre kept, and draws it again when its words,
font, size or colour change (the agent drops its old pixels). An open page
that made a layer under the same id meanwhile gives its own the next one.

**Drawing and export (D454).** Only the page can draw, so `draw` and
`export` are queued, not applied. The agent knows a board is open when its
page looked at its status in the last 8 s (it looks every 3 s while shown);
then the call waits up to 15 s for the page's result (`POST
/boards/:id/ops/:n/result`, or, for an export, the upload naming the action
in `?op=`), and says what was done, or why not. Otherwise it says it is
queued. The page draws with its own tools (`brushOp` driven by the points,
the shape painter, fill, a lasso outline filled in), each a step undo takes
back, and puts its tool settings back after. An export lands in
`exports/`, Manage → Image (Layer), and is a picture this conversation can
use. The page also takes actions queued before its first look (a board
opened hidden, or acted on while loading), which a change of status alone
never showed.

## Not in v1

Cutting an object out of a picture to place it; two devices drawing on one
board at once; brushes beyond the four; moving, copying or deleting with
the lasso; flipping a layer; cropping the board; merging
layers; exporting as PSD. (Duplicating and grouping came with D622.)

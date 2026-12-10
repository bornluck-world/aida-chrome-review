# Plan D622 (drawboard): nested layers, SVG and 3D, on Nano Banana 3

Status: **the go given 2026-12-11.** Step 1, the test, is next.

Asked:
- "i want to revamp drawboard … mainly adopt nano banana 3";
- "mainly focus on svg";
- "layering max 6? focus nested layering";
- a video of **Map→3D**: a page that turns one picture and up to six Nano
  Banana 3 maps into a 3D scene whose lights can be moved;
- "both idea need to combine, all feature inside this video are needed".

Every screen, in text: [drawboard-svg-ui.md](drawboard-svg-ui.md).

Map→3D's features are all wanted; its code, samples and look are not copied.

The drawboard as it is today: [drawboard.md](drawboard.md).

## What the user answered

| Asked | Answer |
|---|---|
| **Both** | |
| How deep layers nest | 3 levels by default, can be changed |
| The test on the user's Google key, about $1 | allowed, and started |
| Size of maps and filled backgrounds | 1K, can be changed |
| **Flat** | |
| Where the layer list sits | the Layering tab at the right, as now |
| What a tap chooses in a group | the outermost first, each tap one deeper |
| Pen strokes | pixels, as now |
| When the area behind cut-out objects is filled | at once, when splitting |
| **3D** | |
| Where the controls sit | a 3D tab at the right |
| What it shows | the whole board |
| Whether its light shows in Flat | not until Keep |
| Whether objects can be moved in it | yes, with the lamp's handles |
| When missing maps are made | asked when 3D opens |
| Text, shapes and drawings in it | flat cards standing in the scene |
| Samples | six, as in the video |
| Three.js, for the camera and the handles | yes |

## In short

**One board, two views.** The same nested layers, seen two ways by a switch
above the canvas:

```
                 [ Flat | 3D ]
```

- **Flat** is the drawing board: an SVG of layers inside groups, 3 levels
  deep by default. Draw, type, move, split, export.
- **3D** is everything in the video, on those same layers: turn the picture,
  move lamps about in it, change the sun.
- **Nano Banana 3's maps join them.** The map that shows which pixels are
  which object makes the layers; the depth and normals give each layer its
  shape and how it takes light.
- **What is done in one shows in the other.** Hide, move or delete a layer in
  Flat and it is so in 3D. **Keep** in 3D puts the lit, turned scene back in
  Flat as a group of layers, which can be drawn on and exported as SVG.

## The six maps

Each picture on the board can have six:

| Map | What it is | In Flat | In 3D |
|---|---|---|---|
| Colour | the picture | the picture | what is seen |
| Depth | a rainbow: red near, blue far | which object is in front | the shape |
| Normals | which way each surface faces | – | the light; a sharper shape |
| Segments | one flat colour per object, on black | cutting objects out | objects shown or hidden |
| Background | the picture, objects taken away | behind a moved object | behind an object |
| Background depth | the depth of that | – | the shape behind an object |

Colour is the picture itself. Nano Banana 3 draws the other five, or the
user drops their own in. Not all are needed:

| To | Maps to make | Requests | About (1K / 2K) |
|---|---|---|---|
| see it in 3D and light it | depth, normals | 2 | $0.07 / $0.10 |
| cut objects out | segments, background | 2 | $0.07 / $0.10 |
| everything, holes filled | all five | 5 | $0.17 / $0.25 |

Thinking tokens are extra. A map is made once and kept.

**The 6 is maps, not layers.** A picture can have more than 6 objects: 6 is
only the most that Google's own split gives (see Split).

## Flat

### Layering tab: nested

```
Levels [3]                + Layer  + Group  + Mask  + Picture

▾ #l010 Street         maps 6/6    👁 ☐ ⋯
    #l011 "KYOTO"         text     👁 ☐ ⋯
    #l012 Lantern                  👁 ☐ ⋯     cut out (1st level)
  ▾ #l013 Bicycle                  👁 ☐ ⋯     cut out (1st level)
      #l014 Basket                 👁 ☐ ⋯     cut out (2nd level)
      #l015 Frame                  👁 ☐ ⋯
    #l018 Background               👁 ☐ ⋯
```

- **Fold** a group with ▾. **Drag** a layer into, out of or between groups.
- **A group acts as one thing:** hide, opacity, move, resize, rotate,
  duplicate, delete, export.
- **Ticking a group** sends it to the model as one picture; ticking a layer
  inside sends that layer alone.
- **Ungroup** puts its layers back one level up, where they were.
- Masks and the placement mask stay outside groups.

### Levels: 3 by default, can be changed

- **Levels** is how many times down a picture may be taken apart: the
  picture (1), one of its objects (2), a part of that object (3).
- Set at the top of Layering, **1 to 6**, kept with each board. A new board
  starts at 3.
- **Split** is greyed out on a layer already that deep, and its title says
  why. Lowering it removes nothing.
- It limits splitting only. Groups made by hand, and groups inside an SVG
  Google made, are kept however deep they are.

### Split into layers

On a picture's ⋯ menu. Two ways, the price shown on each:

| | **Keep my pixels** (default) | **Fill in what is hidden** |
|---|---|---|
| How | the segments map cuts the picture | Nano Banana 3's own split |
| Pixels | the picture's own | drawn again; may shift |
| How many | as many as it finds | 3 to 6 |
| An object partly behind another | stays partly cut off | drawn whole |
| Hair, glass, smoke | hard edges | soft edges |
| Cost, at 1K | 2 requests, about $0.07 | 1 request, about $0.20 |

**Keep my pixels,** step by step:
1. The objects found are outlined on the board. The 6 largest are chosen to
   start with; **tap an object** to choose it or leave it out.
2. **Make layers:** the chosen ones become layers, in front-to-back order where there is a
   depth map, inside a group in the picture's place. Each keeps its own part
   of the maps, so it has its shape in 3D.
3. At once, the picture with them taken away is made too, as the Background
   layer: filled only where they were, the rest its own pixels.
4. The picture as it was stays in the group, hidden.

Splitting an object again does the same one level down. Nothing splits by
itself.

### SVG

- **Make SVG,** on a layer's ⋯ menu or for the board: Nano Banana 3 makes an
  SVG, whose groups, text and pictures become layers in a new group. SVG
  requests have no follow-up turns.
- **Output: Picture or SVG,** on a generator whose model makes SVGs. In the
  Tray and the chat an SVG shows as its PNG.
- **Text and shapes** are vector: sharp at any zoom, changed later.
- **Brushes, eraser, fill** stay pixels, so the Pencil and S Pen feel as
  they do now.
- **Export:** ↓ SVG beside ↓ PNG, for the board or one group.
- **Not all vector:** photos and painted parts are pictures inside the SVG.

## 3D

**[ Flat | 3D ]** above the canvas turns it to 3D and opens a fifth tab at the
right, **3D**, which holds the video's controls in five folding parts:
Samples, Maps, View, Geometry, Light
([as drawn](drawboard-svg-ui.md#10-the-3d-tab)).

**Opening 3D on pictures with no maps asks first:** which pictures, quick
(depth and normals) or full (all five), and the price. Nothing is spent
until it is pressed; 3D opens without them otherwise.

### Every feature in the video

| In the video | On the drawboard |
|---|---|
| **Samples:** six ready scenes | six of our own, made with Nano Banana 3; tapping one adds it to the board as a picture with its maps. About $1.20 to make once, asked first |
| **Drop a picture and its maps anywhere,** sorted automatically | the same, on the canvas or the tab. One sorted wrong is dragged to the right slot |
| **Six map slots,** drop or click, ✕ to clear | the same, for the chosen picture; and **Make what is missing,** which Map→3D does not show |
| **Colour, Depth, Normals, Segments** | the same |
| **Surface, Points; Point size** | the same |
| **Detail** (High) | Low, Medium, High; Medium to start on a tablet |
| **Show segmented objects only** | the cut-out layers without the Background |
| **Show foreground objects** | off: the Background alone, objects gone |
| **Sway camera** | the same |
| **Depth encoding** (Auto) | Auto, Rainbow, White is near, Black is near |
| **Fit depth range to the normals** | the same |
| **Depth range** (1 : 2.5) | the same |
| **Depth curve** (Logarithmic) | Logarithmic, Linear, Inverse |
| **Field of view** (60°) | the same |
| **Edge cut** (14%) | the same |
| **Refine with normals, Smoothing** | the same |
| **Sky** (Far backdrop) | Far backdrop, As the depth says, Hidden |
| **Relight, Sun strength, Sun angle** | the same |
| **+ Add light;** a colour, a brightness and ✕ each | the same, the colour from the board's own picker, as RGB or hex |
| **A lamp's handles:** arrows, small squares, centre | the same, by mouse, finger or pen; **objects have them too** |
| **Reset view** | the same |
| **Drag to turn, right-drag or two fingers to pan, scroll to zoom, W A S D Q E to fly** | the same; pinch to zoom on a tablet; undo and redo for lamps |
| **The line of numbers:** points, triangles, size, depth kind, agreement with the normals, how much the background fills, time | the same |

The video shows one value of each list (in brackets); the other values are
this plan's.

### Where the two join

- **Every layer is in 3D,** the whole board at once, nested as in Layering.
  Masks are not. An object's eye hides it in both.
- **Move it in either.** Moved in Flat, it moves in 3D. Moved in 3D, it moves
  in Flat; nearer makes it larger there and in front of what it passed.
- **Text, shapes and drawing** stand in the scene as flat cards, lit too. Each
  has a **Distance** slider; to start, they are in front of everything.
- **Lamps and the sun light the whole board.** Several pictures with maps
  stand side by side under them.
- **Flat never shows the light** until it is kept, in one of the two ways
  below.
- **Keep as layers:** the scene as it is on screen becomes a new group, with
  the same nesting, each layer lit and turned as a picture. In Flat it can be
  drawn on, split again, ticked for the model, and **exported as SVG**.
- **Keep as a picture:** the same, as one layer. If the view was not turned,
  either lines up with the original pixel for pixel.
- **A picture that has no maps** stands as a card, with Make what is missing.
- The lamps, the sun and the view are kept with the board.

### What it cannot do, as in the video

- **Small turns only.** There is nothing behind what the picture shows:
  turned far, objects tear and black holes open.
- **The picture's own shadows stay** under the new light, and lamps cast
  none.
- **Fine things break up:** railings, leaves, ladders.
- **3D cannot go in an SVG.** An SVG holds the kept layers as pictures; text
  stays editable only in layers that were not kept from 3D.

## The rest

- **Edit this layer only** (⋯): a prompt; only that layer is sent and
  replaced, its place and size kept, the one before kept hidden. Its maps
  are then out of date, and said to be.
- **A new generator** starts on Nano Banana 3 when a Google key has it
  ticked. The other image models stay.
- **From the chat,** with Drawboard ticked: `board_read` shows groups, maps
  and lamps; `board_layer` moves layers between groups; `board_add` adds
  groups and shapes; new `board_split` and `board_maps` split a layer and
  make its maps. Like `generate_image`, they spend money without asking each
  time. The camera and lamps are moved by hand only.
- **Every step can be undone.** Pictures made stay in Downloads.
- **Unchanged:** the Conversation, the Tray, masks, pens and palm rejection,
  one board per conversation. Boards made before open as they are.

## How it is built

### What Google documents

[Image docs](https://aistudio.google.com/docs/image-generation),
[model page](https://aistudio.google.com/docs/models/gemini-nano-banana-3),
[developers' guide](https://cloud.google.com/blog/topics/developers-practitioners/devs-guide-to-nano-banana-3),
read 2026-12-11 (the image docs' last half not in full). None tried yet.

| | Asked with | Documented | Not stated |
|---|---|---|---|
| Depth | a prompt listing a colour for each distance | 0 m black, 0.8 red, 1.83 yellow, 3.23 green, 5.28 cyan, 8.71 blue, 16.5 magenta, white at infinity | accuracy |
| Normals | a prompt with the formula | `R=(1-nx)/2·255, G=(1+ny)/2·255, B=(1+nz)/2·255`; +x right, +y up, +z to the viewer; lined up 1:1 | |
| Segments | "each … in a distinct solid color, the other pixels … solid black" | hundreds in one picture | names for the colours |
| Background | no map of its own: an edit that takes the objects away | layer 0 of a split is one | |
| Background depth | none: the depth prompt on the Background | | |
| Split | a prompt naming the layers | 3–6 PNGs, background first | whether a transparent picture is taken |
| SVG | `imageConfig.task: "SVG_LAYERING"` | one SVG and a flat PNG; text and groups | nesting, how many layers, price |

Google's examples ask for one map a request. Several in one is not stated,
so five maps are five requests.

### Asking Google

- `generateKeyImage` (`agent/src/providers/antigravity.js`) calls
  `generateContent` on `v1beta`. The model page names the SVG task there;
  the maps need nothing but a prompt and a picture. Google's own examples
  use `/v1beta/interactions`, which AIDA does not call: only if the first
  will not do, as `store: false` is not known to work there.
- **Today a split would lose every layer but the first:** `pictureOf` takes
  one picture a candidate. It must keep all, in order, without thinking
  pictures, and keep `image/svg+xml` beside its PNG.
- Splits and SVGs wait 6 minutes (`KEY_IMAGE_LARGE_TIMEOUT_MS`). One that
  times out is not sent again: it may have been billed.
- **A layer's shape is kept:** Google draws 14 ratios, a layer can be any.
  The layer is cropped to what is drawn, padded to the nearest ratio, and
  the answer cropped and put back in the same place.
- **An object sent again** (a deeper split) goes on a plain background, not
  as a transparent picture.

### The maps

- Kept as `maps/<layer>-<map>.png` in the board's folder, and `maps` on the
  picture's layer. They are not layers and have no id. The lamps, sun, view
  and geometry are `scene` on the board.
- **A cut-out object has no files of its own:** it reads its picture's maps
  through its own shape, so splitting and nesting cost no more maps.
- **Maps go out of date** when the picture's pixels change. That is said,
  and they are made again only when asked.
- **Segments:** the near-black is background; each other colour is an
  object, its edge colours given to the nearest, specks dropped. Objects the
  user names are asked for in set colours, so each colour has a name.
- **Dropped files** are sorted by what they look like (mostly black and flat
  colours: segments; mostly blue-violet: normals; rainbow: depth), then by
  file name.

### 3D

- A WebGL2 canvas, open only while 3D is. A picture becomes a grid of points
  pushed back by its depth map, cut where the depth jumps (Edge cut), one
  mesh for each cut-out object and one for the Background behind.
- The depth's range is fitted to the normals; the normals give the light.
- **Detail:** High is 720 points across, as in the video (about 290,000
  points); Medium 480; Low 320. It covers the whole board, so several
  pictures share it.
- **Keep as layers** draws each layer alone from the same view, at the
  board's size, back to front.
- **Three.js (MIT), vendored,** for the camera and the lamp handles. D439
  settled on no library but `perfect-freehand`; the user allowed this one.
  Loaded only when 3D is opened.

### The board's file

- `board.json` becomes version 2. `layers` stays one list, bottom first, and
  a layer gains `parent`: its group's id, or none; and `distance`, where it
  stands in 3D. Ids, ticks and the agent's queued changes work as they do.
- New kinds: `group`, `shape`, and `vector` (a path from an SVG).
- `cleanBoard` refuses a parent that is missing, is not a group, or makes a
  loop.
- A version 1 board is read as version 2 with no groups. Its file is copied
  to `board.v1.json` before the first save as version 2.

### On screen

- One `<svg>` in place of the stack of canvases: `<g>`, `<image>`, `<text>`,
  `<path>`.
- The pixel layer being drawn on is lifted out to a canvas, between what is
  below and above it, and put back when another layer is chosen. A stroke
  therefore costs what it does today.
- **The main risk is the iPad** (Chrome there is WebKit). If one SVG is slow
  or wrong there: nested page elements, one a layer, and the SVG made only
  on export.

### An SVG is not trusted

It comes from outside and goes into a page that holds the login session.

- The page reads it inert (`DOMParser`) and copies across only what is on a
  list: groups, text, shapes, paths, gradients, filters, clips and embedded
  PNG, JPEG or WebP.
- Dropped: scripts, event attributes, `foreignObject`, links, style sheets,
  and any address outside the file.
- Size and element limits; ids renamed, so two SVGs cannot clash.
- The agent keeps the file as it came and serves it sandboxed
  (`Content-Security-Policy`). A board not open gets it when next opened, as
  Tray pictures do (`from: { tray }`).
- A font the device lacks is replaced by the nearest built-in one, and said.

## Steps

One commit each, with tests and docs.

| # | Step | Done when |
|---|---|---|
| 1 | Test Nano Banana 3 | the table below is filled in |
| 2 | Agent: maps, splits, SVG | a test server's maps, layers and SVG are kept, priced and shown |
| 3 | Flat: groups and SVG | old boards look the same; groups survive a reload; SVG exports |
| 4 | Layering: nested, Levels, Split | an object taken out, and a part out of it, all undoable |
| 5 | 3D: maps, view, geometry | a picture and its maps dropped in turn, and every switch does its job |
| 6 | 3D: light, moving | lamps, sun and objects move; what is set is there after a reload |
| 7 | The two joined | a layer moved in one moves in the other; Keep as layers comes back nested, and out as SVG |
| 8 | Samples, generator, Make SVG, Edit this layer only | each works on the board |
| 9 | Chat tools | the chat's model reads, splits and moves layers |

### Step 1: the test

On the user's Google key, with two made-up pictures: nothing of the user's
is sent. **Ten requests at 1K, about $1 in all.** Any more is asked first.

| # | Request | To find out |
|---|---|---|
| 1 | an SVG poster from words, with groups inside groups | does `generateContent` take it; does it nest; are groups named |
| 2 | an SVG from that poster's PNG | how much becomes vector; which fonts |
| 3 | the poster split into 6 named layers | are 6 kept, in order; how far the background drifts |
| 4 | a street scene to test on | |
| 5 | its depth | do the colours follow the prompt's distances |
| 6 | its normals | do they agree with the depth |
| 7 | its segments, two objects named with colours of their own | do the edges line up; are colours flat; are the colours asked for used |
| 8 | its background | do untouched pixels stay |
| 9 | the background's depth | does it match 5 where nothing was taken away |
| 10 | segments of one object cut from 4 | does a second level work |

Also noted for each: time, size and cost.

**What changes with the answer:**
- **1 is flat:** nesting comes from Split, as planned.
- **7 or 10 is poor:** Split's default becomes Nano Banana 3's own.
- **5 or 6 is poor:** 3D is asked about again before step 5.

## Open

- **The samples' scenes:** settled when they are made.
- **iPad and Samsung:** tried by the user after steps 3 and 6.

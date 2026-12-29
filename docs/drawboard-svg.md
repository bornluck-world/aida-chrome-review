# Plan D622 (drawboard): nested layers, SVG and 3D, on Nano Banana 3

Status: **all nine steps done**, 2026-12-11.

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
| The test on the user's Google key, about $1 | allowed; done, $0.96 |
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

- **Flat** is the drawing board: layers inside groups, 3 levels deep by
  default, read from an SVG and saved as one. Draw, type, move, split, export.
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
| see it in 3D and light it | depth, normals | 2 | $0.10 / $0.14 |
| cut objects out | segments, background | 2 | $0.10 / $0.14 |
| everything, holes filled | all five | 5 | $0.25 / $0.34 |

The 1K prices are as measured, thinking included; 2K is not tried yet. A map
takes about 15 seconds, is made once and kept.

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
| Pixels | the picture's own | drawn again; may come back the wrong size or in the wrong place |
| How many | as many as it finds | 3 to 6 |
| An object partly behind another | stays partly cut off | drawn whole |
| Hair, glass, smoke | hard edges | soft edges |
| Cost, at 1K | 2 requests, about $0.10 | 1 request, about $0.22 |

**Keep my pixels,** step by step:
1. The objects found are outlined on the board. The 6 largest are chosen to
   start with; **tap an object** to choose it or leave it out.
2. **Make layers:** the chosen ones become layers, the one standing lowest in the
   picture in front, inside a group in the picture's place. Each keeps its own part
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
| **Samples:** six ready scenes | six of our own, made with Nano Banana 3; tapping one adds it to the board as a picture with its maps. The street made in the test is the first; the other five cost $1.52 |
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
| **+ Add light;** a colour, a brightness and ✕ each | the same, the colour from the browser's picker, as RGB or hex |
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
read 2026-12-11 (the image docs' last half not in full). What the test found
is under [Step 1](#step-1-the-test).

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
- **`generateContent` takes everything** (the test), `store: false` with it.
  Thinking can be minimal, medium or high; low is refused. Measured again
  2026-12-29 (D656), one picture at 1K each: 276 thinking tokens at minimal,
  588 at medium, 888 at high, and 509 with none asked, so Google's own sits
  near medium; $0.036 to $0.040 in all. Maps at medium:
  high on an SVG cost more than its pictures did ($0.16 of $0.28). Opaque
  pictures come as JPEG, and asking for PNG is refused.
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
  user names are asked for in set colours, so each colour has a name. The map
  comes as a JPEG, so about 2% of it, at edges, is between colours.
- **A part is kept inside its object:** on the second level the map drew
  spokes the cut-out had lost.
- **The Background's depth is on a scale of its own** (1.29 times the
  picture's, in the test): fitted to the picture's depth where nothing was
  taken away.
- **Dropped files** are sorted by what they look like (mostly black and flat
  colours: segments; mostly blue-violet: normals; rainbow: depth), then by
  file name.

### 3D

- A WebGL2 canvas, open only while 3D is. A picture becomes a grid of points
  pushed back by its depth map, cut where the depth jumps (Edge cut), one
  mesh for each cut-out object and one for the Background behind.
- The depth's range is fitted to the normals; the normals give the light.
- **Objects must meet the ground.** The test's depth had the ground near the
  camera too close: a pot 1.7 m away stood on ground 0.3 m away. Put right in
  [step 5](#step-5-3d-maps-view-geometry).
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

- **Nested page elements, one a layer; the SVG is made on export** (step 3).
  One `<svg>` for the whole board was the plan, with this as what to do if an
  iPad drew it slowly or wrong. Taken from the start: a stroke costs what it
  did, and a painted layer is never made into a PNG just to be shown.
- A group is a box, a painted layer or picture a `<canvas>`, and text, a
  shape or a vector part an `<svg>` of its own, sharp at any zoom.

### An SVG is not trusted

It comes from outside and goes into a page that holds the login session.

- The page reads it inert (`DOMParser`) and copies across only what is on a
  list: groups, text, shapes, paths, gradients, filters, masks, clips, `use`
  of something in the same file, and embedded PNG, JPEG or WebP.
- Dropped: scripts, event attributes, `foreignObject`, links, style sheets,
  and any address outside the file. Both SVGs in the test fetched Google Fonts
  from a style sheet: the fonts are named to the user instead.
- **A group may be a mask over a picture other groups share** (the test's
  hat, dress and basket were): each is drawn out to a picture of its own, so
  it can be moved.
- Size and element limits; ids renamed, so two SVGs cannot clash.
- The agent keeps the file as it came and serves it sandboxed
  (`Content-Security-Policy`). A board not open gets it when next opened, as
  Tray pictures do (`from: { tray }`).
- A font the device lacks is replaced by the nearest built-in one, and said.

## Steps

One commit each, with tests and docs.

| # | Step | Done when |
|---|---|---|
| 1 | Test Nano Banana 3 | **done** |
| 2 | Agent: maps, splits, SVG | **done** |
| 3 | Flat: groups and SVG | **done** |
| 4 | Layering: nested, Levels, Split | **done** |
| 5 | 3D: maps, view, geometry | **done** |
| 6 | 3D: light, moving | **done** |
| 7 | The two joined | **done** |
| 8 | Samples, generator, Make SVG, Edit this layer only | **done** |
| 9 | Chat tools | **done** |

### Step 1: the test

Done 2026-12-11 on the user's Google key, with two made-up pictures. Ten
requests at 1K, **$0.96** by the tokens Google counted and its listed prices.
The pictures are in `aida-temp-script/d622-nb3-test/` on the user's PC, not
in git.

| # | Request | Time | Cost | What came back |
|---|---|---|---|---|
| 1 | an SVG poster from words | 155 s | $0.28 | **nested 4 deep, every group named as asked.** Text and lines vector; two pictures; the parts (hat, dress, basket) rough masks over one of them |
| 2 | an SVG from that poster's PNG | 79 s | $0.13 | the picture kept well, the title back as text, two levels of groups |
| 3 | the poster split into 6 | 30 s | $0.22 | all 6, in order, what was hidden drawn in; **the basket came back about three times too large and in the wrong place** |
| 4 | a street scene | 6 s | $0.04 | 1344 × 756 |
| 5 | its depth | 16 s | $0.05 | follows the colours asked for; the near ground too close |
| 6 | its normals | 16 s | $0.05 | lines up; right by eye, not measured against the depth |
| 7 | its segments | 12 s | $0.05 | **six objects, lined up to thin leaves and brackets; the two named came in the colours asked for** |
| 8 | its background | 14 s | $0.05 | no shift; 2% of untouched pixels changed noticeably |
| 9 | the background's depth | 16 s | $0.05 | the same shape at another scale; once fitted, 7% off at the middle |
| 10 | segments of the bicycle | 10 s | $0.05 | **a second level works:** basket, wheels, saddle, handlebars, frame |

**So:**
- **Keep my pixels is the default,** as planned. With the six objects cut out
  and moved about, the street still looked like a photograph.
- **Fill in what is hidden** shows its layers before they are taken, since one
  can be wrong.
- **What cutting out gets wrong:** wheel spokes are lost at 1K; a cat's tail
  behind an armrest stays in two pieces; a lantern's glow stays on the wall
  when the lantern is moved.
- **Make SVG** is the dearest and slowest: its price and about 1 to 3 minutes
  are said before it is asked for.

The prompts that worked, for step 2:

- **Depth:** Google's, with its sixteen distances, and "Keep every object at
  its exact pixel position."
- **Normals:** Google's, with the formula.
- **Segments:** "Segment each foreground object in a distinct solid color; the
  other pixels will be solid black. The bicycle is pure red (255,0,0). … Every
  other separate object is a distinct solid color of its own. Buildings,
  ground and sky are solid black. Keep every object at its exact pixel
  position. No gradients, no borders, just solid colors."
- **Background:** the picture and its segments: "Image 1 is a photograph.
  Image 2 marks in colour the objects to take away. Remove exactly those
  objects from image 1 …, with their shadows, and fill in what was behind
  them … Keep everything else in image 1 exactly as it is: same framing, same
  camera, every other pixel in its place."

### Step 2: the agent

- **Jobs** (`agent/src/board-jobs.js`): `POST /boards/:id/jobs` starts one
  (`maps`, `split`, `svg` or `edit`), `GET` says how far it is and what it has
  cost, `DELETE` stops it. Each request is sent once. A job goes on with the
  page closed; it is forgotten when the agent restarts, its files are not.
- **A map is on the board as it comes,** through the queue the chat's changes
  use, so a page left open cannot save over it.
- **What a job is made of** is the layer's saved pixels, or what the page sends
  first (`PUT /boards/:id/input/…`): a group flattened, the objects to take away.
- **Out of date:** a layer counts how many times its pixels have changed
  (`edits`), and each map keeps the count it was made at.
- **An SVG** is kept as it came, in Downloads too, and served with
  `default-src 'none'; sandbox`. Its PNG goes to the Tray.
- **The cost** comes from the tokens Google counts, and is now shown for every
  picture a Google key makes.

### Step 3: groups and SVG

- **A group has no place of its own.** Each layer keeps its own on the board;
  moving, sizing or turning a group changes each layer in it. A group's eye
  and opacity are its own.
- **The list** stays bottom first, a group straight after what it holds
  (`extension/drawboard/tree.js`, used by the page and the agent).
- **An SVG comes in** by **+ Picture** (`svgin.js` reads it, `svg.js` says
  what is let in). Text set in one face on one line is a text layer; a run of
  shapes is one vector layer; a group that is masked, clipped, filtered,
  skewed or mirrored is kept whole. Both of the test's posters come in with
  their groups and names, and look as Google drew them but for the fonts.
- **An SVG goes out** by **↓ SVG**, on the top bar and on a group: kept on the
  device and in Downloads. The fonts are named in it, not packed into it. One
  that went out comes back in as the same layers.
- **The shapes tool makes a shape layer,** which its options change while it
  is chosen; on a chosen mask it draws into the mask, as before.
- **Boards from before** were compared picture by picture, old page and new:
  the same but for the edges of text, which are sharper.
- **Mended on the way:** the first picture on an empty board gave it no size,
  so nothing could be saved.

### Step 4: Levels and Split

- **What is cut out** is worked out on the page (`extension/drawboard/cut.js`,
  pixels in and pixels out); asking for it and choosing is `split.js`; the
  dialogs and the bar that shows a request being made, `making.js`.
- **Taking an object out of a picture** makes a group with the picture's name:
  the objects, the Background, and the picture as it was, hidden. **A part out
  of an object** makes Rest of it instead of a Background, since nothing of a
  scene is behind it: one request.
- **One undo step** for either, and nothing is made unless all of it is: when a
  request fails, the objects chosen stay chosen.
- **A cut-out remembers its picture** (`cut`: whose, where in it, how deep), so
  its 3D shape can be read from that picture's maps.
- Tried on the test's street and bicycle, with a stand-in for Google: no new
  requests were paid for.

### Step 5: 3D: maps, view, geometry

- **From the front, 3D is Flat.** A board point is a ray from the camera, and
  depth is only how far along it: so a picture's shape is right, or wrong,
  without anything moving on the board.
- **The code:** `scene.js` (what is kept, where things stand) and `depth.js`
  (shapes from maps) are numbers in and out, with tests; `view3d.js` draws, and
  loads Three.js; `three-d.js` is the tab and puts them together.
- **Objects on the ground:** the normals say how a floor lies, and are trusted
  over the depth where it is drawn nearest. Then each object is moved to the
  depth of the floor under its foot; what stands on another goes with it.
- **An object's edge** takes the depth of its inside, so what is behind it does
  not stretch its outline.
- **Where depth jumps** (Edge cut), the surface is laid on the farther side:
  from the front there is no gap, and turned, the nearer thing is free of it.
- **Depth range 1 : 2.5** is what it is when there are no normals to fit to;
  on the street it fits to about 1 : 9.
- **Time:** about 1 second to make the street's shape at High, 0.3 at Low, on
  the user's PC.

### Step 6: 3D: light, moving

- **Chosen in 3D, it has handles.** A tap chooses a lamp, or the outermost
  group round an object, then what is in it. Nothing has handles until it is
  chosen there.
- **What is dragged is seen at once where Flat will have it.** Something
  moved nearer by half is twice as large in Flat, and from the front looks
  the same in both.
- **Passing:** in Layering an object goes above what it came in front of, or
  below what it went behind, among those beside it. Nothing goes behind a
  Background by being moved farther: in Flat it would be hidden.
- **Distance** changes only how far off it is: Flat stays as it is. It is for
  anything in 3D, not cards alone.
- **Back to its place** puts a cut-out piece where it was cut. Anything else
  goes only as far off as it started: where it was in Flat is for undo.
- **The first lamp** sets Relight to 60% if it was off, or it would hardly
  show.
- **A tap, or a drag of a handle, no longer counts as the view being moved,**
  and Sway stops where it is while something is held.

### Step 7: the two joined

- **Keep takes what the board covers,** seen from where the camera is, as
  large as the board. Not turned or lit, the test street comes back as it
  was: 0.14 of 255 apart on average.
- **Each layer is kept whole,** where something in front hides it too, so it
  can be moved. Their order is the scene's where the two differ: that of
  Layering, but for one seen over another.
- **A group alone** on the board is not put inside Lit 1: what it holds is.
- **What is kept is plain pictures.** They have no maps: in 3D again they
  are cards, until maps are made of them.

### Step 8: samples, generator, Make SVG, Edit this layer only

- **The samples:** Street (the test's picture), Library, Greenhouse, Spaceship,
  Market and Workshop, each with its maps, as WebP: 4.3 MB in
  `extension/drawboard/samples/`. One more is a folder there and a line in
  `samples.js`. The last five cost $1.52. Their segments maps are tidied:
  only the named objects are left.
- **Output** is a generator's parameter like its others, so the chat's model
  can set it too. An SVG comes with one picture, so several are several
  requests. A mask is shown to it as a guide picture; nothing is pasted back.
- **In the Tray** the picture says SVG, + Add to layering adds its layers, and
  ↓ SVG saves it.
- **Make SVG** is on the ⋯ menu, and at the top of Layering for all that is
  seen, or for words alone on an empty board.
- **Edit this layer only:** the new one takes the old one's name and place;
  the old one is "… before", hidden under it. One cut out that comes back on a
  solid ground is cut to its old shape again.
- **Make maps** on a picture's ⋯ menu asks as 3D does.

### Step 9: chat tools

- **`board_read`** says which group a layer is in (`in`) and what a group
  `holds`, a picture's maps (made, or out of date), what a layer was cut out
  of, and the board's Levels, sun and lamps.
- **`board_layer`** moves a layer into a group, out of one, or beside one in
  one. Moving, sizing or turning a group does so to all it holds, about their
  middle: a group has no place of its own, so its size and turn are "by how
  much".
- **`board_add`** makes a group of layers, in the place of the highest of
  them, and a shape, inside a group if asked.
- **`board_split`** is done by the open board, as drawing is, but never left
  for later: with the board closed it is refused, and a board that has not
  begun in 15 seconds is told, when it comes to it, that nothing is waiting.
  So nothing is paid for that no one is waiting for. It cuts out the objects
  named, or the largest six.
- **`board_maps`** is made by the agent, the board open or not: depth and
  normals unless others are named. What is made already is not paid for again.
- **Both say what they cost,** and are offered only where a Google key has
  Nano Banana 3 ticked.

## Open

- **iPad and Samsung:** tried by the user after steps 3 and 6.

# Drawboard D622: the screens, in text

The plan these belong to: [drawboard-svg.md](drawboard-svg.md), which says
which are built. Names, numbers and prices in the pictures are examples.

In every picture: `◉` shown, `○` hidden, `☑` `☐` sent to the model or not,
`▾` `▸` open or folded, `⋯` its menu, `≡` drag to move, `[ ]` a button or
list, `●` a slider's handle.

1. [The page, in Flat](#1-the-page-in-flat)
2. [Layering](#2-layering)
3. [Choosing on the canvas](#3-choosing-on-the-canvas)
4. [The ⋯ menu](#4-the--menu)
5. [Split into layers](#5-split-into-layers)
6. [Make SVG, and Edit this layer only](#6-make-svg-and-edit-this-layer-only)
7. [Generator and Tray](#7-generator-and-tray)
8. [The page, in 3D](#8-the-page-in-3d)
9. [Opening 3D with no maps](#9-opening-3d-with-no-maps)
10. [The 3D tab](#10-the-3d-tab)
11. [Moving things in 3D](#11-moving-things-in-3d)
12. [Keep](#12-keep)
13. [Tablet upright, and phone](#13-tablet-upright-and-phone)
14. [What it says when something goes wrong](#14-what-it-says-when-something-goes-wrong)

## 1. The page, in Flat

```
┌──────┬────────────────────────────────────────────┬──────────────────────────────┐
│ ✎    │ 1024 × 768 [Free] Apply     [ FLAT | 3D ]  │ Chat  Generator  Tray        │
│ ⌫    │ − Fit 100% +   ↓PNG ↓SVG →Chat     Saved   │ [LAYERING]  3D               │
│ ∞    ├────────────────────────────────────────────┼──────────────────────────────┤
│ ⬚    │ Street › Bicycle                           │ Levels [3]                   │
│ ◪    ├────────────────────────────────────────────┤ +Layer +Group +Mask +Picture │
│ △    │                                            │                              │
│ T    │         K Y O T O                          │ ≡ ▾ Street        ◉ ☐ ⋯      │
│ ⌖    │                                            │ ≡     "KYOTO"     ◉ ☐ ⋯      │
│ ⌕    │      ◌ lantern                             │ ≡     Lantern     ◉ ☐ ⋯      │
│      │              ┌───────────┐                 │ ≡   ▸ Bicycle     ◉ ☐ ⋯      │
│ ■    │              │  bicycle  │                 │ ≡     Background  ◉ ☐ ⋯      │
│ ↶    │              └───────────┘                 │                              │
│ ↷    │                                            │                              │
└──────┴────────────────────────────────────────────┴──────────────────────────────┘
```

- New at the top: **[ Flat | 3D ]** (key `3`) and **↓ SVG**. The rest of the
  page is as it is today.
- The line under the top bar says where the chosen layer is
  (`Street › Bicycle`); tap a name to choose that group.

## 2. Layering

```
┌────────────────────────────────────────────────────────────────────┐
│ Levels [3 ▾]          + Layer   + Group   + Mask   + Picture       │
│ Tick a layer to send it to the model. Drag ≡ to move it.           │
├────────────────────────────────────────────────────────────────────┤
│ ≡ ▾ ▦ #l010 Street            maps 6/6    ───●   ◉ ☐ ⋯             │
│ ≡      ▦ #l011 "KYOTO"        text        ───●   ◉ ☐ ⋯             │
│ ≡      ▦ #l012 Lantern                    ───●   ◉ ☐ ⋯             │
│ ≡    ▾ ▦ #l013 Bicycle                    ───●   ◉ ☑ ⋯             │
│ ≡         ▦ #l014 Basket                  ───●   ◉ ☐ ⋯             │
│ ≡         ▦ #l015 Wheels                  ───●   ○ ☐ ⋯             │
│ ≡         ▦ #l016 Rest of Bicycle         ───●   ◉ ☐ ⋯             │
│ ≡      ▦ #l018 Background                 ───●   ◉ ☐ ⋯             │
│ ≡      ▦ #l017 Original                   ───●   ○ ☐ ⋯             │
│ ≡   ▦ #l019 Sky mask          mask        ■      ◉ ☐ ⋯             │
│ ≡   ▦ #l020 Placement                            ◉ ☐               │
└────────────────────────────────────────────────────────────────────┘
```

- `▦` is the small picture of the layer, as now. The slider is its opacity.
- **Levels** list: 1, 2, 3, 4, 5, 6. Its title: "How many times down a
  picture may be split. Lowering it removes nothing."
- **Dragging** a row onto the middle of a group puts it inside; between two
  rows, a line shows where it will land and how deep.
- **+ Group** puts the chosen layer in a new group; nothing chosen, an empty
  one.

## 3. Choosing on the canvas

With Object placement (V). The outermost first, each tap one level in:

```
tap 1              tap 2              tap 3
┏━━━━━━━━━━━━┓     ┌────────────┐     ┌────────────┐
┃   Street   ┃     │   ┏━━━━┓   │     │   ┌────┐   │
┃   bicycle  ┃     │   ┃    ┃   │     │   │┏━━┓│   │
┃   basket   ┃     │   ┗━━━━┛   │     │   │┗━━┛│   │
┗━━━━━━━━━━━━┛     └────────────┘     └────────────┘
Street             Street › Bicycle   Street › Bicycle › Basket
```

- Once inside, a tap on something else **at the same level** chooses it: no
  need to start again from outside.
- A tap on an empty place, or Esc, goes back out to nothing.
- A tap on a row in Layering chooses that layer at once, however deep.
- **Drawing with a group chosen** says: "Choose a layer inside Street to
  draw on." Nothing is drawn.

## 4. The ⋯ menu

| On | The menu, new items in **bold** |
|---|---|
| a picture, or a cut-out object | **Split into layers** · **Make maps** · **Make SVG** · **Edit this layer only** · **Duplicate** · **Move out of group** · ↓ Download this layer · Delete |
| a group | **Make SVG** · **Ungroup** · **Duplicate** · **Move out of group** · **↓ SVG** · ↓ PNG · Delete |
| text, a shape | **Distance in 3D** · **Duplicate** · **Move out of group** · ↓ Download this layer · Delete |
| a drawing layer | as a picture, without Make maps |
| a mask, the placement mask | as now |

An item that cannot be used is grey, and its title says why: "Already 3
levels down: raise Levels to split it again."

**Deleting a group** deletes what is in it, as one step for undo.

## 5. Split into layers

**First, how:**

```
┌────────────────────────────────────────────────────────────────┐
│ Split "Street"                                            ✕    │
├────────────────────────────────────────────────────────────────┤
│ (●) Keep my pixels                                             │
│       Cuts the objects out of your picture.                    │
│       As many as it finds. Hard edges.                         │
│       2 requests · about $0.10                                 │
│                                                                │
│ ( ) Fill in what is hidden                                     │
│       Nano Banana 3 draws the layers again, 3 to 6 of them.    │
│       Soft edges; one may come back wrong. Shown first.        │
│       1 request · about $0.22                                  │
│                                                                │
│ Objects, if you want to name them                              │
│ [ lantern, bicycle, plant pots                           ]     │
│                                                                │
│ Drawn by [Google key · Nano Banana 3 ▾]        Size [1K ▾]     │
│                                                                │
│                          [ Cancel ]  [ Split · about $0.10 ]   │
└────────────────────────────────────────────────────────────────┘
```

The price falls when a map is made already ("1 request · about $0.05:
segments made already").

**While it works,** the board can still be drawn on:

```
┌────────────────────────────────────────────────────────────────┐
│ Finding the objects in "Street"…   0:24           [ Stop ]     │
└────────────────────────────────────────────────────────────────┘
```

**Then, which ones** (Keep my pixels only). The canvas:

```
┌────────────────────────────────────────────────────────────────┐
│ 12 objects found · 6 chosen      [ 6 largest ] [ All ] [ None ]│
├────────────────────────────────────────────────────────────────┤
│                                                                │
│      ╔═════════╗                        ╔══════╗               │
│      ║ 1       ║     ┌───┐              ║ 2    ║               │
│      ║ lantern ║     │ 7 │              ║ lamp ║               │
│      ╚═════════╝     └───┘              ╚══════╝               │
│            ╔══════════════╗      ┌────┐                        │
│            ║ 3  bicycle   ║      │ 8  │                        │
│            ╚══════════════╝      └────┘                        │
│                                                                │
│ Tap an object to choose it ║ or leave it out │                 │
├────────────────────────────────────────────────────────────────┤
│                [ Cancel ]  [ Make 6 layers · about $0.05 ]     │
└────────────────────────────────────────────────────────────────┘
```

- The last button also fills in behind them, straight away: that is the
  second of the two requests.
- Objects named beforehand keep their names; the others are "Object 1",
  "Object 2"…, renamed as any layer is.
- **Cancel** here keeps the segments map, so trying again asks for nothing.
- Splitting an object also makes **Rest of Bicycle**: what is left of it.

## 6. Make SVG, and Edit this layer only

```
┌────────────────────────────────────────────────────────────────┐
│ Make an SVG of "Street"                                   ✕    │
├────────────────────────────────────────────────────────────────┤
│ What to make of it                                             │
│ [ A poster: the title on top, the bicycle in front        ]    │
│                                                                │
│ Shape [3:4 ▾]   Size [1K ▾]   Drawn by [Nano Banana 3 ▾]       │
│                                                                │
│ Your picture is sent. The SVG comes back as a new group.       │
│ About $0.13 to $0.28, and 1 to 3 minutes.                      │
│                                   [ Cancel ]  [ Make SVG ]     │
└────────────────────────────────────────────────────────────────┘
```

```
┌────────────────────────────────────────────────────────────────┐
│ Edit "Bicycle" only                                       ✕    │
├────────────────────────────────────────────────────────────────┤
│ [ Paint it red                                            ]    │
│                                                                │
│ Drawn by [Nano Banana 3 ▾]        1 request · about $0.05      │
│ The one now is kept, hidden.                                   │
│                                       [ Cancel ]  [ Edit ]     │
└────────────────────────────────────────────────────────────────┘
```

## 7. Generator and Tray

```
┌────────────────────────────────────────────────────────────────┐
│ ☑ #g1 [ Poster                    ]                       ⋯    │
│    Model    [Google key · Nano Banana 3 ▾]                     │
│    Output   [ PICTURE | SVG ]                                  │
│    Prompt   [ A summer sale poster…                  ]         │
│    Ratio [3:4 ▾]   Size [1K ▾]   Pictures [1 ▾]                │
└────────────────────────────────────────────────────────────────┘
```

**Output** shows only where the model makes SVGs. In the Tray:

```
┌────────────────────────────────┬────────────────────────────────┐
│ ┌────────────────────────┐     │ ┌────────────────────────┐     │
│ │                        │     │ │                        │     │
│ │   (its PNG)            │     │ │                        │     │
│ │                 SVG    │     │ │                        │     │
│ └────────────────────────┘     │ └────────────────────────┘     │
│ Poster 1 · Nano Banana 3       │ Poster 2 · Nano Banana 3       │
│ [+ Add to layering] [↓ SVG] ⋯  │ [+ Add to layering]       ⋯    │
└────────────────────────────────┴────────────────────────────────┘
```

## 8. The page, in 3D

```
┌──────┬────────────────────────────────────────────┬──────────────────────────────┐
│ ✎    │ 1024 × 768 [Free] Apply     [ Flat | 3D ]  │ Chat  Generator  Tray        │
│ ⌫    │ − Fit 100% +   ↓PNG ↓SVG →Chat     Saved   │ Layering  [3D]               │
│ ∞    ├────────────────────────────────────────────┼──────────────────────────────┤
│ ⬚    │                                            │ ▸ Samples                    │
│ ◪    │       ╱│                   │╲              │ ▸ Maps          Street 6/6   │
│ △    │      ╱ │   K Y O T O       │ ╲             │ ▸ View                       │
│ T    │     ╱  │   (a card)        │  ╲            │ ▸ Geometry                   │
│ ⌖    │    ╱   │        ● lamp     │   ╲           │ ▾ Light                      │
│ ⌕    │   │    │                   │    │          │   Relight       ────●──      │
│      │   │    │      ○─○          │    │          │   Sun strength  ─●─────      │
│ ■    │    ╲   ╱      bicycle       ╲   ╱          │   Sun angle     ───●───      │
│ ↶    │     ╲ ╱                      ╲ ╱           │   ■ ────●──── ✕              │
│ ↷    │                                            │   [ + Add light ]            │
└──────┴────────────────────────────────────────────┴──────────────────────────────┘
```

- **The tools on the left are grey** but for undo and redo. A pen then does
  what a finger does: it turns the view and taps.
- **[ 3D ] at the top** turns the canvas to 3D and opens the 3D tab. The
  other tabs can then be opened with the canvas still in 3D.
- **[ Flat ]** goes back; the 3D tab gives way to Layering.
- **The whole board is in the scene:** every picture, text and drawing, under
  the same lights. Masks and the placement mask are not.
- **On a PC:** drag to turn, right-drag to pan, scroll to zoom, W A S D Q E
  to fly. The tools' own letter keys do nothing while in 3D.
- **On a tablet:** one finger turns, two pan, a pinch zooms.

## 9. Opening 3D with no maps

```
┌────────────────────────────────────────────────────────────────┐
│ These pictures have no maps yet                           ✕    │
├────────────────────────────────────────────────────────────────┤
│ ☑ Street              1024 × 768                               │
│ ☑ Cat                 1024 × 1024                              │
│ ☐ Old sketch          600 × 400                                │
│                                                                │
│ (●) Quick: depth and normals                                   │
│       Enough for 3D and light. Holes show behind objects.      │
│       2 pictures × 2 requests · about $0.21                    │
│ ( ) Full: all five maps                                        │
│       Holes filled, and ready to split.                        │
│       2 pictures × 5 requests · about $0.50                    │
│                                                                │
│ Size [1K ▾]                                                    │
│        [ Open without maps ]  [ Make maps · about $0.21 ]      │
└────────────────────────────────────────────────────────────────┘
```

- Nothing is spent until **Make maps**. **Open without maps** shows the
  pictures flat, and does not ask again in that visit.
- 3D opens straight away either way; each picture takes shape as its maps
  come in.

## 10. The 3D tab

Five parts, each folds. All are kept with the board but Samples.

**Samples** – tap one to add it to the board.

```
┌────────────────────────────────────────────────┐
│ ▾ Samples                                      │
│   [ Street ]  [ Library ]  [ Greenhouse ]      │
│   [ Spaceship ]  [ Market ]  [ Workshop ]      │
└────────────────────────────────────────────────┘
```

Six new scenes of our own; the names are to be settled when they are made.

**Maps** – of the chosen picture.

```
┌────────────────────────────────────────────────┐
│ ▾ Maps              Street ▾         Size [1K] │
│   ┌────────────✕┐   ┌────────────✕┐            │
│   │ Colour      │   │ Depth       │            │
│   └─────────────┘   └─────────────┘            │
│   ┌────────────✕┐   ┌ ─ ─ ─ ─ ─ ─ ┐            │
│   │ Normals     │     drop or click            │
│   └─────────────┘   └ ─ Segments ─┘            │
│   ┌ ─ ─ ─ ─ ─ ─ ┐   ┌ ─ ─ ─ ─ ─ ─ ┐            │
│     drop or click     drop or click            │
│   └ ─Background─┘   └ ─Bg depth ─ ┘            │
│   [ Make what is missing · 3 · about $0.15 ]   │
└────────────────────────────────────────────────┘
```

- **Drop** a picture, or a picture and its maps, anywhere on the canvas or
  here: sorted by themselves. Then said: "Sorted: Street, depth, normals.
  Wrong? Drag one to its slot."
- **✕** clears a map. Colour has none: that is the picture itself.
- A map out of date says so on itself, with **Make again · about $0.05**.

**View**

```
┌────────────────────────────────────────────────┐
│ ▾ View                                         │
│   [ COLOUR | Depth | Normals | Segments ]      │
│   [ SURFACE | Points ]                         │
│   Detail      [ High ▾ ]                       │
│   Point size  ──●────────                      │
│   ☐ Show segmented objects only                │
│   ☑ Show foreground objects                    │
│   ☑ Sway camera                                │
└────────────────────────────────────────────────┘
```

**Geometry**

```
┌────────────────────────────────────────────────┐
│ ▾ Geometry                                     │
│   Depth encoding       [ Auto ▾ ]              │
│   ☑ Fit depth range to the normals             │
│   Depth range 1 : 2.5  ●──────────             │
│   Depth curve          [ Logarithmic ▾ ]       │
│   Field of view 60°    ────●──────             │
│   Edge cut 14%         ─●─────────             │
│   Refine with normals  ──────●────             │
│   Smoothing            ────●──────             │
│   Sky                  [ Far backdrop ▾ ]      │
└────────────────────────────────────────────────┘
```

**Light**

```
┌────────────────────────────────────────────────┐
│ ▾ Light                                        │
│   Relight        ───────●───                   │
│   Sun strength   ─●─────────                   │
│   Sun angle      ─────●─────                   │
│   ┌──────────────────────────────────┐         │
│   │ ■ orange   ────●──────        ✕  │  chosen │
│   └──────────────────────────────────┘         │
│     ■ blue     ───●───────        ✕            │
│   [ + Add light ]                              │
│   Tap a light to choose it, then drag its      │
│   arrows, its small squares, or its centre.    │
├────────────────────────────────────────────────┤
│ [ Reset view ]                                 │
│ [ Keep as layers ]   [ Keep as a picture ]     │
│                                                │
│ 294,247 points · 578,793 triangles ·           │
│ 720×405 · rainbow depth · refined with         │
│ normals · depth range fitted to normals        │
│ (agreement 69%) · background fills 7%          │
│ behind objects · 373 ms                        │
└────────────────────────────────────────────────┘
```

The lists:

| List | Choices, the first to start with |
|---|---|
| Detail | High (Medium on a tablet) · Medium · Low |
| Depth encoding | Auto · Rainbow · White is near · Black is near |
| Depth curve | Logarithmic · Linear · Inverse |
| Sky | Far backdrop · As the depth says · Hidden |
| Size | 1K · 2K |

## 11. Moving things in 3D

Tap a lamp, or an object (the outermost first, as in Flat):

```
            ▲  green: up and down
            │
        ┌┐  │  ┌┐
        └┘  │  └┘   small squares: slide on a plane
            │
            ◆───────────▶  red: sideways
           ╱   centre: move freely
          ╱
         ▼  blue: nearer and farther
```

| Moved in 3D | In Flat |
|---|---|
| sideways, up, down | the layer moves the same |
| nearer | the layer is larger, and comes in front of what it has passed |
| farther | smaller, and behind |
| the Background | as any layer |
| a lamp | nothing, until Keep |

- **Text, shapes and drawings** move the same way. Their **Distance** can also
  be set by a slider above the canvas.
- Above the canvas while an object is chosen:

```
┌────────────────────────────────────────────────────────────────┐
│ Street › Bicycle    Distance ───●─────    [ Back to its place ]│
└────────────────────────────────────────────────────────────────┘
```

- Each move is one step for undo, in either view.
- **Reset view** moves the camera only. Lamps and objects stay.

## 12. Keep

```
┌────────────────────────────────────────────────────────────────┐
│ ≡ ▾ ▦ #l040 Lit 1                          ───●  ◉ ☐ ⋯         │
│ ≡      ▦ #l041 "KYOTO"        picture      ───●  ◉ ☐ ⋯         │
│ ≡      ▦ #l042 Lantern                     ───●  ◉ ☐ ⋯         │
│ ≡    ▸ ▦ #l043 Bicycle                     ───●  ◉ ☐ ⋯         │
│ ≡      ▦ #l046 Background                  ───●  ◉ ☐ ⋯         │
│ ≡ ▸ ▦ #l010 Street            maps 6/6     ───●  ○ ☐ ⋯         │
└────────────────────────────────────────────────────────────────┘
```

- **Keep as layers** makes a new group, **Lit 1**, as above, and goes back to
  Flat. What it was made from is hidden, not lost.
- **Keep as a picture** makes one layer instead, **Lit 1**.
- Flat never shows the light until one of them is pressed.

## 13. Tablet upright, and phone

The canvas keeps the screen, as today: tools along the bottom, the right side
a drawer.

```
┌──────────────────────────────────────┬──────────────────────────────────────┐
│ FLAT                                 │ 3D, the drawer open                  │
├──────────────────────────────────────┼──────────────────────────────────────┤
│ [ FLAT | 3D ]            Saved  ☰    │ [ Flat | 3D ]            Saved  ☰    │
│                                      │                                      │
│                                      │          3D scene                    │
│                                      │             ● lamp                   │
│              canvas                  │                                      │
│                                      ├──────────────────────────────────────┤
│                                      │ Chat Gen Tray Layering [3D]   ✕      │
│                                      │ ▸ Samples                            │
│                                      │ ▸ Maps              Street 6/6       │
│                                      │ ▸ View                               │
│                                      │ ▸ Geometry                           │
│                                      │ ▾ Light                              │
├──────────────────────────────────────┤   Relight       ────●──              │
│ ✎ ⌫ ∞ ⬚ ◪ △ T ⌖ ⌕ ■ ↶ ↷              │   Sun strength  ─●─────              │
└──────────────────────────────────────┴──────────────────────────────────────┘
```

- On a phone **in 3D** the drawer comes up from the bottom and covers half
  the screen, so the light can be seen as it is changed.
- The tool strip is hidden in 3D, but for ↶ and ↷.

## 14. What it says when something goes wrong

| When | It says | And then |
|---|---|---|
| no Google key has Nano Banana 3 ticked | "Splitting needs Nano Banana 3: tick it on a Google key in Model → Keys." | the buttons are grey |
| the key is out of credit, or refused | the key's own reason, as for pictures today | nothing is changed |
| some maps made, some not | "3 of 5 maps made. Normals: <why>." | those made are kept; Make what is missing tries the rest |
| no answer in 6 minutes | "Google has not answered. It may still charge for it. Try again?" | never tried again by itself |
| no objects found | "No objects found. Name some, or use Fill in what is hidden." | the map is kept to look at |
| a map's shape does not match | "This depth map is another shape (16:9) than Street (4:3)." | not used |
| an SVG is unsafe or broken | "Left out of the SVG: 1 script, 2 web links." or "This SVG could not be read." | what is safe is used, or none of it |
| a font is missing | "Poppins is not here: Inter is used. + Font to add it." | |
| the device cannot show 3D | "This browser cannot show 3D (WebGL2)." | Flat works as ever |
| the scene is too heavy | "3D is slow here: Detail is now Medium." | it can be set back |
| the maps are out of date | "Street has changed since its maps were made." | Make again, or use them as they are |

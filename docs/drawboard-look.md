# Plan D628 (drawboard): a new look, and eleven things to make

Status: **built**, 2026-12-11, all six [steps](#steps)
([D628](../SUMMARIZE.md#d628)).

Asked:
- "back to drawboard", a list of eleven features, "checklist";
- "use this ui as reference, current drawboard very ugly", with a screenshot
  of a Nano Banana 3 app.

What there is today: [drawboard.md](drawboard.md) and
[drawboard-svg.md](drawboard-svg.md) (D622).

The sample is in `aida-temp-script/d628-ui/` (not in the repo): open
`index.html`. It can be clicked through; nothing in it is sent or drawn.

## Checklist

`[x]` works today · `[~]` partly · `[ ]` not yet. The price is for one at 1K,
on the Google key.

| | Feature | Today | To build | About |
|---|---|---|---|---|
| [x] | **Painted maps to 3D scenes** | paint blocks of colour, each named; made into a real place, and opened in 3D (step 3) | – | $0.15 |
| [x] | **Custom stickers** | one press: white edge, sticker sheet, PNG or SVG; or drawn from words (step 5) | – | free cut out; $0.05 drawn |
| [x] | **Sketch to render** | one press, six styles, a before/after slider (step 3) | – | $0.05 |
| [x] | **Live text editing** | words inside a picture, found and typed over; or as real text (step 4) | – | $0.05; $0.28 as real text |
| [x] | **Adaptive lighting** | lamps and a sun in 3D, live; or the picture drawn again by the hour, the weather or those lamps (step 6) | – | free live; $0.05 |
| [x] | **Reflection and refraction** | a thing on the board made glass, a mirror, water or metal (step 6) | – | $0.05 |
| [x] | **Wrapping graphics** | put a graphic on an object; it bends with the surface live, then is blended (step 5) | – | free live; $0.05 |
| [x] | **Adaptive shadows** | live in 3D, following what is moved; or drawn properly where a thing now stands (step 6) | – | free live; $0.05 |
| [x] | **Text rendering** | a box for the exact words, read back and checked (step 4) | – | $0.05 |
| [x] | **Translation and localization** | several languages at once, only the words changed (step 4) | – | $0.05 each |
| [x] | **Resize** | the new part drawn to match, the picture itself not touched (step 2) | – | $0.05 |

## The look

| In the reference | On the drawboard |
|---|---|
| black tool bar at the left, white groups under it | the tools; colour, picture and mask; undo and redo; board settings at the foot |
| title, project list, Play/Pro, model | Drawboard, the conversation, Flat/3D, the model |
| big rounded canvas | the same, with zoom and size floating on it |
| bar under it: wipe, Save, Back to 3D | what suits the moment: before/after and Keep when something is made, size and opacity with a brush, the lights in 3D |
| Renders strip with filters | **Made**, which replaces the Tray tab: every picture made, newest first |
| right side in tabs | **Chat · Create · Layers · Generator · 3D** |
| prompt and black Render button at the foot | the same in Create, with the price on the button and how many (×1) |

- **Create is new:** the eleven as buttons, the chosen one's settings under
  them, the prompt and the button at the foot.
- **Nothing is lost:** every tool, tab, pen setting, shortcut and the touch
  handling stay. W × H, ratio and Levels move to board settings; ↓ PNG,
  ↓ SVG and → Chat move to Export.
- **Light and dark.** Black buttons turn white in dark.
- **Tablet upright:** tools along the bottom, the right side as a drawer.
  **Phone:** the same, the drawer from the bottom.
- Drawn icons in place of the letters and emoji.
- The chat in the Chat tab is the panel's own. It takes the new colours and
  corners inside the drawboard only.

## How the eleven work

- **Nothing is sent but by a button that says its price,** as in D622.
- **What comes back never replaces anything.** It is shown over the picture
  with a before/after slider: Keep makes it a layer, the one before kept
  hidden; Discard leaves the board as it was. Either way it stays in Made.
- **Live first, then finish.** Lamps, shadows and wrapping move by hand in 3D
  at no cost, close to how they will look. The button sends that view to Nano
  Banana 3 as a guide and asks for the finished picture.
- **Resize keeps your pixels:** what comes back is used only where the board
  was empty, blended at the seam.

## Steps

Each one built, tested, shown with a sample, then the next.

1. **The look.** No cost. **Done 2026-12-11.**
2. **Resize and fill.** **Done 2026-12-11**, with the Create tab and the
   before/after preview. A real one: 10 s, $0.044, no seam to be seen.
3. **Sketch to render, and your own painted map.** **Done 2026-12-11.** Real
   ones: a sketched cabin ($0.045, 10 s), and five painted blocks made a
   house by the water, then 3D ($0.16).
4. **Words:** edit, write, translate. **Done 2026-12-11.** Real ones on a
   poster: two lines changed, a sign added, Spanish and Japanese, each spelled
   right and the rest of it left alone ($0.20 in all).
5. **Stickers and wrapping.** **Done 2026-12-11.** Real ones: a fox with a
   clear ground ($0.039), and a logo blended onto a clay jar ($0.047).
6. **Light, shadows, reflections.** **Done 2026-12-11.** Real ones: a jar
   given its shadow on the cobbles, the jar made of glass, the street at night
   in the rain, and a street finished in its 3D lights ($0.04 to $0.05 each).
   Mirror, water and metal have not been asked for yet.

The test requests came to $0.71 of the $2.

## Reference: Nano Banana 3

Asked: "keep this website as reference, update in md". Read 2026-12-11.

- **The announcement**, the reference for what each feature should do:
  <https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/>
- The model's page, where most of the eleven names come from:
  <https://deepmind.google/models/nano-banana/nano-banana-3>
- The developers' guide, for how each is asked for:
  <https://cloud.google.com/blog/topics/developers-practitioners/devs-guide-to-nano-banana-3>

| Feature | What Google says of it | How it is asked for |
|---|---|---|
| Painted maps to 3D scenes | "Painted map to landscape": a colour-coded map to a lifelike ground | the map as a picture, with words |
| Custom stickers | "Create stickers, icons, and assets on transparent backgrounds, or pull subjects out of existing images" | `background: "transparent"`, PNG |
| Sketch to render | "Architectural previews": a sketch or block-out to a lifelike picture | the sketch as a picture, with words |
| Live text editing | "Rewrite, restyle, or reposition copy directly inside the vector file" | `task: "svg_layering"`, or an edit in words |
| Adaptive lighting | "Change where light sources are located, and watch the lighting naturally adapt" | a guide picture, with words |
| Reflection and refraction | "Place translucent and reflective objects in front of other layers"; "reflections react to background elements like water" | a guide picture, with words |
| Wrapping graphics | "Apply graphics to 3D objects … they'll wrap naturally across the surface"; "labels conform to curved surfaces" | a guide picture, with words |
| Adaptive shadows | "Drag isolated objects around your image. Their shadows will follow suit" | a guide picture, with words |
| Text rendering | "Render crisp, legible text" | words; 2K for small text |
| Translation and localization | "translate copy inside existing visuals" | an edit in words |
| Resize | "Adapt images to different aspect ratios" | a shape, or a mask: white is drawn, black is kept |

Also there, and on the drawboard already: splitting into layers, taking a
thing out by a tap, clear backgrounds, editable SVGs, several pictures as
references. There and not here: upscaling to 4K and 8K (`task: "upscale"`).

## Decided

The user, 2026-12-11: go ahead, in that order, "until complete"; up to $2 of
test requests on their Google key.

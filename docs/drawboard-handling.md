# Plan D630 (drawboard): handling — the view, the side, labels, objects, dragging

Status: **built**, 2026-12-12, all five steps ([D630](../SUMMARIZE.md#d630)). Approved: "1 yes; 2 a; proceed until complete".

Asked:

> picture can drag and drop from the drawboard between div/frames;
> every tools come with balloon.css label;
> class="panel side" is width tunnable;
> create -> when showing 3d, only show 3d function;
> create -> when showing flat, only show flat function;
> "Objects, if you want to name them" -> a button for pre identify object using conversation model

Comes after [drawboard-look.md](drawboard-look.md) (D628).

## Steps

One commit each, easy first.

| | Step | Restart |
|---|---|---|
| [x] | **1. Create by the view.** Flat: Sketch, Map to 3D, Resize, Stickers, Wrap, Reflect, Edit words, Add words, Translate, Relight (a time of day), Shadows (drawn). 3D: Relight (the picture finished in the 3D lights: what Finish the light runs, so not a card of its own), Shadows (live, and drawn in their light). The card open in each view is kept for it. | reload |
| [x] | **2. The side's width by dragging.** A handle on its left edge, 280 px to about half the window; kept on the device; a double-click goes back to 320 px. Also when the side is a drawer over the board; not as the phone's sheet. | reload |
| [x] | **3. A balloon.css label on every tool.** The rail, the head, the stage bars, Create, Layers, Generator. In place of `title`, so never two. Opening right on the rail, down from the head, up from the bars, left in the side. On touch, a hold of half a second shows it; a tap still acts. Built as one balloon over the control rather than on it (see D630), so a select and a text box have one too; the chat's frame keeps its `title`. | reload |
| [x] | **4. Find them.** In Split, beside "Objects (Parts), if you want to name them": the conversation's model is shown the picture and asked for the objects, comma-separated, at most 12; the answer fills the box. **Not written into the chat** (decided: a), so the conversation and its cache are untouched. Greyed, with why, when that model takes no pictures. | agent |
| [x] | **5. Drag and drop.** Made → board (a layer where dropped); a layer, on the board or in Layers → Chat (attached to the message); a picture in Chat → board; a file → board; the board → another app as a PNG (mouse). By finger as by mouse, inside the board's page; the drop places light up. From Chat by mouse; on touch its pictures have "To the board". | reload |

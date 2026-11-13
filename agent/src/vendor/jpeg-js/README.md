# jpeg-js decoder (vendored)

`decoder.cjs` is `lib/decoder.js` from [jpeg-js](https://github.com/jpeg-js/jpeg-js)
0.4.4, unchanged but for its extension (`.cjs`, since the agent is ESM).
Copyright (c) 2014 Eugene Ware, BSD-3-Clause (`LICENSE`); the decoder itself
is from pdf.js, Copyright 2011 notmasteryet, Apache-2.0 (its own header).

Vendored rather than installed (D411): `npm install` fails on this workspace
with an arborist error. Used only to decode a Gemini picture for the emulated
transparent background (`agent/src/chat/cutout.js`).

# jpeg-js decoder and encoder (vendored)

`decoder.cjs` and `encoder.cjs` are `lib/decoder.js` and `lib/encoder.js`
from [jpeg-js](https://github.com/jpeg-js/jpeg-js) 0.4.4, unchanged but for
their extension (`.cjs`, since the agent is ESM). Copyright (c) 2014 Eugene
Ware, BSD-3-Clause (`LICENSE`). The decoder itself is from pdf.js, Copyright
2011 notmasteryet, Apache-2.0 (its own header); the encoder is Adobe's
as3corelib JPEG encoder, Copyright (c) 2008 Adobe Systems Incorporated,
BSD-3-Clause (its own header), ported to JavaScript by Andreas Ritter.

Vendored rather than installed (D411): `npm install` fails on this workspace
with an arborist error. The decoder reads a Gemini picture for the emulated
transparent background (`agent/src/chat/cutout.js`) and the mask paste; the
encoder writes a picture as JPEG where `generate_image` asked for one and the
image model sent a PNG (D646, `agent/src/chat/convert.js`).

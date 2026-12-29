# Image generation: how the Codex and Antigravity clients do it

Observed on 2026-11-11 from two sessions on this machine, the Codex VS Code
extension (26.1106.51428, model Luna) and the Antigravity IDE (CLI 1.5.5, model
Gemini 3.8 Flash High), then confirmed with one live call on each
subscription ([D378](../SUMMARIZE.md#d378)). No credential, token or account id
is recorded here.

## What the two have in common

Neither chat model draws a picture. Each client offers its model a **tool**,
and the client itself makes the image with a separate call:

| | Codex | Antigravity |
|---|---|---|
| The model calls | `image_gen__imagegen({prompt, transparent_background, referenced_image_paths?, num_last_images_to_include?})`, inside its code-mode `exec` tool | `generate_image({Prompt, ImageName, AspectRatio})`, from an `image-generator` subagent |
| The client calls | `POST https://chatgpt.com/backend-api/codex/images/generations` (or `/images/edits`) | `POST https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent` (not the streaming one) |
| Image model | `gpt-image-2` | `gemini-3.1-flash-image`, named by the server |
| Saved to | `~/.codex/generated_images/<thread>/<call>.png` | `~/.gemini/antigravity/brain/<conversation>/<name>_<ms>.jpg` |
| Back to the model | the image as `input_image`, plus the saved path | the saved path, plus the image as media |

## Codex

From the open-source client (`codex-rs/codex-api/src/images.rs`,
`codex-api/src/endpoint/images.rs`, `ext/image-generation/src/{tool,backend}.rs`)
and the client's own log (`~/.codex/logs_2.sqlite`), which records the URL and
status but not the body.

Request, JSON, with the account's usual headers (`authorization: Bearer`,
`ChatGPT-Account-Id`, `user-agent`) and `x-codex-image-turn-id: <uuid>`:

```json
{ "prompt": "…", "model": "gpt-image-2", "background": "opaque", "quality": "auto", "size": "auto" }
```

- `background`: `transparent` | `opaque` | `auto`; the client sends
  `transparent` when asked for a transparent background, else `opaque`.
- `quality`: `low` | `medium` | `high` | `auto`. `size`: a string, `auto` or
  `WxH`. `n`: omitted.
- `output_format: "gif"` with `frame_count` and `frame_duration_ms` asks for an
  animation; not used here.
- Edits go to `/images/edits` with the same fields plus
  `images: [{ "image_url": "data:image/png;base64,…" }]`, at most 5, still
  JSON.

Response:

```json
{ "created": 1794390177, "background": "opaque", "output_format": "png", "quality": "low",
  "size": "1536x1024", "data": [{ "b64_json": "…", "generation_id": "…" }],
  "usage": { "input_tokens": 19, "output_tokens": 343 } }
```

The response header `x-codex-imagegen-request-id` identifies the call.

Measured: the extension's call took 27 s; the confirming call, 12.8 s, gave a
992 KB PNG at 1536x1024. The extension's own tool description says a call can
take "a few minutes" and gives it 120 s.

## Antigravity

From the conversation's own transcript
(`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript_full.jsonl`),
the CLI's log (`~/.gemini/antigravity/log/cli-*.log`), and field names in the
`agy` binary.

The image model is named by the server: `fetchAvailableModels` returns
`imageGenerationModelIds: ["gemini-3.1-flash-image"]` beside `models`, and that
model's entry has its own quota.

Request: the usual envelope, with the image model and
`responseModalities: ["IMAGE"]`:

```json
{ "project": "…", "model": "gemini-3.1-flash-image", "userAgent": "antigravity", "requestType": "agent",
  "request": {
    "contents": [{ "role": "user", "parts": [{ "text": "…" }] }],
    "generationConfig": { "responseModalities": ["IMAGE"], "imageConfig": { "aspectRatio": "16:9" } } } }
```

Reference images for an edit go in the same `parts`, as
`{ "inlineData": { "mimeType": "image/png", "data": "<base64>" } }`, ahead of
the text.

Response:

```json
{ "response": { "candidates": [{ "content": { "role": "model", "parts": [
    { "thoughtSignature": "<about 500 KB>", "inlineData": { "mimeType": "image/jpeg", "data": "…" } } ] },
    "finishReason": "STOP" }],
  "usageMetadata": { "promptTokenCount": 14, "candidatesTokenCount": 1373 },
  "modelVersion": "gemini-3.1-flash-image" } }
```

**The first attempt often hangs.** The IDE's own call timed out waiting for
headers after about 60 s and answered on the retry, about 11 s later; the
confirming call did the same: no answer in 75 s, then an answer 10 s into the
second attempt. So a short wait and a retry is the working pattern, not one
long wait.

Measured: 85 s in all for the confirming call, a 71 KB JPEG at 1024x1024.

## Parameters (2026-11-14)

What each family can be asked for, read from the vendors' documentation on
2026-11-14 ([D411](../SUMMARIZE.md#d411)). **Documented** means the public API
says so. **Measured** means a client was seen sending it (above). **Untried**
means AIDA sends it, but no client of that subscription does, so it has never
been seen answered there.

AIDA's own list is `agent/src/chat/image-params.js`. The `generate_image`
schema, the request each provider sends, and the table in a chat's
Settings → Image are all read from it.

**How many pictures** ([D436](../SUMMARIZE.md#d436),
[D437](../SUMMARIZE.md#d437)): `count`, 1–4, through an API key only.
- **OpenAI key:** `n` in one request (documented 1–10, generations and edits).
- **Google key:** `candidateCount` is sent first, and **every picture model
  tried refuses it** (measured 2026-11-19, [D438](../SUMMARIZE.md#d438)):
  `gemini-nano-banana-2.1`, `gemini-3.1-flash-image` and `gemini-3-pro-image`
  answer 400 "Multiple candidates is not enabled for this model" (Google's
  forum calls it a platform limit). That 400 is taken as "one at a time": the
  pictures are then asked one a request, all at once, so a Google key always
  makes its pictures that way, one refused request later. See "Several
  pictures on a Google key" below.
- **OpenRouter key:** `n` up to the model's own range (on 2026-11-17: 13
  models to 10, 21 to 6, 1 to 4, 28 to 1, 5 not listed).
- **Sign-ins:** a Codex sign-in and Antigravity make one.
- **Before D437:** the request was sent `count` times at once on every
  backend. Measured on Antigravity: two different pictures in the time of one.
- **Tried live** (2026-11-19, D438), `count: 2`: the OpenAI key on
  `gpt-image-2`, 2 pictures in 12.4 s (one request); a Google key on
  `gemini-nano-banana-2.1`, 2 in 17.8 s (refused, then one a request);
  OpenRouter on `bytedance-seed/seedream-5-5`, which lists no `n`, 2 in
  17.3 s for $0.07, the two requests' costs added. An Antigravity sign-in's
  tool has no `count`.
- **The top stays 4** (the user, 2026-11-19): enough on every route. A sign-in
  chooses its own picture model, so one a call is enough there.

#### Several pictures on a Google key

Measured 2026-11-19 ([D438](../SUMMARIZE.md#d438)) through AIDA's own
Google-key provider, a flat red apple icon at `1:1`:

| Route | `gemini-nano-banana-2.1` | `gemini-3.1-flash-image` | `gemini-3.1-flash-lite-image` | `gemini-2.5-flash-image` | `gemini-3-pro-image` |
|---|---|---|---|---|---|
| `candidateCount: 2` | 400 | 400 | — | — | 400 |
| One request, the prompt asking for 4, `["IMAGE"]` | 1 picture | — | — | 1 picture | — |
| One request, the prompt asking for 4, `["TEXT","IMAGE"]` | 1 picture | 1 picture | 1 picture | **4 pictures, 34 s** | **4 pictures, 72 s** |
| 4 single requests at once | **4 pictures, 11.8 s** | — | — | — | — |

- **Several in one answer** come only as the prompt asks, only with text on,
  and only on two of the key's eight picture models; all sit in the first
  candidate's `parts`, which AIDA reads only the first picture of. The picture
  tokens grow with the pictures (1,120 each on `gemini-3-pro-image`), so it
  costs what separate requests do, at 3 to 7 times the wait. Not used.
- **Single requests at once** are the fastest, and 4 met no rate limit. Past
  4 the ceiling is the key's per-minute limit for that model, set by its
  billing tier; untried.
- `gemini-3.1-flash-image` once answered 503 "high demand", Google's side.

### Gemini: Antigravity (IDE, CLI) and a Google key

Sent in `generationConfig.imageConfig`.

| Parameter | Values | Default | Status |
|---|---|---|---|
| `aspectRatio` | `1:1` `2:3` `3:2` `3:4` `4:3` `4:5` `5:4` `9:16` `16:9` `21:9` `1:4` `4:1` `1:8` `8:1` | the model's choice, from the reference pictures when there are some | documented; measured on Antigravity (`16:9`) |
| `imageSize` | `512` (Gemini 3.1 Flash Image only), `1K`, `2K`, `4K`. Upper-case K: `1k` is refused | `1K` | documented; **untried on Antigravity**, whose IDE never sends it |
| `responseModalities` | `["IMAGE"]`, `["TEXT","IMAGE"]` | — | measured (`["IMAGE"]`) |
| reference pictures | `inlineData` parts before the text | none | documented; measured on Antigravity |
| transparency | none | — | documented: no such setting |
| mask | no setting; AIDA sends it as a black-and-white picture after the others, with words (D421) | — | documented: no such setting; **the guide measured on Antigravity**, 4 of 4 |

Pixel sizes at 16:9:

| Tier | Pixels | Tokens per picture |
|---|---|---|
| 1K | 1376×768 | 1,120 |
| 2K | 2752×1536 | 1,680 |
| 4K | 5504×3072 | 2,520 |

Antigravity has answered in JPEG so far, and a Google key in PNG.

**A mask, emulated by AIDA (D421):**
- Gemini has no mask setting (Google's docs edit by words; Imagen's mask
  editing is Vertex-only and a different model).
- AIDA's mask (a PNG, transparent where to redraw) is turned into an opaque
  black-and-white PNG, white where to redraw, and sent after the reference
  pictures. The prompt gets `MASK_GUIDE_PROMPT`: the last image is a mask, white
  marks the only area to change, black stays exactly as in the first image.
- **Measured on Antigravity (gemini-3.1-flash-image), 2026-11-17:** a white
  1024×1024 picture with two identical blue squares, and a mask over one. Asked
  to make "the square in the masked area" green, it changed the marked one and
  left the other blue, with the left and with the right marked. That was 2 of 2
  through a script and 2 of 2 through `makeImage`. The background outside the
  squares moved by 0.1 on 255. Only a model reading the mask could tell the two
  squares apart.
- It is a guide, not a pixel mask: a harder picture may see small changes
  outside it. So since D423 AIDA copies the area outside the mask back from
  the edited picture after the drawing comes back (below).

**The mask kept to the pixel (D423):** every masked edit, Gemini's guide or
OpenAI's own `mask`, ends with the drawing scaled to the edited picture's size
and the original pasted back wherever the mask is opaque (blended by alpha on a
soft edge). The result is a PNG the size of the edited picture. Measured on
Antigravity on 2026-11-17 with the two squares: the marked square went green
both ways round, and 0 of the 924,672 pixels outside the mask differed from the
original.

**Transparency, emulated by AIDA:**
- The prompt gets `CUTOUT_PROMPT` added: the subject on flat pure green
  (#00FF00), no shadow, no green in the subject.
- The agent keys the green out (`agent/src/chat/cutout.js`) and saves an RGBA
  PNG.
- A JPEG is decoded with the vendored jpeg-js decoder
  (`agent/src/vendor/jpeg-js/`).
- It's a chroma key, not a matte: hair and glass keep a faint fringe, and
  green parts of the subject go.

### OpenAI gpt-image-2: a Codex sign-in and an OpenAI key

| Parameter | Values | Default | Status |
|---|---|---|---|
| `size` | `auto`, or any `WxH` within all of the limits below | `auto` | documented; measured on Codex (`1536x1024`, `auto`) |
| `quality` | `low` `medium` `high` `auto`; gpt-image-2.5 and 2.6 Sunburst and Flare add `xhigh` `max` | `auto` | documented; measured on Codex (`auto`); xhigh and max measured on an OpenAI key (D656): 2.6 Flare at 1K, 3,122 and 7,024 output tokens, $0.094 and $0.211; 2.5 Flare xhigh drawn |
| `complexity` | `low` `medium` `high`: "computation spent planning the image, independently of rendering quality" | the model's own | documented; measured on an OpenAI key (D656): taken by 2.6 Sunburst and Flare, the same tokens and time as without; **refused by every 2.5** ("Complexity 'low' is not supported for this image model") |
| `svg.reasoning.effort` | `none` … `max`, as the SVG's author model takes them | the author's own | documented; `low` measured on gpt-5.6-luna (D656), with `complexity` beside it too |
| `background` | `transparent` `opaque` `auto`; transparent needs PNG or WebP | `auto` (AIDA sends `opaque`) | documented; measured on Codex |
| `output_format` | `png` `jpeg` `webp`; the generations reference also lists `gif` and `svg` | `png` | documented; Codex sends `gif` for animations; **untried on Codex** for the others |
| `output_compression` | 0–100, for JPEG and WebP only | 100 | documented; **untried on Codex** |
| `moderation` | `auto` `low` | `auto` | documented; not sent by AIDA |
| `n` | how many, 1–10 | 1 | documented; the Codex client leaves it out. AIDA sends it on a key for several pictures (D437); a sign-in makes one |
| `image[]` / `images` | reference pictures, for edits | — | documented (key, multipart); measured (Codex, JSON data URLs, at most 5 from its client) |
| `mask` | a PNG with transparency, the first picture's size | — | documented (key, D410); **unmeasured on Codex** |
| `input_fidelity` | must be left out: gpt-image-2 always uses high fidelity | — | documented |

The `WxH` limits are:
- each side at most 3840 px;
- both sides multiples of 16;
- no wider than 3:1;
- 655,360 to 8,294,400 pixels.

**AIDA's size from a resolution** (`openaiImageSize`):
- The long edge is 1024, 2048 or 3840.
- The short edge comes from the ratio, rounded to a multiple of 16.
- The long edge then moves in steps of 16 until the size is within the limits.
  So 4K square is 2880×2880, and 1K 21:9 is 1248×528.
- With no resolution, the Codex client's sizes stay: 1024×1024, 1536×1024,
  1024×1536 or `auto`. A ratio it never had is made exactly, at 1K.

**Sources:**
- [Gemini API: image generation](https://ai.google.dev/gemini-api/docs/image-generation)
- [Gemini API: generateContent](https://ai.google.dev/api/generate-content)
- [OpenAI: image generation guide](https://developers.openai.com/api/docs/guides/image-generation)
- [OpenAI: Create image](https://developers.openai.com/api/reference/resources/images/methods/generate)
- [OpenAI: Create image edit](https://developers.openai.com/api/reference/resources/images/methods/edit)

## OpenRouter (2026-11-17)

Read on 2026-11-17 from OpenRouter's documentation and its public lists, for
D416. **Untried with a real key**: no request has been sent with one yet.

**The call:** `POST https://openrouter.ai/api/v1/images` with the key as a
Bearer token. One body for every picture model:

| Field | Values in the docs | What decides |
|---|---|---|
| `model`, `prompt` | — | required |
| `n` | 1–10, as far as the model's own range goes | AIDA sends it for several pictures, never past the model's range; 1 otherwise (D437) |
| `aspect_ratio` | `auto` `1:1` `16:9` `9:16` `4:3` `3:4` `3:2` `2:3` `4:5` `5:4` `1:2` `2:1` `1:4` `4:1` `1:8` `8:1` `9:21` `21:9` | the model's list |
| `resolution` | `512` `768` `1K` `1.5K` `2K` `4K` | the model's list |
| `size` | a tier or `WxH` | not sent by AIDA |
| `quality` | `auto` `low` `medium` `high`; some list `xhigh` `max` | the model's list |
| `output_format` | `png` `jpeg` `webp` `svg` `gif` | the model's list |
| `background` | `auto` `transparent` `opaque`; transparent needs PNG or WebP | the model's list |
| `output_compression` | 0–100, JPEG and WebP only | the model's list |
| `input_references` | `[{ "type": "image_url", "image_url": { "url": "https://… or data:…" } }]` | the model's list gives a count |
| `seed`, `markup`, `frame_count`, `frame_duration_ms`, `stream`, `provider` | — | not sent by AIDA |

**No mask:** neither the API reference nor the guide documents a mask or
inpainting field, and on 2026-11-17 none of the 68 models' `supported_parameters`
listed one. The nearest is `markup`, an overlay marking where an edit applies,
which the schema says only OpenAI gpt-image-2.6 honours; no model listed it that
day.

**The guide mask on OpenRouter's Gemini models (D422):** measured on
2026-11-17 with the user's key, on `google/gemini-3.1-flash-image`. It was the
same test as on Antigravity: two identical squares, a mask over one, and the
guide picture and words AIDA sends. The marked square changed and the other
didn't, with the left marked and with the right (2 of 2). The background moved
by 0.1 on 255. Each picture took 8–11 s and cost $0.068. AIDA offers the mask
on Google's Gemini models there when the model takes at least two pictures.
OpenRouter's other models are untried and get none.

**The answer:** `{ "created", "data": [{ "b64_json", "media_type" }], "usage": { …, "cost" } }`.
The picture is raw base64, not a data URL; `usage.cost` is in dollars. A failed
or cancelled picture is not billed.

**What each model takes:** `GET /api/v1/images/models` lists every picture
model with `supported_parameters`, each `{ "type": "enum", "values": [...] }`,
`{ "type": "range", "min", "max" }` or `{ "type": "boolean" }`. On 2026-11-17 it
listed 68 models. Counts of models listing each: `aspect_ratio` 66,
`input_references` 64, `n` 63, `resolution` 30, `output_format` 28, `seed` 19,
`background` 16, `quality` 11, `output_compression` 10, `size` 4. So most models
take a ratio and references (up to 4–16), fewer than half a resolution, and only
16 a transparent background.

**The full list:** `GET /api/v1/models?output_modalities=all` (without the
parameter, text models only). On 2026-11-17: 723 models. By output: text 450,
image 59, image and text 13, embeddings 43, `decisions` 41, speech 39,
transcription 30, video 30, rerank 12, audio and text 4, text and video 2. Each
says its `endpoints`; 91 text models are served only through `/api/v1/batches`.
Prices are strings in dollars per token (`prompt`, `completion`,
`input_cache_read`, `input_cache_write`, `image_output`, `image_token`,
`internal_reasoning`), or per unit (`image`, `request`, `web_search`).

**The key:** `GET /api/v1/key` answers for any valid key (label, limit, usage,
free tier) and 401 for a bad one; `/api/v1/credits` needs a management key.

**Sources:**
- [OpenRouter: image generation](https://openrouter.ai/docs/features/multimodal/image-generation)
- [OpenRouter: list models](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)
- [OpenRouter: current API key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)

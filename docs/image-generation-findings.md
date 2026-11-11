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

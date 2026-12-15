import encodeJpeg from '../vendor/jpeg-js/encoder.cjs';
import { encodePng } from './cutout.js';
import { decodePicture } from './mask-paste.js';

/**
 * A picture saved in the format `generate_image` asked for (D646).
 *
 * Gemini picture models are asked for PNG or JPEG through a Google key
 * (`responseFormat.image.mimeType`), but Gemini 2.5 Flash Image sends a PNG
 * whatever is asked, a sign-in takes no format, and OpenRouter lists none for
 * a Gemini model. So what came back is converted here when it is not what was
 * asked: JPEG to PNG losslessly from the decoded pixels, PNG to JPEG at
 * quality 92, any transparency laid on white first (JPEG has none).
 */

/** The JPEG quality a converted picture is written at: high, close to what Google sends. */
export const JPEG_QUALITY = 92;

const TYPES = { png: 'image/png', jpeg: 'image/jpeg' };

/** Each pixel with any transparency laid on white, in place. */
function onWhite(data) {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 255) continue;
    for (let c = 0; c < 3; c += 1) data[i + c] = Math.round((data[i + c] * a + 255 * (255 - a)) / 255);
    data[i + 3] = 255;
  }
  return data;
}

/**
 * `bytes` of `mediaType` as `want` (`png` or `jpeg`). Returns
 * `{ data, mediaType, converted }`, `converted` false where it already was, or
 * `{ failed }` with the reason where it could not be read.
 */
export function convertPicture(bytes, mediaType, want) {
  const target = TYPES[want];
  if (!target || mediaType === target) return { data: bytes, mediaType, converted: false };
  let image;
  try {
    image = decodePicture(bytes, mediaType);
  } catch (err) {
    return { failed: err.message };
  }
  const data = target === 'image/png'
    ? encodePng(image)
    : encodeJpeg({ width: image.width, height: image.height, data: onWhite(image.data) }, JPEG_QUALITY).data;
  return { data, mediaType: target, converted: true };
}

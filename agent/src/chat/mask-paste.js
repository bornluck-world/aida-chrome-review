import decodeJpeg from '../vendor/jpeg-js/decoder.cjs';
import { decodePng } from './cutout.js';

/**
 * A mask kept to the pixel (D423).
 *
 * No image model keeps a mask exactly: Gemini is only shown it as a picture
 * (D421), and gpt-image redraws the whole frame with the mask as a hint
 * (D410). So after the picture comes back, the area outside the mask is
 * copied back from the picture that was edited: where the mask is opaque the
 * result is that picture, pixel for pixel; where it is transparent, the
 * model's drawing; a half-transparent edge blends the two by its alpha. The
 * drawing is scaled to the edited picture's size first, so the result is
 * always that size.
 */

/** Larger than any picture the backends make; past it nothing is decoded. */
const MAX_PIXELS = 40_000_000;

/** A PNG or JPEG as RGBA `{ width, height, data }`; throws with why for anything else. */
export function decodePicture(bytes, mediaType) {
  if (mediaType === 'image/png') return decodePng(bytes);
  if (mediaType === 'image/jpeg') {
    const j = decodeJpeg(bytes, { formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 512 });
    return { width: j.width, height: j.height, data: Buffer.from(j.data) };
  }
  throw new Error(`a ${mediaType ?? 'picture of unknown kind'} is not read here`);
}

/** Half the size, each pixel the mean of four: how a picture shrinks past 2× without aliasing. */
function halve(image) {
  const width = Math.max(1, image.width >> 1);
  const height = Math.max(1, image.height >> 1);
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.min(image.height - 1, y * 2);
    const y1 = Math.min(image.height - 1, y * 2 + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.min(image.width - 1, x * 2);
      const x1 = Math.min(image.width - 1, x * 2 + 1);
      for (let c = 0; c < 4; c += 1) {
        const at = (px, py) => image.data[(py * image.width + px) * 4 + c];
        data[(y * width + x) * 4 + c] = (at(x0, y0) + at(x1, y0) + at(x0, y1) + at(x1, y1) + 2) >> 2;
      }
    }
  }
  return { width, height, data };
}

/** A picture scaled to `width` × `height`: halved while over twice too big, then bilinear. */
export function resample(image, width, height) {
  if (image.width === width && image.height === height) return image;
  let from = image;
  while (from.width >= width * 2 && from.height >= height * 2) from = halve(from);
  const data = Buffer.alloc(width * height * 4);
  const sx = from.width / width;
  const sy = from.height / height;
  for (let y = 0; y < height; y += 1) {
    const fy = Math.min(from.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(from.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x += 1) {
      const fx = Math.min(from.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(from.width - 1, x0 + 1);
      const wx = fx - x0;
      for (let c = 0; c < 4; c += 1) {
        const at = (px, py) => from.data[(py * from.width + px) * 4 + c];
        const top = at(x0, y0) * (1 - wx) + at(x1, y0) * wx;
        const bottom = at(x0, y1) * (1 - wx) + at(x1, y1) * wx;
        data[(y * width + x) * 4 + c] = Math.round(top * (1 - wy) + bottom * wy);
      }
    }
  }
  return { width, height, data };
}

/**
 * The model's drawing with the area outside the mask put back: the edited
 * picture where the mask is opaque, the drawing where it is transparent, and
 * blended by the mask's alpha between. All three RGBA; `source` and `mask`
 * the same size, which the result is.
 */
export function keepOutsideMask({ source, mask, made }) {
  if (source.width !== mask.width || source.height !== mask.height) throw new Error('the mask and the picture differ in size');
  const drawn = resample(made, source.width, source.height);
  const data = Buffer.alloc(source.width * source.height * 4);
  for (let i = 0; i < source.width * source.height; i += 1) {
    const keep = mask.data[i * 4 + 3];
    for (let c = 0; c < 4; c += 1) {
      const j = i * 4 + c;
      data[j] = keep === 255 ? source.data[j] : keep === 0 ? drawn.data[j]
        : Math.round((source.data[j] * keep + drawn.data[j] * (255 - keep)) / 255);
    }
  }
  return { width: source.width, height: source.height, data };
}

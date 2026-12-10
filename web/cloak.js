// The cloak's pixel logic. No DOM here, so `node --test` can run it.
//
// Pipeline per frame: match pixels against the cloak colour -> mask (0/255)
// -> feather + despeckle -> blend the saved background in where the mask is.

/** RGB (0-255) to HSV: h in degrees 0-360, s and v in 0-1. */
export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** Shortest distance between two hues on the colour wheel (0-180). */
export function hueDistance(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Below this saturation a colour has no reliable hue (greys, white, black
// cloth), so it is matched on brightness instead.
export const NEUTRAL_SATURATION = 0.2;

/**
 * Returns (r, g, b) => boolean for "this pixel is the cloak".
 * @param {{h:number,s:number,v:number}} target
 * @param {{tolerance:number, minSaturation:number}} opts tolerance in hue degrees (5-60)
 */
export function makeMatcher(target, { tolerance, minSaturation }) {
  if (target.s < NEUTRAL_SATURATION) {
    const valueTol = tolerance / 200;
    return (r, g, b) => {
      const p = rgbToHsv(r, g, b);
      return p.s < NEUTRAL_SATURATION + 0.05 && Math.abs(p.v - target.v) <= valueTol;
    };
  }
  return (r, g, b) => {
    const p = rgbToHsv(r, g, b);
    // Dark pixels have noisy hue: a shadow on a blue shirt can read as any colour.
    if (p.v < 0.15 || p.s < minSaturation) return false;
    return hueDistance(p.h, target.h) <= tolerance;
  };
}

/** Fills `mask` (one byte per pixel) with 255 where `match` is true. Returns the match count. */
export function buildMask(rgba, mask, match) {
  let count = 0;
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    if (match(rgba[i], rgba[i + 1], rgba[i + 2])) {
      mask[p] = 255;
      count++;
    } else {
      mask[p] = 0;
    }
  }
  return count;
}

/**
 * Box-blurs the mask (separable, radius r), then remaps it so that weak,
 * isolated matches drop to 0 and solid regions stay at 255. That one step
 * both feathers the cloak's edge and removes single-pixel speckle.
 */
export function smoothMask(mask, width, height, radius, tmp) {
  const span = radius * 2 + 1;
  // Horizontal pass: mask -> tmp
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += mask[row + clamp(x, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / span;
      sum += mask[row + clamp(x + radius + 1, 0, width - 1)] - mask[row + clamp(x - radius, 0, width - 1)];
    }
  }
  // Vertical pass: tmp -> mask, with the despeckle remap.
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[clamp(y, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      const avg = sum / span;
      // A lone pixel averages ~10 and drops to 0; a cloak edge averages ~128 and
      // goes fully on, so the mask grows ~1px and swallows the blended fringe.
      mask[y * width + x] = clamp(((avg - 32) * 255) / 96, 0, 255);
      sum += tmp[clamp(y + radius + 1, 0, height - 1) * width + x] - tmp[clamp(y - radius, 0, height - 1) * width + x];
    }
  }
}

/** out = frame where mask is 0, background where mask is 255, blended between. */
export function composite(frame, background, mask, out) {
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    const a = mask[p];
    if (a === 0) {
      out[i] = frame[i];
      out[i + 1] = frame[i + 1];
      out[i + 2] = frame[i + 2];
    } else if (a === 255) {
      out[i] = background[i];
      out[i + 1] = background[i + 1];
      out[i + 2] = background[i + 2];
    } else {
      const t = a / 255;
      out[i] = frame[i] + (background[i] - frame[i]) * t;
      out[i + 1] = frame[i + 1] + (background[i + 1] - frame[i + 1]) * t;
      out[i + 2] = frame[i + 2] + (background[i + 2] - frame[i + 2]) * t;
    }
    out[i + 3] = 255;
  }
}

/** Average RGB of a (2r+1)^2 patch around (x, y), clipped to the image. */
export function sampleColor(rgba, width, height, x, y, r = 4) {
  let tr = 0;
  let tg = 0;
  let tb = 0;
  let n = 0;
  for (let yy = Math.max(0, y - r); yy <= Math.min(height - 1, y + r); yy++) {
    for (let xx = Math.max(0, x - r); xx <= Math.min(width - 1, x + r); xx++) {
      const i = (yy * width + xx) * 4;
      tr += rgba[i];
      tg += rgba[i + 1];
      tb += rgba[i + 2];
      n++;
    }
  }
  return { r: Math.round(tr / n), g: Math.round(tg / n), b: Math.round(tb / n) };
}

export function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) throw new Error(`Not a hex colour: ${hex}`);
  return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
}

export function rgbToHex({ r, g, b }) {
  return "#" + [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("");
}

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n;
}

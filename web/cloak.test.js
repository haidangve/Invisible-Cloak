import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rgbToHsv,
  hueDistance,
  makeMatcher,
  buildMask,
  smoothMask,
  composite,
  sampleColor,
  hexToRgb,
  rgbToHex,
} from "./cloak.js";

const opts = { tolerance: 15, minSaturation: 0.35 };
const hsv = (hex) => {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsv(r, g, b);
};
const matches = (targetHex, pixelHex, o = opts) => {
  const { r, g, b } = hexToRgb(pixelHex);
  return makeMatcher(hsv(targetHex), o)(r, g, b);
};

test("rgbToHsv gives the expected hues", () => {
  assert.equal(hsv("#ff0000").h, 0);
  assert.equal(hsv("#00ff00").h, 120);
  assert.equal(hsv("#0000ff").h, 240);
  assert.equal(hsv("#808080").s, 0);
});

test("hue distance wraps around red", () => {
  assert.equal(hueDistance(355, 5), 10);
  assert.equal(hueDistance(0, 180), 180);
});

test("a red cloak matches reds on both sides of 0 degrees", () => {
  assert.ok(matches("#ff0000", "#e01030")); // hue ~ 350
  assert.ok(matches("#ff0000", "#e03010")); // hue ~ 10
});

// The Python version used a hue tolerance of 100 on OpenCV's 0-179 scale,
// so nearly every saturated colour matched. Pin that this can't come back.
test("a red cloak does not swallow blue, green or yellow", () => {
  assert.ok(!matches("#ff0000", "#2050e0"));
  assert.ok(!matches("#ff0000", "#20c040"));
  assert.ok(!matches("#ff0000", "#e0d020"));
});

test("shadows and washed-out pixels never match a saturated cloak", () => {
  assert.ok(!matches("#0000ff", "#05050f")); // dark, hue is noise
  assert.ok(!matches("#ff0000", "#c8a8a0")); // skin-ish, low saturation
});

test("a grey cloak matches by brightness, not hue", () => {
  assert.ok(matches("#808080", "#848088"));
  assert.ok(!matches("#808080", "#f0f0f0")); // white wall
  assert.ok(!matches("#808080", "#a05050")); // saturated, even at similar brightness
});

function solidImage(w, h, hex) {
  const { r, g, b } = hexToRgb(hex);
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < px.length; i += 4) px.set([r, g, b, 255], i);
  return px;
}

test("buildMask counts matched pixels", () => {
  const img = solidImage(4, 4, "#ff0000");
  img.set([0, 0, 255, 255], 0); // one blue pixel
  const mask = new Uint8Array(16);
  const n = buildMask(img, mask, makeMatcher(hsv("#ff0000"), opts));
  assert.equal(n, 15);
  assert.equal(mask[0], 0);
  assert.equal(mask[1], 255);
});

test("smoothMask removes a lone matched pixel", () => {
  const w = 21;
  const mask = new Uint8Array(w * w);
  mask[10 * w + 10] = 255;
  smoothMask(mask, w, w, 2, new Float32Array(w * w));
  assert.equal(Math.max(...mask), 0);
});

test("smoothMask keeps the middle of a solid region fully on", () => {
  const w = 21;
  const mask = new Uint8Array(w * w);
  for (let y = 3; y < 18; y++) for (let x = 3; x < 18; x++) mask[y * w + x] = 255;
  smoothMask(mask, w, w, 2, new Float32Array(w * w));
  assert.equal(mask[10 * w + 10], 255);
  assert.equal(mask[0], 0);
});

test("smoothMask fully covers the region's own edge pixels", () => {
  // Cameras blend cloth and wall at the edge; a half-covered edge shows as a coloured outline.
  const w = 21;
  const mask = new Uint8Array(w * w);
  for (let y = 3; y < 18; y++) for (let x = 3; x < 18; x++) mask[y * w + x] = 255;
  smoothMask(mask, w, w, 2, new Float32Array(w * w));
  assert.equal(mask[10 * w + 3], 255);
});

test("composite shows the background only where the mask is on", () => {
  const frame = solidImage(2, 1, "#ff0000");
  const bg = solidImage(2, 1, "#00ff00");
  const out = new Uint8ClampedArray(8);
  composite(frame, bg, new Uint8Array([255, 0]), out);
  assert.equal(rgbToHex({ r: out[0], g: out[1], b: out[2] }), "#00ff00");
  assert.equal(rgbToHex({ r: out[4], g: out[5], b: out[6] }), "#ff0000");
});

test("sampleColor averages a patch and clips at the edge", () => {
  const img = solidImage(3, 3, "#204060");
  assert.deepEqual(sampleColor(img, 3, 3, 0, 0, 4), { r: 32, g: 64, b: 96 });
});

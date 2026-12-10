import {
  rgbToHsv,
  makeMatcher,
  buildMask,
  smoothMask,
  composite,
  sampleColor,
  hexToRgb,
  rgbToHex,
} from "./cloak.js";

// Names kept from the Python version's palette.
const PRESETS = [
  { hex: "#ff0000", name: "Crimson Red" },
  { hex: "#ff4500", name: "Phoenix Orange" },
  { hex: "#ffd700", name: "Gryffindor Gold" },
  { hex: "#32cd32", name: "Emerald Green" },
  { hex: "#00ced1", name: "Mermaid Lagoon" },
  { hex: "#1e90ff", name: "Ravenclaw Blue" },
  { hex: "#8a2be2", name: "Purple Haze" },
  { hex: "#ff1493", name: "Magical Pink" },
];

const MAX_WIDTH = 640; // processing resolution; the canvas is scaled up by CSS
const FEATHER = 2;

const $ = (id) => document.getElementById(id);
const el = {
  view: $("view"),
  stage: document.querySelector(".stage"),
  overlay: $("overlay"),
  overlayText: $("overlayText"),
  start: $("startBtn"),
  countdown: $("countdown"),
  hint: $("hint"),
  bg: $("bgBtn"),
  swatches: $("swatches"),
  pickedChip: $("pickedChip"),
  pickedName: $("pickedName"),
  tol: $("tol"),
  tolOut: $("tolOut"),
  sat: $("sat"),
  satOut: $("satOut"),
  maskToggle: $("maskToggle"),
  snap: $("snapBtn"),
  flip: $("flipBtn"),
  stop: $("stopBtn"),
  fps: $("fps"),
  coverage: $("coverage"),
  status: $("status"),
  step1: $("step1"),
  step2: $("step2"),
};

const video = document.createElement("video");
video.muted = true;
video.playsInline = true;

const work = document.createElement("canvas");
const workCtx = work.getContext("2d", { willReadFrequently: true });
const viewCtx = el.view.getContext("2d");

const state = {
  stream: null,
  facing: "user",
  width: 0,
  height: 0,
  background: null, // Uint8ClampedArray, same size as a frame
  target: null, // { h, s, v }
  targetHex: null,
  matcher: null,
  frame: null, // latest raw frame, for colour picking
  mask: null,
  tmp: null,
  out: null,
  raf: 0,
  counting: false,
  frames: 0,
  fpsAt: 0,
};

// ---------- camera ----------

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return fail("This browser can't open a camera here. Try a recent Chrome, Edge, Firefox or Safari over https.");
  }
  setStatus("Asking for the camera…");
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: state.facing, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
  } catch (err) {
    return fail(cameraError(err));
  }
  video.srcObject = state.stream;
  await video.play();
  resize(video.videoWidth, video.videoHeight);

  el.overlay.hidden = true;
  el.bg.disabled = false;
  el.snap.disabled = false;
  el.stop.disabled = false;
  setStatus("Camera on. Step out of the frame and capture the background.");

  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  el.flip.hidden = cams.length < 2;

  cancelAnimationFrame(state.raf);
  state.fpsAt = performance.now();
  state.raf = requestAnimationFrame(loop);
}

function stopCamera() {
  cancelAnimationFrame(state.raf);
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  state.background = null;
  el.step1.classList.remove("done");
  el.overlay.hidden = false;
  el.overlayText.textContent = "Camera off. Nothing was recorded or uploaded.";
  el.start.textContent = "Turn camera back on";
  el.bg.disabled = el.snap.disabled = el.stop.disabled = true;
  el.hint.hidden = true;
  el.fps.textContent = "-- fps";
  el.coverage.textContent = "0% cloaked";
  setStatus("");
}

async function flipCamera() {
  state.facing = state.facing === "user" ? "environment" : "user";
  stopCamera();
  await startCamera();
}

function cameraError(err) {
  switch (err?.name) {
    case "NotAllowedError":
      return "Camera permission was blocked. Allow it from the camera icon in the address bar, then try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera found on this device.";
    case "NotReadableError":
      return "Another app is using the camera. Close it and try again.";
    default:
      return `The camera didn't start (${err?.name || "unknown error"}).`;
  }
}

function resize(vw, vh) {
  const scale = Math.min(1, MAX_WIDTH / vw);
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  state.width = work.width = el.view.width = w;
  state.height = work.height = el.view.height = h;
  state.mask = new Uint8Array(w * h);
  state.tmp = new Float32Array(w * h);
  state.out = viewCtx.createImageData(w, h);
  state.background = null;
}

// ---------- frame loop ----------

function loop(now) {
  state.raf = requestAnimationFrame(loop);
  if (video.readyState < 2) return;
  if (video.videoWidth && Math.round(video.videoWidth * Math.min(1, MAX_WIDTH / video.videoWidth)) !== state.width) {
    resize(video.videoWidth, video.videoHeight); // rotation on phones changes the size
  }

  const { width: w, height: h } = state;
  workCtx.save();
  if (state.facing === "user") workCtx.setTransform(-1, 0, 0, 1, w, 0); // mirror the selfie view
  workCtx.drawImage(video, 0, 0, w, h);
  workCtx.restore();
  const frame = workCtx.getImageData(0, 0, w, h);
  state.frame = frame.data;

  if (state.background && state.matcher) {
    const hits = buildMask(frame.data, state.mask, state.matcher);
    smoothMask(state.mask, w, h, FEATHER, state.tmp);
    if (el.maskToggle.checked) {
      paintMask(state.mask, state.out.data);
    } else {
      composite(frame.data, state.background, state.mask, state.out.data);
    }
    viewCtx.putImageData(state.out, 0, 0);
    el.coverage.textContent = `${Math.round((hits / state.mask.length) * 100)}% cloaked`;
  } else {
    viewCtx.putImageData(frame, 0, 0);
  }

  state.frames++;
  if (now - state.fpsAt >= 1000) {
    el.fps.textContent = `${Math.round((state.frames * 1000) / (now - state.fpsAt))} fps`;
    state.frames = 0;
    state.fpsAt = now;
  }
}

function paintMask(mask, out) {
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    out[i] = out[i + 1] = out[i + 2] = mask[p];
    out[i + 3] = 255;
  }
}

// ---------- background ----------

async function captureBackground() {
  if (state.counting || !state.stream) return;
  state.counting = true;
  el.bg.disabled = true;
  el.countdown.hidden = false;
  for (const n of [3, 2, 1]) {
    el.countdown.textContent = n;
    await wait(1000);
  }
  el.countdown.hidden = true;
  state.background = new Uint8ClampedArray(state.frame);
  state.counting = false;
  el.bg.disabled = false;
  el.bg.textContent = "Capture again";
  el.step1.classList.add("done");
  if (!state.target) {
    el.hint.hidden = false;
    setStatus("Background saved. Now hold up your cloak and click it.");
  } else {
    setStatus("Background saved.");
  }
}

// ---------- colour ----------

function setTarget(rgb, name) {
  state.target = rgbToHsv(rgb.r, rgb.g, rgb.b);
  state.targetHex = rgbToHex(rgb);
  el.pickedChip.style.background = state.targetHex;
  el.pickedName.textContent = name ? `${name} (${state.targetHex})` : `Picked ${state.targetHex}`;
  el.step2.classList.add("done");
  el.hint.hidden = true;
  for (const b of el.swatches.children) b.setAttribute("aria-pressed", String(b.dataset.hex === state.targetHex));
  rebuildMatcher();
  setStatus(state.background ? "Cloak is live. Tune the tolerance if edges flicker." : "Colour set. Now capture the background.");
}

function rebuildMatcher() {
  const tolerance = Number(el.tol.value);
  const minSaturation = Number(el.sat.value) / 100;
  el.tolOut.textContent = `${tolerance}°`;
  el.satOut.textContent = `${el.sat.value}%`;
  state.matcher = state.target ? makeMatcher(state.target, { tolerance, minSaturation }) : null;
}

function pickFromVideo(event) {
  if (!state.frame) return;
  // The canvas is letterboxed by object-fit: contain, so map through the drawn area.
  const rect = el.view.getBoundingClientRect();
  const scale = Math.min(rect.width / state.width, rect.height / state.height);
  const offX = (rect.width - state.width * scale) / 2;
  const offY = (rect.height - state.height * scale) / 2;
  const x = Math.round((event.clientX - rect.left - offX) / scale);
  const y = Math.round((event.clientY - rect.top - offY) / scale);
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  setTarget(sampleColor(state.frame, state.width, state.height, x, y));
}

// ---------- misc ----------

function snapshot() {
  el.view.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "invisibility-cloak.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

function setStatus(text, isError = false) {
  el.status.textContent = text;
  el.status.classList.toggle("error", isError);
}

function fail(message) {
  setStatus(message, true);
  el.overlayText.textContent = message;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- wiring ----------

for (const p of PRESETS) {
  const b = document.createElement("button");
  b.type = "button";
  b.style.background = p.hex;
  b.dataset.hex = p.hex;
  b.title = p.name;
  b.setAttribute("aria-label", p.name);
  b.setAttribute("aria-pressed", "false");
  b.addEventListener("click", () => setTarget(hexToRgb(p.hex), p.name));
  el.swatches.append(b);
}

el.start.addEventListener("click", startCamera);
el.stop.addEventListener("click", stopCamera);
el.flip.addEventListener("click", flipCamera);
el.bg.addEventListener("click", captureBackground);
el.snap.addEventListener("click", snapshot);
el.view.addEventListener("click", pickFromVideo);
el.tol.addEventListener("input", rebuildMatcher);
el.sat.addEventListener("input", rebuildMatcher);
el.stage.classList.add("picking");

// Leaving the tab stops the camera light rather than leaving it on in the background.
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.stream) stopCamera();
});

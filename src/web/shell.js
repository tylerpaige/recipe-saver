// The outer page: up to two frames, each a copy of the app (frame.html) that scrolls and navigates on its own. Each
// frame has a strip on top: the active one holds the nav, the other just its ×. Frames report where they are with
// postMessage.
"use strict";

const framesEl = document.getElementById("frames");
const MAX_PANES = 2;
const PALETTES = 4; // colour pairs in app.css

/** A colour pair for a frame, never one in `avoid` (the other frame's, and its own when it changes). */
function pickPalette(...avoid) {
  const choices = [...Array(PALETTES).keys()].filter((n) => !avoid.includes(n));
  return choices[Math.floor(Math.random() * choices.length)];
}

/** New colours for a frame that has moved to another page: its strip and border here, and the page itself. */
function recolor(pane) {
  pane.palette = pickPalette(pane.palette, ...panes.filter((p) => p !== pane).map((p) => p.palette));
  pane.el.dataset.palette = pane.iframe.dataset.palette = String(pane.palette);
  pane.iframe.contentDocument.documentElement.dataset.palette = String(pane.palette);
}

const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: fine, just not remembered */ }
  },
};

/** A #rrggbb colour as the grey the inactive frame's filter (grayscale(1)) turns it, for the status bar above it. */
function grey(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16));
  const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b).toString(16).padStart(2, "0");
  return `#${y}${y}${y}`;
}

/** Which nav button a frame's hash belongs under (the same rule as the frame's router). */
function sectionOf(hash) {
  const first = hash.slice(1).split("?")[0].split("/").filter(Boolean)[0];
  return first === "r" || !first ? "recipes" : first;
}

const wide = matchMedia("(orientation: landscape)"); // side by side, not stacked (the same test as app.css)
wide.addEventListener("change", () => panes.length && draw());
addEventListener("resize", () => panes.length && draw()); // the home indicator's space can change with the window

let panes = []; // { el, iframe, hash, palette, back, forward, going }
let active = 0;
let ratio = 0.5; // the first frame's share of the space when split

const HISTORY = 50; // pages kept per frame for Back

function save() {
  const histories = panes.map((p) => ({ back: p.back.slice(-HISTORY), forward: p.forward.slice(-HISTORY) }));
  store.set("panes", { hashes: panes.map((p) => p.hash), histories, active, ratio });
}

/**
 * Back and Forward for one frame. Each frame keeps its own list: iOS gives the page and its frames one shared
 * history, so the browser's own back could undo a step taken in the other frame. Moves are made with
 * location.replace, adding nothing to that shared history.
 */
function go(pane, dir) {
  const [from, to] = dir === "back" ? [pane.back, pane.forward] : [pane.forward, pane.back];
  let target = from.pop();
  while (target === pane.hash) target = from.pop(); // the page itself, after a search was cleared
  if (target === undefined) return;
  to.push(pane.hash);
  pane.going = target;
  const w = pane.iframe.contentWindow;
  w.location.replace(w.location.pathname + target);
  save();
  draw();
}

/** A frame moved to another page by a link or tab (not Back or Forward): remember where it was. */
function moved(pane, hash) {
  if (pane.going === hash) {
    pane.going = null;
    return;
  }
  pane.going = null;
  pane.back.push(pane.hash);
  pane.forward = [];
}

function draw() {
  const split = panes.length > 1;
  framesEl.classList.toggle("split", split);
  framesEl.style.setProperty("--split", String(ratio));
  // The status bar (and Safari's bar) take the colours of the frame under them: stacked, the top one, grey if it's not
  // the one in use; side by side they span both, so the one in use.
  const under = split && wide.matches ? panes[active] : panes[0];
  document.documentElement.dataset.palette = String(under.palette);
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]').content = split && under !== panes[active] ? grey(bg) : bg;
  panes.forEach((p, i) => {
    p.el.classList.toggle("on", i === active);
    // Same origin, so mark the page itself; it hides what only the active frame needs (the jump bar).
    p.iframe.contentDocument?.body?.classList.toggle("inactive", split && i !== active);
    p.iframe.inert = split && i !== active; // no tabbing into it either
    // How much of the frame is under the home indicator: none for the top one of a stacked pair.
    const below = `${p.el.querySelector(".below").offsetHeight}px`;
    p.iframe.dataset.below = below; // frame.html reads it before drawing anything
    p.iframe.contentDocument?.documentElement.style.setProperty("--below", below);
    const section = sectionOf(p.hash);
    p.el.querySelectorAll("[data-nav]").forEach((b) => b.classList.toggle("on", b.dataset.nav === section));
    p.el.querySelector('[data-hist="back"]').disabled = !p.back.length;
    p.el.querySelector('[data-hist="forward"]').disabled = !p.forward.length;
    const end = p.el.querySelector(".end");
    end.textContent = split ? "×" : "Split";
    end.setAttribute("aria-label", split ? "Close this frame" : "Split into two frames");
  });
}

function addPane(hash, history = {}) {
  const palette = pickPalette(panes[0]?.palette);
  const el = document.createElement("section");
  el.className = "pane";
  el.dataset.palette = String(palette);
  el.innerHTML = `<div class="strip">
    <nav>
      <button data-go="#/" data-nav="recipes">Recipes</button>
      <button data-go="#/cook" data-nav="cook">Cook</button>
      <button data-go="#/swap" data-nav="swap">Swaps</button>
    </nav>
    <span class="strip-space"></span>
    <button class="hist" data-hist="back" aria-label="Back">←</button>
    <button class="hist" data-hist="forward" aria-label="Forward">→</button>
    <button class="end"></button>
  </div>`;
  const iframe = document.createElement("iframe");
  iframe.src = `/frame${hash}`;
  iframe.title = "Recipes";
  iframe.dataset.palette = String(palette); // frame.html reads it before drawing anything
  iframe.addEventListener("load", draw);
  const view = document.createElement("div");
  view.className = "view";
  const shield = document.createElement("div");
  shield.className = "shield";
  view.append(iframe, shield);
  const below = document.createElement("div");
  below.className = "below";
  el.append(view, below);
  const list = (xs) => (Array.isArray(xs) ? xs.filter((h) => typeof h === "string" && h.startsWith("#")) : []);
  const pane = { el, iframe, hash, palette, back: list(history.back), forward: list(history.forward), going: null };
  // A tap on the other frame anywhere but its × (on the shield over its page, its strip, its edges) switches to it.
  el.addEventListener("click", (e) => {
    const b = e.target.closest(".strip button");
    if (b?.classList.contains("end")) panes.length > 1 ? closePane(pane) : splitPane(pane);
    else if (b?.dataset.hist) go(pane, b.dataset.hist);
    else if (b) iframe.contentWindow.location.hash = b.dataset.go;
    else focusPane(pane);
  });
  framesEl.append(el);
  panes.push(pane);
  return pane;
}

function focusPane(pane) {
  active = panes.indexOf(pane);
  save();
  draw();
}

function closePane(pane) {
  if (panes.length < 2) return;
  pane.el.remove();
  panes = panes.filter((p) => p !== pane);
  active = 0;
  save();
  draw();
}

/** The new frame opens on the same page, and takes the nav. */
function splitPane(pane) {
  if (panes.length >= MAX_PANES) return;
  addPane(pane.hash);
  active = panes.length - 1;
  save();
  draw();
}

// The seam between the frames: drag it to resize them. The frames ignore touches meanwhile, so they don't eat the drag.
{
  const divider = document.createElement("div");
  divider.className = "divider";
  divider.setAttribute("aria-hidden", "true");
  framesEl.append(divider);
  const MIN = 0.15;
  const move = (e) => {
    const box = framesEl.getBoundingClientRect();
    const r = wide.matches ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
    ratio = Math.min(1 - MIN, Math.max(MIN, r));
    framesEl.style.setProperty("--split", String(ratio));
  };
  divider.addEventListener("pointerdown", (e) => {
    divider.setPointerCapture(e.pointerId);
    framesEl.classList.add("dragging");
    divider.addEventListener("pointermove", move);
  });
  const done = () => {
    divider.removeEventListener("pointermove", move);
    framesEl.classList.remove("dragging");
    save();
  };
  divider.addEventListener("pointerup", done);
  divider.addEventListener("pointercancel", done);
}

/** Reloads the app, first fetching a new version from the server if there is one, so one pull is enough. */
async function refresh() {
  const giveUp = new Promise((resolve) => setTimeout(resolve, 3000)); // the server may be unreachable
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await Promise.race([giveUp, reg.update().then(() => {
        const next = reg.installing;
        if (next) return new Promise((resolve) => next.addEventListener("statechange", () => {
          if (next.state === "activated" || next.state === "redundant") resolve();
        }));
      })]);
    }
  } catch { /* offline: reload the saved copy */ }
  location.reload();
}

addEventListener("message", (e) => {
  if (e.origin !== location.origin) return;
  const pane = panes.find((p) => p.iframe.contentWindow === e.source);
  if (!pane) return;
  if (e.data?.type === "route") pane.hash = e.data.hash;
  else if (e.data?.type === "navigated") {
    moved(pane, e.data.hash);
    recolor(pane);
  }
  else if (e.data?.type === "refresh") return void refresh();
  else if (e.data?.type === "focus") {
    active = panes.indexOf(pane);
  } else return;
  save();
  draw();
});

// Open as you left it: the same frames on the same pages. A link to a page (/#/r/…) opens just that.
{
  const saved = store.get("panes", null);
  const valid = (h) => typeof h === "string" && h.startsWith("#");
  let hashes = Array.isArray(saved?.hashes) ? saved.hashes.filter(valid).slice(0, MAX_PANES) : [];
  let histories = Array.isArray(saved?.histories) ? saved.histories : [];
  if (location.hash.length > 1) {
    hashes = [location.hash];
    histories = [];
    history.replaceState(null, "", "/");
  }
  if (!hashes.length) hashes = ["#/"];
  hashes.forEach((h, i) => addPane(h, histories[i] ?? {}));
  active = Math.min(Math.max(0, Number(saved?.active) || 0), panes.length - 1);
  if (Number(saved?.ratio) > 0 && Number(saved?.ratio) < 1) ratio = Number(saved.ratio);
  draw();
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// Motion layer shared by every page: smooth scroll, split-text reveals, scroll scenes.
// Pages are swapped in place by Astro's ClientRouter, so anything a page sets up must end with it:
// listeners go through on() and animations are created inside the page's gsap context (app.js).
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);
// A long frame (a busy or slow device) counts as one normal frame, so animations slow down instead of
// skipping ahead and "flashing" to their end state.
gsap.ticker.lagSmoothing(80, 33);
export const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const EASE_OUT = "power4.out";
/** Offset for in-page anchors, so targets clear the fixed nav. */
const ANCHOR_OFFSET = -100;

/** The one Lenis instance for the whole visit (it survives page swaps). */
export let lenis = null;

/* ---------------- Page lifetime ---------------- */

let pageSignal = new AbortController().signal;
/** Set by app.js when a page mounts; listeners added through on() are removed when it leaves. */
export function setPageSignal(signal) {
  pageSignal = signal;
}
export function on(target, type, handler, options = {}) {
  target.addEventListener(type, handler, { ...options, signal: pageSignal });
}
export const currentSignal = () => pageSignal;

/* ---------------- Smooth scroll ---------------- */

export function initSmoothScroll() {
  // Inside Crafting's preview the editor drives the scroll position; smoothing would fight it.
  if (reduceMotion || window.self !== window.top) return null;
  // Slow lerp: the page should settle like water, not snap.
  lenis = new Lenis({ lerp: 0.075, smoothWheel: true, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  return lenis;
}

/** Scrolls to the element a hash points at. Returns false when there is no such element. */
export function scrollToHash(hash, { immediate = false } = {}) {
  let target = null;
  try {
    target = hash.length > 1 ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
  } catch {
    target = null;
  }
  if (!target) return false;
  // Measured from the real scroll position: after a page swap Lenis' own value is stale.
  const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY + ANCHOR_OFFSET);
  if (lenis) lenis.scrollTo(top, { duration: 1.2, immediate, force: true });
  else window.scrollTo({ top, behavior: immediate || reduceMotion ? "instant" : "smooth" });
  return true;
}

/** Jumps without easing (after a page swap). */
export function jumpTo(y) {
  if (lenis) lenis.scrollTo(y, { immediate: true, force: true });
  else window.scrollTo({ top: y, behavior: "instant" });
}

/* ---------------- Text ---------------- */

/**
 * Splits text into units wrapped in masks. CJK characters are one unit each,
 * Latin words stay whole, so Chinese and English lines both animate naturally.
 */
export function splitUnits(element, { mask = true, className = "u" } = {}) {
  if (!element) return [];
  if (element.dataset.split) return [...element.querySelectorAll(`.${className}`)];
  const text = element.textContent;
  element.setAttribute("aria-label", text.trim());
  element.textContent = "";
  const raw = text.match(/[㐀-鿿豈-﫿]|[，。、；：！？（）《》“”‘’—…]|[^\s㐀-鿿豈-﫿，。、；：！？（）《》“”‘’—…]+|\s+/g) ?? [];
  // Keep CJK line-breaking rules: closing punctuation sticks to the unit before it, opening
  // punctuation to the unit after it, so no line starts with "：" or ends with "（".
  const tokens = [];
  let carry = "";
  for (const token of raw) {
    if (/^[，。、；：！？）》”’…]+$/.test(token) && tokens.length && !/^\s+$/.test(tokens[tokens.length - 1])) tokens[tokens.length - 1] += token;
    else if (/^[（《“‘]+$/.test(token)) carry += token;
    else if (/^\s+$/.test(token)) tokens.push(token);
    else {
      tokens.push(carry + token);
      carry = "";
    }
  }
  if (carry) tokens.push(carry);
  const units = [];
  for (const token of tokens) {
    if (/^\s+$/.test(token)) {
      element.append(document.createTextNode(token));
      continue;
    }
    const unit = document.createElement("span");
    unit.className = className;
    unit.textContent = token;
    unit.setAttribute("aria-hidden", "true");
    if (mask) {
      const wrapper = document.createElement("span");
      wrapper.className = "mask";
      wrapper.append(unit);
      element.append(wrapper);
    } else {
      element.append(unit);
    }
    units.push(unit);
  }
  element.dataset.split = "true";
  return units;
}

/** Masked rise for headings, played once when they enter. */
export function riseIn(elements, { trigger, delay = 0, stagger = 0.04, start = "top 85%" } = {}) {
  if (reduceMotion) return null;
  const targets = gsap.utils.toArray(elements);
  if (!targets.length) return null;
  return gsap.fromTo(
    targets,
    { yPercent: 105 },
    {
      yPercent: 0,
      duration: 1.1,
      ease: EASE_OUT,
      stagger,
      delay,
      scrollTrigger: trigger === false ? undefined : { trigger: trigger ?? targets[0], start, once: true },
    },
  );
}

/** Soft fade-up for blocks. */
export function fadeUp(elements, { stagger = 0.08, start = "top 88%" } = {}) {
  if (reduceMotion) return;
  gsap.utils.toArray(elements).forEach((element, index) => {
    gsap.fromTo(
      element,
      { y: 40, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 1.1, ease: EASE_OUT, delay: (index % 4) * stagger, scrollTrigger: { trigger: element, start, once: true } },
    );
  });
}

/** Draws hairlines from the left as rows enter. */
export function drawLines(elements) {
  if (reduceMotion) return;
  gsap.utils.toArray(elements).forEach((element) => {
    gsap.fromTo(element, { "--line-scale": 0 }, { "--line-scale": 1, duration: 1.4, ease: "power3.inOut", scrollTrigger: { trigger: element, start: "top 92%", once: true } });
  });
}

/** Units of a paragraph light up one by one while it scrolls through the middle of the screen. */
export function lightUpOnScroll(paragraph) {
  if (!paragraph) return;
  const units = splitUnits(paragraph, { mask: false, className: "w" });
  if (reduceMotion) return;
  let lit = -1;
  ScrollTrigger.create({
    trigger: paragraph,
    start: "top 78%",
    end: "bottom 42%",
    scrub: true,
    onUpdate: (self) => {
      const next = Math.round(self.progress * units.length);
      if (next === lit) return;
      units.forEach((unit, index) => unit.classList.toggle("on", index < next));
      lit = next;
    },
  });
}

/**
 * Floating preview that follows the cursor over a list. Rows carry data-preview="<slide index>".
 * The row under the cursor is re-checked on every scroll frame too, so the preview hides when
 * rows slide away under a still mouse.
 */
export function cursorPreview(list, box) {
  if (!list || !box || !window.matchMedia("(hover: hover)").matches) return;
  const slides = box.querySelectorAll(".slide");
  const moveX = gsap.quickTo(box, "x", { duration: 0.6, ease: "power3" });
  const moveY = gsap.quickTo(box, "y", { duration: 0.6, ease: "power3" });
  const pointer = { x: -1, y: -1 };
  let current = -1;
  const show = (index) => {
    if (index === current) return;
    current = index;
    if (index < 0) {
      gsap.to(box, { autoAlpha: 0, scale: 0.86, duration: 0.35, ease: "power3.out", overwrite: "auto" });
      return;
    }
    slides.forEach((slide, i) => slide.classList.toggle("on", i === index));
    gsap.to(box, { autoAlpha: 1, scale: 1, duration: 0.5, ease: "power3.out", overwrite: "auto" });
  };
  const sync = () => {
    const hit = pointer.x < 0 ? null : document.elementFromPoint(pointer.x, pointer.y)?.closest("[data-preview]");
    show(hit && list.contains(hit) ? Number(hit.dataset.preview) : -1);
  };
  on(window, "pointermove", (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    moveX(pointer.x);
    moveY(pointer.y);
    sync();
  });
  on(document, "pointerleave", () => {
    pointer.x = -1;
    sync();
  });
  ScrollTrigger.create({ start: 0, end: "max", onUpdate: sync });
}

export { gsap, ScrollTrigger };

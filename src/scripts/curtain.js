// The curtain (markup in Base.astro).
// - Full load: the loading screen. CSS draws it from first paint; finishLoading() completes it and lifts it.
// - In-site navigation: one tall sheet sweeps up through the screen in a single motion. The page swap
//   happens while the sheet fully covers the screen, so the transition hides loading instead of adding
//   to it. Only if the new page is not ready by mid-sweep does the sheet ease to a stop (still covering)
//   and ease off again once it is.
import { gsap, reduceMotion } from "./motion.js";

const root = document.querySelector("[data-curtain]");
const accent = root?.querySelector(".curtain-accent");
const panel = root?.querySelector(".curtain-panel");
const sheet = root?.querySelector("[data-sheet]");

const SHUT = "inset(0% 0% 0% 0%)";
const ABOVE = "inset(0% 0% 100% 0%)";
/** Loading screen: the longest it waits for the window load before finishing anyway. */
const LOAD_CAP_MS = 4000;
/** Loading screen: the mark finishes drawing (CSS) at about this time after the request started. */
const MARK_DRAWN_MS = 950;

/**
 * Sweep timing. The sheet is 1.5 screens tall and starts just below the screen (CSS top: 100%); it
 * travels 2.5 screens (-166.67% of its height) to just above. It fully covers the screen only for
 * p = 0.4 to 0.6 of its travel (t = 0.447 to 0.553 with power2.inOut, about 0.1s): just long enough
 * for the swap and the new page's setup, which block the main thread anyway.
 */
const SWEEP_S = 0.9;
const SWEEP_EASE = "power2.inOut";
const SWEEP_TO = -500 / 3;
/** A hair past fully covered, so the swap never shows. */
const AT_COVERED = 0.455;
/** Last moment the screen is still fully covered: the new page must be mounted by here. */
const AT_GATE = 0.553;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const DONE = { covered: Promise.resolve(), uncovering: Promise.resolve(), release: () => {} };

/* ---------------- Loading screen ---------------- */

/** Waits for fonts and the window load (capped), runs the counter to 100, then lifts. Resolves when the page's intro should start. */
export async function finishLoading() {
  if (!root) return;
  const preload = root.querySelector("[data-preload]");
  // Embedded previews (Crafting) reload on every edit: no loading screen there.
  const embedded = window.self !== window.top;
  if (reduceMotion || !preload || embedded) {
    root.classList.remove("is-loading");
    preload?.remove();
    return;
  }
  const loaded = new Promise((resolve) => (document.readyState === "complete" ? resolve() : window.addEventListener("load", resolve, { once: true })));
  await Promise.race([Promise.all([loaded, document.fonts?.ready]), wait(LOAD_CAP_MS - performance.now())]);
  await wait(MARK_DRAWN_MS - performance.now());

  // Take the counter over from CSS where it is now and run it to 100.
  const progress = { value: parseFloat(getComputedStyle(preload).getPropertyValue("--load")) || 0 };
  preload.style.animation = "none";
  const write = () => preload.style.setProperty("--load", String(Math.round(progress.value)));
  write();
  return new Promise((resolve) => {
    gsap
      .timeline({ onComplete: () => preload.remove() })
      .to(progress, { value: 100, duration: 0.3 + (0.3 * (100 - progress.value)) / 100, ease: "power2.out", onUpdate: write })
      .to(preload.children, { yPercent: -40, autoAlpha: 0, duration: 0.45, ease: "power3.in", stagger: 0.03 }, "+=0.08")
      .addLabel("lift", "-=0.2")
      .fromTo(panel, { clipPath: SHUT }, { clipPath: ABOVE, duration: 0.9, ease: "power4.inOut" }, "lift")
      .fromTo(accent, { clipPath: SHUT }, { clipPath: ABOVE, duration: 0.9, ease: "power4.inOut" }, "lift+=0.09")
      .call(resolve, null, "lift+=0.4")
      .call(() => root.classList.remove("is-loading"), null, "lift+=1");
  });
}

/* ---------------- Page transition ---------------- */

let running = null;

/**
 * Starts the sweep. Returns
 * - covered: resolves once the screen is fully covered (swap after this),
 * - release(): call when the new page is mounted,
 * - uncovering: resolves when the new page starts to show (start its intro).
 * If the page is not mounted by the end of the covered stretch (slow network), the sheet holds there,
 * still covering, and goes on once release() is called.
 */
export function sweep() {
  if (!root || !sheet || reduceMotion) return DONE;
  running?.kill();
  root.classList.add("is-active");
  let released = false;
  let held = false;
  let markCovered;
  let markUncovering;
  const covered = new Promise((resolve) => (markCovered = resolve));
  const uncovering = new Promise((resolve) => (markUncovering = resolve));
  const timeline = gsap.timeline({ onComplete: () => root.classList.remove("is-active") });
  running = timeline;
  timeline
    .fromTo(sheet, { yPercent: 0 }, { yPercent: SWEEP_TO, duration: SWEEP_S, ease: SWEEP_EASE }, 0)
    .call(markCovered, null, SWEEP_S * AT_COVERED)
    .call(
      () => {
        if (released) return markUncovering();
        held = true;
        timeline.pause();
      },
      null,
      SWEEP_S * AT_GATE,
    );
  return {
    covered,
    uncovering,
    release() {
      released = true;
      if (!held) return;
      markUncovering();
      timeline.resume();
    },
  };
}

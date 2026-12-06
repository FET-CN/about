// One entry for every page. Astro's ClientRouter swaps pages in place, so this module runs once per
// visit and mounts / unmounts the page scripts around each swap:
//   full load:   mount page -> loading screen finishes -> page intro
//   navigation:  sheet starts sweeping + page fetched (usually prefetched already) -> screen covered ->
//                unmount old page -> swap -> mount new page -> sheet sweeps off -> intro
// Nothing waits on the animation: the swap and mount happen while the sheet covers the screen.
import { gsap, ScrollTrigger, lenis, initSmoothScroll, scrollToHash, jumpTo, setPageSignal } from "./motion.js";
import { initNav, mountNav, leaveNav } from "./nav.js";
import { finishLoading, sweep } from "./curtain.js";

/** Page scripts by <body data-page>. Pages not listed (404) only get the shared behaviour. */
const PAGES = {
  home: () => import("./home.js"),
  member: () => import("./member.js"),
  article: () => import("./article.js"),
  blog: () => import("./blog-index.js"),
};

let current = null;
let pending = null;

/** Runs the page's init inside a gsap context, so leaving reverts every tween and ScrollTrigger it made. */
async function mount() {
  const controller = new AbortController();
  setPageSignal(controller.signal);
  const enters = [];
  const media = gsap.matchMedia();
  const module = await PAGES[document.body.dataset.page]?.();
  const context = gsap.context(() => module?.init({ onEnter: (play) => enters.push(play), media }));
  current = { controller, media, context };
  mountNav();
  return () => enters.forEach((play) => play());
}

function unmount() {
  if (!current) return;
  current.controller.abort();
  current.media.revert();
  current.context.revert();
  ScrollTrigger.getAll().forEach((trigger) => trigger.kill());
  current = null;
}

/** In-page anchors (including /#works while on /) ease through Lenis instead of jumping. */
function smoothAnchors() {
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.("a[href]");
      if (!link || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, location.href);
      if (!url.hash || url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return;
      if (!scrollToHash(url.hash)) return;
      event.preventDefault();
      // Replace, not push: the router keeps its own index in history.state.
      history.replaceState(history.state, "", url.hash);
    },
    { capture: true },
  );
}

/** Measures the new page (pins add height) and places the scroll: restored, at the anchor, or at the top. */
function settleScroll({ type, hash }) {
  ScrollTrigger.refresh();
  // Lenis clamps to the scroll limit it measured last; the new page is taller once pins are in.
  lenis?.resize();
  if (type === "traverse" && history.state?.scrollY != null) jumpTo(history.state.scrollY);
  else if (!hash || !scrollToHash(hash, { immediate: true })) jumpTo(0);
}

document.addEventListener("astro:before-preparation", (event) => {
  const transition = sweep();
  pending = { type: event.navigationType, hash: event.to.hash, transition };
  leaveNav(event.to);
  lenis?.stop();
  const load = event.loader;
  event.loader = async () => {
    await load();
    // Fetch the next page's script while the sheet is still on its way up (no-op once warm).
    PAGES[event.newDocument?.body?.dataset.page]?.();
    await transition.covered;
  };
});

document.addEventListener("astro:before-swap", (event) => {
  unmount();
  // The router copies the new page's <html> attributes over; keep the classes Lenis relies on.
  const root = event.newDocument.documentElement;
  document.documentElement.classList.forEach((name) => name.startsWith("lenis") && root.classList.add(name));
});

document.addEventListener("astro:page-load", async () => {
  // The router also fires this on the first window load; boot() has handled that one.
  if (!pending) return;
  const { transition, ...navigation } = pending;
  pending = null;
  const play = await mount();
  settleScroll(navigation);
  transition.release();
  await transition.uncovering;
  lenis?.start();
  play();
});

async function boot() {
  initSmoothScroll();
  lenis?.stop();
  initNav();
  smoothAnchors();
  const play = await mount();
  // A reload keeps the browser's own scroll restoration; only an anchor needs placing.
  if (location.hash) settleScroll({ type: "push", hash: location.hash });
  else ScrollTrigger.refresh();
  await finishLoading();
  lenis?.start();
  play();
  // Images and fonts arriving later change heights.
  window.addEventListener("load", () => ScrollTrigger.refresh());
  document.fonts?.ready.then(() => ScrollTrigger.refresh());
  // Have every page script ready before the first navigation, so mounting never waits on the network.
  const warm = () => Object.values(PAGES).forEach((load) => load());
  if ("requestIdleCallback" in window) requestIdleCallback(warm, { timeout: 3000 });
  else setTimeout(warm, 1500);
}

boot();

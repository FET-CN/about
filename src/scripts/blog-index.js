import { gsap, reduceMotion, splitUnits, ScrollTrigger, EASE_OUT } from "./motion.js";
import { postListMotion } from "./posts.js";

/** Tag filter. The page is static, so ?tag= is applied in the browser, and switching tags stays on the page. */
function applyTag(active) {
  let shown = 0;
  document.querySelectorAll("[data-post-row]").forEach((row) => {
    const match = !active || (row.dataset.tags ?? "").split("|").includes(active);
    row.hidden = !match;
    if (match) shown += 1;
  });
  document.querySelectorAll("[data-tag]").forEach((link) => {
    if (link.dataset.tag === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const count = document.querySelector("[data-count]");
  if (count) count.textContent = String(shown).padStart(2, "0");
  const empty = document.querySelector("[data-empty]");
  if (empty) empty.hidden = shown > 0;
  ScrollTrigger.refresh();
}

export function init({ onEnter }) {
  applyTag(new URLSearchParams(location.search).get("tag") ?? "");
  document.querySelectorAll("[data-tag]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      // Replace, not push: the router keeps its own index in history.state.
      history.replaceState(history.state, "", link.getAttribute("href"));
      applyTag(link.dataset.tag);
    });
  });
  postListMotion("index");
  if (reduceMotion) return;
  const intro = gsap.timeline({ paused: true });
  intro.fromTo(splitUnits(document.querySelector("[data-title]")), { yPercent: 110 }, { yPercent: 0, duration: 1.3, ease: EASE_OUT, stagger: 0.08 }, 0);
  intro.fromTo(".blog-hero-row", { autoAlpha: 0 }, { autoAlpha: 1, duration: 1 }, 0.5);
  onEnter(() => intro.play());
}

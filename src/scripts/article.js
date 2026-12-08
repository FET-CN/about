// Article page: smooth scroll, TOC (fumadocs-style curved track), heading anchors, code copy, link previews.
import { gsap, reduceMotion, on, currentSignal, splitUnits, EASE_OUT } from "./motion.js";
import { initCodeCopy } from "./code-copy.js";
import { initLinkPreviews } from "./link-preview.js";
import "katex/dist/katex.min.css";

const SVG_NS = "http://www.w3.org/2000/svg";
/** x of the track line per heading depth, and the text indent is set in CSS (20 / 32 / 44px). */
const lineX = (depth) => (depth <= 2 ? 8 : depth === 3 ? 16 : 24);
const COPIED_MS = 1500;

/* ---------------- Active headings ---------------- */

/**
 * Headings fully in view are all active. With none in view, the last heading above the middle
 * of the screen is active instead. Calls onChange(activeIds) when the set changes.
 */
function watchHeadings(ids, onChange) {
  const headings = ids.map((id) => document.getElementById(id)).filter(Boolean);
  let last = "";
  const update = () => {
    const viewportBottom = window.innerHeight;
    let active = headings.filter((heading) => {
      const rect = heading.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= viewportBottom;
    });
    if (!active.length) {
      const middle = window.innerHeight / 2;
      const above = headings.filter((heading) => heading.getBoundingClientRect().top < middle);
      active = above.length ? [above[above.length - 1]] : [];
    }
    const key = active.map((heading) => heading.id).join("|");
    if (key === last) return;
    last = key;
    onChange(active.map((heading) => heading.id));
  };
  let queued = false;
  on(
    window,
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        update();
      });
    },
    { passive: true },
  );
  on(window, "resize", update);
  update();
  return update;
}

/* ---------------- Desktop TOC ---------------- */

function initDesktopToc(toc) {
  const list = toc.querySelector("[data-toc-list]");
  const scrollArea = toc.querySelector("[data-toc-scroll]");
  const track = toc.querySelector("[data-toc-track]");
  const activeSvg = toc.querySelector("[data-toc-active]");
  const thumb = toc.querySelector("[data-toc-thumb]");
  const links = [...list.querySelectorAll("[data-toc-link]")];
  const scratch = document.createElementNS(SVG_NS, "path");
  let geometry = [];
  let lengths = { top: [], bottom: [] };
  let previous = { first: -1, last: -1 };
  let activeIds = [];

  /** One path through every item: vertical runs joined by curves where the depth changes. */
  const layout = () => {
    // Read everything first, then write.
    geometry = links.map((link) => {
      const style = getComputedStyle(link);
      const top = link.offsetTop + parseFloat(style.paddingTop);
      const bottom = link.offsetTop + link.clientHeight - parseFloat(style.paddingBottom);
      return { x: lineX(Number(link.dataset.depth)) + 0.5, top, bottom };
    });
    let d = "";
    lengths = { top: [], bottom: [] };
    geometry.forEach((item, index) => {
      if (index === 0) d += `M${item.x} ${item.top}`;
      else {
        const prev = geometry[index - 1];
        d += ` C${prev.x} ${item.top - 4} ${item.x} ${prev.bottom + 4} ${item.x} ${item.top}`;
      }
      scratch.setAttribute("d", d);
      lengths.top.push(scratch.getTotalLength());
      d += ` L${item.x} ${item.bottom}`;
      scratch.setAttribute("d", d);
      lengths.bottom.push(scratch.getTotalLength());
    });
    const width = Math.max(...geometry.map((item) => item.x)) + 9;
    const height = list.offsetHeight;
    for (const svg of [track, activeSvg]) {
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.querySelector("path").setAttribute("d", d);
    }
    thumb.style.offsetPath = `path("${d}")`;
    paint(activeIds, true);
  };

  const paint = (ids, instant = false) => {
    activeIds = ids;
    const indexes = ids.map((id) => links.findIndex((link) => link.dataset.tocLink === id)).filter((i) => i >= 0);
    links.forEach((link, i) => link.setAttribute("data-active", String(indexes.includes(i))));
    if (!indexes.length || !geometry.length) {
      activeSvg.style.clipPath = "polygon(0 0, 100% 0, 100% 0, 0 0)";
      thumb.style.opacity = "0";
      return;
    }
    const first = Math.min(...indexes);
    const last = Math.max(...indexes);
    const top = geometry[first].top;
    const bottom = geometry[last].bottom;
    activeSvg.style.clipPath = `polygon(0 ${top}px, 100% ${top}px, 100% ${bottom}px, 0 ${bottom}px)`;
    // The dot sits at the leading edge: the top when reading upwards, the bottom when reading down.
    const goingUp = first < previous.first || last < previous.last;
    thumb.style.offsetDistance = `${goingUp ? lengths.top[first] : lengths.bottom[last]}px`;
    thumb.style.opacity = "1";
    if (first !== previous.first) {
      const link = links[first];
      scrollArea.scrollTo({ top: link.offsetTop - scrollArea.clientHeight / 2 + link.offsetHeight / 2, behavior: instant || reduceMotion ? "instant" : "smooth" });
    }
    previous = { first, last };
  };

  const observer = new ResizeObserver(layout);
  observer.observe(list);
  currentSignal().addEventListener("abort", () => observer.disconnect(), { once: true });
  document.fonts?.ready.then(layout);
  return paint;
}

/* ---------------- Mobile TOC bar ---------------- */

function initTocBar(bar) {
  const button = bar.querySelector("[data-toc-bar-button]");
  const ring = bar.querySelector("[data-toc-ring]");
  const current = bar.querySelector("[data-toc-current]");
  const links = [...bar.querySelectorAll("[data-toc-link]")];
  const circumference = 2 * Math.PI * Number(ring.getAttribute("r"));
  ring.style.strokeDasharray = String(circumference);
  ring.style.strokeDashoffset = String(circumference);

  const setOpen = (open) => {
    bar.toggleAttribute("data-open", open);
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", () => setOpen(!bar.hasAttribute("data-open")));
  links.forEach((link) => link.addEventListener("click", () => setOpen(false)));
  on(document, "click", (event) => !bar.contains(event.target) && setOpen(false));
  on(document, "keydown", (event) => event.key === "Escape" && setOpen(false));

  return (ids) => {
    const indexes = ids.map((id) => links.findIndex((link) => link.dataset.tocLink === id)).filter((i) => i >= 0);
    links.forEach((link, i) => link.setAttribute("data-active", String(indexes.includes(i))));
    bar.toggleAttribute("data-has-active", indexes.length > 0);
    if (indexes.length) current.textContent = links[Math.min(...indexes)].textContent;
    const progress = indexes.length ? (Math.max(...indexes) + 1) / links.length : 0;
    ring.style.strokeDashoffset = String(circumference * (1 - progress));
  };
}

/* ---------------- Heading anchors ---------------- */

/** Clicking a heading's link icon scrolls there (motion.js) and copies the section URL. */
function initHeadingAnchors() {
  document.querySelectorAll(".heading-anchor").forEach((anchor) => {
    let timer;
    anchor.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(new URL(anchor.getAttribute("href"), location.href).toString());
        anchor.setAttribute("data-copied", "");
        anchor.setAttribute("aria-label", "已复制这一节的链接");
        clearTimeout(timer);
        timer = setTimeout(() => {
          anchor.removeAttribute("data-copied");
          anchor.setAttribute("aria-label", "链接到这一节");
        }, COPIED_MS);
      } catch {
        // Clipboard blocked: the hash in the address bar still works.
      }
    });
  });
}

/* ---------------- Mount ---------------- */

export function init({ onEnter }) {
  // The nav's bottom-left corner names the section being read.
  document.querySelectorAll(".prose > h2").forEach((heading) => {
    heading.dataset.navLabel = heading.textContent.trim();
  });
  document.querySelectorAll(".prose img").forEach((image) => {
    image.loading = "lazy";
  });
  initCodeCopy();
  initLinkPreviews();
  initHeadingAnchors();

  const tocNav = document.querySelector("[data-toc]");
  const tocBar = document.querySelector("[data-toc-bar]");
  if (tocNav || tocBar) {
    const ids = [...document.querySelectorAll("[data-toc-list] [data-toc-link]")].map((link) => link.dataset.tocLink);
    const painters = [tocNav && initDesktopToc(tocNav), tocBar && initTocBar(tocBar)].filter(Boolean);
    watchHeadings([...new Set(ids)], (active) => painters.forEach((paint) => paint(active)));
  }

  gsap.to("[data-progress]", { scaleX: 1, ease: "none", scrollTrigger: { trigger: "[data-prose]", start: "top 60%", end: "bottom bottom", scrub: true } });
  if (reduceMotion) return;
  // Paused until the curtain lifts.
  const intro = gsap.timeline({ paused: true });
  intro.fromTo(splitUnits(document.querySelector("[data-title]")), { yPercent: 110 }, { yPercent: 0, duration: 1.2, ease: EASE_OUT, stagger: 0.025 }, 0);
  intro.fromTo(".post-head .back-link, .post-head .tags, .post-head .summary, .post-meta", { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 1, stagger: 0.08, ease: EASE_OUT }, 0.4);
  onEnter(() => intro.play());
  if (document.querySelector("[data-cover]")) {
    gsap.fromTo("[data-cover] img", { scale: 1.12 }, { scale: 1, ease: "none", scrollTrigger: { trigger: "[data-cover]", start: "top bottom", end: "bottom top", scrub: 1 } });
  }
}

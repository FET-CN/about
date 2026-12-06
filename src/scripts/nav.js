// The persistent nav (markup in Nav.astro). It lives for the whole visit; mountNav() re-reads each new page.
import { gsap, reduceMotion, EASE_OUT } from "./motion.js";

/** A section counts as "being read" once its top passes this share of the screen height. */
const READING_LINE = 0.45;
/** Phones only: the corners hide while scrolling down past this. */
const HIDE_AFTER = 160;

const nav = document.querySelector("[data-nav]");
const links = nav ? [...nav.querySelectorAll("[data-nav-key]")] : [];
const select = nav?.querySelector("[data-nav-select]");
const where = nav?.querySelector("[data-nav-where]");
const count = nav?.querySelector("[data-nav-count]");
const progress = nav?.querySelector("[data-nav-progress]");
const toggle = nav?.querySelector("[data-nav-toggle]");
const index = nav?.querySelector("[data-site-index]");

let pageKey = null;
let sectionKey = null;
let hoverKey = null;
let label = null;
let marks = [];
let lastY = 0;
let holdVisible = false;

const pad = (value) => String(value).padStart(2, "0");

/** Which nav item a URL belongs to. */
function keyForPath(pathname) {
  if (pathname.startsWith("/blog")) return "blog";
  if (pathname.startsWith("/~")) return "people";
  return null;
}

/** Moves the selection frame onto an item, or hides it. It glides between items, but appears in place. */
function placeFrame() {
  const key = hoverKey ?? sectionKey ?? pageKey;
  const link = links.find((item) => item.dataset.navKey === key);
  links.forEach((item) => item.toggleAttribute("data-selected", item === link));
  if (!link || !link.offsetWidth) {
    select.classList.remove("on");
    return;
  }
  if (!select.classList.contains("on")) {
    select.classList.add("jump");
    select.getBoundingClientRect();
  }
  select.style.setProperty("--x", `${link.offsetLeft}px`);
  select.style.setProperty("--y", `${link.offsetTop}px`);
  select.style.setProperty("--w", `${link.offsetWidth}px`);
  select.style.setProperty("--h", `${link.offsetHeight}px`);
  select.classList.add("on");
  requestAnimationFrame(() => select.classList.remove("jump"));
}

/** Rolls a new line of text into a masked slot. */
function roll(slot, text) {
  const previous = slot.lastElementChild;
  if (previous && reduceMotion) previous.remove();
  if (previous && !reduceMotion) gsap.to(previous, { yPercent: -130, duration: 0.6, ease: "power3.out", onComplete: () => previous.remove() });
  if (!text) return;
  const next = document.createElement("span");
  next.textContent = text;
  slot.append(next);
  if (!reduceMotion) gsap.fromTo(next, { yPercent: 130 }, { yPercent: 0, duration: 0.6, ease: "power3.out" });
}

function update() {
  const y = window.scrollY;
  nav.classList.toggle("hidden", !holdVisible && y > HIDE_AFTER && y > lastY);
  nav.classList.toggle("scrolled", y > 24);
  lastY = y;

  const line = window.innerHeight * READING_LINE;
  let current = null;
  for (const mark of marks) if (mark.getBoundingClientRect().top <= line) current = mark;
  const labelled = marks.filter((mark) => mark.dataset.navLabel);
  const text = current?.dataset.navLabel ?? "";
  if (text !== label) {
    label = text;
    roll(where, text);
    const position = labelled.indexOf(current);
    count.textContent = position >= 0 && labelled.length > 1 ? `${pad(position + 1)}/${pad(labelled.length)}` : "";
  }
  const nextSection = current?.dataset.navSection ?? null;
  if (nextSection !== sectionKey) {
    sectionKey = nextSection;
    placeFrame();
  }

  const room = document.documentElement.scrollHeight - window.innerHeight;
  const percent = room > 0 ? Math.round((y / room) * 100) : 0;
  progress.textContent = room < window.innerHeight * 0.5 ? "" : percent === 0 ? "向下滚动" : `${String(percent).padStart(3, "0")}%`;
}

/* ---------------- Phone index ---------------- */

function setIndexOpen(open) {
  if (!index || open === nav.hasAttribute("data-open")) return;
  nav.toggleAttribute("data-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  const rows = index.querySelectorAll(".mask > span");
  if (open) {
    index.hidden = false;
    if (!reduceMotion) {
      gsap.fromTo(index, { clipPath: "inset(0% 0% 100% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 0.7, ease: "power4.inOut" });
      gsap.fromTo(rows, { yPercent: 110 }, { yPercent: 0, duration: 0.9, ease: EASE_OUT, stagger: 0.06, delay: 0.25 });
    }
    return;
  }
  if (reduceMotion) {
    index.hidden = true;
    return;
  }
  gsap.to(index, { clipPath: "inset(0% 0% 100% 0%)", duration: 0.6, ease: "power4.inOut", onComplete: () => (index.hidden = !nav.hasAttribute("data-open")) });
}

/* ---------------- Lifecycle ---------------- */

export function initNav() {
  if (!nav) return;
  links.forEach((link) => {
    const enter = () => {
      hoverKey = link.dataset.navKey;
      placeFrame();
    };
    link.addEventListener("pointerenter", enter);
    link.addEventListener("focus", enter);
    link.addEventListener("blur", () => {
      hoverKey = null;
      placeFrame();
    });
  });
  nav.querySelector("[data-nav-links]").addEventListener("pointerleave", () => {
    hoverKey = null;
    placeFrame();
  });
  toggle?.addEventListener("click", () => setIndexOpen(!nav.hasAttribute("data-open")));
  document.addEventListener("keydown", (event) => event.key === "Escape" && setIndexOpen(false));

  let queued = false;
  window.addEventListener(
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
  window.addEventListener("resize", () => {
    placeFrame();
    update();
  });
  document.fonts?.ready.then(placeFrame);
}

/** Reads the new page: its item, and the sections that name themselves in the bottom-left corner. */
export function mountNav() {
  if (!nav) return;
  pageKey = keyForPath(location.pathname);
  sectionKey = null;
  label = null;
  marks = [...document.querySelectorAll("[data-nav-label], [data-nav-section]")];
  holdVisible = false;
  links.forEach((link) => (link.dataset.navKey === pageKey ? link.setAttribute("aria-current", "page") : link.removeAttribute("aria-current")));
  update();
  placeFrame();
}

/** Navigation started: close the index, show the corners, put the frame on the destination's item. */
export function leaveNav(url) {
  if (!nav) return;
  setIndexOpen(false);
  holdVisible = true;
  hoverKey = null;
  nav.classList.remove("hidden");
  pageKey = keyForPath(url.pathname);
  sectionKey = url.pathname === "/" && url.hash ? url.hash.slice(1) : null;
  placeFrame();
  label = null;
  roll(where, "");
  count.textContent = "";
  progress.textContent = "";
}

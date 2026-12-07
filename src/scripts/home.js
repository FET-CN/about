import { gsap, ScrollTrigger, reduceMotion, splitUnits, riseIn, fadeUp, drawLines, lightUpOnScroll, cursorPreview, EASE_OUT } from "./motion.js";
import { postListMotion } from "./posts.js";

/**
 * The featured scene, in timeline units of 1% of the screen height scrolled. Every stretch has something
 * moving (the camera never stops; captions change while it moves), so no part of the pin is "dead" scroll.
 */
const SCENE = {
  /** Banner grows from a small window to full bleed. */
  grow: 90,
  /** Banner gives way to the workspace tour. */
  handoff: 36,
  /**
   * Every caption gets the same rhythm: a move (frame, camera and text change together), then a dwell
   * long enough to read it while the camera keeps drifting.
   */
  move: 18,
  dwell: 34,
  /** The camera flies through the last stop into the second screenshot. */
  detailsIn: 24,
  /** Words run across at about twice scroll speed. */
  band: 180,
  /** Latest release, then let go. */
  end: 46,
  settle: 44,
  release: 36,
};
const PAD = { overview: 0.94, stop: 0.9, drift: 0.96, through: 1.7 };

function heroIntro(hero) {
  if (reduceMotion) return null;
  // Built paused while the curtain still covers the page, played as it lifts.
  const timeline = gsap.timeline({ paused: true, defaults: { ease: EASE_OUT } });
  timeline.fromTo(hero.querySelectorAll("[data-hero-title] .mask > span"), { yPercent: 110 }, { yPercent: 0, duration: 1.3, stagger: 0.12 });
  return timeline;
}

function heroScrollOut(hero) {
  if (reduceMotion) return;
  const scroll = { trigger: hero, start: "top top", end: "bottom top", scrub: 1 };
  gsap.to(hero.querySelectorAll(".light"), { yPercent: 30, autoAlpha: 0, ease: "none", scrollTrigger: scroll });
  gsap.to(hero.querySelectorAll("[data-hero-title]"), { y: () => -window.innerHeight * 0.18, autoAlpha: 0.2, ease: "none", scrollTrigger: scroll });
}

/**
 * The pinned featured scene. Motion is continuous across both pin edges: the scene does not stop dead when
 * the pin catches it, it eases to rest, and it eases back up to scroll speed before release.
 * (power1 over distance d starts or ends at speed 2h/d, so a travel of half the distance matches scroll speed.)
 */
function featuredScene(media) {
  const section = document.querySelector("[data-featured]");
  if (!section) return;
  const stage = section.querySelector("[data-featured-stage]");
  const inner = section.querySelector("[data-featured-inner]");
  const shot = section.querySelector("[data-featured-media]");
  const title = section.querySelector("[data-featured-title]");
  const captions = [...section.querySelectorAll("[data-featured-caption]")];
  const story = section.querySelector("[data-story]");
  const vh = (percent) => (window.innerHeight * percent) / 100;

  media.add("(min-width: 721px) and (prefers-reduced-motion: no-preference)", () => {
    const S = SCENE;
    // On the way in, the title drifts in sideways at the pace it keeps during the pin.
    gsap.fromTo(title, { x: () => window.innerWidth * 0.08 }, { x: 0, ease: "none", scrollTrigger: { trigger: section, start: "top bottom", end: "top top", scrub: true, invalidateOnRefresh: true } });

    const scene = gsap.timeline({ defaults: { ease: "none" } });
    scene
      .fromTo(inner, { y: () => vh(S.settle / 2) }, { y: 0, duration: S.settle, ease: "power1.out", immediateRender: true }, 0)
      .fromTo(shot, { scale: 0.42 }, { scale: 1, duration: S.grow, immediateRender: true }, 0)
      .fromTo(shot.querySelector("img"), { scale: 1.15 }, { scale: 1, duration: S.grow, immediateRender: true }, 0)
      .fromTo(title, { xPercent: 0 }, { xPercent: -14, duration: S.grow + S.handoff, immediateRender: true }, 0)
      .fromTo(captions, { autoAlpha: 0, y: 28 }, { autoAlpha: 1, y: 0, duration: 22, stagger: 6, ease: "power2.out", immediateRender: true }, S.grow * 0.45);
    let t = S.grow;
    if (story) t = storyTimeline(scene, story, t, [shot, title, ...captions]);

    // Release: speeds back up to scroll speed so the hand-off to normal scrolling has no jolt.
    scene.to(inner, { y: () => -vh(S.release / 2), duration: S.release, ease: "power1.in" }, t);
    const total = t + S.release;
    ScrollTrigger.create({ trigger: section, start: "top top", end: () => `+=${vh(total)}`, scrub: true, pin: stage, anticipatePin: 1, invalidateOnRefresh: true, animation: scene });
  });
  media.add("(max-width: 720px), (prefers-reduced-motion: reduce)", () => fadeUp([shot, ...captions, ...section.querySelectorAll(".flat-step, .flat-shot, .flat-words")]));
}

/** Adds the story (tour, details, words, latest release) to the scene from time t; returns the end time. */
function storyTimeline(scene, story, t, banner) {
  const S = SCENE;
  const config = JSON.parse(story.dataset.story);
  const view = story.querySelector("[data-story-view]");
  const tour = story.querySelector('[data-story-canvas="tour"]');
  const details = story.querySelector('[data-story-canvas="details"]');
  const dim = story.querySelector("[data-story-dim]");
  const select = story.querySelector("[data-story-select]");
  const cards = [...story.querySelectorAll("[data-story-card]")];
  const lines = [...story.querySelectorAll("[data-story-caption]")];
  const band = story.querySelector("[data-story-band]");
  const track = story.querySelector("[data-band-track]");
  const words = [...track.children];
  const end = story.querySelector("[data-story-end]");
  const vh = (percent) => (window.innerHeight * percent) / 100;

  // Camera: frames rect ([x, y, w, h] as fractions of the image) in the view; canvas is view-wide.
  const camera = (ratio, rect, pad) => () => {
    const w = view.clientWidth;
    const h = view.clientHeight;
    const scale = Math.min(w / (rect[2] * w), h / ((rect[3] * w) / ratio)) * pad;
    return { scale, x: w / 2 - (rect[0] + rect[2] / 2) * w * scale, y: h / 2 - (rect[1] + rect[3] / 2) * (w / ratio) * scale };
  };
  // Where rect sits on screen under a camera (for the selection frame).
  const boxOf = (ratio, rect, cam) => () => {
    const w = view.clientWidth;
    const c = cam();
    return { x: c.x + rect[0] * w * c.scale, y: c.y + rect[1] * (w / ratio) * c.scale, width: rect[2] * w * c.scale, height: rect[3] * (w / ratio) * c.scale };
  };
  // Scrubbed timelines revert reliably when each element's first tween is a fromTo (renders its start
  // state at once) and every later tween is a .to that starts wherever the previous one ended.
  const cameraVars = (to) => ({ x: () => to().x, y: () => to().y, scale: () => to().scale });
  const moveCamera = (canvas, from, to, at, duration, ease = "power2.inOut") =>
    from ? scene.fromTo(canvas, cameraVars(from), { ...cameraVars(to), duration, ease }, at) : scene.to(canvas, { ...cameraVars(to), duration, ease }, at);
  const boxVars = (to) => ({ x: () => to().x, y: () => to().y, width: () => to().width, height: () => to().height });
  const moveFrame = (from, to, at, duration, ease = "power2.inOut") =>
    from ? scene.fromTo(select, boxVars(from), { ...boxVars(to), duration, ease }, at) : scene.to(select, { ...boxVars(to), duration, ease }, at);
  const captionIn = (index, at) => lines[index] && scene.fromTo(lines[index], { autoAlpha: 0, yPercent: 30 }, { autoAlpha: 1, yPercent: 0, duration: 14, ease: "power2.out" }, at);
  const captionOut = (index, at) => lines[index] && scene.to(lines[index], { autoAlpha: 0, yPercent: -30, duration: 10, ease: "power2.in" }, at);

  const { tourRatio, stops, detailsRatio } = config;
  const overview = camera(tourRatio, stops[0], PAD.overview);

  // Hand-off: the banner sinks back, the tour's window opens over it with the first stop framed.
  const from0 = camera(tourRatio, stops[0], 0.8);
  scene
    .to(banner, { autoAlpha: 0, scale: 0.94, duration: 26, ease: "power1.in" }, t)
    .set(view, { visibility: "visible" }, t + 6)
    .fromTo(view, { clipPath: "inset(100% 0% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 28, ease: "power2.out" }, t + 6)
    .fromTo(select, { opacity: 0 }, { opacity: 1, duration: 10 }, t + 18);
  moveCamera(tour, from0, overview, t + 6, S.handoff - 6, "power2.out");
  moveFrame(boxOf(tourRatio, stops[0], from0), boxOf(tourRatio, stops[0], overview), t + 6, S.handoff - 6, "power2.out");
  captionIn(0, t + 18);
  t += S.handoff;

  // One beat: frame, camera and caption move together, then a dwell while the camera drifts closer.
  let current = { rect: stops[0], pad: PAD.overview };
  const dwell = (rect, pad) => {
    const drifted = camera(tourRatio, rect, pad * (PAD.drift / PAD.stop));
    moveCamera(tour, null, drifted, t, S.dwell, "none");
    moveFrame(null, boxOf(tourRatio, rect, drifted), t, S.dwell, "none");
    t += S.dwell;
    current = { rect, pad: pad * (PAD.drift / PAD.stop) };
  };
  dwell(stops[0], PAD.overview);
  for (let i = 1; i < stops.length; i++) {
    const close = camera(tourRatio, stops[i], PAD.stop);
    moveCamera(tour, null, close, t, S.move, "power1.inOut");
    moveFrame(null, boxOf(tourRatio, stops[i], close), t, S.move, "power1.inOut");
    captionOut(i - 1, t);
    captionIn(i, t + S.move * 0.45);
    t += S.move;
    dwell(stops[i], PAD.stop);
  }

  // Fly through the last stop into the second screenshot; the frame comes along and lands on each card.
  const whole = [0, 0, 1, 1];
  moveCamera(tour, null, camera(tourRatio, current.rect, PAD.through), t, S.detailsIn, "power2.in");
  scene
    .to(tour, { autoAlpha: 0, duration: S.detailsIn * 0.5, ease: "power1.in" }, t + S.detailsIn * 0.4)
    .to(select, { opacity: 0, duration: S.detailsIn * 0.4 }, t)
    .set(details, { visibility: "visible" }, t + S.detailsIn * 0.4)
    .fromTo(details, { autoAlpha: 0 }, { autoAlpha: 1, duration: S.detailsIn * 0.6 }, t + S.detailsIn * 0.4);
  moveCamera(details, camera(detailsRatio, whole, 0.8), camera(detailsRatio, whole, 0.95), t + S.detailsIn * 0.4, S.detailsIn * 0.6, "power2.out");
  t += S.detailsIn;

  const cardBox = (card) => () => ({ x: card.offsetLeft, y: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight });
  const detailsSpan = cards.length * (S.move + S.dwell);
  moveCamera(details, null, camera(detailsRatio, whole, 1.06), t, detailsSpan, "none");
  cards.forEach((card, index) => {
    const depth = Number(card.dataset.depth) || 1;
    const at = t + index * (S.move + S.dwell);
    scene
      .set(card, { visibility: "visible" }, at)
      .fromTo(card, { y: () => vh(22) * depth, autoAlpha: 0, scale: 0.94 }, { y: 0, autoAlpha: 1, scale: 1, duration: S.move, ease: "power1.out" }, at)
      .to(dim, { opacity: 0.55 + index * 0.15, duration: S.move }, at);
    // The frame follows the card in: it is already moving to where the card will settle.
    if (index === 0) {
      scene.to(select, { opacity: 1, duration: S.move * 0.5 }, at);
      scene.set(select, { x: () => cardBox(card)().x, y: () => cardBox(card)().y + vh(22) * depth, width: () => cardBox(card)().width, height: () => cardBox(card)().height }, at);
    }
    moveFrame(null, cardBox(card), at, S.move, "power1.out");
    captionOut(index === 0 ? stops.length - 1 : stops.length + index - 1, at);
    captionIn(stops.length + index, at + S.move * 0.45);
  });
  t += detailsSpan;

  // Words run across; each lights up as it passes the middle of the screen.
  captionOut(stops.length + cards.length - 1, t);
  scene
    .to(select, { opacity: 0, duration: 12 }, t)
    .to(view, { autoAlpha: 0, scale: 0.96, duration: 20, ease: "power2.in" }, t)
    .set(band, { visibility: "visible" }, t + 6)
    .fromTo(band.querySelector(".band-title"), { autoAlpha: 0, y: 20 }, { autoAlpha: 1, y: 0, duration: 14, ease: "power2.out" }, t + 10)
    .fromTo(
      track,
      { x: 0 },
      {
        x: () => -(track.scrollWidth - window.innerWidth * 0.5),
        duration: S.band,
        onUpdate: () => {
          const middle = window.innerWidth / 2;
          words.forEach((word) => word.classList.toggle("on", word.getBoundingClientRect().left < middle));
        },
      },
      t + 6,
    );
  t += S.band;

  // Latest release closes the scene.
  scene
    .to(band, { autoAlpha: 0, duration: 16, ease: "power1.in" }, t - 10)
    .set(end, { visibility: "visible" }, t)
    .fromTo(end.querySelector(".end-name"), { autoAlpha: 0, y: 24 }, { autoAlpha: 1, y: 0, duration: 16, ease: "power2.out" }, t)
    .fromTo(end.querySelector(".end-version"), { autoAlpha: 0, yPercent: 30 }, { autoAlpha: 1, yPercent: 0, duration: 22, ease: "power2.out" }, t + 4)
    .fromTo(end.querySelector(".end-links"), { autoAlpha: 0, y: 20 }, { autoAlpha: 1, y: 0, duration: 16, ease: "power2.out" }, t + 14)
    .to(end.querySelector(".end-version"), { scale: 1.04, duration: S.end, ease: "none" }, t + 4);
  return t + S.end;
}

function worksMotion() {
  drawLines("[data-work-row]");
  if (!reduceMotion) {
    gsap.utils.toArray("[data-work-row]").forEach((row) => {
      gsap.fromTo(row.querySelectorAll(".name, .summary, .meta, .index, .arrow-btn"), { y: 30, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 1.1, ease: EASE_OUT, stagger: 0.05, scrollTrigger: { trigger: row, start: "top 90%", once: true } });
    });
  }
  cursorPreview(document.querySelector(".work-list"), document.querySelector("[data-preview-box]"));
}

function peopleMotion(media) {
  document.querySelectorAll(".person .name").forEach((name) => splitUnits(name));
  if (reduceMotion) return;
  media.add("(min-width: 721px)", () => {
    gsap.utils.toArray("[data-person]").forEach((person) => {
      gsap.to(person, { y: () => window.innerHeight * Number(person.dataset.speed) * -2, ease: "none", scrollTrigger: { trigger: person, start: "top bottom", end: "bottom top", scrub: 1.2, invalidateOnRefresh: true } });
      gsap.fromTo(person.querySelector("[data-portrait]"), { yPercent: -12 }, { yPercent: 0, ease: "none", scrollTrigger: { trigger: person, start: "top bottom", end: "bottom top", scrub: true } });
    });
  });
  // Portraits are on screen from the start (no empty frames); names rise in as each card arrives.
  gsap.utils.toArray("[data-person]").forEach((person) => {
    riseIn(person.querySelectorAll(".cap .mask > span"), { trigger: person, delay: 0.15, start: "top 92%" });
  });
}

function splitHeads() {
  document.querySelectorAll("[data-split-head]").forEach((head) => riseIn(splitUnits(head), { trigger: head, stagger: 0.05 }));
}

function marquee() {
  if (reduceMotion) return;
  gsap.fromTo("[data-marquee]", { xPercent: 0 }, { xPercent: -35, ease: "none", scrollTrigger: { trigger: ".outro", start: "top bottom", end: "bottom top", scrub: 1 } });
}

export function init({ onEnter, media }) {
  const hero = document.querySelector("[data-hero]");
  const intro = hero && heroIntro(hero);
  splitHeads();
  lightUpOnScroll(document.querySelector("[data-manifesto]"));
  featuredScene(media);
  worksMotion();
  postListMotion("home");
  peopleMotion(media);
  marquee();
  if (hero) heroScrollOut(hero);
  onEnter(() => intro?.play());
}

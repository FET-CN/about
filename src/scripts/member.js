import { gsap, reduceMotion, on, splitUnits, fadeUp, lightUpOnScroll, EASE_OUT } from "./motion.js";
import { postListMotion } from "./posts.js";

/** Sizes the name to fill the content width, capped so short names stay under ~46% of the screen height. */
function fitName() {
  const name = document.querySelector("[data-name]");
  const row = document.querySelector(".m-hero .row");
  if (!name || !row) return;
  const fit = () => {
    name.style.fontSize = "100px";
    const byWidth = (row.getBoundingClientRect().width / name.scrollWidth) * 100;
    const byHeight = (window.innerHeight * 0.46) / 0.8;
    name.style.fontSize = `${Math.min(byWidth, byHeight)}px`;
  };
  fit();
  document.fonts?.ready.then(fit);
  on(window, "resize", fit);
}

/** Uses the avatar's most saturated colour as the member's tint (falls back to FlowEcho blue). */
function tintFromAvatar() {
  const image = document.getElementById("avatar");
  const target = document.querySelector(".member");
  if (!image || !target) return;
  const apply = () => {
    try {
      const canvas = document.createElement("canvas");
      const size = (canvas.width = canvas.height = 24);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0, size, size);
      const { data } = context.getImageData(0, 0, size, size);
      let best = null;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        const score = (Math.max(r, g, b) - Math.min(r, g, b)) * (Math.max(r, g, b) > 60 ? 1 : 0);
        if (!best || score > best.score) best = { r, g, b, score };
      }
      if (best && best.score >= 50) target.style.setProperty("--tint", `rgb(${best.r} ${best.g} ${best.b})`);
    } catch {
      // Canvas tainted without CORS: keep the default.
    }
  };
  image.complete ? apply() : image.addEventListener("load", apply, { once: true });
}

function motion(media) {
  if (reduceMotion) return null;
  // Paused until the curtain lifts.
  const intro = gsap
    .timeline({ paused: true, defaults: { ease: EASE_OUT } })
    .fromTo(splitUnits(document.querySelector("[data-name]")), { yPercent: 110 }, { yPercent: 0, duration: 1.3, stagger: 0.06 })
    .fromTo(".m-hero .row", { autoAlpha: 0 }, { autoAlpha: 1, duration: 1 }, 0.5);
  gsap.to("[data-name]", { yPercent: -25, scale: 0.94, ease: "none", scrollTrigger: { trigger: ".m-hero", start: "top top", end: "bottom top", scrub: 1 } });

  gsap.utils.toArray("[data-card]").forEach((card, index) => {
    gsap.fromTo(card, { y: 60, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 1.1, ease: EASE_OUT, scrollTrigger: { trigger: card, start: "top 92%", once: true } });
    gsap.to(card, { yPercent: index % 2 ? -18 : -6, ease: "none", scrollTrigger: { trigger: card, start: "top bottom", end: "bottom top", scrub: 1 } });
  });

  gsap.fromTo("[data-portrait] img", { clipPath: "inset(100% 0% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 1.4, ease: "power4.inOut", scrollTrigger: { trigger: "[data-portrait]", start: "top 85%", once: true } });
  gsap.fromTo("[data-portrait] .frame", { autoAlpha: 0, scale: 1.06 }, { autoAlpha: 1, scale: 1, duration: 0.8, ease: "power3.out", delay: 0.9, scrollTrigger: { trigger: "[data-portrait]", start: "top 85%", once: true } });
  fadeUp("[data-reveal], .m-releases .head, .m-posts .head");

  document.querySelectorAll("[data-count]").forEach((figure) => {
    const target = Number(figure.dataset.count);
    const counter = { value: 0 };
    gsap.to(counter, { value: target, duration: 1.6, ease: "power3.out", scrollTrigger: { trigger: figure, start: "top 90%", once: true }, onUpdate: () => (figure.textContent = String(Math.round(counter.value))) });
  });

  // Releases run sideways while the section holds, when there are more than fit on screen.
  media.add("(min-width: 721px)", () => {
    const track = document.querySelector("[data-track]");
    if (!track || track.scrollWidth <= window.innerWidth) return;
    gsap.to(track, {
      x: () => -(track.scrollWidth - window.innerWidth),
      ease: "none",
      scrollTrigger: { trigger: "[data-releases]", start: "top top", end: () => `+=${track.scrollWidth - window.innerWidth}`, scrub: 1, pin: true, invalidateOnRefresh: true },
    });
  });
  return intro;
}

export function init({ onEnter, media }) {
  tintFromAvatar();
  fitName();
  lightUpOnScroll(document.querySelector("[data-statement]"));
  postListMotion("member");
  const intro = motion(media);
  onEnter(() => intro?.play());
}

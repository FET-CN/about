import { gsap, reduceMotion, drawLines, cursorPreview, EASE_OUT } from "./motion.js";

export function postListMotion(id) {
  const list = document.querySelector(`[data-post-list="${id}"]`);
  if (!list) return;
  drawLines(list.querySelectorAll("[data-post-row]"));
  if (!reduceMotion) {
    list.querySelectorAll("[data-post-row]").forEach((row) => {
      gsap.fromTo(row.querySelectorAll(".date, .title, .author, .arrow-btn"), { y: 24, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 1, ease: EASE_OUT, stagger: 0.05, scrollTrigger: { trigger: row, start: "top 92%", once: true } });
    });
  }
  cursorPreview(list, document.querySelector(`[data-post-preview="${id}"]`));
}

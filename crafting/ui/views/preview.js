// Live preview: the real dev site in a same-origin iframe, used as the editor's canvas.
// - Hovering anything that came from the open document draws the site's selection frame with a label;
//   clicking it jumps to that field or block in the editor.
// - Navigating the site opens the matching document (a post page opens that post, a member page that member).
// - Content edits reach it through Astro's own reload; the scroll position is kept across reloads.
import { h, icon } from "../lib/dom.js";

const OVERLAY_CSS = `
.crafting-hover { position: fixed; z-index: 2147483000; pointer-events: none; border: 1px solid #4d86ff; transition: all 120ms cubic-bezier(.16,1,.3,1); }
.crafting-hover i { position: absolute; width: 5px; height: 5px; background: #4d86ff; }
.crafting-hover i:nth-child(1) { left: -3px; top: -3px; } .crafting-hover i:nth-child(2) { right: -3px; top: -3px; }
.crafting-hover i:nth-child(3) { left: -3px; bottom: -3px; } .crafting-hover i:nth-child(4) { right: -3px; bottom: -3px; }
.crafting-hover span { position: absolute; left: -1px; bottom: 100%; margin-bottom: 4px; padding: 2px 6px; background: #4d86ff; color: #fff; font: 500 11px/1.4 "Spline Sans Mono", ui-monospace, monospace; white-space: nowrap; }
.crafting-flash { animation: crafting-flash 1.2s ease-out; }
@keyframes crafting-flash { from { outline: 2px solid #4d86ff; outline-offset: 4px; } to { outline: 2px solid transparent; outline-offset: 10px; } }
[data-crafting], [data-crafting-line] { cursor: text; }
`;

/** Which document a site path belongs to. */
export function documentForPath(pathname) {
  const post = pathname.match(/^\/blog\/([a-z0-9-]+)\/?$/);
  if (post) return `#/posts/${post[1]}`;
  const member = pathname.match(/^\/~([^/]+)\/?$/);
  if (member) return { memberSlug: decodeURIComponent(member[1]) };
  return null;
}

export function previewPane({ onPick, onNavigate }) {
  const frame = h("iframe", { class: "preview-frame", title: "站点预览" });
  const url = h("span", { class: "preview-url mono" });
  const element = h(
    "aside",
    { class: "pane preview-pane", "aria-label": "预览" },
    h(
      "div",
      { class: "pane-head preview-head" },
      h("span", { class: "dot live", title: "实时预览" }),
      url,
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "icon-btn", title: "刷新预览", "aria-label": "刷新预览", onclick: () => reload() }, icon("undo", 14)),
      h("button", { type: "button", class: "icon-btn", title: "在新标签页打开", "aria-label": "在新标签页打开", onclick: () => window.open(currentPath, "_blank") }, icon("external", 14)),
    ),
    h("div", { class: "preview-body" }, frame),
  );

  let currentPath = "";
  let userScrollUntil = 0;
  let onScrollLine = null;
  /** Block elements from the Markdown, in document order. */
  const sourceBlocks = () => [...(doc()?.querySelectorAll("[data-prose] [data-crafting-line], [data-prose][data-crafting-line]") ?? [])];
  /** The first source block whose bottom is below the top of the viewport, and how far into it we are. */
  const topBlock = () => {
    const offset = 90;
    const blocks = sourceBlocks();
    const first = blocks[0]?.getBoundingClientRect();
    if (first && first.top > offset) return { head: Math.min(1, win().scrollY / Math.max(1, first.top + win().scrollY - offset)) };
    for (const element of blocks) {
      const rect = element.getBoundingClientRect();
      if (rect.bottom > offset) return { line: Number(element.dataset.craftingLine), ratio: Math.min(1, Math.max(0, (offset - rect.top) / Math.max(1, rect.height))) };
    }
    return null;
  };
  /** Best element for a body line: among blocks starting at or before it, the last one; prefer a text match. */
  const elementFor = (line, text, { outer = false } = {}) => {
    const candidates = sourceBlocks().filter((element) => Number(element.dataset.craftingLine) <= line);
    if (!candidates.length) return null;
    const startLine = Number(candidates[candidates.length - 1].dataset.craftingLine);
    const sameLine = candidates.filter((element) => Number(element.dataset.craftingLine) === startLine);
    const probe = (text ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
    const byText = probe ? sameLine.find((element) => element.textContent.replace(/\s+/g, " ").includes(probe)) : null;
    // Innermost element on that line (e.g. the <p> inside the <li>), unless the text points elsewhere.
    return outer ? sameLine[0] : byText ?? sameLine[sameLine.length - 1];
  };
  let labels = {};
  let scrollMemory = new Map();

  const win = () => frame.contentWindow;
  const doc = () => frame.contentDocument;

  const install = () => {
    const d = doc();
    if (!d || d.querySelector("#crafting-overlay-style")) return;
    d.head.append(Object.assign(d.createElement("style"), { id: "crafting-overlay-style", textContent: OVERLAY_CSS }));
    const hover = d.createElement("div");
    hover.className = "crafting-hover";
    hover.hidden = true;
    hover.innerHTML = "<i></i><i></i><i></i><i></i><span></span>";
    d.body.append(hover);
    let target = null;
    const targetOf = (node) => node?.closest?.("[data-crafting], [data-crafting-line]");
    const paint = () => {
      if (!target || !target.isConnected) return (hover.hidden = true);
      const rect = target.getBoundingClientRect();
      Object.assign(hover.style, { left: `${rect.left - 6}px`, top: `${rect.top - 6}px`, width: `${rect.width + 12}px`, height: `${rect.height + 12}px` });
      const key = target.dataset.crafting ?? "body";
      hover.querySelector("span").textContent = target.dataset.craftingLine ? `正文 · 第 ${target.dataset.craftingLine} 行` : labels[key] ?? key;
      hover.hidden = false;
    };
    d.addEventListener("mouseover", (event) => {
      target = targetOf(event.target);
      paint();
    });
    d.addEventListener("mouseleave", () => ((target = null), paint()));
    win().addEventListener("scroll", paint, { passive: true });
    d.addEventListener(
      "click",
      (event) => {
        const picked = targetOf(event.target);
        if (!picked || event.altKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        // The text of the innermost block clicked (a cell, a list item's paragraph) finds the exact spot in the editor.
        const textBlock = event.target.closest?.("p, li, td, th, h1, h2, h3, h4, h5, h6, figcaption, dt, dd, summary, pre") ?? picked;
        const text = (picked.contains(textBlock) ? textBlock : picked).textContent.replace(/\s+/g, " ").replace(/↩\s*$/, "").trim().slice(0, 80);
        onPick?.({ field: picked.dataset.crafting ?? null, line: picked.dataset.craftingLine ? Number(picked.dataset.craftingLine) : null, text });
      },
      true,
    );
    // In-site navigation (Astro's ClientRouter swaps pages without a load event).
    d.addEventListener("astro:page-load", () => {
      hover.isConnected || d.body.append(hover);
      reportPath();
    });
    win().addEventListener("pagehide", () => scrollMemory.set(currentPath, win().scrollY));
    // Scroll sync: report what's at the top of the page when the reader (not the editor) scrolls it.
    const markScrolling = () => (userScrollUntil = Date.now() + 400);
    win().addEventListener("wheel", markScrolling, { passive: true });
    win().addEventListener("touchmove", markScrolling, { passive: true });
    win().addEventListener("keydown", markScrolling);
    win().addEventListener(
      "scroll",
      () => {
        if (Date.now() > userScrollUntil || !onScrollLine) return;
        const top = topBlock();
        if (top) onScrollLine(top);
      },
      { passive: true },
    );
  };

  const reportPath = () => {
    const path = win()?.location.pathname ?? "";
    url.textContent = path;
    if (path && path !== currentPath) {
      currentPath = path;
      onNavigate?.(path);
    }
  };

  frame.addEventListener("load", () => {
    try {
      install();
      const remembered = scrollMemory.get(win().location.pathname);
      if (remembered) win().scrollTo(0, remembered);
      reportPath();
    } catch {
      // Cross-origin page (shouldn't happen): leave it be.
    }
  });

  const reload = () => {
    try {
      scrollMemory.set(currentPath, win().scrollY);
      win().location.reload();
    } catch {
      frame.src = currentPath;
    }
  };

  return {
    element,
    /** Shows a site path; `fieldLabels` names data-crafting keys for the hover label. */
    show(path, fieldLabels = {}) {
      labels = fieldLabels;
      if (path === currentPath && frame.src) return;
      currentPath = path;
      url.textContent = path;
      frame.src = path;
    },
    reload,
    /** Calls back with { line, ratio } when the reader scrolls the preview. */
    onScroll(callback) {
      onScrollLine = callback;
    },
    /** Puts the block for a body line at the top of the preview (scroll sync), `ratio` of the way into it. */
    syncTo({ line, ratio = 0, head }) {
      if (Date.now() < userScrollUntil || !win()) return;
      if (head != null) {
        const first = sourceBlocks()[0];
        const firstTop = first ? first.getBoundingClientRect().top + win().scrollY - 90 : 0;
        win().scrollTo({ top: head * firstTop, behavior: "instant" });
        return;
      }
      const element = elementFor(line, null, { outer: true });
      if (!element || !win()) return;
      const rect = element.getBoundingClientRect();
      win().scrollTo({ top: rect.top + win().scrollY - 90 + rect.height * ratio, behavior: "instant" });
    },
    /** Scrolls the preview to the element rendered from a body line (or a field) and flashes it. */
    reveal({ line, field, text }) {
      const d = doc();
      if (!d) return;
      let node = null;
      if (field) node = d.querySelector(`[data-crafting="${CSS.escape(field)}"]`);
      if (!node && line != null) node = elementFor(line, text);
      if (!node) return;
      const top = node.getBoundingClientRect().top + win().scrollY - win().innerHeight * 0.3;
      win().scrollTo({ top, behavior: "smooth" });
      node.classList.remove("crafting-flash");
      void node.offsetWidth;
      node.classList.add("crafting-flash");
    },
  };
}

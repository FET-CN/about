// Hover / focus preview cards for links marked data-preview by the Markdown pipeline.
// Data comes from <script type="application/json" id="link-previews"> on the page.
import { on } from "./motion.js";
const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 160;
const GAP = 10;
const STATE_LABELS = { open: "进行中", closed: "已关闭", merged: "已合并" };

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dotDate = (iso) => (iso ? String(iso).slice(0, 10).replaceAll("-", ".") : "");

function facts(p) {
  const items = [];
  if (p.kind === "github") {
    if (p.type === "repo") {
      if (p.stats?.language) items.push(p.stats.language);
      items.push(`${p.stats?.stars ?? 0} ${p.stats?.stars === 1 ? "star" : "stars"}`);
    }
    if (p.type === "pull" || p.type === "issue") items.push(`${p.repo}#${p.number}`, p.author ? `@${p.author}` : "");
    if (p.type === "release") items.push(p.repo, dotDate(p.createdAt));
    if (p.type === "user") items.push(`@${p.handle}`, `${p.stats?.repos ?? 0} 个仓库`);
  }
  if (p.kind === "x") items.push(p.handle ? `@${p.handle}` : "", p.date ?? "");
  return items.filter(Boolean);
}

function cardHtml(p) {
  const state = p.state ? `<span class="onebox-state state-${esc(p.state)}">${esc(STATE_LABELS[p.state] ?? p.state)}</span>` : "";
  const favicon = p.kind === "page" && p.favicon ? `<img class="onebox-favicon" src="${esc(p.favicon)}" alt="" width="16" height="16" onerror="this.remove()">` : "";
  const cover = p.kind === "page" && p.image ? `<img class="preview-cover" src="${esc(p.image)}" alt="">` : "";
  const list = facts(p);
  return `
    <span class="frame" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    ${cover}
    <span class="onebox-body">
      <span class="onebox-site">${favicon}${esc(p.site)}${state}</span>
      ${p.title ? `<span class="onebox-title">${esc(p.title)}</span>` : ""}
      ${p.description ? `<span class="onebox-desc">${esc(p.description)}</span>` : ""}
      ${list.length ? `<span class="onebox-facts">${list.map((item) => `<span>${esc(item)}</span>`).join("")}</span>` : ""}
    </span>`;
}

/** Footnote references preview the note itself (text only, without the back link). */
function footnotePreview(link) {
  const note = document.getElementById(decodeURIComponent(link.getAttribute("href").slice(1)));
  if (!note) return null;
  const clone = note.cloneNode(true);
  clone.querySelectorAll("[data-footnote-backref]").forEach((back) => back.remove());
  return { kind: "footnote", site: `脚注 ${link.textContent.trim()}`, title: "", description: clone.textContent.trim() };
}

export function initLinkPreviews() {
  const dataNode = document.getElementById("link-previews");
  const previews = JSON.parse(dataNode?.textContent || "{}");
  const links = document.querySelectorAll(".prose a[data-preview], .prose a[data-footnote-ref]");
  if (!links.length) return;

  const card = document.createElement("div");
  card.className = "link-preview";
  card.setAttribute("role", "tooltip");
  card.id = "link-preview-card";
  card.hidden = true;
  document.body.append(card);

  let openTimer;
  let closeTimer;
  let current = null;

  const place = (link) => {
    const rect = link.getClientRects()[0] ?? link.getBoundingClientRect();
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
    const below = rect.bottom + GAP;
    const top = below + height > window.innerHeight - 12 ? rect.top - GAP - height : below;
    card.style.left = `${left}px`;
    card.style.top = `${Math.max(12, top)}px`;
  };

  const show = (link) => {
    const data = link.hasAttribute("data-footnote-ref") ? footnotePreview(link) : previews[link.dataset.preview];
    if (!data) return;
    current = link;
    card.innerHTML = cardHtml(data);
    card.dataset.kind = data.kind;
    card.hidden = false;
    link.setAttribute("aria-describedby", card.id);
    place(link);
    requestAnimationFrame(() => card.classList.add("on"));
    card.querySelectorAll("img").forEach((image) => image.addEventListener("load", () => current === link && place(link), { once: true }));
  };

  const hide = () => {
    current?.removeAttribute("aria-describedby");
    current = null;
    card.classList.remove("on");
    card.hidden = true;
  };

  const scheduleOpen = (link) => {
    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    if (current === link) return;
    openTimer = setTimeout(() => show(link), OPEN_DELAY_MS);
  };
  const scheduleClose = () => {
    clearTimeout(openTimer);
    closeTimer = setTimeout(hide, CLOSE_DELAY_MS);
  };

  const canHover = window.matchMedia("(hover: hover)").matches;
  links.forEach((link) => {
    if (canHover) {
      link.addEventListener("pointerenter", () => scheduleOpen(link));
      link.addEventListener("pointerleave", scheduleClose);
    }
    link.addEventListener("focus", () => show(link));
    link.addEventListener("blur", scheduleClose);
  });
  // Moving onto the card keeps it open, so its text can be read and selected.
  card.addEventListener("pointerenter", () => clearTimeout(closeTimer));
  card.addEventListener("pointerleave", scheduleClose);
  on(document, "keydown", (event) => event.key === "Escape" && hide());
  on(window, "scroll", () => current && hide(), { passive: true });
}

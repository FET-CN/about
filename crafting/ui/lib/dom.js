// DOM helpers shared by every view: an element builder, line icons, relative time, toasts.

/** Set as DOM properties rather than attributes. */
const PROPERTIES = new Set(["value", "checked", "disabled", "hidden", "selected", "textContent", "innerHTML", "indeterminate"]);

/** h("div", { class: "x", onclick }, child, "text", [more]) */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") element.className = value;
    else if (key === "style" && typeof value === "object") Object.assign(element.style, value);
    else if (key === "dataset") Object.assign(element.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (PROPERTIES.has(key)) element[key] = value;
    else element.setAttribute(key, value === true ? "" : value);
  }
  append(element, children);
  return element;
}

// Native append/replaceChildren turn null into the text "null"; conditional children (cond ? node : null)
// are used everywhere here, so both skip null, undefined and false.
for (const method of ["append", "replaceChildren", "prepend"]) {
  const native = Element.prototype[method];
  Element.prototype[method] = function (...nodes) {
    return native.apply(this, nodes.filter((node) => node != null && node !== false));
  };
}

export function append(element, children) {
  for (const child of [children].flat(Infinity)) {
    if (child == null || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

/* ---------------- Icons ---------------- */
// 24px line icons (Lucide-style geometry), stroked with currentColor.
const PATHS = {
  post: ["M14 3v5h5", "M19 8v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h8l5 5Z", "M9 13h6", "M9 17h4"],
  member: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", "M4 21a8 8 0 0 1 16 0"],
  project: ["M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z", "M4 10h16", "M10 4v16"],
  search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z", "m20 20-3.5-3.5"],
  plus: ["M12 5v14", "M5 12h14"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  chevron: ["m9 6 6 6-6 6"],
  chevronDown: ["m6 9 6 6 6-6"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  check: ["M5 12.5 10 17 19 7.5"],
  up: ["M12 19V5", "m6 11 6-6 6 6"],
  down: ["M12 5v14", "m6 13 6 6 6-6"],
  grip: ["M9 6h.01", "M9 12h.01", "M9 18h.01", "M15 6h.01", "M15 12h.01", "M15 18h.01"],
  eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
  history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l3 2"],
  diff: ["M12 3v12", "M6 9h12", "M6 20h12"],
  alert: ["M12 9v4", "M12 17h.01", "M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"],
  publish: ["M12 15V3", "m7 8 5-5 5 5", "M5 21h14"],
  trash: ["M4 7h16", "M10 11v6", "M14 11v6", "M6 7l1 13h10l1-13", "M9 7V4h6v3"],
  external: ["M14 4h6v6", "M20 4 10 14", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"],
  image: ["M4 5h16v14H4Z", "m4 16 5-5 4 4 3-3 4 4", "M15 9h.01"],
  heading: ["M6 4v16", "M18 4v16", "M6 12h12"],
  text: ["M5 6h14", "M12 6v13"],
  list: ["M9 6h11", "M9 12h11", "M9 18h11", "M4 6h.01", "M4 12h.01", "M4 18h.01"],
  ordered: ["M10 6h10", "M10 12h10", "M10 18h10", "M4 4h1v4", "M4 10h2l-2 3h2", "M4 16h2v4H4"],
  task: ["M4 5h5v5H4Z", "m4 16 2 2 3-4", "M13 7h7", "M13 16h7"],
  quote: ["M5 6v12", "M10 8h9", "M10 12h9", "M10 16h6"],
  callout: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", "M12 8v5", "M12 16h.01"],
  code: ["m8 7-5 5 5 5", "m16 7 5 5-5 5"],
  rule: ["M3 12h18"],
  raw: ["M8 4H6a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2", "M16 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2"],
  bold: ["M7 5h6a3.5 3.5 0 0 1 0 7H7Z", "M7 12h7a3.5 3.5 0 0 1 0 7H7Z"],
  italic: ["M14 5h5", "M5 19h5", "M15 5 9 19"],
  strike: ["M5 12h14", "M16 7a4 4 0 0 0-4-2c-2.5 0-4 1.3-4 3 0 1.5 1 2.4 4 3", "M8 17a4 4 0 0 0 4 2c2.5 0 4-1.3 4-3"],
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1", "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
  duplicate: ["M8 8h11v11H8Z", "M5 16V5h11"],
  git: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M18 9a9 9 0 0 1-9 9"],
  undo: ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  build: ["M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4Z"],
  sidebar: ["M4 4h16v16H4Z", "M15 4v16"],
};

export function icon(name, size = 16) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  for (const d of PATHS[name] ?? []) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** The site's selection frame: thin border, square corner handles. */
export const selectionFrame = (className = "") => h("span", { class: `frame ${className}`, "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"));

/* ---------------- Time ---------------- */

const RELATIVE = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
const STEPS = [
  ["minute", 60],
  ["hour", 3600],
  ["day", 86400],
];
export function relativeTime(iso) {
  if (!iso) return "";
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (Math.abs(seconds) < 45) return "刚刚";
  if (Math.abs(seconds) >= 86400 * 7) return new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
  const [unit, size] = [...STEPS].reverse().find(([, step]) => Math.abs(seconds) >= step) ?? STEPS[0];
  return RELATIVE.format(Math.round(seconds / size), unit);
}
export const exactTime = (iso) => (iso ? new Date(iso).toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "short" }) : "");

/** A <time> that says "3 分钟前" and shows the exact time on hover; refreshes itself. */
export function timeAgo(iso) {
  const node = h("time", { datetime: iso ?? "", title: exactTime(iso) }, relativeTime(iso));
  node.dataset.live = "";
  return node;
}
setInterval(() => {
  document.querySelectorAll("time[data-live]").forEach((node) => (node.textContent = relativeTime(node.getAttribute("datetime"))));
}, 30_000);

/* ---------------- Toast ---------------- */

let toastBox = null;
export function toast(message, { tone = "", action = null } = {}) {
  toastBox ??= document.body.appendChild(h("div", { class: "toasts", role: "status", "aria-live": "polite" }));
  const item = h("div", { class: `toast ${tone}` }, h("span", {}, message), action ? h("button", { type: "button", onclick: () => (action.run(), item.remove()) }, action.label) : null);
  toastBox.append(item);
  requestAnimationFrame(() => item.classList.add("on"));
  setTimeout(() => {
    item.classList.remove("on");
    setTimeout(() => item.remove(), 300);
  }, tone === "error" ? 6000 : 2600);
}

/** Debounce with flush(). */
export function debounce(fn, ms) {
  let timer = null;
  const run = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  run.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    fn();
  };
  run.cancel = () => clearTimeout(timer);
  return run;
}

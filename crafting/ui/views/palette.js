// ⌘K: one search over every document and every action, fully keyboard-driven.
import { h, icon } from "../lib/dom.js";

export function commandPalette({ actions, documents }) {
  const input = h("input", { class: "palette-input", placeholder: "搜索文章、成员、作品，或输入操作", "aria-label": "搜索" });
  const list = h("div", { class: "palette-list", role: "listbox" });
  const dialog = h("dialog", { class: "palette" }, h("div", { class: "palette-search" }, icon("search", 16), input, h("kbd", {}, "Esc")), list);
  document.body.append(dialog);
  let results = [];
  let index = 0;

  const run = (item) => {
    dialog.close();
    if (item.href) location.hash = item.href.slice(1);
    else item.run?.();
  };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    const docs = documents().filter((item) => !q || item.search.toLowerCase().includes(q)).slice(0, 12);
    const acts = actions().filter((item) => !q || item.label.toLowerCase().includes(q));
    results = [...docs, ...acts];
    index = Math.min(index, Math.max(0, results.length - 1));
    list.replaceChildren(
      ...(docs.length ? [h("p", { class: "palette-group" }, "内容")] : []),
      ...docs.map((item, i) => row(item, i, h("span", { class: "row-media" }, item.media?.cloneNode?.(true) ?? null), item.title, item.kind)),
      ...(acts.length ? [h("p", { class: "palette-group" }, "操作")] : []),
      ...acts.map((item, i) => row(item, docs.length + i, h("span", { class: "row-media" }, icon("chevron", 14)), item.label, item.hint)),
      ...(results.length ? [] : [h("p", { class: "palette-empty" }, "没有找到。")]),
    );
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };
  const row = (item, i, media, label, meta) =>
    h("button", { type: "button", class: "palette-row", role: "option", "aria-selected": String(i === index), onclick: () => run(item), onmousemove: () => i !== index && ((index = i), render()) }, media, h("span", { class: "palette-label" }, label), meta ? h("span", { class: "palette-meta" }, meta) : null);

  input.addEventListener("input", () => ((index = 0), render()));
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") (event.preventDefault(), (index = (index + 1) % Math.max(1, results.length)), render());
    if (event.key === "ArrowUp") (event.preventDefault(), (index = (index - 1 + results.length) % Math.max(1, results.length)), render());
    if (event.key === "Enter" && results[index]) (event.preventDefault(), run(results[index]));
  });
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());

  return {
    open() {
      input.value = "";
      index = 0;
      render();
      dialog.showModal();
      input.focus();
    },
  };
}

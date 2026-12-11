// Form fields, after Sanity's field anatomy: label, one muted line of help, the input, an inline error.
// Grouping comes from spacing, not boxes. A field whose value differs from the published version (git
// HEAD) gets an amber bar on its edge, so you can see at a glance what this edit touches.
import { h, icon, selectionFrame } from "./dom.js";

/**
 * Wraps an input in the field anatomy. Returns the element plus setters.
 * `published` is the value at HEAD (undefined = new document): the field shows a changed mark when the
 * current value differs.
 */
export function field({ label, description, input, wide = false, published, value }) {
  const error = h("p", { class: "field-error", role: "alert", hidden: true });
  const element = h(
    "div",
    { class: `field ${wide ? "wide" : ""}` },
    h("div", { class: "field-head" }, h("label", { class: "field-label" }, label), h("span", { class: "field-changed-note", title: "和已发布的版本不同" }, "已修改")),
    description ? h("p", { class: "field-desc" }, description) : null,
    input.element ?? input,
    error,
  );
  const handle = {
    element,
    setError(message) {
      error.textContent = message ?? "";
      error.hidden = !message;
      element.toggleAttribute("data-invalid", Boolean(message));
    },
    markChanged(current) {
      if (published === undefined) return;
      element.toggleAttribute("data-changed", !same(current, published));
    },
  };
  handle.markChanged(value);
  return handle;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || ((a ?? "") === "" && (b ?? "") === "");

/* ---------------- Inputs ---------------- */

export function textInput({ value = "", placeholder = "", mono = false, onInput, size = "" }) {
  const input = h("input", { class: `input ${mono ? "mono" : ""} ${size}`, value: value ?? "", placeholder, spellcheck: !mono });
  input.addEventListener("input", () => onInput?.(input.value));
  return input;
}

/** Grows with its content. */
export function textArea({ value = "", placeholder = "", rows = 3, onInput }) {
  const area = h("textarea", { class: "input area", rows, placeholder, value: value ?? "" });
  area.addEventListener("input", () => onInput?.(area.value));
  return area;
}

export function dateInput({ value = "", onInput }) {
  const input = h("input", { class: "input mono", type: "date", value: value ? String(value).slice(0, 10) : "" });
  input.addEventListener("input", () => onInput?.(input.value));
  return input;
}

/** Options as a row of cards, each with its own one-line explanation (for choices with consequences). */
export function choiceCards({ value, options, onChange }) {
  const box = h("div", { class: "choices", role: "radiogroup" });
  const paint = () => box.querySelectorAll(".choice").forEach((card) => card.setAttribute("aria-checked", String(card.dataset.value === value)));
  for (const option of options) {
    box.append(
      h(
        "button",
        {
          type: "button",
          class: "choice",
          role: "radio",
          "data-value": option.value,
          onclick: () => {
            value = option.value;
            paint();
            onChange?.(value);
          },
        },
        selectionFrame("choice-frame"),
        h("span", { class: "choice-label" }, option.label),
        h("span", { class: "choice-desc" }, option.description),
      ),
    );
  }
  paint();
  return box;
}

export function toggle({ checked = false, label, onChange }) {
  const input = h("input", { type: "checkbox", class: "switch-input", checked });
  input.addEventListener("change", () => onChange?.(input.checked));
  return h("label", { class: "switch" }, input, h("span", { class: "switch-track" }, h("span", { class: "switch-thumb" })), label ? h("span", { class: "switch-label" }, label) : null);
}

/** Tags as chips; type and press Enter or comma. Suggests existing tags. */
export function tagsInput({ value = [], suggestions = [], onChange }) {
  let tags = [...(value ?? [])];
  const list = h("div", { class: "chips" });
  const input = h("input", { class: "chips-input", placeholder: tags.length ? "" : "添加标签", list: "" });
  const datalist = h("datalist", { id: `tags-${Math.random().toString(36).slice(2)}` }, suggestions.map((tag) => h("option", { value: tag })));
  input.setAttribute("list", datalist.id);
  const commit = () => {
    const text = input.value.replace(/[,，]/g, "").trim();
    if (text && !tags.includes(text)) {
      tags.push(text);
      onChange?.([...tags]);
    }
    input.value = "";
    render();
  };
  const render = () => {
    list.replaceChildren(
      ...tags.map((tag) =>
        h(
          "span",
          { class: "chip" },
          tag,
          h("button", { type: "button", class: "chip-remove", "aria-label": `移除 ${tag}`, onclick: () => ((tags = tags.filter((item) => item !== tag)), onChange?.([...tags]), render()) }, icon("close", 12)),
        ),
      ),
      input,
    );
    input.placeholder = tags.length ? "" : "添加标签";
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === "," || event.key === "，") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && !input.value && tags.length) {
      tags.pop();
      onChange?.([...tags]);
      render();
    }
  });
  input.addEventListener("change", commit);
  render();
  return h("div", { class: "input chips-box", onclick: () => input.focus() }, list, datalist);
}

/** A reference to a member, shown as the member's preview row; opens a searchable list. */
export function memberPicker({ value, members, onChange }) {
  const box = h("div", { class: "picker" });
  const avatar = (github) => `https://github.com/${github}.png?size=64`;
  const preview = (member) =>
    member
      ? h("span", { class: "row-preview" }, h("img", { class: "avatar", src: avatar(member.github), alt: "" }), h("span", { class: "row-text" }, h("span", { class: "row-title" }, member.name), h("span", { class: "row-sub mono" }, `@${member.github}`)))
      : h("span", { class: "row-preview empty" }, "选择作者");
  const current = () => members.find((member) => member.github.toLowerCase() === String(value ?? "").toLowerCase());
  const button = h("button", { type: "button", class: "input picker-button", "aria-haspopup": "listbox" });
  const menu = h("div", { class: "popover picker-menu", role: "listbox", hidden: true });
  const render = () => button.replaceChildren(preview(current()), icon("chevronDown", 14));
  const close = () => (menu.hidden = true);
  button.addEventListener("click", () => {
    menu.hidden = !menu.hidden;
    if (menu.hidden) return;
    menu.replaceChildren(
      ...members.map((member) =>
        h(
          "button",
          {
            type: "button",
            class: "menu-row",
            role: "option",
            "aria-selected": String(member === current()),
            onclick: () => {
              value = member.github;
              render();
              close();
              onChange?.(value);
            },
          },
          preview(member),
          member === current() ? icon("check", 14) : null,
        ),
      ),
    );
    menu.querySelector('[aria-selected="true"], .menu-row')?.focus();
  });
  document.addEventListener("click", (event) => !box.contains(event.target) && close());
  box.addEventListener("keydown", (event) => event.key === "Escape" && close());
  render();
  box.append(button, menu);
  return box;
}

/** An image from public/assets: thumbnail + path; pick from the library, or drop a file to upload it. */
export function assetPicker({ value = "", upload, onChange }) {
  const thumb = h("img", { class: "asset-thumb", alt: "" });
  const path = h("input", { class: "input mono", value: value ?? "", placeholder: "/assets/… 或 https://…" });
  const setValue = (next) => {
    value = next;
    path.value = next ?? "";
    paint();
    onChange?.(next);
  };
  const paint = () => {
    thumb.hidden = !value;
    if (value) thumb.src = value;
  };
  thumb.addEventListener("error", () => (thumb.hidden = true));
  path.addEventListener("change", () => setValue(path.value.trim()));
  const choose = h("button", { type: "button", class: "btn ghost small" }, "选择…");
  choose.addEventListener("click", () => import("../views/assets.js").then(({ pickAsset }) => pickAsset({ anchor: choose, upload, onPick: (picked) => setValue(picked) })));
  const box = h("div", { class: "asset-picker" }, h("div", { class: "asset-row" }, thumb, path, choose));
  box.addEventListener("dragover", (event) => (event.preventDefault(), box.classList.add("drop")));
  box.addEventListener("dragleave", () => box.classList.remove("drop"));
  box.addEventListener("drop", async (event) => {
    event.preventDefault();
    box.classList.remove("drop");
    const file = event.dataTransfer?.files?.[0];
    if (!file || !upload) return;
    const uploaded = await upload(file);
    if (uploaded) setValue(uploaded);
  });
  paint();
  return box;
}

export function colorInput({ value = "#0a5cff", onInput }) {
  const swatch = h("input", { type: "color", class: "swatch", value: /^#[0-9a-f]{6}$/i.test(value) ? value : "#0a5cff" });
  const text = h("input", { class: "input mono", value: value ?? "" });
  swatch.addEventListener("input", () => ((text.value = swatch.value), onInput?.(swatch.value)));
  text.addEventListener("input", () => {
    if (/^#[0-9a-f]{6}$/i.test(text.value)) swatch.value = text.value;
    onInput?.(text.value);
  });
  return h("div", { class: "color-row" }, swatch, text);
}

/**
 * An array of objects, Sanity-style: each item is a preview row (title + subtitle); clicking it opens the
 * item's fields inline. Items can be added, removed (click twice) and moved.
 */
export function arrayField({ items, preview, renderItem, addLabel, onChange, newItem = () => ({}) }) {
  const list = h("div", { class: "array" });
  let open = -1;
  const render = () => {
    list.replaceChildren(
      ...items.map((item, index) => {
        const { title, subtitle } = preview(item);
        const isOpen = index === open;
        let armed = false;
        const remove = h("button", { type: "button", class: "icon-btn danger", title: "删除", "aria-label": "删除" }, icon("trash", 14));
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          if (!armed) {
            armed = true;
            remove.classList.add("armed");
            remove.title = "再点一次删除";
            setTimeout(() => ((armed = false), remove.classList.remove("armed")), 2400);
            return;
          }
          items.splice(index, 1);
          if (open === index) open = -1;
          onChange();
          render();
        });
        return h(
          "div",
          { class: `array-item ${isOpen ? "open" : ""}` },
          h(
            "div",
            { class: "array-row", role: "button", tabindex: 0, onclick: () => ((open = isOpen ? -1 : index), render()), onkeydown: (event) => event.key === "Enter" && ((open = isOpen ? -1 : index), render()) },
            h("span", { class: "row-text" }, h("span", { class: "row-title" }, title || "未命名"), subtitle ? h("span", { class: "row-sub" }, subtitle) : null),
            h(
              "span",
              { class: "row-tools" },
              h("button", { type: "button", class: "icon-btn", title: "上移", "aria-label": "上移", disabled: index === 0, onclick: (event) => (event.stopPropagation(), move(index, -1)) }, icon("up", 14)),
              h("button", { type: "button", class: "icon-btn", title: "下移", "aria-label": "下移", disabled: index === items.length - 1, onclick: (event) => (event.stopPropagation(), move(index, 1)) }, icon("down", 14)),
              remove,
              icon(isOpen ? "chevronDown" : "chevron", 14),
            ),
          ),
          isOpen ? h("div", { class: "array-body" }, renderItem(item, () => (onChange(), refreshRow()))) : null,
        );
      }),
      h("button", { type: "button", class: "btn ghost add-row", onclick: () => (items.push(newItem()), (open = items.length - 1), onChange(), render()) }, icon("plus", 14), addLabel),
    );
  };
  // Keep the open item's inputs (and focus) while refreshing its preview text.
  const refreshRow = () => {
    const row = list.querySelectorAll(".array-item")[open]?.querySelector(".row-text");
    if (!row) return;
    const { title, subtitle } = preview(items[open]);
    row.replaceChildren(h("span", { class: "row-title" }, title || "未命名"), subtitle ? h("span", { class: "row-sub" }, subtitle) : null);
  };
  const move = (index, delta) => {
    const [item] = items.splice(index, 1);
    items.splice(index + delta, 0, item);
    if (open === index) open = index + delta;
    onChange();
    render();
  };
  render();
  return list;
}

// Interactive nodes for what used to be raw source: tables, collapsible content, formulas, footnotes,
// <kbd>, <mark>, and MDX components (Callout, Figure, and any other component generically).
// Shapes match crafting/shared/markdown.mjs.
import { Node, Mark, mergeAttributes } from "@tiptap/core";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import { Details, DetailsSummary, DetailsContent } from "@tiptap/extension-details";
import Highlight from "@tiptap/extension-highlight";
import katex from "katex";
import "katex/dist/katex.min.css";
import { h, icon } from "../lib/dom.js";
import { floating, dismissable } from "../lib/float.js";
import { assetPicker } from "../lib/fields.js";

const setAttrs = (editor, getPos, attrs) => editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, attrs), true)).run();
const renderLatex = (target, latex, displayMode) => {
  try {
    katex.render(latex || "\\square", target, { displayMode, throwOnError: true, output: "html" });
    target.classList.remove("math-error");
  } catch (error) {
    target.textContent = latex || "公式";
    target.classList.add("math-error");
    target.title = error.message;
  }
};

/* ---------------- Tables ---------------- */

/** GFM column alignment lives on every cell of the column. */
const alignAttr = { align: { default: null, parseHTML: (element) => element.style.textAlign || null, renderHTML: (attrs) => (attrs.align ? { style: `text-align:${attrs.align}` } : {}) } };
// A Markdown table cell holds one line of inline content, so cells allow exactly one paragraph.
const withAlign = (cell) => cell.extend({ content: "paragraph", addAttributes() { return { ...this.parent?.(), ...alignAttr }; } });
export const Tables = [Table.configure({ resizable: false, HTMLAttributes: { class: "md-table" } }), TableRow, withAlign(TableHeader), withAlign(TableCell)];

/* ---------------- Collapsible content ---------------- */

export const Collapsible = [Details.configure({ persist: true, HTMLAttributes: { class: "details" } }), DetailsSummary, DetailsContent];

/* ---------------- Marks: highlight, kbd ---------------- */

export const HighlightMark = Highlight.configure({ multicolor: false });

export const Kbd = Mark.create({
  name: "kbd",
  excludes: "",
  parseHTML: () => [{ tag: "kbd" }],
  renderHTML: ({ HTMLAttributes }) => ["kbd", mergeAttributes(HTMLAttributes), 0],
  addCommands() {
    return { toggleKbd: () => ({ commands }) => commands.toggleMark(this.name) };
  },
});

/* ---------------- Math ---------------- */

/** Click a formula to edit its LaTeX with a live render underneath. */
function mathEditor(editor, getPos, node, displayMode) {
  const pop = floating("math-pop");
  const input = h("textarea", { class: "input mono", rows: displayMode ? 4 : 2, spellcheck: false, placeholder: displayMode ? "\\int_0^1 x^2\\,dx" : "E = mc^2" });
  const live = h("div", { class: "math-live" });
  pop.element.append(h("p", { class: "pop-title" }, displayMode ? "块级公式（LaTeX）" : "行内公式（LaTeX）"), input, live, h("p", { class: "pop-hint" }, "Enter 完成 · Shift+Enter 换行 · Esc 取消"));
  let current = node;
  const commit = () => {
    if (input.value !== current.attrs.latex) setAttrs(editor, getPos, { ...current.attrs, latex: input.value });
    pop.hide();
    editor.commands.focus();
  };
  input.addEventListener("input", () => renderLatex(live, input.value, displayMode));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) (event.preventDefault(), commit());
    if (event.key === "Escape") (pop.hide(), editor.commands.focus());
  });
  const undismiss = dismissable(pop);
  return {
    open(anchor, next) {
      current = next;
      input.value = next.attrs.latex ?? "";
      renderLatex(live, input.value, displayMode);
      pop.show(anchor, { placement: "bottom" });
      input.focus();
      input.select();
    },
    destroy: () => (undismiss(), pop.destroy()),
  };
}

const mathNode = (name, displayMode) =>
  Node.create({
    name,
    group: displayMode ? "block" : "inline",
    inline: !displayMode,
    atom: true,
    selectable: true,
    addAttributes: () => ({ latex: { default: "" } }),
    parseHTML: () => [{ tag: `${displayMode ? "div" : "span"}[data-math="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => [displayMode ? "div" : "span", mergeAttributes(HTMLAttributes, { "data-math": name })],
    addNodeView() {
      return ({ node, editor, getPos }) => {
        let current = node;
        const dom = h(displayMode ? "div" : "span", { class: displayMode ? "math-block" : "math-inline", contenteditable: "false", title: "点击编辑公式" });
        const edit = mathEditor(editor, getPos, node, displayMode);
        renderLatex(dom, node.attrs.latex, displayMode);
        dom.addEventListener("click", () => edit.open(dom, current));
        return {
          dom,
          update(next) {
            if (next.type.name !== name) return false;
            current = next;
            renderLatex(dom, next.attrs.latex, displayMode);
            return true;
          },
          destroy: () => edit.destroy(),
          ignoreMutation: () => true,
        };
      };
    },
  });
export const InlineMath = mathNode("inlineMath", false);
export const BlockMath = mathNode("blockMath", true);

/* ---------------- Footnotes ---------------- */

export const FootnoteReference = Node.create({
  name: "footnoteReference",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ label: { default: "1" } }),
  parseHTML: () => [{ tag: "sup[data-footnote]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["sup", mergeAttributes(HTMLAttributes, { "data-footnote": node.attrs.label })],
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = h("sup", { class: "fn-ref", contenteditable: "false", title: "脚注：点击查看和编辑" }, `[${node.attrs.label}]`);
      const pop = floating("fn-pop");
      const undismiss = dismissable(pop, dom);
      const definition = () => {
        let found = null;
        editor.state.doc.descendants((child, pos) => {
          if (found) return false;
          if (child.type.name === "footnoteDefinition" && child.attrs.label === current.attrs.label) found = { child, pos };
          return !found;
        });
        return found;
      };
      dom.addEventListener("click", () => {
        const found = definition();
        const label = h("input", { class: "input mono small-input", value: current.attrs.label, "aria-label": "脚注编号" });
        label.addEventListener("change", () => {
          const next = label.value.trim();
          if (!next || next === current.attrs.label) return;
          const def = definition();
          editor
            .chain()
            .command(({ tr }) => {
              tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, label: next });
              if (def) tr.setNodeMarkup(def.pos, undefined, { ...def.child.attrs, label: next });
              return true;
            })
            .run();
        });
        pop.element.replaceChildren(
          h("div", { class: "pop-row" }, h("span", { class: "pop-title" }, "脚注"), label),
          h("p", { class: "fn-text" }, found ? found.child.textContent || "（空）" : "还没有写这条脚注的内容。"),
          h(
            "div",
            { class: "pop-actions" },
            h(
              "button",
              {
                type: "button",
                class: "btn small",
                onclick: () => {
                  pop.hide();
                  const target = definition();
                  if (target) {
                    editor.chain().focus().setTextSelection(target.pos + 2).scrollIntoView().run();
                    return;
                  }
                  const end = editor.state.doc.content.size;
                  editor.chain().insertContentAt(end, { type: "footnoteDefinition", attrs: { label: current.attrs.label }, content: [{ type: "paragraph" }] }).focus(end + 2).scrollIntoView().run();
                },
              },
              found ? "去编辑脚注内容" : "写脚注内容",
            ),
          ),
        );
        pop.show(dom, { placement: "bottom-start" });
      });
      return {
        dom,
        update(next) {
          if (next.type.name !== "footnoteReference") return false;
          current = next;
          dom.textContent = `[${next.attrs.label}]`;
          return true;
        },
        destroy: () => (undismiss(), pop.destroy()),
        ignoreMutation: () => true,
      };
    };
  },
});

export const FootnoteDefinition = Node.create({
  name: "footnoteDefinition",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ label: { default: "1" } }),
  parseHTML: () => [{ tag: "div[data-footnote-definition]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", mergeAttributes(HTMLAttributes, { "data-footnote-definition": node.attrs.label }), 0],
  addNodeView() {
    return ({ node }) => {
      const label = h("span", { class: "fn-def-label mono", contenteditable: "false" }, `[${node.attrs.label}]`);
      const content = h("div", { class: "fn-def-body" });
      const dom = h("div", { class: "fn-def" }, label, content);
      return {
        dom,
        contentDOM: content,
        update(next) {
          if (next.type.name !== "footnoteDefinition") return false;
          label.textContent = `[${next.attrs.label}]`;
          return true;
        },
        ignoreMutation: (mutation) => !content.contains(mutation.target),
      };
    };
  },
});

/* ---------------- MDX components ---------------- */

const CALLOUT_TYPES = [
  ["note", "备注"],
  ["tip", "提示"],
  ["important", "重要"],
  ["warning", "注意"],
  ["caution", "警告"],
];
/** Known components get real controls; anything else gets a name=value list. */
const COMPONENTS = {
  Callout: { label: "提示块", props: [{ name: "type", label: "类型", options: CALLOUT_TYPES }, { name: "title", label: "标题", placeholder: "可选" }] },
  Figure: { label: "带图注的图片", props: [{ name: "src", label: "图片", asset: true }, { name: "alt", label: "替代文字", placeholder: "给读屏软件的说明" }, { name: "caption", label: "图注", placeholder: "显示在图片下方" }] },
};

const propValue = (props, name) => props.find((prop) => prop.name === name)?.value ?? "";
const withProp = (props, name, value) => {
  const rest = props.filter((prop) => prop.name !== name);
  if (value === "" || value == null) return rest;
  const existing = props.find((prop) => prop.name === name);
  const next = { name, value, kind: "string" };
  return existing ? props.map((prop) => (prop.name === name ? next : prop)) : [...rest, next];
};

export const MdxComponent = Node.create({
  name: "mdxComponent",
  group: "block",
  content: "block*",
  defining: true,
  isolating: true,
  draggable: true,
  addAttributes: () => ({ name: { default: "Callout" }, props: { default: [] }, selfClosing: { default: false } }),
  parseHTML: () => [{ tag: "div[data-mdx-component]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", mergeAttributes(HTMLAttributes, { "data-mdx-component": node.attrs.name }), 0],
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const spec = COMPONENTS[node.attrs.name];
      const update = (props) => setAttrs(editor, getPos, { ...current.attrs, props });
      const controls = h("div", { class: "mdx-props", contenteditable: "false" });
      const preview = h("img", { class: "mdx-figure", alt: "" });
      const content = h("div", { class: "mdx-children" });

      const paint = () => {
        const props = current.attrs.props ?? [];
        if (current.attrs.name === "Figure") {
          const src = propValue(props, "src");
          preview.hidden = !src;
          if (src) preview.src = src;
        }
        if (current.attrs.name === "Callout") dom.dataset.kind = propValue(props, "type") || "note";
      };
      const build = () => {
        const props = current.attrs.props ?? [];
        if (spec) {
          controls.replaceChildren(
            ...spec.props.map((prop) => {
              if (prop.options) {
                const select = h("select", { class: "mdx-select", "aria-label": prop.label }, prop.options.map(([value, text]) => h("option", { value }, text)));
                select.value = propValue(props, prop.name) || prop.options[0][0];
                select.addEventListener("change", () => update(withProp(current.attrs.props ?? [], prop.name, select.value)));
                return h("label", { class: "mdx-prop" }, h("span", {}, prop.label), select);
              }
              if (prop.asset) return h("div", { class: "mdx-prop wide" }, assetPicker({ value: propValue(props, prop.name), onChange: (value) => update(withProp(current.attrs.props ?? [], prop.name, value)) }));
              const input = h("input", { class: "mdx-input", value: propValue(props, prop.name), placeholder: prop.placeholder ?? "" });
              input.addEventListener("change", () => update(withProp(current.attrs.props ?? [], prop.name, input.value)));
              return h("label", { class: "mdx-prop" }, h("span", {}, prop.label), input);
            }),
          );
        } else {
          controls.replaceChildren(
            ...props.map((prop) => {
              if (prop.kind !== "string") return h("span", { class: "mdx-prop mono", title: "表达式，按源码保留" }, `${prop.name}={${prop.value}}`);
              const input = h("input", { class: "mdx-input", value: prop.value });
              input.addEventListener("change", () => update(withProp(current.attrs.props ?? [], prop.name, input.value)));
              return h("label", { class: "mdx-prop" }, h("span", { class: "mono" }, prop.name), input);
            }),
          );
        }
      };

      const dom = h(
        "div",
        { class: `mdx-component mdx-${node.attrs.name.toLowerCase()}`, "data-name": node.attrs.name },
        h("div", { class: "mdx-head", contenteditable: "false" }, icon("raw", 13), h("span", { class: "mdx-name" }, spec?.label ?? node.attrs.name), h("span", { class: "mdx-tag mono" }, `<${node.attrs.name}>`)),
        controls,
        node.attrs.name === "Figure" ? preview : null,
        node.attrs.selfClosing ? null : content,
      );
      build();
      paint();
      return {
        dom,
        contentDOM: node.attrs.selfClosing ? null : content,
        update(next) {
          if (next.type.name !== "mdxComponent" || next.attrs.name !== current.attrs.name) return false;
          const propsChanged = JSON.stringify(next.attrs.props) !== JSON.stringify(current.attrs.props);
          current = next;
          if (propsChanged && !controls.contains(document.activeElement)) build();
          paint();
          return true;
        },
        stopEvent: (event) => controls.contains(event.target),
        ignoreMutation: (mutation) => !content.contains(mutation.target),
      };
    };
  },
});

/** Block types the bridge tags with md/fp/sid (top level). */
export const RICH_BLOCK_TYPES = ["table", "details", "blockMath", "footnoteDefinition", "mdxComponent"];

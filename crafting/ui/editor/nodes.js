// Node types beyond TipTap's starter kit, matching crafting/shared/markdown.mjs:
// callout (GitHub alerts), codeBlock with meta, block images, and raw blocks/inlines for everything the
// editor doesn't model (HTML, MDX components, tables, footnotes, math). Raw nodes show their source and are
// edited as source, so nothing the editor doesn't understand is ever rewritten.
import { Node, Extension, mergeAttributes } from "@tiptap/core";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import Image from "@tiptap/extension-image";
import { h, icon } from "../lib/dom.js";

/** Attributes the Markdown bridge keeps on blocks to write untouched blocks back byte for byte. */
export const BRIDGE_ATTRS = ["md", "fp", "sid"];
const BLOCK_TYPES = ["paragraph", "heading", "bulletList", "orderedList", "taskList", "listItem", "taskItem", "blockquote", "callout", "codeBlock", "horizontalRule", "image", "rawBlock", "table", "details", "blockMath", "footnoteDefinition", "mdxComponent"];

export const BridgeAttributes = Extension.create({
  name: "bridgeAttributes",
  addGlobalAttributes() {
    return [
      {
        types: BLOCK_TYPES,
        attributes: Object.fromEntries(BRIDGE_ATTRS.map((name) => [name, { default: null, rendered: false, keepOnSplit: false }])),
      },
    ];
  },
});

/** Doc-level attributes from the bridge (e.g. original gaps between blocks). */
export const DocAttributes = Extension.create({
  name: "docAttributes",
  addGlobalAttributes() {
    return [{ types: ["doc"], attributes: { gaps: { default: null, rendered: false }, error: { default: null, rendered: false } } }];
  },
});

/** Grows a textarea to fit its content. */
const autosize = (area) => {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
};

/* ---------------- Callout ---------------- */

export const CALLOUT_KINDS = [
  { kind: "note", label: "备注" },
  { kind: "tip", label: "提示" },
  { kind: "important", label: "重要" },
  { kind: "warning", label: "注意" },
  { kind: "caution", label: "警告" },
];

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return { kind: { default: "note" } };
  },
  parseHTML() {
    return [{ tag: "div[data-callout]", getAttrs: (node) => ({ kind: node.getAttribute("data-callout") || "note" }) }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-callout": node.attrs.kind, class: "callout" }), 0];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const select = h("select", { class: "callout-kind", "aria-label": "提示类型" }, CALLOUT_KINDS.map(({ kind, label }) => h("option", { value: kind }, label)));
      select.value = node.attrs.kind;
      select.addEventListener("change", () => editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, kind: select.value }), true)).run());
      const content = h("div", { class: "callout-body" });
      const dom = h("div", { class: "callout", "data-kind": node.attrs.kind }, h("div", { class: "callout-head", contenteditable: "false" }, icon("callout", 14), select), content);
      return {
        dom,
        contentDOM: content,
        update(next) {
          if (next.type.name !== "callout") return false;
          current = next;
          dom.dataset.kind = next.attrs.kind;
          select.value = next.attrs.kind;
          return true;
        },
        stopEvent: (event) => select.contains(event.target),
        ignoreMutation: (mutation) => !content.contains(mutation.target),
      };
    };
  },
  addCommands() {
    return {
      setCallout:
        (kind = "note") =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind }),
    };
  },
});

/* ---------------- Code block: highlighted while editing ---------------- */

const lowlight = createLowlight(common);
/** Languages offered in the picker (lowlight's common set), with the names people type. */
const LANGUAGES = ["python", "javascript", "typescript", "json", "bash", "shell", "html", "xml", "css", "markdown", "yaml", "c", "cpp", "java", "go", "rust", "sql", "diff", "plaintext"].filter((name) => name === "plaintext" || lowlight.registered(name));

export const CodeBlockWithMeta = CodeBlockLowlight.extend({
  addAttributes() {
    return { ...this.parent?.(), meta: { default: null } };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const setAttr = (name, value) => editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, [name]: value || null }), true)).run();
      const language = h("input", { class: "code-lang mono", placeholder: "语言", value: node.attrs.language ?? "", spellcheck: false, list: "crafting-languages" });
      const meta = h("input", { class: "code-meta mono", placeholder: 'title="文件名"  {1,3}', value: node.attrs.meta ?? "", spellcheck: false });
      const copy = h("button", { type: "button", class: "code-copy", title: "复制代码", "aria-label": "复制代码" }, icon("duplicate", 13));
      copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(current.textContent);
        copy.classList.add("done");
        setTimeout(() => copy.classList.remove("done"), 1200);
      });
      language.addEventListener("change", () => setAttr("language", language.value.trim()));
      meta.addEventListener("change", () => setAttr("meta", meta.value.trim()));
      const code = h("code");
      const dom = h("div", { class: "code-block" }, h("div", { class: "code-head", contenteditable: "false" }, language, meta, copy), h("pre", {}, code));
      return {
        dom,
        contentDOM: code,
        update(next) {
          if (next.type.name !== "codeBlock") return false;
          current = next;
          if (document.activeElement !== language) language.value = next.attrs.language ?? "";
          if (document.activeElement !== meta) meta.value = next.attrs.meta ?? "";
          return true;
        },
        stopEvent: (event) => [language, meta, copy].some((element) => element === event.target || element.contains(event.target)),
        ignoreMutation: (mutation) => !code.contains(mutation.target),
      };
    };
  },
}).configure({ lowlight, defaultLanguage: null });

/** <datalist> for the language field, added once. */
if (!document.getElementById("crafting-languages")) document.body.append(h("datalist", { id: "crafting-languages" }, LANGUAGES.map((name) => h("option", { value: name }))));

/* ---------------- Block image ---------------- */

export const BlockImage = Image.extend({
  addAttributes() {
    // width/height and the original HTML tag come from HTML/JSX images; the bridge rewrites only changed values.
    return {
      ...this.parent?.(),
      width: { default: null, rendered: false },
      height: { default: null, rendered: false },
      html: { default: null, rendered: false, keepOnSplit: true },
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const img = h("img", { src: node.attrs.src, alt: node.attrs.alt ?? "" });
      const sizeImage = (attrs) => {
        img.style.width = attrs.width ? `${String(attrs.width).replace(/px$/, "")}px` : "";
        img.style.height = attrs.height && !attrs.width ? `${String(attrs.height).replace(/px$/, "")}px` : "";
      };
      sizeImage(node.attrs);
      const alt = h("input", { class: "image-alt", placeholder: "图片说明（替代文字）", value: node.attrs.alt ?? "" });
      alt.addEventListener("change", () => editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, alt: alt.value }), true)).run());
      const dom = h("figure", { class: "image-block" }, img, h("figcaption", { contenteditable: "false" }, alt));
      return {
        dom,
        update(next) {
          if (next.type.name !== "image") return false;
          current = next;
          img.src = next.attrs.src;
          sizeImage(next.attrs);
          if (document.activeElement !== alt) alt.value = next.attrs.alt ?? "";
          return true;
        },
        stopEvent: (event) => event.target === alt,
        ignoreMutation: () => true,
      };
    };
  },
}).configure({ inline: false, allowBase64: false });

/* ---------------- Raw block / raw inline ---------------- */

export const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { source: { default: "" }, label: { default: "源码" } };
  },
  parseHTML() {
    return [{ tag: "div[data-raw-block]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-raw-block": "" })];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const area = h("textarea", { class: "raw-source mono", spellcheck: false, rows: 1, value: node.attrs.source });
      // HTML images render as the image itself; their source folds away under it.
      const imageOf = (source) => source.match(/^\s*<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*$/i)?.[1] ?? null;
      const picture = h("img", { class: "raw-image", alt: "" });
      const showSource = h("button", { type: "button", class: "raw-toggle" }, "源码");
      area.addEventListener("input", () => autosize(area));
      area.addEventListener("change", () => editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, source: area.value }), true)).run());
      const dom = h("div", { class: "raw-block", contenteditable: "false" }, h("div", { class: "raw-head" }, icon("raw", 13), h("span", { class: "raw-label" }, node.attrs.label), h("span", { class: "raw-hint" }, "点击编辑源码，保存时原样保留"), showSource), picture, area);
      const paintImage = (source) => {
        const url = imageOf(source);
        dom.classList.toggle("is-image", Boolean(url));
        picture.hidden = !url;
        if (url) picture.src = url;
        if (!url) area.hidden = false;
      };
      // Clicking anywhere on the card (not just the text) starts editing the source.
      dom.addEventListener("mousedown", (event) => {
        if (area.hidden || event.target === area || event.target === showSource) return;
        event.preventDefault();
        area.focus();
      });
      showSource.addEventListener("click", () => {
        area.hidden = !area.hidden;
        if (!area.hidden) autosize(area);
      });
      area.hidden = Boolean(imageOf(node.attrs.source));
      paintImage(node.attrs.source);
      requestAnimationFrame(() => autosize(area));
      return {
        dom,
        update(next) {
          if (next.type.name !== "rawBlock") return false;
          current = next;
          if (document.activeElement !== area) {
            area.value = next.attrs.source;
            autosize(area);
          }
          paintImage(next.attrs.source);
          dom.querySelector(".raw-label").textContent = next.attrs.label;
          return true;
        },
        stopEvent: (event) => event.target === area,
        ignoreMutation: () => true,
      };
    };
  },
});

export const RawInline = Node.create({
  name: "rawInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { source: { default: "" }, label: { default: "源码" } };
  },
  parseHTML() {
    return [{ tag: "span[data-raw-inline]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-raw-inline": "" })];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = h("span", { class: "raw-inline mono", title: `${node.attrs.label}：双击编辑源码`, contenteditable: "false" }, node.attrs.source);
      dom.addEventListener("dblclick", () => {
        const next = window.prompt(`编辑${current.attrs.label}的源码`, current.attrs.source);
        if (next == null || next === current.attrs.source) return;
        editor.chain().command(({ tr }) => (tr.setNodeMarkup(getPos(), undefined, { ...current.attrs, source: next }), true)).run();
      });
      return {
        dom,
        update(next) {
          if (next.type.name !== "rawInline") return false;
          current = next;
          dom.textContent = next.attrs.source;
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },
});

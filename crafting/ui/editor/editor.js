// The body editor: Notion-style blocks on TipTap/ProseMirror, using TipTap's own extensions wherever one
// exists (bubble menus and the drag handle are positioned by Floating UI).
// - Markdown shortcuts as you type (## , - , > , 1. , [] , ```).
// - "/" opens the block menu; every item says what it's for.
// - Selected text: a toolbar centred above the selection. Cursor in a link: a link card (open, edit, remove).
// - Selected image / inside a table: a menu for that component (replace, alt text, rows, columns, alignment…).
// - A handle next to each block: drag to move, click for turn into / duplicate / delete.
// - Paste or drop an image to upload it.
import { Editor, Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Code from "@tiptap/extension-code";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import BubbleMenu from "@tiptap/extension-bubble-menu";
import DragHandle from "@tiptap/extension-drag-handle";
import { Placeholder } from "@tiptap/extensions";
import Suggestion from "@tiptap/suggestion";
import { PluginKey, NodeSelection } from "@tiptap/pm/state";
import { h, icon } from "../lib/dom.js";
import { floating, dismissable } from "../lib/float.js";
import { BridgeAttributes, DocAttributes, Callout, CodeBlockWithMeta, BlockImage, RawBlock, RawInline, CALLOUT_KINDS } from "./nodes.js";
import { Tables, Collapsible, HighlightMark, Kbd, InlineMath, BlockMath, FootnoteReference, FootnoteDefinition, MdxComponent } from "./rich-nodes.js";
import { pickAsset } from "../views/assets.js";

/* ---------------- Block menu items ---------------- */

const nextFootnoteLabel = (editor) => {
  const used = new Set();
  editor.state.doc.descendants((node) => {
    if (node.type.name === "footnoteReference" || node.type.name === "footnoteDefinition") used.add(String(node.attrs.label));
  });
  let n = 1;
  while (used.has(String(n))) n++;
  return String(n);
};

/** Everything "/" can insert or turn a block into. `mdxOnly` items appear only in .mdx files. */
const BLOCKS = [
  { id: "paragraph", label: "正文", desc: "普通段落", icon: "text", keys: "text p zhengwen", run: (c) => c.setParagraph() },
  { id: "h2", label: "大标题", desc: "分大节用，会进目录", icon: "heading", keys: "h2 heading biaoti", shortcut: "##", run: (c) => c.setHeading({ level: 2 }) },
  { id: "h3", label: "小标题", desc: "节里再分小节", icon: "heading", keys: "h3 heading", shortcut: "###", run: (c) => c.setHeading({ level: 3 }) },
  { id: "h4", label: "四级标题", desc: "很少需要，层级尽量浅", icon: "heading", keys: "h4", shortcut: "####", run: (c) => c.setHeading({ level: 4 }) },
  { id: "bullet", label: "无序列表", desc: "并列的几件事", icon: "list", keys: "ul list bullet liebiao", shortcut: "-", run: (c) => c.toggleBulletList() },
  { id: "ordered", label: "有序列表", desc: "有先后顺序的步骤", icon: "ordered", keys: "ol ordered number", shortcut: "1.", run: (c) => c.toggleOrderedList() },
  { id: "task", label: "待办列表", desc: "带勾选框的清单", icon: "task", keys: "todo task checkbox daiban", shortcut: "[ ]", run: (c) => c.toggleTaskList() },
  { id: "quote", label: "引用", desc: "引别人说过的话", icon: "quote", keys: "quote blockquote yinyong", shortcut: ">", run: (c) => c.toggleBlockquote() },
  ...CALLOUT_KINDS.map(({ kind, label }) => ({ id: `callout-${kind}`, label: `${label}提示块`, desc: { note: "补充说明", tip: "小技巧", important: "读者必须知道的", warning: "需要小心的地方", caution: "可能造成损失的操作" }[kind], icon: "callout", keys: `callout alert ${kind} tishi`, run: (c) => c.setCallout(kind) })),
  { id: "code", label: "代码块", desc: "带语法高亮，可以写文件名", icon: "code", keys: "code pre daima", shortcut: "```", run: (c) => c.toggleCodeBlock() },
  { id: "table", label: "表格", desc: "三列三行，带表头", icon: "project", keys: "table biaoge", run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { id: "image", label: "图片", desc: "上传、粘贴或从素材库选", icon: "image", keys: "image img tupian", special: "image" },
  { id: "details", label: "折叠内容", desc: "点开才显示，适合长的补充", icon: "chevronDown", keys: "details collapse zhedie toggle", run: (c) => c.setDetails() },
  { id: "math", label: "公式", desc: "块级 LaTeX 公式", icon: "raw", keys: "math latex formula gongshi", run: (c) => c.insertContent({ type: "blockMath", attrs: { latex: "" } }) },
  { id: "footnote", label: "脚注", desc: "在这里加一个脚注编号", icon: "raw", keys: "footnote jiaozhu", special: "footnote" },
  { id: "rule", label: "分隔线", desc: "话题转换时用", icon: "rule", keys: "hr rule divider", shortcut: "---", run: (c) => c.setHorizontalRule() },
  { id: "mdx-callout", label: "Callout 组件", desc: "带标题的提示块", icon: "callout", keys: "callout mdx component", mdxOnly: true, run: (c) => c.insertContent({ type: "mdxComponent", attrs: { name: "Callout", props: [{ name: "type", value: "note", kind: "string" }], selfClosing: false }, content: [{ type: "paragraph" }] }) },
  { id: "mdx-figure", label: "Figure 组件", desc: "带图注的图片", icon: "image", keys: "figure mdx component", mdxOnly: true, run: (c) => c.insertContent({ type: "mdxComponent", attrs: { name: "Figure", props: [], selfClosing: true } }) },
  { id: "html", label: "HTML", desc: "原样写一段 HTML", icon: "raw", keys: "html raw", run: (c) => c.insertContent({ type: "rawBlock", attrs: { source: "<div>\n\n</div>", label: "HTML" } }) },
];

/* ---------------- Slash menu ---------------- */

function slashMenu({ mdx, pickImage }) {
  const menu = floating("slash-menu", { role: "listbox" });
  let items = [];
  let index = 0;
  let command = null;
  const render = () => {
    menu.element.replaceChildren(
      items.length
        ? h(
            "div",
            { class: "menu-list" },
            items.map((item, i) =>
              h(
                "button",
                { type: "button", class: "menu-item", role: "option", "aria-selected": String(i === index), onmousedown: (event) => event.preventDefault(), onclick: () => command?.(item), onmousemove: () => i !== index && ((index = i), render()) },
                h("span", { class: "menu-icon" }, icon(item.icon, 16)),
                h("span", { class: "menu-text" }, h("span", { class: "menu-label" }, item.label), h("span", { class: "menu-desc" }, item.desc)),
                item.shortcut ? h("kbd", {}, item.shortcut) : null,
              ),
            ),
          )
        : h("p", { class: "menu-empty" }, "没有匹配的块"),
    );
    menu.element.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  };
  const anchorFrom = (props) => ({ getBoundingClientRect: () => props.clientRect?.() ?? new DOMRect() });
  return Extension.create({
    name: "slashMenu",
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          char: "/",
          pluginKey: new PluginKey("slashMenu"),
          allowSpaces: false,
          items: ({ query }) => {
            const q = query.toLowerCase();
            return BLOCKS.filter((item) => (mdx || !item.mdxOnly) && (!q || item.label.includes(query) || item.keys.includes(q) || item.id.includes(q)));
          },
          command: ({ editor, range, props: item }) => {
            const chain = editor.chain().focus().deleteRange(range);
            if (item.special === "image") return (chain.run(), pickImage());
            if (item.special === "footnote") {
              const label = nextFootnoteLabel(editor);
              chain.insertContent({ type: "footnoteReference", attrs: { label } }).run();
              const end = editor.state.doc.content.size;
              editor.chain().insertContentAt(end, { type: "footnoteDefinition", attrs: { label }, content: [{ type: "paragraph" }] }).run();
              return;
            }
            item.run(chain).run();
          },
          render: () => ({
            onStart(props) {
              items = props.items;
              index = 0;
              command = (item) => props.command(item);
              render();
              menu.show(anchorFrom(props));
            },
            onUpdate(props) {
              items = props.items;
              index = Math.min(index, Math.max(0, items.length - 1));
              command = (item) => props.command(item);
              render();
              menu.show(anchorFrom(props));
            },
            onKeyDown({ event }) {
              if (event.key === "ArrowDown") return ((index = (index + 1) % Math.max(1, items.length)), render(), true);
              if (event.key === "ArrowUp") return ((index = (index - 1 + items.length) % Math.max(1, items.length)), render(), true);
              if (event.key === "Enter" || event.key === "Tab") return items[index] ? (command?.(items[index]), true) : false;
              if (event.key === "Escape") return (menu.hide(), true);
              return false;
            },
            onExit: () => menu.hide(),
          }),
        }),
      ];
    },
    onDestroy: () => menu.destroy(),
  });
}

/* ---------------- Bubble menus ---------------- */

const bubbleButton = (name, title, run, isActive) => {
  const button = h("button", { type: "button", class: "bubble-btn", title, "aria-label": title, onmousedown: (event) => event.preventDefault(), onclick: run }, icon(name, 15));
  button._isActive = isActive;
  return button;
};
const textButton = (label, title, run, tone = "") => h("button", { type: "button", class: `bubble-text ${tone}`, title, onmousedown: (event) => event.preventDefault(), onclick: run }, label);
const paintActive = (element) => element.querySelectorAll(".bubble-btn").forEach((button) => button.setAttribute("aria-pressed", String(Boolean(button._isActive?.()))));

/** Text selection: centred above it (Floating UI's inline middleware handles multi-line selections). */
function textBubble(getEditor, openLinkEditor) {
  const element = h("div", { class: "bubble", role: "toolbar", "aria-label": "文字格式" });
  const editor = () => getEditor();
  element.append(
    bubbleButton("bold", "加粗 ⌘B", () => editor().chain().focus().toggleBold().run(), () => editor().isActive("bold")),
    bubbleButton("italic", "着重 ⌘I（中文显示为着重号）", () => editor().chain().focus().toggleItalic().run(), () => editor().isActive("italic")),
    bubbleButton("strike", "删除线", () => editor().chain().focus().toggleStrike().run(), () => editor().isActive("strike")),
    bubbleButton("code", "行内代码 ⌘E", () => editor().chain().focus().toggleCode().run(), () => editor().isActive("code")),
    h("span", { class: "bubble-sep" }),
    textButton("高亮", "高亮（<mark>）", () => editor().chain().focus().toggleHighlight().run()),
    textButton("按键", "按键（<kbd>），例如 Ctrl", () => editor().chain().focus().toggleKbd().run()),
    textButton("公式", "把选中的文字变成行内公式", () => {
      const { from, to } = editor().state.selection;
      const latex = editor().state.doc.textBetween(from, to);
      editor().chain().focus().insertContentAt({ from, to }, { type: "inlineMath", attrs: { latex } }).run();
    }),
    h("span", { class: "bubble-sep" }),
    bubbleButton("link", "链接 ⌘K", () => openLinkEditor(), () => editor().isActive("link")),
  );
  return BubbleMenu.extend({ name: "textBubble" }).configure({
    element,
    pluginKey: "textBubble",
    appendTo: () => document.body,
    options: { strategy: "fixed", placement: "top", offset: 8, flip: true, shift: { padding: 8 }, onUpdate: () => paintActive(element), onShow: () => paintActive(element) },
    shouldShow: ({ editor: current, state, from, to, view }) => {
      if (!view.hasFocus() || from === to || state.selection instanceof NodeSelection) return false;
      if (current.isActive("codeBlock")) return false;
      return state.doc.textBetween(from, to).trim().length > 0;
    },
  });
}

/** Cursor inside a link: where it goes, open it, edit it, remove it. */
function linkBubble(getEditor, openLinkEditor) {
  const element = h("div", { class: "bubble link-card", role: "dialog", "aria-label": "链接" });
  const editor = () => getEditor();
  const paint = () => {
    const href = editor().getAttributes("link").href ?? "";
    element.replaceChildren(
      icon("link", 14),
      h("a", { class: "link-href mono", href, target: "_blank", rel: "noopener", title: href }, href.replace(/^https?:\/\//, "")),
      textButton("编辑", "修改地址（⌘K）", () => openLinkEditor()),
      textButton("移除", "去掉链接，保留文字", () => editor().chain().focus().extendMarkRange("link").unsetLink().run(), "danger"),
    );
  };
  return BubbleMenu.extend({ name: "linkBubble" }).configure({
    element,
    pluginKey: "linkBubble",
    appendTo: () => document.body,
    options: { strategy: "fixed", placement: "bottom-start", offset: 6, flip: true, shift: { padding: 8 }, onShow: paint, onUpdate: paint },
    shouldShow: ({ editor: current, from, to }) => from === to && current.isActive("link"),
  });
}

/** The link address editor, anchored to the selection (or the link under the cursor). */
function linkEditor(getEditor) {
  const pop = floating("link-box");
  const input = h("input", { class: "input mono", placeholder: "https://…  回车确认，留空移除链接", spellcheck: false });
  pop.element.append(input);
  const undismiss = dismissable(pop);
  input.addEventListener("keydown", (event) => {
    const editor = getEditor();
    if (event.key === "Escape") return (pop.hide(), editor.commands.focus());
    if (event.key !== "Enter") return;
    event.preventDefault();
    const href = input.value.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    (href ? chain.setLink({ href }) : chain.unsetLink()).run();
    pop.hide();
  });
  return {
    open() {
      const editor = getEditor();
      if (editor.state.selection.empty && editor.isActive("link")) editor.commands.extendMarkRange("link");
      const { from, to } = editor.state.selection;
      if (from === to) return;
      input.value = editor.getAttributes("link").href ?? "";
      const view = editor.view;
      pop.show(
        {
          getBoundingClientRect: () => {
            const a = view.coordsAtPos(from);
            const b = view.coordsAtPos(to);
            return new DOMRect(a.left, a.top, Math.max(1, b.right - a.left), b.bottom - a.top);
          },
        },
        { placement: "bottom-start" },
      );
      input.focus();
      input.select();
    },
    destroy: () => (undismiss(), pop.destroy()),
  };
}

/** Component menus: an image when it's selected, a table while the cursor is inside it. */
function componentBubble(getEditor, { pickImage }) {
  const element = h("div", { class: "bubble component-bar", role: "toolbar" });
  let kind = null;
  // shouldShow can run while the editor is still being constructed (e.g. the doc starts with an image),
  // before getEditor() has a value; it hands us the instance, so keep that one.
  let active = null;
  const editor = () => getEditor() ?? active;
  const imageMenu = () => {
    const { node } = editor().state.selection;
    const alt = h("input", { class: "bubble-input", value: node.attrs.alt ?? "", placeholder: "图片说明（替代文字）" });
    alt.addEventListener("change", () => editor().chain().focus().updateAttributes("image", { alt: alt.value }).run());
    alt.addEventListener("keydown", (event) => event.key === "Enter" && (event.preventDefault(), alt.blur()));
    // Size: HTML/JSX images keep it in their tag; setting one on a Markdown image turns it into an <img> tag.
    const size = (key, label) => {
      const input = h("input", { class: "bubble-input size", value: node.attrs[key] ?? "", placeholder: label, inputmode: "numeric", "aria-label": label });
      input.addEventListener("change", () => editor().chain().focus().updateAttributes("image", { [key]: input.value.trim() || null }).run());
      input.addEventListener("keydown", (event) => event.key === "Enter" && (event.preventDefault(), input.blur()));
      return input;
    };
    return [
      textButton("替换", "换一张图片", () => pickImage((path) => editor().chain().focus().updateAttributes("image", { src: path }).run())),
      alt,
      size("width", "宽"),
      h("span", { class: "bubble-x" }, "×"),
      size("height", "高"),
      textButton("原图", "在新标签页打开", () => window.open(node.attrs.src, "_blank")),
      h("span", { class: "bubble-sep" }),
      textButton("删除", "删除这张图片", () => editor().chain().focus().deleteSelection().run(), "danger"),
    ];
  };
  /** Markdown can only align whole columns, so alignment applies to every cell of the column. */
  const alignColumn = (value) => () => {
    const { state, view } = editor();
    const { $anchor } = state.selection;
    let depth = $anchor.depth;
    while (depth > 0 && !["tableCell", "tableHeader"].includes($anchor.node(depth).type.name)) depth--;
    if (!depth) return;
    const column = $anchor.index(depth - 1);
    const table = $anchor.node(depth - 2);
    const tr = state.tr;
    let rowPos = $anchor.start(depth - 2);
    table.forEach((row) => {
      let cellPos = rowPos + 1;
      row.forEach((cell, _offset, index) => {
        if (index === column) tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, align: value });
        cellPos += cell.nodeSize;
      });
      rowPos += row.nodeSize;
    });
    view.dispatch(tr);
  };
  const tableMenu = () => {
    const chain = () => editor().chain().focus();
    return [
      textButton("上方加行", "", () => chain().addRowBefore().run()),
      textButton("下方加行", "", () => chain().addRowAfter().run()),
      textButton("左侧加列", "", () => chain().addColumnBefore().run()),
      textButton("右侧加列", "", () => chain().addColumnAfter().run()),
      h("span", { class: "bubble-sep" }),
      textButton("左对齐", "这一列左对齐", alignColumn("left")),
      textButton("居中", "这一列居中", alignColumn("center")),
      textButton("右对齐", "这一列右对齐", alignColumn("right")),
      h("span", { class: "bubble-sep" }),
      textButton("删行", "删除这一行", () => chain().deleteRow().run(), "danger"),
      textButton("删列", "删除这一列", () => chain().deleteColumn().run(), "danger"),
      textButton("删表格", "删除整个表格", () => chain().deleteTable().run(), "danger"),
    ];
  };
  const contextOf = (state, current) => {
    if (state.selection instanceof NodeSelection && state.selection.node.type.name === "image") return "image";
    if (current.isActive("table")) return "table";
    return null;
  };
  return BubbleMenu.extend({ name: "componentBubble" }).configure({
    element,
    pluginKey: "componentBubble",
    appendTo: () => document.body,
    options: { strategy: "fixed", placement: "top", offset: 10, flip: true, shift: { padding: 8 } },
    // A table's menu sits above the whole table, not above the cursor.
    getReferencedVirtualElement: () => {
      const current = editor();
      if (kind !== "table") return null;
      const { $anchor } = current.state.selection;
      for (let depth = $anchor.depth; depth > 0; depth--) {
        if ($anchor.node(depth).type.name !== "table") continue;
        const dom = current.view.nodeDOM($anchor.before(depth));
        if (dom) return { getBoundingClientRect: () => dom.getBoundingClientRect(), contextElement: dom };
      }
      return null;
    },
    shouldShow: ({ editor: current, state, view }) => {
      active = current;
      const next = view.hasFocus() || state.selection instanceof NodeSelection ? contextOf(state, current) : null;
      if (next !== kind || next === "image") {
        kind = next;
        if (next) element.replaceChildren(...(next === "image" ? imageMenu() : tableMenu()));
      }
      return Boolean(next);
    },
  });
}

/* ---------------- Block handle (drag + menu) ---------------- */

function blockHandle(getEditor) {
  const handle = h("button", { type: "button", class: "block-handle", title: "拖动可以移动；点击转换、复制或删除", "aria-label": "块操作" }, icon("grip", 16));
  const menu = floating("block-menu");
  dismissable(menu, handle);
  let current = null; // { node, pos }
  const editor = () => getEditor();
  const run = (fn) => () => (fn(), menu.hide());

  handle.addEventListener("click", () => {
    if (!current?.node) return;
    const { node, pos } = current;
    const textual = node.isTextblock;
    menu.element.replaceChildren(
      textual ? h("p", { class: "menu-title" }, "转换为") : null,
      textual
        ? h(
            "div",
            { class: "menu-grid" },
            BLOCKS.filter((item) => ["paragraph", "h2", "h3", "bullet", "ordered", "task", "quote", "code"].includes(item.id)).map((item) => h("button", { type: "button", class: "menu-chip", title: item.desc, onclick: run(() => item.run(editor().chain().focus().setTextSelection(pos + 1)).run()) }, icon(item.icon, 14), item.label)),
          )
        : null,
      h(
        "div",
        { class: "menu-list" },
        h("button", { type: "button", class: "menu-item compact", onclick: run(() => editor().chain().insertContentAt(pos + node.nodeSize, { ...node.toJSON(), attrs: { ...node.attrs, md: null, fp: null, sid: null } }).run()) }, icon("duplicate", 15), "复制一份"),
        h("button", { type: "button", class: "menu-item compact danger", onclick: run(() => editor().chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run()) }, icon("trash", 15), "删除"),
      ),
    );
    menu.show(handle, { placement: "bottom-start" });
  });

  return DragHandle.configure({
    render: () => handle,
    onNodeChange: ({ node, editor: active }) => {
      if (!node) return (current = null);
      let pos = null;
      active.state.doc.forEach((child, offset) => {
        if (child === node) pos = offset;
      });
      current = pos == null ? null : { node, pos };
    },
  });
}

/* ---------------- Editor ---------------- */

/**
 * createEditor({ element, doc, mdx, onChange, uploadImage, uploadTo })
 * `doc` is ProseMirror JSON from parseBody; onChange(editor) fires on every content change.
 */
export function createEditor({ element, doc, mdx = false, onChange, uploadImage }) {
  let editor = null;
  const getEditor = () => editor;

  /** Picks an image from the library (or uploads one); inserts it, or hands its path to `done`. */
  const pickImage = (done) => {
    const coords = editor.view.coordsAtPos(editor.state.selection.from);
    pickAsset({
      anchor: { getBoundingClientRect: () => new DOMRect(coords.left, coords.top, 1, coords.bottom - coords.top) },
      upload: uploadImage,
      onPick: (path, alt = "") => (done ? done(path) : editor.chain().focus().insertContent({ type: "image", attrs: { src: path, alt } }).run()),
    });
  };

  const insertUploaded = async (file, pos) => {
    const path = await uploadImage?.(file);
    if (!path) return;
    const content = { type: "image", attrs: { src: path, alt: file.name.replace(/\.[^.]+$/, "") } };
    if (typeof pos === "number") editor.chain().focus().insertContentAt(pos, content).run();
    else editor.chain().focus().insertContent(content).run();
  };

  const links = linkEditor(getEditor);

  editor = new Editor({
    element,
    content: doc,
    extensions: [
      StarterKit.configure({ codeBlock: false, code: false, underline: false, link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: null, target: null } }, heading: { levels: [1, 2, 3, 4, 5, 6] } }),
      // Markdown allows code inside links and bold; TipTap's default code mark forbids other marks.
      Code.extend({ excludes: "" }),
      TaskList,
      TaskItem.configure({ nested: true }),
      CodeBlockWithMeta,
      BlockImage,
      Callout,
      RawBlock,
      RawInline,
      ...Tables,
      ...Collapsible,
      HighlightMark,
      Kbd,
      InlineMath,
      BlockMath,
      FootnoteReference,
      FootnoteDefinition,
      MdxComponent,
      BridgeAttributes,
      DocAttributes,
      Placeholder.configure({
        includeChildren: false,
        placeholder: ({ node, editor: current }) => {
          if (node.type.name === "heading") return `${["", "一", "大", "小", "四", "五", "六"][node.attrs.level]}标题`;
          if (node.type.name === "detailsSummary") return "折叠内容的标题";
          return current.isEmpty ? "从这里开始写。输入 / 插入标题、列表、图片、表格和提示块" : "输入 / 插入块";
        },
      }),
      slashMenu({ mdx, pickImage: () => pickImage() }),
      textBubble(getEditor, () => links.open()),
      linkBubble(getEditor, () => links.open()),
      componentBubble(getEditor, { pickImage }),
      blockHandle(getEditor),
      Extension.create({
        name: "craftingKeys",
        addKeyboardShortcuts() {
          return { "Mod-k": () => (links.open(), true), "Mod-e": () => this.editor.commands.toggleCode() };
        },
      }),
    ],
    editorProps: {
      attributes: { class: "prose-editor", spellcheck: "false" },
      handlePaste(view, event) {
        const file = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith("image/"));
        if (!file) return false;
        insertUploaded(file);
        return true;
      },
      handleDrop(view, event) {
        const file = [...(event.dataTransfer?.files ?? [])].find((item) => item.type.startsWith("image/"));
        if (!file) return false;
        event.preventDefault();
        insertUploaded(file, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => onChange?.(current),
  });

  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => {
    links.destroy();
    destroy();
  };
  return editor;
}

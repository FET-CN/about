// Markdown / MDX body <-> block document (ProseMirror JSON with TipTap node and mark names).
// Isomorphic: runs in Node and in the browser (Vite bundles it for the editor), so no Node APIs.
//
// Byte stability is the whole point. Rules:
// - parseBody gives every top-level block `attrs.md` (its exact source slice; not `src`, which is
//   the image node's own attr), `attrs.fp` (its fingerprint at parse time) and `attrs.sid` (its
//   original index); the doc keeps `attrs.gaps` (the exact text between top-level blocks:
//   gaps[0] before the first block, gaps[n] after the last).
// - serializeBody emits an unchanged block (fingerprint === attrs.fp) as attrs.md, and keeps the
//   original gap between two blocks that were adjacent in the original.
// - A changed container (list, quote, callout) or code block is spliced: its original source is
//   re-parsed, children are matched by fingerprint, and only the children that changed are
//   re-serialized (toggling one task rewrites one character). Everything new is written in one
//   canonical style and checked by parsing it back; when a shortcut does not parse back to the
//   same thing, the plain re-serialization is used instead.
// - Tables, footnotes, math, <mark>/<kbd>, <details> and MDX components are real nodes; anything
//   else the editor does not model becomes an atom (`rawBlock` / `rawInline`) holding its source,
//   so it survives untouched.
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkMdx from "remark-mdx";

// ---------------------------------------------------------------------------------------------
// Parsing

const processors = {};

function mdast(text, mdx) {
  const key = mdx ? "mdx" : "md";
  if (!processors[key]) {
    const p = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
    if (mdx) p.use(remarkMdx);
    processors[key] = p.freeze();
  }
  return processors[key].parse(text);
}

const KINDS = ["note", "tip", "important", "warning", "caution"];
const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i;
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const ITEM_TYPES = new Set(["listItem", "taskItem"]);
const TEXTBLOCKS = new Set(["paragraph", "heading", "detailsSummary"]);
const CELL_TYPES = new Set(["tableHeader", "tableCell"]);
const INLINE_ATOMS = new Set(["rawInline", "footnoteReference", "inlineMath"]);
// Inline HTML / JSX pairs that become marks (only when written without attributes).
const TAG_MARKS = { mark: "highlight", kbd: "kbd" };
const PROP_KINDS = ["string", "expression", "boolean"];
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

// Short Chinese names for HTML / JSX tags shown on raw atoms.
const TAG_LABELS = {
  img: "图片", picture: "图片", figure: "图片", video: "视频", audio: "音频", iframe: "嵌入", details: "折叠内容",
  summary: "折叠标题", table: "表格", br: "换行", kbd: "按键", mark: "高亮", sup: "上标", sub: "下标", u: "下划线",
  ins: "插入", del: "删除线", s: "删除线", a: "链接", abbr: "缩写", ruby: "注音", q: "引语", small: "小字",
};

function tagLabel(name, closing) {
  const zh = TAG_LABELS[name?.toLowerCase()];
  const base = zh ? `HTML ${zh}` : "HTML";
  return closing ? `${base}（结束）` : base;
}

function htmlLabel(value) {
  const text = value.trimStart();
  if (text.startsWith("<!--")) return "注释";
  const m = /^<(\/?)([A-Za-z][\w-]*)/.exec(text);
  return m ? tagLabel(m[2], m[1] === "/") : "HTML";
}

function jsxLabel(name) {
  if (!name) return "MDX 片段";
  return /^[a-z]/.test(name) && !name.includes(".") ? tagLabel(name, false) : `MDX 组件 ${name}`;
}

const isComment = (value) => /^\s*\/\*[\s\S]*\*\/\s*$/.test(value);

function blockLabel(node) {
  switch (node.type) {
    case "html": return htmlLabel(node.value);
    case "table": return "表格";
    case "definition": return "链接定义";
    case "mdxjsEsm": return /^\s*export\b/.test(node.value) ? "导出" : "导入";
    case "mdxJsxFlowElement": return jsxLabel(node.name);
    case "mdxFlowExpression": return isComment(node.value) ? "注释" : "MDX 表达式";
    case "yaml": case "toml": return "元数据";
    case "list": return "任务列表";
    default: return "Markdown";
  }
}

function inlineLabel(node) {
  switch (node.type) {
    case "image": case "imageReference": return "图片";
    case "linkReference": return "引用链接";
    case "link": return "链接";
    case "mdxJsxTextElement": return jsxLabel(node.name);
    case "mdxTextExpression": return isComment(node.value) ? "注释" : "MDX 表达式";
    default: return "Markdown";
  }
}

const lf = (text) => text.replace(/\r\n?/g, "\n");
const lineStartOf = (text, offset) => text.lastIndexOf("\n", offset - 1) + 1;
const lineEndOf = (text, offset) => {
  const i = text.indexOf("\n", offset);
  return i === -1 ? text.length : i;
};

/** Removes the container prefix (`ctx`, e.g. "> " or "  ") from continuation lines of a nested slice. */
function stripCtx(text, ctx) {
  if (!ctx || !text.includes("\n")) return text;
  return text
    .split("\n")
    .map((line, i) => {
      if (i === 0) return line;
      if (line.startsWith(ctx)) return line.slice(ctx.length);
      // Lazy or short lines: drop what is there of the prefix.
      let at = 0;
      for (const ch of ctx) {
        if (ch === ">") {
          const m = /^ {0,3}>/.exec(line.slice(at));
          if (!m) break;
          at += m[0].length;
        } else if (line[at] === " ") at++;
        else if (line[at] !== "\t") break;
        else at++;
      }
      return line.slice(at);
    })
    .join("\n");
}

const emptyParagraph = () => ({ type: "paragraph" });

const DETAILS_OPEN = /^<details(\s+open)?\s*>(?:\s*<summary>([^<]*)<\/summary>)?\s*$/i;
const DETAILS_CLOSE = /^<\/details\s*>$/i;
const HTML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** Decodes the few character references plain HTML text needs; null if it has others. */
function decodeHtmlText(text) {
  let ok = true;
  const out = text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]+);/g, (all, e) => {
    if (e[0] === "#") return String.fromCodePoint(/x/i.test(e[1]) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    if (HTML_ENTITIES[e.toLowerCase()]) return HTML_ENTITIES[e.toLowerCase()];
    ok = false;
    return all;
  });
  return ok ? out : null;
}

const escapeHtmlText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * In Markdown a collapsible is several siblings: `<details>\n<summary>…</summary>` (HTML), the
 * Markdown blocks inside, `</details>` (HTML). Joins them into one "detailsGroup" pseudo node.
 */
function groupDetails(children) {
  const out = [];
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    const m = node.type === "html" ? DETAILS_OPEN.exec(node.value) : null;
    const summary = m ? (m[2] === undefined ? "" : decodeHtmlText(m[2])) : null;
    if (summary !== null) {
      let depth = 1;
      let close = -1;
      for (let j = i + 1; j < children.length; j++) {
        const c = children[j];
        if (c.type !== "html") continue;
        depth += (c.value.match(/<details\b/gi)?.length ?? 0) - (c.value.match(/<\/details\s*>/gi)?.length ?? 0);
        if (depth <= 0) {
          if (depth === 0 && DETAILS_CLOSE.test(c.value.trim())) close = j;
          break;
        }
      }
      if (close !== -1) {
        out.push({ type: "detailsGroup", open: node, close: children[close], isOpen: !!m[1], summary, children: children.slice(i + 1, close), position: { start: node.position.start, end: children[close].position.end } });
        i = close;
        continue;
      }
    }
    out.push(node);
  }
  return out;
}

/**
 * Reads a whole `<img …>` tag (HTML or JSX). Returns its attributes with source spans, or null
 * when `text` is anything more than one img tag. Values: decoded string, null for a bare
 * attribute; JSX `{…}` values are kept only when they are a number or string literal.
 */
function readImgTag(text, jsx) {
  const m = (jsx ? /^<img(?=[\s/>])/ : /^<img(?=[\s/>])/i).exec(text);
  if (!m) return null;
  let i = m[0].length;
  const attrs = [];
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  for (;;) {
    ws();
    if (text.startsWith("/>", i) || text[i] === ">") break;
    const nm = /^[^\s"'>\/=]+/.exec(text.slice(i));
    if (!nm) return null;
    const attr = { name: nm[0], start: i, value: null, quote: "", valueStart: null, valueEnd: null };
    i += nm[0].length;
    let j = i;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] === "=") {
      i = j + 1;
      ws();
      const q = text[i];
      if (q === '"' || q === "'") {
        const close = text.indexOf(q, i + 1);
        if (close === -1) return null;
        Object.assign(attr, { quote: q, valueStart: i + 1, valueEnd: close, value: text.slice(i + 1, close) });
        i = close + 1;
      } else if (q === "{" && jsx) {
        const close = text.indexOf("}", i);
        if (close === -1) return null;
        const expr = text.slice(i + 1, close).trim();
        const lit = /^-?\d+(\.\d+)?$/.test(expr) ? expr : /^"[^"\\]*"$|^'[^'\\]*'$/.test(expr) ? expr.slice(1, -1) : null;
        if (lit === null) return null;
        Object.assign(attr, { quote: "{", valueStart: i, valueEnd: close + 1, value: lit, literal: /^["']/.test(expr) ? "string" : "number" });
        i = close + 1;
      } else {
        if (jsx) return null;
        const v = /^[^\s"'=<>`]+/.exec(text.slice(i));
        if (!v) return null;
        Object.assign(attr, { valueStart: i, valueEnd: i + v[0].length, value: v[0] });
        i += v[0].length;
      }
      if (attr.quote !== "{") {
        attr.value = decodeHtmlText(attr.value);
        if (attr.value === null) return null;
      }
    }
    attr.end = i;
    attrs.push(attr);
  }
  const closeAt = i;
  i += text.startsWith("/>", i) ? 2 : 1;
  const rest = text.slice(i);
  if (!/^\s*(<\/img\s*>)?\s*$/i.test(rest) || (jsx && rest.trim())) return null;
  const insertAt = attrs.length ? attrs[attrs.length - 1].end : m[0].length;
  return { attrs, closeAt, insertAt };
}

const IMG_KEYS = ["src", "alt", "title", "width", "height"];
const findAttr = (tag, key, jsx) => tag.attrs.find((a) => (jsx ? a.name === key : a.name.toLowerCase() === key));

/** Image attrs from a lone `<img>` tag, or null. */
function imageFromTag(text, jsx) {
  const tag = readImgTag(text.trim(), jsx);
  if (!tag) return null;
  const get = (key) => findAttr(tag, key, jsx)?.value ?? null;
  return { src: get("src") ?? "", alt: get("alt") ?? "", title: get("title") || null, width: get("width") || null, height: get("height") || null };
}

/** An attribute value in the given quoting style ("" = unquoted, "{" = JSX literal). */
function attrValue(value, quote, literal) {
  const enc = value.replace(/&(?=#?[A-Za-z0-9]+;)/g, "&amp;");
  if (quote === "{") {
    if (literal === "number" && /^-?\d+(\.\d+)?$/.test(value)) return `{${value}}`;
    return `"${enc.replace(/"/g, "&quot;")}"`;
  }
  if (quote === "'") return `'${enc.replace(/'/g, "&#39;")}'`;
  if (quote === "" && /^[^\s"'=<>`]+$/.test(enc)) return enc;
  return `"${enc.replace(/"/g, "&quot;")}"`;
}

/**
 * Rewrites only the changed src / alt / title / width / height values inside the original tag:
 * attribute order, quoting, spacing and unknown attributes stay; new ones go before the closer.
 */
function spliceImgTag(html, attrs, jsx) {
  const lead = html.length - html.trimStart().length;
  const text = html.trim();
  const tag = readImgTag(text, jsx);
  if (!tag) return null;
  const edits = [];
  let insert = "";
  for (const key of IMG_KEYS) {
    const want = attrs[key] ?? "";
    const a = findAttr(tag, key, jsx);
    if (a) {
      if ((a.value ?? "") === want) continue;
      if (!want) {
        let from = a.start;
        while (from > 0 && /\s/.test(text[from - 1])) from--;
        edits.push([from, a.end, ""]);
      } else if (a.valueStart === null) edits.push([a.start, a.end, `${a.name}=${attrValue(want, '"')}`]);
      else {
        const quoted = a.quote === '"' || a.quote === "'";
        edits.push([quoted ? a.valueStart - 1 : a.valueStart, quoted ? a.valueEnd + 1 : a.valueEnd, attrValue(want, a.quote, a.literal)]);
      }
    } else if (want) insert += ` ${key}=${attrValue(want, '"')}`;
  }
  let out = text;
  if (insert) edits.push([tag.insertAt, tag.insertAt, insert]);
  edits.sort((x, y) => y[0] - x[0]);
  for (const [from, to, value] of edits) out = out.slice(0, from) + value + out.slice(to);
  return html.slice(0, lead) + out;
}

const topLevel = (tree, mdx) => (mdx ? tree.children : groupDetails(tree.children));

function textNode(text, marks) {
  const node = { type: "text", text };
  if (marks.length) node.marks = marks.map((m) => ({ ...m }));
  return node;
}

function atom(type, attrs, marks) {
  const node = { type, attrs };
  if (marks.length) node.marks = marks.map((m) => ({ ...m }));
  return node;
}

function withMark(marks, mark) {
  if (marks.some((m) => m.type === mark.type)) return marks;
  return sortMarks([...marks, mark]);
}

/**
 * mdast -> ProseMirror JSON. With `track`, records source positions of every block node it
 * creates (used by the splice serializer); synthesized nodes (e.g. the empty paragraph a list
 * item needs) have no entry.
 */
class Converter {
  constructor(text, mdx, track = false) {
    this.text = text;
    this.mdx = mdx;
    this.info = track ? new Map() : null;
  }

  slice(node) {
    // Nodes made by mdast transforms (GFM autolinks) can lack positions.
    if (!node.position) return node.value ?? "";
    return this.text.slice(node.position.start.offset, node.position.end.offset);
  }

  record(pm, data) {
    if (this.info && pm) this.info.set(pm, data);
    return pm;
  }

  blocks(children, ctx, inItem = false) {
    const out = [];
    (this.mdx ? children : groupDetails(children)).forEach((child, i) => {
      const pm = this.block(child, ctx, inItem && i === 0);
      if (pm) out.push(pm);
    });
    return out;
  }

  block(node, ctx, firstInItem = false) {
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    let pm;
    switch (node.type) {
      case "paragraph": {
        const only = node.children.length === 1 && node.children[0].type === "image" ? node.children[0] : null;
        // A list item must start with a paragraph (TipTap schema), so an image there stays inline.
        // A tag spread over several lines (or followed by </img>) is inline HTML alone in a paragraph.
        const onlyHtml = node.children.length && node.children.every((c) => c.type === "html" || (c.type === "text" && !c.value.trim()));
        const tagHtml = onlyHtml ? lf(stripCtx(this.slice(node), ctx)) : null;
        const tagImg = tagHtml && !firstInItem ? imageFromTag(tagHtml, false) : null;
        if (only && !firstInItem) pm = { type: "image", attrs: { src: only.url ?? "", alt: only.alt ?? "", title: only.title ?? null, width: null, height: null, html: null } };
        else if (tagImg) pm = { type: "image", attrs: { ...tagImg, html: tagHtml } };
        else pm = this.textblock("paragraph", null, node.children, ctx);
        break;
      }
      case "heading":
        pm = this.textblock("heading", { level: node.depth }, node.children, ctx);
        break;
      case "thematicBreak":
        pm = { type: "horizontalRule" };
        break;
      case "code": {
        pm = { type: "codeBlock", attrs: { language: node.lang || null, meta: node.meta || null } };
        const value = lf(node.value ?? "");
        if (value) pm.content = [{ type: "text", text: value }];
        break;
      }
      case "math":
        pm = { type: "blockMath", attrs: { latex: lf(node.value ?? "") } };
        break;
      case "blockquote":
        return this.quote(node, ctx);
      case "list":
        if (node.children.length) return this.list(node, ctx);
        pm = this.raw(node, ctx);
        break;
      case "table":
        return this.table(node, ctx) ?? this.record(this.raw(node, ctx), { start, end, ctx });
      case "footnoteDefinition": {
        const childCtx = ctx + "    ";
        const content = this.blocks(node.children, childCtx);
        if (!content.length) content.push(emptyParagraph());
        return this.record({ type: "footnoteDefinition", attrs: { label: node.label ?? node.identifier }, content }, { start, end, ctx, childCtx });
      }
      case "detailsGroup":
        return this.details(node, ctx, node.isOpen, node.summary ? [{ type: "text", text: lf(node.summary) }] : [], node.children, node.open.position.end.offset);
      case "html":
      case "mdxJsxFlowElement": {
        // A block that is exactly one <img …> tag is an image; its tag text is kept for splicing.
        const isJsx = node.type === "mdxJsxFlowElement";
        const html = lf(stripCtx(this.slice(node), ctx));
        const img = (!isJsx || (node.name === "img" && !node.children.length)) && imageFromTag(html, isJsx);
        if (img) pm = { type: "image", attrs: { ...img, html } };
        else if (isJsx) {
          pm = this.jsxFlow(node, ctx);
          if (pm) return pm;
          pm = this.raw(node, ctx);
        } else pm = this.raw(node, ctx);
        break;
      }
      default:
        pm = this.raw(node, ctx);
    }
    return this.record(pm, { start, end, ctx });
  }

  raw(node, ctx) {
    return { type: "rawBlock", attrs: { source: lf(stripCtx(this.slice(node), ctx)), label: blockLabel(node) } };
  }

  /** GFM table; null when rows have more cells than the header (not a rectangle). */
  table(node, ctx) {
    const rows = node.children;
    const cols = rows[0]?.children.length ?? 0;
    if (!cols || rows.some((row) => row.children.length > cols)) return null;
    const align = node.align ?? [];
    const content = rows.map((row, r) => {
      const cells = [];
      for (let c = 0; c < cols; c++) {
        const cell = row.children[c];
        const inline = cell ? this.inlines(cell.children, ctx, []) : [];
        const paragraph = inline.length ? { type: "paragraph", content: inline } : emptyParagraph();
        const pm = { type: r === 0 ? "tableHeader" : "tableCell", attrs: { colspan: 1, rowspan: 1, colwidth: null, align: align[c] ?? null }, content: [paragraph] };
        if (cell) this.record(pm, this.cellSpan(cell, c === row.children.length - 1));
        cells.push(pm);
      }
      return this.record({ type: "tableRow", content: cells }, { start: row.position.start.offset, end: row.position.end.offset, ctx, cells: row.children.length });
    });
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    const headEnd = rows[0].position.end.offset;
    return this.record({ type: "table", content }, { start, end, ctx, delim: [headEnd, rows[1] ? rows[1].position.start.offset : end] });
  }

  /** A cell's span starts at its leading pipe; `cs`..`ce` is the trimmed content. */
  cellSpan(cell, last) {
    const S = this.text;
    const start = cell.position.start.offset;
    const end = cell.position.end.offset;
    let cs = start;
    let ce = end;
    if (S[cs] === "|") cs++;
    while (cs < ce && (S[cs] === " " || S[cs] === "\t")) cs++;
    if (last && ce > cs && S[ce - 1] === "|" && S[ce - 2] !== "\\") ce--;
    while (ce > cs && (S[ce - 1] === " " || S[ce - 1] === "\t")) ce--;
    return { start, end, cs, ce };
  }

  details(node, ctx, open, summary, kids, openEnd) {
    const content = this.blocks(kids, ctx);
    const body = { type: "detailsContent", content: content.length ? content : [emptyParagraph()] };
    if (kids.length) this.record(body, { start: kids[0].position.start.offset, end: kids[kids.length - 1].position.end.offset, ctx, childCtx: ctx });
    const head = summary.length ? { type: "detailsSummary", content: summary } : { type: "detailsSummary" };
    const pm = { type: "details", attrs: { open }, content: [head, body] };
    return this.record(pm, { start: node.position.start.offset, end: node.position.end.offset, ctx, openEnd });
  }

  /** MDX: <details> (with <summary>) and components become nodes; other JSX stays raw. */
  jsxFlow(node, ctx) {
    const attrs = node.attributes ?? [];
    if (attrs.some((a) => a.type !== "mdxJsxAttribute")) return null;
    if (node.name === "details") {
      if (attrs.some((a) => a.name !== "open" || a.value != null)) return null;
      let kids = node.children;
      let summary = [];
      let openEnd = this.openTagEnd(node);
      const first = kids[0];
      const only = first?.type === "paragraph" && first.children.length === 1 ? first.children[0] : null;
      if (only?.type === "mdxJsxTextElement" && only.name === "summary" && !only.attributes.length) {
        summary = this.inlines(only.children, ctx, []);
        openEnd = first.position.end.offset;
        kids = kids.slice(1);
      } else if (kids.some((k) => k.type === "paragraph" && k.children.some((c) => c.type === "mdxJsxTextElement" && c.name === "summary"))) return null;
      return this.details(node, ctx, attrs.length > 0, summary, kids, openEnd);
    }
    if (!node.name || !/^[A-Z]|\./.test(node.name)) return null;
    const props = attrs.map((a) =>
      a.value == null ? { name: a.name, value: true, kind: "boolean" } : typeof a.value === "string" ? { name: a.name, value: a.value, kind: "string" } : { name: a.name, value: a.value.value ?? "", kind: "expression" },
    );
    const selfClosing = !node.children.length && /\/\s*>$/.test(this.slice(node).trimEnd());
    const pm = { type: "mdxComponent", attrs: { name: node.name, props, selfClosing } };
    const content = this.blocks(node.children, ctx);
    if (content.length) pm.content = content;
    const propSpans = attrs.map((a) => ({ start: a.position.start.offset, end: a.position.end.offset }));
    return this.record(pm, { start: node.position.start.offset, end: node.position.end.offset, ctx, childCtx: ctx, openEnd: this.openTagEnd(node), props: propSpans });
  }

  /** Offset just after the `>` of a JSX element's opening tag. */
  openTagEnd(node) {
    const attrs = node.attributes ?? [];
    const from = attrs.length ? attrs[attrs.length - 1].position.end.offset : node.position.start.offset + 1 + (node.name?.length ?? 0);
    const i = this.text.indexOf(">", from);
    return i === -1 ? node.position.end.offset : i + 1;
  }

  textblock(type, attrs, children, ctx) {
    const pm = { type };
    if (attrs) pm.attrs = attrs;
    const content = this.inlines(children, ctx, []);
    if (content.length) pm.content = content;
    return pm;
  }

  quote(node, ctx) {
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    const childCtx = ctx + this.quoteMarker(start, ctx);
    let kids = node.children;
    let kind = null;
    const first = kids[0];
    const head = first?.type === "paragraph" ? first.children[0] : null;
    const match = head?.type === "text" ? ALERT_RE.exec(head.value) : null;
    if (match) {
      // Same reading as remark-github-blockquote-alert: the marker is dropped, text after it is body.
      kind = match[1].toLowerCase();
      let rest = head.value.slice(match[0].length);
      rest = /^[ \t]*\r?\n/.test(rest) ? rest.replace(/^[ \t]*(\r?\n)+/, "") : rest.replace(/^[ \t]+/, "");
      let inline = first.children.slice(1);
      // Text split by the autolink transform has no positions; the marker starts the paragraph.
      const contentStart = this.skipAlertMarker(first.position.start.offset + match[0].length);
      if (rest) inline = [{ type: "text", value: rest }, ...inline];
      else if (inline[0]?.type === "break") inline = inline.slice(1);
      kids = inline.length
        ? [{ ...first, children: inline, position: { start: { offset: contentStart }, end: first.position.end } }, ...kids.slice(1)]
        : kids.slice(1);
    }
    const content = this.blocks(kids, childCtx);
    if (!content.length) content.push(emptyParagraph());
    const pm = kind ? { type: "callout", attrs: { kind }, content } : { type: "blockquote", content };
    return this.record(pm, { start, end, ctx, childCtx });
  }

  /** Spaces between the container prefix and `start` when `start` begins its line's content. */
  indentBeyond(start, ctx) {
    const pre = this.text.slice(lineStartOf(this.text, start), start);
    return pre.length > ctx.length && pre.startsWith(ctx) && /^ *$/.test(pre.slice(ctx.length)) ? pre.slice(ctx.length) : "";
  }

  /** Indentation + ">" + optional space that a blockquote adds in front of its lines. */
  quoteMarker(start, ctx) {
    return this.indentBeyond(start, ctx) + (/[ \t]/.test(this.text[start + 1] ?? "") ? "> " : ">");
  }

  /** Offset of the callout body after `[!NOTE]`: same line, or the start of the next line's text. */
  skipAlertMarker(offset) {
    const text = this.text;
    while (text[offset] === " " || text[offset] === "\t") offset++;
    if (text[offset] === "\\" && /\r?\n/.test(text.slice(offset + 1, offset + 3))) offset++;
    if (text[offset] === "\r") offset++;
    if (text[offset] === "\n") {
      offset++;
      while (" \t>".includes(text[offset]) && offset < text.length) offset++;
    }
    return offset;
  }

  list(node, ctx) {
    const items = node.children;
    const isTask = (item) => typeof item.checked === "boolean";
    // "- [ ]" with nothing after it is not a task item for GFM; inside a task list, treat it as one.
    const emptyTask = (item) => {
      const p = item.children.length === 1 ? item.children[0] : null;
      return item.checked == null && p?.type === "paragraph" && p.children.length === 1 && p.children[0].type === "text" && /^\[[ xX]\]$/.test(p.children[0].value);
    };
    let type;
    if (items.some(isTask)) {
      if (node.ordered || !items.every((item) => isTask(item) || emptyTask(item))) {
        const pm = { type: "rawBlock", attrs: { source: lf(stripCtx(this.slice(node), ctx)), label: "任务列表" } };
        return this.record(pm, { start: node.position.start.offset, end: node.position.end.offset, ctx });
      }
      type = "taskList";
    } else type = node.ordered ? "orderedList" : "bulletList";
    const content = items.map((item) => this.item(item, ctx, type, emptyTask(item)));
    const pm = { type, content };
    if (type === "orderedList") pm.attrs = { start: node.start ?? 1 };
    return this.record(pm, { start: node.position.start.offset, end: node.position.end.offset, ctx, childCtx: ctx + this.indentBeyond(items[0].position.start.offset, ctx) });
  }

  item(node, ctx, listType, emptyTask) {
    const start = node.position.start.offset;
    const line = this.text.slice(start, lineEndOf(this.text, start)).replace(/\r$/, "");
    const m = /^([-*+]|\d{1,9}[.)])([ \t]*)/.exec(line) ?? ["", "-", " "];
    // Content column relative to the marker: marker + 1..4 spaces (5+ means indented code: 1).
    const spaces = m[2].replace(/\t/g, "    ").length;
    const width = m[0].length === line.length || spaces > 4 || spaces === 0 ? m[1].length + 1 : m[1].length + spaces;
    const childCtx = ctx + this.indentBeyond(start, ctx) + " ".repeat(width);
    const kids = emptyTask ? [] : node.children;
    const content = this.blocks(kids, childCtx, true);
    if (content[0]?.type !== "paragraph") content.unshift(emptyParagraph());
    let pm;
    if (listType === "taskList") {
      const checked = emptyTask ? /x/i.test(node.children[0].children[0].value) : node.checked === true;
      pm = { type: "taskItem", attrs: { checked }, content };
    } else pm = { type: "listItem", content };
    return this.record(pm, { start, end: node.position.end.offset, ctx, childCtx, width });
  }

  inlines(nodes, ctx, marks) {
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      switch (node.type) {
        case "text":
          if (node.value) out.push(textNode(lf(node.value), marks));
          break;
        case "emphasis":
          out.push(...this.inlines(node.children, ctx, withMark(marks, { type: "italic" })));
          break;
        case "strong":
          out.push(...this.inlines(node.children, ctx, withMark(marks, { type: "bold" })));
          break;
        case "delete":
          out.push(...this.inlines(node.children, ctx, withMark(marks, { type: "strike" })));
          break;
        case "inlineCode":
          if (node.value) out.push(textNode(lf(node.value), withMark(marks, { type: "code" })));
          break;
        case "link":
          if (node.children.length && !marks.some((m) => m.type === "link")) {
            const link = { type: "link", attrs: { href: node.url ?? "", title: node.title ?? null } };
            out.push(...this.inlines(node.children, ctx, withMark(marks, link)));
          } else out.push(this.rawInline(this.slice(node), ctx, inlineLabel(node), marks));
          break;
        case "break":
          out.push({ type: "hardBreak" });
          break;
        case "footnoteReference":
          out.push(atom("footnoteReference", { label: node.label ?? node.identifier }, marks));
          break;
        case "inlineMath":
          out.push(atom("inlineMath", { latex: lf(node.value ?? "") }, marks));
          break;
        case "mdxJsxTextElement":
          if (TAG_MARKS[node.name] && !node.attributes.length && node.children.length) out.push(...this.inlines(node.children, ctx, withMark(marks, { type: TAG_MARKS[node.name] })));
          else out.push(this.rawInline(this.slice(node), ctx, inlineLabel(node), marks));
          break;
        case "html": {
          // An element written as open tag … close tag: <mark>/<kbd> become marks, others one atom.
          const close = this.closingTag(nodes, i);
          const endNode = nodes[close];
          const tag = /^<(mark|kbd)>$/.exec(node.value)?.[1];
          if (tag && close > i + 1) {
            out.push(...this.inlines(nodes.slice(i + 1, close), ctx, withMark(marks, { type: TAG_MARKS[tag] })));
            i = close;
            break;
          }
          const source = this.text.slice(node.position.start.offset, endNode.position.end.offset);
          const m = /^<(\/?)([A-Za-z][\w-]*)/.exec(node.value);
          const label = node.value.startsWith("<!--") ? "注释" : m ? tagLabel(m[2], m[1] === "/") : "HTML";
          out.push(this.rawInline(source, ctx, label, marks));
          i = close;
          break;
        }
        default:
          out.push(this.rawInline(this.slice(node), ctx, inlineLabel(node), marks));
      }
    }
    return out;
  }

  rawInline(source, ctx, label, marks) {
    return atom("rawInline", { source: lf(stripCtx(source, ctx)), label }, marks);
  }

  closingTag(nodes, i) {
    const m = /^<([A-Za-z][\w-]*)(?:\s[^>]*)?>$/s.exec(nodes[i].value);
    if (!m || VOID_TAGS.has(m[1].toLowerCase()) || nodes[i].value.endsWith("/>")) return i;
    const name = m[1].toLowerCase();
    let depth = 0;
    for (let j = i + 1; j < nodes.length; j++) {
      if (nodes[j].type !== "html") continue;
      const t = /^<(\/?)([A-Za-z][\w-]*)/.exec(nodes[j].value);
      if (!t || t[2].toLowerCase() !== name) continue;
      if (!t[1]) depth++;
      else if (depth === 0) return j;
      else depth--;
    }
    return i;
  }
}

/**
 * Parses a post body into the block document.
 * Every top-level block carries attrs `md`, `fp`, `sid`; the doc carries `attrs.gaps`.
 * An MDX body that does not compile becomes one rawBlock (and `attrs.error` says why).
 */
export function parseBody(source, { mdx = false } = {}) {
  const text = typeof source === "string" ? source : "";
  let tree;
  let error = null;
  try {
    tree = mdast(text, mdx);
  } catch (err) {
    error = String(err?.reason ?? err?.message ?? err);
  }
  const conv = new Converter(text, mdx);
  const spans = [];
  if (tree) {
    for (const node of topLevel(tree, mdx)) {
      let start = node.position.start.offset;
      const end = node.position.end.offset;
      // Start at the line start so the slice re-parses on its own the same way.
      const ls = lineStartOf(text, start);
      const prevEnd = spans.length ? spans[spans.length - 1].end : 0;
      if (ls >= prevEnd && /^[ \t]*$/.test(text.slice(ls, start))) start = ls;
      spans.push({ start, end, node });
    }
  } else {
    const m = /\S[\s\S]*\S|\S/.exec(text);
    if (m) spans.push({ start: m.index, end: m.index + m[0].length, raw: "MDX 语法错误" });
  }

  // Text between blocks should be blank; anything else is kept as its own raw block.
  const blocks = [];
  let at = 0;
  const pushRaw = (start, end, label) => blocks.push({ start, end, pm: { type: "rawBlock", attrs: { source: lf(text.slice(start, end)), label } } });
  for (const span of spans) {
    const between = text.slice(at, span.start);
    if (/\S/.test(between)) {
      const lead = between.length - between.replace(/^\s+/, "").length;
      const trail = between.length - between.replace(/\s+$/, "").length;
      pushRaw(lineStartOf(text, at + lead), lineEndOf(text, span.start - trail - 1), "Markdown");
    }
    if (span.raw) pushRaw(span.start, span.end, span.raw);
    else blocks.push({ start: span.start, end: span.end, pm: conv.block(span.node, "") });
    at = span.end;
  }

  const gaps = [];
  let prev = 0;
  blocks.forEach((b, sid) => {
    gaps.push(text.slice(prev, b.start));
    const src = text.slice(b.start, b.end);
    b.pm.attrs = { ...(b.pm.attrs ?? {}), md: src, fp: fingerprint(b.pm), sid };
    prev = b.end;
  });
  gaps.push(text.slice(prev));
  const doc = { type: "doc", attrs: { gaps }, content: blocks.map((b) => b.pm) };
  if (error) doc.attrs.error = error;
  return doc;
}

// ---------------------------------------------------------------------------------------------
// Normalization and fingerprints

// Outermost first. HTML-tag marks sit outside emphasis: <mark>**x**</mark> always parses, while
// **<mark>x</mark>** fails next to CJK letters (the * run touches punctuation).
const MARK_ORDER = ["link", "highlight", "kbd", "bold", "italic", "strike", "code"];
const EMPHASIS = ["bold", "italic", "strike"];

function sortMarks(marks) {
  return [...marks].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
}

const str = (v, fallback = "") => (v == null ? fallback : String(v));
const strOrNull = (v) => (v == null || v === "" ? null : String(v));

function normMarks(marks) {
  const out = [];
  for (const mark of marks ?? []) {
    if (!MARK_ORDER.includes(mark?.type) || out.some((m) => m.type === mark.type)) continue;
    out.push(mark.type === "link" ? { type: "link", attrs: { href: str(mark.attrs?.href), title: strOrNull(mark.attrs?.title) } } : { type: mark.type });
  }
  return sortMarks(out);
}

function normAttrs(node) {
  const a = node.attrs ?? {};
  switch (node.type) {
    case "heading": return { level: Math.min(6, Math.max(1, Math.trunc(Number(a.level)) || 1)) };
    case "orderedList": {
      const n = Math.trunc(Number(a.start ?? 1));
      return { start: Number.isFinite(n) && n >= 0 ? n : 1 };
    }
    case "taskItem": return { checked: a.checked === true || a.checked === "true" };
    case "callout": {
      const kind = str(a.kind, "note").toLowerCase();
      return { kind: KINDS.includes(kind) ? kind : "note" };
    }
    case "codeBlock": return { language: strOrNull(a.language), meta: strOrNull(a.meta) };
    case "image": return { src: str(a.src), alt: str(a.alt), title: strOrNull(a.title), width: strOrNull(a.width), height: strOrNull(a.height) };
    case "rawBlock": return { source: lf(str(a.source)) };
    case "rawInline": return { source: lf(str(a.source)) };
    case "footnoteReference": case "footnoteDefinition": return { label: str(a.label) };
    case "inlineMath": case "blockMath": return { latex: lf(str(a.latex)) };
    case "tableHeader": case "tableCell": return { align: ["left", "center", "right"].includes(a.align) ? a.align : null };
    case "details": return { open: a.open === true || a.open === "true" };
    case "mdxComponent": return { name: str(a.name), props: normProps(a.props), selfClosing: a.selfClosing === true };
    default: return null;
  }
}

function normProps(props) {
  return (Array.isArray(props) ? props : []).map((p) => {
    const kind = PROP_KINDS.includes(p?.kind) ? p.kind : "string";
    return { name: str(p?.name), value: kind === "boolean" ? true : str(p?.value), kind };
  });
}

/** A table cell's inline content (TipTap may hold several paragraphs; Markdown has one line). */
function cellInline(cell) {
  const out = [];
  for (const block of cell.content ?? []) {
    if (out.length && block.content?.length) out.push({ type: "text", text: " " });
    out.push(...(block.content ?? []));
  }
  return out;
}

const textOf = (node) => (node.content ?? []).map((c) => (c.type === "text" ? c.text ?? "" : c.type === "hardBreak" ? "\n" : textOf(c))).join("");
const isCode = (item) => item.marks?.some((m) => m.type === "code");
const marksKey = (marks) => JSON.stringify(marks ?? []);
const hasMark = (item, type) => item.marks?.some((m) => m.type === type) ?? false;

/**
 * Inline content -> canonical flat list of text / hardBreak / atom items (atoms carry their
 * Markdown in `md`). `heading` = single-line content (headings, table cells, summaries).
 */
function normInline(content, heading) {
  let items = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (node?.type === "text") {
        const marks = normMarks(node.marks);
        let text = lf(str(node.text));
        if (marks.some((m) => m.type === "code")) text = text.replace(/\n/g, " ");
        else text = text.replace(/[ \t]*\n[ \t]*/g, heading ? " " : "\n");
        if (text) items.push({ type: "text", text, marks });
      } else if (node?.type === "hardBreak") {
        items.push(heading ? { type: "text", text: " ", marks: [] } : { type: "hardBreak" });
      } else if (INLINE_ATOMS.has(node?.type)) {
        const attrs = normAttrs(node);
        // A formula in a single-line context: a line break is just TeX whitespace.
        if (heading && node.type === "inlineMath") attrs.latex = attrs.latex.replace(/\n/g, " ");
        items.push({ type: "atom", node: node.type, attrs, md: atomMd(node.type, attrs), marks: normMarks(node.marks) });
      } else if (node?.content) walk(node.content);
    }
  };
  walk(content);
  for (let pass = 0; pass < 8; pass++) {
    const before = JSON.stringify(items);
    items = mergeTexts(items);
    for (const it of items) if (it.type === "text" && !isCode(it)) it.text = it.text.replace(/[ \t]*\n[ \t]*/g, heading ? " " : "\n");
    // Whitespace at the block edges and around hard breaks is not representable.
    const trimAt = (i, side) => {
      const it = items[i];
      if (it?.type === "hardBreak" && (i === 0 || i === items.length - 1)) items.splice(i, 1);
      else if (it?.type === "text" && !isCode(it)) it.text = side === "start" ? it.text.replace(/^[ \t\n]+/, "") : it.text.replace(/[ \t\n]+$/, "");
    };
    trimAt(0, "start");
    trimAt(items.length - 1, "end");
    for (let i = 0; i < items.length; i++) {
      if (items[i].type !== "hardBreak") continue;
      if (items[i - 1]?.type === "text" && !isCode(items[i - 1])) items[i - 1].text = items[i - 1].text.replace(/[ \t\n]+$/, "");
      if (items[i + 1]?.type === "text" && !isCode(items[i + 1])) items[i + 1].text = items[i + 1].text.replace(/^[ \t\n]+/, "");
    }
    items = items.filter((it) => it.type !== "text" || it.text);
    // Emphasis cannot start or end with whitespace in Markdown: move it outside the mark.
    for (const type of EMPHASIS) items = peel(items, type, (ch) => /\s/.test(ch));
    if (JSON.stringify(items) === before) break;
  }
  return items;
}

function mergeTexts(items) {
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.type === "text" && last?.type === "text" && marksKey(last.marks) === marksKey(it.marks)) last.text += it.text;
    else if (it.type === "text" && !it.text) continue;
    else out.push(it.type === "text" ? { ...it, marks: it.marks } : it);
  }
  return out;
}

const charClass = (ch) => (ch == null || /\s/.test(ch) ? "space" : /[\p{P}\p{S}]/u.test(ch) ? "punct" : "word");

/** Boundary chars of an item as Markdown sees them (code spans start with a backtick, etc.). */
function firstChar(it) {
  if (!it) return null;
  if (it.type === "hardBreak") return "\n";
  if (it.type === "atom") return it.md[0];
  return isCode(it) ? "`" : it.text[0];
}
function lastChar(it) {
  if (!it) return null;
  if (it.type === "hardBreak") return "\n";
  if (it.type === "atom") return it.md[it.md.length - 1];
  return isCode(it) ? "`" : it.text[it.text.length - 1];
}

/**
 * Moves characters at the edges of each `type` run outside the mark while `test(ch, outside)`
 * says so. Text is split char by char; whole atoms / code spans lose the mark.
 */
function peel(items, type, test) {
  items = items.map((it) => ({ ...it }));
  const without = (it) => ({ ...it, marks: it.marks.filter((m) => m.type !== type) });
  for (let guard = 0; guard < 10000; guard++) {
    let changed = false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.type === "hardBreak" || !hasMark(it, type)) continue;
      const runStart = !hasMark(items[i - 1] ?? {}, type);
      const runEnd = !hasMark(items[i + 1] ?? {}, type);
      if (runStart && test(firstChar(it), lastChar(items[i - 1]), "start")) {
        if (it.type === "text" && !isCode(it) && it.text.length > 1) {
          items.splice(i, 1, { type: "text", text: it.text[0], marks: without(it).marks }, { ...it, text: it.text.slice(1) });
        } else items[i] = without(it);
        changed = true;
        break;
      }
      if (runEnd && test(lastChar(it), firstChar(items[i + 1]), "end")) {
        if (it.type === "text" && !isCode(it) && it.text.length > 1) {
          items.splice(i, 1, { ...it, text: it.text.slice(0, -1) }, { type: "text", text: it.text.slice(-1), marks: without(it).marks });
        } else items[i] = without(it);
        changed = true;
        break;
      }
    }
    if (!changed) break;
    items = mergeTexts(items);
  }
  return mergeTexts(items);
}

function inlineJson(items) {
  return items.map((it) => {
    if (it.type === "hardBreak") return { type: "hardBreak" };
    const out = it.type === "text" ? { type: "text", text: it.text } : { type: it.node, attrs: it.attrs };
    if (it.marks.length) out.marks = it.marks;
    return out;
  });
}

/**
 * Canonical form of a node: only the modeled attrs (md/fp/sid and anything TipTap adds are
 * dropped), merged text, canonical mark order, whitespace Markdown cannot express removed,
 * empty paragraphs dropped from containers. Two nodes with the same normal form serialize alike.
 */
export function normalize(node) {
  if (!node || typeof node !== "object") return null;
  const out = { type: str(node.type) };
  const attrs = normAttrs(node);
  if (attrs) out.attrs = attrs;
  if (node.type === "codeBlock") {
    const text = lf(textOf(node));
    if (text) out.text = text;
  } else if (TEXTBLOCKS.has(node.type)) {
    const content = inlineJson(normInline(node.content, node.type !== "paragraph"));
    if (content.length) out.content = content;
  } else if (CELL_TYPES.has(node.type)) {
    const content = inlineJson(normInline(cellInline(node), true));
    if (content.length) out.content = [{ type: "paragraph", content }];
  } else if (["rawBlock", "horizontalRule", "image", "blockMath"].includes(node.type)) {
    // atoms
  } else if (node.type === "table") {
    // Markdown knows a header row and one alignment per column (the header cell's).
    const rows = (node.content ?? []).filter((r) => r?.type === "tableRow");
    const aligns = (rows[0]?.content ?? []).map((c) => normAttrs({ type: "tableCell", attrs: c?.attrs }).align);
    const content = rows.map((row, r) => ({
      type: "tableRow",
      content: (row.content ?? []).map((cell, c) => normalize({ ...cell, type: r === 0 ? "tableHeader" : "tableCell", attrs: { align: aligns[c] ?? null } })),
    }));
    if (content.length) out.content = content;
  } else if (Array.isArray(node.content)) {
    const content = node.content.map(normalize).filter((c) => c && !(c.type === "paragraph" && !c.content));
    if (content.length) out.content = content;
  }
  // "Self-closing" only means something for a component without children.
  if (node.type === "mdxComponent" && out.content) out.attrs.selfClosing = false;
  return out;
}

// cyrb53-style string hash, two seeds -> 106 bits as hex.
function hash(text, seed) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** Stable hash of a node's normalized content (never md/fp/sid or unknown attrs). */
export function fingerprint(node) {
  const json = JSON.stringify(normalize(node));
  return hash(json, 0) + hash(json, 0x9e3779b9);
}

// ---------------------------------------------------------------------------------------------
// Writing Markdown (canonical style for changed / new content)

const isWs = (ch) => ch != null && /\s/.test(ch);
const isWord = (ch) => charClass(ch) === "word";
const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY_RE = /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});/;

/** Prefixes lines: `first` on line 1, `rest` on the others (trimmed on blank lines). */
function prefixLines(text, first, rest) {
  return text
    .split("\n")
    .map((line, i) => {
      const p = i ? rest : first;
      return line === "" ? p.trimEnd() : p + line;
    })
    .join("\n");
}

function escapeTitle(title) {
  return title.replace(/["\\]/g, "\\$&").replace(/&(?=#?\w+;)/g, "\\&");
}

function balancedParens(url) {
  let depth = 0;
  for (const ch of url) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

function destination(url) {
  if (url === "") return "";
  if (/[\s<>]/.test(url) || !balancedParens(url)) return "<" + url.replace(/[\\<>]/g, "\\$&").replace(/\n/g, "") + ">";
  return url.replace(/\\/g, "\\\\").replace(/&(?=#?\w+;)/g, "\\&");
}

const linkTail = (href, title) => "](" + destination(href) + (title ? ` "${escapeTitle(title)}"` : "") + ")";

function codeSpan(text) {
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const fence = "`".repeat(n);
  const pad = /^`|`$/.test(text) || (/^ /.test(text) && / $/.test(text) && /[^ ]/.test(text));
  return fence + (pad ? ` ${text} ` : text) + fence;
}

/** `$…$` with a run of dollars the formula does not contain (same rules as code spans). */
function mathSpan(latex) {
  const runs = new Set((latex.match(/\$+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const fence = "$".repeat(n);
  const pad = /^\$|\$$/.test(latex) || (/^ /.test(latex) && / $/.test(latex) && /[^ ]/.test(latex));
  return fence + (pad ? ` ${latex} ` : latex) + fence;
}

/** Markdown of an inline atom. */
function atomMd(type, attrs) {
  if (type === "footnoteReference") return `[^${attrs.label}]`;
  if (type === "inlineMath") return mathSpan(attrs.latex);
  return attrs.source;
}

/**
 * Escapes one run of plain text. `c` carries the surroundings: prev / next output chars, whether
 * the run starts a line, link text, MDX, whether "$" or "]" appear elsewhere in the block.
 */
function escapeText(s, c) {
  let out = "";
  let lineStart = c.lineStart;
  let firstLine = c.firstLine;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const p = i > 0 ? s[i - 1] : c.prev;
    const n = i < s.length - 1 ? s[i + 1] : c.next;
    if (ch === "\n") {
      out += ch;
      lineStart = true;
      firstLine = false;
      continue;
    }
    if (lineStart) {
      lineStart = false;
      const nl = s.indexOf("\n", i);
      const rest = s.slice(i, nl === -1 ? s.length : nl);
      const wholeLine = nl !== -1 || c.next == null || c.next === "\n" || c.next === "\\";
      let m;
      if ((m = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(rest)) && (rest.length > m[0].length || wholeLine)) {
        out += m[1] + "\\" + m[2];
        i += m[0].length - 1;
        continue;
      }
      if (c.mdx && firstLine && (m = /^(import|export)(?=[ \t])/.exec(rest))) {
        out += m[1] === "import" ? "&#x69;" : "&#x65;";
        continue;
      }
      const lineSyntax =
        /^#{1,6}(?=[ \t]|$)/.test(rest) ||
        /^>/.test(rest) ||
        (/^[-+*](?=[ \t]|$)/.test(rest) && (rest.length > 1 || wholeLine)) ||
        (wholeLine && /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) ||
        (wholeLine && /^(?:=+|-+)[ \t]*$/.test(rest)) ||
        (wholeLine && rest.includes("|") && rest.includes("-") && /^[|:\- \t]+$/.test(rest)) ||
        /^(?:~{3,}|`{3,})/.test(rest);
      if (lineSyntax && ASCII_PUNCT.test(ch)) {
        out += "\\" + ch;
        continue;
      }
    }
    let esc = false;
    switch (ch) {
      case "\\": esc = n == null || n === "\n" || ASCII_PUNCT.test(n); break;
      case "*": esc = !(isWs(p) && isWs(n)); break;
      case "_": esc = !((isWs(p) && isWs(n)) || (isWord(p) && isWord(n))); break;
      case "~": esc = !(isWs(p) && isWs(n)); break;
      case "`": esc = true; break;
      case "[": esc = c.inLink || c.bracketAhead(i); break;
      case "]": esc = c.inLink; break;
      case "!": esc = i === s.length - 1 && c.next === "["; break;
      case "<": esc = c.mdx || (n != null && /[A-Za-z/!?]/.test(n)); break;
      case "{": case "}": esc = c.mdx; break;
      case "&": esc = ENTITY_RE.test(s.slice(i)); break;
      case "$": esc = c.dollar; break;
      case "|": esc = c.cell; break;
      case "#": esc = c.heading && i === s.length - 1 && c.next == null && /(^|[ \t])#+$/.test(s); break;
    }
    out += esc ? "\\" + ch : ch;
  }
  return out;
}

/** Can a link written as a bare URL (GFM autolink literal) come back as the same link? */
function bareUrlOk(text, href, prev, next) {
  if (text !== href && "mailto:" + text !== href) return false;
  if (text === href && !/^https?:\/\/[^\s<>]+$/i.test(href)) return false;
  if (text !== href && !/^[A-Za-z0-9._+-]+@[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/.test(text)) return false;
  if (/[?!.,:*_~'")\]]$/.test(text) || !balancedParens(text)) return false;
  return (prev == null || isWs(prev)) && (next == null || isWs(next));
}

/**
 * Inline items -> Markdown. Returns { text, check } where `check` has every atom replaced by "%"
 * (an inert punctuation char) so the result can be parsed back without its context.
 * `heading` = single-line content; `cell` = inside a table cell (pipes escaped).
 */
function writeInline(items, o, { heading = false, bare = true, cell = false } = {}) {
  const segs = [];
  const stack = [];
  const markKey = (m) => (m.type === "link" ? "link:" + JSON.stringify([m.attrs.href, m.attrs.title]) : m.type);
  const runLength = (i, key) => {
    let n = 0;
    while (i + n < items.length && items[i + n].type !== "hardBreak" && (items[i + n].marks ?? []).some((m) => markKey(m) === key)) n++;
    return n;
  };
  const pipes = (text) => (cell ? text.replace(/\|/g, "\\|") : text);
  const close = (entry) => segs.push({ k: "d", s: entry.mark.type === "link" ? pipes(linkTail(entry.mark.attrs.href, entry.mark.attrs.title)) : CLOSE[entry.mark.type] });

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    // A hard break stays inside marks that continue after it; others close before it.
    const after = it.type === "hardBreak" ? (items[i + 1]?.marks ?? []).map(markKey) : null;
    const want = it.type === "hardBreak" ? stack.map((e) => e.mark).filter((m) => after.includes(markKey(m))) : (it.marks ?? []).filter((m) => m.type !== "code");
    const wantKeys = want.map(markKey);
    let keep = 0;
    while (keep < stack.length && wantKeys.includes(stack[keep].key)) keep++;
    while (stack.length > keep) close(stack.pop());
    const open = want.filter((m) => !stack.some((e) => e.key === markKey(m)));
    open.sort((a, b) => runLength(i, markKey(b)) - runLength(i, markKey(a)) || MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
    let autolink = null;
    for (const mark of open) {
      if (mark.type === "link" && open.length === 1 && it.type === "text" && !isCode(it) && runLength(i, markKey(mark)) === 1) {
        const { href } = mark.attrs;
        const prev = segs.length ? lastOut(segs[segs.length - 1]) : null;
        const next = firstChar(items[i + 1]);
        if (bare && !stack.length && !mark.attrs.title && bareUrlOk(it.text, href, prev, next)) autolink = it.text;
        else if (!o.mdx && !mark.attrs.title && it.text === href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/.test(href)) autolink = `<${href}>`;
        else if (!o.mdx && !mark.attrs.title && "mailto:" + it.text === href && /^[A-Za-z0-9._+-]+@[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/.test(it.text)) autolink = `<${it.text}>`;
        if (autolink) break;
      }
      segs.push({ k: "d", s: mark.type === "link" ? "[" : OPEN[mark.type] });
      stack.push({ key: markKey(mark), mark });
    }
    if (autolink) {
      segs.push({ k: "r", s: autolink, keep: true });
      continue;
    }
    if (it.type === "hardBreak") segs.push({ k: "b", s: "\\\n" });
    // In a cell an unescaped pipe would split the cell, even inside a formula ($|x|$ cannot be
    // written there; it comes back as \|, which the parse-back check reports).
    else if (it.type === "atom") segs.push({ k: "r", s: cell ? it.md.replace(/(^|[^\\])\|/g, "$1\\|") : it.md });
    else if (isCode(it)) segs.push({ k: "c", s: pipes(codeSpan(it.text)) });
    else segs.push({ k: "t", s: it.text, inLink: stack.some((e) => e.mark.type === "link") });
  }
  while (stack.length) close(stack.pop());

  // Escape text runs now that their neighbours are known.
  const dollar = segs.filter((s) => s.k !== "d").reduce((n, s) => n + (s.s.match(/\$/g)?.length ?? 0), 0) >= 2;
  const out = [];
  for (let j = 0; j < segs.length; j++) {
    const seg = segs[j];
    if (seg.k !== "t") {
      out.push(seg.s);
      continue;
    }
    const before = out.join("");
    const after = segs.slice(j + 1).map((s) => s.s).join("");
    const text = escapeText(seg.s, {
      prev: before ? before[before.length - 1] : null,
      next: after ? after[0] : null,
      lineStart: heading ? false : before === "" || before.endsWith("\n"),
      firstLine: !before.includes("\n"),
      inLink: seg.inLink,
      heading,
      cell,
      mdx: o.mdx,
      dollar,
      bracketAhead: (i) => seg.s.slice(i + 1).includes("]") || after.includes("]"),
    });
    out.push(text);
  }
  const text = out.join("");
  const check = segs.map((s, j) => (s.k === "r" && !s.keep ? "%" : out[j])).join("");
  return { text, check };
}

const OPEN = { bold: "**", italic: "*", strike: "~~", highlight: "<mark>", kbd: "<kbd>" };
const CLOSE = { bold: "**", italic: "*", strike: "~~", highlight: "</mark>", kbd: "</kbd>" };
const lastOut = (seg) => seg.s[seg.s.length - 1];

/**
 * Writes inline content, picking the first strategy that parses back to the same thing.
 * mode: "paragraph" | "heading" (returned with its #'s) | "cell" | "summary" (MDX <summary>).
 */
function writeTextblock(node, o, mode = node.type === "heading" ? "heading" : "paragraph") {
  const single = mode !== "paragraph";
  const items = normInline(node.content, single);
  if (!items.length) return "";
  const prefix = mode === "heading" ? "#".repeat(normAttrs(node).level) + " " : "";
  if (mode === "cell" && items.some((it) => it.type === "atom" && it.node === "inlineMath" && /(^|[^\\])\|/.test(it.attrs.latex))) {
    warn(o, "lossy", node, "表格里的公式不能含竖线 |，保存后会变成 \\|。");
  }
  const frame = FRAMES[mode];
  // Plan B moves punctuation out of emphasis where CommonMark flanking rules would not let the
  // delimiters work (typical in Chinese: 中文**“引用”**中文).
  const shrunk = () => {
    let out = items;
    for (const type of EMPHASIS) out = peel(out, type, (ch, outside) => charClass(ch) === "punct" && isWord(outside));
    return out;
  };
  let fallback = null;
  for (const plan of [{ bare: true }, { bare: false }, { bare: true, shrink: true }, { bare: false, shrink: true }]) {
    const list = plan.shrink ? shrunk() : items;
    const { text, check } = writeInline(list, o, { heading: single, bare: plan.bare, cell: mode === "cell" });
    if (plan.shrink && fallback === null) fallback = text;
    const expected = JSON.stringify(inlineJson(normInline(inlineJson(placeholders(list)), single)));
    if (inlineParsesBack(frame[0] + prefix + check + frame[1], mode, o) === expected) {
      if (plan.shrink) {
        // Moving punctuation keeps the look; a code span or atom losing its mark does not.
        const atoms = (l) => JSON.stringify(l.filter((it) => it.type === "atom" || isCode(it)).map((it) => it.marks));
        if (atoms(list) === atoms(items)) warn(o, "adjusted", node, "标点被移到了加粗、斜体或删除线外面（Markdown 的限制）。");
        else warn(o, "lossy", node, "代码或特殊内容紧挨着文字时无法加粗、斜体或删除，这部分格式会丢失。");
      }
      return prefix + text;
    }
  }
  warn(o, "lossy", node, "这段格式无法用 Markdown 准确表示，保存后会略有不同。");
  return prefix + fallback;
}

// Context a piece of inline Markdown is parsed back in, to check it.
const FRAMES = {
  paragraph: ["", ""],
  heading: ["", ""],
  cell: ["| ", " |\n| --- |"],
  summary: ["<details>\n<summary>", "</summary>\n\nx\n\n</details>"],
};

/** The inline mdast children `text` parses into for `mode`, or null if the shape is off. */
function inlineChildren(tree, mode) {
  if (tree?.children.length !== 1) return null;
  const node = tree.children[0];
  if (mode === "paragraph" || mode === "heading") return node.type === mode ? node.children : null;
  if (mode === "cell") return node.type === "table" && node.children.length === 1 && node.children[0].children.length === 1 ? node.children[0].children[0].children : null;
  const p = node.type === "mdxJsxFlowElement" && node.name === "details" ? node.children[0] : null;
  const summary = p?.type === "paragraph" && p.children.length === 1 ? p.children[0] : null;
  return summary?.type === "mdxJsxTextElement" && summary.name === "summary" ? summary.children : null;
}

/** <summary> in a .md file is plain HTML text: no Markdown inside. */
function writeSummaryMd(node, o) {
  const items = normInline(node.content, true);
  if (items.some((it) => it.type !== "text" || it.marks.length)) warn(o, "lossy", node, "Markdown 文件里折叠标题只能是纯文字，格式会丢失。");
  return escapeHtmlText(items.filter((it) => it.type === "text").map((it) => it.text).join(""));
}

function warn(o, kind, node, message) {
  o.warnings?.push({ kind, type: node.type, text: textOf(node).slice(0, 40), message });
}

function placeholders(items) {
  return mergeTexts(items.map((it) => (it.type === "atom" ? { type: "text", text: "%", marks: it.marks } : it)));
}

function inlineParsesBack(text, mode, o) {
  const children = inlineChildren(safeParse(text, o.mdx), mode);
  if (!children) return null;
  const conv = new Converter(text, o.mdx);
  return JSON.stringify(inlineJson(normInline(conv.inlines(children, "", []), mode !== "paragraph")));
}

function safeParse(text, mdx) {
  try {
    return mdast(text, mdx);
  } catch {
    return null;
  }
}

function writeImage(attrs, o) {
  const a = normAttrs({ type: "image", attrs });
  // An image written as an HTML / JSX tag keeps that tag; only changed values are rewritten.
  if (typeof attrs?.html === "string" && attrs.html.trim()) {
    const spliced = spliceImgTag(lf(attrs.html).replace(/\n+$/, ""), a, o.mdx);
    if (spliced !== null) return spliced;
  }
  // Markdown has no image size: a sized image is written as a tag.
  if (a.width || a.height) {
    const parts = [["src", a.src], ["alt", a.alt], ["width", a.width], ["height", a.height], ["title", a.title]].filter(([k, v]) => v || k === "alt");
    return "<img" + parts.map(([k, v]) => ` ${k}=${attrValue(v, '"')}`).join("") + " />";
  }
  const alt = escapeText(a.alt, { prev: "[", next: "]", lineStart: false, firstLine: false, inLink: true, mdx: o.mdx, dollar: a.alt.includes("$"), bracketAhead: () => true });
  return "![" + alt + linkTail(a.src, a.title);
}

function writeCode(node) {
  const { language, meta } = normAttrs(node);
  const value = lf(textOf(node));
  const info = (language ?? "") + (meta ? (language ? " " : "") + meta : "");
  const ch = info.includes("`") ? "~" : "`";
  let n = 3;
  for (const m of value.matchAll(ch === "`" ? /^ {0,3}(`{3,})/gm : /^ {0,3}(~{3,})/gm)) n = Math.max(n, m[1].length + 1);
  const fence = ch.repeat(n);
  return fence + info + "\n" + (value ? value + "\n" : "") + fence;
}

function writeMath(node) {
  const { latex } = normAttrs(node);
  let n = 2;
  for (const m of latex.matchAll(/^ {0,3}(\${2,})/gm)) n = Math.max(n, m[1].length + 1);
  const fence = "$".repeat(n);
  return fence + "\n" + (latex ? latex + "\n" : "") + fence;
}

function writeTable(node, o) {
  const rows = node.content ?? [];
  if (!rows.length) return "";
  const cols = Math.max(1, ...rows.map((row) => (row.content ?? []).length));
  const range = Array.from({ length: cols }, (_, c) => c);
  const line = (cells) => "| " + cells.join(" | ") + " |";
  const cell = (c) => (c ? writeTextblock({ type: c.type, content: cellInline(c) }, o, "cell") : "");
  const header = rows[0].content ?? [];
  const delims = { left: ":---", center: ":---:", right: "---:" };
  const out = [line(range.map((c) => cell(header[c]))), line(range.map((c) => delims[normAttrs({ type: "tableCell", attrs: header[c]?.attrs }).align] ?? "---"))];
  for (const row of rows.slice(1)) out.push(line(range.map((c) => cell(row.content?.[c]))));
  return out.join("\n");
}

function writeDetails(node, o) {
  const summary = (node.content ?? []).find((c) => c.type === "detailsSummary");
  const body = (node.content ?? []).find((c) => c.type === "detailsContent");
  const title = summary ? (o.mdx ? writeTextblock(summary, o, "summary") : writeSummaryMd(summary, o)) : "";
  const inner = writeBlocks(body?.content, o, "quote").text;
  return (normAttrs(node).open ? "<details open>" : "<details>") + (title ? `\n<summary>${title}</summary>` : "") + "\n\n" + (inner ? inner + "\n\n" : "") + "</details>";
}

/** One JSX attribute, with its leading space. */
function propMd(p) {
  if (p.kind === "boolean") return ` ${p.name}`;
  if (p.kind === "expression") return ` ${p.name}={${p.value}}`;
  const value = p.value.replace(/&(?=#?[A-Za-z0-9]+;)/g, "&amp;");
  if (!value.includes('"')) return ` ${p.name}="${value}"`;
  if (!value.includes("'")) return ` ${p.name}='${value}'`;
  // JSX attribute strings decode character references, like HTML.
  return ` ${p.name}="${value.replace(/"/g, "&quot;")}"`;
}

function openTag(attrs) {
  return `<${attrs.name}${attrs.props.map(propMd).join("")}`;
}

function writeComponent(node, o) {
  const a = normAttrs(node);
  const kids = writeBlocks(node.content, o, "quote").text;
  if (kids) return `${openTag(a)}>\n${kids}\n</${a.name}>`;
  return a.selfClosing ? `${openTag(a)} />` : `${openTag(a)}></${a.name}>`;
}

function writeFootnote(node, o) {
  const body = writeBlocks(node.content, o, "quote").text;
  const head = `[^${normAttrs(node).label}]:`;
  return body ? prefixLines(body, head + " ", "    ") : head;
}

const listFamily = (node) => (node.type === "orderedList" ? "ordered" : LIST_TYPES.has(node.type) ? "bullet" : null);

/** Inside a list item, can `next` follow `prev` without a blank line (which makes the list loose)? */
function needsBlank(prev, next, nextText) {
  if (prev.type !== "paragraph") return true;
  if (["codeBlock", "heading", "blockquote", "callout"].includes(next.type)) return false;
  const firstLine = nextText.split("\n")[0];
  if (next.type === "bulletList" || next.type === "taskList") return !/\s\S/.test(firstLine);
  if (next.type === "orderedList") return normAttrs(next).start !== 1 || !/\s\S/.test(firstLine);
  return true;
}

/** Fresh Markdown for a block (no container prefix; lines are relative). */
function writeBlock(node, o, alt = false) {
  switch (node.type) {
    case "paragraph":
    case "heading": {
      const s = writeTextblock(node, o);
      return node.type === "heading" && !s ? "#".repeat(normAttrs(node).level) : s;
    }
    case "codeBlock": return writeCode(node);
    case "horizontalRule": return "---";
    case "image": return writeImage(node.attrs, o);
    case "rawBlock": return lf(str(node.attrs?.source)).replace(/\n+$/, "");
    case "blockquote": {
      const body = writeBlocks(node.content, o, "quote").text;
      return prefixLines(body, "> ", "> ");
    }
    case "callout": {
      const body = writeBlocks(node.content, o, "quote").text;
      return prefixLines(`[!${normAttrs(node).kind.toUpperCase()}]` + (body ? "\n" + body : ""), "> ", "> ");
    }
    case "bulletList":
    case "orderedList":
    case "taskList": return writeList(node, o, alt);
    case "table": return writeTable(node, o);
    case "blockMath": return writeMath(node);
    case "footnoteDefinition": return writeFootnote(node, o);
    case "details": return writeDetails(node, o);
    case "mdxComponent": return writeComponent(node, o);
    default:
      if (Array.isArray(node.content)) {
        if (node.content.some((c) => c.type === "text")) return writeTextblock({ type: "paragraph", content: node.content }, o);
        return writeBlocks(node.content, o, "quote").text;
      }
      return "";
  }
}

function itemMarker(listType, index, start, alt, checked) {
  const bullet = alt ? "*" : "-";
  if (listType === "orderedList") return `${start + index}${alt ? ")" : "."}`;
  if (listType === "taskList") return `${bullet} [${checked ? "x" : " "}]`;
  return bullet;
}

function writeItem(item, marker, o) {
  const { text } = writeBlocks(item.content, o, "item");
  const width = (item.type === "taskItem" ? marker.split(" ")[0].length : marker.length) + 1;
  return text ? prefixLines(text, marker + " ", " ".repeat(width)) : marker;
}

function writeList(node, o, alt) {
  const start = node.type === "orderedList" ? normAttrs(node).start : 1;
  let loose = false;
  const items = (node.content ?? []).map((item, i) => {
    const r = writeBlocks(item.content, o, "item");
    if (r.loose) loose = true;
    const marker = itemMarker(node.type, i, start, alt, normAttrs(item)?.checked);
    const width = (node.type === "taskList" ? 1 : marker.length) + 1;
    return r.text ? prefixLines(r.text, marker + " ", " ".repeat(width)) : marker;
  });
  return items.join(loose ? "\n\n" : "\n");
}

/** Joins sibling blocks. Adjacent lists of one family alternate their marker so they stay apart. */
function writeBlocks(nodes, o, kind) {
  const parts = [];
  for (const node of nodes ?? []) {
    const prev = parts[parts.length - 1];
    const alt = !!(prev && listFamily(prev.node) && listFamily(prev.node) === listFamily(node) && !prev.alt);
    const text = writeBlock(node, o, alt);
    if (text === "") continue;
    parts.push({ node, text, alt });
  }
  let loose = false;
  let text = "";
  parts.forEach((part, i) => {
    if (i) {
      const blank = kind !== "item" || needsBlank(parts[i - 1].node, part.node, part.text);
      if (blank && kind === "item") loose = true;
      text += blank ? "\n\n" : "\n";
    }
    text += part.text;
  });
  return { text, loose };
}

// ---------------------------------------------------------------------------------------------
// Splicing: re-serialize only the changed parts of a changed container

/** Definitions the document provides, appended when a block is re-parsed on its own. */
function definitionsOf(doc) {
  const lines = new Set();
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (node.type === "footnoteDefinition") lines.add(`[^${str(node.attrs?.label)}]: x`);
      if (node.type === "rawBlock") {
        const m = /^ {0,3}\[(\^?)((?:[^\]\\]|\\.)+)\]:/.exec(str(node.attrs?.source));
        if (m) lines.add(`[${m[1]}${m[2]}]: ${m[1] ? "x" : "#"}`);
      }
      walk(node.content);
    }
  };
  walk(doc.content);
  return lines.size ? "\n\n" + [...lines].join("\n\n") : "";
}

/** Small LRU caches shared across calls: the editor serializes the same blocks again and again. */
function lru(limit) {
  const map = new Map();
  return (key, compute) => {
    if (map.has(key)) {
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    }
    const value = compute();
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
    return value;
  };
}
const fpsCache = lru(4000);
const blockCache = lru(2000);

/** Fingerprints of the top-level blocks `text` parses into (in document context). */
function blockFps(text, o) {
  return fpsCache([o.mdx, o.defs, text].join("\u0000"), () => parsedFps(text, o));
}

function parsedFps(text, o) {
  let result = null;
  const full = text + o.defs;
  const tree = safeParse(full, o.mdx);
  if (tree) {
    const conv = new Converter(full, o.mdx);
    result = topLevel(tree, o.mdx).filter((n) => n.position.start.offset < text.length).map((n) => fingerprint(conv.block(n, "")));
  }
  return result;
}

const sameList = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

/** Matches old and new children by fingerprint (LCS); unmatched runs pair up by type as edits. */
function align(oldKids, newKids) {
  const a = oldKids.map(fingerprint);
  const b = newKids.map(fingerprint);
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const entries = [];
  let dels = [];
  let ins = [];
  const flush = () => {
    let from = 0;
    for (const j of ins) {
      const k = dels.findIndex((d, idx) => idx >= from && oldKids[d].type === newKids[j].type);
      if (k === -1) entries.push({ x: j, o: null, same: false });
      else {
        entries.push({ x: j, o: dels[k], same: false });
        from = k + 1;
      }
    }
    dels = [];
    ins = [];
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      entries.push({ x: j, o: i, same: true });
      i++;
      j++;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) ins.push(j++);
    else dels.push(i++);
  }
  flush();
  return entries;
}

class Splicer {
  constructor(S, info, o) {
    this.S = S;
    this.info = info;
    this.o = o;
  }

  fresh(node, ctx, alt = false) {
    return toEol(prefixLines(writeBlock(node, this.o, alt), "", ctx), this.o.eol);
  }

  /** Text for the span of old node `old`, rewritten to match `node`. */
  node(node, old, ctx) {
    const info = this.info.get(old);
    if (!info) return this.fresh(node, ctx);
    if (fingerprint(node) === fingerprint(old)) return this.S.slice(info.start, info.end);
    if (node.type !== old.type) return this.fresh(node, ctx);
    if (node.type === "codeBlock" || node.type === "blockMath") return this.code(node, old, info) ?? this.fresh(node, ctx);
    if (node.type === "table") return this.table(node, old, info) ?? this.fresh(node, ctx);
    if (node.type === "details") return this.details(node, old, info) ?? this.fresh(node, ctx);
    if (node.type === "mdxComponent") return this.component(node, old, info) ?? this.fresh(node, ctx);
    if (node.type === "footnoteDefinition") return this.container(node, old, info, "quote");
    if (LIST_TYPES.has(node.type)) return this.container(node, old, info, "list") ?? this.fresh(node, ctx);
    if (node.type === "blockquote" || node.type === "callout") return this.container(node, old, info, "quote") ?? this.fresh(node, ctx);
    return this.fresh(node, ctx);
  }

  /** Keeps the original fence lines (```py title="x.py", $$) when only the code / formula changed. */
  code(node, old, info) {
    const a = normAttrs(node);
    const b = normAttrs(old);
    if (node.type === "codeBlock" && (a.language !== b.language || a.meta !== b.meta)) return null;
    const lines = this.S.slice(info.start, info.end).split(/\r?\n/);
    const fm = /^(`{3,}|~{3,}|\${2,})/.exec(lines[0]);
    if (!fm || lines.length < 2) return null;
    const fence = `\\${fm[1][0]}{${fm[1].length},}`;
    const value = node.type === "codeBlock" ? lf(textOf(node)) : a.latex;
    if (new RegExp(`^ {0,3}${fence}[ \\t]*$`, "m").test(value)) return null;
    const last = lines[lines.length - 1];
    const closed = new RegExp(`^[ \\t>]*${fence}[ \\t]*$`).test(last);
    const body = value ? prefixLines(value, info.ctx, info.ctx) + "\n" : "";
    return toEol(lines[0] + "\n" + body + (closed ? last : info.ctx + fm[1]), this.o.eol);
  }

  /** Tables: keeps the delimiter row and untouched rows; rewrites only changed cells. */
  table(node, old, info) {
    const S = this.S;
    const nl = this.o.eol;
    const nRows = node.content ?? [];
    const oRows = old.content ?? [];
    const width = (row) => (row.content ?? []).length;
    if (!nRows.length || !oRows.length || width(nRows[0]) !== width(oRows[0]) || nRows.some((r) => width(r) !== width(nRows[0]))) return null;
    if (oRows.some((r) => !this.info.has(r))) return null;
    const aligns = (t) => JSON.stringify((normalize(t).content?.[0]?.content ?? []).map((c) => c.attrs.align));
    const headEnd = info.delim[0];
    const dStart = S.indexOf("\n", headEnd) + 1;
    const dEnd = lineEndOf(S, dStart) - (S[lineEndOf(S, dStart) - 1] === "\r" ? 1 : 0);
    let delim = S.slice(dStart, dEnd);
    if (aligns(node) !== aligns(old)) delim = info.ctx + writeTable({ type: "table", content: [nRows[0]] }, this.o).split("\n")[1];
    const fresh = (row) => toEol(writeTable({ type: "table", content: [row] }, this.o).split("\n")[0], nl);
    const rowText = (x, o) => {
      if (!o) return fresh(x);
      const span = this.info.get(o);
      if (fingerprint(x) === fingerprint(o)) return S.slice(span.start, span.end);
      return this.row(x, o, span) ?? fresh(x);
    };
    let out = rowText(nRows[0], oRows[0]) + S.slice(headEnd, dStart) + delim;
    const oBody = oRows.slice(1);
    const entries = align(oBody, nRows.slice(1));
    let prevOld = -1; // index in oBody of the previous emitted row; -1 = delimiter row
    let lastOld = null;
    for (const e of entries) {
      const o = e.o == null ? null : oBody[e.o];
      const consecutive = o && e.o === prevOld + 1;
      out += consecutive ? S.slice(prevOld === -1 ? dEnd : this.info.get(oBody[prevOld]).end, this.info.get(o).start) : nl + info.ctx;
      out += rowText(nRows[1 + e.x], o);
      prevOld = o ? e.o : Number.NaN;
      lastOld = o;
    }
    const tailFrom = lastOld === oBody[oBody.length - 1] && lastOld ? this.info.get(lastOld).end : null;
    return out + (tailFrom !== null ? S.slice(tailFrom, info.end) : "");
  }

  /** A changed row: replace the content of changed cells inside the original row text. */
  row(x, o, span) {
    const S = this.S;
    const nCells = x.content ?? [];
    const oCells = o.content ?? [];
    if (nCells.length !== oCells.length || span.cells !== oCells.length) return null;
    const edits = [];
    for (let c = 0; c < nCells.length; c++) {
      const before = JSON.stringify(normalize({ ...oCells[c], attrs: {} }).content ?? []);
      const after = JSON.stringify(normalize({ ...nCells[c], attrs: {} }).content ?? []);
      if (before === after) continue;
      const cell = this.info.get(oCells[c]);
      if (!cell) return null;
      edits.push([cell.cs, cell.ce, writeTextblock({ type: nCells[c].type, content: cellInline(nCells[c]) }, this.o, "cell")]);
    }
    let text = S.slice(span.start, span.end);
    for (const [cs, ce, value] of edits.reverse()) text = text.slice(0, cs - span.start) + value + text.slice(ce - span.start);
    return text;
  }

  /** <details>: keeps the open tag + summary unless they changed; splices the body. */
  details(node, old, info) {
    const S = this.S;
    const part = (n, type) => (n.content ?? []).find((c) => c.type === type);
    const [nSummary, nBody, oSummary, oBody] = [part(node, "detailsSummary"), part(node, "detailsContent"), part(old, "detailsSummary"), part(old, "detailsContent")];
    const bodyInfo = oBody && this.info.get(oBody);
    if (!bodyInfo || !nBody) return null;
    let head = S.slice(info.start, bodyInfo.start);
    const same = (a, b) => JSON.stringify(normalize(a ?? { type: "detailsSummary" })) === JSON.stringify(normalize(b ?? { type: "detailsSummary" }));
    if (!same(nSummary, oSummary) || normAttrs(node).open !== normAttrs(old).open) {
      const title = nSummary ? (this.o.mdx ? writeTextblock(nSummary, this.o, "summary") : writeSummaryMd(nSummary, this.o)) : "";
      const open = (normAttrs(node).open ? "<details open>" : "<details>") + (title ? this.o.eol + info.ctx + `<summary>${title}</summary>` : "");
      head = open + S.slice(info.openEnd, bodyInfo.start);
    }
    return head + this.container(nBody, oBody, bodyInfo, "quote") + S.slice(bodyInfo.end, info.end);
  }

  /** MDX component: per-prop edits keep the other props' bytes; children are spliced. */
  component(node, old, info) {
    const a = normAttrs(node);
    const b = normAttrs(old);
    if (a.name !== b.name) return null;
    const open = JSON.stringify(a.props) === JSON.stringify(b.props) ? null : this.openTag(a, b, info);
    const nKids = node.content ?? [];
    const oKids = old.content ?? [];
    if (!nKids.length && !oKids.length) {
      if (a.selfClosing !== b.selfClosing) return null;
      return (open ?? this.S.slice(info.start, info.openEnd)) + this.S.slice(info.openEnd, info.end);
    }
    if (!nKids.length || !oKids.length || !oKids.some((k) => this.info.has(k))) return null;
    const text = this.container(node, old, info, "quote");
    return open === null ? text : open + text.slice(info.openEnd - info.start);
  }

  openTag(a, b, info) {
    const S = this.S;
    const spans = info.props;
    const nameEnd = info.start + 1 + b.name.length;
    const lastEnd = spans.length ? spans[spans.length - 1].end : nameEnd;
    const closing = S.slice(lastEnd, info.openEnd);
    const used = new Set();
    const match = b.props.map((p) => {
      const k = a.props.findIndex((q, n) => !used.has(n) && q.name === p.name);
      if (k !== -1) used.add(k);
      return k;
    });
    const kept = match.filter((k) => k !== -1);
    const added = a.props.map((_, n) => n).filter((n) => !used.has(n));
    // Reordered props, or new ones in the middle: write the tag fresh.
    if (kept.some((k, i) => i && k < kept[i - 1]) || (kept.length && added.some((n) => n < kept[kept.length - 1]))) return openTag(a) + closing;
    let out = S.slice(info.start, nameEnd);
    b.props.forEach((p, i) => {
      if (match[i] === -1) return;
      const q = a.props[match[i]];
      out += S.slice(i ? spans[i - 1].end : nameEnd, spans[i].start);
      out += JSON.stringify(q) === JSON.stringify(p) ? S.slice(spans[i].start, spans[i].end) : propMd(q).slice(1);
    });
    return out + added.map((n) => propMd(a.props[n])).join("") + closing;
  }

  container(node, old, info, kind) {
    const S = this.S;
    const oldKids = old.content ?? [];
    const newKids = node.content ?? [];
    const real = oldKids.filter((k) => this.info.has(k));
    const span = (k) => this.info.get(k);
    const childCtx = info.childCtx ?? info.ctx;
    const nl = this.o.eol;
    const entries = align(oldKids, newKids).map((e) => ({ ...e, oldNode: e.o != null && this.info.has(oldKids[e.o]) ? oldKids[e.o] : null }));

    // List styling taken from the original items.
    let numbering = null;
    if (kind === "list") {
      const firstItem = real[0] ? S.slice(span(real[0]).start, span(real[0]).start + 12) : "";
      const nums = real.map((k) => Number(/^\d+/.exec(S.slice(span(k).start))?.[0]));
      const sameNumbers = nums.length > 1 && nums.every((v) => v === nums[0]);
      const start = node.type === "orderedList" ? normAttrs(node).start : 1;
      numbering = {
        bullet: /^[-*+]/.test(firstItem) ? firstItem[0] : "-",
        delim: /^\d+([.)])/.exec(firstItem)?.[1] ?? ".",
        expected: (i) => (sameNumbers ? start : start + i),
        gap: real.length > 1 ? S.slice(span(real[0]).end, span(real[1]).start) : null,
      };
    }

    const texts = [];
    let index = 0;
    for (const e of entries) {
      const x = newKids[e.x];
      let text;
      if (kind === "list") text = this.listItem(x, e.oldNode, node.type, index, numbering, childCtx);
      else text = e.oldNode ? this.node(x, e.oldNode, childCtx) : this.fresh(x, childCtx);
      index++;
      if (text === "") continue;
      texts.push({ text, entry: e, x });
    }

    // Head (marker region) and tail of the container.
    const first = real[0] ? span(real[0]) : null;
    // With no children to anchor on, new content follows the marker (on its own line for a callout).
    let head = first ? S.slice(info.start, first.start) : S.slice(info.start, info.end) + (node.type === "callout" ? nl + childCtx : " ");
    const tail = real.length ? S.slice(span(real[real.length - 1]).end, info.end) : "";
    if (node.type === "callout" && normAttrs(node).kind !== normAttrs(old).kind) head = head.replace(/\[![A-Za-z]+\]/, `[!${normAttrs(node).kind.toUpperCase()}]`);
    if (node.type === "footnoteDefinition" && normAttrs(node).label !== normAttrs(old).label) head = head.replace(/^\[\^[^\]]*\]/, `[^${normAttrs(node).label}]`);
    if (!texts.length) return (head.trimEnd() || head) + tail;

    let out = head;
    texts.forEach((t, i) => {
      if (i) {
        const prev = texts[i - 1];
        const a = prev.entry.oldNode;
        const b = t.entry.oldNode;
        const bi = b ? real.indexOf(b) : -1;
        if (a && b && real.indexOf(a) < bi && bi > 0) out += S.slice(span(real[bi - 1]).end, span(b).start);
        else if (kind === "list") out += numbering.gap ?? nl + childCtx;
        else if (kind === "item" && !needsBlank(prev.x, t.x, t.text)) out += nl + childCtx;
        else out += nl + childCtx.trimEnd() + nl + childCtx;
      }
      out += t.text;
    });
    return out + tail;
  }

  /** One list item inside a spliced list: renumbers, toggles the checkbox, splices its children. */
  listItem(x, old, listType, index, numbering, ctx) {
    const S = this.S;
    const checked = normAttrs(x)?.checked;
    const marker = () => {
      if (listType === "orderedList") return `${numbering.expected(index)}${numbering.delim}`;
      if (listType === "taskList") return `${numbering.bullet} [${checked ? "x" : " "}]`;
      return numbering.bullet;
    };
    const fresh = () => toEol(prefixLines(writeItem(x, marker(), this.o), "", ctx), this.o.eol);
    if (!old || !this.info.has(old)) return fresh();
    const info = this.info.get(old);
    let wantNumber = null;
    if (listType === "orderedList") {
      const have = /^(\d+)/.exec(S.slice(info.start))?.[1];
      if (Number(have) !== numbering.expected(index)) {
        wantNumber = String(numbering.expected(index));
        // A wider number moves the content column: write the item fresh.
        if (wantNumber.length !== have?.length) return fresh();
      }
    }
    if (wantNumber === null && fingerprint(x) === fingerprint(old)) return S.slice(info.start, info.end);
    const text = this.container(x, old, info, "item");
    let out = text;
    if (wantNumber !== null) out = out.replace(/^\d+/, wantNumber);
    if (listType === "taskList" && checked !== normAttrs(old).checked) out = out.replace(/^([-*+][ \t]+)\[[ xX]\]/, `$1[${checked ? "x" : " "}]`);
    return out;
  }
}

const SPLICED = new Set([...LIST_TYPES, "blockquote", "callout", "codeBlock", "blockMath", "table", "footnoteDefinition", "details", "mdxComponent"]);

/** Splices a changed top-level block against its original source; null when that is not possible. */
function spliceTop(node, src, o) {
  if (!SPLICED.has(node.type)) return null;
  const full = src + o.defs;
  const tree = safeParse(full, o.mdx);
  if (!tree) return null;
  const kids = topLevel(tree, o.mdx).filter((n) => n.position.start.offset < src.length);
  if (kids.length !== 1) return null;
  const conv = new Converter(full, o.mdx, true);
  const old = conv.block(kids[0], "");
  if (old.type !== node.type) return null;
  const info = conv.info.get(old);
  const splicer = new Splicer(full, conv.info, o);
  const body = splicer.node(node, old, "");
  return src.slice(0, info.start) + body + src.slice(info.end);
}

// ---------------------------------------------------------------------------------------------
// Assembling the body

function toEol(text, eol) {
  return eol === "\n" ? text : text.replace(/\r?\n/g, eol);
}

function assemble(doc, { mdx = false, warnings } = {}) {
  const gaps = Array.isArray(doc?.attrs?.gaps) ? doc.attrs.gaps.map((g) => str(g)) : null;
  const blocks = Array.isArray(doc?.content) ? doc.content : [];
  const eol = (gaps ?? []).some((g) => g.includes("\r\n")) || blocks.some((b) => str(b.attrs?.md).includes("\r\n")) ? "\r\n" : "\n";
  const o = { mdx, eol, defs: definitionsOf(doc ?? {}) };

  const parts = blocks.map((node, index) => {
    const attrs = node.attrs ?? {};
    const sid = Number.isInteger(attrs.sid) && gaps && attrs.sid < gaps.length - 1 ? attrs.sid : null;
    const src = typeof attrs.md === "string" ? attrs.md : null;
    const fp = fingerprint(node);
    if (src !== null && attrs.fp === fp) return { index, node, text: src, verbatim: true, sid, fp };
    // The output depends only on the normalized node, its original source and the context.
    const key = [mdx, eol, fp, src ?? "", o.defs].join("\u0000");
    const result = blockCache(key, () => {
      const local = { ...o, warnings: [] };
      const fresh = () => toEol(writeBlock(node, local), eol);
      let text = null;
      if (src !== null) {
        const spliced = spliceTop(node, src, local);
        if (spliced !== null) {
          const got = blockFps(spliced, local);
          if (sameList(got, [fp])) text = spliced;
          else {
            const f = fresh();
            text = sameList(got, blockFps(f, local)) ? spliced : f;
          }
        }
      }
      return { text: text ?? fresh(), warnings: local.warnings };
    });
    warnings?.push(...result.warnings);
    return { index, node, text: result.text, verbatim: false, sid, fp };
  });

  const emitted = parts.filter((p) => p.text !== "");
  const starts = new Array(blocks.length).fill(-1);
  let out = "";
  emitted.forEach((part, i) => {
    if (i === 0) out += part.sid === 0 ? gaps[0] : "";
    else {
      const prev = emitted[i - 1];
      const adjacent = prev.sid !== null && part.sid === prev.sid + 1;
      // Untouched neighbours keep their gap; one without a blank line is still checked, in case
      // the blocks came from elsewhere (pasted with their attrs) and would now run together.
      if (adjacent && prev.verbatim && part.verbatim && /\n[ \t]*\r?\n/.test(gaps[part.sid])) out += gaps[part.sid];
      else {
        const before = prev.text;
        const gap = joinGap(prev, part, adjacent ? gaps[part.sid] : null, o);
        if (prev.text !== before) out = out.slice(0, out.length - before.length) + prev.text;
        out += gap;
      }
    }
    starts[part.index] = out.length;
    out += part.text;
  });
  const last = emitted[emitted.length - 1];
  const n = gaps ? gaps.length - 1 : 0;
  let trailing;
  if (!gaps) trailing = emitted.length ? "\n" : "";
  else if (!emitted.length) trailing = gaps.length === 1 ? gaps[0] : "";
  else if (last.sid === n - 1) trailing = gaps[n];
  else if (n === 0) trailing = eol;
  else trailing = /\n$/.test(gaps[n]) || gaps[n] === undefined ? eol : "";
  // Blocks that write nothing (empty paragraphs) point at the next block's line.
  let next = out.length;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (starts[i] === -1) starts[i] = next;
    else next = starts[i];
  }
  return { text: out + trailing, starts };
}

/**
 * The gap between two emitted blocks that are not both untouched neighbours: the original gap
 * when they were neighbours, else a blank line. Checked by parsing the pair back; when the two
 * would run together (two lists of one kind, a lazy line…) the second block is rewritten.
 */
function joinGap(prev, part, original, o) {
  const blank = o.eol + o.eol;
  const fps = (text) => blockFps(text, o) ?? [];
  const ok = (gap, a, b) => sameList(blockFps(a + gap + b, o), [...fps(a), ...fps(b)]);
  if (original !== null && ok(original, prev.text, part.text)) return original;
  if (ok(blank, prev.text, part.text)) return blank;
  // Rewrite a changed side rather than an untouched one.
  const sides = part.verbatim && !prev.verbatim ? [prev, part] : [part, prev];
  const family = listFamily(prev.node);
  for (const side of sides) {
    const other = side === part ? prev : part;
    const variants = [];
    if (family && family === listFamily(part.node)) {
      const marker = /^[ \t]*([-*+]|\d{1,9}[.)])/.exec(other.text)?.[1] ?? "";
      variants.push(toEol(writeBlock(side.node, o, marker === "-" || marker.endsWith(".")), o.eol));
    }
    if (side.verbatim) variants.push(toEol(writeBlock(side.node, o), o.eol));
    for (const text of variants) {
      if (!ok(blank, side === prev ? text : prev.text, side === part ? text : part.text)) continue;
      side.text = text;
      side.verbatim = false;
      return blank;
    }
  }
  return original ?? blank;
}

/**
 * Serializes the block document back to a Markdown / MDX body. Untouched blocks and gaps come
 * back byte for byte. `warnings` (optional array) collects { kind, type, text, message } for
 * text Markdown cannot express exactly: kind "adjusted" (punctuation moved outside a mark, the
 * text is kept) or "lossy" (it will read back differently, e.g. a plain-text URL becomes a link).
 */
export function serializeBody(doc, { mdx = false, warnings } = {}) {
  return assemble(doc, { mdx, warnings }).text;
}

/** 1-based line (within the serialized body) where each top-level block of `doc` starts. */
export function blockLines(doc, { mdx = false } = {}) {
  const { text, starts } = assemble(doc, { mdx });
  const lineAt = [];
  let line = 1;
  let at = 0;
  const order = starts.map((s, i) => [s, i]).sort((a, b) => a[0] - b[0]);
  for (const [s, i] of order) {
    for (; at < s && at < text.length; at++) if (text[at] === "\n") line++;
    lineAt[i] = line;
  }
  return lineAt;
}

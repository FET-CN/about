// Markdown / MDX pipeline: GFM (tables, task lists, strikethrough, footnotes, autolinks) is built in;
// this adds heading anchors, GitHub-style alerts, math, Chinese footnote labels and code-block chrome.
import { existsSync, readFileSync } from "node:fs";
import { rehypeHeadingIds } from "@astrojs/markdown-remark";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { remarkAlert } from "remark-github-blockquote-alert";
import { rehypeLinkPreviews } from "./link-previews.mjs";
import {
  transformerMetaHighlight,
  transformerNotationDiff,
  transformerNotationFocus,
  transformerNotationHighlight,
  transformerNotationWordHighlight,
} from "@shikijs/transformers";

const svg = (paths, className) => ({
  type: "element",
  tagName: "svg",
  properties: { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", ariaHidden: "true", className },
  children: paths.map((d) => ({ type: "element", tagName: "path", properties: { d }, children: [] })),
});

/** Link icon placed after each heading's text; visible on hover / focus. */
const anchorIcon = svg(["M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1", "M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"], ["anchor-icon"]);
/** Return-to-text icon for footnote back references (an up-left hook arrow). */
const backIcon = svg(["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-1"], ["footnote-back-icon"]);

/**
 * Wraps every highlighted code block in <figure class="code-block"> with a caption bar showing
 * the file name (```py title="main.py") or the language. The copy button is added in the browser.
 */
const transformerCodeFigure = () => ({
  name: "flowecho:code-figure",
  root(root) {
    const pre = root.children.find((node) => node.type === "element" && node.tagName === "pre");
    if (!pre) return;
    const meta = this.options.meta?.__raw ?? "";
    const title = meta.match(/title=(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean);
    const lang = this.options.lang && this.options.lang !== "plaintext" && this.options.lang !== "text" ? this.options.lang : null;
    const caption = title ?? lang;
    root.children = [
      {
        type: "element",
        tagName: "figure",
        properties: { className: ["code-block"], dataLang: lang ?? undefined },
        children: [
          ...(caption
            ? [{ type: "element", tagName: "figcaption", properties: { className: [title ? "code-title" : "code-lang"] }, children: [{ type: "text", value: caption }] }]
            : []),
          pre,
        ],
      },
    ];
  },
});

const ALERT_TITLES = { note: "备注", tip: "提示", important: "重要", warning: "注意", caution: "警告" };

/** Chinese titles for GitHub alerts (> [!NOTE] …); the plugin itself only ships English ones. */
const rehypeAlertTitles = () => (tree) => {
  const visit = (node) => {
    const classes = node.properties?.className ?? [];
    if (node.type === "element" && classes.includes("markdown-alert-title")) {
      const textNode = node.children.find((child) => child.type === "text" && child.value.trim());
      if (textNode) {
        const key = textNode.value.trim().toLowerCase();
        if (ALERT_TITLES[key]) textNode.value = ALERT_TITLES[key];
      }
      return;
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

/** Wide tables scroll inside their own box instead of stretching the page. */
const rehypeTableWrap = () => (tree) => {
  const visit = (node) => {
    if (!node.children) return;
    node.children = node.children.map((child) =>
      child.type === "element" && child.tagName === "table"
        ? { type: "element", tagName: "div", properties: { className: ["table-wrap"] }, children: [child] }
        : (visit(child), child),
    );
  };
  visit(tree);
};

export const shikiConfig = {
  theme: "github-dark-default",
  wrap: false,
  transformers: [
    transformerMetaHighlight(),
    transformerNotationHighlight(),
    transformerNotationWordHighlight(),
    transformerNotationDiff(),
    transformerNotationFocus(),
    transformerCodeFigure(),
  ],
};

/**
 * Dev only (Crafting's preview): stamps every block the Markdown produced with the body line it starts on,
 * so a click in the preview finds that block (and paragraph) in the editor, and the two can scroll together.
 * Raw HTML (e.g. <img>, <details>) gets the attribute spliced into its first tag. Nothing is added to builds.
 */
const IS_DEV = process.env.NODE_ENV !== "production";
const SOURCE_BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "tr", "figure", "div", "details", "summary", "hr", "img", "section", "dl", "dt", "dd"]);
// Lines are reported in the coordinates Crafting's editor uses: line 1 = first body line, the line after the
// frontmatter and one blank line. The compiler numbers lines in whatever it was handed (MDX: the whole file;
// content-collection Markdown: the body only), so the difference to the file on disk gives the shift.
const bodyShift = (file) => {
  const path = file.path ?? file.history?.[0];
  const value = String(file.value ?? "");
  if (!path || !existsSync(path)) return 0;
  const source = readFileSync(path, "utf8");
  const lines = source.split(/\r?\n/);
  let bodyLine = 1;
  if (lines[0]?.replace(/^\uFEFF/, "").trim() === "---") {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (close > 0) bodyLine = close + 2 + (lines[close + 1]?.trim() === "" ? 1 : 0);
  }
  // Where the compiled text starts in the file (it may be the whole file, or a trimmed body).
  const lead = value.match(/^\s*/)[0];
  const at = source.indexOf(value.slice(lead.length, lead.length + 200));
  if (at < 0) return 0;
  const startLine = source.slice(0, at).split("\n").length - lead.split("\n").length;
  return startLine - (bodyLine - 1);
};
const rehypeSourceLines = () => (tree, file) => {
  if (!IS_DEV) return;
  const shift = bodyShift(file);
  const visit = (node) => {
    for (const child of node.children ?? []) {
      const line = child.position?.start?.line != null ? child.position.start.line + shift : null;
      if (line && child.type === "element" && SOURCE_BLOCKS.has(child.tagName)) {
        child.properties = { ...child.properties, dataCraftingLine: line };
      } else if (line && child.type === "mdxJsxFlowElement" && child.name) {
        // MDX components (Callout, Figure…) get it as a prop and put it on their root element.
        child.attributes = [...(child.attributes ?? []).filter((attribute) => attribute.name !== "data-crafting-line"), { type: "mdxJsxAttribute", name: "data-crafting-line", value: String(line) }];
      } else if (line && child.type === "raw" && /^\s*<[a-z]/i.test(child.value)) {
        child.value = child.value.replace(/^(\s*<[a-z][\w-]*)/i, `$1 data-crafting-line="${line}"`);
      }
      visit(child);
    }
  };
  visit(tree);
};

export const markdownOptions = {
  remarkPlugins: [remarkMath, [remarkAlert, { legacyTitle: false }]],
  rehypePlugins: [
    rehypeSourceLines,
    // Ids first so the anchors (and the TOC) can link to them.
    rehypeHeadingIds,
    [
      rehypeAutolinkHeadings,
      {
        behavior: "append",
        properties: { className: ["heading-anchor"], ariaLabel: "链接到这一节" },
        content: anchorIcon,
        test: ["h2", "h3", "h4"],
      },
    ],
    [rehypeKatex, { output: "htmlAndMathml", strict: false }],
    rehypeAlertTitles,
    rehypeTableWrap,
    rehypeLinkPreviews,
  ],
  remarkRehype: {
    footnoteLabel: "脚注",
    footnoteLabelTagName: "h2",
    footnoteLabelProperties: { className: ["footnotes-title"] },
    footnoteBackLabel: (index, rereference) => `返回正文第 ${index + 1} 处引用${rereference > 1 ? `（第 ${rereference} 次）` : ""}`,
    footnoteBackContent: () => [backIcon],
  },
};

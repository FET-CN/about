// Tests for crafting/shared/markdown.mjs. Run: node crafting/shared/markdown.test.mjs
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blockLines, fingerprint, normalize, parseBody, serializeBody } from "./markdown.mjs";
import { parsePostFile } from "../lib/frontmatter.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BLOG = path.join(here, "../../src/content/blog");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (error) {
    failed++;
    failures.push(`✗ ${name}\n    ${String(error.stack ?? error).split("\n").slice(0, 6).join("\n    ")}`);
  }
}

function assert(cond, message = "assertion failed") {
  if (!cond) throw new Error(message);
}

function eq(actual, expected, message = "") {
  if (actual === expected) return;
  throw new Error(`${message}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`);
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const docFps = (doc) => JSON.stringify(normalize(doc).content ?? []);

/** Serializes `doc`, parses the output back, and checks both documents are equivalent. */
function roundTrip(doc, opts = {}) {
  const out = serializeBody(doc, opts);
  const back = parseBody(out, opts);
  eq(docFps(back), docFps(doc), `parse(serialize(doc)) differs\n      markdown: ${JSON.stringify(out)}`);
  return out;
}

const posts = readdirSync(BLOG)
  .filter((f) => /\.mdx?$/.test(f))
  .map((file) => ({ file, mdx: file.endsWith(".mdx"), body: parsePostFile(readFileSync(path.join(BLOG, file), "utf8")).body }));
const guide = posts.find((p) => p.file === "markdown-guide.mdx");

/** Original text before / after top-level block i, rebuilt from gaps and block sources. */
function around(doc, i) {
  const { gaps } = doc.attrs;
  let before = gaps[0];
  for (let k = 0; k < i; k++) before += doc.content[k].attrs.md + gaps[k + 1];
  let after = gaps[gaps.length - 1];
  for (let k = doc.content.length - 1; k > i; k--) after = gaps[k] + doc.content[k].attrs.md + after;
  return { before, after };
}

/** Asserts that `out` differs from the original only inside top-level block `i`. */
function onlyBlockChanged(doc, out, i) {
  const { before, after } = around(doc, i);
  assert(out.startsWith(before), "text before the edited block changed");
  assert(out.endsWith(after), "text after the edited block changed");
  return out.slice(before.length, out.length - after.length);
}

const findBlock = (doc, pred) => doc.content.findIndex(pred);
const firstText = (node) => {
  if (node.type === "text") return node;
  for (const c of node.content ?? []) {
    const t = firstText(c);
    if (t) return t;
  }
  return null;
};
const textIncludes = (node, s) => JSON.stringify(node).includes(s);

// Builders for hand-made documents
const t = (text, ...marks) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((m) => (typeof m === "string" ? { type: m } : m)) } : {}) });
const link = (href, title = null) => ({ type: "link", attrs: { href, title } });
const p = (...content) => ({ type: "paragraph", content: content.map((c) => (typeof c === "string" ? t(c) : c)) });
const h = (level, ...content) => ({ type: "heading", attrs: { level }, content: content.map((c) => (typeof c === "string" ? t(c) : c)) });
const li = (...content) => ({ type: "listItem", content });
const ti = (checked, ...content) => ({ type: "taskItem", attrs: { checked }, content });
const ul = (...items) => ({ type: "bulletList", content: items });
const ol = (start, ...items) => ({ type: "orderedList", attrs: { start }, content: items });
const tl = (...items) => ({ type: "taskList", content: items });
const bq = (...content) => ({ type: "blockquote", content });
const callout = (kind, ...content) => ({ type: "callout", attrs: { kind }, content });
const code = (language, meta, text) => ({ type: "codeBlock", attrs: { language, meta }, ...(text ? { content: [{ type: "text", text }] } : {}) });
const img = (src, alt, title = null) => ({ type: "image", attrs: { src, alt, title } });
const br = { type: "hardBreak" };
const hr = { type: "horizontalRule" };
const raw = (source) => ({ type: "rawBlock", attrs: { source, label: "x" } });
const rawIn = (source) => ({ type: "rawInline", attrs: { source, label: "x" } });
const doc = (...content) => ({ type: "doc", content });
const cellOf = (type, align, ...content) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null, align }, content: [p(...content)] });
const th = (align, ...content) => cellOf("tableHeader", align, ...content);
const td = (align, ...content) => cellOf("tableCell", align, ...content);
const tr = (...cells) => ({ type: "tableRow", content: cells });
const table = (...rows) => ({ type: "table", content: rows });
const fnRef = (label) => ({ type: "footnoteReference", attrs: { label } });
const fnDef = (label, ...content) => ({ type: "footnoteDefinition", attrs: { label }, content });
const math = (latex) => ({ type: "inlineMath", attrs: { latex } });
const mathBlock = (latex) => ({ type: "blockMath", attrs: { latex } });
const details = (open, summary, ...content) => ({
  type: "details",
  attrs: { open },
  content: [{ type: "detailsSummary", content: summary.map((c) => (typeof c === "string" ? t(c) : c)) }, { type: "detailsContent", content }],
});
const comp = (name, props, selfClosing, ...content) => ({ type: "mdxComponent", attrs: { name, props, selfClosing }, ...(content.length ? { content } : {}) });
const prop = (name, value, kind = "string") => ({ name, value, kind });

// ---------------------------------------------------------------------------------------------
// 1. Byte-identical round trips of every post

for (const post of posts) {
  test(`round trip ${post.file}`, () => {
    const d = parseBody(post.body, { mdx: post.mdx });
    eq(serializeBody(d, { mdx: post.mdx }), post.body);
    for (const block of d.content) eq(fingerprint(block), block.attrs.fp, `fp of ${block.type}`);
    eq(d.attrs.gaps.length, d.content.length + 1, "gaps length");
    for (const g of d.attrs.gaps) assert(/^\s*$/.test(g), `non-blank gap ${JSON.stringify(g)}`);
  });

  test(`round trip ${post.file} after a TipTap-like JSON pass`, () => {
    const d = clone(parseBody(post.body, { mdx: post.mdx }));
    let n = 0;
    const visit = (node) => {
      node.attrs = { ...(node.attrs ?? {}), textAlign: null, id: `n${n++}`, dir: "auto" };
      if (node.type === "image") Object.assign(node.attrs, { width: node.attrs.width ?? null, height: node.attrs.height ?? null });
      if (node.type === "orderedList") node.attrs.type = null;
      if (node.type === "text") delete node.attrs; // TipTap text nodes have no attrs
      for (const m of node.marks ?? []) if (m.type === "link") m.attrs = { ...m.attrs, target: "_blank", rel: "noopener noreferrer nofollow", class: null };
      for (const c of node.content ?? []) visit(c);
    };
    d.content.forEach(visit);
    // TipTap keeps a trailing empty paragraph at the end of the doc.
    d.content.push({ type: "paragraph", attrs: { textAlign: null } });
    eq(serializeBody(d, { mdx: post.mdx }), post.body);
    for (const block of d.content.slice(0, -1)) eq(fingerprint(block), block.attrs.fp, `fp of ${block.type}`);
  });
}

test("every post also survives a full re-serialization (no md attrs) unchanged in meaning", () => {
  for (const post of posts) {
    const d = parseBody(post.body, { mdx: post.mdx });
    const bare = { type: "doc", content: d.content.map((b) => ({ ...b, attrs: { ...b.attrs, md: undefined, fp: undefined, sid: undefined } })) };
    roundTrip(bare, { mdx: post.mdx });
  }
});

// ---------------------------------------------------------------------------------------------
// 2. Editing one block changes only that block

test("change a word in a paragraph", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "paragraph" && textIncludes(b, "排版样张"));
  const node = firstText(d.content[i]);
  node.text = node.text.replace("排版样张", "排版示例");
  const out = serializeBody(d, { mdx: true });
  const block = onlyBlockChanged(d, out, i);
  eq(block, d.content[i].attrs.md.replace("排版样张", "排版示例"), "the paragraph keeps every other byte");
});

test("toggle a task item rewrites one character", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "taskList");
  d.content[i].content[0].attrs.checked = false;
  const out = serializeBody(d, { mdx: true });
  onlyBlockChanged(d, out, i);
  eq(out, guide.body.replace("- [x] 已完成的任务", "- [ ] 已完成的任务"));
});

test("change a heading level", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "heading" && textIncludes(b, "列表"));
  d.content[i].attrs.level = 3;
  const out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), "### 列表");
});

test("edit text inside a nested list item", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "bulletList");
  const nested = d.content[i].content[1].content[1].content[0]; // "第二层" item
  firstText(nested).text = "第二层（改）";
  const out = serializeBody(d, { mdx: true });
  onlyBlockChanged(d, out, i);
  eq(out, guide.body.replace("  - 第二层\n", "  - 第二层（改）\n"));
});

test("edit text inside an ordered nested item", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "orderedList");
  firstText(d.content[i].content[1].content[1].content[1]).text = "另一个子步骤！";
  const out = serializeBody(d, { mdx: true });
  eq(out, guide.body.replace("   2. 另一个子步骤\n", "   2. 另一个子步骤！\n"));
});

test("edit a callout's text and kind", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "callout" && b.attrs.kind === "tip");
  firstText(d.content[i]).text = "提示：打开 Minimap。";
  let out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), "> [!TIP]\n> 提示：打开 Minimap。");
  d.content[i].attrs.kind = "warning";
  out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), "> [!WARNING]\n> 提示：打开 Minimap。");
});

test("add a paragraph to a callout", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "callout" && b.attrs.kind === "note");
  d.content[i].content.push(p("第二段。"));
  const out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), "> [!NOTE]\n> 备注：补充一些不影响阅读主线的信息。\n>\n> 第二段。");
});

test("edit a code block keeps its fence line with meta", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "codeBlock" && b.attrs.meta === 'title="upload.ts"');
  const node = d.content[i].content[0];
  node.text = node.text.replace("/dev/ttyUSB0", "/dev/ttyACM0");
  const out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), d.content[i].attrs.md.replace("/dev/ttyUSB0", "/dev/ttyACM0"));
  assert(out.includes('```ts title="upload.ts"\n'), "fence line kept");
  assert(out.includes("// [!code ++]"), "notation comments kept");
});

test("blockquote with two paragraphs: edit the second", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "blockquote");
  d.content[i].content[1].content[0].text = "—— 某人";
  const out = serializeBody(d, { mdx: true });
  eq(onlyBlockChanged(d, out, i), "> 引用别人的话放在这里。可以有多段。\n>\n> —— 某人");
});

test("ordered list: deleting the first item renumbers", () => {
  const src = "intro\n\n1. one\n2. two\n3. three\n";
  const d = clone(parseBody(src));
  d.content[1].content.shift();
  eq(serializeBody(d), "intro\n\n1. two\n2. three\n");
  roundTrip(d);
});

test("ordered list with start 3 and same-number style", () => {
  const d = clone(parseBody("3. a\n3. b\n"));
  eq(d.content[0].attrs.start, 3);
  d.content[0].content.push(li(p("c")));
  eq(serializeBody(d), "3. a\n3. b\n3. c\n");
});

test("list in another style keeps its markers when one item changes", () => {
  const src = "* alpha\n* beta\n    * nested\n* gamma\n";
  const d = clone(parseBody(src));
  firstText(d.content[0].content[2]).text = "GAMMA";
  eq(serializeBody(d), "* alpha\n* beta\n    * nested\n* GAMMA\n");
  d.content[0].content.splice(1, 0, li(p("new")));
  eq(serializeBody(d), "* alpha\n* new\n* beta\n    * nested\n* GAMMA\n");
  roundTrip(d);
});

test("loose list stays loose when an item is added", () => {
  const d = clone(parseBody("- a\n\n- b\n"));
  d.content[0].content.push(li(p("c")));
  eq(serializeBody(d), "- a\n\n- b\n\n- c\n");
});

test("task list: add an item and toggle in a nested task list", () => {
  const src = "- [ ] one\n  - [x] sub\n- [ ] two\n";
  const d = clone(parseBody(src));
  d.content[0].content[0].content[1].content[0].attrs.checked = false;
  eq(serializeBody(d), "- [ ] one\n  - [ ] sub\n- [ ] two\n");
  d.content[0].content.push(ti(true, p("three")));
  eq(serializeBody(d), "- [ ] one\n  - [ ] sub\n- [ ] two\n- [x] three\n");
  d.content[0].content.push(ti(false, { type: "paragraph" }));
  const out = roundTrip(d);
  eq(out, "- [ ] one\n  - [ ] sub\n- [ ] two\n- [x] three\n- [ ]\n");
});

test("blockquote containing a list: edit an item", () => {
  const src = "> intro\n>\n> - a\n> - b\n";
  const d = clone(parseBody(src));
  firstText(d.content[0].content[1].content[1]).text = "B";
  eq(serializeBody(d), "> intro\n>\n> - a\n> - B\n");
  d.content[0].content[1].content.push(li(p("c"), ul(li(p("d")))));
  eq(serializeBody(d), "> intro\n>\n> - a\n> - B\n> - c\n>   - d\n");
  roundTrip(d);
});

test("list item with code: edit the code inside the item", () => {
  const src = "1. step\n\n   ```sh\n   run\n   ```\n2. next\n";
  const d = clone(parseBody(src));
  d.content[0].content[0].content[1].content[0].text = "run --fast";
  eq(serializeBody(d), "1. step\n\n   ```sh\n   run --fast\n   ```\n2. next\n");
});

// ---------------------------------------------------------------------------------------------
// 3. Inserting and deleting blocks

test("insert a paragraph between two blocks", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "heading" && textIncludes(b, "表格"));
  d.content.splice(i + 1, 0, p("下面是一张表。"));
  const out = serializeBody(d, { mdx: true });
  eq(out, guide.body.replace("## 表格\n\n", "## 表格\n\n下面是一张表。\n\n"));
});

test("delete a block", () => {
  const d = clone(parseBody(guide.body, { mdx: true }));
  const i = findBlock(d, (b) => b.type === "horizontalRule");
  d.content.splice(i, 1);
  eq(serializeBody(d, { mdx: true }), guide.body.replace("---\n\n", ""));
});

test("insert at the start and end, delete the last block", () => {
  const src = "# T\n\nbody\n";
  const d = clone(parseBody(src));
  d.content.unshift(p("first"));
  d.content.push(p("last"));
  eq(serializeBody(d), "first\n\n# T\n\nbody\n\nlast\n");
  const e = clone(parseBody(src));
  e.content.pop();
  eq(serializeBody(e), "# T\n");
  const f = clone(parseBody("# T\n\nbody"));
  f.content.push(p("more"));
  eq(serializeBody(f), "# T\n\nbody\n\nmore", "no trailing newline stays absent");
});

test("single-newline gaps are kept around an edited block when still valid", () => {
  const d = clone(parseBody("# Title\nparagraph one\n\n- a\n"));
  firstText(d.content[0]).text = "New title";
  eq(serializeBody(d), "# New title\nparagraph one\n\n- a\n");
  // A heading turned into a paragraph cannot keep the single newline.
  d.content[0] = p("Now text");
  eq(serializeBody(d), "Now text\n\nparagraph one\n\n- a\n");
  roundTrip(d);
});

test("deleting the paragraph between two lists keeps them two lists", () => {
  const d = clone(parseBody("- a\n\nbetween\n\n- b\n"));
  d.content.splice(1, 1);
  const out = roundTrip(d);
  eq(out, "- a\n\n* b\n");
  const e = clone(parseBody("1. a\n\nbetween\n\n1. b\n"));
  e.content.splice(1, 1);
  eq(roundTrip(e), "1. a\n\n1) b\n");
});

test("moving and duplicating blocks", () => {
  const d = clone(parseBody("one\n\n## two\n\nthree\n"));
  d.content.reverse();
  eq(serializeBody(d), "three\n\n## two\n\none\n");
  const e = clone(parseBody("one\n\n## two\n"));
  e.content.splice(1, 0, clone(e.content[0]));
  eq(serializeBody(e), "one\n\none\n\n## two\n");
});

test("TipTap split keeps attrs on both halves", () => {
  const d = clone(parseBody("alpha beta\n\nnext\n"));
  const copy = clone(d.content[0]);
  firstText(d.content[0]).text = "alpha";
  firstText(copy).text = "beta";
  d.content.splice(1, 0, copy);
  eq(serializeBody(d), "alpha\n\nbeta\n\nnext\n");
  // Split at the very end: an empty paragraph with copied attrs writes nothing.
  const e = clone(parseBody("alpha\n\nnext\n"));
  e.content.splice(1, 0, { ...clone(e.content[0]), content: undefined });
  eq(serializeBody(e), "alpha\n\nnext\n");
});

test("empty and whitespace bodies", () => {
  eq(serializeBody(parseBody("")), "");
  eq(serializeBody(parseBody("\n\n")), "\n\n");
  const d = parseBody("");
  d.content.push(p("hello"));
  eq(serializeBody(d), "hello\n");
  eq(serializeBody({ type: "doc", content: [p("no attrs")] }), "no attrs\n");
});

// ---------------------------------------------------------------------------------------------
// 4. Hand-built documents: every node and mark, escaping

test("every node and mark type round-trips", () => {
  const d = doc(
    h(1, "Title ", t("bold", "bold"), " ", t("it", "italic")),
    p("plain ", t("b", "bold"), t("bi", "bold", "italic"), " ", t("s", "strike"), " ", t("c", "code"), " ", t("l", link("https://x.org", "T")), " ", t("lc", link("/a"), "code"), br, "after break"),
    ul(li(p("a")), li(p("b"), ul(li(p("c"))))),
    ol(5, li(p("five")), li(p("six"))),
    tl(ti(true, p("done")), ti(false, p("todo"))),
    bq(p("quote"), p("second")),
    callout("caution", p("careful"), p("really")),
    code("py", 'title="main.py" {1,3}', "print(1)  # [!code ++]\n\nx = 2"),
    hr,
    img("/a b.png", "alt [x]", 'title "q"'),
    raw("<div>\n<b>s</b>\n</div>"),
    p("ref", fnRef("1"), " and ", t("K", "kbd"), " ", t("bold raw ", "bold"), { ...rawIn("<span>r</span>"), marks: [{ type: "bold" }] }, " ", { ...math("x"), marks: [{ type: "bold" }] }),
    h(6, "small"),
    fnDef("1", p("note")),
  );
  roundTrip(d);
  roundTrip(d, { mdx: true });
});

const escapes = [
  ["asterisks and underscores", p("a*b c_d_e 2 * 3 _x_ *y* snake_case_name")],
  ["brackets", p("[not a link](x) and [x] and ![img](y) [^1]")],
  ["backticks in text", p("use `this` and ``that``")],
  ["backticks in inline code", p(t("a`b", "code"), " ", t("``", "code"), " ", t("`x`", "code"), " ", t(" padded ", "code"))],
  ["fence inside code block", code("md", null, "```js\nx\n```\n~~~\n````")],
  ["leading block syntax", p("# not heading")],
  ["leading quote", p("> not quote")],
  ["leading dash", p("- not list")],
  ["leading plus", p("+ not list")],
  ["leading number", p("1. not ordered")],
  ["leading number paren", p("2026) year")],
  ["leading rule", p("***")],
  ["soft breaks with block syntax", p("line one\n- two\n# three\n> four\n1. five\n===\n---\n| - | - |")],
  ["html-ish", p("a <b> c </x> <!-- d --> 1 < 2 > 0")],
  ["entities", p("&amp; &copy; &#123; & alone")],
  ["dollars", p("$5 and $6, $x$")],
  ["single dollar", p("costs $5")],
  ["tildes", p("~/path and a~b~c ~ alone")],
  ["backslashes", p("C:\\path\\to \\* \\")],
  ["autolinks", p(t("https://example.com", link("https://example.com")), " then ", t("me@x.io", link("mailto:me@x.io")))],
  ["autolink next to CJK", p("网址", t("https://example.com", link("https://example.com")), "会")],
  ["link with parens and spaces", p(t("a", link("https://x.org/a_(b)")), t("b", link("https://x.org/a b")), t("c", link("https://x.org/a)")), t("d", link("x", 'say "hi"')))],
  ["link text with brackets", p(t("[x] y", link("/z")))],
  ["exclamation before link", p("Wow!", t("here", link("/x")))],
  ["emphasis with edge spaces", p(t(" bold ", "bold"), "x", t("it ", "italic"), "y")],
  ["nested marks", p(t("a", "bold"), t("b", "bold", "italic"), t("c", "italic"), " ", t("d", "bold", "italic"), t("e", "bold"))],
  ["strike and code", p(t("x", "strike"), t("y", "strike", "code"), t("z", "strike"))],
  ["hard breaks", p("a", br, "b", br, br, "c")],
  ["heading with trailing hashes", h(2, "C# and F#")],
  ["heading with only hash", h(3, "#")],
  ["heading with leading hash", h(1, "# tag")],
  ["pipes", p("a | b | c")],
  ["alert-looking text", p("[!NOTE] not an alert")],
  ["task-looking item text", ul(li(p("[ ] not a task")), li(p("[x] neither")))],
  ["empty items", ul(li({ type: "paragraph" }), li(p("x")))],
  ["image block", img("/x.png", "*alt* `c`", null)],
  ["image with title", img("/x.png", "PyriteIDE", "桌面端")],
  ["code without language", code(null, null, "plain")],
  ["empty code", code("js", null, "")],
  ["code ending with newline", code("js", null, "x\n")],
  ["inline raw at line start", p("x\n", rawIn("<span>K</span>"), " key")],
];

for (const [name, block] of escapes) test(`escaping: ${name}`, () => roundTrip(doc(block)));
for (const [name, block] of escapes) test(`escaping (mdx): ${name}`, () => roundTrip(doc(block), { mdx: true }));

test("plain-text URLs cannot stay plain in GFM: written as typed, reported", () => {
  const warnings = [];
  const out = serializeBody(doc(p("see https://example.com now")), { warnings });
  eq(out, "see https://example.com now\n");
  eq(JSON.stringify(warnings.map((w) => w.kind)), JSON.stringify(["lossy"]));
});

test("mdx: braces, angle brackets and ESM-looking text are escaped", () => {
  const d = doc(p("a {b} <c> 1 < 2"), p("import x from 'y'"), p("export const a = 1"));
  const out = roundTrip(d, { mdx: true });
  assert(!/^import /m.test(out) && !/^export /m.test(out), out);
});

test("CJK text next to marks: no added spaces or needless escapes", () => {
  const cases = [
    [p("中文", t("加粗", "bold"), "中文"), "中文**加粗**中文"],
    [p("这是", t("斜体", "italic"), "，然后", t("删除", "strike"), "。"), "这是*斜体*，然后~~删除~~。"],
    [p("运行", t("npm i", "code"), "安装"), "运行`npm i`安装"],
    [p("见", t("文档", link("https://x.org")), "。"), "见[文档](https://x.org)。"],
    [p("这是「引号」，（括号）、《书名》……——破折号！？"), "这是「引号」，（括号）、《书名》……——破折号！？"],
    [p("**完整** 还原"), "\\*\\*完整\\*\\* 还原"],
    [p(t("完整", "bold"), " 还原"), "**完整** 还原"],
    [p("数字2026年和English混排"), "数字2026年和English混排"],
  ];
  for (const [block, expected] of cases) {
    eq(serializeBody(doc(block)), expected + "\n");
    roundTrip(doc(block));
  }
});

test("CJK punctuation inside emphasis falls back to a representable form", () => {
  const warnings = [];
  const d = doc(p("中文", t("“引用”", "bold"), "中文"));
  const out = serializeBody(d, { warnings });
  const back = parseBody(out);
  // The quote marks move outside the bold; all text is kept.
  eq(out, "中文“**引用**”中文\n");
  eq(JSON.stringify(normalize(back.content[0])), JSON.stringify(normalize(p("中文“", t("引用", "bold"), "”中文"))));
  eq(JSON.stringify(warnings.map((w) => w.kind)), JSON.stringify(["adjusted"]));
});

test("nested lists, ordered start, task lists, callouts, images, hard breaks", () => {
  const d = doc(
    ul(li(p("one"), ul(li(p("two"), ul(li(p("three")))))), li(p("back"))),
    ol(7, li(p("seven"), ol(1, li(p("sub")))), li(p("eight"))),
    tl(ti(true, p("x"), tl(ti(false, p("y"))))),
    callout("note", p("one"), p("two", br, "three"), ul(li(p("in callout")))),
    p(img("/inline.png", "inline").attrs ? rawIn("![inline](/inline.png)") : "", " text"),
    img("/a.png", "A", "Title"),
    p("line", br, "next"),
  );
  const out = roundTrip(d);
  eq(
    out,
    [
      "- one\n  - two\n    - three\n- back",
      "7. seven\n   1. sub\n8. eight",
      "- [x] x\n  - [ ] y",
      "> [!NOTE]\n> one\n>\n> two\\\n> three\n>\n> - in callout",
      "![inline](/inline.png) text",
      '![A](/a.png "Title")',
      "line\\\nnext",
    ].join("\n\n") + "\n",
  );
});

test("list item paragraph followed by a nested list and code stays tight", () => {
  const out = roundTrip(doc(ul(li(p("a"), code("sh", null, "x")), li(p("b")))));
  eq(out, "- a\n  ```sh\n  x\n  ```\n- b\n");
});

test("list item with two paragraphs becomes loose", () => {
  const out = roundTrip(doc(ul(li(p("a"), p("a2")), li(p("b")))));
  eq(out, "- a\n\n  a2\n\n- b\n");
});

test("blocks without paragraph first in an item", () => {
  roundTrip(doc(ul(li({ type: "paragraph" }, code(null, null, "x")))));
  roundTrip(doc(ol(1, li({ type: "paragraph" }, ul(li(p("deep")))))));
});

// ---------------------------------------------------------------------------------------------
// 5. Unmodeled constructs and their labels

test("raw atoms and their labels", () => {
  const d = parseBody(guide.body, { mdx: true });
  eq(JSON.stringify(d.content.filter((b) => b.type === "rawBlock").map((b) => b.attrs.label)), JSON.stringify(["导入"]));

  const md = parseBody('<img src="a.png" alt="x" />\n\n<div>\n<b>s</b>\n</div>\n\n<!-- note -->\n\n[x]: https://x.org\n\n| a |\n| - |\n| 1 | 2 |\n\n1. [ ] ordered task\n\ntext ![i](a.png) [r][x] <br> <span>s</span> <kbd class="k">K</kbd> <mark></mark>');
  eq(JSON.stringify(md.content.map((b) => (b.type === "rawBlock" ? b.attrs.label : b.type))), JSON.stringify(["image", "HTML", "注释", "链接定义", "表格", "任务列表", "paragraph"]));
  const last = md.content[md.content.length - 1].content.filter((n) => n.type === "rawInline").map((n) => n.attrs.label);
  eq(JSON.stringify(last), JSON.stringify(["图片", "引用链接", "HTML 换行", "HTML", "HTML 按键", "HTML 高亮"]));
  const mdx = parseBody("<X {...p} />\n\n<div>\nx\n</div>\n\na <Badge>b</Badge> {1 + 1}\n", { mdx: true });
  eq(JSON.stringify(mdx.content.map((b) => b.attrs.label ?? b.type)), JSON.stringify(["MDX 组件 X", "HTML", "paragraph"]));
  for (const label of last) assert(label.length <= 14, `label too long: ${label}`);
});

test("rawBlock source edits are written as-is", () => {
  const d = clone(parseBody("<div>\na\n</div>\n\nafter\n"));
  d.content[0].attrs.source = "<div>\nb\n</div>";
  eq(serializeBody(d), "<div>\nb\n</div>\n\nafter\n");
});

test("MDX that does not compile opens as one raw block and saves unchanged", () => {
  const body = "# ok\n\n<Broken attr=\n\ntext\n";
  const d = parseBody(body, { mdx: true });
  eq(d.content.length, 1);
  eq(d.content[0].attrs.label, "MDX 语法错误");
  assert(d.attrs.error, "error message");
  eq(serializeBody(d, { mdx: true }), body);
});

// ---------------------------------------------------------------------------------------------
// 6. Line mapping, CRLF, odd sources

test("blockLines points at each block's first line", () => {
  for (const post of posts) {
    const d = parseBody(post.body, { mdx: post.mdx });
    const lines = blockLines(d, { mdx: post.mdx });
    const bodyLines = post.body.split("\n");
    d.content.forEach((b, i) => eq(bodyLines[lines[i] - 1], b.attrs.md.split("\n")[0], `${post.file} block ${i}`));
  }
  const d = clone(parseBody("a\n\nb\n"));
  d.content.splice(1, 0, p("x\ny"));
  eq(JSON.stringify(blockLines(d)), JSON.stringify([1, 3, 6]));
  eq(serializeBody(d), "a\n\nx\ny\n\nb\n");
});

test("CRLF bodies round-trip and edits keep CRLF", () => {
  const body = "# T\r\n\r\npara one\r\nline two\r\n\r\n- a\r\n- b\r\n";
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  d.content[2].content[1].content[0].content[0].text = "B";
  d.content.push(p("new"));
  eq(serializeBody(d), "# T\r\n\r\npara one\r\nline two\r\n\r\n- a\r\n- B\r\n\r\nnew\r\n");
});

test("indented top-level blocks, setext headings, lazy lines", () => {
  const body = "   - indented\n     list\n\nSetext\n======\n\n> lazy\nline\n\n    code\n";
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  firstText(d.content[0]).text = "indented\nlist!";
  firstText(d.content[1]).text = "Setext!";
  const out = serializeBody(d);
  eq(out, "   - indented\n     list!\n\n# Setext!\n\n> lazy\nline\n\n    code\n");
  roundTrip(d);
});

test("footnote references inside an edited list item keep working", () => {
  const body = "- see[^1] and [ref][r]\n- other\n\n[^1]: note\n\n[r]: https://x.org\n";
  const d = clone(parseBody(body));
  firstText(d.content[0].content[1]).text = "other!";
  eq(serializeBody(d), body.replace("- other", "- other!"));
  firstText(d.content[0].content[0]).text = "look";
  eq(serializeBody(d), body.replace("- other", "- other!").replace("- see", "- look"));
});

test("callout with text on the marker line, and an empty callout", () => {
  const body = "> [!tip] same line\n> next\n\n> [!NOTE]\n";
  const d = clone(parseBody(body));
  eq(d.content[0].attrs.kind, "tip");
  eq(serializeBody(d), body);
  firstText(d.content[0]).text = "same line\nnext!";
  eq(serializeBody(d), "> [!tip] same line\n> next!\n\n> [!NOTE]\n");
  d.content[1].content = [p("filled")];
  eq(serializeBody(d), "> [!tip] same line\n> next!\n\n> [!NOTE]\n> filled\n");
  roundTrip(d);
});

test("blocks pasted from another document with their attrs do not run together", () => {
  const a = parseBody("one\n\ntwo\n");
  const b = clone(parseBody("# H\ntext\n"));
  b.content = clone(a.content); // sids 0 and 1, but b's gap 1 is a single newline
  eq(serializeBody(b), "one\n\ntwo\n");
});

test("inline MDX JSX and expressions stay atoms through edits", () => {
  const body = "Press <Kbd>Ctrl</Kbd> now {/* note */} and {1 + 1}.\n";
  const d = clone(parseBody(body, { mdx: true }));
  const labels = d.content[0].content.filter((n) => n.type === "rawInline").map((n) => n.attrs.label);
  eq(JSON.stringify(labels), JSON.stringify(["MDX 组件 Kbd", "注释", "MDX 表达式"]));
  d.content[0].content[0].text = "Hit ";
  eq(serializeBody(d, { mdx: true }), body.replace("Press ", "Hit "));
});

// ---------------------------------------------------------------------------------------------
// 7. Rich nodes: tables, footnotes, math, highlight / kbd, details, MDX components

const walkAll = (node, out = []) => {
  out.push(node);
  for (const c of node.content ?? []) walkAll(c, out);
  return out;
};

test("guide: rich constructs are real nodes", () => {
  const d = parseBody(guide.body, { mdx: true });
  const types = d.content.map((b) => (b.type === "mdxComponent" ? `mdx:${b.attrs.name}` : b.type));
  for (const want of ["table", "blockMath", "details", "mdx:Callout", "mdx:Figure", "footnoteDefinition"]) assert(types.includes(want), want);
  const callout = d.content.find((b) => b.attrs?.name === "Callout");
  eq(JSON.stringify(callout.attrs.props), JSON.stringify([prop("type", "tip"), prop("title", "MDX 里的提示块")]));
  eq(callout.attrs.selfClosing, false);
  const figure = d.content.find((b) => b.attrs?.name === "Figure");
  eq(figure.attrs.selfClosing, true);
  eq(JSON.stringify(figure.attrs.props.map((q) => q.name)), JSON.stringify(["src", "alt", "caption"]));
  const nodes = walkAll(d);
  eq(JSON.stringify(nodes.filter((n) => n.type === "footnoteReference").map((n) => n.attrs.label)), JSON.stringify(["1", "1", "long"]));
  eq(JSON.stringify(nodes.filter((n) => n.type === "inlineMath").map((n) => n.attrs.latex)), JSON.stringify(["E = mc^2"]));
  eq(d.content.find((b) => b.type === "blockMath").attrs.latex, "\\int_0^{2\\pi} \\sin^2 x \\, dx = \\pi");
  const marked = nodes.filter((n) => n.marks?.some((m) => m.type === "highlight" || m.type === "kbd")).map((n) => `${n.marks[0].type}:${n.text}`);
  eq(JSON.stringify(marked), JSON.stringify(["highlight:高亮", "kbd:Ctrl", "kbd:S"]));
  const table = d.content.find((b) => b.type === "table");
  eq(JSON.stringify(table.content[0].content.map((c) => [c.type, c.attrs.align, c.attrs.colspan, c.attrs.rowspan, c.attrs.colwidth])), JSON.stringify([["tableHeader", "left", 1, 1, null], ["tableHeader", "left", 1, 1, null], ["tableHeader", "right", 1, 1, null]]));
  eq(table.content[1].content[0].type, "tableCell");
  const det = d.content.find((b) => b.type === "details");
  eq(JSON.stringify(det.content.map((c) => c.type)), JSON.stringify(["detailsSummary", "detailsContent"]));
  eq(det.content[0].content[0].text, "点击展开更多信息");
});

/** Edits block `pick(doc)` via `edit` and checks the output equals `expected(body)`; only that block changes. */
function editGuide(name, pickIndex, edit, expected) {
  test(`guide edit: ${name}`, () => {
    const d = clone(parseBody(guide.body, { mdx: true }));
    const i = pickIndex(d);
    assert(i >= 0, "block not found");
    edit(d.content[i]);
    const out = serializeBody(d, { mdx: true });
    onlyBlockChanged(d, out, i);
    eq(out, expected(guide.body));
    roundTrip(d, { mdx: true });
  });
}
const at = (pred) => (d) => d.content.findIndex(pred);
const isType = (type) => at((b) => b.type === type);
const isComp = (name) => at((b) => b.attrs?.name === name);

editGuide("table cell", isType("table"), (b) => (b.content[2].content[1].content[0].content[0].text = "兼容 | 优先"), (s) => s.replace("| 分块传输 | 兼容性优先 | 较慢 |", "| 分块传输 | 兼容 \\| 优先 | 较慢 |"));
editGuide("table column align", isType("table"), (b) => (b.content[0].content[1].attrs.align = "center"), (s) => s.replace("| :--- | :--- | ---: |", "| :--- | :---: | ---: |"));
editGuide("table add row", isType("table"), (b) => b.content.push(tr(td(null, "新"), td(null, t("x", "code")), td(null))), (s) => s.replace("| Raw REPL | 默认 | — |", "| Raw REPL | 默认 | — |\n| 新 | `x` |  |"));
editGuide("table delete row", isType("table"), (b) => b.content.splice(1, 1), (s) => s.replace("| 流式传输 | 大文件、固件支持良好时 | 快 |\n", ""));
editGuide("Figure caption prop", isComp("Figure"), (b) => (b.attrs.props[2].value = "新的“图注”"), (s) => s.replace('caption="MeowPy 论坛首页。用 Figure 组件可以加图注。"', 'caption="新的“图注”"'));
editGuide("Figure add boolean prop", isComp("Figure"), (b) => b.attrs.props.push(prop("wide", true, "boolean")), (s) => s.replace("可以加图注。\" />", "可以加图注。\" wide />"));
editGuide("Callout title prop", isComp("Callout"), (b) => (b.attrs.props[1].value = "新标题"), (s) => s.replace('title="MDX 里的提示块"', 'title="新标题"'));
editGuide("Callout type and child text", isComp("Callout"), (b) => {
  b.attrs.props[0].value = "warning";
  b.content.push(p("第二段。"));
}, (s) => s.replace('<Callout type="tip"', '<Callout type="warning"').replace("能写 **Markdown**。\n</Callout>", "能写 **Markdown**。\n\n第二段。\n</Callout>"));
editGuide("details open and summary", isType("details"), (b) => {
  b.attrs.open = true;
  b.content[0].content = [t("展开"), t("更多", "bold")];
}, (s) => s.replace("<details>\n<summary>点击展开更多信息</summary>", "<details open>\n<summary>展开**更多**</summary>"));
editGuide("details body", isType("details"), (b) => (b.content[1].content[0].content[0].text = "改了"), (s) => s.replace("折叠起来的内容，可以写长一点的说明或日志。", "改了"));
editGuide("block math", isType("blockMath"), (b) => (b.attrs.latex = "x^2 + y^2"), (s) => s.replace("\\int_0^{2\\pi} \\sin^2 x \\, dx = \\pi", "x^2 + y^2"));
editGuide("footnote definition text", at((b) => b.type === "footnoteDefinition" && b.attrs.label === "long"), (b) => b.content.push(p("第二段。")), (s) => s.replace("比如某个功能为什么这样设计。", "比如某个功能为什么这样设计。\n\n    第二段。"));

test("renaming a footnote (reference and definition) touches only those bytes", () => {
  const body = "a[^1] b\n\n[^1]: note\n";
  const d = clone(parseBody(body));
  d.content[0].content[1].attrs.label = "注";
  d.content[1].attrs.label = "注";
  eq(serializeBody(d), "a[^注] b\n\n[^注]: note\n");
});
editGuide("inline math", at((b) => textIncludes(b, "inlineMath")), (b) => (b.content.find((n) => n.type === "inlineMath").attrs.latex = "a^2 + b^2"), (s) => s.replace("$E = mc^2$", "$a^2 + b^2$"));
editGuide("kbd and highlight text", at((b) => textIncludes(b, '"kbd"')), (b) => {
  b.content.find((n) => n.marks?.some((m) => m.type === "kbd")).text = "Cmd";
  b.content.find((n) => n.marks?.some((m) => m.type === "highlight")).text = "重点";
}, (s) => s.replace("<kbd>Ctrl</kbd>", "<kbd>Cmd</kbd>").replace("<mark>高亮</mark>", "<mark>重点</mark>"));
editGuide("footnote reference label", at((b) => b.type === "paragraph" && textIncludes(b, '"label":"long"')), (b) => (b.content.find((n) => n.type === "footnoteReference" && n.attrs.label === "long").attrs.label = "1"), (s) => s.replace("也可以有更长的注释[^long]。", "也可以有更长的注释[^1]。"));

test("markdown details with nested Markdown, lists and another details", () => {
  const body = "<details open>\n<summary>外层 &amp; 标题</summary>\n\n- **粗** 项\n- 第二项\n\n<details>\n<summary>内层</summary>\n\n内层正文[^n]\n\n</details>\n\n</details>\n\n[^n]: 脚注\n";
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  eq(d.content[0].type, "details");
  eq(d.content[0].attrs.open, true);
  eq(d.content[0].content[0].content[0].text, "外层 & 标题");
  const inner = d.content[0].content[1].content[1];
  eq(inner.type, "details");
  inner.content[1].content[0].content[0].text = "内层改";
  eq(serializeBody(d), body.replace("内层正文", "内层改"));
  d.content[0].content[0].content = [t("新 <标题>")];
  eq(serializeBody(d), body.replace("内层正文", "内层改").replace("外层 &amp; 标题", "新 &lt;标题&gt;"));
  roundTrip(d);
});

test("details in .md: summary formatting is reported as lossy", () => {
  const warnings = [];
  serializeBody(doc(details(false, [t("粗", "bold")], p("x"))), { warnings });
  eq(JSON.stringify(warnings.map((w) => w.kind)), JSON.stringify(["lossy"]));
  const out = roundTrip(doc(details(false, [t("粗", "bold")], p("x"))), { mdx: true });
  eq(out, "<details>\n<summary>**粗**</summary>\n\nx\n\n</details>\n");
});

test("details without summary, and empty details", () => {
  roundTrip(doc(details(false, [], p("only body"))));
  roundTrip(doc(details(true, ["s"])), { mdx: true });
  eq(serializeBody(doc(details(true, ["s"], { type: "paragraph" }))), "<details open>\n<summary>s</summary>\n\n</details>\n");
});

test("tables: pipes, backticks, links, CJK, empty cells, escaping", () => {
  const d = doc(
    table(
      tr(th("left", "名 | 称"), th("center", t("a|b", "code")), th("right", "链接"), th(null, "")),
      tr(td("left", "中文**不是粗体**"), td("center", t("``", "code"), " x"), td("right", t("文|档", link("https://x.org/a|b"))), td(null, t("粗", "bold"), "体")),
      tr(td("left", fnRef("n"), " ", math("x^2")), td("center"), td("right", "\\ 反斜杠"), td(null, t("高亮", "highlight"), t("K", "kbd"))),
    ),
    fnDef("n", p("note")),
  );
  const out = roundTrip(d);
  assert(out.startsWith("| 名 \\| 称 | `a\\|b` | 链接 |  |\n| :--- | :---: | ---: | --- |\n"), out);
  roundTrip(d, { mdx: true });
  // A formula with a pipe cannot be written in a cell: the table stays intact, the edit is reported.
  const warnings = [];
  const out2 = serializeBody(doc(table(tr(th(null, "h")), tr(td(null, math("|x|"))))), { warnings });
  eq(out2, "| h |\n| --- |\n| $\\|x\\|$ |\n");
  eq(JSON.stringify(warnings.map((w) => w.kind)), JSON.stringify(["lossy"]));
});

test("tables: per-cell align in the editor follows the header cell (one align per column)", () => {
  const d = clone(parseBody("| a | b |\n| :-- | --: |\n| 1 | 2 |\n"));
  const fp = d.content[0].attrs.fp;
  d.content[0].content[1].content[0].attrs.align = "center"; // a body cell alone: not expressible
  eq(fingerprint(d.content[0]), fp);
  eq(serializeBody(d), "| a | b |\n| :-- | --: |\n| 1 | 2 |\n");
});

test("tables: short rows are padded; untouched rows keep their own style", () => {
  const body = "a | b\n--|--\n1\n|  x  |  y  |\n";
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  eq(d.content[0].content[1].content.length, 2);
  d.content[0].content[2].content[1].content[0].content = [t("Y")];
  eq(serializeBody(d), "a | b\n--|--\n1\n|  x  |  Y  |\n");
  d.content[0].content.push(tr(td(null, "n"), td(null, "m")));
  eq(serializeBody(d), "a | b\n--|--\n1\n|  x  |  Y  |\n| n | m |\n");
  roundTrip(d);
});

test("tables inside lists and quotes", () => {
  roundTrip(doc(ul(li(p("item"), table(tr(th(null, "h")), tr(td(null, "c")))))));
  roundTrip(doc(bq(table(tr(th("right", "h")), tr(td("right", "c"))))));
  const d = clone(parseBody("> | h |\n> | - |\n> | c |\n"));
  d.content[0].content[0].content[1].content[0].content[0].content[0].text = "C";
  eq(serializeBody(d), "> | h |\n> | - |\n> | C |\n");
});

test("math: dollars inside code are not math, formulas with dollars and pipes", () => {
  const d = doc(
    p(t("$x$", "code"), " costs $5 and ", math("a$b"), " and ", math("$x$"), " and ", math(" padded ")),
    p("price $5 only"),
    mathBlock("a\n$$\nb"),
    mathBlock(""),
  );
  const out = roundTrip(d);
  assert(out.includes("`$x$` costs \\$5 and"), out);
  assert(out.includes("price $5 only"), out);
  roundTrip(d, { mdx: true });
  eq(serializeBody(doc(p("x ", math("\\frac{a}{b}"), " y")), { mdx: true }), "x $\\frac{a}{b}$ y\n");
});

test("footnotes: non-numeric and CJK labels, multi-block definitions", () => {
  const body = "见[^note-a]与[^中文]。\n\n[^note-a]: 第一段\n\n    第二段\n\n    - 列表\n\n[^中文]: 中文脚注\n";
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  eq(JSON.stringify(walkAll(d).filter((n) => n.type === "footnoteReference").map((n) => n.attrs.label)), JSON.stringify(["note-a", "中文"]));
  d.content[1].content[2].content[0].content[0].content[0].text = "列表改";
  eq(serializeBody(d), body.replace("- 列表", "- 列表改"));
  roundTrip(d);
  roundTrip(doc(p("ref", fnRef("x_y")), fnDef("x_y", p("a"), code("js", null, "b"))));
  eq(serializeBody(doc(fnDef("e", { type: "paragraph" }))), "[^e]:\n");
});

test("highlight and kbd marks: nesting, CJK, HTML with attributes stays raw", () => {
  const d = doc(p("中文", t("高亮", "highlight"), "中文", t("粗高亮", "bold", "highlight"), t("Ctrl", "kbd"), "+", t("C", "kbd", "code"), " ", t("a", "italic", "kbd")));
  const out = roundTrip(d);
  eq(out, "中文<mark>高亮</mark>中文<mark>**粗高亮**</mark><kbd>Ctrl</kbd>+<kbd>`C`</kbd> <kbd>*a*</kbd>\n");
  roundTrip(d, { mdx: true });
  const raw2 = parseBody('<mark class="x">a</mark> <kbd>K</kbd>');
  eq(JSON.stringify(raw2.content[0].content.map((n) => n.type)), JSON.stringify(["rawInline", "text", "text"]));
});

test("MDX components: props of every kind, nested Markdown children, nesting", () => {
  const body = '<Callout type="note" title={`T ${x}`} open data-x=\'a "q"\'>\n  缩进的 **Markdown**\n\n  - 列表\n\n  <Figure src="/a.png" alt="A &amp; B" caption="图" />\n</Callout>\n';
  const d = clone(parseBody(body, { mdx: true }));
  eq(serializeBody(d, { mdx: true }), body);
  const c = d.content[0];
  eq(JSON.stringify(c.attrs.props), JSON.stringify([prop("type", "note"), prop("title", "`T ${x}`", "expression"), prop("open", true, "boolean"), prop("data-x", 'a "q"')]));
  eq(c.content[2].attrs.props[1].value, "A & B");
  c.content[2].attrs.props[2].value = "新图";
  eq(serializeBody(d, { mdx: true }), body.replace('caption="图"', 'caption="新图"'));
  c.attrs.props.splice(2, 1);
  eq(serializeBody(d, { mdx: true }), body.replace('caption="图"', 'caption="新图"').replace(" open data-x", " data-x"));
  roundTrip(d, { mdx: true });
});

test("MDX components: hand-built, quotes and ampersands in strings, empty and self-closing", () => {
  const d = doc(
    comp("Callout", [prop("type", "tip"), prop("title", `他说 "好" 和 'ok' & A&amp;B`)], false, p("内容 ", t("粗", "bold")), ul(li(p("x")))),
    comp("Figure", [prop("src", "/a.png"), prop("alt", "A"), prop("wide", true, "boolean"), prop("n", "1 + 2", "expression")], true),
    comp("Empty", [], false),
    comp("Box", [], true, comp("Inner", [prop("k", "v")], false, p("deep"))),
  );
  const out = roundTrip(d, { mdx: true });
  assert(out.includes('<Figure src="/a.png" alt="A" wide n={1 + 2} />'), out);
  assert(out.includes("<Empty></Empty>"), out);
});

test("every rich node round-trips in a hand-built document", () => {
  const rich = doc(
    h(2, "公式 ", math("x"), " 与 ", t("键", "kbd")),
    table(tr(th("center", "h1"), th(null, "h2")), tr(td("center", "a"), td(null, t("b", "highlight")))),
    p("脚注", fnRef("1"), "，公式 ", math("e^{i\\pi}"), "，", t("高亮", "highlight"), "，", t("Esc", "kbd")),
    mathBlock("\\sum_{i=1}^n i"),
    details(false, ["标题"], p("正文 ", t("粗", "bold")), ul(li(p("项"))), mathBlock("y")),
    callout("tip", p("含 ", fnRef("1"), " 和 ", math("z"))),
    ul(li(p("表格在列表里"), table(tr(th(null, "x")), tr(td(null, "y"))))),
    fnDef("1", p("脚注内容 ", math("q")), p("第二段")),
  );
  roundTrip(rich);
  roundTrip(rich, { mdx: true });
  roundTrip(doc(...rich.content, comp("Note", [prop("a", "b")], false, details(true, ["s"], p("x")))), { mdx: true });
});

// ---------------------------------------------------------------------------------------------
// 8. HTML / JSX images

test("HTML images in the posts are image nodes and edit in place", () => {
  for (const post of posts.filter((x) => /pyrite-ide-v1-[23]/.test(x.file))) {
    const d = parseBody(post.body, { mdx: post.mdx });
    const images = d.content.map((b, i) => [b, i]).filter(([b]) => b.type === "image");
    assert(images.length >= 2, post.file);
    eq(d.content.filter((b) => b.type === "rawBlock").length, 0, "no raw blocks left");
    for (const [block, i] of images) {
      const tag = block.attrs.md;
      eq(block.attrs.html, tag);
      assert(block.attrs.width && block.attrs.height && block.attrs.src.startsWith("https://"), "attrs read");
      const edits = [
        [(a) => (a.alt = "新的说明"), tag.replace(`alt="${block.attrs.alt}"`, 'alt="新的说明"')],
        [(a) => (a.width = "300"), tag.replace(`width="${block.attrs.width}"`, 'width="300"')],
        [(a) => (a.src = "/assets/x.png"), tag.replace(block.attrs.src, "/assets/x.png")],
        [(a) => (a.height = null), tag.replace(` height="${block.attrs.height}"`, "")],
        [(a) => (a.title = "标题"), tag.replace(" />", ' title="标题" />')],
      ];
      for (const [edit, expected] of edits) {
        const e = clone(d);
        edit(e.content[i].attrs);
        const out = serializeBody(e, { mdx: post.mdx });
        eq(onlyBlockChanged(e, out, i), expected, `${post.file} block ${i}`);
        roundTrip(e, { mdx: post.mdx });
      }
    }
  }
});

test("img tags: any attribute order and quoting, unknown attributes, > in quotes, uppercase", () => {
  const cases = [
    ["<IMG SRC=a.png ALT='x > y' class=\"pic\" loading=lazy>", { src: "a.png", alt: "x > y" }, (a) => (a.alt = "z"), "<IMG SRC=a.png ALT='z' class=\"pic\" loading=lazy>"],
    ["<img alt=\"A &amp; B\" src=\"/b.png\" width=10>", { src: "/b.png", alt: "A & B", width: "10" }, (a) => (a.width = "20 px"), '<img alt="A &amp; B" src="/b.png" width="20 px">'],
    ["<img\n  src=\"/c.png\"\n  style=\"border:0\"\n/>", { src: "/c.png" }, (a) => (a.alt = "C"), '<img\n  src="/c.png"\n  style="border:0" alt="C"\n/>'],
    ["<img src=\"/d.png\" alt=\"d\"></img>", { src: "/d.png", alt: "d" }, (a) => (a.alt = ""), '<img src="/d.png"></img>'],
    ["<img src=\"/e.png\" alt>", { src: "/e.png", alt: "" }, (a) => (a.alt = "E"), '<img src="/e.png" alt="E">'],
  ];
  for (const [tag, want, edit, expected] of cases) {
    const body = `intro\n\n${tag}\n\nafter\n`;
    const d = clone(parseBody(body));
    const img = d.content[1];
    eq(img.type, "image", tag);
    for (const [k, v] of Object.entries(want)) eq(img.attrs[k], v, `${tag} ${k}`);
    eq(serializeBody(d), body);
    edit(img.attrs);
    eq(serializeBody(d), `intro\n\n${expected}\n\nafter\n`);
    roundTrip(d);
  }
  // Not a lone img tag: stays raw (a block, or an atom inside a paragraph).
  for (const src of ['<img src="a.png"> and text', '<p><img src="a.png"></p>', '<img src="a.png">\n<img src="b.png">', '<img src="a.png" <b>']) {
    const d = parseBody(src);
    assert(d.content[0].type !== "image", src);
    eq(serializeBody(d), src);
  }
});

test("img inside a list item and a blockquote", () => {
  const body = '- item\n\n  <img src="/a.png" alt="a" />\n- next\n\n> <img src="/q.png">\n';
  const d = clone(parseBody(body));
  eq(serializeBody(d), body);
  d.content[0].content[0].content[1].attrs.alt = "A";
  d.content[1].content[0].attrs.width = "50";
  eq(serializeBody(d), body.replace('alt="a"', 'alt="A"').replace('<img src="/q.png">', '<img src="/q.png" width="50">'));
});

test("MDX JSX images: string and number literals, other expressions stay raw", () => {
  const body = '<img src="/a.png" alt="图" width={192} height="135" className="x" />\n\n<img src={url} />\n';
  const d = clone(parseBody(body, { mdx: true }));
  eq(d.content[0].type, "image");
  eq(JSON.stringify([d.content[0].attrs.width, d.content[0].attrs.height]), JSON.stringify(["192", "135"]));
  eq(d.content[1].type, "rawBlock");
  eq(serializeBody(d, { mdx: true }), body);
  d.content[0].attrs.width = "300";
  d.content[0].attrs.alt = "新图";
  eq(serializeBody(d, { mdx: true }), body.replace("width={192}", "width={300}").replace('alt="图"', 'alt="新图"'));
  roundTrip(d, { mdx: true });
});

test("images without a tag: Markdown unless sized", () => {
  eq(serializeBody(doc(img("/a.png", "A", "T"))), '![A](/a.png "T")\n');
  const sized = doc({ type: "image", attrs: { src: "/a.png", alt: "A", title: null, width: "100", height: null, html: null } });
  eq(roundTrip(sized), '<img src="/a.png" alt="A" width="100" />\n');
  roundTrip(sized, { mdx: true });
  const d = clone(parseBody("![A](/a.png)\n"));
  d.content[0].attrs.height = "80";
  eq(serializeBody(d), '<img src="/a.png" alt="A" height="80" />\n');
});

// ---------------------------------------------------------------------------------------------
// 9. Fuzz: random edits on real posts must parse back to the same document

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

test("fuzz: random edits round-trip and leave untouched blocks alone", () => {
  const random = rng(42);
  const pick = (arr) => arr[Math.floor(random() * arr.length)];
  const pieces = ["*", "**", "_", "`", "[", "]", "(", ")", "#", "# ", "> ", "- ", "1. ", "!", "<", "&amp;", "$", "~", "|", "\\", " ", "\n", "中文", "，", "。", "「", "」", "a", "1", "---", "\t"];
  let warned = 0;
  for (let round = 0; round < 300; round++) {
    const post = pick(posts);
    const d = clone(parseBody(post.body, { mdx: post.mdx }));
    const touched = new Set();
    let deleted = false;
    for (let e = 0; e < 1 + Math.floor(random() * 3); e++) {
      const i = Math.floor(random() * d.content.length);
      const texts = [];
      const walk = (n, parent) => {
        if (["text", "taskItem", "details", "inlineMath", "blockMath", "mdxComponent", "footnoteDefinition"].includes(n.type)) texts.push(n);
        (n.content ?? []).forEach((c) => walk(c, n));
      };
      walk(d.content[i]);
      const kind = random();
      // (Deleting a footnote / link definition legitimately turns its references into text.)
      if (kind < 0.1 && d.content[i].type !== "footnoteDefinition" && d.content[i].attrs?.label !== "链接定义") {
        d.content.splice(i, 1);
        deleted = true;
        continue;
      }
      if (kind < 0.2) {
        d.content.splice(i, 0, pick([p("new ", t("bold", "bold")), ul(li(p("n"))), code("js", null, "x"), h(2, "H")]));
        continue;
      }
      if (!texts.length) continue;
      const target = pick(texts);
      touched.add(d.content[i]);
      if (target.type === "taskItem") target.attrs.checked = !target.attrs.checked;
      else if (target.type === "details") target.attrs.open = !target.attrs.open;
      else if (target.type === "inlineMath" || target.type === "blockMath") target.attrs.latex += pick(["$", " x", "}", "\n"]);
      else if (target.type === "mdxComponent") target.attrs.props.forEach((q) => q.kind === "string" && (q.value += pick(pieces)));
      else if (target.type === "footnoteDefinition") target.content.push(p(pick(pieces) + "more"));
      else {
        const at = Math.floor(random() * (target.text.length + 1));
        target.text = target.text.slice(0, at) + pick(pieces) + pick(pieces) + target.text.slice(at);
      }
    }
    const warnings = [];
    const out = serializeBody(d, { mdx: post.mdx, warnings });
    const back = parseBody(out, { mdx: post.mdx });
    const a = normalize(d).content ?? [];
    const b = normalize(back).content ?? [];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      if (warnings.length) {
        warned++;
        if (process.env.DEBUG_FUZZ) console.log(warnings.map((w) => w.kind + " " + w.type + " " + JSON.stringify(w.text)).join("; "));
        continue;
      }
      const k = a.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(b[i]));
      throw new Error(`round ${round} (${post.file}): block ${k} differs\n      doc:  ${JSON.stringify(a[k]).slice(0, 400)}\n      back: ${JSON.stringify(b[k]).slice(0, 400)}\n      md: ${JSON.stringify(out.slice(0, 0))}`);
    }
    // Untouched original blocks appear verbatim.
    // (A deletion can make two lists of one kind adjacent; one of them then has to change.)
    if (!deleted) for (const block of d.content) if (block.attrs?.md && !touched.has(block)) assert(out.includes(block.attrs.md), "untouched block rewritten");
  }
  assert(warned < 30, `too many unrepresentable edits: ${warned}`);
});

// ---------------------------------------------------------------------------------------------

console.log(failures.join("\n"));
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;

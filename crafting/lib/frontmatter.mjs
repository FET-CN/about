// Content files (posts, personal spaces): `---` YAML frontmatter + Markdown/MDX body.
// Reading keeps enough layout information to write the file back byte-for-byte
// when nothing changed, and to touch only the lines of fields that did change.
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";

// Same parse options as Astro (src: @astrojs/internal-helpers/yaml), minus the
// timestamp tag so `date` stays a plain "YYYY-MM-DD" string for the UI.
const PARSE_OPTIONS = { schema: "core", merge: true };
// When writing, quote anything Astro's parser (core + timestamp) would not read back as a string.
const STRINGIFY_OPTIONS = { schema: "core", customTags: ["timestamp"], lineWidth: 0, flowCollectionPadding: false };

/**
 * Per collection: `keys` = canonical field order when writing; `defaults` = values that mean the
 * same as leaving the field out (compared by meaning, so they never cause a write on their own);
 * `dates` = fields written as plain YYYY-MM-DD; `optional` = the file may have no frontmatter at all.
 */
export const POST_SCHEMA = {
  keys: ["title", "author", "date", "summary", "cover", "source", "tags", "visibility", "draft"],
  defaults: { tags: [], visibility: "public", draft: false },
  dates: ["date"],
  optional: false,
};
export const SPACE_SCHEMA = { keys: ["title"], defaults: { title: "个人空间" }, dates: [], optional: true };
export const PAGE_SCHEMA = {
  keys: ["title", "description", "updated", "footer", "order", "draft"],
  defaults: { footer: false, draft: false },
  dates: ["updated"],
  optional: false,
};

/**
 * Splits a post file. Returns:
 * - hasFrontmatter, fmText (between the fences), bom, eol
 * - body (after the closing fence and one blank separator line, if present)
 * - gap: whether that blank separator line existed
 * - fmStartLine: 1-based file line of the first frontmatter line
 * - bodyLine: 1-based file line where `body` starts
 * - data (parsed object or {}), error ({ message, line } or null)
 * - keys: top-level keys in source order, `[{ key, index }]` (index = 0-based line in fmText)
 * `optional`: a file without any frontmatter is fine (the whole file is the body).
 */
export function parsePostFile(text, { optional = false } = {}) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const src = bom ? text.slice(1) : text;
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split("\n");
  const result = { bom, eol, hasFrontmatter: false, fmText: "", body: src, gap: false, fmStartLine: 0, bodyLine: 1, data: {}, error: null, keys: [] };

  if (lines[0]?.replace(/\r$/, "").trimEnd() !== "---") {
    if (!optional) result.error = { message: "文件开头没有 --- 包起来的 frontmatter。", line: 1 };
    return result;
  }
  const close = lines.findIndex((line, index) => index > 0 && line.replace(/\r$/, "").trimEnd() === "---");
  if (close === -1) {
    result.error = { message: "frontmatter 缺少结尾的 --- 行。", line: 1 };
    return result;
  }
  result.hasFrontmatter = true;
  result.fmStartLine = 2;
  result.fmText = lines
    .slice(1, close)
    .map((line) => line.replace(/\r$/, ""))
    .join("\n");
  let rest = lines.slice(close + 1).join("\n");
  let bodyLine = close + 2;
  if (rest.startsWith("\r\n") || rest.startsWith("\n")) {
    result.gap = true;
    rest = rest.slice(rest.startsWith("\r\n") ? 2 : 1);
    bodyLine += 1;
  }
  result.body = rest;
  result.bodyLine = bodyLine;

  const doc = YAML.parseDocument(result.fmText, PARSE_OPTIONS);
  if (doc.errors.length) {
    const error = doc.errors[0];
    const line = error.linePos?.[0]?.line;
    result.error = { message: `frontmatter 的 YAML 写法有误：${error.message.split("\n")[0].replace(/\s*at line \d+, column \d+:?\s*$/, "")}。`, line: line ? line + 1 : 2 };
    return result;
  }
  const data = doc.toJS();
  if (data === null || data === undefined) result.data = {};
  else if (typeof data !== "object" || Array.isArray(data)) result.error = { message: "frontmatter 应该是 键: 值 的形式。", line: 2 };
  else {
    result.data = data;
    result.keys = topLevelKeys(doc, result.fmText);
  }
  return result;
}

/** Top-level keys of a block mapping, `[{ key, index }]`; none for a flow mapping (`{ a: 1 }`). */
function topLevelKeys(doc, fmText) {
  if (!YAML.isMap(doc.contents) || doc.contents.flow) return [];
  const keys = [];
  for (const pair of doc.contents.items) {
    const offset = pair.key?.range?.[0];
    if (!YAML.isScalar(pair.key) || offset === undefined) return [];
    let index = 0;
    for (let i = fmText.indexOf("\n"); i !== -1 && i < offset; i = fmText.indexOf("\n", i + 1)) index++;
    keys.push({ key: String(pair.key.value), index });
  }
  // Two keys on one line can't be split into per-field chunks.
  return keys.every((entry, i) => i === 0 || entry.index > keys[i - 1].index) ? keys : [];
}

/** Top-level key → { line (1-based in file), chunk (original source lines, incl. nested/continuation lines) }. */
export function keyChunks(parsed) {
  const map = new Map();
  if (!parsed.hasFrontmatter || parsed.error) return map;
  const lines = parsed.fmText.split("\n");
  parsed.keys.forEach(({ key, index }, i) => {
    if (map.has(key)) return;
    const own = lines.slice(index, parsed.keys[i + 1]?.index ?? lines.length);
    // Trailing blank lines belong to the gap, not the field.
    while (own.length > 1 && !own.at(-1).trim()) own.pop();
    map.set(key, { line: parsed.fmStartLine + index, chunk: own.join("\n") });
  });
  return map;
}

export const deepEqual = isDeepStrictEqual;

const isEmpty = (value) => value === undefined || value === null || value === "";

/** Drops empty optionals and defaults so two frontmatters can be compared by meaning. */
export function normalizeFrontmatter(data, schema = POST_SCHEMA) {
  const out = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (isEmpty(value)) continue;
    if (key in schema.defaults && deepEqual(value, schema.defaults[key])) continue;
    out[key] = value;
  }
  return out;
}

/** `previous`: the field's original source chunk; a changed string keeps its quote style ("…" or '…'). */
function stringifyField(key, value, previous, schema) {
  if (schema.dates.includes(key) && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `${key}: ${value}`;
  const doc = new YAML.Document({ [key]: value }, STRINGIFY_OPTIONS);
  if (key === "tags") {
    const node = doc.get("tags", true);
    if (node) node.flow = true;
  }
  const quote = typeof value === "string" && !value.includes("\n") ? /^[^:]+:\s*(["'])/.exec(previous ?? "")?.[1] : undefined;
  if (quote) doc.get(key, true).type = quote === '"' ? "QUOTE_DOUBLE" : "QUOTE_SINGLE";
  return doc.toString(STRINGIFY_OPTIONS).replace(/\n$/, "");
}

/**
 * Builds the frontmatter text for `data`.
 * - Semantically unchanged → the original text, untouched.
 * - Otherwise known keys in canonical order, then any unknown keys; a field whose value
 *   did not change keeps its original source lines (quoting, comments), changed ones are re-serialized.
 */
export function serializeFrontmatter(data, original, schema = POST_SCHEMA) {
  const next = normalizeFrontmatter(data, schema);
  const usable = original && !original.error;
  if (usable && original.hasFrontmatter && deepEqual(next, normalizeFrontmatter(original.data, schema))) return original.fmText;
  const chunks = usable ? keyChunks(original) : new Map();
  const oldData = usable ? original.data : {};
  const extra = Object.keys(next).filter((key) => !schema.keys.includes(key));
  const lines = [];
  for (const key of [...schema.keys, ...extra]) {
    if (!(key in next)) continue;
    const value = next[key];
    const chunk = chunks.get(key);
    lines.push(chunk && deepEqual(oldData[key], value) ? chunk.chunk : stringifyField(key, value, chunk?.chunk, schema));
  }
  return lines.join("\n");
}

/**
 * Reassembles a file, keeping BOM, line endings and the blank line after the fence like the original.
 * A file that had no frontmatter (allowed for spaces) stays without one while there is nothing to put in it.
 */
export function buildPostFile(fmText, body, original) {
  const bom = original?.bom ?? "";
  const eol = original?.eol ?? "\n";
  if (original && !original.hasFrontmatter && !original.error && !fmText) return bom + (body ?? "");
  // Blank line between fence and body: as in the original; new or empty posts get one.
  const gap = original?.hasFrontmatter && original.body !== "" ? original.gap : true;
  const fm = eol === "\r\n" ? fmText.replace(/\r?\n/g, "\r\n") : fmText;
  const head = `---${eol}${fm}${fm ? eol : ""}---${eol}`;
  if (!body) return bom + head + (original?.hasFrontmatter && original.gap ? eol : "");
  return bom + head + (gap ? eol : "") + body;
}

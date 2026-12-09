// Byte-preserving JSON updates: `updateJsonText(text, next)` rewrites only the values that changed,
// so an edit to one member's tagline is a one-line diff whatever the file's formatting is.
// Unchanged values keep their exact source text; new values follow the file's indentation.
// Parsing (with source offsets) is jsonc-parser's; this module only decides what to re-render.

import { parseTree, printParseErrorCode } from "jsonc-parser";

const IDENTITY_KEYS = ["github", "id", "name", "label", "url"];

const define = (target, key, value) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });

/** jsonc-parser's tree → `{ type, start, end, value, entries | items }` (offsets into the text). */
function toNode(node) {
  const start = node.offset;
  const end = node.offset + node.length;
  if (node.type === "object") {
    const entries = node.children.map((property) => {
      const [key, child] = property.children;
      return { key: key.value, keyStart: key.offset, node: toNode(child) };
    });
    const value = {};
    // defineProperty: a "__proto__" key is data, as in JSON.parse.
    for (const entry of entries) define(value, entry.key, entry.node.value);
    return { type: "object", start, end, value, entries };
  }
  if (node.type === "array") {
    const items = node.children.map(toNode);
    return { type: "array", start, end, value: items.map((item) => item.value), items };
  }
  return { type: "scalar", start, end, value: node.value };
}

/** Strict JSON (no comments, no trailing commas) with source offsets; throws SyntaxError. */
export function parseJsonTree(text) {
  const errors = [];
  const tree = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false, allowEmptyContent: false });
  if (errors.length || !tree) {
    const { error, offset = 0 } = errors[0] ?? {};
    const line = text.slice(0, offset).split("\n").length;
    throw new SyntaxError(`JSON 写法有误：${error === undefined ? "内容为空" : printParseErrorCode(error)}（第 ${line} 行）`);
  }
  return toNode(tree);
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function identity(value) {
  if (!isPlainObject(value)) return `=${JSON.stringify(value)}`;
  const key = IDENTITY_KEYS.find((name) => typeof value[name] === "string");
  return key ? `${key}:${value[key]}` : null;
}

export function updateJsonText(text, nextInput) {
  const next = JSON.parse(JSON.stringify(nextInput));
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
  let root;
  try {
    root = parseJsonTree(text);
  } catch {
    return JSON.stringify(next, null, unit).replace(/\n/g, eol) + eol;
  }

  const lineIndent = (pos) => {
    const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
    return /^[ \t]*/.exec(text.slice(lineStart, pos))[0];
  };
  const fresh = (value, base) => JSON.stringify(value, null, unit).replace(/\n/g, eol + base);
  const isMultiline = (node, firstChildStart) => (firstChildStart === undefined ? true : /\n/.test(text.slice(node.start, firstChildStart)));

  // `between`: original text between the first two children (keeps "," vs ", " on one-line values).
  function layout(node, parts, open, close, firstChildStart, between) {
    if (!parts.length) return open + close;
    const base = lineIndent(node.start);
    if (!isMultiline(node, firstChildStart)) {
      const pad = text[node.start + 1] === " " ? " " : "";
      const separator = between && !between.includes("\n") ? between : ", ";
      return `${open}${pad}${parts.map((part) => part(null)).join(separator)}${pad}${close}`;
    }
    const childIndent = firstChildStart === undefined ? base + unit : lineIndent(firstChildStart);
    return `${open}${eol}${childIndent}${parts.map((part) => part(childIndent)).join(`,${eol}${childIndent}`)}${eol}${base}${close}`;
  }

  function render(node, value) {
    if (same(node.value, value)) return text.slice(node.start, node.end);
    if (node.type === "object" && isPlainObject(value)) return renderObject(node, value);
    if (node.type === "array" && Array.isArray(value)) return renderArray(node, value);
    return fresh(value, lineIndent(node.start));
  }

  function renderObject(node, value) {
    const keys = Object.keys(value);
    if (
      same(
        keys,
        node.entries.map((entry) => entry.key),
      )
    ) {
      let out = "";
      let pos = node.start;
      for (const entry of node.entries) {
        out += text.slice(pos, entry.node.start) + render(entry.node, value[entry.key]);
        pos = entry.node.end;
      }
      return out + text.slice(pos, node.end);
    }
    const byKey = new Map(node.entries.map((entry) => [entry.key, entry]));
    const parts = keys.map((key) => (indent) => {
      const entry = byKey.get(key);
      if (entry) return text.slice(entry.keyStart, entry.node.start) + render(entry.node, value[key]);
      return `${JSON.stringify(key)}: ${indent === null ? JSON.stringify(value[key]) : fresh(value[key], indent)}`;
    });
    const [first, second] = node.entries;
    return layout(node, parts, "{", "}", first?.keyStart, second && text.slice(first.node.end, second.keyStart));
  }

  function renderArray(node, value) {
    // Match new elements to old ones by identity (github/name/... or equal value), then by position.
    const used = new Set();
    const ids = node.items.map((item) => identity(item.value));
    const matches = value.map((element) => {
      const id = identity(element);
      if (id === null) return -1;
      const index = ids.findIndex((candidate, i) => candidate === id && !used.has(i));
      if (index !== -1) used.add(index);
      return index;
    });
    matches.forEach((match, i) => {
      if (match === -1 && i < node.items.length && !used.has(i) && identity(value[i]) === null && isPlainObject(node.items[i].value)) {
        matches[i] = i;
        used.add(i);
      }
    });
    if (value.length === node.items.length && matches.every((match, i) => match === i)) {
      let out = "";
      let pos = node.start;
      node.items.forEach((item, i) => {
        out += text.slice(pos, item.start) + render(item, value[i]);
        pos = item.end;
      });
      return out + text.slice(pos, node.end);
    }
    const parts = value.map((element, i) => (indent) => {
      const match = matches[i];
      if (match !== -1) return render(node.items[match], element);
      return indent === null ? JSON.stringify(element) : fresh(element, indent);
    });
    const [first, second] = node.items;
    return layout(node, parts, "[", "]", first?.start, second && text.slice(first.end, second.start));
  }

  const out = text.slice(0, root.start) + render(root, next) + text.slice(root.end);
  // Safety net: if patching ever produced something else, fall back to a clean rewrite.
  try {
    if (same(JSON.parse(out), next)) return out;
  } catch {
    // fall through
  }
  return JSON.stringify(next, null, unit).replace(/\n/g, eol) + eol;
}

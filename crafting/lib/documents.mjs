// Markdown documents with YAML frontmatter, one file per id: blog posts and personal spaces.
// The file mechanics both share: listing, reading, conflict-checked byte-preserving writes,
// creating and moving to the trash. What a field means lives in posts.mjs / spaces.mjs.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ROOT, toFile } from "./paths.mjs";
import { moveFile, rememberSelfWrite, sha1, trashFile, withLock, withLocks, writeFileAtomic } from "./fsutil.mjs";
import { buildPostFile, parsePostFile, serializeFrontmatter } from "./frontmatter.mjs";
import { HttpError, badRequest, notFound } from "./http.mjs";
import { recordRename, state, saveState } from "./state.mjs";

/** Short summary of the last check, for lists; `stale` = the file changed since. */
export function checkSummary(check, hash) {
  if (!check) return null;
  return {
    at: check.at,
    hash: check.hash,
    stale: check.hash !== hash,
    ok: check.ok,
    errors: check.items.filter((item) => item.level === "error").length,
    warnings: check.items.filter((item) => item.level === "warn").length,
  };
}

/**
 * `kind`: "post" | "space" (also the lock prefix and the `kind` in change lists and events).
 * `dir`: absolute directory; `schema`: frontmatter schema (frontmatter.mjs); `assertId(id)`: throws 400;
 * `normalizeId(id)`: canonical id (e.g. lower-cased); `noun`: Chinese name for messages;
 * `validate(frontmatter)`: cleaned frontmatter or throws 400; `detail(doc)`: the API object for a document.
 */
export function defineCollection({ kind, dir, schema, assertId, normalizeId = (id) => id, noun, validate, detail }) {
  const checkKey = (id) => (kind === "post" ? id : `${kind}:${id}`);
  const lock = (id, fn) => withLock(`${kind}:${id}`, fn);

  /** All files, keyed by id (file name without extension). `.md` wins over `.mdx` on a clash. */
  async function files() {
    let names = [];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const map = new Map();
    for (const name of names.sort()) {
      const match = /^(.+)\.(md|mdx)$/.exec(name);
      if (!match || name.startsWith(".")) continue;
      const id = normalizeId(match[1]);
      if (!map.has(id)) map.set(id, { id, ext: match[2], path: path.join(dir, name) });
    }
    return map;
  }

  /** Reads one document; null if there is no such file. */
  async function load(input, known) {
    const id = normalizeId(input);
    assertId(id);
    const entry = (known ?? (await files())).get(id);
    if (!entry) return null;
    let buffer;
    let info;
    try {
      [buffer, info] = await Promise.all([readFile(entry.path), stat(entry.path)]);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    const text = buffer.toString("utf8");
    const parsed = parsePostFile(text, { optional: schema.optional });
    return { ...entry, kind, file: toFile(entry.path), text, hash: sha1(buffer), mtime: info.mtime, parsed, check: state.checks[checkKey(id)] ?? null };
  }

  async function require(id) {
    const doc = await load(id);
    if (!doc) throw notFound(`找不到${noun} ${normalizeId(id)}。`);
    return doc;
  }

  async function list() {
    const known = await files();
    return (await Promise.all([...known.keys()].map((id) => load(id, known).catch(() => null)))).filter(Boolean);
  }

  /** PUT: `{ frontmatter, body?, baseHash }`; 409 with the current version when the file changed meanwhile. */
  const save = (input, body) =>
    lock(normalizeId(input), async () => {
      const doc = await require(input);
      const { frontmatter, body: text, baseHash } = body ?? {};
      if (typeof baseHash !== "string") throw badRequest(`缺少 baseHash：请带上读取${noun}时拿到的 hash。`, { baseHash: "必填。" });
      if (doc.hash !== baseHash) {
        throw new HttpError(409, "conflict", "文件在别处被改过了（可能是编辑器或另一个窗口）。请先看看最新内容再保存。", { current: detail(doc) });
      }
      if (text !== undefined && typeof text !== "string") throw badRequest("正文应该是文字。", { body: "应该是文字。" });
      const data = await validate(frontmatter);
      const content = buildPostFile(serializeFrontmatter(data, doc.parsed, schema), text ?? doc.parsed.body, doc.parsed);
      if (content !== doc.text) await writeFileAtomic(doc.path, content);
      return detail(await load(doc.id));
    });

  /**
   * Writes a new file `<id>.<ext>`; 409 if the id is taken. `frontmatter` is validated first;
   * `keep`: fields written out even when they hold the default value.
   */
  const create = (input, { ext = "md", frontmatter, body = "", keep = [] }) => {
    const id = normalizeId(input);
    assertId(id);
    if (ext !== "md" && ext !== "mdx") throw badRequest("文件类型只能是 md 或 mdx。", { ext: "只能是 md 或 mdx。" });
    return lock(id, async () => {
      if ((await files()).has(id)) throw new HttpError(409, "exists", `已经有 ID 为 ${id} 的${noun}了。`);
      const data = await validate(frontmatter);
      const defaults = Object.fromEntries(Object.entries(schema.defaults).filter(([key]) => !keep.includes(key)));
      await writeFileAtomic(path.join(dir, `${id}.${ext}`), buildPostFile(serializeFrontmatter(data, null, { ...schema, defaults }), body, null));
      return detail(await load(id));
    });
  };

  /** Moves the file to .crafting/trash/ (never unlinks). */
  const trash = (input) =>
    lock(normalizeId(input), async () => {
      const doc = await require(input);
      const target = await trashFile(doc.path);
      delete state.checks[checkKey(doc.id)];
      delete state.renames[doc.file];
      saveState();
      return { ok: true, id: doc.id, trashed: path.relative(ROOT, target) };
    });

  /** Renames `<id>.<ext>` to `<newId>.<ext>` (content untouched, so its check result carries over). */
  const rename = (input, newInput, { assertNewId = assertId } = {}) => {
    const id = normalizeId(input);
    const newId = normalizeId(newInput);
    assertId(id);
    assertNewId(newId);
    return withLocks([`${kind}:${id}`, `${kind}:${newId}`], async () => {
      const doc = await require(id);
      if (newId === id) return detail(doc);
      if ((await files()).has(newId)) throw new HttpError(409, "exists", `已经有 ID 为 ${newId} 的${noun}了。`);
      const target = path.join(dir, `${newId}.${doc.ext}`);
      rememberSelfWrite(target, doc.hash);
      await moveFile(doc.path, target);
      if (state.checks[checkKey(id)]) {
        state.checks[checkKey(newId)] = state.checks[checkKey(id)];
        delete state.checks[checkKey(id)];
      }
      // Remembered so review pairs the deletion with the new file.
      recordRename(doc.file, toFile(target));
      return detail(await load(newId));
    });
  };

  return { kind, dir, schema, noun, checkKey, lock, files, load, require, list, save, create, trash, rename, detail };
}

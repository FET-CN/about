// Review and publish: what differs from HEAD (the published version), diffs down to fields,
// history, and the write operations publish / discard / revert.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { diffArrays } from "diff";
import { MEMBERS_FILE, PROJECTS_FILE, fromFile, isPostId, isSpaceId, toFile } from "./paths.mjs";
import { backupToTrash, sha1, trashFile, withLock, withLocks, writeFileAtomic } from "./fsutil.mjs";
import { HttpError, badRequest, notFound } from "./http.mjs";
import { PAGE_SCHEMA, POST_SCHEMA, SPACE_SCHEMA, parsePostFile } from "./frontmatter.mjs";
import { state, saveState } from "./state.mjs";
import { runDocumentCheck } from "./checks.mjs";
import { membersProblems, readMembers } from "./data.mjs";
import { spaceTitle } from "./spaces.mjs";
import { notifyGit } from "./events.mjs";
import * as Git from "./git.mjs";

/** Directories that hold content; review, publish and the file endpoints stay inside them. */
export const SCOPE = ["src/content", "src/data", "public/assets"];
const MAX_UNIFIED = 400 * 1024;
const MAX_PUBLISH_FILES = 500;

/**
 * Validates an API `file` (project-relative, "/"-separated) and returns it normalized.
 * Anything absolute, with "..", or outside SCOPE is rejected.
 */
export function normalizeFile(input) {
  if (typeof input !== "string" || !input || input.length > 1024 || input.includes("\0") || input.includes("\\")) {
    throw badRequest("file 应该是项目里的相对路径，例如 src/content/blog/hello.md。", { file: "路径无效。" });
  }
  const file = path.posix.normalize(input.replace(/^\.\//, ""));
  if (file.startsWith("/") || file.split("/").includes("..") || !SCOPE.some((dir) => file.startsWith(`${dir}/`))) {
    throw badRequest(`只能操作 ${SCOPE.join("、")} 里的文件。`, { file: "不在内容目录里。" });
  }
  return file;
}

const DOCUMENT_KINDS = new Set(["post", "space", "page"]);
const SCHEMAS = { post: POST_SCHEMA, space: SPACE_SCHEMA, page: PAGE_SCHEMA };

/** "post" | "space" | "page" | "members" | "projects" | "asset" | "other", plus the document id. */
export function kindOf(file) {
  const post = /^src\/content\/blog\/([^/]+)\.(md|mdx)$/.exec(file);
  if (post && isPostId(post[1])) return { kind: "post", id: post[1] };
  const space = /^src\/content\/spaces\/([^/]+)\.(md|mdx)$/.exec(file);
  if (space && isSpaceId(space[1].toLowerCase())) return { kind: "space", id: space[1].toLowerCase() };
  const page = /^src\/content\/pages\/([^/]+)\.(md|mdx)$/.exec(file);
  if (page && isPostId(page[1])) return { kind: "page", id: page[1] };
  if (file === toFile(MEMBERS_FILE)) return { kind: "members" };
  if (file === toFile(PROJECTS_FILE)) return { kind: "projects" };
  if (file.startsWith("public/assets/")) return { kind: "asset" };
  return { kind: "other" };
}

/** Same lock keys as posts.mjs / data.mjs, so a discard never interleaves with an autosave. */
export function lockKey(file) {
  const { kind, id } = kindOf(file);
  return DOCUMENT_KINDS.has(kind) ? `${kind}:${id}` : fromFile(file);
}

const readWorktree = async (file) => {
  try {
    return await readFile(fromFile(file));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return null;
    throw error;
  }
};

// ---------- Status ----------

/**
 * Status of everything in SCOPE against HEAD:
 * `{ raw: Map(file → git status), entries: Map(file → { status, from? }) }`.
 * In `entries`, an uncommitted rename (old path deleted + new path untracked/added) becomes one
 * "renamed" entry on the new path with `from`; pairs come from renames Crafting made, or identical content.
 */
export async function changeIndex() {
  const raw = await Git.statusMap(SCOPE);
  const entries = new Map([...raw].map(([file, status]) => [file, { status }]));
  forgetStaleRenames(raw);
  const deleted = [...raw].filter(([, status]) => status === "deleted").map(([file]) => file);
  if (!deleted.length) return { raw, entries };
  const fresh = [...raw].filter(([, status]) => status === "untracked" || status === "added").map(([file]) => file);
  const pair = (file, from) => {
    entries.set(file, { status: "renamed", from });
    entries.delete(from);
  };
  for (const [file, from] of Object.entries(state.renames)) {
    if (fresh.includes(file) && entries.get(from)?.status === "deleted") pair(file, from);
  }
  const unpairedDeleted = deleted.filter((file) => entries.get(file)?.status === "deleted");
  const unpairedFresh = fresh.filter((file) => entries.get(file)?.status !== "renamed");
  if (unpairedDeleted.length && unpairedFresh.length) {
    const [before, after] = await Promise.all([Git.headBlobIds(unpairedDeleted), Git.worktreeBlobIds(unpairedFresh)]);
    for (const file of unpairedFresh) {
      const from = unpairedDeleted.find((candidate) => entries.get(candidate)?.status === "deleted" && before.get(candidate) === after.get(file));
      if (from) pair(file, from);
    }
  }
  return { raw, entries };
}

/** A recorded rename stops mattering once either side is committed or restored. */
function forgetStaleRenames(raw) {
  let changed = false;
  for (const [file, from] of Object.entries(state.renames)) {
    const fresh = raw.get(file) === "untracked" || raw.get(file) === "added";
    if (!fresh || raw.get(from) !== "deleted") {
      delete state.renames[file];
      changed = true;
    }
  }
  if (changed) saveState();
}

/** `{ status, from }` for one file: "clean" when unchanged; null when not a repository. */
export async function fileGitStatus(file) {
  if (!(await Git.repo())) return null;
  const { entries } = await changeIndex();
  const entry = entries.get(file);
  return entry ? { status: entry.status, from: entry.from ?? null } : { status: "clean", from: null };
}

/**
 * Map file → status string for list views (null when not a repository).
 * `lookup.changed(file)`: whether git lists the file at all (a missing file that was never committed is not "clean").
 */
export async function statusLookup() {
  if (!(await Git.repo())) return null;
  const { entries } = await changeIndex();
  const lookup = (file) => entries.get(file)?.status ?? "clean";
  lookup.changed = (file) => entries.has(file);
  return lookup;
}

/** HEAD version of a file as text (following an uncommitted rename), or null. */
export async function publishedText(file, from = null) {
  if (!(await Git.repo())) return null;
  const buffer = await Git.showFile(from ?? file);
  return buffer ? buffer.toString("utf8") : null;
}

/** `published` for post and space details: `{ frontmatter, body, error }` from HEAD, or null. */
export function publishedPost(text, { optional = false } = {}) {
  if (text === null) return null;
  const parsed = parsePostFile(text, { optional });
  return { frontmatter: parsed.data, body: parsed.body, error: parsed.error?.message ?? null };
}

export function publishedJson(text) {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function postTitle(text) {
  if (text === null) return null;
  const { data } = parsePostFile(text);
  return typeof data.title === "string" ? data.title : null;
}

const KIND_ORDER = { post: 0, page: 1, space: 2, members: 3, projects: 4, asset: 5, other: 6 };
const STATIC_TITLES = { members: "成员资料", projects: "作品列表" };
const DATA_TITLES = { "src/data/link-previews.json": "链接预览（预取）", "src/data/github.json": "GitHub 数据（预取）" };

/** GET /changes */
export async function listChanges() {
  await Git.requireRepo();
  const { entries } = await changeIndex();
  const members = [...entries.keys()].some((file) => kindOf(file).kind === "space") ? ((await readMembers().catch(() => null))?.members ?? []) : [];
  const list = await Promise.all(
    [...entries].map(async ([file, entry]) => {
      const { kind, id } = kindOf(file);
      let title = STATIC_TITLES[kind] ?? DATA_TITLES[file] ?? path.posix.basename(file);
      if (kind === "space") title = spaceTitle(members.find((member) => member.github?.toLowerCase() === id), id);
      if (kind === "post" || kind === "page") {
        const text = entry.status === "deleted" ? await publishedText(file) : ((await readWorktree(file))?.toString("utf8") ?? null);
        title = postTitle(text) ?? id;
      }
      return { kind, ...(id ? { id } : {}), file, status: entry.status, ...(entry.from ? { from: entry.from } : {}), title };
    }),
  );
  return list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.file.localeCompare(b.file));
}

// ---------- Field-level diffs ----------

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keyPath = (base, key) => (/^[A-Za-z_$][\w$-]*$/.test(key) ? (base ? `${base}.${key}` : key) : `${base}[${JSON.stringify(key)}]`);

function diffValue(at, before, after, out) {
  if (same(before, after)) return;
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...Object.keys(after), ...Object.keys(before).filter((key) => !(key in after))];
    for (const key of keys) diffValue(keyPath(at, key), before[key], after[key], out);
    return;
  }
  // Lists of objects (works, links, facts): per item. Otherwise the whole list is one field.
  if (Array.isArray(before) && Array.isArray(after) && before.every(isPlainObject) && after.every(isPlainObject)) {
    if (isReorder(before, after)) {
      const old = new Map(before.map((item) => [identity(item), item]));
      after.forEach((item, index) => diffValue(`${at}[${index}]`, old.get(identity(item)), item, out));
      const shown = (item) => identity(item).slice(identity(item).indexOf(":") + 1);
      out.push({ path: `${at}:order`, before: before.map(shown), after: after.map(shown) });
    } else if (before.length === after.length) before.forEach((item, index) => diffValue(`${at}[${index}]`, item, after[index], out));
    else diffItems(at, before, after, out);
    return;
  }
  out.push({ path: at, before: before === undefined ? null : before, after: after === undefined ? null : after });
}

// Same identity keys as jsonedit.mjs uses to keep list items apart.
const IDENTITY_KEYS = ["github", "id", "name", "label", "url"];
const identity = (item) => {
  const key = IDENTITY_KEYS.find((name) => typeof item[name] === "string");
  return key ? `${key}:${item[key]}` : null;
};

/** The same distinct identities in another order. */
function isReorder(before, after) {
  const a = before.map(identity);
  const b = after.map(identity);
  if (a.length !== b.length || a.includes(null) || new Set(a).size !== a.length || same(a, b)) return false;
  return same([...a].sort(), [...b].sort());
}

/**
 * Items added or removed: unchanged items are matched (diff's LCS); within a changed stretch,
 * items with the same identity (label, name, …) and then the rest by position are diffed field by
 * field; what is left over is a whole-item addition/removal. Paths use the index in the list the
 * item exists in (`facts[2]`).
 */
function diffItems(at, before, after, out) {
  let i = 0;
  let j = 0;
  const changes = diffArrays(before, after, { comparator: same });
  for (let k = 0; k < changes.length; k++) {
    const change = changes[k];
    if (!change.added && !change.removed) {
      i += change.count;
      j += change.count;
      continue;
    }
    const next = changes[k + 1];
    const removed = (change.removed ? change.value : []).map((item, n) => ({ item, index: i + n }));
    const added = (change.removed && next?.added ? (k++, next.value) : change.added ? change.value : []).map((item, n) => ({ item, index: j + n }));
    i += removed.length;
    j += added.length;
    const pairs = [];
    for (const entry of added) {
      const id = identity(entry.item);
      const match = id && removed.find((old) => !old.used && identity(old.item) === id);
      if (match) {
        match.used = entry.used = true;
        pairs.push([match, entry]);
      }
    }
    const restRemoved = removed.filter((entry) => !entry.used);
    const restAdded = added.filter((entry) => !entry.used);
    while (restRemoved.length && restAdded.length) pairs.push([restRemoved.shift(), restAdded.shift()]);
    for (const [old, now] of pairs) diffValue(`${at}[${now.index}]`, old.item, now.item, out);
    for (const old of restRemoved) out.push({ path: `${at}[${old.index}]`, before: old.item, after: null });
    for (const now of restAdded) out.push({ path: `${at}[${now.index}]`, before: null, after: now.item });
  }
}

/** Lists keyed by an identity (members by github, projects by name): `members[eliot-flowecho].tagline`. */
function diffKeyedList(at, before, after, idKey, out) {
  if (!Array.isArray(before) || !Array.isArray(after)) return diffValue(at, before, after, out);
  const id = (item) => (isPlainObject(item) && typeof item[idKey] === "string" ? item[idKey] : null);
  if ([...before, ...after].some((item) => id(item) === null)) return diffValue(at, before, after, out);
  const old = new Map(before.map((item) => [id(item), item]));
  const now = new Set(after.map(id));
  for (const item of after) diffValue(`${at}[${id(item)}]`, old.get(id(item)), item, out);
  for (const item of before) if (!now.has(id(item))) out.push({ path: `${at}[${id(item)}]`, before: item, after: null });
  const order = (list) => list.map(id).filter((key) => old.has(key) && now.has(key));
  if (!same(order(before), order(after))) out.push({ path: `${at}:order`, before: before.map(id), after: after.map(id) });
}

function jsonFields(beforeText, afterText, listKey, idKey) {
  const parse = (text) => (text === null ? {} : JSON.parse(text));
  const before = parse(beforeText);
  const after = parse(afterText);
  const out = [];
  const keys = [...Object.keys(after), ...Object.keys(before).filter((key) => !(key in after))];
  for (const key of keys) {
    if (key === listKey) diffKeyedList(key, before[key], after[key], idKey, out);
    else diffValue(keyPath("", key), before[key], after[key], out);
  }
  return out;
}

function frontmatterFields(beforeText, afterText, schema = POST_SCHEMA) {
  const parse = (text) => (text === null ? null : parsePostFile(text, { optional: schema.optional }));
  const before = parse(beforeText);
  const after = parse(afterText);
  if (before?.error || after?.error) throw new Error((after?.error ?? before.error).message);
  const a = before?.data ?? {};
  const b = after?.data ?? {};
  const keys = [...schema.keys, ...Object.keys(b), ...Object.keys(a)].filter((key, index, list) => list.indexOf(key) === index && (key in a || key in b));
  const fields = [];
  for (const key of keys) {
    if (!same(a[key], b[key])) fields.push({ path: key, before: a[key] ?? null, after: b[key] ?? null });
  }
  return { fields, bodyChanged: (before?.body ?? "") !== (after?.body ?? "") };
}

const isBinary = (buffer) => buffer !== null && buffer.subarray(0, 8000).includes(0);

/** GET /diff?file= */
export async function fileDiff(input) {
  const file = normalizeFile(input);
  await Git.requireRepo();
  const { entries } = await changeIndex();
  const entry = entries.get(file) ?? { status: "clean" };
  const from = entry.from ?? null;
  const base = (await Git.headHash()) ?? Git.EMPTY_TREE;
  const [beforeBuffer, afterBuffer] = await Promise.all([Git.showFile(from ?? file), entry.status === "deleted" ? null : readWorktree(file)]);

  let unified = "";
  if (entry.status === "untracked") unified = await Git.diffUntracked(file);
  else if (entry.status === "renamed") unified = await Git.diffRename(from, file, base);
  else if (entry.status !== "clean") unified = await Git.diffTracked([file], base);
  const truncated = unified.length > MAX_UNIFIED;
  if (truncated) unified = unified.slice(0, unified.lastIndexOf("\n", MAX_UNIFIED) + 1);

  const result = { file, status: entry.status, ...(from ? { from } : {}), unified, truncated, binary: isBinary(beforeBuffer) || isBinary(afterBuffer) };
  if (entry.status === "clean" || result.binary) return result;
  const beforeText = beforeBuffer?.toString("utf8") ?? null;
  const afterText = afterBuffer?.toString("utf8") ?? null;
  const { kind } = kindOf(file);
  try {
    if (DOCUMENT_KINDS.has(kind)) Object.assign(result, frontmatterFields(beforeText, afterText, SCHEMAS[kind]));
    else if (kind === "members") result.fields = jsonFields(beforeText, afterText, "members", "github");
    else if (kind === "projects") result.fields = jsonFields(beforeText, afterText, "projects", "name");
  } catch (error) {
    // Unparsable on one side: the unified diff is still there.
    result.fields = null;
    result.fieldsError = `无法逐字段比较：${error.message}`;
  }
  return result;
}

// ---------- History ----------

/** GET /history?file= (follows renames, including an uncommitted one). */
export async function fileHistory(input) {
  const file = normalizeFile(input);
  await Git.requireRepo();
  let entries = await Git.fileHistory(file);
  if (!entries.length) {
    const status = await fileGitStatus(file);
    if (status?.from) entries = await Git.fileHistory(status.from);
  }
  return entries.map(({ hash, shortHash, subject, author, date, file: at }) => ({ hash, shortHash, subject, author, date, file: at }));
}

/** Content of `file` at `rev`, looking up its old name when it was renamed since. `{ rev, file, buffer }` */
async function contentAt(file, rev) {
  await Git.requireRepo();
  const hash = await Git.resolveRev(rev);
  if (!hash) throw notFound(`找不到版本 ${rev}。`);
  let buffer = await Git.showFile(file, hash);
  let at = file;
  if (!buffer) {
    const history = await fileHistory(file);
    const match = history.find((entry) => entry.hash === hash);
    if (match && match.file !== file) {
      buffer = await Git.showFile(match.file, hash);
      at = match.file;
    }
  }
  if (!buffer) throw notFound(`版本 ${hash.slice(0, 7)} 里没有 ${file}。`);
  return { rev: hash, file: at, buffer };
}

/** GET /file-at?file=&rev= */
export const fileAt = async (input, rev) => contentAt(normalizeFile(input), rev);

// ---------- Writes ----------

/** POST /revert { file, rev }: the working file becomes the content at `rev` (not committed). */
export async function revertFile({ file: input, rev } = {}) {
  const file = normalizeFile(input);
  const { buffer, rev: hash, file: source } = await contentAt(file, rev);
  return withLock(lockKey(file), async () => {
    const current = await readWorktree(file);
    let backup = null;
    if (!current || !current.equals(buffer)) {
      // Uncommitted work would be lost otherwise; committed content is in git anyway.
      if (current && (await Git.statusMap([file])).has(file)) backup = toFile(await backupToTrash(fromFile(file)));
      await writeFileAtomic(fromFile(file), buffer);
    }
    notifyGit();
    return { ok: true, file, rev: hash, source, hash: sha1(buffer), backup };
  });
}

/**
 * POST /discard { file }: back to HEAD. Modified/deleted files are restored (the current content is
 * copied to .crafting/trash/ first); untracked/added files move to .crafting/trash/.
 * Discarding the new path of an uncommitted rename also restores the old path.
 */
export async function discardFile({ file: input } = {}) {
  const file = normalizeFile(input);
  await Git.requireRepo();
  const peek = (await changeIndex()).entries.get(file);
  if (!peek) return { ok: true, file, restored: [], trashed: [] };
  const files = peek.from ? [file, peek.from] : [file];
  return withLocks([...files.map(lockKey), "git"], async () => {
    // Look again under the lock: an autosave or another discard may have landed meanwhile.
    const entry = (await changeIndex()).entries.get(file);
    if (!entry || (entry.from ?? null) !== (peek.from ?? null)) {
      if (!entry) return { ok: true, file, restored: [], trashed: [] };
      throw new HttpError(409, "changed", "这个文件的状态刚刚变了，刷新后再试。");
    }
    const restored = [];
    const trashed = [];
    try {
      if (entry.status === "untracked" || entry.status === "added" || entry.status === "renamed") {
        if (await readWorktree(file)) trashed.push(toFile(await trashFile(fromFile(file))));
        if (entry.status !== "untracked") await Git.unstage([file]);
        if (entry.from) {
          await Git.restoreFromHead([entry.from]);
          restored.push(entry.from);
        }
      } else {
        if (await readWorktree(file)) trashed.push(toFile(await backupToTrash(fromFile(file))));
        await Git.restoreFromHead([file]);
        restored.push(file);
      }
    } catch (error) {
      throw Git.gitHttpError(error, "撤销改动");
    } finally {
      if (state.renames[file]) {
        delete state.renames[file];
        saveState();
      }
      notifyGit();
    }
    return { ok: true, file, restored, trashed };
  });
}

/** POST /discard { files }: several at once (the review page's "放弃选中的改动"). */
export async function discardFiles({ files } = {}) {
  if (!Array.isArray(files) || !files.length) throw badRequest("要放弃哪些文件的改动？", { files: "必填。" });
  const results = [];
  for (const file of new Set(files)) results.push(await discardFile({ file }));
  return { ok: true, results, trashed: results.flatMap((result) => result.trashed) };
}

/**
 * POST /publish { files, message, push? }: commits exactly `files` (nothing else, whatever is
 * staged or modified elsewhere). Posts among them must pass their checks (409 otherwise).
 */
export async function publish({ files, message, push = false } = {}) {
  await Git.requireRepo();
  if (!Array.isArray(files) || !files.length) throw badRequest("要发布哪些文件？files 应该是非空的列表。", { files: "必填。" });
  if (files.length > MAX_PUBLISH_FILES) throw badRequest(`一次最多发布 ${MAX_PUBLISH_FILES} 个文件。`, { files: "太多了。" });
  const wanted = [...new Set(files.map(normalizeFile))];
  if (typeof message !== "string" || !message.trim()) throw badRequest("请写一句发布说明。", { message: "不能为空。" });
  if (message.length > 5000) throw badRequest("发布说明太长了。", { message: "最多 5000 字。" });
  if (typeof push !== "boolean") throw badRequest("push 只能是 true 或 false。", { push: "只能是 true 或 false。" });
  if (!(await Git.currentBranch()) && (await Git.headHash())) {
    throw new HttpError(
      409,
      "detached_head",
      "当前不在任何分支上（detached HEAD），在这里提交很容易丢失。先在终端切换到一个分支（例如 git switch main）再发布。",
    );
  }
  if (!(await Git.identity())) {
    throw new HttpError(
      409,
      "no_identity",
      'git 还不知道你是谁，无法提交。在终端运行 git config --global user.name "你的名字" 和 git config --global user.email "你的邮箱" 后再试。',
    );
  }

  return withLocks([...wanted.map(lockKey), "git"], async () => {
    const { raw } = await changeIndex();
    const targets = wanted.filter((file) => raw.has(file));
    const skipped = wanted.filter((file) => !raw.has(file));
    if (!targets.length) throw new HttpError(409, "nothing_to_publish", "这些文件和已发布的版本一样，没有要发布的改动。", { skipped });

    // Gate: checks for documents that still exist (keyed by post id, "space:<login>", "page:<slug>"),
    // valid JSON for data files, and the member rules for members.json.
    const checks = {};
    const documents = targets.filter((file) => DOCUMENT_KINDS.has(kindOf(file).kind) && raw.get(file) !== "deleted");
    await Promise.all(
      documents.map(async (file) => {
        const { kind, id } = kindOf(file);
        checks[kind === "post" ? id : `${kind}:${id}`] = await runDocumentCheck(kind, id);
      }),
    );
    const failing = Object.entries(checks).filter(([, result]) => !result.ok);
    if (failing.length) {
      const names = failing.map(([key]) => key.replace(/^space:(.+)$/, "$1 的个人空间").replace(/^page:(.+)$/, "页面 /$1/")).join("、");
      throw new HttpError(409, "checks_failed", `${names} 的检查有错误，修好后再发布。`, { checks });
    }
    const invalid = {};
    for (const file of targets.filter((name) => name.endsWith(".json") && raw.get(name) !== "deleted")) {
      let data;
      try {
        data = JSON.parse((await readWorktree(file)).toString("utf8"));
      } catch (error) {
        invalid[file] = `不是有效的 JSON：${error.message}`;
        continue;
      }
      if (kindOf(file).kind === "members") Object.assign(invalid, await membersProblems(data));
    }
    if (Object.keys(invalid).length) throw new HttpError(409, "invalid_file", "有文件格式不对，修好后再发布。", { fields: invalid, checks });

    let commit;
    try {
      const untracked = targets.filter((file) => raw.get(file) === "untracked");
      commit = await Git.commitOnly(targets, untracked, message.trim());
    } catch (error) {
      throw Git.gitHttpError(error, "提交");
    } finally {
      notifyGit();
    }
    const committed = await Git.commitFiles(commit.hash);
    for (const file of committed) delete state.renames[file];
    saveState();

    const pushResult = push ? await Git.pushHead() : { pushed: false, pushError: null };
    notifyGit();
    return { commit, files: committed, skipped, pushed: pushResult.pushed, pushError: pushResult.pushError, checks };
  });
}

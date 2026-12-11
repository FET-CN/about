// The asset library (public/assets): listing with dimensions, type and where each file is used,
// uploads, rename/move with reference updates, and delete (to the trash).
import { readdir, readFile, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { imageSize } from "image-size";
import { imageSizeFromFile } from "image-size/fromFile";
import { getMimeType } from "hono/utils/mime";
import {
  ASSETS_DIR,
  BLOG_ASSETS_DIR,
  DATA_DIR,
  MEMBERS_FILE,
  PAGE_ASSETS_DIR,
  PROJECTS_FILE,
  ROOT,
  SPACE_ASSETS_DIR,
  fromFile,
  isPostId,
  isSpaceId,
  safeJoin,
  toFile,
} from "./paths.mjs";
import { moveFile, rememberSelfWrite, sha1, trashFile, withLock, withLocks, writeFileAtomic } from "./fsutil.mjs";
import { HttpError, badRequest, notFound } from "./http.mjs";
import { notifyGit } from "./events.mjs";
import { posts } from "./posts.mjs";
import { spaceTitle, spaces } from "./spaces.mjs";
import { pages } from "./pages.mjs";
import { updateJsonText } from "./jsonedit.mjs";
import { parsePostFile } from "./frontmatter.mjs";
import { recordRename, state, saveState } from "./state.mjs";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"]);
const UPLOAD_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ".mp4", ".webm", ".pdf"]);
// What image-size reports for each extension we accept.
const IMAGE_TYPES = { ".png": "png", ".jpg": "jpg", ".jpeg": "jpg", ".gif": "gif", ".webp": "webp", ".avif": "avif", ".svg": "svg" };
export { MAX_UPLOAD_BYTES };

const PUBLIC_PREFIX = "/assets/";
const SRC_DIR = path.join(ROOT, "src");
// Generated caches, not hand-written references.
const SKIP_DATA = new Set(["github.json", "link-previews.json"]);
const CODE_EXTENSIONS = new Set([".astro", ".ts", ".tsx", ".js", ".mjs", ".jsx", ".css", ".md", ".mdx", ".json"]);

// ---------- Paths ----------

const urlPath = (absolute) => "/" + toFile(absolute).replace(/^public\//, "");
const relativeName = (absolute) => path.relative(ASSETS_DIR, absolute).split(path.sep).join("/");
const nfc = (value) => value.normalize("NFC");

/** `/assets/a/b.png` or `public/assets/a/b.png` → absolute path inside public/assets, or 400. */
function assetFile(input, field = "path") {
  if (typeof input !== "string" || !input || input.includes("\0") || input.includes("\\")) throw badRequest("资源路径无效。", { [field]: "路径无效。" });
  const rel = input.startsWith(PUBLIC_PREFIX) ? input.slice(PUBLIC_PREFIX.length) : input.startsWith("public/assets/") ? input.slice("public/assets/".length) : null;
  if (rel === null) throw badRequest("资源路径要以 /assets/ 开头。", { [field]: "要以 /assets/ 开头。" });
  const file = rel.split("/").includes("..") ? null : safeJoin(ASSETS_DIR, rel);
  if (!file || file === ASSETS_DIR) throw badRequest("只能操作 public/assets 里的文件。", { [field]: "不在 public/assets 里。" });
  return file;
}

const SEGMENT_RE = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u;

/** A folder under public/assets ("" = the top) → absolute path; 400 for anything that escapes or looks odd. */
export function assetFolder(input) {
  const value = String(input ?? "").replace(/^\/+|\/+$/g, "").replace(/^(?:public\/)?assets(?:\/|$)/, "");
  if (!value) return ASSETS_DIR;
  const segments = value.split("/");
  if (value.includes("\\") || segments.some((segment) => !SEGMENT_RE.test(segment) || segment.length > 80)) {
    throw badRequest("文件夹名只能用文字、数字、- 和 _，用 / 分隔，例如 blog/my-post。", { folder: "文件夹名无效。" });
  }
  const dir = safeJoin(ASSETS_DIR, segments.join("/"));
  if (!dir) throw badRequest("只能放在 public/assets 里。", { folder: "不在 public/assets 里。" });
  return dir;
}

/**
 * A file name that is safe in a URL and on every file system: letters (CJK included), digits, "-", "_", ".".
 * "My Photo (1).PNG" → "my-photo-1.png".
 */
export function safeName(input) {
  const base = path.posix.basename(String(input ?? "").replace(/\\/g, "/")).normalize("NFC");
  const ext = path.posix.extname(base).toLowerCase();
  const stem = base
    .slice(0, base.length - ext.length)
    .replace(/[A-Z]/g, (char) => char.toLowerCase())
    .replace(/[^\p{L}\p{N}_.-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return { stem: stem || "image", ext };
}

// ---------- Image facts ----------

/** `{ width, height, type }` as displayed (EXIF rotation applied), or null. */
function sizeOf(result) {
  if (!result?.width || !result?.height) return null;
  const turned = result.orientation >= 5 && result.orientation <= 8;
  return { width: turned ? result.height : result.width, height: turned ? result.width : result.height, type: result.type };
}

function bufferSize(buffer) {
  try {
    return sizeOf(imageSize(buffer));
  } catch {
    return null;
  }
}

const typeOf = (file) => getMimeType(file)?.split(";")[0] ?? (path.extname(file).slice(1).toLowerCase() || "file");

const sizeCache = new Map(); // absolute path → { key, size }

async function cachedSize(file, info) {
  if (!IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) return null;
  const key = `${info.size}:${info.mtimeMs}`;
  const hit = sizeCache.get(file);
  if (hit?.key === key) return hit.size;
  const size = await imageSizeFromFile(file).then(sizeOf, () => null);
  sizeCache.set(file, { key, size });
  return size;
}

async function walk(dir, out, accept = () => true) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return out;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out, accept);
    else if (entry.isFile() && accept(full)) out.push(full);
  }
  return out;
}

// ---------- References ----------

// A site path in text: `/assets/…` not preceded by another path (github.com/user-attachments/assets/ is not ours).
const REF_RE = /(?:https?:\/\/(?:www\.)?flowecho\.org|(?<![\w.~/%-]))(\/assets\/[^\s)"'<>\]`?#|]+)/g;
const TRAILING_RE = /[.,;:!?。，；：！？）]+$/;

function decodePath(value) {
  try {
    return nfc(decodeURI(value));
  } catch {
    return nfc(value);
  }
}

function pathsInText(text, out = new Set()) {
  for (const match of text.matchAll(REF_RE)) out.add(decodePath(match[1].replace(TRAILING_RE, "")));
  return out;
}

/** Paths a JSON value refers to: `/assets/…` anywhere in strings, and bare names relative to public/assets. */
function pathsInJson(value, out = new Set()) {
  if (typeof value === "string") {
    pathsInText(value, out);
    if (/^[^/\s:][^\s:]*\.[a-z0-9]{2,5}$/i.test(value)) out.add(nfc(PUBLIC_PREFIX + value));
  } else if (Array.isArray(value)) value.forEach((item) => pathsInJson(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => pathsInJson(item, out));
  return out;
}

const STATIC_TITLES = { members: "成员资料", projects: "作品列表" };
const TEXT_KINDS = new Set(["post", "page", "space"]);

/** Every file that may refer to assets: `{ kind, abs, id? }`. kind "site" = other source files under src/. */
async function referenceSources() {
  const [postFiles, spaceFiles, pageFiles, code] = await Promise.all([
    posts.files(),
    spaces.files(),
    pages.files(),
    walk(SRC_DIR, [], (file) => CODE_EXTENSIONS.has(path.extname(file).toLowerCase())),
  ]);
  const documents = [
    ...[...postFiles.values()].map((entry) => ({ kind: "post", id: entry.id, abs: entry.path })),
    ...[...pageFiles.values()].map((entry) => ({ kind: "page", id: entry.id, abs: entry.path })),
    ...[...spaceFiles.values()].map((entry) => ({ kind: "space", id: entry.id, abs: entry.path })),
  ];
  const taken = new Set(documents.map((entry) => entry.abs));
  // Shadowed duplicates (x.mdx next to x.md) are not documents; don't count them as site code either.
  for (const dir of [posts.dir, spaces.dir, pages.dir]) for (const file of code) if (path.dirname(file) === dir) taken.add(file);
  taken.add(MEMBERS_FILE).add(PROJECTS_FILE);
  return [
    ...documents,
    { kind: "members", abs: MEMBERS_FILE },
    { kind: "projects", abs: PROJECTS_FILE },
    ...code
      .filter((file) => !taken.has(file) && !(path.dirname(file) === DATA_DIR && SKIP_DATA.has(path.basename(file))))
      .map((file) => ({ kind: "site", abs: file })),
  ];
}

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Users inside one source file: `[{ kind, id, file, title, paths }]` (members/projects: one per member/project). */
function scanSource(source, text, names) {
  const file = toFile(source.abs);
  const entry = (extra, paths) => ({ kind: source.kind, file, ...extra, paths });
  if (TEXT_KINDS.has(source.kind)) {
    const own = source.kind === "space" ? null : parsePostFile(text).data.title;
    const title = source.kind === "space" ? spaceTitle(names.get(source.id), source.id) : typeof own === "string" && own.trim() ? own : source.id;
    return [entry({ id: source.id, title }, pathsInText(text))];
  }
  const isJson = source.abs.endsWith(".json");
  const data = isJson ? parseJson(text) : undefined;
  if (source.kind === "members" && Array.isArray(data?.members)) {
    return data.members.map((member) =>
      entry({ id: member?.github ?? null, title: `${STATIC_TITLES.members} · ${member?.name || member?.username || member?.github}` }, pathsInJson(member)),
    );
  }
  if (source.kind === "projects" && Array.isArray(data?.projects)) {
    return data.projects.map((project) => entry({ id: project?.name ?? null, title: `${STATIC_TITLES.projects} · ${project?.name}` }, pathsInJson(project)));
  }
  const paths = data === undefined ? pathsInText(text) : pathsInJson(data);
  return [entry({ id: source.kind === "site" ? file : null, title: STATIC_TITLES[source.kind] ?? file }, paths)];
}

// Per source file, keyed by size + mtime, so a listing only re-reads what changed since the last one.
const scanCache = new Map(); // absolute path → { key, users }

/** Map public path → `[{ kind, id, file, title }]`. */
async function referenceIndex() {
  const sources = await referenceSources();
  const names = new Map();
  try {
    for (const member of JSON.parse(await readFile(MEMBERS_FILE, "utf8")).members ?? []) {
      if (typeof member?.github === "string") names.set(member.github.toLowerCase(), member);
    }
  } catch {
    // Unreadable members.json: spaces fall back to the login.
  }
  const seen = new Set();
  const index = new Map();
  await Promise.all(
    sources.map(async (source) => {
      seen.add(source.abs);
      const info = await stat(source.abs).catch(() => null);
      if (!info) return;
      // Member names show up in space titles, so those depend on members.json too.
      const key = `${info.size}:${info.mtimeMs}${source.kind === "space" ? `:${names.get(source.id)?.name ?? ""}:${names.get(source.id)?.username ?? ""}` : ""}`;
      let users = scanCache.get(source.abs)?.key === key ? scanCache.get(source.abs).users : null;
      if (!users) {
        const text = await readFile(source.abs, "utf8").catch(() => null);
        if (text === null) return;
        users = scanSource(source, text, names);
        scanCache.set(source.abs, { key, users });
      }
      for (const { paths, ...user } of users) {
        for (const at of paths) {
          if (!index.has(at)) index.set(at, []);
          index.get(at).push(user);
        }
      }
    }),
  );
  for (const file of scanCache.keys()) if (!seen.has(file)) scanCache.delete(file);
  const order = { post: 0, page: 1, space: 2, members: 3, projects: 4, site: 5 };
  for (const users of index.values()) users.sort((a, b) => order[a.kind] - order[b.kind] || a.file.localeCompare(b.file) || String(a.id).localeCompare(String(b.id)));
  return index;
}

async function usersOf(publicPath) {
  return (await referenceIndex()).get(nfc(publicPath)) ?? [];
}

// ---------- Listing ----------

async function describe(file, index) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  const size = await cachedSize(file, info);
  const at = urlPath(file);
  const folder = path.posix.dirname(relativeName(file));
  return {
    path: at,
    file: toFile(file),
    name: path.basename(file),
    folder: folder === "." ? "" : folder,
    type: typeOf(file),
    size: info.size,
    mtime: info.mtime.toISOString(),
    ...(size ? { width: size.width, height: size.height } : {}),
    usedBy: index?.get(nfc(at)) ?? [],
  };
}

/** GET /assets → every file under public/assets, newest first. */
export async function listAssets() {
  const [files, index] = await Promise.all([walk(ASSETS_DIR, []), referenceIndex()]);
  const items = (await Promise.all(files.map((file) => describe(file, index)))).filter(Boolean);
  return items.sort((a, b) => (a.mtime < b.mtime ? 1 : a.mtime > b.mtime ? -1 : a.path.localeCompare(b.path)));
}

// ---------- Uploads ----------

/** Target folder of an upload: `{ post }`, `{ space }`, `{ page }` or `{ folder }` (under public/assets). */
export function uploadFolder({ post, space, page, folder } = {}) {
  if (post !== undefined) {
    if (!isPostId(post)) throw badRequest("上传要带上文章 ID：/upload?post=<文章 ID>。", { post: "文章 ID 无效。" });
    return path.join(BLOG_ASSETS_DIR, post);
  }
  if (page !== undefined) {
    if (!isPostId(page)) throw badRequest("上传要带上页面网址：/upload?page=<网址>。", { page: "页面网址无效。" });
    return path.join(PAGE_ASSETS_DIR, page);
  }
  if (space !== undefined) {
    const id = String(space).toLowerCase();
    if (!isSpaceId(id)) throw badRequest("上传要带上成员的 GitHub 账号：/upload?space=<账号>。", { space: "GitHub 账号无效。" });
    return path.join(SPACE_ASSETS_DIR, id);
  }
  if (folder !== undefined) return assetFolder(folder);
  throw badRequest("上传要说明放到哪里：?post=<文章 ID>、?page=<页面网址>、?space=<GitHub 账号> 或 ?folder=<文件夹>。", { folder: "必填。" });
}

function uploadResult(file, body, existing) {
  const size = bufferSize(body);
  return { path: urlPath(file), file: toFile(file), size: body.length, existing, ...(size ? { width: size.width, height: size.height } : {}) };
}

/**
 * Saves `body` (Buffer) as `filename` in `dir`. The same bytes uploaded again reuse the existing file;
 * a different file with the same name gets "-2", "-3", ….
 */
export async function saveUpload(dir, filename, body) {
  let rawName = String(filename ?? "");
  try {
    rawName = decodeURIComponent(rawName);
  } catch {
    // Not percent-encoded; use as is.
  }
  const { stem, ext } = safeName(rawName);
  if (!UPLOAD_EXTENSIONS.has(ext)) {
    throw badRequest(`不支持这种文件（${ext || "没有扩展名"}）。可以上传 ${[...UPLOAD_EXTENSIONS].join(" ")}。`, { filename: "文件类型不支持。" });
  }
  if (!body.length) throw badRequest("上传的文件是空的。", { body: "空文件。" });
  if (IMAGE_TYPES[ext]) {
    const detected = bufferSize(body)?.type;
    // A JPEG renamed to .png still works in browsers; only refuse what is not an image at all.
    if (!detected || (ext === ".svg") !== (detected === "svg")) {
      throw badRequest(`这个文件看起来不是有效的 ${ext.slice(1).toUpperCase()} 图片。`, { body: "无法识别图片内容。" });
    }
  }
  const hash = sha1(body);
  return withLock(dir, async () => {
    for (let n = 1; n < 1000; n++) {
      const file = path.join(dir, `${stem}${n === 1 ? "" : `-${n}`}${ext}`);
      const existing = await readFile(file).catch(() => null);
      if (existing && sha1(existing) === hash) return uploadResult(file, body, true);
      if (existing) continue;
      await writeFileAtomic(file, body);
      notifyGit();
      return uploadResult(file, body, false);
    }
    throw new HttpError(409, "exists", "同名文件太多了，换个文件名再上传。");
  });
}

// ---------- Rename / move ----------

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces whole occurrences of `from` (a site path) in text, plain and percent-encoded. */
function replaceInText(text, from, to) {
  let out = text;
  const forms = new Map([[from, to]]);
  if (encodeURI(from) !== from) forms.set(encodeURI(from), encodeURI(to));
  for (const [before, after] of forms) {
    const re = new RegExp(`((?:https?://(?:www\\.)?flowecho\\.org)|(?<![\\w.~/%-]))${escapeRe(before)}(?=$|[\\s)"'<>\\]\`?#|]|[.,;:!?。，；：！？）]+(?:$|[\\s)"'<>\\]\`]))`, "gu");
    out = out.replace(re, (_, prefix) => prefix + after);
  }
  return out;
}

/** Replaces string values equal to the old site path, or (relative form) to the old name under public/assets. */
function replaceInJson(value, from, to) {
  if (typeof value === "string") {
    const text = nfc(value);
    if (text === from.path) return to.path;
    if (text === from.rel) return to.rel;
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => replaceInJson(item, from, to));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) Object.defineProperty(out, key, { value: replaceInJson(item, from, to), enumerable: true, writable: true, configurable: true });
    return out;
  }
  return value;
}

const referenceLock = (user) => (TEXT_KINDS.has(user.kind) ? `${user.kind}:${user.id}` : fromFile(user.file));

/** Rewrites references in one file under its lock; true if it changed. Source code is left alone. */
async function rewriteReferences(file, lockKey, from, to) {
  return withLock(lockKey, async () => {
    const absolute = fromFile(file);
    const text = await readFile(absolute, "utf8");
    let next;
    if (file.endsWith(".json")) {
      const data = JSON.parse(text);
      next = updateJsonText(text, replaceInJson(data, from, to));
    } else next = replaceInText(text, from.path, to.path);
    if (next === text) return false;
    await writeFileAtomic(absolute, next);
    return true;
  });
}


/** The target of a rename: `/assets/…`, `public/assets/…` or a path relative to public/assets; name made safe. */
function renameTarget(input, sourceExt) {
  if (typeof input !== "string" || !input.trim()) throw badRequest("新路径不能为空。", { to: "必填。" });
  const value = input.trim().replace(/^(?:\/|public\/)?assets\//, "");
  const folder = path.posix.dirname(value);
  const { stem, ext } = safeName(path.posix.basename(value));
  if (ext !== sourceExt.toLowerCase()) throw badRequest(`扩展名要保持 ${sourceExt}。`, { to: `扩展名要保持 ${sourceExt}。` });
  return path.join(assetFolder(folder === "." ? "" : folder), stem + ext);
}

async function sameFile(a, b) {
  const [x, y] = await Promise.all([stat(a).catch(() => null), stat(b).catch(() => null)]);
  return Boolean(x && y && x.ino === y.ino && x.dev === y.dev);
}

/** Removes now-empty folders up to (not including) public/assets. */
async function pruneEmpty(dir) {
  for (let current = dir; current !== ASSETS_DIR && current.startsWith(ASSETS_DIR + path.sep); current = path.dirname(current)) {
    try {
      await rmdir(current);
    } catch {
      return;
    }
  }
}

/** POST /assets/rename { path, to, updateReferences } → `{ path, file, updated, skipped, failed }`. */
export async function renameAsset({ path: input, to, updateReferences = false } = {}) {
  const source = assetFile(input);
  if (typeof updateReferences !== "boolean") throw badRequest("updateReferences 只能是 true 或 false。", { updateReferences: "只能是 true 或 false。" });
  const target = renameTarget(to, path.extname(source));
  const from = { path: nfc(urlPath(source)), rel: nfc(relativeName(source)) };
  const next = { path: nfc(urlPath(target)), rel: nfc(relativeName(target)) };
  const moved = await withLocks([source, target], async () => {
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) throw notFound(`找不到 ${from.path}。`);
    if (source === target) return false;
    // A case-only rename on a case-insensitive disk finds the "target" as the source itself.
    if ((await stat(target).catch(() => null)) && !(await sameFile(source, target))) {
      throw new HttpError(409, "exists", `${next.path} 已经存在，换一个名字。`);
    }
    rememberSelfWrite(target, sha1(await readFile(source)));
    await moveFile(source, target);
    sizeCache.delete(source);
    recordRename(toFile(source), toFile(target));
    await pruneEmpty(path.dirname(source));
    return true;
  });
  const updated = [];
  const skipped = [];
  const failed = [];
  if (moved && updateReferences) {
    const users = await usersOf(from.path);
    const files = [...new Map(users.map((user) => [user.file, user])).values()];
    for (const user of files) {
      if (!TEXT_KINDS.has(user.kind) && !user.file.endsWith(".json")) {
        skipped.push(user.file);
        continue;
      }
      try {
        if (await rewriteReferences(user.file, referenceLock(user), from, next)) updated.push(user.file);
      } catch (error) {
        failed.push({ file: user.file, message: error.message });
      }
    }
  }
  notifyGit();
  return { path: next.path, file: toFile(target), updated, skipped, failed };
}

// ---------- Delete ----------

/** DELETE /assets?path=&force=1: refuses (409 in_use) while something refers to the file, unless forced. */
export async function deleteAsset(input, { force = false } = {}) {
  const file = assetFile(input);
  const at = nfc(urlPath(file));
  return withLock(file, async () => {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw notFound(`找不到 ${at}。`);
    const usedBy = await usersOf(at);
    if (usedBy.length && !force) {
      throw new HttpError(409, "in_use", `${at} 还在 ${usedBy.length} 处被用到，先改掉这些引用，或确认后强制删除。`, { usedBy });
    }
    const trashed = await trashFile(file);
    sizeCache.delete(file);
    if (state.renames[toFile(file)]) {
      delete state.renames[toFile(file)];
      saveState();
    }
    await pruneEmpty(path.dirname(file));
    notifyGit();
    return { ok: true, path: at, trashed: path.relative(ROOT, trashed), usedBy };
  });
}

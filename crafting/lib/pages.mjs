// Static pages (Security, Copying, …): src/content/pages/<slug>.{md,mdx}, served at /<slug>/.
// Frontmatter: title, description?, updated? (YYYY-MM-DD), footer (listed in the site footer), order?, draft.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { PAGES_DIR, PUBLIC_DIR, ROOT, isPostId } from "./paths.mjs";
import { PAGE_SCHEMA } from "./frontmatter.mjs";
import { badRequest } from "./http.mjs";
import { checkSummary, defineCollection } from "./documents.mjs";
import { dateString } from "./posts.mjs";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Site URLs a page must not take over; src/pages routes and public/ entries are added at runtime.
const RESERVED = ["blog", "assets", "_crafting", "crafting", "404", "index"];

function assertId(id) {
  if (!isPostId(id)) throw badRequest("页面网址只能用小写字母、数字和连字符，并以字母或数字开头，例如 security。", { id: "只能用小写字母、数字和 -。" });
}

/** Slugs taken by the site itself: fixed ones, src/pages routes, top-level names in public/. */
export async function reservedSlugs() {
  const names = new Set(RESERVED);
  const add = async (dir) => {
    for (const name of await readdir(dir).catch(() => [])) names.add(name.replace(/\.[^.]+$/, "").toLowerCase());
  };
  await Promise.all([add(path.join(ROOT, "src", "pages")), add(PUBLIC_DIR)]);
  return names;
}

/** Throws 400 when `slug` would shadow a site URL. */
export async function assertFreeSlug(slug, field = "id") {
  if ((await reservedSlugs()).has(slug)) throw badRequest(`/${slug}/ 是网站自己在用的网址，换一个。`, { [field]: `/${slug}/ 已被网站占用。` });
}

export function validatePageFrontmatter(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("frontmatter 应该是一个对象。");
  const fields = {};
  const data = { ...input };
  if (typeof data.title !== "string" || !data.title.trim()) fields.title = "标题不能为空。";
  if (data.description !== undefined && data.description !== null && data.description !== "" && typeof data.description !== "string") {
    fields.description = "描述应该是文字。";
  }
  if (data.updated instanceof Date) data.updated = dateString(data.updated);
  if (data.updated !== undefined && data.updated !== null && data.updated !== "") {
    if (typeof data.updated !== "string" || !DATE_RE.test(data.updated) || Number.isNaN(new Date(data.updated).getTime())) {
      fields.updated = "更新日期格式应为 YYYY-MM-DD，例如 2026-12-13。";
    }
  }
  if (data.footer === undefined || data.footer === null) data.footer = false;
  if (typeof data.footer !== "boolean") fields.footer = "只能是 true 或 false。";
  if (data.order === "" || data.order === null) delete data.order;
  if (data.order !== undefined && !(typeof data.order === "number" && Number.isFinite(data.order))) fields.order = "排序应该是数字。";
  if (data.draft === undefined || data.draft === null) data.draft = false;
  if (typeof data.draft !== "boolean") fields.draft = "草稿标记只能是 true 或 false。";
  if (Object.keys(fields).length) throw badRequest("有字段需要修改。", fields);
  return data;
}

const str = (value) => (typeof value === "string" ? value : value === undefined || value === null ? null : String(value));

/** `git` (optional): the file's status against HEAD. */
export function pageSummary(page, git = null) {
  const data = page.parsed.data;
  return {
    id: page.id,
    slug: page.id,
    file: page.file,
    ext: page.ext,
    title: str(data.title) ?? "",
    description: str(data.description),
    updated: data.updated === undefined || data.updated === null ? null : dateString(data.updated),
    footer: data.footer === true,
    order: typeof data.order === "number" ? data.order : null,
    draft: data.draft === true,
    updatedAt: page.mtime.toISOString(),
    hash: page.hash,
    git,
    lastCheck: checkSummary(page.check, page.hash),
    error: page.parsed.error?.message ?? null,
  };
}

export function pageDetail(page, git = null) {
  return { ...pageSummary(page, git), frontmatter: page.parsed.data, body: page.parsed.body, bodyLine: page.parsed.bodyLine, check: page.check };
}

export const pages = defineCollection({
  kind: "page",
  dir: PAGES_DIR,
  schema: PAGE_SCHEMA,
  assertId,
  noun: "页面",
  validate: validatePageFrontmatter,
  detail: (page) => pageDetail(page),
});

/** Footer pages first (by `order`), then the rest by title. */
export async function listPages() {
  const order = (page) => (typeof page.parsed.data.order === "number" ? page.parsed.data.order : Infinity);
  return (await pages.list()).sort(
    (a, b) =>
      Number(b.parsed.data.footer === true) - Number(a.parsed.data.footer === true) ||
      order(a) - order(b) ||
      String(a.parsed.data.title ?? a.id).localeCompare(String(b.parsed.data.title ?? b.id)),
  );
}

/** New pages are drafts unless `draft: false` is passed. */
export async function createPage(id, { title, ext = "md", footer = false, draft = true } = {}) {
  assertId(id);
  await assertFreeSlug(id);
  return pages.create(id, { ext, frontmatter: { title, footer, draft } });
}

export async function renamePage(id, { newId } = {}) {
  if (!isPostId(newId)) throw badRequest("新网址只能用小写字母、数字和连字符，并以字母或数字开头。", { newId: "只能用小写字母、数字和 -。" });
  await assertFreeSlug(newId, "newId");
  return pages.rename(id, newId);
}

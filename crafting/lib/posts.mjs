// Blog posts in src/content/blog: summaries, frontmatter rules, create and rename.
// File mechanics (read, conflict-checked writes, delete) come from documents.mjs.
import { BLOG_DIR, isPostId } from "./paths.mjs";
import { POST_SCHEMA } from "./frontmatter.mjs";
import { badRequest } from "./http.mjs";
import { isUrl, readMembers } from "./data.mjs";
import { checkSummary, defineCollection } from "./documents.mjs";

export const VISIBILITIES = ["public", "profile", "unlisted"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertId(id) {
  if (!isPostId(id)) throw badRequest("文章 ID 只能用小写字母、数字和连字符，并以字母或数字开头。", { id: "只能用小写字母、数字和 -，例如 pyrite-ide-v1-4-0。" });
}

export function dateString(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return value === undefined || value === null ? "" : String(value);
}

const str = (value) => (typeof value === "string" ? value : value === undefined || value === null ? null : String(value));

/** `git` (optional): the file's status against HEAD, see review.mjs. */
export function summarize(post, git = null) {
  const data = post.parsed.data;
  return {
    id: post.id,
    file: post.file,
    ext: post.ext,
    title: str(data.title) ?? "",
    author: str(data.author) ?? "",
    date: dateString(data.date),
    summary: str(data.summary),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    visibility: VISIBILITIES.includes(data.visibility) ? data.visibility : data.visibility === undefined ? "public" : String(data.visibility),
    draft: data.draft === true,
    cover: str(data.cover),
    source: str(data.source),
    updatedAt: post.mtime.toISOString(),
    hash: post.hash,
    git,
    lastCheck: checkSummary(post.check, post.hash),
    // Frontmatter that could not be parsed; the post still lists, the check reports details.
    error: post.parsed.error?.message ?? null,
  };
}

export function fullPost(post, git = null) {
  return {
    ...summarize(post, git),
    frontmatter: post.parsed.data,
    body: post.parsed.body,
    bodyLine: post.parsed.bodyLine,
    check: post.check,
  };
}

/**
 * Validates frontmatter with the Astro schema's rules (src/content.config.ts).
 * Returns the cleaned object; throws 400 with per-field messages.
 */
export async function validateFrontmatter(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("frontmatter 应该是一个对象。");
  const fields = {};
  const data = { ...input };
  const optionalString = (key, label) => {
    if (data[key] === undefined || data[key] === null || data[key] === "") return;
    if (typeof data[key] !== "string") fields[key] = `${label}应该是文字。`;
  };

  if (typeof data.title !== "string" || !data.title.trim()) fields.title = "标题不能为空。";

  const { members } = await readMembers().catch(() => ({ members: [] }));
  if (typeof data.author !== "string" || !data.author.trim()) fields.author = "请选择作者。";
  else {
    const member = members.find((item) => item.github?.toLowerCase() === data.author.trim().toLowerCase());
    if (member) data.author = member.github;
    else fields.author = `作者 ${data.author} 不在成员列表里，作者要填成员的 GitHub 账号。`;
  }

  if (data.date instanceof Date) data.date = dateString(data.date);
  if (typeof data.date !== "string" || !DATE_RE.test(data.date) || Number.isNaN(new Date(data.date).getTime())) {
    fields.date = "日期格式应为 YYYY-MM-DD，例如 2026-12-13。";
  }

  optionalString("summary", "摘要");
  optionalString("cover", "封面");
  if (data.source !== undefined && data.source !== null && data.source !== "") {
    if (typeof data.source !== "string" || !isUrl(data.source)) fields.source = "原文链接要以 http:// 或 https:// 开头。";
  }

  if (data.tags === undefined || data.tags === null) data.tags = [];
  if (!Array.isArray(data.tags) || data.tags.some((tag) => typeof tag !== "string")) fields.tags = "标签应该是文字列表。";
  else data.tags = data.tags.map((tag) => tag.trim()).filter(Boolean);

  if (data.visibility === undefined || data.visibility === null || data.visibility === "") data.visibility = "public";
  if (!VISIBILITIES.includes(data.visibility)) fields.visibility = "可见范围只能是 public、profile 或 unlisted。";

  if (data.draft === undefined || data.draft === null) data.draft = false;
  if (typeof data.draft !== "boolean") fields.draft = "草稿标记只能是 true 或 false。";

  if (Object.keys(fields).length) throw badRequest("有字段需要修改。", fields);
  return data;
}

export const posts = defineCollection({
  kind: "post",
  dir: BLOG_DIR,
  schema: POST_SCHEMA,
  assertId,
  noun: "文章",
  validate: validateFrontmatter,
  detail: (post) => fullPost(post),
});

export async function listPosts() {
  return (await posts.list()).sort((a, b) => {
    const da = dateString(a.parsed.data.date);
    const db = dateString(b.parsed.data.date);
    return da < db ? 1 : da > db ? -1 : a.id.localeCompare(b.id);
  });
}

const today = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/** New posts are drafts unless `draft: false` is passed (draft = left out of production builds). */
export function createPost({ id, title, author, ext = "md", draft = true } = {}) {
  return posts.create(id, { ext, frontmatter: { title, author, date: today(), tags: [], visibility: "public", draft } });
}

export function renamePost(id, { newId } = {}) {
  const assertNewId = (value) => {
    if (!isPostId(value)) throw badRequest("新 ID 只能用小写字母、数字和连字符，并以字母或数字开头。", { newId: "只能用小写字母、数字和 -。" });
  };
  return posts.rename(id, newId, { assertNewId });
}

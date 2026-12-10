// Personal spaces: optional longer content on a member page, src/content/spaces/<github login>.{md,mdx}
// (login lower-cased, the id Astro's glob loader gives the entry). Frontmatter: `title`, optional.
import { SPACES_DIR, isSpaceId } from "./paths.mjs";
import { SPACE_SCHEMA } from "./frontmatter.mjs";
import { badRequest, notFound } from "./http.mjs";
import { readMembers } from "./data.mjs";
import { checkSummary, defineCollection } from "./documents.mjs";

export const DEFAULT_SPACE_TITLE = SPACE_SCHEMA.defaults.title;

const normalizeId = (id) => (typeof id === "string" ? id.toLowerCase() : id);

function assertId(id) {
  if (!isSpaceId(id)) throw badRequest("个人空间以成员的 GitHub 账号命名（字母、数字和 -）。", { github: "GitHub 账号无效。" });
}

export function validateSpaceFrontmatter(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("frontmatter 应该是一个对象。");
  const data = { ...input };
  if (data.title !== undefined && data.title !== null && typeof data.title !== "string") {
    throw badRequest("有字段需要修改。", { title: "标题应该是文字。" });
  }
  if (typeof data.title === "string") data.title = data.title.trim();
  return data;
}

/** `git` (optional): the file's status against HEAD. */
export function spaceSummary(space, git = null) {
  const data = space.parsed.data;
  return {
    id: space.id,
    github: space.id,
    file: space.file,
    ext: space.ext,
    title: typeof data.title === "string" && data.title.trim() ? data.title : DEFAULT_SPACE_TITLE,
    updatedAt: space.mtime.toISOString(),
    hash: space.hash,
    git,
    lastCheck: checkSummary(space.check, space.hash),
    error: space.parsed.error?.message ?? null,
  };
}

export function spaceDetail(space, git = null) {
  return { ...spaceSummary(space, git), frontmatter: space.parsed.data, body: space.parsed.body, bodyLine: space.parsed.bodyLine, check: space.check };
}

export const spaces = defineCollection({
  kind: "space",
  dir: SPACES_DIR,
  schema: SPACE_SCHEMA,
  assertId,
  normalizeId,
  noun: "个人空间",
  validate: validateSpaceFrontmatter,
  detail: (space) => spaceDetail(space),
});

/** The member a space belongs to (case-insensitive login), or null. */
export async function spaceMember(github) {
  const { members } = await readMembers();
  return members.find((member) => typeof member.github === "string" && member.github.toLowerCase() === normalizeId(github)) ?? null;
}

/** POST /spaces/:github: a new space with the default title and an empty body; only for members. */
export async function createSpace(github, { ext = "md" } = {}) {
  const id = normalizeId(github);
  assertId(id);
  if (!(await spaceMember(id))) throw notFound(`成员列表里没有 ${github}，先在成员里加上这个人。`);
  return spaces.create(id, { ext, frontmatter: { title: DEFAULT_SPACE_TITLE }, keep: ["title"] });
}

/** Display name for messages and change lists: "eliot 的个人空间". */
export const spaceTitle = (member, id) => `${member?.name || member?.username || member?.github || id} 的个人空间`;

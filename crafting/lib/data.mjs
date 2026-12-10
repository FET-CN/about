// src/data/members.json and src/data/projects.json: read, validate, write.
// Writes touch only the values that changed (jsonedit.mjs), so diffs stay minimal.
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { ASSETS_DIR, BLOG_DIR, MEMBERS_FILE, PROJECTS_FILE, PREVIEWS_FILE, ROOT, SPACES_DIR, safeJoin, toFile } from "./paths.mjs";
import { moveFile, sha1, withLock, writeFileAtomic } from "./fsutil.mjs";
import { buildPostFile, parsePostFile, serializeFrontmatter } from "./frontmatter.mjs";
import { HttpError, badRequest, notFound } from "./http.mjs";
import { updateJsonText } from "./jsonedit.mjs";
import { describePgpKey, describeSshKey, sshKeyLines } from "../../src/lib/keys.mjs";

async function readJsonFile(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new HttpError(500, "missing_file", `找不到 ${path.relative(ROOT, file)}。`);
    throw error;
  }
  try {
    return { data: JSON.parse(text), text, hash: sha1(text) };
  } catch (error) {
    throw new HttpError(500, "malformed_file", `${path.relative(ROOT, file)} 不是有效的 JSON（${error.message}），请先在编辑器里修好。`);
  }
}

async function writeJsonFile(file, data, previousText) {
  const text = updateJsonText(previousText, data);
  if (text !== previousText) await writeFileAtomic(file, text);
  return sha1(text);
}

/** /~username/: the chosen username, else the GitHub login. Same rule as src/lib/site.ts. */
export const memberSlug = (member) => String(member.username || member.github || "").toLowerCase();
/** GitHub's own rule for logins: letters, digits and single hyphens, up to 39 characters. */
export const GITHUB_LOGIN_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

export async function readMembers() {
  const { data, hash } = await readJsonFile(MEMBERS_FILE);
  return { stanceQuestions: data.stanceQuestions ?? [], members: Array.isArray(data.members) ? data.members : [], hash };
}

export async function readProjects() {
  const { data, hash } = await readJsonFile(PROJECTS_FILE);
  return { orgs: data.orgs ?? [], projects: Array.isArray(data.projects) ? data.projects : [], hash };
}

/** Link-preview cache (`links` map); empty when missing or broken. */
export async function readPreviewCache() {
  try {
    return JSON.parse(await readFile(PREVIEWS_FILE, "utf8")).links ?? {};
  } catch {
    return {};
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const isUrl = (value, protocols = ["http:", "https:"]) => typeof value === "string" && protocols.includes(URL.parse(value)?.protocol);
const LINK_PROTOCOLS = ["http:", "https:", "mailto:"];
// Replaced by `facts`; still accepted on members that have them in the file, never added.
const LEGACY_KEYS = ["title", "location", "clubs"];
// Added to members in API responses (see app.mjs), never stored.
const COMPUTED_KEYS = ["space"];
export const withoutComputed = (member) => (isObject(member) ? Object.fromEntries(Object.entries(member).filter(([key]) => !COMPUTED_KEYS.includes(key))) : member);
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Keeps the key order of `previous` for keys that are still there, appends new ones.
 * Keys starting with "_" (`_sample`, `_source`, ...) survive even when the client left them out.
 */
function mergeOrdered(previous, next) {
  const out = {};
  for (const key of Object.keys(previous ?? {})) {
    if (key in next) out[key] = next[key];
    else if (key.startsWith("_")) out[key] = previous[key];
  }
  for (const key of Object.keys(next)) if (!(key in out)) out[key] = next[key];
  return out;
}

/**
 * Field problems of one member, keyed by path (`facts.1.value`); empty when valid.
 * `previous`: the stored version, whose legacy keys may stay.
 */
export function validateMember(member, others, stanceIds, previous = member) {
  const fields = {};
  const optionalText = (key) => {
    if (member[key] !== undefined && member[key] !== null && typeof member[key] !== "string") fields[key] = "应该是文字。";
  };
  if (member.username !== undefined && member.username !== null && member.username !== "") {
    // Case-insensitive: the slug is lower-cased anyway, and existing usernames such as "Can" use capitals.
    if (typeof member.username !== "string" || !/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(member.username)) {
      fields.username = "用户名只能用字母、数字、_ 和 -，以字母或数字开头，最长 39 个字符（它会成为 /~用户名/ 网址）。";
    }
  }
  if (!fields.username) {
    const slug = memberSlug(member);
    const clash = others.find((other) => memberSlug(other) === slug);
    if (clash) fields.username = `网址 /~${slug}/ 已经被 ${clash.github} 用了，换一个用户名。`;
  }
  for (const key of ["name", "tagline", "about"]) optionalText(key);
  if (typeof member.name === "string" && [...member.name].length > 40) fields.name = "昵称最长 40 个字。";
  if (member.avatar !== undefined && member.avatar !== null && member.avatar !== "") {
    if (typeof member.avatar !== "string" || !(member.avatar.startsWith("/assets/") || isUrl(member.avatar, ["https:"]))) fields.avatar = "头像要用素材库里的图片（/assets/…）或 https:// 链接。";
  }
  if (member.pgpKey !== undefined && member.pgpKey !== null && member.pgpKey !== "" && typeof member.pgpKey !== "string") fields.pgpKey = "应该是文字。";
  if (member.sshKeys !== undefined) {
    if (!Array.isArray(member.sshKeys)) fields.sshKeys = "应该是列表，每行一把公钥。";
    else
      member.sshKeys.forEach((line, index) => {
        if (typeof line !== "string") return void (fields[`sshKeys.${index}`] = "每一项应该是一行文字。");
        if (!sshKeyLines([line]).length) return;
        const described = describeSshKey(line);
        if (described.error) fields[`sshKeys.${index}`] = described.error;
      });
  }
  if (member._sample !== undefined && typeof member._sample !== "boolean") fields._sample = "只能是 true 或 false。";
  for (const key of LEGACY_KEYS) {
    if (key in member && !(isObject(previous) && key in previous)) fields[key] = "身份、所在地、兴趣这类信息现在写在 facts（自定义字段）里。";
  }

  if (member.facts !== undefined) {
    if (!Array.isArray(member.facts)) fields.facts = "应该是列表。";
    else
      member.facts.forEach((fact, index) => {
        const at = `facts.${index}`;
        if (!isObject(fact)) return void (fields[at] = "每一项应该是对象。");
        if (typeof fact.label !== "string" || !fact.label.trim()) fields[`${at}.label`] = "字段名不能为空，例如“身份”“所在地”。";
        if (typeof fact.value !== "string" || !fact.value.trim()) fields[`${at}.value`] = "内容不能为空。";
        if (fact.url !== undefined && fact.url !== null && fact.url !== "" && !isUrl(fact.url, LINK_PROTOCOLS)) {
          fields[`${at}.url`] = "链接要以 https://、http:// 或 mailto: 开头。";
        }
      });
  }
  if (member.stances !== undefined) {
    if (!isObject(member.stances)) fields.stances = "应该是 问题 → 回答 的对象。";
    else
      for (const [id, answer] of Object.entries(member.stances)) {
        if (!stanceIds.includes(id)) fields[`stances.${id}`] = `没有 ID 为 ${id} 的问题。`;
        else if (typeof answer !== "string") fields[`stances.${id}`] = "回答应该是文字。";
      }
  }
  if (member.works !== undefined) {
    if (!Array.isArray(member.works)) fields.works = "应该是列表。";
    else
      member.works.forEach((work, index) => {
        const at = `works.${index}`;
        if (!isObject(work)) return void (fields[at] = "每一项应该是对象。");
        if (typeof work.name !== "string" || !work.name.trim()) fields[`${at}.name`] = "作品名称不能为空。";
        for (const key of ["role", "detail"]) {
          if (work[key] !== undefined && work[key] !== null && typeof work[key] !== "string") fields[`${at}.${key}`] = "应该是文字。";
        }
        if (work.repo !== undefined && work.repo !== null && work.repo !== "" && !(typeof work.repo === "string" && REPO_RE.test(work.repo))) {
          fields[`${at}.repo`] = "仓库要写成 owner/name，例如 pyrite-project/pyrite-ide。";
        }
        if (work.url !== undefined && work.url !== null && work.url !== "" && !isUrl(work.url)) fields[`${at}.url`] = "链接要以 http:// 或 https:// 开头。";
      });
  }
  if (member.links !== undefined) {
    if (!Array.isArray(member.links)) fields.links = "应该是列表。";
    else
      member.links.forEach((link, index) => {
        const at = `links.${index}`;
        if (!isObject(link)) return void (fields[at] = "每一项应该是对象。");
        if (typeof link.label !== "string" || !link.label.trim()) fields[`${at}.label`] = "链接文字不能为空。";
        if (!isUrl(link.url, LINK_PROTOCOLS)) fields[`${at}.url`] = "链接要以 https://、http:// 或 mailto: 开头。";
      });
  }
  return fields;
}

/**
 * PUT /members/:github. Body: `{ member, base? }` (or the bare member object, as in v1).
 * `base` = the member as the client last loaded it; if the file's version differs, 409 conflict.
 */
export function saveMember(github, body) {
  return withLock(MEMBERS_FILE, async () => {
    const wrapped = isObject(body) && isObject(body.member) && !("github" in body);
    const input = withoutComputed(wrapped ? body.member : body);
    const { data, text } = await readJsonFile(MEMBERS_FILE);
    const members = Array.isArray(data.members) ? data.members : [];
    const index = members.findIndex((member) => member.github?.toLowerCase() === String(github).toLowerCase());
    if (index === -1) throw notFound(`成员列表里没有 ${github}。`);
    if (!isObject(input)) throw badRequest("成员信息应该是一个对象。");
    const previous = members[index];
    if (wrapped && body.base !== undefined && JSON.stringify(withoutComputed(body.base)) !== JSON.stringify(previous)) {
      const name = previous.name || previous.username || previous.github;
      throw new HttpError(409, "conflict", `${name} 的资料在别处被改过了（可能是编辑器或另一个窗口）。请先看看最新内容再保存。`, { current: previous });
    }
    if (input.github !== previous.github) throw badRequest("改 GitHub 用户名要用“改 GitHub 用户名”，它会一起更新文章作者和个人空间。", { github: `应保持为 ${previous.github}。` });

    const stanceIds = (data.stanceQuestions ?? []).map((question) => question.id);
    const fields = { ...validateMember(input, members.filter((_, i) => i !== index), stanceIds, previous), ...(await keyProblems(input)) };
    if (Object.keys(fields).length) throw badRequest("有字段需要修改。", fields);

    members[index] = mergeOrdered(previous, input);
    const hash = await writeJsonFile(MEMBERS_FILE, data, text);
    return { stanceQuestions: data.stanceQuestions ?? [], members, member: members[index], hash };
  });
}

/** Is `login` a GitHub account? true / false, or null when GitHub can't be asked (offline, rate limit). */
async function githubAccountExists(login) {
  try {
    const response = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
      headers: { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404) return false;
    return response.ok ? true : null;
  } catch {
    return null;
  }
}

/**
 * POST /members/:github/rename { to, force? }: the member's GitHub login changed.
 * The login is the member's key, so this also renames the personal space (src/content/spaces/<login>.md)
 * and rewrites `author:` in blog posts. Returns { github, files } — every file it touched, for publishing.
 */
export async function renameMemberGithub(github, body) {
  const to = String(body?.to ?? "").trim().replace(/^@/, "");
  if (!GITHUB_LOGIN_RE.test(to)) throw badRequest("GitHub 用户名只能有字母、数字和单个连字符，最长 39 个字符。", { github: "格式不对。" });
  if (!body?.force) {
    const exists = await githubAccountExists(to);
    if (exists === false) throw new HttpError(422, "github_not_found", `GitHub 上没有 @${to} 这个账号。确定没打错的话，可以仍然改名。`, { fields: { github: "GitHub 上找不到。" } });
  }
  return withLock(MEMBERS_FILE, async () => {
    const { data, text } = await readJsonFile(MEMBERS_FILE);
    const members = Array.isArray(data.members) ? data.members : [];
    const index = members.findIndex((member) => member.github?.toLowerCase() === String(github).toLowerCase());
    if (index === -1) throw notFound(`成员列表里没有 ${github}。`);
    const previous = members[index];
    if (previous.github === to) return { github: to, files: [] };
    const others = members.filter((_, i) => i !== index);
    if (others.some((other) => other.github?.toLowerCase() === to.toLowerCase())) throw badRequest(`@${to} 已经是另一位成员了。`, { github: "重复了。" });
    const next = { ...previous, github: to };
    if (!previous.username && others.some((other) => memberSlug(other) === memberSlug(next))) {
      throw badRequest(`网址 /~${to.toLowerCase()}/ 已经被别人用了，先给这位成员设一个用户名。`, { username: "需要先设置。" });
    }
    const files = [];
    // Personal space: the file is named after the login.
    const oldId = previous.github.toLowerCase();
    const newId = to.toLowerCase();
    if (oldId !== newId) {
      for (const ext of ["md", "mdx"]) {
        const from = path.join(SPACES_DIR, `${oldId}.${ext}`);
        const exists = await stat(from).then(() => true, () => false);
        if (!exists) continue;
        const target = path.join(SPACES_DIR, `${newId}.${ext}`);
        if (await stat(target).then(() => true, () => false)) throw badRequest(`已经有 ${toFile(target)} 了，先把它挪走。`);
        await moveFile(from, target);
        files.push(toFile(from), toFile(target));
      }
    }
    // Posts: `author:` holds the login. Only that field's lines change.
    for (const name of await readdir(BLOG_DIR).catch(() => [])) {
      if (!/\.mdx?$/.test(name)) continue;
      const file = path.join(BLOG_DIR, name);
      const source = await readFile(file, "utf8");
      const parsed = parsePostFile(source);
      if (parsed.error || String(parsed.data.author ?? "").toLowerCase() !== oldId) continue;
      const updated = buildPostFile(serializeFrontmatter({ ...parsed.data, author: to }, parsed), parsed.body, parsed);
      if (updated !== source) {
        await writeFileAtomic(file, updated);
        files.push(toFile(file));
      }
    }
    members[index] = mergeOrdered(previous, next);
    await writeJsonFile(MEMBERS_FILE, data, text);
    files.unshift(toFile(MEMBERS_FILE));
    return { github: to, files };
  });
}

/** The OpenPGP key needs openpgp.js (async), so it is checked apart from validateMember. */
export async function keyProblems(member) {
  if (typeof member?.pgpKey !== "string" || !member.pgpKey.trim()) return {};
  const described = await describePgpKey(member.pgpKey);
  return described.error ? { pgpKey: described.error } : {};
}

/**
 * Problems in the whole members.json (publish gate), keyed `members[<github>].facts.0.label`;
 * hand edits get the same rules as edits made in Crafting.
 */
export async function membersProblems(data) {
  const fields = {};
  if (!isObject(data) || !Array.isArray(data.members)) return { members: "members 应该是列表。" };
  const stanceIds = (data.stanceQuestions ?? []).map((question) => question?.id);
  const seen = new Set();
  data.members.forEach((member, index) => {
    const at = `members[${typeof member?.github === "string" ? member.github : index}]`;
    if (!isObject(member) || typeof member.github !== "string" || !member.github.trim()) return void (fields[at] = "每个成员都要有 github 账号。");
    if (seen.has(member.github.toLowerCase())) fields[`${at}.github`] = "这个 GitHub 账号出现了两次。";
    seen.add(member.github.toLowerCase());
    const others = data.members.filter((other, i) => i !== index && isObject(other));
    for (const [key, message] of Object.entries(validateMember(member, others, stanceIds))) fields[`${at}.${key}`] = message;
  });
  for (const member of data.members.filter(isObject)) {
    for (const [key, message] of Object.entries(await keyProblems(member))) fields[`members[${member.github}].${key}`] = message;
  }
  return fields;
}

async function assetExists(file) {
  const resolved = safeJoin(ASSETS_DIR, file);
  if (!resolved) return false;
  try {
    return (await stat(resolved)).isFile();
  } catch {
    return false;
  }
}

export const saveProjects = (input) => withLock(PROJECTS_FILE, () => writeProjects(input));

async function writeProjects(input) {
  if (!isObject(input) || !Array.isArray(input.projects)) throw badRequest("请求里要有 projects 列表。", { projects: "应该是列表。" });
  const { data, text, hash } = await readJsonFile(PROJECTS_FILE);
  if (input.baseHash !== undefined && input.baseHash !== hash) {
    throw new HttpError(409, "conflict", "projects.json 在别处被改过了，请刷新后再保存。", { current: { orgs: data.orgs ?? [], projects: data.projects ?? [], hash } });
  }
  const fields = {};
  const names = new Set();
  let featured = 0;
  for (const [index, project] of input.projects.entries()) {
    const at = `projects.${index}`;
    if (!isObject(project)) {
      fields[at] = "每一项应该是对象。";
      continue;
    }
    if (typeof project.name !== "string" || !project.name.trim()) fields[`${at}.name`] = "名称不能为空。";
    else if (names.has(project.name.trim().toLowerCase())) fields[`${at}.name`] = "已经有同名作品了。";
    else names.add(project.name.trim().toLowerCase());
    if (typeof project.summary !== "string" || !project.summary.trim()) fields[`${at}.summary`] = "一句话介绍不能为空。";
    if (!isUrl(project.url)) fields[`${at}.url`] = "链接要以 http:// 或 https:// 开头。";
    if (project.repo !== undefined && project.repo !== "" && !(typeof project.repo === "string" && REPO_RE.test(project.repo))) {
      fields[`${at}.repo`] = "仓库要写成 owner/name。";
    }
    if (typeof project.accent !== "string" || !HEX_RE.test(project.accent)) fields[`${at}.accent`] = "主题色要写成十六进制颜色，例如 #ff6a1a。";
    if (project.iconBg !== undefined && project.iconBg !== "" && !(typeof project.iconBg === "string" && HEX_RE.test(project.iconBg))) {
      fields[`${at}.iconBg`] = "图标底色要写成十六进制颜色，例如 #11161c。";
    }
    for (const key of ["icon", "iconLight", "image"]) {
      const file = project[key];
      if (file === undefined || file === "") continue;
      if (typeof file !== "string" || !(await assetExists(file))) fields[`${at}.${key}`] = `public/assets/ 里没有 ${file}，先把文件放进去，这里只写文件名。`;
    }
    if (project.featured !== undefined && typeof project.featured !== "boolean") fields[`${at}.featured`] = "只能是 true 或 false。";
    if (project.featured === true && ++featured > 1) fields[`${at}.featured`] = "只能有一个作品放在大展示位。";
  }
  if (Object.keys(fields).length) throw badRequest("有字段需要修改。", fields);

  // Match old entries by name to keep their key order (and any "_" keys).
  const previousByName = new Map((data.projects ?? []).map((project) => [project.name, project]));
  data.projects = input.projects.map((project) => mergeOrdered(previousByName.get(project.name), project));
  const newHash = await writeJsonFile(PROJECTS_FILE, data, text);
  return { orgs: data.orgs ?? [], projects: data.projects, hash: newHash };
}

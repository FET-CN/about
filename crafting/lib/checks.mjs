// Pre-publish checks for posts and personal spaces. Every item tells the writer what to do, in plain Chinese.
// Bodies are read as a Markdown/MDX syntax tree (remark, the parser Astro uses), so code never counts as a link.
import { stat } from "node:fs/promises";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkMdx from "remark-mdx";
import { visit } from "unist-util-visit";
import { PUBLIC_DIR, safeJoin } from "./paths.mjs";
import { VISIBILITIES, posts } from "./posts.mjs";
import { spaces } from "./spaces.mjs";
import { pages, reservedSlugs } from "./pages.mjs";
import { keyChunks } from "./frontmatter.mjs";
import { memberSlug, readMembers, readPreviewCache } from "./data.mjs";
import { state, saveState } from "./state.mjs";
import { notFound } from "./http.mjs";
import { isOwnHost, isPreviewable, previewKey } from "../../src/lib/link-keys.mjs";

const SUMMARY_MAX = 120;
const REMOTE_TIMEOUT_MS = 5000;
const IMAGE_TAGS = new Set(["img", "Figure", "Image"]);
const INTERNAL_RE = /^(?:https?:\/\/(?:www\.)?flowecho\.org)?\/(?:blog\/([^/?#]+)|~([^/?#]+))/;
// A link that looks like a static page: /<slug>/ (one lower-case segment).
const PAGE_LINK_RE = /^(?:https?:\/\/(?:www\.)?flowecho\.org)?\/([a-z0-9][a-z0-9-]*)\/?(?:[?#].*)?$/;
// Full-width punctuation glued to a bare URL: GFM makes it (and the text after it) part of the link.
const CJK_PUNCTUATION_RE = /[\u3000-\u303f\uff00-\uffef]/u;

const processors = {};
function markdownTree(body, mdx) {
  const key = mdx ? "mdx" : "md";
  processors[key] ??= (() => {
    const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
    if (mdx) processor.use(remarkMdx);
    return processor.freeze();
  })();
  return processors[key].parse(body);
}

const decoded = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const textOf = (node) => (node.type === "text" || node.type === "inlineCode" ? node.value : (node.children ?? []).map(textOf).join(""));
const jsxAttribute = (node, name) => {
  const value = node.attributes?.find((attribute) => attribute.type === "mdxJsxAttribute" && attribute.name === name)?.value;
  return typeof value === "string" ? value : null;
};

/**
 * What the body refers to, with 1-based body lines:
 * `{ headings: [{ depth, line }], images: [{ src, alt?, line }], links: [{ url, line, bare }], error? }`.
 * `alt` is only set for Markdown images (HTML and JSX images are not checked for it).
 */
export function scanBody(body, { mdx = false } = {}) {
  const found = { headings: [], images: [], links: [], error: null };
  let tree;
  try {
    tree = markdownTree(body, mdx);
  } catch (error) {
    found.error = { message: String(error.reason ?? error.message).split("\n")[0], line: error.line ?? error.place?.line ?? 1 };
    return found;
  }
  const definitions = new Map();
  visit(tree, "definition", (node) => void definitions.set(node.identifier, node.url));
  const lineOf = (node, offset = 0) => (node.position?.start.line ?? 1) + offset;
  const fromHtml = (node, html) => {
    const lineAt = (index) => lineOf(node, html.slice(0, index).split("\n").length - 1);
    for (const match of html.matchAll(/<(?:img|Figure|Image)\b[^>]*?\bsrc\s*=\s*\{?\s*["']([^"']+)["']/gi)) found.images.push({ src: match[1], line: lineAt(match.index) });
    for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["']/gi)) found.links.push({ url: match[1], line: lineAt(match.index), bare: false });
  };
  visit(tree, (node) => {
    switch (node.type) {
      case "heading":
        found.headings.push({ depth: node.depth, line: lineOf(node) });
        break;
      case "image":
        found.images.push({ src: node.url, alt: node.alt ?? "", line: lineOf(node) });
        break;
      case "imageReference":
        if (definitions.has(node.identifier)) found.images.push({ src: definitions.get(node.identifier), alt: node.alt ?? "", line: lineOf(node) });
        break;
      case "link":
        found.links.push({ url: node.url, line: lineOf(node), bare: textOf(node) === node.url || `mailto:${textOf(node)}` === node.url });
        break;
      case "definition":
        found.links.push({ url: node.url, line: lineOf(node), bare: false });
        break;
      case "html":
        fromHtml(node, node.value);
        break;
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement": {
        const src = IMAGE_TAGS.has(node.name) ? jsxAttribute(node, "src") : null;
        if (src) found.images.push({ src, line: lineOf(node) });
        const href = node.name === "a" ? jsxAttribute(node, "href") : null;
        if (href) found.links.push({ url: href, line: lineOf(node), bare: false });
        break;
      }
    }
  });
  return found;
}

async function publicFileExists(urlPath) {
  const file = safeJoin(PUBLIC_DIR, decoded(urlPath.split(/[?#]/)[0]));
  if (!file) return false;
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** "ok" | { status } | "offline" */
async function probe(url) {
  const attempt = async (method) => {
    const response = await fetch(url, {
      method,
      redirect: "follow",
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; flowecho-crafting/1.0)", ...(method === "GET" ? { Range: "bytes=0-0" } : {}) },
    });
    response.body?.cancel().catch(() => {});
    return response.status;
  };
  try {
    let status = await attempt("HEAD");
    // Some hosts reject HEAD; try a tiny GET before calling it broken.
    if (status >= 400) status = await attempt("GET");
    return status < 400 ? "ok" : { status };
  } catch {
    return "offline";
  }
}

function postFrontmatter(data, { error, warn, at, members }) {
  if (typeof data.title !== "string" || !data.title.trim()) error("title", "标题是空的，请填写标题。", at("title"));
  if (typeof data.author !== "string" || !data.author.trim()) error("author", "没有填作者，请选择一位成员作为作者。", at("author"));
  else if (!members.some((member) => member.github?.toLowerCase() === data.author.toLowerCase())) {
    error("author", `作者 ${data.author} 不在成员列表里。作者要写成员的 GitHub 账号，或先在“成员”里添加这个人。`, at("author"));
  }
  const date = data.date instanceof Date ? data.date : new Date(String(data.date ?? ""));
  if (data.date === undefined || data.date === null || Number.isNaN(date.getTime())) {
    error("date", "日期无效，请写成 YYYY-MM-DD，例如 2026-12-13。", at("date"));
  }
  if (data.visibility !== undefined && !VISIBILITIES.includes(data.visibility)) {
    error("visibility", "可见范围只能是 public（公开）、profile（只在作者页）或 unlisted（不列出）。", at("visibility"));
  }
  if (data.tags !== undefined && (!Array.isArray(data.tags) || data.tags.some((tag) => typeof tag !== "string"))) {
    error("tags", "标签要写成文字列表，例如 [PyriteIDE, 发布]。", at("tags"));
  }
  if (data.source !== undefined && data.source !== null && !["http:", "https:"].includes(URL.parse(String(data.source))?.protocol)) {
    error("source", "原文链接要是以 http:// 或 https:// 开头的完整网址。", at("source"));
  }
  for (const key of ["summary", "cover"]) {
    if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "string") error(key, `${key === "summary" ? "摘要" : "封面"}应该是文字。`, at(key));
  }
  if (data.draft !== undefined && typeof data.draft !== "boolean") error("draft", "draft 只能是 true 或 false。", at("draft"));

  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  if (!summary) warn("summary", "没有摘要。列表和分享卡片会用到摘要，建议写一两句。", at("summary"));
  else if ([...summary].length > SUMMARY_MAX) {
    warn("summary", `摘要有 ${[...summary].length} 个字，超过 ${SUMMARY_MAX} 字，列表里会被截断，建议精简。`, at("summary"));
  }
  if (!data.cover) warn("cover", "没有封面图。文章列表的悬停预览会空着，建议加一张。", at("cover"));
  if (data.visibility === "profile") warn("visibility", "可见范围是 profile：只会出现在作者的成员页，不进博客列表和首页。确认这是你想要的。", at("visibility"));
  if (data.visibility === "unlisted") warn("visibility", "可见范围是 unlisted：哪里都不会列出，只有拿到网址的人能看到。确认这是你想要的。", at("visibility"));
}

function spaceFrontmatter(data, { error, at }) {
  if (data.title !== undefined && data.title !== null && typeof data.title !== "string") error("title", "标题应该是文字。", at("title"));
}

function pageFrontmatter(data, { error, warn, at }) {
  if (typeof data.title !== "string" || !data.title.trim()) error("title", "标题是空的，请填写标题。", at("title"));
  if (data.description !== undefined && data.description !== null && typeof data.description !== "string") error("description", "描述应该是文字。", at("description"));
  if (data.updated !== undefined && data.updated !== null && Number.isNaN(new Date(String(data.updated)).getTime())) {
    error("updated", "更新日期无效，请写成 YYYY-MM-DD，例如 2026-12-13。", at("updated"));
  }
  for (const key of ["footer", "draft"]) {
    if (data[key] !== undefined && typeof data[key] !== "boolean") error(key, `${key} 只能是 true 或 false。`, at(key));
  }
  if (data.order !== undefined && data.order !== null && !(typeof data.order === "number" && Number.isFinite(data.order))) error("order", "排序应该是数字。", at("order"));
  if (typeof data.description !== "string" || !data.description.trim()) warn("description", "没有描述。搜索结果和分享卡片会用到描述，建议写一句。", at("description"));
}

const FRONTMATTER_RULES = { post: postFrontmatter, space: spaceFrontmatter, page: pageFrontmatter };
// What already sits above the body on the page: the post / page title (h1), or the member name and the space's h2.
const HEADING_BASE = { post: 1, space: 2, page: 1 };

const where = (line, field) => ({ ...(field ? { field } : {}), ...(line ? { line } : {}) });

async function checkDocument(collection, id) {
  const doc = await collection.load(id);
  if (!doc) throw notFound(`找不到${collection.noun} ${id}。`);
  const isPost = collection.kind === "post";
  const items = [];
  const add = (level, code, message, extra = {}) => items.push({ level, code, message, ...extra });
  const error = (code, message, extra) => add("error", code, message, extra);
  const warn = (code, message, extra) => add("warn", code, message, extra);

  const { parsed } = doc;
  const data = parsed.data;
  if (parsed.error) error("frontmatter", `${parsed.error.message} 修好之后才能检查其他字段。`, { line: parsed.error.line });
  // Line of each frontmatter field, for jump-to-line.
  const chunks = keyChunks(parsed);
  const at = (field) => ({ field, ...(chunks.has(field) ? { line: chunks.get(field).line } : {}) });

  const [membersFile, files, pageFiles, reserved, previews] = await Promise.all([
    readMembers().catch(() => ({ members: [] })),
    posts.files(),
    pages.files(),
    reservedSlugs(),
    readPreviewCache(),
  ]);
  const members = membersFile.members;
  if (!parsed.error) FRONTMATTER_RULES[collection.kind](data, { error, warn, at, members });
  if (collection.kind === "page" && reserved.has(doc.id)) {
    error("slug", `网址 /${doc.id}/ 是网站自己在用的，这个页面不会出现。给文件换个名字（改网址）。`);
  }

  // --- Body ---
  const scan = scanBody(parsed.body, { mdx: doc.ext === "mdx" });
  const fileLine = (line) => parsed.bodyLine + line - 1;
  if (scan.error) {
    error("syntax", `正文的 ${doc.ext === "mdx" ? "MDX" : "Markdown"} 写法有误：${scan.error.message}。网站会构建失败，先修好这里。`, { line: fileLine(scan.error.line) });
  }
  if (collection.kind === "space" && !parsed.body.trim()) warn("empty", "个人空间的正文是空的，成员页上会出现一个只有标题的空栏目。写点内容，或者删掉这个个人空间。");
  if (collection.kind === "page" && !parsed.body.trim()) warn("empty", "页面的正文是空的。");

  const localImages = []; // { src, line, field? }
  const remoteImages = new Map(); // url → { line, field? }
  const addImage = (src, line, field) => {
    if (/^https?:\/\//i.test(src)) {
      if (!remoteImages.has(src)) remoteImages.set(src, { line, field });
    } else if (src.startsWith("/") && !src.startsWith("//")) localImages.push({ src, line, field });
  };
  if (isPost && typeof data.cover === "string" && data.cover) {
    const coverAt = at("cover");
    if (/^https?:\/\//i.test(data.cover) || data.cover.startsWith("/")) addImage(data.cover, coverAt.line, "cover");
    else warn("cover", "封面要写成 /assets/ 开头的站内路径或 https:// 开头的网址。", coverAt);
  }

  let previousLevel = HEADING_BASE[collection.kind];
  for (const { depth, line } of scan.headings) {
    if (depth === 1) {
      const why = collection.kind === "space" ? "成员名已经是页面的一级标题了" : "标题已经是页面的一级标题了";
      warn("h1", `正文里有一级标题（# ）。${why}，正文请从 ## 开始。`, { line: fileLine(line) });
    } else if (depth > previousLevel + 1) {
      warn("heading-jump", `标题从 ${"#".repeat(previousLevel)} 直接跳到了 ${"#".repeat(depth)}，中间少了一级，目录会错位。`, { line: fileLine(line) });
    }
    previousLevel = depth;
  }

  for (const image of scan.images) {
    if (image.alt !== undefined && !image.alt.trim()) warn("image-alt", "有一张图片没有替代文字（![这里](…) 是空的），请简单描述图片内容。", { line: fileLine(image.line) });
    addImage(image.src, fileLine(image.line));
  }

  const slugs = new Set(members.map(memberSlug));
  const externalLinks = new Map(); // previewKey → line
  const linkedPosts = []; // { id, line } of other posts this one links to
  const linkedPages = [];
  for (const link of scan.links) {
    const line = fileLine(link.line);
    const internal = INTERNAL_RE.exec(link.url);
    if (internal) {
      const [, postId, slug] = internal;
      if (postId !== undefined) {
        if (!files.has(postId)) error("link-post", `链接 /blog/${postId}/ 指向的文章不存在，检查 ID 是否写错或已改名。`, { line });
        else if (!(isPost && postId === doc.id)) linkedPosts.push({ id: postId, line });
      } else if (!slugs.has(decoded(slug).toLowerCase())) {
        error("link-member", `链接 /~${slug}/ 指向的成员不存在，检查昵称是否写错。`, { line });
      }
      continue;
    }
    const page = PAGE_LINK_RE.exec(link.url)?.[1];
    if (page && !reserved.has(page)) {
      if (!pageFiles.has(page)) error("link-page", `链接 /${page}/ 指向的页面不存在，检查网址是否写错或已改名。`, { line });
      else if (!(collection.kind === "page" && page === doc.id)) linkedPages.push({ id: page, line });
      continue;
    }
    const url = URL.parse(link.url);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) continue;
    if (link.bare && CJK_PUNCTUATION_RE.test(decoded(url.href.slice(url.origin.length)))) {
      warn("bare-url", `网址 ${link.url} 和后面的中文标点连在一起，整段都会变成链接。在网址后面加一个空格，或写成 [文字](网址)。`, { line });
    }
    // Same selection as the fetch script (src/lib/link-keys.mjs), so this warning matches what it fetches.
    if (!isPreviewable(url)) continue;
    const key = previewKey(link.url);
    if (!externalLinks.has(key)) externalLinks.set(key, line);
  }
  if (isPost && typeof data.source === "string") {
    const url = URL.parse(data.source);
    if (url && !isOwnHost(url.hostname)) {
      const key = previewKey(data.source);
      if (!externalLinks.has(key)) externalLinks.set(key, at("source").line);
    }
  }

  // Links to drafts: allowed, but the target must be published first.
  const drafts = await Promise.all(linkedPosts.map(async (link) => ({ link, target: await posts.load(link.id, files).catch(() => null) })));
  for (const { link, target } of drafts) {
    if (target?.parsed.data.draft === true) warn("link-draft", `链接的文章 ${link.id} 还是草稿，发布前要先把它发出去，否则链接会失效。`, { line: link.line });
  }
  for (const link of linkedPages) {
    const target = await pages.load(link.id, pageFiles).catch(() => null);
    if (target?.parsed.data.draft === true) warn("link-draft", `链接的页面 /${link.id}/ 还是草稿，发布前要先把它发出去，否则链接会失效。`, { line: link.line });
  }

  for (const image of localImages) {
    if (!(await publicFileExists(image.src))) {
      const what = image.field === "cover" ? "封面" : "图片";
      error(image.field === "cover" ? "cover-missing" : "image-missing", `${what} ${image.src} 在 public/ 里找不到，请把文件放到 public${image.src.split(/[?#]/)[0]}，或改正路径。`, where(image.line, image.field));
    }
  }

  for (const [key, line] of externalLinks) {
    if (!previews[key]) warn("preview-missing", `外部链接 ${key} 还没有链接预览，运行“抓取链接预览”后会显示成卡片。`, line ? { line } : {});
  }

  const probes = await Promise.all([...remoteImages].map(async ([url, place]) => ({ url, place, result: await probe(url) })));
  for (const { url, place, result } of probes) {
    if (result === "ok") continue;
    const what = place.field === "cover" ? "封面图" : "图片";
    if (result === "offline") warn("remote-unknown", `无法确认${what}能否打开（网络不通或超过 5 秒没响应）：${url}。联网后再检查一次。`, where(place.line, place.field));
    else warn("remote-broken", `${what}打不开（HTTP ${result.status}）：${url}。换一个地址或重新上传。`, where(place.line, place.field));
  }

  const order = { error: 0, warn: 1 };
  items.sort((a, b) => order[a.level] - order[b.level] || (a.line ?? 0) - (b.line ?? 0));
  const result = { at: new Date().toISOString(), hash: doc.hash, ok: !items.some((item) => item.level === "error"), items };
  state.checks[collection.checkKey(doc.id)] = result;
  saveState();
  return result;
}

const BY_KIND = { post: posts, space: spaces, page: pages };

/** Checks one post / space / page (the check endpoints and the publish gate). */
export const runDocumentCheck = (kind, id) => checkDocument(BY_KIND[kind], id);

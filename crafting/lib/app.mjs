// Crafting inside the Astro dev server: a Hono app for /_crafting* (JSON + SSE API under /_crafting/api,
// the UI at /_crafting/), mounted into Vite's middleware stack. Only ever loaded by `astro dev`.
import { readFile } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { Hono } from "hono";
import { methodNotAllowed } from "hono/method-not-allowed";
import { getMimeType } from "hono/utils/mime";
import { getRequestListener } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { MEMBERS_FILE, PROJECTS_FILE, ROOT, UI_DIR, toFile } from "./paths.mjs";
import { HttpError, notFound } from "./http.mjs";
import { createPost, listPosts, summarize } from "./posts.mjs";
import { spaces } from "./spaces.mjs";
import { listPages, pageSummary } from "./pages.mjs";
import { COLLECTIONS, collectionNamed, renameIn } from "./collections.mjs";
import { describePgpKey, describeSshKey, sshKeyLines } from "../../src/lib/keys.mjs";
import { memberSlug, readMembers, readProjects, renameMemberGithub, saveMember, saveProjects } from "./data.mjs";
import { runDocumentCheck } from "./checks.mjs";
import { allTasks, getTask, runTask, stopChildren, taskState } from "./tasks.mjs";
import { closeEventStreams, eventStream, startWatchers } from "./events.mjs";
import { GitError, gitHttpError, gitInfo, repo } from "./git.mjs";
import { createBranch, deleteBranch, dropStash, listBranches, listStashes, mergeBranch, renameBranch, restoreStash, stashChanges, switchBranch } from "./branches.mjs";
import { prefetchStatus } from "./prefetch.mjs";
import {
  discardFile,
  discardFiles,
  fileAt,
  fileDiff,
  fileGitStatus,
  fileHistory,
  listChanges,
  publish,
  publishedJson,
  publishedPost,
  publishedText,
  revertFile,
  statusLookup,
} from "./review.mjs";
import { MAX_UPLOAD_BYTES, deleteAsset, listAssets, renameAsset, saveUpload, uploadFolder } from "./assets.mjs";

export const BASE = "/_crafting";
const API = `${BASE}/api`;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MEMBERS = toFile(MEMBERS_FILE);
const PROJECTS = toFile(PROJECTS_FILE);

// ---------- Responses with git context ----------

async function gitContext(file) {
  try {
    const status = await fileGitStatus(file);
    if (!status) return { git: null, from: null, text: null };
    return { git: status.status, from: status.from, text: await publishedText(file, status.from) };
  } catch {
    // Git trouble must not make content uneditable.
    return { git: null, from: null, text: null };
  }
}

/** Document detail plus `git`, `renamedFrom` and `published` (the HEAD version). */
async function withGit(entry, detail) {
  const { git, from, text } = await gitContext(detail.file);
  return { ...detail, git, renamedFrom: from, published: publishedPost(text, { optional: entry.collection.schema.optional }) };
}

/** Each member's personal space: `(member) → { exists, file, git }`. */
async function spaceLookup(lookup = null) {
  const files = await spaces.files();
  return (member) => {
    const id = String(member.github ?? "").toLowerCase();
    const entry = files.get(id);
    const candidates = [`src/content/spaces/${id}.md`, `src/content/spaces/${id}.mdx`];
    // A deleted (not yet published) space still has a status worth showing.
    const file = entry ? toFile(entry.path) : (candidates.find((name) => lookup?.changed(name)) ?? candidates[0]);
    const git = lookup && (entry || lookup.changed(file)) ? lookup(file) : null;
    return { exists: Boolean(entry), file, git };
  };
}

const safeLookup = () => statusLookup().catch(() => null);

async function membersDetail(result) {
  const [{ git, text }, lookup] = await Promise.all([gitContext(MEMBERS), safeLookup()]);
  const spaceOf = await spaceLookup(lookup);
  const published = publishedJson(text);
  const members = result.members.map((member) => ({ ...member, space: spaceOf(member) }));
  const member = result.member ? members.find((item) => item.github === result.member.github) : undefined;
  return {
    ...result,
    members,
    ...(member ? { member } : {}),
    git,
    published: published ? { stanceQuestions: published.stanceQuestions ?? [], members: published.members ?? [] } : null,
  };
}

async function projectsDetail(result) {
  const { git, text } = await gitContext(PROJECTS);
  const published = publishedJson(text);
  return { ...result, git, published: published ? { orgs: published.orgs ?? [], projects: published.projects ?? [] } : null };
}

/** A broken file shows up as a problem instead of failing the whole overview. */
async function safely(read, fallback, problems, label) {
  try {
    return await read();
  } catch (error) {
    problems.push({ kind: label, message: error.message });
    return fallback;
  }
}

async function overview() {
  const problems = [];
  const [postList, pageList, membersFile, projectsFile, lookup, git] = await Promise.all([
    listPosts(),
    listPages(),
    safely(readMembers, { members: [] }, problems, "members"),
    safely(readProjects, { projects: [] }, problems, "projects"),
    safely(statusLookup, null, problems, "git"),
    gitInfo(),
  ]);
  const spaceOf = await spaceLookup(lookup);
  return {
    posts: postList.map((post) => summarize(post, lookup ? lookup(post.file) : null)),
    pages: pageList.map((page) => pageSummary(page, lookup ? lookup(page.file) : null)),
    members: membersFile.members.map((member) => {
      const facts = Array.isArray(member.facts) ? member.facts : [];
      return {
        github: member.github,
        username: member.username ?? null,
        name: member.name ?? null,
        avatar: member.avatar ?? null,
        slug: memberSlug(member),
        title: typeof facts[0]?.value === "string" && facts[0].value ? facts[0].value : null,
        facts,
        tagline: member.tagline ?? null,
        sample: Boolean(member._sample),
        space: spaceOf(member),
      };
    }),
    projects: projectsFile.projects.map((project) => ({ name: project.name, summary: project.summary, featured: project.featured === true })),
    tasks: allTasks(),
    authors: membersFile.members.map((member) => ({ github: member.github, name: member.name || member.username || member.github })),
    git,
    problems,
  };
}

// ---------- Request helpers ----------

/**
 * Body size limit. Like hono/body-limit, which can't be used here: for bodies without a
 * Content-Length it rebuilds the request with the global Request, and that rejects the adapter's
 * lightweight request while the globals are left alone (see createMiddleware).
 * Node's parser enforces Content-Length, so the header is enough; chunked bodies are read here, capped.
 */
const limit = (max) => async (c, next) => {
  const tooLarge = () => new HttpError(413, "too_large", `请求内容太大（上限 ${Math.round(max / 1024 / 1024)} MB）。`);
  const length = c.req.header("content-length");
  if (length !== undefined) {
    if (Number(length) > max) throw tooLarge();
    return next();
  }
  if (c.req.header("transfer-encoding") === undefined) {
    c.set("body", Buffer.alloc(0));
    return next();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of c.req.raw.body) {
    size += chunk.length;
    if (size > max) throw tooLarge();
    chunks.push(chunk);
  }
  c.set("body", Buffer.concat(chunks));
  return next();
};
const jsonLimit = limit(MAX_JSON_BYTES);
const uploadLimit = limit(MAX_UPLOAD_BYTES);

/** The JSON body; `{}` when there is none (a bare POST). */
async function body(c) {
  const buffered = c.get("body");
  if (buffered?.length === 0 || c.req.header("content-length") === "0") return {};
  let data;
  try {
    data = buffered ? JSON.parse(buffered.toString("utf8")) : await c.req.json();
  } catch {
    throw new HttpError(400, "bad_json", "请求内容不是有效的 JSON。");
  }
  return data ?? {};
}

const upload = async (c, target) => {
  const bytes = c.get("body") ?? Buffer.from(await c.req.arrayBuffer());
  return c.json(await saveUpload(uploadFolder(target), c.req.header("x-filename"), bytes), 201);
};

/** GET /file-at: raw content, with the path it had at that revision (differs after a rename). */
function rawFile(c, { buffer, file, rev }) {
  const ext = path.extname(file).toLowerCase();
  const binary = buffer.subarray(0, 8000).includes(0);
  const type = ext === ".md" || ext === ".mdx" ? "text/markdown; charset=utf-8" : (getMimeType(file) ?? (binary ? "application/octet-stream" : "text/plain; charset=utf-8"));
  return c.body(buffer, 200, {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    // Percent-encoded for CJK names.
    "X-Crafting-File": encodeURIComponent(file),
    "X-Crafting-Rev": rev,
  });
}

// ---------- Access ----------

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip", "cf-connecting-ip"];
const isLoopbackAddress = (address = "") => address === "::1" || /^(?:::ffff:)?127\./.test(address);
const hostOf = (value) => URL.parse(`http://${value}`);

/**
 * Crafting writes files and runs git, so it only answers this machine's own browser:
 * the dev server listens on the network (server.host) and may sit behind a tunnel, and
 * other local sites must not be able to drive it (DNS rebinding, cross-site requests).
 */
async function guard(c, next) {
  const host = hostOf(c.req.header("host") ?? "");
  const local =
    isLoopbackAddress(getConnInfo(c).remote.address) && host && LOOPBACK_NAMES.has(host.hostname) && !PROXY_HEADERS.some((name) => c.req.header(name) !== undefined);
  if (!local) throw new HttpError(403, "forbidden", "Crafting 只能在运行开发服务器的这台电脑上打开（http://localhost 开头的地址）。");
  const origin = c.req.header("origin");
  if (origin !== undefined && hostOf(origin.replace(/^https?:\/\//, ""))?.host !== host.host) {
    throw new HttpError(403, "forbidden", "只接受来自本机 Crafting 页面的请求。");
  }
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "forbidden", "只接受来自本机 Crafting 页面的请求。");
  await next();
}

// ---------- UI ----------

const PLACEHOLDER = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Crafting</title></head>
<body style="font-family: system-ui; padding: 3rem; background: #0b0d10; color: #e6e8eb">
<p>Crafting 的界面文件 crafting/ui/index.html 不存在。接口在 <code>/_crafting/api/</code>。</p></body></html>`;

/**
 * Relative script/link/img URLs in index.html resolve from crafting/ui/; the UI's Vite instance
 * (base /_crafting/) then prefixes every root-absolute URL with its base.
 */
function resolveUiUrls(html) {
  return html.replace(/<(?:script|link|img|source)\b[^>]*>/gi, (tag) =>
    tag.replace(/(\s(?:src|href)\s*=\s*)(["'])(.*?)\2/gi, (attr, prefix, quote, value) => {
      if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(value)) return attr;
      const resolved = new URL(value, "http://crafting.local/crafting/ui/index.html");
      return `${prefix}${quote}${resolved.pathname}${resolved.search}${resolved.hash}${quote}`;
    }),
  );
}

/**
 * The UI runs on its own Vite instance, not Astro's: Astro tells every page on its dev server to reload
 * when content changes, and the Crafting UI must not reload while you're writing (the preview iframe,
 * which is the site, still does). Everything under /_crafting/ except the API is served from here.
 * It has its own HMR WebSocket on a free port, so it hears its own updates (dependency pre-bundling,
 * UI code edits) and never Astro's.
 */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
let uiServer = null;
async function uiVite() {
  if (uiServer) return uiServer;
  const { createServer } = await import("vite");
  uiServer = await createServer({
    configFile: false,
    root: ROOT,
    base: `${BASE}/`,
    appType: "custom",
    logLevel: "warn",
    clearScreen: false,
    cacheDir: path.join(ROOT, "node_modules", ".vite-crafting"),
    server: {
      middlewareMode: true,
      hmr: { host: "localhost", port: await freePort() },
      watch: { ignored: ["**/.crafting/**", "**/src/content/**", "**/src/data/**", "**/public/**", "**/dist/**", "**/.astro/**"] },
    },
    optimizeDeps: { entries: ["crafting/ui/**/*.{html,js}"] },
  });
  return uiServer;
}

async function uiPage(c) {
  const server = await uiVite();
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.text("只能用 GET 打开。", 405, { Allow: "GET, HEAD" });
  let html;
  try {
    html = resolveUiUrls(await readFile(path.join(UI_DIR, "index.html"), "utf8"));
    html = await server.transformIndexHtml(`${BASE}/crafting/ui/index.html`, html);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    html = PLACEHOLDER;
  }
  return c.html(html, 200, { "Cache-Control": "no-store" });
}

// ---------- App ----------

const isApi = (c) => c.req.path === API || c.req.path.startsWith(`${API}/`);
const ok = (fn, status = 200) => async (c) => c.json(await fn(c), status);

/** Vite's `next` for each request, so UI files can be handed back to Vite. */
const viteNext = new WeakMap();

export function createApp(server) {
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof GitError) error = gitHttpError(error);
    const known = error instanceof HttpError;
    if (!known) console.error(error);
    const status = known ? error.status : 500;
    if (!isApi(c)) return c.text(error.message, status, { "Cache-Control": "no-store" });
    const payload = known ? { error: error.code, message: error.message, ...error.extra } : { error: "internal", message: `服务器内部错误：${error?.message ?? error}` };
    return c.json(payload, status, { "Cache-Control": "no-store" });
  });

  app.use(guard);
  app.use(`${API}/*`, async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });
  app.use(
    `${API}/*`,
    methodNotAllowed({
      app,
      onMethodNotAllowed: (c, methods) =>
        c.json({ error: "method_not_allowed", message: `不支持 ${c.req.method} ${c.req.path}。` }, 405, { Allow: methods.join(", ") }),
    }),
  );

  const api = (route) => `${API}${route}`;

  app.get(api("/events"), (c) => eventStream(c));
  app.get(api("/overview"), ok(overview));
  app.get(api("/git"), ok(gitInfo));

  // Review and publish
  app.get(api("/changes"), ok(listChanges));
  app.get(api("/diff"), ok((c) => fileDiff(c.req.query("file"))));
  app.get(api("/history"), ok((c) => fileHistory(c.req.query("file"))));
  app.get(api("/file-at"), async (c) => rawFile(c, await fileAt(c.req.query("file"), c.req.query("rev") ?? "HEAD")));
  app.post(api("/publish"), jsonLimit, ok(async (c) => publish(await body(c))));
  app.post(
    api("/discard"),
    jsonLimit,
    ok(async (c) => {
      const input = await body(c);
      return Array.isArray(input?.files) ? discardFiles(input) : discardFile(input);
    }),
  );
  app.get(api("/prefetch"), ok(prefetchStatus));
  app.get(api("/git/branches"), ok(listBranches));
  app.post(api("/git/branches"), jsonLimit, ok(async (c) => createBranch(await body(c))));
  app.post(api("/git/branches/rename"), jsonLimit, ok(async (c) => renameBranch(await body(c))));
  app.post(api("/git/branches/delete"), jsonLimit, ok(async (c) => deleteBranch(await body(c))));
  app.post(api("/git/switch"), jsonLimit, ok(async (c) => switchBranch(await body(c))));
  app.post(api("/git/merge"), jsonLimit, ok(async (c) => mergeBranch(await body(c))));
  app.get(api("/git/stashes"), ok(listStashes));
  app.post(api("/git/stashes"), jsonLimit, ok(async (c) => stashChanges(await body(c))));
  app.post(api("/git/stashes/restore"), jsonLimit, ok(async (c) => restoreStash(await body(c))));
  app.post(api("/git/stashes/drop"), jsonLimit, ok(async (c) => dropStash(await body(c))));
  app.post(api("/revert"), jsonLimit, ok(async (c) => revertFile(await body(c))));

  // Assets
  app.post(api("/upload"), uploadLimit, (c) => upload(c, { post: c.req.query("post"), space: c.req.query("space"), page: c.req.query("page") }));
  app.get(api("/assets"), ok(listAssets));
  app.post(api("/assets/upload"), uploadLimit, (c) => upload(c, { folder: c.req.query("folder") ?? "" }));
  app.post(api("/assets/rename"), jsonLimit, ok(async (c) => renameAsset(await body(c))));
  app.delete(api("/assets"), ok((c) => deleteAsset(c.req.query("path"), { force: ["1", "true"].includes(c.req.query("force")) })));

  // Documents: posts (blog), spaces (personal spaces, id = GitHub login in any case), pages (static pages).
  const doc = (c) => collectionNamed(c.req.param("collection"));
  const detailed = async (entry, detail) => withGit(entry, await detail);
  const documentRoutes = (prefix, entryOf) => {
    app.get(api(`${prefix}/:id`), ok(async (c) => detailed(entryOf(c), entryOf(c).collection.detail(await entryOf(c).collection.require(c.req.param("id"))))));
    app.put(api(`${prefix}/:id`), jsonLimit, ok(async (c) => detailed(entryOf(c), entryOf(c).collection.save(c.req.param("id"), await body(c)))));
    app.delete(api(`${prefix}/:id`), ok((c) => entryOf(c).collection.trash(c.req.param("id"))));
    app.post(api(`${prefix}/:id/rename`), jsonLimit, ok(async (c) => detailed(entryOf(c), renameIn(entryOf(c), c.req.param("id"), await body(c)))));
    app.post(api(`${prefix}/:id/check`), ok((c) => runDocumentCheck(entryOf(c).collection.kind, c.req.param("id"))));
  };
  app.get(
    api("/docs/:collection"),
    ok(async (c) => {
      const entry = doc(c);
      const lookup = await safeLookup();
      return (await entry.list()).map((item) => entry.summary(item, lookup ? lookup(item.file) : null));
    }),
  );
  app.post(api("/docs/:collection/:id"), jsonLimit, ok(async (c) => detailed(doc(c), doc(c).create(c.req.param("id"), await body(c))), 201));
  documentRoutes("/docs/:collection", doc);
  // Older paths, same handlers.
  app.post(api("/posts"), jsonLimit, ok(async (c) => detailed(COLLECTIONS.posts, createPost(await body(c))), 201));
  documentRoutes("/posts", () => COLLECTIONS.posts);
  app.post(api("/spaces/:id"), jsonLimit, ok(async (c) => detailed(COLLECTIONS.spaces, COLLECTIONS.spaces.create(c.req.param("id"), await body(c))), 201));
  documentRoutes("/spaces", () => COLLECTIONS.spaces);

  // Members and projects
  app.get(api("/members"), ok(async () => membersDetail(await readMembers())));
  app.put(api("/members/:github"), jsonLimit, ok(async (c) => membersDetail(await saveMember(c.req.param("github"), await body(c)))));
  app.post(
    api("/keys/describe"),
    jsonLimit,
    ok(async (c) => {
      const input = await body(c);
      const pgp = input?.pgpKey ? await describePgpKey(input.pgpKey) : null;
      const { armored, ...pgpSummary } = pgp ?? {};
      return { pgp: pgp ? pgpSummary : null, ssh: sshKeyLines(input?.sshKeys).map(describeSshKey).map(({ line, ...rest }) => rest) };
    }),
  );
  app.post(api("/members/:github/rename"), jsonLimit, ok(async (c) => renameMemberGithub(c.req.param("github"), await body(c))));
  app.get(api("/projects"), ok(async () => projectsDetail(await readProjects())));
  app.put(api("/projects"), jsonLimit, ok(async (c) => projectsDetail(await saveProjects(await body(c)))));

  // Tasks
  app.get(api("/tasks"), ok(() => ({ tasks: allTasks() })));
  app.get(
    api("/tasks/:name"),
    ok((c) => {
      const name = c.req.param("name");
      if (!getTask(name)) throw notFound(`没有名为 ${name} 的任务。`);
      return taskState(name);
    }),
  );
  app.post(api("/tasks/:name/run"), ok((c) => runTask(c.req.param("name"))));

  // Unknown API paths answer in JSON (and become 405 above when only the method is wrong).
  app.all(`${API}/*`, (c) => c.json({ error: "not_found", message: `没有这个接口：${c.req.path}` }, 404));
  app.all(API, (c) => c.json({ error: "not_found", message: `没有这个接口：${c.req.path}` }, 404));

  // UI
  app.all(BASE, (c) => c.redirect(`${BASE}/${new URL(c.req.url).search}`, 302));
  app.all(`${BASE}/`, (c) => uiPage(c));
  app.all(`${BASE}/index.html`, (c) => uiPage(c));
  // Anything else under /_crafting/ (modules, styles, deps, fonts) is the UI's own Vite instance's.
  app.all(`${BASE}/*`, async (c) => {
    const { incoming, outgoing } = c.env;
    const server = await uiVite();
    server.middlewares(incoming, outgoing, viteNext.get(incoming));
    return RESPONSE_ALREADY_SENT;
  });

  app.notFound((c) => c.text("Not found", 404));
  return app;
}

/** Connect middleware for /_crafting*; everything else goes straight to `next`. */
export function createMiddleware(server) {
  const app = createApp(server);
  // Don't swap the global Request/Response: Astro renders pages with them in the same process.
  const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  return function craftingMiddleware(req, res, next) {
    const raw = req.url ?? "";
    if (raw !== BASE && !raw.startsWith(`${BASE}/`) && !raw.startsWith(`${BASE}?`)) return next();
    viteNext.set(req, next);
    listener(req, res);
  };
}

// ---------- Lifecycle ----------

let exitHooked = false;

/** Mounts Crafting on a Vite dev server (called again after every dev server restart). */
export async function attachCrafting(server) {
  server.middlewares.use(createMiddleware(server));
  const info = await repo().catch(() => null);
  const gitDirs = info ? [...new Set([info.gitDir, info.commonDir, path.join(info.commonDir, "refs", "heads")])] : [];
  const stopWatching = startWatchers(server.watcher, gitDirs);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopWatching();
    closeEventStreams();
    uiServer?.close();
    uiServer = null;
  };
  server.httpServer?.once("close", dispose);
  if (!exitHooked) {
    exitHooked = true;
    // Tasks (build, previews) run in their own process group; never leave them behind.
    process.once("exit", () => stopChildren("SIGKILL"));
  }
  return dispose;
}

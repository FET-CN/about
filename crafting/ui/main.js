// Crafting shell. Panes stack left to right, Sanity-style: content types → list → document → live preview.
// The URL hash holds the whole stack (#/posts/<id>), so a reload or a shared link restores it.
import "misans/lib/Normal/MiSans-Regular.min.css";
import "misans/lib/Normal/MiSans-Medium.min.css";
import "misans/lib/Normal/MiSans-Semibold.min.css";
import "misans/lib/Normal/MiSans-Bold.min.css";
import "@fontsource/spline-sans-mono/400.css";
import "./app.css";
import { h, icon, selectionFrame, toast } from "./lib/dom.js";
import { api, store, subscribe, refreshOverview, refreshGit, connectEvents, statusOf } from "./lib/api.js";
import { previewPane } from "./views/preview.js";
import { branchMenu } from "./views/branches.js";
import { postView, pageView } from "./views/post.js";
import { memberView } from "./views/member.js";
import { projectView } from "./views/project.js";
import { reviewView } from "./views/review.js";
import { assetsView } from "./views/assets.js";
import { commandPalette } from "./views/palette.js";

const TYPES = [
  { id: "posts", label: "文章", icon: "post" },
  { id: "members", label: "成员", icon: "member" },
  { id: "projects", label: "作品", icon: "project" },
  { id: "pages", label: "页面", icon: "text" },
  { id: "assets", label: "资料库", icon: "image", wide: true },
];
/** Routes in the URL hash: #/<type> or #/<type>/<id>. */
// In the hash component "/" is not a path separator, so the optional part needs an explicit group.
const ROUTE = new URLPattern({ hash: "/:type{/:id}?" });
const STATUS_LABEL = { modified: "已修改", added: "新增", untracked: "新增", deleted: "已删除", renamed: "已改名" };

/* ---------------- Layout ---------------- */

const shell = document.querySelector("[data-shell]");
const top = h("header", { class: "topbar" });
const typePane = h("nav", { class: "pane type-pane", "aria-label": "内容类型" });
const listPane = h("section", { class: "pane list-pane", "aria-label": "列表" });
const docPane = h("main", { class: "pane doc-pane" });
const preview = previewPane({
  // Clicking something in the preview focuses the field or block that produced it.
  onPick: (target) => current?.reveal?.(target),
  // Navigating the site opens the matching document.
  onNavigate: (path) => {
    const post = path.match(/^\/blog\/([a-z0-9-]+)\/?$/);
    if (post && !(route.type === "posts" && route.id === post[1])) location.hash = `#/posts/${post[1]}`;
    const page = path.match(/^\/([a-z0-9-]+)\/?$/);
    if (page && store.overview?.pages?.some((item) => item.id === page[1]) && !(route.type === "pages" && route.id === page[1])) location.hash = `#/pages/${page[1]}`;
    const member = path.match(/^\/~([^/]+)\/?$/);
    if (member) {
      const found = store.overview?.members?.find((item) => (item.slug ?? item.username ?? item.github).toLowerCase() === decodeURIComponent(member[1]).toLowerCase());
      if (found && !(route.type === "members" && route.id === found.github)) location.hash = `#/members/${encodeURIComponent(found.github)}`;
    }
  },
});
shell.append(top, h("div", { class: "panes" }, typePane, listPane, docPane, preview.element));

let current = null; // the open document view
let route = { type: "posts", id: null };
let listQuery = "";
const prefs = JSON.parse(localStorage.getItem("crafting:prefs") ?? "{}");
const savePrefs = () => localStorage.setItem("crafting:prefs", JSON.stringify(prefs));
/** How a document is shown: the editor alone, the live page alone, or both side by side. */
const MODES = [
  { id: "editor", label: "编辑" },
  { id: "preview", label: "预览" },
  { id: "split", label: "对照" },
];
// The editor is WYSIWYG, so writing happens in "编辑"; preview and split are for checking the real page.
// (modeDefault: earlier versions defaulted to split; move saved choices from then to the new default once.)
if (prefs.modeDefault !== "editor") {
  prefs.mode = "editor";
  prefs.modeDefault = "editor";
}
prefs.mode = MODES.some((mode) => mode.id === prefs.mode) ? prefs.mode : "editor";

/* ---------------- Top bar ---------------- */

function renderTop() {
  const changes = store.changes.length;
  top.replaceChildren(
    h("a", { class: "brand", href: "#/posts" }, h("img", { src: "/assets/flowecho-logo-white.svg", alt: "", width: 18, height: 18 }), "Crafting"),
    h("button", { type: "button", class: "search-trigger", onclick: () => palette.open() }, icon("search", 14), h("span", {}, "搜索内容和操作"), h("kbd", {}, "⌘K")),
    h("span", { class: "spacer" }),
    store.git?.isRepo
      ? h(
          "button",
          {
            type: "button",
            class: "git-chip mono",
            "aria-haspopup": "dialog",
            title: `${store.git.remote ? `远端 ${store.git.remote.url}` : "还没有设置远端，发布只会在本地提交"}\n点击切换、新建或合并分支`,
            onclick: (event) => branchMenu(event.currentTarget, { before: beforeGitChange, after: afterGitChange }),
          },
          icon("git", 13),
          store.git.branch ?? `detached ${store.git.head?.shortHash ?? ""}`,
          store.git.ahead ? h("span", { class: "muted" }, `未推送 ${store.git.ahead}`) : null,
          icon("chevronDown", 12),
        )
      : h("span", { class: "git-chip warn" }, "不是 git 仓库"),
    h(
      "button",
      { type: "button", class: `btn ${changes ? "primary" : ""}`, disabled: !changes, onclick: () => (location.hash = "#/review"), title: changes ? "查看这次改了什么，然后发布" : "没有未发布的改动" },
      changes ? `审阅 ${changes} 处改动` : "没有改动",
    ),
    current && !["review", "assets"].includes(route.type)
      ? h(
          "div",
          { class: "mode-switch", role: "radiogroup", "aria-label": "显示方式（⌘1 / ⌘2 / ⌘3）" },
          MODES.map((mode, index) => h("button", { type: "button", role: "radio", "aria-checked": String(prefs.mode === mode.id), title: `⌘${index + 1}`, onclick: () => setMode(mode.id) }, mode.label)),
        )
      : null,
  );
}

/* Git operations (branch switch, merge, stash) rewrite files under the open views. */

/** Saves what's being edited before git touches the files. */
async function beforeGitChange() {
  current?.flush?.();
  await current?.leave?.();
}
/** Reloads everything on screen from the files git left behind (the open document may not exist any more). */
async function afterGitChange() {
  await Promise.all([refreshOverview(), refreshGit()]).catch(() => {});
  current?.destroy?.();
  current = null;
  await navigate();
  preview.reload();
}

function setMode(mode) {
  prefs.mode = mode;
  savePrefs();
  applyLayout();
  renderTop();
}

function applyLayout() {
  const hasDoc = Boolean(current);
  const wide = ["review", "assets"].includes(route.type);
  shell.dataset.layout = wide ? route.type : hasDoc ? `doc-${prefs.mode}` : "list";
  preview.element.hidden = !(hasDoc && !wide && prefs.mode !== "editor");
  docPane.hidden = hasDoc && !wide && prefs.mode === "preview";
}

/* ---------------- Type pane ---------------- */

function renderTypes() {
  const counts = { posts: store.overview?.posts?.length ?? 0, members: store.overview?.members?.length ?? 0, projects: store.overview?.projects?.length ?? 0, pages: store.overview?.pages?.length ?? 0, assets: "" };
  typePane.replaceChildren(
    h("p", { class: "pane-title" }, "内容"),
    ...TYPES.map((type) =>
      h(
        "a",
        { class: "type-row", href: `#/${type.id}`, "aria-current": route.type === type.id ? "true" : null },
        icon(type.icon, 16),
        h("span", { class: "type-label" }, type.label),
        h("span", { class: "type-count mono" }, counts[type.id]),
      ),
    ),
  );
}

/* ---------------- List pane ---------------- */

/** One preview shape for a document, reused in lists and search (Sanity's preview grammar). */
export function previewRow(type, item) {
  if (type === "posts") {
    const status = statusOf(item.file);
    return {
      key: item.id,
      href: `#/posts/${item.id}`,
      media: item.cover ? h("img", { src: item.cover, alt: "", loading: "lazy" }) : icon("post", 16),
      title: item.title || "（无标题）",
      subtitle: [item.date, item.draft ? "草稿" : null, item.visibility === "profile" ? "仅主页" : item.visibility === "unlisted" ? "仅链接" : null].filter(Boolean).join("　"),
      status,
      search: `${item.title} ${item.id} ${item.summary ?? ""} ${(item.tags ?? []).join(" ")}`,
    };
  }
  if (type === "members") {
    return {
      key: item.github,
      href: `#/members/${encodeURIComponent(item.github)}`,
      media: h("img", { src: `https://github.com/${item.github}.png?size=64`, alt: "", loading: "lazy", class: "round" }),
      title: item.name || item.username || item.github,
      subtitle: item.title || item.tagline || `@${item.github}`,
      status: statusOf("src/data/members.json") === "clean" ? "clean" : item.changed ? "modified" : "clean",
      search: `${item.name ?? ""} ${item.username ?? ""} ${item.github} ${item.title ?? ""} ${item.tagline ?? ""}`,
    };
  }
  if (type === "pages") {
    return {
      key: item.id,
      href: `#/pages/${item.id}`,
      media: icon("text", 16),
      title: item.title || item.id,
      subtitle: [`/${item.id}/`, item.draft ? "草稿" : null, item.footer ? "在页脚" : null].filter(Boolean).join("　"),
      status: statusOf(item.file),
      search: `${item.title} ${item.id} ${item.description ?? ""}`,
    };
  }
  return {
    key: item.name,
    href: `#/projects/${encodeURIComponent(item.name)}`,
    media: item.icon ? h("img", { src: `/assets/${item.icon}`, alt: "", loading: "lazy" }) : icon("project", 16),
    title: item.name,
    subtitle: item.featured ? `首页主推　${item.summary ?? ""}` : item.summary ?? "",
    status: "clean",
    search: `${item.name} ${item.summary ?? ""}`,
  };
}

function listItems(type) {
  const overview = store.overview;
  if (!overview) return [];
  if (type === "posts") return [...overview.posts].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (type === "members") return overview.members;
  if (type === "projects") return overview.projects;
  if (type === "pages") return [...(overview.pages ?? [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  return [];
}

function renderList() {
  if (["review", "assets"].includes(route.type)) return;
  const type = TYPES.find((item) => item.id === route.type);
  const rows = listItems(route.type)
    .map((item) => previewRow(route.type, item))
    .filter((row) => !listQuery || row.search.toLowerCase().includes(listQuery.toLowerCase()));
  const search = h("input", { class: "list-search", type: "search", placeholder: `搜索${type.label}`, value: listQuery });
  search.addEventListener("input", () => {
    listQuery = search.value;
    renderListRows(rowsBox, route.type);
  });
  const rowsBox = h("div", { class: "rows", role: "list" });
  listPane.replaceChildren(
    h(
      "div",
      { class: "pane-head" },
      h("p", { class: "pane-title" }, type.label),
      route.type === "posts" ? h("button", { type: "button", class: "icon-btn", title: "新建文章（⌘N）", "aria-label": "新建文章", onclick: () => newPost() }, icon("plus", 16)) : null,
      route.type === "pages" ? h("button", { type: "button", class: "icon-btn", title: "新建页面", "aria-label": "新建页面", onclick: () => newPost("pages") }, icon("plus", 16)) : null,
    ),
    h("div", { class: "list-search-wrap" }, icon("search", 14), search),
    rowsBox,
  );
  renderListRows(rowsBox, route.type, rows);
}

function renderListRows(box, type, rows) {
  rows ??= listItems(type)
    .map((item) => previewRow(type, item))
    .filter((row) => !listQuery || row.search.toLowerCase().includes(listQuery.toLowerCase()));
  box.replaceChildren(
    ...(rows.length
      ? rows.map((row) =>
          h(
            "a",
            { class: "row", href: row.href, role: "listitem", "aria-current": route.id === row.key ? "true" : null },
            route.id === row.key ? selectionFrame("row-frame") : null,
            h("span", { class: "row-media" }, row.media),
            h("span", { class: "row-text" }, h("span", { class: "row-title" }, row.title), row.subtitle ? h("span", { class: "row-sub" }, row.subtitle) : null),
            row.status !== "clean" ? h("span", { class: `status-dot ${row.status}`, title: STATUS_LABEL[row.status] ?? row.status }) : null,
          ),
        )
      : [h("div", { class: "empty-state" }, listQuery ? h("p", {}, "没有匹配的结果。") : type === "posts" ? [h("p", {}, "还没有文章。"), h("button", { type: "button", class: "btn", onclick: () => newPost() }, "写第一篇（⌘N）")] : h("p", {}, "这里还是空的。"))]),
  );
}

/* ---------------- New post ---------------- */

async function newPost(kind = "posts") {
  const isPage = kind === "pages";
  const authors = store.overview?.authors ?? [];
  const slugify = (text) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const title = h("input", { class: "input large", placeholder: "标题", required: true });
  const id = h("input", { class: "input mono", placeholder: "url-slug", pattern: "[a-z0-9][a-z0-9-]*", required: true });
  let idTouched = false;
  title.addEventListener("input", () => !idTouched && (id.value = slugify(title.value) || `post-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`));
  id.addEventListener("input", () => (idTouched = true));
  const author = h("select", { class: "input" }, authors.map((item) => h("option", { value: item.github }, item.name)));
  if (isPage) id.placeholder = "security";
  const ext = h("select", { class: "input" }, h("option", { value: "md" }, "Markdown"), h("option", { value: "mdx" }, "MDX（可以用组件）"));
  const error = h("p", { class: "field-error", hidden: true });
  const dialog = h(
    "dialog",
    { class: "dialog" },
    h(
      "form",
      {
        method: "dialog",
        onsubmit: async (event) => {
          event.preventDefault();
          try {
            const slug = id.value.trim();
            const post = isPage ? await api.post(`/docs/pages/${encodeURIComponent(slug)}`, { title: title.value.trim(), ext: ext.value }) : await api.post("/posts", { id: slug, title: title.value.trim(), author: author.value, ext: ext.value });
            dialog.close();
            await refreshOverview();
            location.hash = `#/${kind}/${post.id}`;
          } catch (problem) {
            error.textContent = Object.values(problem.fields ?? {})[0] ?? problem.message;
            error.hidden = false;
          }
        },
      },
      h("h2", {}, isPage ? "新页面" : "新文章"),
      h("div", { class: "field" }, h("label", { class: "field-label" }, "标题"), title),
      h("div", { class: "field" }, h("label", { class: "field-label" }, "网址"), h("p", { class: "field-desc" }, isPage ? "页面地址是 /网址/，例如 /security/。小写字母、数字和 -。" : "文章地址是 /blog/网址/。中文标题请自己起一个简短的英文网址。"), id),
      isPage ? h("div", { class: "field" }, h("label", { class: "field-label" }, "格式"), ext) : h("div", { class: "grid-2" }, h("div", { class: "field" }, h("label", { class: "field-label" }, "作者"), author), h("div", { class: "field" }, h("label", { class: "field-label" }, "格式"), ext)),
      error,
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn ghost", onclick: () => dialog.close() }, "取消"), h("button", { type: "submit", class: "btn primary" }, "创建")),
    ),
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  title.focus();
}

/* ---------------- Router ---------------- */

async function navigate() {
  const groups = ROUTE.exec({ hash: location.hash.slice(1) })?.hash.groups ?? {};
  const type = groups.type ?? "posts";
  const next = { type, id: groups.id ? decodeURIComponent(groups.id) : null };
  if (current && (next.type !== route.type || next.id !== route.id)) {
    const ok = await current.leave?.();
    if (ok === false) return;
    current.destroy?.();
    current = null;
  }
  route = next;
  renderTypes();
  renderTop();
  if (type === "review" || type === "assets") {
    listPane.hidden = true;
    typePane.hidden = false;
    docPane.hidden = false;
    current = type === "review" ? await reviewView() : await assetsView();
    docPane.replaceChildren(current.element);
  } else {
    listPane.hidden = false;
    renderList();
    if (!next.id) {
      docPane.replaceChildren(h("div", { class: "doc-empty" }, h("p", {}, { posts: "选一篇文章，或者按 ⌘N 新建。", members: "选一位成员。", projects: "选一个作品。作品的顺序就是首页上的顺序。", pages: "选一个页面。安全说明、版权许可这类长期不变的内容放在这里，网址是 /网址/。" }[type] ?? "")));
    } else if (!current) {
      docPane.replaceChildren(h("div", { class: "doc-empty" }, h("p", {}, "载入中…")));
      try {
        const make = { posts: postView, pages: pageView, members: memberView, projects: projectView }[type];
        current = await make(next.id, { preview });
        docPane.replaceChildren(current.element);
        current.mounted?.();
      } catch (problem) {
        docPane.replaceChildren(h("div", { class: "doc-empty" }, h("p", {}, `打不开：${problem.message}`)));
      }
    }
  }
  applyLayout();
  renderTop();
}

window.addEventListener("hashchange", navigate);
window.addEventListener("beforeunload", (event) => {
  if (current?.isSaving?.()) event.preventDefault();
});

/* ---------------- Keyboard + palette ---------------- */

const palette = commandPalette({
  actions: () => [
    { label: "新建文章", hint: "⌘N", run: () => newPost() },
    { label: "新建页面", run: () => newPost("pages") },
    { label: "审阅改动并发布", run: () => (location.hash = "#/review") },
    { label: "切换或新建分支", run: () => branchMenu(top.querySelector(".git-chip") ?? top, { before: beforeGitChange, after: afterGitChange }) },
    ...MODES.map((mode) => ({ label: `显示方式：${mode.label}`, run: () => setMode(mode.id) })),
    { label: "打开资料库", run: () => (location.hash = "#/assets") },
    { label: "打开站点", run: () => window.open("/", "_blank") },
  ],
  documents: () => [
    ...listItems("posts").map((item) => ({ ...previewRow("posts", item), kind: "文章" })),
    ...listItems("members").map((item) => ({ ...previewRow("members", item), kind: "成员" })),
    ...listItems("projects").map((item) => ({ ...previewRow("projects", item), kind: "作品" })),
    ...listItems("pages").map((item) => ({ ...previewRow("pages", item), kind: "页面" })),
  ],
});
document.addEventListener("keydown", (event) => {
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === "k" && !event.target.closest?.(".prose-editor")) {
    event.preventDefault();
    palette.open();
  }
  if (mod && event.key.toLowerCase() === "n") {
    event.preventDefault();
    newPost();
  }
  const modeIndex = ["1", "2", "3"].indexOf(event.key);
  if (mod && modeIndex >= 0 && current && !["review", "assets"].includes(route.type)) {
    event.preventDefault();
    setMode(["editor", "preview", "split"][modeIndex]);
  }
  if (mod && event.key.toLowerCase() === "s") {
    event.preventDefault();
    current?.flush?.();
    toast("改动会自动保存，不用手动保存。");
  }
});

/* ---------------- Boot ---------------- */

subscribe((event) => {
  if (event.type === "store") {
    renderTop();
    renderTypes();
    if (event.part === "overview" || event.part === "git") renderList();
  }
  current?.onEvent?.(event);
});

Promise.all([refreshOverview(), refreshGit()])
  .then(() => {
    connectEvents();
    renderTop();
    if (!location.hash) location.hash = "#/posts";
    else navigate();
  })
  .catch((problem) => {
    shell.replaceChildren(h("div", { class: "doc-empty" }, h("p", {}, `连不上 Crafting：${problem.message}`), h("p", { class: "muted" }, "Crafting 跟着开发服务器一起运行：在项目目录运行 just dev，然后打开 /_crafting/。")));
  });


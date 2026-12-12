// Review and publish, as a small git client: what changed (grouped, with diffs), checks next to it,
// one message, one "发布" (a commit; pushed only when there's a remote and you ask for it).
import { diffChars } from "diff";
import { h, icon, timeAgo, relativeTime, toast } from "../lib/dom.js";
import { api, store, refreshGit, refreshOverview } from "../lib/api.js";

const STATUS = {
  modified: { label: "修改", tone: "amber" },
  added: { label: "新增", tone: "green" },
  untracked: { label: "新增", tone: "green" },
  deleted: { label: "删除", tone: "red" },
  renamed: { label: "改名", tone: "amber" },
};
const KIND_LABEL = { post: "文章", page: "页面", space: "个人空间", members: "成员", projects: "作品", asset: "素材", other: "其他" };
const KIND_ORDER = ["post", "page", "space", "members", "projects", "asset", "other"];

const badge = (status) => h("span", { class: `badge ${STATUS[status]?.tone ?? ""}` }, STATUS[status]?.label ?? status);

/* ---------------- Diff rendering ---------------- */

/** Field-level changes first (what an editor thinks in), then the line diff of the body. */
function renderDiff(diff) {
  const parts = [];
  if (diff.fields?.length) {
    parts.push(
      h(
        "div",
        { class: "field-diffs" },
        diff.fields.map((change) =>
          h(
            "div",
            { class: "field-diff" },
            h("span", { class: "field-diff-path mono" }, change.path),
            change.before != null && change.before !== "" ? h("del", {}, formatValue(change.before)) : null,
            change.after != null && change.after !== "" ? h("ins", {}, formatValue(change.after)) : null,
          ),
        ),
      ),
    );
  }
  const lines = String(diff.unified ?? "").split("\n").filter((line) => !/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line));
  if (lines.some((line) => line.startsWith("@@"))) {
    parts.push(
      h(
        "pre",
        { class: "line-diff mono" },
        lines.map((line, index) => {
          const kind = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
          const text = kind === "hunk" ? "⋯" : line.slice(1);
          // A one-line change shows exactly which words changed.
          const pair = kind === "del" && lines[index + 1]?.startsWith("+") && !lines[index + 2]?.startsWith("+") ? lines[index + 1].slice(1) : kind === "add" && lines[index - 1]?.startsWith("-") && !lines[index - 2]?.startsWith("-") ? lines[index - 1].slice(1) : null;
          return h("span", { class: `diff-line ${kind}` }, pair != null ? markChanged(text, pair, kind) : text || " ");
        }),
      ),
    );
  }
  return parts.length ? parts : [h("p", { class: "muted" }, "内容没有变化（可能只是格式或权限）。")];
}
/**
 * Marks what changed inside one line (jsdiff, by character: CJK text has no word boundaries).
 * On a removed line the removed parts are marked; on an added line, the added parts.
 */
function markChanged(text, other, side) {
  const parts = side === "add" ? diffChars(other, text) : diffChars(text, other);
  const keep = side === "add" ? "added" : "removed";
  return parts.filter((part) => !(side === "add" ? part.removed : part.added)).map((part) => (part[keep] ? h("mark", {}, part.value) : part.value));
}
const formatValue = (value) => (typeof value === "string" ? value : JSON.stringify(value));

export async function diffPanel(file) {
  const diff = await api.get(`/diff?file=${encodeURIComponent(file)}`);
  return h("div", { class: "drawer-body" }, renderDiff(diff));
}

export async function historyPanel(file) {
  const entries = await api.get(`/history?file=${encodeURIComponent(file)}`);
  const list = Array.isArray(entries) ? entries : entries.history ?? [];
  if (!list.length) return h("div", { class: "drawer-body" }, h("p", { class: "muted" }, "还没有发布过，没有历史版本。"));
  return h(
    "ol",
    { class: "history" },
    list.map((entry, index) =>
      h(
        "li",
        { class: "history-row" },
        h("span", { class: `badge ${index === 0 ? "green" : ""}` }, index === 0 ? "当前发布" : "发布"),
        h("span", { class: "history-text" }, h("span", { class: "history-subject" }, entry.subject), h("span", { class: "muted" }, entry.author, " · ", timeAgo(entry.date))),
        index > 0
          ? h(
              "button",
              {
                type: "button",
                class: "btn ghost small",
                onclick: async () => {
                  await api.post("/revert", { file, rev: entry.hash });
                  toast("已经把这个版本的内容放回文件里，检查后再发布。");
                  setTimeout(() => location.reload(), 600);
                },
              },
              "恢复到这个版本",
            )
          : null,
      ),
    ),
  );
}

/* ---------------- Checks ---------------- */

/** Every checkable document (post, page, personal space) among `files`, as { post: {id, title, file, href}, result }. */
async function checksFor(files) {
  const overview = store.overview ?? {};
  const documents = [
    ...(overview.posts ?? []).map((post) => ({ collection: "posts", id: post.id, title: post.title, file: post.file, href: `#/posts/${post.id}` })),
    ...(overview.pages ?? []).map((page) => ({ collection: "pages", id: page.id, title: page.title, file: page.file, href: `#/pages/${page.id}` })),
    ...(overview.members ?? []).filter((member) => member.space?.exists).map((member) => ({ collection: "spaces", id: member.github.toLowerCase(), title: `${member.name || member.username || member.github} 的个人空间`, file: member.space.file, href: `#/members/${encodeURIComponent(member.github)}` })),
  ].filter((doc) => files.includes(doc.file));
  return Promise.all(
    documents.map(async (doc) => ({
      post: doc,
      result: await api.post(`/docs/${doc.collection}/${encodeURIComponent(doc.id)}/check`).catch((problem) => ({ ok: false, items: [{ level: "error", message: problem.message }] })),
    })),
  );
}

function renderChecks(results) {
  const errors = results.flatMap(({ post, result }) => (result.items ?? []).filter((item) => item.level === "error").map((item) => ({ post, item })));
  const warnings = results.flatMap(({ post, result }) => (result.items ?? []).filter((item) => item.level === "warn").map((item) => ({ post, item })));
  if (!errors.length && !warnings.length) return h("p", { class: "check-ok" }, icon("check", 14), results.length ? "检查都通过了" : "这些改动不需要检查");
  // The same finding in several places reads as one line with a count.
  const grouped = new Map();
  for (const entry of [...errors, ...warnings]) {
    const key = `${entry.post.id}\u0000${entry.item.level}\u0000${entry.item.message}`;
    grouped.set(key, { ...entry, count: (grouped.get(key)?.count ?? 0) + 1 });
  }
  return h(
    "ul",
    { class: "check-list" },
    [...grouped.values()].map(({ post, item, count }) =>
      h(
        "li",
        { class: `check-item ${item.level}` },
        h("span", { class: `status-dot ${item.level === "error" ? "deleted" : "modified"}`, title: item.level === "error" ? "必须修正" : "建议" }),
        h("span", {}, h("a", { href: post.href }, `《${post.title}》`), " ", item.message, count > 1 ? h("span", { class: "muted" }, `（${count} 处）`) : null),
      ),
    ),
  );
}

/* ---------------- Publish dialog (one document) ---------------- */

export function publishDialog({ files, title, isNew }) {
  return new Promise((resolve) => {
    const message = h("input", { class: "input", value: `${isNew ? "发布" : "更新"}《${title}》` });
    const checks = h("div", { class: "publish-checks" }, h("p", { class: "muted" }, "检查中…"));
    const push = store.git?.remote ? h("label", { class: "inline-check" }, h("input", { type: "checkbox", checked: true }), `同时推送到 ${store.git.remote.name}`) : null;
    const submit = h("button", { type: "submit", class: "btn primary", disabled: true }, "发布");
    const error = h("p", { class: "field-error", hidden: true });
    const dialog = h(
      "dialog",
      { class: "dialog wide" },
      h(
        "form",
        {
          method: "dialog",
          onsubmit: async (event) => {
            event.preventDefault();
            submit.disabled = true;
            submit.textContent = "发布中…";
            try {
              const result = await api.post("/publish", { files, message: message.value.trim() || `更新《${title}》`, push: Boolean(push?.querySelector("input").checked) });
              dialog.close();
              toast(result.pushError ? `已提交 ${result.commit?.slice?.(0, 7) ?? ""}，但推送失败：${result.pushError}` : result.pushed ? "已发布并推送。" : "已发布（本地提交）。", { tone: result.pushError ? "error" : "" });
              resolve(result);
            } catch (problem) {
              submit.disabled = false;
              submit.textContent = "发布";
              error.textContent = problem.message;
              error.hidden = false;
            }
          },
        },
        h("h2", {}, `发布《${title}》`),
        h("p", { class: "muted" }, "会生成一次提交，只包含这篇文章和它的图片。", store.git?.remote ? "" : "还没有设置远端，提交只在本地。"),
        checks,
        h("div", { class: "field" }, h("label", { class: "field-label" }, "这次改了什么"), message),
        push,
        error,
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn ghost", onclick: () => (dialog.close(), resolve(null)) }, "取消"), submit),
      ),
    );
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    checksFor(files).then((results) => {
      checks.replaceChildren(renderChecks(results));
      const blocked = results.some(({ result }) => (result.items ?? []).some((item) => item.level === "error"));
      submit.disabled = blocked;
      submit.title = blocked ? "有必须修正的问题" : "";
    });
  });
}

/* ---------------- Review (all changes) ---------------- */

const STASH_LABEL = (file) => {
  const kind = /^src\/content\/blog\//.test(file) ? "文章" : /^src\/content\/pages\//.test(file) ? "页面" : /^src\/content\/spaces\//.test(file) ? "个人空间" : /^public\/assets\//.test(file) ? "素材" : "数据";
  return `${kind} ${file.split("/").pop()}`;
};

/** Where a content file is used, as a title people recognise (falls back to the file name). */
function documentTitle(file) {
  const overview = store.overview ?? {};
  const doc =
    (overview.posts ?? []).find((post) => post.file === file) ??
    (overview.pages ?? []).find((page) => page.file === file) ??
    (overview.members ?? []).find((member) => member.space?.file === file);
  if (!doc) return file.split("/").pop();
  return doc.space ? `${doc.name || doc.username || doc.github} 的个人空间` : `《${doc.title ?? doc.id}》`;
}

/** A button that needs a second click (destructive actions), with its own armed label. */
function armedButton({ label, armedLabel, className = "btn ghost small danger", iconName = null, onConfirm }) {
  let armed = false;
  let timer = null;
  const text = h("span", {}, label);
  const button = h("button", { type: "button", class: className }, iconName ? icon(iconName, 13) : null, text);
  button.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      text.textContent = armedLabel;
      button.classList.add("armed");
      timer = setTimeout(() => ((armed = false), (text.textContent = label), button.classList.remove("armed")), 4000);
      return;
    }
    clearTimeout(timer);
    onConfirm();
  });
  return button;
}

export async function reviewView() {
  await refreshGit();
  const element = h("div", { class: "review" });
  // Files seen so far: new changes arrive selected, files someone unticked stay unticked.
  const known = new Set(store.changes.map((change) => change.file));
  const selected = new Set(known);
  // A rename is one entry on the new path; publishing it must also include the old path.
  const withOldPaths = (files) => files.flatMap((file) => [file, store.changes.find((change) => change.file === file)?.from].filter(Boolean));
  const selectedFiles = () => store.changes.filter((change) => selected.has(change.file)).map((change) => change.file);
  const open = new Set();
  const diffs = new Map();
  let checkResults = [];
  let messageDraft = null;
  let stashes = [];
  let prefetch = null;
  const prefetchBox = h("section", { class: "review-group prefetch" });
  const stashBox = h("section", { class: "review-group stashes" });

  const afterFilesChanged = async () => {
    await Promise.all([refreshGit(), refreshOverview(), loadStashes(), loadPrefetch()]);
    checkResults = await checksFor(store.changes.map((change) => change.file));
    render();
  };
  const discard = async (files) => {
    try {
      const result = await api.post("/discard", { files: withOldPaths(files) });
      files.forEach((file) => selected.delete(file));
      toast(`已放弃 ${files.length} 个文件的改动${result.trashed?.length ? "，原来的内容在 .crafting/trash/ 里" : ""}。`);
    } catch (problem) {
      toast(problem.message, { tone: "error" });
    }
    await afterFilesChanged();
  };
  const stash = async (files) => {
    const message = window.prompt("给这份暂存起个名字（之后在下面的“暂存”里恢复）", files.length === 1 ? `暂存${documentTitle(files[0])}` : `暂存 ${files.length} 个文件`);
    if (message === null) return;
    try {
      await api.post("/git/stashes", { files: withOldPaths(files), message });
      files.forEach((file) => selected.delete(file));
      toast("已收进暂存，文件回到了已发布的样子。");
    } catch (problem) {
      toast(problem.message, { tone: "error" });
    }
    await afterFilesChanged();
  };

  /* ----- Stashes ----- */

  async function loadStashes() {
    stashes = (await api.get("/git/stashes").catch(() => ({ stashes: [] }))).stashes ?? [];
    renderStashes();
  }
  function renderStashes() {
    stashBox.hidden = !stashes.length;
    stashBox.replaceChildren(
      h("h2", { class: "group-title" }, "暂存", h("span", { class: "mono muted" }, stashes.length)),
      ...stashes.map((entry) =>
        h(
          "div",
          { class: "stash-row" },
          h(
            "div",
            { class: "stash-text" },
            h("strong", {}, entry.message),
            h("span", { class: "muted" }, [entry.branch ? `在 ${entry.branch} 上` : null, relativeTime(entry.date), `${entry.files.length} 个文件`].filter(Boolean).join("，")),
            h("span", { class: "stash-files muted" }, entry.files.map(STASH_LABEL).join("、")),
          ),
          h(
            "div",
            { class: "btn-row" },
            h(
              "button",
              {
                type: "button",
                class: "btn small",
                onclick: async () => {
                  try {
                    await api.post("/git/stashes/restore", { hash: entry.hash });
                    toast("已恢复，改动回到了文件里。");
                  } catch (problem) {
                    toast(problem.message, { tone: "error" });
                  }
                  await afterFilesChanged();
                },
              },
              icon("undo", 13),
              "恢复",
            ),
            armedButton({
              label: "删除",
              armedLabel: "再点一次删除",
              iconName: "trash",
              onConfirm: async () => {
                try {
                  await api.post("/git/stashes/drop", { hash: entry.hash });
                  toast(`已删除暂存。万一还要：git stash apply ${entry.hash.slice(0, 10)}`);
                } catch (problem) {
                  toast(problem.message, { tone: "error" });
                }
                await loadStashes();
              },
            }),
          ),
        ),
      ),
    );
  }

  /* ----- Prefetched external content ----- */

  async function loadPrefetch() {
    prefetch = await api.get("/prefetch").catch(() => null);
    renderPrefetch();
  }
  const taskOf = (name) => ({ ...(prefetch?.previews.tasks ?? []).concat(prefetch?.github.tasks ?? []).find((task) => task.name === name), ...(store.tasks.get(name) ?? {}) });
  const runTask = async (name) => {
    try {
      await api.post(`/tasks/${name}/run`);
    } catch (problem) {
      toast(problem.message, { tone: "error" });
    }
    renderPrefetch();
  };
  const taskButton = (name, label, { primary = false } = {}) => {
    const task = taskOf(name);
    const running = task.state === "running";
    return h("button", { type: "button", class: `btn small ${primary ? "primary" : "ghost"}`, disabled: running, onclick: () => runTask(name) }, running ? h("span", { class: "spinner", "aria-hidden": "true" }) : icon("down", 13), running ? "抓取中…" : label);
  };
  const taskStatus = (...names) => {
    const tasks = names.map(taskOf).filter((task) => task.state && task.state !== "idle");
    const latest = tasks.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
    if (!latest) return null;
    const tail = (latest.log ?? []).filter((line) => line.trim()).slice(-3);
    if (latest.state === "running") return h("pre", { class: "task-log mono" }, tail.join("\n") || "开始抓取…");
    if (latest.state === "failed") return h("div", { class: "task-result bad" }, h("strong", {}, "上次抓取失败"), tail.length ? h("pre", { class: "task-log mono" }, tail.join("\n")) : null);
    return h("p", { class: "task-result muted" }, icon("check", 13), timeAgo(latest.endedAt), "抓取完成", tail.length ? `：${tail[tail.length - 1]}` : "");
  };
  function renderPrefetch() {
    if (!prefetch) return prefetchBox.replaceChildren();
    const { previews, github } = prefetch;
    const inChanges = previews.missing.filter((link) => link.changed);
    const elsewhere = previews.missing.filter((link) => !link.changed);
    const linkRow = (link) =>
      h(
        "li",
        {},
        h("a", { class: "mono", href: link.url, target: "_blank", rel: "noreferrer" }, link.url),
        h("span", { class: "muted" }, link.documents.map((doc) => documentTitle(doc.file)).join("、")),
      );
    const githubAge = github.fetchedAt ? Date.now() - Date.parse(github.fetchedAt) : Infinity;
    const githubGaps = [...github.missingMembers.map((login) => `成员 @${login}`), ...github.missingProjects.map((repo) => `作品 ${repo}`)];
    prefetchBox.replaceChildren(
      h("h2", { class: "group-title" }, "外部内容", h("span", { class: "muted" }, "链接卡片和 GitHub 数据是提前抓到 src/data 里的，构建时不联网。发布前在这里抓一次，结果会作为改动一起发布。")),
      h(
        "div",
        { class: "prefetch-card" },
        h(
          "div",
          { class: "prefetch-head" },
          h("strong", {}, "链接预览"),
          h("span", { class: `badge ${previews.missing.length ? "amber" : "green"}` }, previews.missing.length ? `${previews.missing.length} 个没抓` : "都抓好了"),
          h("span", { class: "muted" }, `全站 ${previews.total} 个外部链接，已抓 ${previews.cached} 个${previews.stale ? `，${previews.stale} 个超过 ${previews.staleDays} 天没更新` : ""}${previews.unused ? `，${previews.unused} 个已经没人用（下次抓取时清掉）` : ""}`),
        ),
        inChanges.length ? h("div", {}, h("p", { class: "prefetch-note" }, "这次改动里的新链接："), h("ul", { class: "prefetch-links" }, inChanges.map(linkRow))) : null,
        elsewhere.length ? h("details", { class: "prefetch-more" }, h("summary", {}, `其他内容里还有 ${elsewhere.length} 个`), h("ul", { class: "prefetch-links" }, elsewhere.map(linkRow))) : null,
        taskStatus("previews", "previewsAll"),
        h("div", { class: "btn-row" }, taskButton("previews", previews.missing.length ? `抓取 ${previews.missing.length} 个新链接` : "抓取新链接", { primary: inChanges.length > 0 }), taskButton("previewsAll", "全部重新抓取")),
      ),
      h(
        "div",
        { class: "prefetch-card" },
        h(
          "div",
          { class: "prefetch-head" },
          h("strong", {}, "GitHub 数据"),
          h("span", { class: `badge ${githubGaps.length ? "amber" : githubAge > 7 * 86400000 ? "" : "green"}` }, githubGaps.length ? `缺 ${githubGaps.length} 项` : github.fetchedAt ? "齐了" : "还没抓过"),
          h("span", { class: "muted" }, github.fetchedAt ? ["上次抓取于", timeAgo(github.fetchedAt), "：成员头像和贡献、作品的 star 和版本"] : "成员头像和贡献、作品的 star 和版本"),
        ),
        githubGaps.length ? h("p", { class: "prefetch-note" }, `还没有数据：${githubGaps.join("、")}。页面上这些地方会是空的。`) : null,
        taskStatus("github"),
        h("div", { class: "btn-row" }, taskButton("github", "刷新 GitHub 数据", { primary: githubGaps.length > 0 })),
      ),
    );
  }

  /* ----- Page ----- */

  const render = () => {
    const changes = store.changes;
    const groups = KIND_ORDER.map((kind) => [kind, changes.filter((change) => (change.kind ?? "other") === kind)]).filter(([, list]) => list.length);
    const count = changes.filter((change) => selected.has(change.file)).length;
    const blocked = checkResults.some(({ post, result }) => selected.has(post.file) && (result.items ?? []).some((item) => item.level === "error"));
    const message = h("textarea", { class: "input area", rows: 2, placeholder: "这次改了什么（会成为提交说明）" });
    message.value = messageDraft ?? defaultMessage(changes.filter((change) => selected.has(change.file)));
    message.addEventListener("input", () => (messageDraft = message.value));
    const push = store.git?.remote ? h("label", { class: "inline-check" }, h("input", { type: "checkbox", checked: true }), `同时推送到 ${store.git.remote.name}`) : null;
    const all = h("input", { type: "checkbox", checked: count === changes.length && count > 0, "aria-label": "全选" });
    all.indeterminate = count > 0 && count < changes.length;
    all.addEventListener("change", () => (all.checked ? changes.forEach((change) => selected.add(change.file)) : selected.clear(), render()));
    element.replaceChildren(
      h(
        "div",
        { class: "review-column" },
        h(
          "header",
          { class: "review-head" },
          h("h1", {}, "审阅改动"),
          h("p", { class: "muted" }, changes.length ? `${store.git?.branch ? `分支 ${store.git.branch}，` : ""}和已发布的版本（${store.git?.head?.hash?.slice(0, 7) ?? "HEAD"}，${store.git?.head?.subject ?? ""}）相比` : "所有内容都和已发布的版本一致。"),
        ),
        changes.length
          ? h(
              "div",
              { class: "bulk-bar" },
              h("label", { class: "inline-check" }, all, count ? `选中 ${count} 个` : "全选"),
              h("span", { class: "spacer" }),
              h("button", { type: "button", class: "btn ghost small", disabled: !count, onclick: () => stash(selectedFiles()), title: "收起来，文件回到已发布的样子，之后可以恢复" }, icon("history", 13), "暂存选中"),
              count ? armedButton({ label: "放弃选中", armedLabel: `再点一次放弃 ${count} 个文件的改动`, iconName: "undo", onConfirm: () => discard(selectedFiles()) }) : h("button", { type: "button", class: "btn ghost small", disabled: true }, icon("undo", 13), "放弃选中"),
            )
          : null,
        changes.length
          ? groups.map(([kind, list]) =>
              h(
                "section",
                { class: "review-group" },
                h("h2", { class: "group-title" }, KIND_LABEL[kind], h("span", { class: "mono muted" }, list.length)),
                list.map((change) => {
                  const isOpen = open.has(change.file);
                  const checkbox = h("input", { type: "checkbox", checked: selected.has(change.file), "aria-label": `发布 ${change.title ?? change.file}` });
                  checkbox.addEventListener("change", () => (checkbox.checked ? selected.add(change.file) : selected.delete(change.file), render()));
                  return h(
                    "div",
                    { class: `change ${isOpen ? "open" : ""}` },
                    h(
                      "div",
                      { class: "change-row" },
                      checkbox,
                      badge(change.status),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "change-title",
                          onclick: async () => {
                            if (isOpen) open.delete(change.file);
                            else {
                              open.add(change.file);
                              if (!diffs.has(change.file)) diffs.set(change.file, await api.get(`/diff?file=${encodeURIComponent(change.file)}`).catch((problem) => ({ unified: "", error: problem.message })));
                            }
                            render();
                          },
                        },
                        h("span", {}, change.title ?? change.file),
                        h("span", { class: "mono muted" }, change.file),
                        icon(isOpen ? "chevronDown" : "chevron", 14),
                      ),
                      change.id && change.status !== "deleted" && ["post", "page", "space"].includes(change.kind)
                        ? h("a", { class: "icon-btn", href: change.kind === "post" ? `#/posts/${change.id}` : change.kind === "page" ? `#/pages/${change.id}` : `#/members/${encodeURIComponent((store.overview?.members ?? []).find((member) => member.github.toLowerCase() === change.id)?.github ?? change.id)}`, title: "打开", "aria-label": "打开" }, icon("external", 14))
                        : null,
                      armedButton({ label: "", armedLabel: "放弃？", className: "icon-btn discard-btn", iconName: "undo", onConfirm: () => discard([change.file]) }),
                    ),
                    isOpen ? h("div", { class: "change-diff" }, renderDiff(diffs.get(change.file) ?? {})) : null,
                  );
                }),
              ),
            )
          : h("div", { class: "empty-state" }, h("p", {}, "没有需要发布的改动。")),
        prefetchBox,
        changes.length
          ? h(
              "section",
              { class: "review-publish" },
              h("h2", { class: "group-title" }, "检查"),
              checkResults.length || !changes.some((change) => change.kind === "post") ? renderChecks(checkResults.filter(({ post }) => selected.has(post.file))) : h("p", { class: "muted" }, "检查中…"),
              h("div", { class: "field" }, h("label", { class: "field-label" }, "提交说明"), message),
              push,
              h(
                "div",
                { class: "publish-row" },
                h("span", { class: "muted" }, store.git?.remote ? "" : "还没有设置远端：发布会在本地提交，之后可以自己推送。"),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn primary large",
                    disabled: !count || blocked,
                    onclick: async (event) => {
                      event.currentTarget.disabled = true;
                      try {
                        const result = await api.post("/publish", { files: withOldPaths(selectedFiles()), message: message.value.trim() || defaultMessage(changes), push: Boolean(push?.querySelector("input").checked) });
                        toast(result.pushError ? `已提交，但推送失败：${result.pushError}` : result.pushed ? `已发布并推送（${count} 个文件）` : `已发布（${count} 个文件，本地提交）`, { tone: result.pushError ? "error" : "" });
                        messageDraft = null;
                        await Promise.all([refreshGit(), refreshOverview(), loadPrefetch()]);
                        render();
                      } catch (problem) {
                        toast(problem.message, { tone: "error" });
                        render();
                      }
                    },
                  },
                  icon("publish", 15),
                  blocked ? "有问题要先修正" : `发布 ${count} 个文件`,
                ),
              ),
            )
          : null,
        stashBox,
      ),
    );
  };

  render();
  await Promise.all([loadStashes(), loadPrefetch()]);
  checkResults = await checksFor(store.changes.map((change) => change.file));
  render();

  return {
    element,
    onEvent(event) {
      if (event.type === "store" && event.part === "git") {
        for (const change of store.changes) if (!known.has(change.file)) (known.add(change.file), selected.add(change.file));
        render();
      }
      if (event.type === "task" && ["previews", "previewsAll", "github"].includes(event.task?.name)) {
        renderPrefetch();
        // Finished: the data files changed; show what's still missing and the new change rows.
        if (event.task.state !== "running" && !event.line) loadPrefetch();
      }
      if (event.type === "changed" && ["post", "page", "space"].includes(event.kind)) loadPrefetch();
    },
  };
}

function defaultMessage(changes) {
  const posts = changes.filter((change) => change.kind === "post");
  const parts = [];
  if (posts.length === 1) parts.push(`${posts[0].status === "added" || posts[0].status === "untracked" ? "发布" : "更新"}《${posts[0].title ?? posts[0].id}》`);
  else if (posts.length) parts.push(`更新 ${posts.length} 篇文章`);
  if (changes.some((change) => change.kind === "members")) parts.push("更新成员资料");
  if (changes.some((change) => change.kind === "projects")) parts.push("更新作品");
  return parts.join("，") || "更新内容";
}

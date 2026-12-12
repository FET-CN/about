// A document (a post or a static page): a large title, the summary under it, settings folded into one row,
// then the body as Notion-style blocks. Each kind declares its own fields in KINDS below.
// body as Notion-style blocks. Every edit autosaves to the file; "发布" commits it (see review.js).
import { h, icon, timeAgo, toast, debounce } from "../lib/dom.js";
import { api, store, statusOf, refreshOverview, refreshGit } from "../lib/api.js";
import { field, textInput, dateInput, choiceCards, toggle, tagsInput, memberPicker, assetPicker } from "../lib/fields.js";
import { createEditor } from "../editor/editor.js";
import { linkEditorToPreview } from "../editor/source-map.js";
import { parseBody, serializeBody } from "../../shared/markdown.mjs";
import { publishDialog, historyPanel, diffPanel } from "./review.js";

const SAVE_DELAY_MS = 600;
const VISIBILITY = [
  { value: "public", label: "公开", description: "博客列表、首页和作者主页都会出现" },
  { value: "profile", label: "仅主页", description: "只出现在作者的个人主页" },
  { value: "unlisted", label: "仅链接", description: "哪里都不列出，拿到链接才能看到" },
];
/** What differs between kinds of document: API collection, site URL, summary field, uploads, labels. */
const KINDS = {
  posts: { collection: "posts", noun: "文章", path: (id) => `/blog/${id}/`, summary: "summary", summaryHint: "一两句摘要：出现在博客列表、首页和分享卡片里", upload: "post", uploadDir: "blog", settingsTitle: "文章设置", labels: { title: "标题", summary: "摘要", cover: "封面", tags: "标签", author: "作者", date: "日期" } },
  pages: { collection: "pages", noun: "页面", path: (id) => `/${id}/`, summary: "description", summaryHint: "一句话说明这一页是什么：显示在标题下，也是搜索结果里的描述", upload: "page", uploadDir: "pages", settingsTitle: "页面设置", labels: { title: "标题", description: "说明" } },
};
const STATUS_TEXT = { clean: "已发布", modified: "已修改", added: "还没发布", untracked: "还没发布", deleted: "已删除" };

/** Grows a textarea to its content (where CSS field-sizing isn't supported). */
const autosize = (area) => {
  if (CSS.supports("field-sizing", "content")) return;
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
};

export const postView = (id, options) => documentView("posts", id, options);
export const pageView = (id, options) => documentView("pages", id, options);

async function documentView(kindName, id, { preview }) {
  const kind = KINDS[kindName];
  const endpoint = (suffix = "") => `/docs/${kind.collection}/${encodeURIComponent(id)}${suffix}`;
  let post = await api.get(endpoint());
  const mdx = post.ext === "mdx";
  const file = () => post.file;
  const published = post.published?.frontmatter;
  const isNew = !post.published;
  let frontmatter = structuredClone(post.frontmatter);
  let baseHash = post.hash;
  let dirty = false;
  let saving = null;
  let lastSavedAt = post.updatedAt;
  let lastError = null;
  const fields = {};

  /* ---------------- Saving ---------------- */

  const save = async () => {
    if (saving) {
      await saving;
      if (!dirty) return;
    }
    if (!dirty) return;
    dirty = false;
    renderFooter();
    const body = serializeBody(editor.getJSON(), { mdx });
    saving = api
      .put(endpoint(), { frontmatter, body, baseHash })
      .then((saved) => {
        post = { ...post, ...saved };
        baseHash = saved.hash;
        lastSavedAt = new Date().toISOString();
        lastError = null;
        Object.values(fields).forEach((item) => item.setError(null));
      })
      .catch((problem) => {
        dirty = true;
        if (problem.code === "conflict") return showConflict(problem.body?.current);
        lastError = problem.message;
        for (const [name, message] of Object.entries(problem.fields ?? {})) fields[name]?.setError(message);
      })
      .finally(() => {
        saving = null;
        renderFooter();
        refreshGit().catch(() => {});
      });
    await saving;
  };
  const scheduleSave = debounce(save, SAVE_DELAY_MS);
  const changed = () => {
    dirty = true;
    renderFooter();
    scheduleSave();
  };
  const setField = (name, value) => {
    if (value === "" || value == null || (Array.isArray(value) && !value.length)) delete frontmatter[name];
    else frontmatter[name] = value;
    fields[name]?.markChanged(frontmatter[name]);
    changed();
  };

  /* ---------------- Conflict ---------------- */

  const banner = h("div", { class: "banner", hidden: true });
  const showConflict = (current) => {
    banner.hidden = false;
    banner.replaceChildren(
      icon("alert", 15),
      h("p", {}, "这篇文章在别处被改过了（编辑器或另一个窗口），你这里的改动还没保存。"),
      h("button", { type: "button", class: "btn", onclick: () => location.reload() }, "载入磁盘上的版本"),
      h("button", { type: "button", class: "btn primary", onclick: () => ((baseHash = current?.hash ?? baseHash), (banner.hidden = true), (dirty = true), save()) }, "保留我的版本"),
    );
  };

  /* ---------------- Header: title + summary ---------------- */

  const title = h("textarea", { class: "doc-title", rows: 1, placeholder: "标题", value: frontmatter.title ?? "", spellcheck: false });
  title.addEventListener("input", () => (autosize(title), setField("title", title.value.replace(/\n/g, " "))));
  title.addEventListener("keydown", (event) => event.key === "Enter" && (event.preventDefault(), editor.commands.focus("start")));
  fields.title = field({ label: "标题", input: title, published: isNew ? undefined : published?.title, value: frontmatter.title });
  fields.title.element.classList.add("bare");

  const summaryKey = kind.summary;
  const summary = h("textarea", { class: "doc-summary", rows: 1, placeholder: kind.summaryHint, value: frontmatter[summaryKey] ?? "" });
  summary.addEventListener("input", () => (autosize(summary), setField(summaryKey, summary.value)));
  fields[summaryKey] = field({ label: kind.labels[summaryKey], input: summary, published: isNew ? undefined : published?.[summaryKey], value: frontmatter[summaryKey] });
  fields[summaryKey].element.classList.add("bare");

  /** Uploads go next to the document: public/assets/<blog|pages>/<id>/. */
  async function uploadImage(picked) {
    try {
      const result = await api.post(`/upload?${kind.upload}=${encodeURIComponent(id)}`, picked, { "x-filename": encodeURIComponent(picked.name) });
      return result.path;
    } catch (problem) {
      toast(`上传失败：${problem.message}`, { tone: "error" });
      return null;
    }
  }

  /* ---------------- Settings ---------------- */

  const authors = store.overview?.authors ?? [];
  const allTags = [...new Set((store.overview?.posts ?? []).flatMap((item) => item.tags ?? []))];
  const settings = h("div", { class: "settings-grid" });
  const addField = (name, options) => {
    fields[name] = field({ ...options, published: isNew ? undefined : published?.[name], value: frontmatter[name] });
    settings.append(fields[name].element);
  };
  if (kindName === "posts") {
    addField("author", { label: "作者", description: "文章会出现在这位成员的主页上", input: memberPicker({ value: frontmatter.author, members: authors, onChange: (value) => setField("author", value) }) });
    addField("date", { label: "日期", description: "列表按这个日期排序", input: dateInput({ value: frontmatter.date, onInput: (value) => setField("date", value) }) });
    addField("visibility", {
      label: "谁能看到",
      wide: true,
      input: choiceCards({ value: frontmatter.visibility ?? "public", options: VISIBILITY, onChange: (value) => setField("visibility", value === "public" ? null : value) }),
    });
    addField("tags", { label: "标签", description: "博客页可以按标签筛选", wide: true, input: tagsInput({ value: frontmatter.tags ?? [], suggestions: allTags, onChange: (value) => setField("tags", value) }) });
    addField("cover", { label: "封面", description: "列表悬停预览和分享卡片用；可以拖一张图进来", wide: true, input: assetPicker({ value: frontmatter.cover, upload: uploadImage, onChange: (value) => setField("cover", value) }) });
    addField("source", { label: "首发地址", description: "如果文章最早发在别处（比如 GitHub Release），填在这里", wide: true, input: textInput({ value: frontmatter.source, mono: true, placeholder: "https://…", onInput: (value) => setField("source", value.trim()) }) });
    addField("draft", {
      label: "草稿",
      description: "草稿只在本地开发时能看到，正式构建不包含",
      wide: true,
      input: toggle({ checked: Boolean(frontmatter.draft), label: "这还是草稿", onChange: (value) => setField("draft", value || null) }),
    });
  } else {
    addField("updated", { label: "最后更新", description: "内容有实质变化时改这个日期，会显示在标题下", input: dateInput({ value: frontmatter.updated, onInput: (value) => setField("updated", value) }) });
    addField("order", { label: "页脚顺序", description: "数字小的排在前面", input: textInput({ value: frontmatter.order ?? "", mono: true, placeholder: "1", onInput: (value) => setField("order", value.trim() === "" ? null : Number(value)) }) });
    addField("footer", { label: "放进页脚", wide: true, description: "勾上后，所有页面底部都会有这一页的链接", input: toggle({ checked: Boolean(frontmatter.footer), label: "在页脚链接这一页", onChange: (value) => setField("footer", value || null) }) });
    addField("draft", {
      label: "草稿",
      description: "草稿只在本地开发时能看到，正式构建不包含",
      wide: true,
      input: toggle({ checked: Boolean(frontmatter.draft), label: "这还是草稿", onChange: (value) => setField("draft", value || null) }),
    });
  }

  const settingsSummary = h("span", { class: "settings-summary" });
  const paintSettingsSummary = () => {
    const author = authors.find((item) => item.github.toLowerCase() === String(frontmatter.author ?? "").toLowerCase());
    settingsSummary.replaceChildren(
      author ? h("span", { class: "meta-chip" }, h("img", { class: "avatar tiny", src: `https://github.com/${author.github}.png?size=40`, alt: "" }), author.name) : null,
      frontmatter.date ? h("span", { class: "meta-chip mono" }, String(frontmatter.date).slice(0, 10)) : null,
      kindName === "posts" ? h("span", { class: "meta-chip" }, VISIBILITY.find((item) => item.value === (frontmatter.visibility ?? "public"))?.label) : null,
      kindName === "pages" ? h("span", { class: "meta-chip" }, frontmatter.footer ? "在页脚" : "不在页脚") : null,
      frontmatter.updated ? h("span", { class: "meta-chip mono" }, `更新于 ${String(frontmatter.updated).slice(0, 10)}`) : null,
      frontmatter.draft ? h("span", { class: "meta-chip draft" }, "草稿") : null,
      ...(frontmatter.tags ?? []).slice(0, 3).map((tag) => h("span", { class: "meta-chip" }, `#${tag}`)),
    );
  };
  const settingsBox = h(
    "details",
    { class: "settings", open: isNew },
    h("summary", {}, icon("chevron", 14), h("span", { class: "settings-title" }, kind.settingsTitle), settingsSummary),
    settings,
  );
  settingsBox.addEventListener("toggle", paintSettingsSummary);

  /* ---------------- Body ---------------- */

  const editorMount = h("div", { class: "editor-mount" });
  const editor = createEditor({
    element: editorMount,
    doc: parseBody(post.body ?? "", { mdx }),
    mdx,
    onChange: () => changed(),
    uploadImage,
  });
  const sourceMap = linkEditorToPreview({ editor, preview, mdx });
  editor.on("selectionUpdate", () => editor.isFocused && sourceMap.followCursor());

  /* ---------------- Footer ---------------- */

  const footer = h("footer", { class: "doc-footer" });
  const renderFooter = () => {
    const status = statusOf(file());
    const state = saving ? "保存中…" : dirty ? "有改动，马上保存" : lastError ? `没保存：${lastError}` : null;
    footer.replaceChildren(
      h("span", { class: `status-dot ${status}` }),
      h("span", { class: "footer-status" }, h("strong", {}, STATUS_TEXT[status] ?? status), " · ", state ? h("span", { class: lastError ? "error-text" : "" }, state) : h("span", {}, "编辑于 ", timeAgo(lastSavedAt))),
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn primary", disabled: status === "clean" && !dirty, title: status === "clean" ? "和已发布的版本一样" : "检查并提交这篇文章", onclick: openPublish }, icon("publish", 14), "发布"),
      moreMenu(),
    );
  };
  const openPublish = async () => {
    scheduleSave.flush();
    await save();
    const uploads = store.changes.filter((change) => change.file.startsWith(`public/assets/${kind.uploadDir}/${id}/`)).map((change) => change.file);
    // A renamed post publishes both paths, or the old URL would stay live.
    const renamedFrom = store.changes.find((change) => change.file === post.file && change.from)?.from;
    const result = await publishDialog({ files: [post.file, ...(renamedFrom ? [renamedFrom] : []), ...uploads], title: frontmatter.title ?? id, isNew });
    if (result) {
      await Promise.all([refreshGit(), refreshOverview()]);
      post = await api.get(endpoint());
      renderFooter();
    }
  };

  const panel = h("aside", { class: "doc-drawer", hidden: true });
  const openPanel = async (kind) => {
    panel.hidden = false;
    panel.replaceChildren(h("p", { class: "muted pad" }, "载入中…"));
    const content = kind === "history" ? await historyPanel(file()) : await diffPanel(file());
    panel.replaceChildren(h("div", { class: "drawer-head" }, h("strong", {}, kind === "history" ? "历史版本" : "和已发布的版本相比"), h("button", { type: "button", class: "icon-btn", "aria-label": "关闭", onclick: () => (panel.hidden = true) }, icon("close", 14))), content);
  };

  function moreMenu() {
    const menu = h("div", { class: "popover more-menu", hidden: true });
    let armDiscard = false;
    const item = (label, iconName, run, tone = "") => h("button", { type: "button", class: `menu-item compact ${tone}`, onclick: () => ((menu.hidden = true), run()) }, icon(iconName, 15), label);
    const discard = h("button", { type: "button", class: "menu-item compact danger" }, icon("undo", 15), "放弃所有改动");
    discard.addEventListener("click", async () => {
      if (!armDiscard) {
        armDiscard = true;
        discard.lastChild.textContent = "再点一次：回到已发布的版本";
        return;
      }
      menu.hidden = true;
      await api.post("/discard", { file: file() });
      location.reload();
    });
    menu.append(
      item("和已发布的版本相比", "diff", () => openPanel("diff")),
      item("历史版本", "history", () => openPanel("history")),
      item("在站点上打开", "external", () => window.open(kind.path(id), "_blank")),
      item("改网址…", "link", rename),
      statusOf(file()) !== "clean" ? discard : null,
      item(`删除这个${kind.noun}…`, "trash", remove, "danger"),
    );
    const wrap = h("span", { class: "more-wrap" }, h("button", { type: "button", class: "icon-btn", "aria-label": "更多操作", title: "更多操作", onclick: () => (menu.hidden = !menu.hidden) }, icon("more", 16)), menu);
    document.addEventListener("mousedown", (event) => !wrap.contains(event.target) && (menu.hidden = true));
    return wrap;
  }
  const rename = async () => {
    const next = window.prompt(`新的网址（${kind.path("网址")}）`, id);
    if (!next || next === id) return;
    await save();
    try {
      const renamed = await api.post(endpoint("/rename"), { newId: next.trim() });
      await refreshOverview();
      location.hash = `#/${kindName}/${renamed.id}`;
    } catch (problem) {
      toast(problem.message, { tone: "error" });
    }
  };
  const remove = async () => {
    if (!window.confirm(`删除《${frontmatter.title ?? id}》？文件会移到 .crafting/trash/，发布前都可以找回。`)) return;
    await api.del(endpoint());
    await refreshOverview();
    location.hash = `#/${kindName}`;
    toast("已删除。发布后才会从站点上消失。");
  };

  /* ---------------- Assemble ---------------- */

  const scroller = h(
    "div",
    { class: "doc-scroll" },
    h(
      "article",
      { class: "doc-column" },
      h("p", { class: "doc-kicker" }, h("span", {}, kind.noun), h("span", { class: "mono muted" }, kind.path(id)), mdx ? h("span", { class: "meta-chip" }, "MDX") : null),
      fields.title.element,
      fields[summaryKey].element,
      settingsBox,
      editorMount,
    ),
  );
  sourceMap.attach(scroller);
  const element = h("div", { class: "doc" }, banner, scroller, footer, panel);

  paintSettingsSummary();
  renderFooter();
  preview.show(kind.path(id), kind.labels);

  return {
    element,
    mounted() {
      autosize(title);
      autosize(summary);
      if (isNew && !frontmatter.title) title.focus();
    },
    flush: () => scheduleSave.flush(),
    isSaving: () => dirty || Boolean(saving),
    async leave() {
      scheduleSave.flush();
      await saving;
      return true;
    },
    destroy() {
      scheduleSave.cancel();
      sourceMap.detach();
      editor.destroy();
    },
    onEvent(event) {
      if (event.type === "store") renderFooter();
      if (event.type === "changed" && event.kind === "post" && event.id === id && !["crafting", "git"].includes(event.origin) && !dirty && !saving) location.reload();
    },
    /** From the preview: focus the field or block that produced what was clicked. */
    reveal({ field: name, line, text }) {
      if (name && fields[name]) {
        if (!["title", summaryKey].includes(name)) settingsBox.open = true;
        const target = fields[name].element;
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.querySelector("input, textarea, button")?.focus();
        target.classList.remove("flash");
        void target.offsetWidth;
        target.classList.add("flash");
        return;
      }
      if (line != null) sourceMap.reveal({ line, text });
    },
  };
}

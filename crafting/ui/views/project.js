// A home-page work. Order in the list is the order on the home page; the featured one gets the big scene.
import { h, icon, timeAgo, debounce } from "../lib/dom.js";
import { api, statusOf, refreshGit, refreshOverview } from "../lib/api.js";
import { field, textInput, colorInput, toggle, assetPicker } from "../lib/fields.js";
import { publishDialog, diffPanel } from "./review.js";

const FILE = "src/data/projects.json";
const SAVE_DELAY_MS = 700;

export async function projectView(name, { preview }) {
  const data = await api.get("/projects");
  const projects = structuredClone(data.projects);
  const index = projects.findIndex((item) => item.name === name);
  if (index < 0) throw new Error("没有这个作品");
  const project = projects[index];
  const published = data.published?.projects?.find((item) => item.name === name);
  let dirty = false;
  let saving = null;
  let lastError = null;
  let savedAt = null;
  let baseHash = data.hash;
  const fields = {};

  const save = async () => {
    if (saving) await saving;
    if (!dirty) return;
    dirty = false;
    renderFooter();
    saving = api
      .put("/projects", { projects, baseHash })
      .then((result) => {
        baseHash = result.hash ?? baseHash;
        lastError = null;
        savedAt = new Date().toISOString();
        Object.values(fields).forEach((item) => item.setError(null));
      })
      .catch((problem) => {
        dirty = true;
        lastError = problem.message;
        for (const [path, message] of Object.entries(problem.fields ?? {})) fields[path.split(".").pop()]?.setError(message);
      })
      .finally(() => {
        saving = null;
        renderFooter();
        refreshGit().catch(() => {});
        refreshOverview().catch(() => {});
      });
    await saving;
  };
  const scheduleSave = debounce(save, SAVE_DELAY_MS);
  const set = (key, value) => {
    if (value === "" || value == null || value === false) delete project[key];
    else project[key] = value;
    fields[key]?.markChanged(project[key]);
    dirty = true;
    renderFooter();
    scheduleSave();
  };
  const add = (key, options) => {
    fields[key] = field({ ...options, published: published ? published[key] : undefined, value: project[key] });
    return fields[key].element;
  };
  const move = (delta) => {
    const target = projects.indexOf(project) + delta;
    if (target < 0 || target >= projects.length) return;
    projects.splice(projects.indexOf(project), 1);
    projects.splice(target, 0, project);
    dirty = true;
    scheduleSave();
    renderFooter();
    order.replaceChildren(orderText());
  };
  const orderText = () => `首页第 ${projects.indexOf(project) + 1} 个，共 ${projects.length} 个`;
  const order = h("span", { class: "muted" }, orderText());

  const footer = h("footer", { class: "doc-footer" });
  const drawer = h("aside", { class: "doc-drawer", hidden: true });
  const renderFooter = () => {
    const status = statusOf(FILE);
    footer.replaceChildren(
      h("span", { class: `status-dot ${status}` }),
      h("span", { class: "footer-status" }, h("strong", {}, status === "clean" ? "已发布" : "已修改"), " · ", saving ? "保存中…" : dirty ? "有改动，马上保存" : lastError ? h("span", { class: "error-text" }, `没保存：${lastError}`) : savedAt ? h("span", {}, "保存于 ", timeAgo(savedAt)) : h("span", {}, "改动会自动保存")),
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn ghost", onclick: async () => ((drawer.hidden = false), drawer.replaceChildren(h("div", { class: "drawer-head" }, h("strong", {}, "作品列表的改动"), h("button", { type: "button", class: "icon-btn", "aria-label": "关闭", onclick: () => (drawer.hidden = true) }, icon("close", 14))), await diffPanel(FILE))) }, "看改动"),
      h(
        "button",
        {
          type: "button",
          class: "btn primary",
          disabled: status === "clean" && !dirty,
          onclick: async () => {
            scheduleSave.flush();
            await save();
            const result = await publishDialog({ files: [FILE], title: `作品 ${project.name}`, isNew: false });
            if (result) await Promise.all([refreshGit(), refreshOverview()]);
          },
        },
        icon("publish", 14),
        "发布",
      ),
    );
  };

  const element = h(
    "div",
    { class: "doc" },
    h(
      "div",
      { class: "doc-scroll" },
      h(
        "article",
        { class: "doc-column form" },
        h("p", { class: "doc-kicker" }, h("span", {}, "作品"), order, h("span", { class: "spacer" }), h("button", { type: "button", class: "btn ghost small", onclick: () => move(-1) }, icon("up", 13), "往前"), h("button", { type: "button", class: "btn ghost small", onclick: () => move(1) }, icon("down", 13), "往后")),
        h("div", { class: "identity" }, project.icon ? h("img", { class: "avatar large square", src: `/assets/${project.icon}`, alt: "", style: { background: project.iconBg ?? "transparent" } }) : null, h("p", { class: "identity-name" }, project.name)),
        add("name", { label: "名字", input: textInput({ value: project.name, onInput: (value) => set("name", value.trim()) }) }),
        add("summary", { label: "一句话", description: "首页作品列表里名字旁边的那句", input: textInput({ value: project.summary, onInput: (value) => set("summary", value.trim()) }) }),
        add("url", { label: "链接", description: "点作品时去的地方", input: textInput({ value: project.url, mono: true, onInput: (value) => set("url", value.trim()) }) }),
        add("repo", { label: "GitHub 仓库", description: "owner/name。填了就会自动拉 star 数和最新版本", input: textInput({ value: project.repo, mono: true, placeholder: "pyrite-project/pyrite-ide", onInput: (value) => set("repo", value.trim()) }) }),
        add("accent", { label: "项目色", description: "首页悬停预览和成员页作品卡片的边框用这个颜色", input: colorInput({ value: project.accent, onInput: (value) => set("accent", value.trim()) }) }),
        add("icon", { label: "图标", description: "public/assets/ 里的文件", input: assetPicker({ value: project.icon ? `/assets/${project.icon}` : "", onChange: (value) => set("icon", value?.replace(/^\/assets\//, "")) }) }),
        add("image", { label: "截图", description: "首页悬停预览用的产品截图", input: assetPicker({ value: project.image ? `/assets/${project.image}` : "", onChange: (value) => set("image", value?.replace(/^\/assets\//, "")) }) }),
        add("featured", { label: "首页主推", description: "主推的作品会占据首页那段大的滚动展示，只能有一个", input: toggle({ checked: Boolean(project.featured), label: "作为主推作品", onChange: (value) => (value && projects.forEach((item) => item !== project && delete item.featured), set("featured", value || null)) }) }),
      ),
    ),
    footer,
    drawer,
  );
  for (const item of Object.values(fields)) item.element.classList.add("form-field");
  renderFooter();
  preview.show("/#works", { [`project:${name}`]: name });

  return {
    element,
    flush: () => scheduleSave.flush(),
    isSaving: () => dirty || Boolean(saving),
    async leave() {
      scheduleSave.flush();
      await saving;
      return true;
    },
    destroy: () => scheduleSave.cancel(),
    onEvent(event) {
      if (event.type === "store") renderFooter();
    },
    reveal() {},
  };
}

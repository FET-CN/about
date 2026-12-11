// The asset library: every file under public/assets, where each one is used, upload / rename / delete.
// Also the picker the editor and fields use to choose an image.
import { h, icon, toast, selectionFrame } from "../lib/dom.js";
import { api, refreshGit } from "../lib/api.js";
import { floating, dismissable } from "../lib/float.js";

const IMAGE = /\.(webp|png|jpe?g|gif|svg|avif)$/i;
const KIND_LABEL = { post: "文章", page: "页面", space: "个人空间", members: "成员", projects: "作品", site: "站点代码" };
const sizeText = (bytes) => (bytes == null ? "" : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const listOf = (result) => (Array.isArray(result) ? result : result?.assets ?? []);

async function uploadTo(folder, file) {
  const result = await api.post(`/assets/upload?folder=${encodeURIComponent(folder)}`, file, { "x-filename": encodeURIComponent(file.name) });
  return result.path;
}

/* ---------------- Picker (popover) ---------------- */

/**
 * pickAsset({ anchor, upload, onPick }) — library grid with search, plus "上传…".
 * `upload(file)` stores the file where the caller wants it and returns its public path.
 */
export function pickAsset({ anchor, upload, onPick }) {
  const pop = floating("asset-pop");
  const search = h("input", { class: "input", placeholder: "搜索文件名", type: "search" });
  const grid = h("div", { class: "asset-grid" }, h("p", { class: "muted pad" }, "载入中…"));
  const fileInput = h("input", { type: "file", accept: "image/*", hidden: true });
  let assets = [];
  let undismiss = null;
  const close = () => (undismiss?.(), pop.destroy());
  const choose = (path, alt) => (close(), onPick(path, alt));
  const render = () => {
    const q = search.value.trim().toLowerCase();
    const shown = assets.filter((asset) => IMAGE.test(asset.path) && (!q || asset.path.toLowerCase().includes(q)));
    grid.replaceChildren(
      ...(shown.length
        ? shown.map((asset) => h("button", { type: "button", class: "asset-tile", title: asset.path, onclick: () => choose(asset.path) }, h("img", { src: asset.path, alt: "", loading: "lazy" }), h("span", { class: "asset-name mono" }, asset.path.split("/").pop())))
        : [h("p", { class: "muted pad" }, q ? "没有匹配的图片。" : "素材库还是空的。")]),
    );
  };
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const path = await (upload ? upload(file) : uploadTo("uploads", file));
      if (path) choose(path, file.name.replace(/\.[^.]+$/, ""));
    } catch (problem) {
      toast(`上传失败：${problem.message}`, { tone: "error" });
    }
  });
  search.addEventListener("input", render);
  pop.element.append(h("div", { class: "pop-row" }, search, h("button", { type: "button", class: "btn small", onclick: () => fileInput.click() }, "上传…")), grid, fileInput);
  pop.show(anchor, { placement: "bottom-start" });
  undismiss = dismissable(pop);
  search.focus();
  api.get("/assets").then((result) => ((assets = listOf(result)), render())).catch(() => grid.replaceChildren(h("p", { class: "muted pad" }, "读不到素材库。")));
  return { close };
}

/* ---------------- Library view ---------------- */

export async function assetsView() {
  let assets = listOf(await api.get("/assets"));
  let selected = null;
  let query = "";
  let folder = "";
  const element = h("div", { class: "library" });
  const fileInput = h("input", { type: "file", multiple: true, hidden: true });

  const reload = async () => {
    assets = listOf(await api.get("/assets"));
    if (selected) selected = assets.find((asset) => asset.path === selected.path) ?? null;
    render();
    refreshGit().catch(() => {});
  };
  const upload = async (files) => {
    const target = folder || "uploads";
    for (const file of files) {
      try {
        await uploadTo(target, file);
      } catch (problem) {
        toast(`${file.name} 上传失败：${problem.message}`, { tone: "error" });
      }
    }
    toast(`已上传 ${files.length} 个文件到 assets/${target}/`);
    reload();
  };
  fileInput.addEventListener("change", () => fileInput.files?.length && upload([...fileInput.files]));

  const folders = () => [...new Set(assets.map((asset) => asset.folder ?? asset.path.replace(/^\/assets\//, "").split("/").slice(0, -1).join("/")))].sort();

  const detail = () => {
    if (!selected) return h("div", { class: "library-empty" }, h("p", {}, "选一个文件，看它用在哪里，或者改名、删除。"), h("p", { class: "muted" }, "把文件拖进这个窗口就能上传。"));
    const name = h("input", { class: "input mono", value: selected.path.replace(/^\/assets\//, ""), spellcheck: false });
    const updateRefs = h("input", { type: "checkbox", checked: true });
    let armed = false;
    const remove = h("button", { type: "button", class: "btn ghost danger" }, icon("trash", 14), "删除");
    remove.addEventListener("click", async () => {
      const used = selected.usedBy?.length ?? 0;
      if (!armed) {
        armed = true;
        remove.lastChild.textContent = used ? `还有 ${used} 处在用，再点一次也删除` : "再点一次删除";
        return;
      }
      try {
        await api.del(`/assets?path=${encodeURIComponent(selected.path)}${used ? "&force=1" : ""}`);
        toast("已删除，文件在 .crafting/trash/ 里可以找回。");
        selected = null;
        reload();
      } catch (problem) {
        toast(problem.message, { tone: "error" });
      }
    });
    return h(
      "div",
      { class: "library-detail" },
      IMAGE.test(selected.path) ? h("div", { class: "detail-preview" }, h("img", { src: selected.path, alt: "" })) : h("div", { class: "detail-preview file" }, icon("post", 28)),
      h("dl", { class: "detail-facts" }, h("dt", {}, "大小"), h("dd", { class: "mono" }, sizeText(selected.size)), selected.width ? [h("dt", {}, "尺寸"), h("dd", { class: "mono" }, `${selected.width} × ${selected.height}`)] : null, h("dt", {}, "地址"), h("dd", { class: "mono" }, selected.path)),
      h("div", { class: "field" }, h("label", { class: "field-label" }, "文件名和位置"), h("p", { class: "field-desc" }, "相对 public/assets/。改名时可以顺带更新所有引用它的地方。"), name),
      h("label", { class: "inline-check" }, updateRefs, "同时更新引用"),
      h(
        "div",
        { class: "btn-row" },
        h(
          "button",
          {
            type: "button",
            class: "btn",
            onclick: async () => {
              const to = name.value.trim().replace(/^\/?assets\//, "");
              if (!to || `/assets/${to}` === selected.path) return;
              // Site code isn't rewritten automatically: renaming would break those pages until the code is fixed.
              const inCode = (selected.usedBy ?? []).filter((use) => use.kind === "site");
              if (inCode.length && !window.confirm(`站点代码里直接用到了这个文件（${inCode.map((use) => use.file).join("、")}），改名后需要手动改代码，否则页面会坏。仍然改名？`)) return;
              try {
                const result = await api.post("/assets/rename", { path: selected.path, to, updateReferences: updateRefs.checked });
                if (result.skipped?.length) toast(`已改名，但这些文件里的引用需要手动改：${result.skipped.map((item) => item.file ?? item).join("、")}`, { tone: "error" });
                else toast(result.updated?.length ? `已改名，并更新了 ${result.updated.length} 个文件里的引用` : "已改名");
                selected = { ...selected, path: result.path };
                reload();
              } catch (problem) {
                toast(problem.message, { tone: "error" });
              }
            },
          },
          "改名",
        ),
        h("button", { type: "button", class: "btn ghost", onclick: () => navigator.clipboard.writeText(selected.path).then(() => toast("地址已复制")) }, "复制地址"),
        remove,
      ),
      h("h3", { class: "detail-title" }, "用在哪里", h("span", { class: "muted mono" }, selected.usedBy?.length ?? 0)),
      selected.usedBy?.length
        ? h(
            "ul",
            { class: "used-list" },
            selected.usedBy.map((use) =>
              h(
                "li",
                {},
                h(
                  "a",
                  { href: { post: `#/posts/${use.id}`, page: `#/pages/${use.id}`, space: `#/members/${encodeURIComponent(use.id ?? "")}`, members: `#/members/${encodeURIComponent(use.id ?? "")}`, projects: `#/projects/${encodeURIComponent(use.id ?? "")}` }[use.kind] ?? "#/assets", title: use.file },
                  h("span", { class: "badge" }, KIND_LABEL[use.kind] ?? use.kind),
                  use.kind === "site" ? h("span", { class: "mono" }, use.file) : use.title ?? use.file,
                ),
              ),
            ),
          )
        : h("p", { class: "muted" }, "没有地方引用它，可以放心删除。"),
    );
  };

  const render = () => {
    const q = query.toLowerCase();
    const shown = assets.filter((asset) => (!folder || asset.path.startsWith(`/assets/${folder}/`)) && (!q || asset.path.toLowerCase().includes(q)));
    const search = h("input", { class: "list-search", type: "search", placeholder: "搜索文件", value: query });
    search.addEventListener("input", () => ((query = search.value), renderGrid()));
    const grid = h("div", { class: "library-grid" });
    const renderGrid = () => {
      const qq = query.toLowerCase();
      const list = assets.filter((asset) => (!folder || asset.path.startsWith(`/assets/${folder}/`)) && (!qq || asset.path.toLowerCase().includes(qq)));
      grid.replaceChildren(
        ...list.map((asset) =>
          h(
            "button",
            { type: "button", class: `library-tile ${selected?.path === asset.path ? "on" : ""}`, onclick: () => ((selected = asset), render()) },
            selected?.path === asset.path ? selectionFrame("tile-frame") : null,
            h("span", { class: "tile-media" }, IMAGE.test(asset.path) ? h("img", { src: asset.path, alt: "", loading: "lazy" }) : icon("post", 22)),
            h("span", { class: "tile-name mono" }, asset.path.split("/").pop()),
            h("span", { class: "tile-meta" }, asset.usedBy?.length ? `${asset.usedBy.length} 处在用` : "未使用"),
          ),
        ),
      );
      if (!list.length) grid.append(h("p", { class: "muted pad" }, "没有文件。"));
    };
    renderGrid();
    element.replaceChildren(
      h(
        "div",
        { class: "library-main" },
        h(
          "header",
          { class: "library-head" },
          h("h1", {}, "资料库"),
          h("span", { class: "muted mono" }, `${shown.length} 个文件`),
          h("span", { class: "spacer" }),
          h("div", { class: "list-search-wrap inline" }, icon("search", 14), search),
          h("button", { type: "button", class: "btn primary", onclick: () => fileInput.click() }, icon("plus", 14), "上传"),
        ),
        h(
          "nav",
          { class: "folder-chips", "aria-label": "文件夹" },
          [["", "全部"], ...folders().map((name) => [name, name || "（根目录）"])].map(([value, label]) => h("button", { type: "button", class: "chip-button", "aria-pressed": String(folder === value), onclick: () => ((folder = value), render()) }, label)),
        ),
        grid,
      ),
      h("aside", { class: "library-side" }, detail()),
      fileInput,
    );
  };

  element.addEventListener("dragover", (event) => (event.preventDefault(), element.classList.add("drop")));
  element.addEventListener("dragleave", (event) => !element.contains(event.relatedTarget) && element.classList.remove("drop"));
  element.addEventListener("drop", (event) => {
    event.preventDefault();
    element.classList.remove("drop");
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) upload(files);
  });

  render();
  return {
    element,
    onEvent(event) {
      if (event.type === "changed" && event.kind === "asset") reload();
    },
  };
}

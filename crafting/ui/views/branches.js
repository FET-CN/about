// Branch menu (from the branch chip in the top bar): switch, create, rename, delete, merge into the current branch.
// Branch operations change the files under every open view, so the shell passes two hooks:
// `before()` saves whatever is being edited, `after()` reloads what's on screen from the new files.
import { h, icon, timeAgo, toast } from "../lib/dom.js";
import { api, store } from "../lib/api.js";
import { floating, dismissable } from "../lib/float.js";

/** Asks how to bring along unpublished changes; resolves "keep" | "stash" | null (cancel). */
function carryDialog(branch, count) {
  return new Promise((resolve) => {
    let answer = null;
    const choice = (value, label, description, primary = false) =>
      h("button", { type: "button", class: "choice", autofocus: primary, onclick: () => ((answer = value), dialog.close()) }, h("span", { class: "choice-label" }, label), h("span", { class: "choice-desc" }, description));
    const dialog = h(
      "dialog",
      { class: "dialog" },
      h("h2", {}, `切换到 ${branch}`),
      h("p", { class: "muted" }, `还有 ${count} 处改动没有发布。`),
      h(
        "div",
        { class: "choices stacked" },
        choice("keep", "带着改动切换", "改动留在文件里，切过去之后接着改，在那个分支上发布。", true),
        choice("stash", "先暂存再切换", "改动收进“暂存”，文件回到已发布的样子；之后在审阅页恢复。"),
      ),
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn ghost", onclick: () => dialog.close() }, "取消")),
    );
    dialog.addEventListener("close", () => (dialog.remove(), resolve(answer)));
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Runs a git write with the shell's hooks around it; reports problems as toasts. Resolves the result or null. */
async function gitAction({ before, after }, run, done) {
  await before();
  try {
    const result = await run();
    if (done) toast(done(result));
    return result;
  } catch (problem) {
    toast(problem.message, { tone: "error" });
    return null;
  } finally {
    await after();
  }
}

/** branchMenu(anchor, { before, after }): opens the menu under the branch chip. */
export function branchMenu(anchor, hooks) {
  const pop = floating("branch-pop", { role: "dialog" });
  const input = h("input", { class: "input", placeholder: "切换到分支，或输入新分支名", spellcheck: false, "aria-label": "分支名" });
  const list = h("div", { class: "branch-list", role: "listbox" }, h("p", { class: "muted pad" }, "载入中…"));
  let data = null;
  let expanded = null;
  let undismiss = null;
  const close = () => (undismiss?.(), pop.destroy());

  const switchTo = async (branch) => {
    const pending = store.changes.length;
    const carry = pending ? await carryDialog(branch, pending) : "keep";
    if (!carry) return;
    close();
    await gitAction(hooks, () => api.post("/git/switch", { branch, stash: carry === "stash" }), (result) => (result.stashed ? `已切换到 ${branch}，改动收进了暂存。` : `已切换到 ${branch}。`));
  };
  const create = async (name) => {
    close();
    await gitAction(hooks, () => api.post("/git/branches", { name, switch: true }), () => `已新建并切换到 ${name}。${store.changes.length ? "没发布的改动也带过来了。" : ""}`);
  };
  const merge = async (branch) => {
    if (!window.confirm(`把 ${branch} 合并到当前分支 ${data.current}？`)) return;
    close();
    await gitAction(hooks, () => api.post("/git/merge", { branch }), (result) => (result.upToDate ? `${data.current} 已经包含 ${branch} 的全部内容。` : `已把 ${branch} 合并进 ${data.current}。`));
  };
  const rename = async (branch) => {
    const to = window.prompt(`把分支 ${branch} 改名为`, branch)?.trim();
    if (!to || to === branch) return;
    close();
    await gitAction(hooks, () => api.post("/git/branches/rename", { name: branch, to }), () => `已改名为 ${to}。`);
  };
  const remove = async (branch) => {
    if (!window.confirm(`删除分支 ${branch}？`)) return;
    close();
    await gitAction(
      hooks,
      async () => {
        try {
          return await api.post("/git/branches/delete", { name: branch });
        } catch (problem) {
          if (problem.code !== "not_merged" || !window.confirm(`${problem.message}\n\n仍然删除？`)) throw problem;
          return api.post("/git/branches/delete", { name: branch, force: true });
        }
      },
      (result) => `已删除 ${branch}（最后一个提交 ${result.hash.slice(0, 7)}，需要时可以用 git branch ${branch} ${result.hash.slice(0, 7)} 找回）。`,
    );
  };

  const row = (branch, { remote = false } = {}) => {
    const name = remote ? branch.short : branch.name;
    const meta = [
      branch.subject,
      branch.date ? timeAgo(branch.date) : null,
      branch.ahead ? `领先远端 ${branch.ahead}` : null,
      branch.behind ? `落后远端 ${branch.behind}` : null,
      remote ? `远端 ${branch.name}` : null,
    ].filter(Boolean);
    const open = expanded === name;
    return h(
      "div",
      { class: `branch-row ${branch.current ? "current" : ""} ${open ? "open" : ""}` },
      h(
        "div",
        { class: "branch-main" },
        h(
          "button",
          { type: "button", class: "branch-pick", role: "option", "aria-selected": String(Boolean(branch.current)), disabled: branch.current, onclick: () => switchTo(name), title: branch.current ? "当前分支" : `切换到 ${name}` },
          h("span", { class: "branch-check" }, branch.current ? icon("check", 13) : null),
          h("span", { class: "branch-text" }, h("span", { class: "branch-name mono" }, name), h("span", { class: "branch-meta muted" }, meta.map((part, index) => [index ? h("span", { class: "sep" }) : null, part]))),
        ),
        remote ? null : h("button", { type: "button", class: "icon-btn", "aria-label": `${name} 的更多操作`, "aria-expanded": String(open), onclick: () => ((expanded = open ? null : name), render()) }, icon("more", 15)),
      ),
      open
        ? h(
            "div",
            { class: "branch-actions" },
            branch.current || data.detached ? null : h("button", { type: "button", class: "btn ghost small", onclick: () => merge(name) }, `合并到 ${data.current}`),
            h("button", { type: "button", class: "btn ghost small", onclick: () => rename(name) }, "改名"),
            branch.current ? null : h("button", { type: "button", class: "btn ghost small danger", onclick: () => remove(name) }, icon("trash", 13), "删除"),
          )
        : null,
    );
  };

  const render = () => {
    if (!data) return;
    const query = input.value.trim();
    const match = (name) => !query || name.toLowerCase().includes(query.toLowerCase());
    const local = data.branches.filter((branch) => match(branch.name));
    const remote = data.remotes.filter((branch) => match(branch.short));
    const exists = data.branches.some((branch) => branch.name === query) || data.remotes.some((branch) => branch.short === query);
    list.replaceChildren(
      query && !exists ? h("button", { type: "button", class: "branch-create", onclick: () => create(query) }, icon("plus", 14), h("span", {}, "新建分支 ", h("strong", { class: "mono" }, query)), h("span", { class: "muted" }, `从 ${data.current ?? "当前提交"} 开始`)) : null,
      local.length ? h("p", { class: "branch-group" }, "本地分支") : null,
      ...local.map((branch) => row(branch)),
      remote.length ? h("p", { class: "branch-group" }, "远端分支") : null,
      ...remote.map((branch) => row(branch, { remote: true })),
      !local.length && !remote.length && !query ? h("p", { class: "muted pad" }, "没有分支。") : null,
    );
  };

  input.addEventListener("input", () => ((expanded = null), render()));
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const query = input.value.trim();
    if (!query || !data) return;
    const target = data.branches.find((branch) => branch.name === query) ?? data.remotes.find((branch) => branch.short === query);
    if (!target) create(query);
    else if (!target.current) switchTo(target.short ?? target.name);
  });

  const footer = h("a", { class: "branch-footer", href: "#/review", onclick: close });
  pop.element.append(h("div", { class: "pop-row" }, input), list, footer);
  pop.show(anchor, { placement: "bottom-end" });
  undismiss = dismissable(pop, anchor);
  input.focus();
  api
    .get("/git/branches")
    .then((result) => {
      data = result;
      footer.replaceChildren(icon("history", 13), result.stashes ? `暂存里有 ${result.stashes} 份改动` : "审阅改动、暂存");
      render();
    })
    .catch((problem) => list.replaceChildren(h("p", { class: "error-text pad" }, problem.message)));
  return { close };
}

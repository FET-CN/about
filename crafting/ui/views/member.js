// A member, edited where it shows: the member page is the preview, every field maps to what it changes there.
// Profile edits autosave into src/data/members.json (only this member's lines change). The personal space is
// a separate Markdown file (src/content/spaces/<github>.md) edited with the same block editor as posts.
import { h, icon, timeAgo, debounce, toast } from "../lib/dom.js";
import { api, statusOf, refreshGit, refreshOverview } from "../lib/api.js";
import { field, textInput, textArea, choiceCards, arrayField } from "../lib/fields.js";
import { createEditor } from "../editor/editor.js";
import { linkEditorToPreview } from "../editor/source-map.js";
import { parseBody, serializeBody } from "../../shared/markdown.mjs";
import { publishDialog, diffPanel } from "./review.js";
import { pickAsset } from "./assets.js";

const FILE = "src/data/members.json";
const SAVE_DELAY_MS = 700;
const LABELS = { "member.name": "昵称", "member.avatar": "头像", "member.keys": "公钥", "member.tagline": "一句话", "member.about": "介绍", "member.facts": "资料", "member.works": "作品", "member.links": "链接" };
/** Labels people usually add; any label works. */
const FACT_SUGGESTIONS = ["身份", "所在地", "爱好", "学校", "常用语言", "最常摸的板子", "主力编辑器", "名字"];
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/;
/** Files a GitHub rename touched (posts, the moved space): published together with the member. */
const renamedFiles = (github) => JSON.parse(sessionStorage.getItem(`crafting.renamed.${github.toLowerCase()}`) ?? "[]");

/** Square, at most 960 px, WebP: what the member page shows. SVG and GIF go up as they are. */
async function squareAvatar(file, size = 960) {
  if (!/^image\/(png|jpe?g|webp|avif)$/.test(file.type)) return file;
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(size, side);
  const canvas = new OffscreenCanvas(out, out);
  canvas.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
  return new File([blob], "avatar.webp", { type: "image/webp" });
}

export async function memberView(github, { preview }) {
  const data = await api.get("/members");
  const original = data.members.find((item) => item.github === github);
  if (!original) throw new Error("没有这位成员");
  const published = data.published?.members?.find((item) => item.github === github);
  const member = structuredClone(original);
  member.works ??= [];
  member.links ??= [];
  member.facts ??= [];
  member.stances ??= {};
  const sshLines = () => member.sshKeys ?? [];
  // The member as loaded/last saved: the server refuses a save if the file changed underneath it.
  let base = structuredClone(original);
  let dirty = false;
  let saving = null;
  let lastError = null;
  let savedAt = null;
  const fields = {};
  const slug = () => (member.username || member.github).toLowerCase();
  const githubAvatar = `https://github.com/${github}.png?size=320`;
  const spaceId = github.toLowerCase();

  /* ---------------- Profile saving ---------------- */

  const save = async () => {
    if (saving) await saving;
    if (!dirty) return;
    dirty = false;
    renderFooter();
    saving = api
      .put(`/members/${encodeURIComponent(github)}`, { member, base })
      .then(() => {
        base = structuredClone(member);
        lastError = null;
        savedAt = new Date().toISOString();
        Object.values(fields).forEach((item) => item.setError(null));
      })
      .catch((problem) => {
        dirty = true;
        lastError = problem.code === "conflict" ? "成员资料在别处被改过了，刷新后再改" : problem.message;
        for (const [path, message] of Object.entries(problem.fields ?? {})) fields[path.split(/[.[]/)[0]]?.setError(message);
      })
      .finally(() => {
        saving = null;
        renderFooter();
        refreshGit().catch(() => {});
      });
    await saving;
  };
  const scheduleSave = debounce(save, SAVE_DELAY_MS);
  const set = (key, value) => {
    if (value === "" || value == null) delete member[key];
    else member[key] = value;
    fields[key]?.markChanged(member[key]);
    dirty = true;
    renderFooter();
    scheduleSave();
  };
  const add = (key, options) => {
    fields[key] = field({ ...options, published: published ? published[key] : undefined, value: member[key] });
    fields[key].element.classList.add("form-field");
    return fields[key].element;
  };

  /* ---------------- Personal space ---------------- */

  const spaceBox = h("section", { class: "space-section" });
  let space = null;
  let spaceEditor = null;
  let spaceMap = null;
  let spaceBase = null;
  let spaceDirty = false;
  let spaceSaving = null;
  const saveSpace = async () => {
    if (spaceSaving) await spaceSaving;
    if (!spaceDirty || !space) return;
    spaceDirty = false;
    renderFooter();
    const body = serializeBody(spaceEditor.getJSON(), { mdx: space.ext === "mdx" });
    spaceSaving = api
      .put(`/spaces/${encodeURIComponent(spaceId)}`, { frontmatter: space.frontmatter, body, baseHash: spaceBase })
      .then((saved) => {
        spaceBase = saved.hash;
        savedAt = new Date().toISOString();
        lastError = null;
      })
      .catch((problem) => {
        spaceDirty = true;
        lastError = problem.code === "conflict" ? "个人空间在别处被改过了，刷新后再改" : problem.message;
      })
      .finally(() => {
        spaceSaving = null;
        renderFooter();
        refreshGit().catch(() => {});
      });
    await spaceSaving;
  };
  const scheduleSpaceSave = debounce(saveSpace, 600);
  const uploadToSpace = async (file) => {
    try {
      return (await api.post(`/upload?space=${encodeURIComponent(spaceId)}`, file, { "x-filename": encodeURIComponent(file.name) })).path;
    } catch (problem) {
      toast(`上传失败：${problem.message}`, { tone: "error" });
      return null;
    }
  };
  const mountSpace = () => {
    const heading = h("input", { class: "space-heading", value: space.frontmatter?.title ?? "个人空间", placeholder: "个人空间", "aria-label": "这一节的标题" });
    heading.addEventListener("input", () => {
      space.frontmatter = { ...space.frontmatter, title: heading.value.trim() || undefined };
      spaceDirty = true;
      renderFooter();
      scheduleSpaceSave();
    });
    const mount = h("div", { class: "editor-mount" });
    spaceBox.replaceChildren(
      h("h2", { class: "section-title" }, "个人空间", h("span", { class: "muted" }, "主页上单独的一节，写什么都行：近况、在做的事、作品集")),
      heading,
      mount,
    );
    spaceEditor = createEditor({
      element: mount,
      doc: parseBody(space.body ?? "", { mdx: space.ext === "mdx" }),
      mdx: space.ext === "mdx",
      uploadImage: uploadToSpace,
      onChange: () => {
        spaceDirty = true;
        renderFooter();
        scheduleSpaceSave();
      },
    });
    spaceMap = linkEditorToPreview({ editor: spaceEditor, preview, mdx: space.ext === "mdx" });
    spaceMap.attach(scroller);
    spaceEditor.on("selectionUpdate", () => spaceEditor.isFocused && spaceMap.followCursor());
  };
  const loadSpace = async () => {
    try {
      space = await api.get(`/spaces/${encodeURIComponent(spaceId)}`);
      spaceBase = space.hash;
      mountSpace();
    } catch (problem) {
      if (problem.status !== 404) {
        spaceBox.replaceChildren(h("p", { class: "error-text" }, `读不到个人空间：${problem.message}`));
        return;
      }
      spaceBox.replaceChildren(
        h("h2", { class: "section-title" }, "个人空间", h("span", { class: "muted" }, "可选")),
        h(
          "div",
          { class: "empty-card" },
          h("p", {}, "主页上可以有一节更长的内容，像一个小小的个人网站：近况、在做的事、作品集、想说的话。"),
          h(
            "button",
            {
              type: "button",
              class: "btn",
              onclick: async () => {
                space = await api.post(`/spaces/${encodeURIComponent(spaceId)}`, {});
                spaceBase = space.hash;
                mountSpace();
                spaceEditor.commands.focus();
                refreshGit().catch(() => {});
              },
            },
            icon("plus", 14),
            "开始写个人空间",
          ),
        ),
      );
    }
  };

  /* ---------------- Footer ---------------- */

  const footer = h("footer", { class: "doc-footer" });
  const drawer = h("aside", { class: "doc-drawer", hidden: true });
  const spaceFile = () => space?.file ?? null;
  const changedFiles = () => [...new Set([FILE, spaceFile(), ...renamedFiles(github)])].filter((file) => file && statusOf(file) !== "clean");
  const renderFooter = () => {
    const pending = changedFiles();
    const busy = saving || spaceSaving;
    const waiting = dirty || spaceDirty;
    footer.replaceChildren(
      h("span", { class: `status-dot ${pending.length ? "modified" : "clean"}` }),
      h("span", { class: "footer-status" }, h("strong", {}, pending.length ? "已修改" : "已发布"), " · ", busy ? "保存中…" : waiting ? "有改动，马上保存" : lastError ? h("span", { class: "error-text" }, `没保存：${lastError}`) : savedAt ? h("span", {}, "保存于 ", timeAgo(savedAt)) : h("span", {}, "改动会自动保存")),
      h("span", { class: "spacer" }),
      h(
        "button",
        {
          type: "button",
          class: "btn ghost",
          onclick: async () => {
            drawer.hidden = false;
            const panels = await Promise.all(pending.map((file) => diffPanel(file)));
            drawer.replaceChildren(h("div", { class: "drawer-head" }, h("strong", {}, "这位成员的改动"), h("button", { type: "button", class: "icon-btn", "aria-label": "关闭", onclick: () => (drawer.hidden = true) }, icon("close", 14))), ...(panels.length ? panels : [h("p", { class: "muted pad" }, "没有改动。")]));
          },
        },
        "看改动",
      ),
      h(
        "button",
        {
          type: "button",
          class: "btn primary",
          disabled: !pending.length && !waiting,
          onclick: async () => {
            scheduleSave.flush();
            scheduleSpaceSave.flush();
            await Promise.all([save(), saveSpace()]);
            await refreshGit();
            const result = await publishDialog({ files: changedFiles(), title: `成员 ${member.name || member.username || github}`, isNew: false });
            if (result) await Promise.all([refreshGit(), refreshOverview()]);
          },
        },
        icon("publish", 14),
        "发布",
      ),
    );
  };

  /* ---------------- Form ---------------- */

  const stanceInputs = (data.stanceQuestions ?? []).map((question) =>
    h(
      "div",
      { class: "field form-field" },
      h("label", { class: "field-label" }, question.question),
      question.options
        ? choiceCards({ value: member.stances[question.id] ?? "", options: [...question.options.map((option) => ({ value: option, label: option, description: "" })), { value: "", label: "不说", description: "" }], onChange: (value) => ((value ? (member.stances[question.id] = value) : delete member.stances[question.id]), set("stances", member.stances)) })
        : textInput({ value: member.stances[question.id] ?? "", onInput: (value) => ((value ? (member.stances[question.id] = value) : delete member.stances[question.id]), set("stances", member.stances)) }),
    ),
  );
  /* ---------------- Identity inputs ---------------- */

  function avatarInput() {
    const image = h("img", { class: "avatar large", alt: "", src: member.avatar || githubAvatar });
    // A just-uploaded file can 404 for a moment until the dev server's watcher sees it: retry before giving up.
    let retries = 0;
    image.addEventListener("error", () => {
      const local = image.getAttribute("src")?.startsWith("/assets/");
      if (local && retries++ < 3) setTimeout(() => (image.src = `${member.avatar}?retry=${retries}`), 400 * retries);
      else if (image.getAttribute("src") !== githubAvatar) image.src = githubAvatar;
    });
    const fileInput = h("input", { type: "file", accept: "image/*", hidden: true });
    const reset = h("button", { type: "button", class: "btn ghost small", hidden: !member.avatar, onclick: () => apply(null) }, "用回 GitHub 头像");
    const note = h("p", { class: "muted small" });
    const apply = (path) => {
      set("avatar", path);
      retries = 0;
      image.src = path || githubAvatar;
      reset.hidden = !path;
      note.textContent = path ? path : `来自 @${member.github}`;
    };
    const upload = async (file) => {
      try {
        const square = await squareAvatar(file);
        const result = await api.post(`/assets/upload?folder=${encodeURIComponent(`members/${github.toLowerCase()}`)}`, square, { "x-filename": encodeURIComponent(square.name) });
        return result.path;
      } catch (problem) {
        toast(`上传失败：${problem.message}`, { tone: "error" });
        return null;
      }
    };
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      const path = file && (await upload(file));
      if (path) apply(path);
    });
    const library = h("button", { type: "button", class: "btn ghost small" }, "从资料库选…");
    library.addEventListener("click", () => pickAsset({ anchor: library, upload, onPick: (path) => apply(path) }));
    const box = h(
      "div",
      { class: "avatar-field" },
      image,
      h("div", { class: "avatar-actions" }, h("div", { class: "btn-row" }, h("button", { type: "button", class: "btn small", onclick: () => fileInput.click() }, icon("plus", 13), "上传头像"), library, reset), note, fileInput),
    );
    note.textContent = member.avatar ? member.avatar : `来自 @${member.github}`;
    box.addEventListener("dragover", (event) => (event.preventDefault(), box.classList.add("drop")));
    box.addEventListener("dragleave", () => box.classList.remove("drop"));
    box.addEventListener("drop", async (event) => {
      event.preventDefault();
      box.classList.remove("drop");
      const file = event.dataTransfer?.files?.[0];
      const path = file && (await upload(file));
      if (path) apply(path);
    });
    return box;
  }

  function usernameInput() {
    const input = textInput({ value: member.username, mono: true, placeholder: github.toLowerCase(), onInput: (value) => (set("username", value.trim()), paint()) });
    const url = h("span", { class: "input-suffix mono muted" });
    const paint = () => (url.textContent = `/~${slug()}/`);
    paint();
    return h("div", { class: "input-with-note" }, input, url);
  }

  function githubInput() {
    const box = h("div", { class: "github-field" });
    const view = () =>
      box.replaceChildren(
        h("a", { class: "mono", href: `https://github.com/${github}`, target: "_blank" }, `@${github}`),
        h("button", { type: "button", class: "btn ghost small", onclick: editor }, "改 GitHub 用户名…"),
      );
    const editor = () => {
      const input = textInput({ value: github, mono: true });
      const problem = h("p", { class: "field-error", hidden: true });
      const submit = async (force = false) => {
        const to = input.value.trim().replace(/^@/, "");
        if (!to || to === github) return view();
        scheduleSave.flush();
        await saving;
        try {
          const result = await api.post(`/members/${encodeURIComponent(github)}/rename`, { to, force });
          sessionStorage.setItem(`crafting.renamed.${to.toLowerCase()}`, JSON.stringify([...new Set([...renamedFiles(github), ...result.files])]));
          const posts = result.files.filter((file) => file.startsWith("src/content/blog/")).length;
          toast(`已改成 @${to}${posts ? `，并更新了 ${posts} 篇文章的作者` : ""}。头像和仓库数据要在“任务”里刷新 GitHub 数据。`);
          await refreshOverview();
          location.hash = `#/members/${encodeURIComponent(to)}`;
        } catch (error) {
          if (error.code === "github_not_found" && window.confirm(`${error.message}\n\n仍然改成 @${to}？`)) return submit(true);
          problem.textContent = error.message;
          problem.hidden = false;
        }
      };
      input.addEventListener("keydown", (event) => event.key === "Enter" && submit());
      box.replaceChildren(
        h("div", { class: "rename-row" }, input, h("button", { type: "button", class: "btn small primary", onclick: () => submit() }, "改名"), h("button", { type: "button", class: "btn ghost small", onclick: view }, "取消")),
        h("p", { class: "field-desc" }, `会一起改：members.json、个人空间文件名、这位成员写的文章的作者。${member.username ? "" : "还没设用户名，所以主页网址也会跟着变。"}`),
        problem,
      );
      input.focus();
      input.select();
    };
    view();
    return box;
  }

  /* ---------------- Keys ---------------- */

  /** Fingerprint card under a key field, from the server (openpgp.js runs there). */
  const describeKeys = debounce(async () => {
    try {
      const described = await api.post("/keys/describe", { pgpKey: member.pgpKey ?? "", sshKeys: sshLines() });
      pgpCard.replaceChildren(...(described.pgp ? [keyCard(described.pgp)] : []));
      sshCard.replaceChildren(...described.ssh.map((key) => keyCard(key)));
    } catch {
      // The card is a convenience; saving reports real problems.
    }
  }, 300);
  const groupFingerprint = (hex) => hex.match(/.{1,4}/g).join(" ");
  const keyCard = (key) =>
    key.error
      ? h("div", { class: `key-card ${key.private ? "danger" : "bad"}` }, icon("close", 14), h("span", {}, key.error))
      : h(
          "div",
          { class: "key-card" },
          h("span", { class: "key-fp mono" }, key.fingerprint.startsWith("SHA256:") ? key.fingerprint : groupFingerprint(key.fingerprint)),
          h("span", { class: "muted" }, key.userIds ? [key.algorithm, key.userIds.join("、"), key.expires ? `${key.expires.slice(0, 10)} 到期` : "不过期", key.revoked ? "已吊销" : null].filter(Boolean).join("，") : [key.type, key.comment].filter(Boolean).join("，")),
        );
  const pgpCard = h("div", { class: "key-cards" });
  const sshCard = h("div", { class: "key-cards" });

  function pgpInput() {
    const area = h("textarea", { class: "input area mono key-area", rows: 4, spellcheck: false, placeholder: "-----BEGIN PGP PUBLIC KEY BLOCK-----", value: member.pgpKey ?? "" });
    area.addEventListener("input", () => {
      // Never write a private key to disk, not even into the working copy.
      if (PRIVATE_KEY.test(area.value)) {
        area.value = member.pgpKey ?? "";
        pgpCard.replaceChildren(keyCard({ error: "贴进来的是私钥，已经清掉了，没有保存。请换成公钥：gpg --armor --export 你的邮箱", private: true }));
        return;
      }
      set("pgpKey", area.value.trim() ? area.value.trim() : null);
      paintKeyUrls();
      describeKeys();
    });
    return h("div", {}, area, pgpCard);
  }

  function sshInput() {
    const area = h("textarea", { class: "input area mono key-area", rows: 2, spellcheck: false, placeholder: "ssh-ed25519 AAAA… 你@电脑", value: sshLines().join("\n") });
    area.addEventListener("input", () => {
      if (PRIVATE_KEY.test(area.value)) {
        area.value = sshLines().join("\n");
        sshCard.replaceChildren(keyCard({ error: "贴进来的是私钥，已经清掉了，没有保存。请换成 .pub 文件里的那一行。", private: true }));
        return;
      }
      const lines = area.value.split("\n").map((line) => line.trim()).filter(Boolean);
      set("sshKeys", lines.length ? lines : null);
      paintKeyUrls();
      describeKeys();
    });
    return h("div", {}, area, sshCard);
  }
  if (member.pgpKey || sshLines().length) describeKeys();

  const suggestions = h("datalist", { id: `fact-labels-${github}` }, FACT_SUGGESTIONS.map((label) => h("option", { value: label })));

  const scroller = h("div", { class: "doc-scroll" });
  scroller.append(
      h(
        "article",
        { class: "doc-column form" },
        h("p", { class: "doc-kicker" }, h("span", {}, "成员"), h("span", { class: "mono muted" }, `/~${slug()}/`), member._sample ? h("span", { class: "meta-chip draft", title: "这里的文字是示例，等本人来写" }, "示例内容") : null),
        add("avatar", { label: "头像", description: "方形最好；上传时会裁成正方形。不设就用 GitHub 头像", input: avatarInput() }),
        add("name", { label: "昵称", description: "主页和文章署名上显示的名字，什么字都行", input: textInput({ value: member.name, placeholder: member.username || github, onInput: (value) => set("name", value.trim()) }) }),
        add("username", { label: "用户名", description: "主页网址 /~用户名/。字母、数字、- 和 _；不填就用 GitHub 用户名", input: usernameInput() }),
        add("github", { label: "GitHub 用户名", description: "用来拉头像、仓库和提交，也是文章作者、个人空间对应的身份", input: githubInput() }),
        add("tagline", { label: "一句话", description: "主页第一屏最显眼的那句话。像在介绍自己，不像简历", input: textArea({ value: member.tagline, rows: 2, onInput: (value) => set("tagline", value.trim()) }) }),
        add("about", { label: "介绍", description: "主页“关于”一节的正文。第一人称，两三句", input: textArea({ value: member.about, rows: 4, onInput: (value) => set("about", value.trim()) }) }),
        h("h2", { class: "section-title" }, "资料", h("span", { class: "muted" }, "自己定字段：身份、所在地、学校……前两项会显示在主页第一屏")),
        add("facts", {
          label: "资料",
          input: arrayField({
            items: member.facts,
            addLabel: "添加一项",
            newItem: () => ({ label: "", value: "" }),
            onChange: () => set("facts", member.facts),
            preview: (fact) => ({ title: fact.label ? `${fact.label}　${fact.value ?? ""}` : "新的一项", subtitle: fact.url }),
            renderItem: (fact, refresh) => {
              const label = textInput({ value: fact.label, placeholder: "例如 学校", onInput: (value) => ((fact.label = value.trim()), set("facts", member.facts), refresh()) });
              label.setAttribute("list", suggestions.id);
              return h(
                "div",
                { class: "item-fields two" },
                h("div", { class: "field" }, h("label", { class: "field-label" }, "名称"), label),
                h("div", { class: "field" }, h("label", { class: "field-label" }, "内容"), textInput({ value: fact.value, onInput: (value) => ((fact.value = value.trim()), set("facts", member.facts), refresh()) })),
                h("div", { class: "field wide" }, h("label", { class: "field-label" }, "链接"), h("p", { class: "field-desc" }, "可选：填了这一项就会变成链接"), textInput({ value: fact.url, mono: true, placeholder: "https://…", onInput: (value) => ((value.trim() ? (fact.url = value.trim()) : delete fact.url), set("facts", member.facts), refresh()) })),
              );
            },
          }),
        }),
        h("h2", { class: "section-title" }, "作品", h("span", { class: "muted" }, "手写的作品排在 GitHub 自动统计的前面")),
        add("works", {
          label: "作品",
          input: arrayField({
            items: member.works,
            addLabel: "添加作品",
            newItem: () => ({ name: "" }),
            onChange: () => set("works", member.works),
            preview: (work) => ({ title: work.name, subtitle: work.role }),
            renderItem: (work, refresh) =>
              h(
                "div",
                { class: "item-fields" },
                ...[
                  ["name", "名字", "作品或项目名"],
                  ["role", "担任", "在其中负责什么"],
                  ["detail", "做了什么", "一句话，具体一点"],
                  ["repo", "仓库", "owner/name，会自动拉 star 和提交"],
                  ["url", "链接", "没有仓库时用"],
                ].map(([key, text, desc]) => h("div", { class: "field" }, h("label", { class: "field-label" }, text), h("p", { class: "field-desc" }, desc), textInput({ value: work[key], mono: key === "repo" || key === "url", onInput: (value) => ((value ? (work[key] = value) : delete work[key]), set("works", member.works), refresh()) }))),
              ),
          }),
        }),
        h("h2", { class: "section-title" }, "链接"),
        add("links", {
          label: "链接",
          input: arrayField({
            items: member.links,
            addLabel: "添加链接",
            newItem: () => ({ label: "", url: "" }),
            onChange: () => set("links", member.links),
            preview: (link) => ({ title: link.label, subtitle: link.url }),
            renderItem: (link, refresh) =>
              h(
                "div",
                { class: "item-fields two" },
                h("div", { class: "field" }, h("label", { class: "field-label" }, "显示文字"), textInput({ value: link.label, onInput: (value) => ((link.label = value), set("links", member.links), refresh()) })),
                h("div", { class: "field" }, h("label", { class: "field-label" }, "地址"), textInput({ value: link.url, mono: true, placeholder: "https:// 或 mailto:", onInput: (value) => ((link.url = value.trim()), set("links", member.links), refresh()) })),
              ),
          }),
        }),
        h("h2", { class: "section-title" }, "公钥", h("span", { class: "muted" }, "别人用来给你发加密信息、核对你的签名")),
        add("pgpKey", { label: "PGP 公钥", description: "gpg --armor --export 你的邮箱 的输出。主页会显示指纹", input: pgpInput() }),
        add("sshKeys", { label: "SSH 公钥", description: "~/.ssh/*.pub 里的整行，一行一把", input: sshInput() }),
        stanceInputs.length ? h("h2", { class: "section-title" }, "站队", h("span", { class: "muted" }, "主页上的几个小问题，可以不答")) : null,
        ...stanceInputs,
        spaceBox,
        suggestions,
      ),
  );
  const element = h("div", { class: "doc" }, scroller, footer, drawer);
  const keyUrls = h("p", { class: "field-desc key-urls" });
  const paintKeyUrls = () => {
    const urls = [member.pgpKey && [`/~${slug()}.asc`, "PGP"], member.pgpKey && [`/~${slug()}.gpg`, "同一把 PGP 公钥，GitHub 式地址"], sshLines().length > 0 && [`/~${slug()}.keys`, "SSH"]]
      .filter(Boolean)
      .map(([path, note]) => h("span", {}, h("a", { class: "mono", href: path, target: "_blank" }, path), `　${note}`));
    keyUrls.replaceChildren(...(urls.length ? [h("strong", { class: "key-urls-title" }, "公开地址"), ...urls] : []));
  };
  paintKeyUrls();
  fields.sshKeys.element.after(keyUrls);
  ["facts", "works", "links"].forEach((key) => fields[key].element.querySelector(".field-head")?.remove());

  renderFooter();
  loadSpace();
  preview.show(`/~${slug()}/`, LABELS);

  return {
    element,
    flush: () => (scheduleSave.flush(), scheduleSpaceSave.flush()),
    isSaving: () => dirty || spaceDirty || Boolean(saving || spaceSaving),
    async leave() {
      scheduleSave.flush();
      scheduleSpaceSave.flush();
      await Promise.all([saving, spaceSaving]);
      return true;
    },
    destroy() {
      scheduleSave.cancel();
      scheduleSpaceSave.cancel();
      spaceMap?.detach();
      spaceEditor?.destroy();
    },
    onEvent(event) {
      if (event.type === "store") renderFooter();
    },
    reveal({ field: name, line, text }) {
      // Clicks in the rendered personal space carry a source line rather than a field.
      if (!name && line != null && spaceMap) return spaceMap.reveal({ line, text });
      const key = name ? name.replace(/^member\./, "").split(".")[0] : line != null ? "space" : null;
      const target = key === "space" ? spaceBox : key === "keys" ? fields.pgpKey?.element : fields[key]?.element;
      if (!target) return;
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      target.querySelector("input, textarea, [role=button]")?.focus();
      target.classList.remove("flash");
      void target.offsetWidth;
      target.classList.add("flash");
    },
  };
}


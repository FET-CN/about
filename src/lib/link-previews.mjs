// Link previews from src/data/link-previews.json (filled by scripts/fetch-link-previews.mjs).
// - A paragraph holding nothing but a bare link becomes a onebox card.
// - Any other link with cached data gets data-preview, which the browser turns into a hover card.
import { linksIn, previewKey } from "./link-keys.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { h } from "hastscript";
import { visit, SKIP } from "unist-util-visit";

const CACHE_FILE = path.join(process.cwd(), "src", "data", "link-previews.json");
const STATE_LABELS = { open: "进行中", closed: "已关闭", merged: "已合并" };

export { previewKey };

/** Read on every render so new previews show up in dev without a restart. */
export function readPreviews() {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8")).links ?? {};
  } catch {
    return {};
  }
}

const textOf = (node) => (node.type === "text" ? node.value : (node.children ?? []).map(textOf).join(""));
const dotDate = (iso) => (iso ? String(iso).slice(0, 10).replaceAll("-", ".") : null);

/** Facts line under the title, as separate spans (no joined meta strings). */
function facts(preview) {
  const items = [];
  if (preview.kind === "github") {
    if (preview.type === "repo") {
      if (preview.stats?.language) items.push(preview.stats.language);
      items.push(`${preview.stats?.stars ?? 0} ${preview.stats?.stars === 1 ? "star" : "stars"}`);
    }
    if (preview.type === "pull" || preview.type === "issue") {
      items.push(`${preview.repo}#${preview.number}`);
      if (preview.author) items.push(`@${preview.author}`);
    }
    if (preview.type === "release") {
      items.push(preview.repo);
      if (preview.createdAt) items.push(dotDate(preview.createdAt));
    }
    if (preview.type === "user") items.push(`@${preview.handle}`, `${preview.stats?.repos ?? 0} 个仓库`);
  }
  if (preview.kind === "x" && preview.handle) items.push(`@${preview.handle}`);
  if (preview.kind === "x" && preview.date) items.push(preview.date);
  return items;
}

function oneboxNode(href, preview) {
  const state = preview.state ? h("span", { className: ["onebox-state", `state-${preview.state}`] }, STATE_LABELS[preview.state] ?? preview.state) : null;
  const siteIcon =
    preview.kind === "page" && preview.favicon
      ? h("img", { className: ["onebox-favicon"], src: preview.favicon, alt: "", loading: "lazy", width: 16, height: 16, onerror: "this.remove()" })
      : null;
  const image =
    preview.image && (preview.kind === "page" || preview.type === "user" || preview.type === "repo")
      ? h("img", { className: ["onebox-image", preview.kind === "page" ? "cover" : "avatar"], src: preview.image, alt: "", loading: "lazy" })
      : null;
  const factList = facts(preview);
  return h("a", { className: ["onebox", `onebox-${preview.kind}`, preview.type ? `onebox-${preview.type}` : null].filter(Boolean), href }, [
    h("span", { className: ["frame"], ariaHidden: "true" }, [h("i"), h("i"), h("i"), h("i")]),
    h("span", { className: ["onebox-body"] }, [
      h("span", { className: ["onebox-site"] }, [siteIcon, preview.site, state].filter(Boolean)),
      h("span", { className: ["onebox-title"] }, preview.kind === "x" ? preview.title : preview.title),
      preview.description ? h("span", { className: ["onebox-desc"] }, preview.description) : null,
      factList.length ? h("span", { className: ["onebox-facts"] }, factList.map((item) => h("span", item))) : null,
    ].filter(Boolean)),
    image,
  ].filter(Boolean));
}

export const rehypeLinkPreviews = () => (tree) => {
  const previews = readPreviews();
  const lookup = (href) => {
    if (!/^https?:\/\//.test(href ?? "")) return null;
    try {
      return previews[previewKey(href)] ?? null;
    } catch {
      return null;
    }
  };

  visit(tree, "element", (node, index, parent) => {
    // Lone bare link → onebox.
    if (node.tagName === "p" && parent && typeof index === "number") {
      const meaningful = node.children.filter((child) => !(child.type === "text" && !child.value.trim()));
      const [only] = meaningful;
      if (meaningful.length === 1 && only.type === "element" && only.tagName === "a") {
        const href = only.properties?.href;
        const preview = lookup(href);
        if (preview && textOf(only).trim().replace(/\/$/, "") === String(href).replace(/\/$/, "")) {
          const card = oneboxNode(href, preview);
          // Keep dev-only source markers (Crafting's preview) on the card that replaces the paragraph.
          if (node.properties?.dataCraftingLine) card.properties.dataCraftingLine = node.properties.dataCraftingLine;
          parent.children[index] = card;
          return SKIP;
        }
      }
    }
    // Inline link → hover preview.
    if (node.tagName === "a" && lookup(node.properties?.href)) {
      node.properties.dataPreview = previewKey(node.properties.href);
    }
  });
};

/** The subset of previews a page needs, for the hover cards. */
export function previewsFor(markdown) {
  const previews = readPreviews();
  const subset = {};
  for (const key of linksIn(markdown)) if (previews[key]) subset[key] = previews[key];
  return subset;
}

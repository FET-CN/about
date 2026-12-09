// The document collections behind /docs/:collection/:id. Each entry knows how to list, summarize,
// create and rename its documents; reading, saving and deleting are shared (documents.mjs).
import { badRequest, notFound } from "./http.mjs";
import { createPost, listPosts, posts, renamePost, summarize } from "./posts.mjs";
import { createSpace, spaceSummary, spaces } from "./spaces.mjs";
import { createPage, listPages, pageSummary, pages, renamePage } from "./pages.mjs";

export const COLLECTIONS = {
  posts: { collection: posts, list: listPosts, summary: summarize, create: (id, body) => createPost({ ...body, id }), rename: renamePost },
  spaces: { collection: spaces, list: () => spaces.list(), summary: spaceSummary, create: createSpace, rename: null },
  pages: { collection: pages, list: listPages, summary: pageSummary, create: createPage, rename: renamePage },
};

/** Collection by kind ("post" | "space" | "page"). */
export const BY_KIND = Object.fromEntries(Object.values(COLLECTIONS).map((entry) => [entry.collection.kind, entry]));

/** `name`: "posts" | "spaces" | "pages" (404 otherwise). */
export function collectionNamed(name) {
  if (!Object.hasOwn(COLLECTIONS, name)) throw notFound(`没有名为 ${name} 的内容集合（可以是 ${Object.keys(COLLECTIONS).join("、")}）。`);
  return COLLECTIONS[name];
}

export function renameIn(entry, id, body) {
  if (!entry.rename) throw badRequest(`${entry.collection.noun}不能改名（它以成员的 GitHub 账号命名）。`, { newId: "不能改名。" });
  return entry.rename(id, body ?? {});
}

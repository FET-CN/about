// Project paths and safe path helpers shared by every module.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CRAFTING_DIR = path.join(ROOT, "crafting");
export const UI_DIR = path.join(CRAFTING_DIR, "ui");
// Runtime state that is not content (check results, task logs, trash): gitignored.
export const STATE_DIR = path.join(ROOT, ".crafting");
export const STATE_FILE = path.join(STATE_DIR, "state.json");
export const TRASH_DIR = path.join(STATE_DIR, "trash");
export const TMP_DIR = path.join(STATE_DIR, "tmp");
// v1 kept its state next to the server; read once as a fallback.
export const LEGACY_STATE_FILE = path.join(CRAFTING_DIR, ".state.json");
export const BLOG_DIR = path.join(ROOT, "src", "content", "blog");
export const SPACES_DIR = path.join(ROOT, "src", "content", "spaces");
export const PAGES_DIR = path.join(ROOT, "src", "content", "pages");
export const DATA_DIR = path.join(ROOT, "src", "data");
export const PUBLIC_DIR = path.join(ROOT, "public");
export const ASSETS_DIR = path.join(PUBLIC_DIR, "assets");
export const BLOG_ASSETS_DIR = path.join(ASSETS_DIR, "blog");
export const SPACE_ASSETS_DIR = path.join(ASSETS_DIR, "spaces");
export const PAGE_ASSETS_DIR = path.join(ASSETS_DIR, "pages");
export const MEMBERS_FILE = path.join(DATA_DIR, "members.json");
export const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");
export const PREVIEWS_FILE = path.join(DATA_DIR, "link-previews.json");

export const POST_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
export const isPostId = (id) => typeof id === "string" && id.length <= 120 && POST_ID_RE.test(id);
// A GitHub login, lower-cased: personal spaces are named after it (src/content/spaces/<login>.md).
export const SPACE_ID_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;
export const isSpaceId = (id) => typeof id === "string" && SPACE_ID_RE.test(id);

/**
 * Resolves `relative` inside `base`; returns null if it would escape `base`
 * (`..`, absolute paths, NUL bytes).
 */
export function safeJoin(base, relative) {
  if (typeof relative !== "string" || relative.includes("\0")) return null;
  const resolved = path.resolve(base, "." + path.sep + relative);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

/** Project-relative path with forward slashes (what the API calls `file`). */
export const toFile = (absolute) => path.relative(ROOT, absolute).split(path.sep).join("/");
export const fromFile = (file) => path.join(ROOT, ...file.split("/"));

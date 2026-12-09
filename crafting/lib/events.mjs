// Server-sent events (GET /_crafting/api/events) fed by the dev server's file watcher and a watcher on .git.
// Events: { type: "changed", kind, id?, file?, origin? }, { type: "git" }, { type: "task", task, line? }.
// kind: "post" | "space" | "page" (id = file name; spaces lower-cased) | "members" | "projects" | "previews" | "github" | "asset" | "other".
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { streamSSE } from "hono/streaming";
import { ROOT, toFile } from "./paths.mjs";
import { isSelfWrite, sha1 } from "./fsutil.mjs";

const HEARTBEAT_MS = 20000;
const DEBOUNCE_MS = 150;
const GIT_DEBOUNCE_MS = 300;
const clients = new Map(); // SSEStreamingApi → ends that stream

export function broadcast(event) {
  const data = JSON.stringify(event);
  for (const stream of clients.keys()) stream.writeSSE({ data }).catch(() => {});
}

/** GET /events (Hono handler). The stream stays open until the browser leaves or the server stops. */
export function eventStream(c) {
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    // Reconnect quickly after a dev server restart.
    await stream.write("retry: 2000\n: connected\n\n");
    await new Promise((resolve) => {
      clients.set(stream, resolve);
      stream.onAbort(resolve);
    });
    clients.delete(stream);
  });
}

const heartbeat = setInterval(() => {
  for (const stream of clients.keys()) stream.write(": heartbeat\n\n");
}, HEARTBEAT_MS);
heartbeat.unref();

/** Ends every open stream (dev server restarting); browsers reconnect on their own. */
export function closeEventStreams() {
  for (const end of clients.values()) end();
  clients.clear();
}

let gitTimer = null;
/** Tells clients that `git status` may have changed (debounced). */
export function notifyGit() {
  clearTimeout(gitTimer);
  gitTimer = setTimeout(() => broadcast({ type: "git" }), GIT_DEBOUNCE_MS);
}

const DATA_KINDS = { "members.json": "members", "projects.json": "projects", "link-previews.json": "previews", "github.json": "github" };
const SCOPES = ["src/content/", "src/data/", "public/assets/"];
const timers = new Map();

async function currentHash(file) {
  try {
    return sha1(await readFile(file));
  } catch {
    return null;
  }
}

// File changes made by Crafting's own git operations (switch, merge, stash) carry origin "git": the UI
// re-renders after those itself, so open views shouldn't treat them as edits made elsewhere.
const GIT_WRITE_GRACE_MS = 2000;
let gitWritesUntil = 0;
export function expectGitWrites() {
  gitWritesUntil = Date.now() + GIT_WRITE_GRACE_MS;
}

function schedule(key, file, event) {
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(async () => {
      timers.delete(key);
      const origin = isSelfWrite(file, await currentHash(file)) ? { origin: "crafting" } : Date.now() < gitWritesUntil ? { origin: "git" } : {};
      broadcast({ type: "changed", ...event, ...origin });
    }, DEBOUNCE_MS),
  );
}

function onFile(absolute) {
  const file = toFile(absolute);
  if (!SCOPES.some((scope) => file.startsWith(scope))) return;
  const name = path.posix.basename(file);
  // Our own temp files (atomic writes) and editor swap files.
  if (name.startsWith(".crafting-") || name.startsWith(".#") || name.endsWith("~")) return;
  notifyGit();
  const post = /^src\/content\/blog\/([^/]+)\.(md|mdx)$/.exec(file);
  if (post) return schedule(`post:${post[1]}`, absolute, { kind: "post", id: post[1], file });
  const space = /^src\/content\/spaces\/([^/]+)\.(md|mdx)$/.exec(file);
  if (space) return schedule(`space:${space[1]}`, absolute, { kind: "space", id: space[1].toLowerCase(), file });
  const page = /^src\/content\/pages\/([^/]+)\.(md|mdx)$/.exec(file);
  if (page) return schedule(`page:${page[1]}`, absolute, { kind: "page", id: page[1], file });
  const data = /^src\/data\/([^/]+)$/.exec(file);
  if (data && DATA_KINDS[data[1]]) return schedule(DATA_KINDS[data[1]], absolute, { kind: DATA_KINDS[data[1]], file });
  if (file.startsWith("public/assets/")) return schedule(`asset:${file}`, absolute, { kind: "asset", file });
  schedule(`other:${file}`, absolute, { kind: "other", file });
}

function watchDir(dir, onChange) {
  try {
    const watcher = watch(dir, (_, filename) => onChange(filename ? String(filename) : null));
    watcher.on("error", () => watcher.close());
    watcher.unref();
    return watcher;
  } catch {
    return null;
  }
}

/**
 * Hooks into the dev server's watcher (it already watches the whole project) and watches
 * .git for commits, checkouts and staging done outside Crafting. Returns a dispose function.
 */
export function startWatchers(viteWatcher, gitDirs = []) {
  const onAll = (_event, file) => {
    if (typeof file === "string" && path.isAbsolute(file) && file.startsWith(ROOT + path.sep)) onFile(file);
  };
  viteWatcher?.on("all", onAll);
  const gitWatchers = gitDirs.map((dir) =>
    watchDir(dir, (filename) => {
      if (filename?.endsWith(".lock")) return;
      notifyGit();
    }),
  );
  return () => {
    viteWatcher?.off("all", onAll);
    for (const watcher of gitWatchers) watcher?.close();
  };
}

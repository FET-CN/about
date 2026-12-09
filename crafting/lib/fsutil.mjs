// File writes that are atomic (temp file + rename) and remembered, so the watcher
// can tell our own writes from an external editor's. Plus per-key async locks.
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, TRASH_DIR } from "./paths.mjs";

export const sha1 = (data) => createHash("sha1").update(data).digest("hex");

const SELF_WRITE_TTL_MS = 5000;
/** absolute path → { hash (null = removed), at } */
const selfWrites = new Map();

export function rememberSelfWrite(file, hash) {
  selfWrites.set(file, { hash, at: Date.now() });
}

/** True if `file` currently has the content (or absence) we last wrote a moment ago. */
export function isSelfWrite(file, currentHash) {
  const entry = selfWrites.get(file);
  if (!entry) return false;
  if (Date.now() - entry.at > SELF_WRITE_TTL_MS) {
    selfWrites.delete(file);
    return false;
  }
  return entry.hash === currentHash;
}

export async function writeFileAtomic(file, content, { remember = true } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  // No .md/.json extension, so neither our watcher nor Astro's content loader picks the temp file up.
  const temp = path.join(path.dirname(file), `.crafting-${randomBytes(4).toString("hex")}.tmp`);
  if (remember) rememberSelfWrite(file, sha1(content));
  try {
    await writeFile(temp, content);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function moveFile(from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  rememberSelfWrite(from, null);
  await rename(from, to);
}

const stamp = () => new Date().toISOString().replace(/:/g, "-");
const trashName = (file) => `${stamp()}-${path.relative(ROOT, file).split(path.sep).join("__")}`;

/** Moves a file into .crafting/trash/ (never unlinks); returns the trash path. */
export async function trashFile(file) {
  const target = path.join(TRASH_DIR, trashName(file));
  await moveFile(file, target);
  return target;
}

/** Keeps a copy of a file in .crafting/trash/ before it gets overwritten. */
export async function backupToTrash(file) {
  const target = path.join(TRASH_DIR, trashName(file));
  await mkdir(TRASH_DIR, { recursive: true });
  await copyFile(file, target);
  return target;
}

const locks = new Map(); // key → tail promise
/** Runs `fn` after every earlier `withLock` call on the same key has finished. */
export function withLock(key, fn) {
  const previous = locks.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

/** Locks several keys at once (sorted, so two callers never wait on each other). */
export function withLocks(keys, fn) {
  const sorted = [...new Set(keys)].sort();
  const step = (index) => (index === sorted.length ? fn() : withLock(sorted[index], () => step(index + 1)));
  return step(0);
}

// .crafting/state.json: last check result per post, last result per task, renames not yet published.
// Local to each machine (gitignored); a broken file is set aside, not fatal.
import { readFileSync, renameSync } from "node:fs";
import { LEGACY_STATE_FILE, STATE_FILE } from "./paths.mjs";
import { writeFileAtomic } from "./fsutil.mjs";

function read(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  return { checks: data.checks ?? {}, tasks: data.tasks ?? {}, renames: data.renames ?? {} };
}

function load() {
  try {
    return read(STATE_FILE);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`crafting: .crafting/state.json 无法读取（${error.message}），已改名为 state.json.broken 并重新开始。`);
      try {
        renameSync(STATE_FILE, `${STATE_FILE}.broken`);
      } catch {
        // ignore
      }
      return { checks: {}, tasks: {}, renames: {} };
    }
  }
  try {
    return read(LEGACY_STATE_FILE);
  } catch {
    return { checks: {}, tasks: {}, renames: {} };
  }
}

export const state = load();

let pending = Promise.resolve();
/** Queues a write of the whole state; writes never interleave. */
export function saveState() {
  pending = pending
    .then(() => writeFileAtomic(STATE_FILE, JSON.stringify(state, null, 2) + "\n", { remember: false }))
    .catch((error) => console.warn(`crafting: 无法保存 .crafting/state.json：${error.message}`));
  return pending;
}

/** Remembers that `to` (project-relative) came from `from`, so review pairs the two as one rename. */
export function recordRename(from, to) {
  const origin = state.renames[from] ?? from;
  delete state.renames[from];
  if (origin !== to) state.renames[to] = origin;
  saveState();
}

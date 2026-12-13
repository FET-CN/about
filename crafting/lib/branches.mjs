// Branches and stashes for Crafting's git client.
// Branch operations act on the whole working tree (that is what a branch is); stashes only ever take
// content files (SCOPE), so code someone is working on in the same checkout is never swept away.
// Every write holds the "git" lock and marks the file changes it causes as git's (see events.mjs).
import * as Git from "./git.mjs";
import { git, gitHttpError } from "./git.mjs";
import { HttpError, badRequest } from "./http.mjs";
import { withLock } from "./fsutil.mjs";
import { expectGitWrites, notifyGit } from "./events.mjs";
import { SCOPE, changeIndex, normalizeFile } from "./review.mjs";

const SEP = "\x1f";

/* ---------------- Reading ---------------- */

const trackText = (track) => {
  const ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
  return { ahead, behind, gone: track.includes("gone") };
};

/** GET /git/branches: local branches (newest first), remote branches without a local copy, and the stash count. */
export async function listBranches() {
  await Git.requireRepo();
  const current = await Git.currentBranch();
  const format = ["%(refname:short)", "%(upstream:short)", "%(upstream:track,nobracket)", "%(objectname:short)", "%(contents:subject)", "%(committerdate:iso-strict)"].join(SEP);
  const [local, remote, merged] = await Promise.all([
    git(["for-each-ref", "--sort=-committerdate", `--format=${format}`, "refs/heads"]),
    git(["for-each-ref", "--sort=-committerdate", `--format=${format}`, "refs/remotes"]),
    (await Git.headHash()) ? git(["for-each-ref", "--merged=HEAD", "--format=%(refname:short)", "refs/heads"]) : { stdout: "" },
  ]);
  const mergedSet = new Set(merged.stdout.split("\n").filter(Boolean));
  const parse = (line) => {
    const [name, upstream, track, hash, subject, date] = line.split(SEP);
    return { name, upstream: upstream || null, ...trackText(track ?? ""), hash, subject, date };
  };
  const branches = local.stdout
    .split("\n")
    .filter(Boolean)
    .map(parse)
    .map((branch) => ({ ...branch, current: branch.name === current, merged: mergedSet.has(branch.name) }));
  const localNames = new Set(branches.map((branch) => branch.name));
  const remotes = remote.stdout
    .split("\n")
    .filter(Boolean)
    .map(parse)
    .filter((branch) => !branch.name.endsWith("/HEAD") && branch.name.includes("/"))
    .map((branch) => ({ ...branch, short: branch.name.slice(branch.name.indexOf("/") + 1) }))
    .filter((branch) => !localNames.has(branch.short));
  return { current, detached: current === null, branches, remotes, stashes: (await stashEntries()).length };
}

/** `git check-ref-format --branch`: the rules git itself uses for branch names. */
async function validBranchName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > 200 || name.startsWith("-")) return false;
  const { code } = await git(["check-ref-format", "--branch", name], { ok: [0, 1, 128] });
  return code === 0;
}

async function branchExists(name) {
  const { code } = await git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`], { ok: [0, 1, 128] });
  return code === 0;
}

/** Content files with changes right now (project-relative). */
async function changedContent() {
  const { entries } = await changeIndex();
  return [...entries].flatMap(([file, entry]) => [file, entry.from].filter(Boolean));
}

/** Files git says a checkout or merge would overwrite (from its error text). */
const overwrittenFiles = (stderr) =>
  [...String(stderr).matchAll(/^\t(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean);

/** Runs a git write under the lock, with its file changes reported as git's rather than as outside edits. */
function gitWrite(what, fn) {
  return withLock("git", async () => {
    expectGitWrites();
    try {
      return await fn();
    } catch (error) {
      throw gitHttpError(error, what);
    } finally {
      expectGitWrites();
      notifyGit();
    }
  });
}

/* ---------------- Branches ---------------- */

/**
 * POST /git/switch { branch, stash? }: checks out a branch (a remote branch gets a local tracking copy).
 * Uncommitted changes come along, as with `git switch`; with `stash: true` content changes are stashed first.
 */
export async function switchBranch({ branch, stash = false } = {}) {
  await Git.requireRepo();
  if (!(await validBranchName(branch))) throw badRequest("分支名不对。", { branch: "格式不对。" });
  return gitWrite("切换分支", async () => {
    let stashed = null;
    if (stash) stashed = await pushStash(await changedContent(), `切换到 ${branch} 前暂存`);
    const result = await git(["switch", "--no-guess", branch], { ok: [0, 1, 128] });
    if (result.code !== 0) {
      // A remote branch: create the local tracking branch.
      const remote = (await git(["for-each-ref", "--format=%(refname:short)", `refs/remotes/*/${branch}`])).stdout.split("\n").filter(Boolean)[0];
      const retry = remote ? await git(["switch", "--track", "-c", branch, remote], { ok: [0, 1, 128] }) : result;
      if (retry.code !== 0) {
        const files = overwrittenFiles(retry.stderr);
        if (stashed) await popStash(stashed.hash).catch(() => {});
        if (files.length || /would be overwritten|local changes/i.test(retry.stderr)) {
          throw new HttpError(409, "would_overwrite", `${branch} 上的这些文件和你没发布的改动冲突，git 拒绝切换：${files.join("、") || "（见详情）"}。可以先暂存改动再切换。`, { files });
        }
        throw new HttpError(500, "git_failed", `切换分支失败：${retry.stderr.split("\n").slice(-4).join("\n")}`);
      }
    }
    return { branch, stashed };
  });
}

/** POST /git/branches { name, from?, switch? }: a new branch from `from` (default: the current commit). */
export async function createBranch({ name, from = null, switch: checkout = true } = {}) {
  await Git.requireRepo();
  if (!(await validBranchName(name))) throw badRequest(`“${name}” 不能当分支名。不能有空格、~ ^ : ? * [ \\，也不能以 / 或 . 结尾。`, { name: "格式不对。" });
  if (await branchExists(name)) throw badRequest(`已经有叫 ${name} 的分支了。`, { name: "重名。" });
  if (!(await Git.headHash())) throw new HttpError(409, "no_commits", "还没有任何提交，先发布一次再建分支。");
  const start = from ? await Git.resolveRev(from) : null;
  if (from && !start) throw badRequest(`找不到 ${from}。`, { from: "不存在。" });
  return gitWrite("新建分支", async () => {
    if (checkout) await git(["switch", "-c", name, ...(start ? [start] : [])]);
    else await git(["branch", name, ...(start ? [start] : [])]);
    return { branch: name, switched: checkout };
  });
}

/** POST /git/branches/rename { name, to } */
export async function renameBranch({ name, to } = {}) {
  await Git.requireRepo();
  if (!(await branchExists(name))) throw badRequest(`没有叫 ${name} 的分支。`);
  if (!(await validBranchName(to))) throw badRequest(`“${to}” 不能当分支名。`, { to: "格式不对。" });
  if (await branchExists(to)) throw badRequest(`已经有叫 ${to} 的分支了。`, { to: "重名。" });
  return gitWrite("分支改名", async () => {
    await git(["branch", "-m", name, to]);
    return { branch: to };
  });
}

/**
 * DELETE /git/branches { name, force? }: refuses the current branch; an unmerged branch needs `force`.
 * Returns the tip hash so the branch can be recreated (`git branch <name> <hash>`).
 */
export async function deleteBranch({ name, force = false } = {}) {
  await Git.requireRepo();
  if (!(await branchExists(name))) throw badRequest(`没有叫 ${name} 的分支。`);
  if ((await Git.currentBranch()) === name) throw badRequest("不能删除当前所在的分支，先切换到别的分支。");
  const hash = (await git(["rev-parse", `refs/heads/${name}`])).stdout.trim();
  return gitWrite("删除分支", async () => {
    const result = await git(["branch", force ? "-D" : "-d", name], { ok: [0, 1] });
    if (result.code !== 0) {
      if (/not fully merged/i.test(result.stderr)) throw new HttpError(409, "not_merged", `${name} 上有还没合并到其他分支的提交，删除后这些提交就找不到了。`, { hash });
      throw new HttpError(500, "git_failed", result.stderr);
    }
    return { branch: name, hash };
  });
}

/**
 * POST /git/merge { branch }: merges `branch` into the current branch. A conflict is never left behind:
 * the merge is aborted and the conflicting files are reported.
 */
export async function mergeBranch({ branch } = {}) {
  await Git.requireRepo();
  const current = await Git.currentBranch();
  if (!current) throw new HttpError(409, "detached_head", "当前不在任何分支上，先切换到要合并进去的分支。");
  if (!(await branchExists(branch)) && !(await Git.resolveRev(branch))) throw badRequest(`没有叫 ${branch} 的分支。`);
  if (branch === current) throw badRequest("不能把分支合并到它自己。");
  if (!(await Git.identity())) throw new HttpError(409, "no_identity", "git 还不知道你是谁：先在终端运行 git config --global user.name 和 user.email。");
  return gitWrite("合并分支", async () => {
    const before = await Git.headHash();
    const result = await git(["merge", "--no-edit", "--no-stat", branch], { ok: [0, 1, 128], detached: true, timeout: 120000 });
    if (result.code === 0) {
      const after = await Git.headHash();
      return { merged: branch, into: current, upToDate: before === after, fastForward: /fast-forward/i.test(result.stdout) };
    }
    const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], { ok: [0, 128] })).stdout.split("\n").filter(Boolean);
    if (conflicts.length || /CONFLICT/.test(result.stdout)) {
      await git(["merge", "--abort"], { ok: [0, 128] });
      throw new HttpError(409, "merge_conflict", `${branch} 和 ${current} 改了同样的地方，自动合并不了，已经撤销这次合并，什么都没变：${conflicts.join("、")}。需要在终端或编辑器里手动合并。`, { files: conflicts });
    }
    const files = overwrittenFiles(result.stderr);
    if (files.length) throw new HttpError(409, "would_overwrite", `合并会覆盖这些没发布的改动：${files.join("、")}。先发布、放弃或暂存它们。`, { files });
    throw new HttpError(500, "git_failed", `合并失败：${(result.stderr || result.stdout).split("\n").slice(-4).join("\n")}`);
  });
}

/* ---------------- Stashes ---------------- */

/** Stash entries, newest first: `{ ref: "stash@{0}", hash, message, date, branch }`. */
async function stashEntries() {
  const { stdout } = await git(["stash", "list", `--format=%gd${SEP}%H${SEP}%gs${SEP}%cI`], { ok: [0, 128] });
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref, hash, subject, date] = line.split(SEP);
      // "On main: message" / "WIP on main: abc123 subject"
      const match = /^(?:WIP )?[Oo]n ([^:]+): (.*)$/.exec(subject);
      return { ref, hash, message: match?.[2] ?? subject, branch: match?.[1] ?? null, date };
    });
}

/** Files in a stash: tracked changes plus untracked files (kept in the stash's third parent). */
async function stashFiles(hash) {
  const info = await Git.requireRepo();
  const [tracked, untracked] = await Promise.all([
    git(["diff", "--name-only", "-z", `${hash}^1`, hash], { ok: [0, 128] }),
    git(["ls-tree", "-r", "--name-only", "-z", `${hash}^3`], { ok: [0, 128] }),
  ]);
  const project = (name) => (name.startsWith(info.prefix) ? name.slice(info.prefix.length) : name);
  return [...new Set([...tracked.stdout.split("\0"), ...untracked.stdout.split("\0")].filter(Boolean).map(project))].sort();
}

/** GET /git/stashes */
export async function listStashes() {
  await Git.requireRepo();
  const entries = await stashEntries();
  return { stashes: await Promise.all(entries.map(async (entry) => ({ ...entry, files: await stashFiles(entry.hash) }))) };
}

/** Stashes `files` (content changes only, untracked included). Caller holds the git lock. */
async function pushStash(files, message) {
  const inScope = files.filter((file) => SCOPE.some((dir) => file.startsWith(`${dir}/`)));
  if (!inScope.length) return null;
  await git(["stash", "push", "--include-untracked", "--quiet", "-m", message, "--", ...inScope]);
  const [entry] = await stashEntries();
  return entry ?? null;
}

/** Applies the stash with this hash and drops it. Caller holds the git lock. */
async function popStash(hash) {
  const entry = (await stashEntries()).find((item) => item.hash === hash);
  if (!entry) throw new HttpError(404, "not_found", "这份暂存已经不在了（可能已经恢复或删除）。");
  // Refuse up front rather than leave conflict markers in someone's post.
  const files = await stashFiles(hash);
  const busy = await Git.statusMap(files);
  const clashing = files.filter((file) => busy.has(file));
  if (clashing.length) throw new HttpError(409, "would_overwrite", `这些文件现在也有没发布的改动，恢复会冲突：${clashing.join("、")}。先发布、放弃或暂存它们，再恢复。`, { files: clashing });
  await git(["stash", "apply", "--quiet", entry.ref]);
  await git(["stash", "drop", "--quiet", entry.ref]);
  return { restored: files };
}

/** POST /git/stashes { files?, message? }: stashes the given changed content files (default: all of them). */
export async function stashChanges({ files, message } = {}) {
  await Git.requireRepo();
  if (!(await Git.headHash())) throw new HttpError(409, "no_commits", "还没有任何提交，没法暂存。先发布一次。");
  const changed = await changedContent();
  const wanted = Array.isArray(files) && files.length ? [...new Set(files.map(normalizeFile))] : changed;
  const unknown = wanted.filter((file) => !changed.includes(file));
  if (unknown.length) throw badRequest(`这些文件没有改动，不用暂存：${unknown.join("、")}`, { files: "包含没有改动的文件。" });
  if (!wanted.length) throw badRequest("没有可以暂存的改动。");
  const text = typeof message === "string" && message.trim() ? message.trim().slice(0, 200) : `暂存 ${wanted.length} 个文件`;
  return gitWrite("暂存改动", async () => ({ stash: await pushStash(wanted, text), files: wanted }));
}

/** POST /git/stashes/restore { hash }: puts a stash's changes back and removes it from the list. */
export const restoreStash = async ({ hash } = {}) => {
  await Git.requireRepo();
  if (typeof hash !== "string" || !/^[0-9a-f]{40,64}$/.test(hash)) throw badRequest("要恢复哪一份暂存？", { hash: "必填。" });
  return gitWrite("恢复暂存", () => popStash(hash));
};

/** DELETE /git/stashes { hash }: throws a stash away (its hash is returned; `git stash apply <hash>` still works until gc). */
export const dropStash = async ({ hash } = {}) => {
  await Git.requireRepo();
  return gitWrite("删除暂存", async () => {
    const entry = (await stashEntries()).find((item) => item.hash === hash);
    if (!entry) throw new HttpError(404, "not_found", "这份暂存已经不在了。");
    await git(["stash", "drop", "--quiet", entry.ref]);
    return { dropped: hash };
  });
};

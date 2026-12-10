// Git CLI access: repository info, status, HEAD versions, history, commit and push.
// Always spawned without a shell; paths go after `--` as literal pathspecs, revisions are
// resolved with --end-of-options, and file paths are project-relative with "/" (API `file`).
import { spawn } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { ROOT, TMP_DIR } from "./paths.mjs";
import { HttpError } from "./http.mjs";

// Hash of the empty tree: lets a repository without commits diff against "nothing".
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const GLOBAL_ARGS = ["--no-pager", "-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "log.showSignature=false"];
const ENV = {
  GIT_TERMINAL_PROMPT: "0",
  // Read-only commands (status, diff) must not rewrite the index behind the user's back.
  GIT_OPTIONAL_LOCKS: "0",
  GIT_LITERAL_PATHSPECS: "1",
  GIT_EDITOR: "true",
  GIT_PAGER: "cat",
};

export class GitError extends Error {
  constructor(message, { exitCode = null, stderr = "", code = "git_failed" } = {}) {
    super(message);
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.code = code;
  }
}

/**
 * Runs git in the project root. Resolves `{ code, stdout, stderr }` when the exit code is in `ok`,
 * rejects with GitError otherwise. `binary: true` keeps stdout a Buffer.
 * `detached: true` runs in its own session (no terminal), so ssh/gpg can't hang on a prompt.
 */
export function git(args, { ok = [0], binary = false, input, env = {}, timeout = 30000, detached = false } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn("git", [...GLOBAL_ARGS, ...args], {
        cwd: ROOT,
        env: { ...process.env, ...ENV, ...env },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        detached: detached && process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      reject(new GitError(`无法运行 git：${error.message}`, { code: "git_missing" }));
      return;
    }
    const out = [];
    const err = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (detached && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }, timeout);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      if (error.code === "ENOENT") reject(new GitError("没有找到 git 命令，请先安装 Git。", { code: "git_missing" }));
      else reject(new GitError(`无法运行 git：${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = binary ? Buffer.concat(out) : Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8").trim();
      if (timedOut) return reject(new GitError(`git ${args[0]} 超过 ${Math.round(timeout / 1000)} 秒没有完成，已中止。`, { stderr, code: "git_timeout" }));
      if (!ok.includes(code))
        return reject(new GitError(stderr.split("\n").slice(-6).join("\n") || `git ${args[0]} 失败（退出码 ${code}）`, { exitCode: code, stderr }));
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

/** Turns a GitError into an API error with a plain-Chinese message. */
export function gitHttpError(error, what = "git 操作") {
  if (error instanceof HttpError) return error;
  if (!(error instanceof GitError)) return error;
  if (/index\.lock|another git process/i.test(error.stderr)) {
    return new HttpError(409, "git_busy", "另一个 git 命令正在运行（.git/index.lock 存在）。等它结束再试；如果没有在运行，删除 .git/index.lock。");
  }
  if (error.code === "git_missing") return new HttpError(503, "git_missing", error.message);
  return new HttpError(500, "git_failed", `${what}失败：${error.message}`, { stderr: error.stderr });
}

// ---------- Repository ----------

const REPO_TTL_MS = 2000;
let repoCache = null; // { at, value }

/**
 * `{ prefix, gitDir, commonDir }` or null when the project is not inside a work tree.
 * `prefix` is the project's path inside the repository ("" when the project is the repo root).
 */
export async function repo() {
  if (repoCache && Date.now() - repoCache.at < REPO_TTL_MS) return repoCache.value;
  let value = null;
  try {
    const { stdout } = await git(["rev-parse", "--is-inside-work-tree", "--show-prefix", "--absolute-git-dir", "--git-common-dir"]);
    const [inside, prefix, gitDir, commonDir] = stdout.split("\n");
    if (inside === "true") value = { prefix, gitDir, commonDir: path.resolve(ROOT, commonDir) };
  } catch (error) {
    if (error.code === "git_missing") value = { missing: true };
  }
  if (value?.missing) value = null;
  repoCache = { at: Date.now(), value };
  return value;
}

export async function requireRepo() {
  const info = await repo();
  if (!info) throw new HttpError(409, "not_repo", "这个项目还不是 git 仓库，无法审阅和发布。在项目目录运行 git init 并提交一次后再试。");
  return info;
}

const repoPath = (info, file) => info.prefix + file;
const projectPath = (info, repoRelative) => (repoRelative.startsWith(info.prefix) ? repoRelative.slice(info.prefix.length) : null);

/** Commit hash of HEAD, or null when there are no commits yet. */
export async function headHash() {
  const { code, stdout } = await git(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1, 128] });
  return code === 0 ? stdout.trim() : null;
}

/** Resolves a user-supplied revision to a commit hash; null if it does not name a commit. */
export async function resolveRev(rev) {
  if (typeof rev !== "string" || !rev || rev.length > 200 || rev.startsWith("-") || /[\0\s]/.test(rev)) return null;
  const { code, stdout } = await git(["rev-parse", "--verify", "-q", "--end-of-options", `${rev}^{commit}`], { ok: [0, 1, 128] });
  return code === 0 ? stdout.trim() : null;
}

const FIELD = "%x1f";
const COMMIT_FORMAT = ["%H", "%h", "%s", "%an", "%ae", "%aI"].join(FIELD);
const parseCommit = (line) => {
  const [hash, shortHash, subject, author, email, date] = line.split("\x1f");
  return { hash, shortHash, subject, author, email, date };
};

export async function commitInfo(rev = "HEAD") {
  const hash = await resolveRev(rev);
  if (!hash) return null;
  const { stdout } = await git(["show", "-s", `--format=${COMMIT_FORMAT}`, hash]);
  return parseCommit(stdout.trim());
}

/** Branch name, or null on a detached HEAD. Works before the first commit too. */
export async function currentBranch() {
  const { code, stdout } = await git(["symbolic-ref", "-q", "--short", "HEAD"], { ok: [0, 1, 128] });
  return code === 0 ? stdout.trim() : null;
}

const config = async (key) => {
  const { code, stdout } = await git(["config", "--get", key], { ok: [0, 1] });
  return code === 0 ? stdout.trim() : null;
};

/** Removes credentials from https://user:token@host/... remote URLs. */
const redactUrl = (url) => url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1");

/**
 * Where a push would go: the branch's upstream, else "origin", else the only remote.
 * `{ name, url, branch, upstream }` (upstream = "origin/main" when tracking is set up) or null.
 */
export async function pushTarget(branch) {
  const { stdout } = await git(["remote"]);
  const remotes = stdout.split("\n").filter(Boolean);
  if (!remotes.length) return null;
  let name = branch ? await config(`branch.${branch}.remote`) : null;
  let mergeRef = branch ? await config(`branch.${branch}.merge`) : null;
  const tracking = Boolean(name && remotes.includes(name) && mergeRef);
  if (!tracking) {
    name = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
    mergeRef = branch ? `refs/heads/${branch}` : null;
  }
  if (!name) return { name: null, url: null, branch: null, upstream: null, ambiguous: remotes };
  const url = await git(["remote", "get-url", name], { ok: [0, 2, 128] }).then((result) => (result.code === 0 ? redactUrl(result.stdout.trim()) : null));
  const remoteBranch = mergeRef?.replace(/^refs\/heads\//, "") ?? null;
  return { name, url, branch: remoteBranch, upstream: tracking ? `${name}/${remoteBranch}` : null };
}

/** `{ ahead, behind }` against the remote-tracking ref (local data only, never fetches). */
async function aheadBehind(target) {
  if (!target?.name || !target.branch) return { ahead: null, behind: null };
  const ref = `refs/remotes/${target.name}/${target.branch}`;
  const exists = await git(["rev-parse", "--verify", "-q", ref], { ok: [0, 1, 128] });
  if (exists.code !== 0) return { ahead: null, behind: null };
  const { stdout } = await git(["rev-list", "--left-right", "--count", `HEAD...${ref}`], { ok: [0, 128] });
  const [ahead, behind] = stdout.trim().split(/\s+/).map(Number);
  return Number.isFinite(ahead) ? { ahead, behind } : { ahead: null, behind: null };
}

/** GET /git */
export async function gitInfo() {
  const empty = { isRepo: false, branch: null, detached: false, remote: null, upstream: null, ahead: null, behind: null, head: null };
  let info;
  try {
    info = await repo();
  } catch {
    info = null;
  }
  if (!info) {
    // Distinguish "git missing" from "not a repository" for the UI's message.
    const missing = await git(["--version"]).then(
      () => false,
      (error) => error.code === "git_missing",
    );
    return { ...empty, error: missing ? "没有找到 git 命令，请先安装 Git。" : "这个项目还不是 git 仓库。" };
  }
  const [branch, head] = await Promise.all([currentBranch(), commitInfo("HEAD")]);
  const detached = branch === null;
  const target = await pushTarget(branch);
  const counts = head ? await aheadBehind(target) : { ahead: null, behind: null };
  return {
    isRepo: true,
    branch,
    detached,
    remote: target?.name ? { name: target.name, url: target.url } : null,
    upstream: target?.upstream ?? null,
    ...counts,
    head: head ? { hash: head.hash, shortHash: head.shortHash, subject: head.subject, date: head.date, author: head.author } : null,
  };
}

// ---------- Status and contents ----------

/**
 * Changes against HEAD under `dirs` (project-relative). Map file → "modified" | "added" | "deleted" | "untracked".
 * Renames are not detected here (see review.mjs), so a moved file is deleted + untracked.
 */
export async function statusMap(dirs) {
  const info = await requireRepo();
  const { stdout } = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules", "--", ...dirs]);
  const map = new Map();
  for (const record of stdout.split("\0")) {
    if (record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    const file = projectPath(info, record.slice(3));
    if (file === null || file.endsWith("/")) continue;
    let status;
    if (x === "?" && y === "?") status = "untracked";
    else if (x === "!") continue;
    else if (x === "A") status = y === "D" ? null : "added";
    else if (x === "D" || y === "D") status = "deleted";
    else status = "modified";
    if (status) map.set(file, status);
  }
  return map;
}

/** File content at `rev` (default HEAD) as a Buffer, or null if it did not exist there. */
export async function showFile(file, rev = "HEAD") {
  const info = await requireRepo();
  const hash = rev === "HEAD" ? await headHash() : await resolveRev(rev);
  if (!hash) return null;
  const { code, stdout } = await git(["cat-file", "blob", `${hash}:${repoPath(info, file)}`], { ok: [0, 128], binary: true });
  return code === 0 ? stdout : null;
}

/** Blob ids at HEAD for tracked `files`. Map file → oid. */
export async function headBlobIds(files) {
  const info = await requireRepo();
  const map = new Map();
  if (!files.length || !(await headHash())) return map;
  const { stdout } = await git(["ls-tree", "-z", "--full-tree", "HEAD", "--", ...files.map((file) => repoPath(info, file))]);
  for (const record of stdout.split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(record);
    const file = match && projectPath(info, match[2]);
    if (file !== null && match) map.set(file, match[1]);
  }
  return map;
}

/** Blob ids the worktree files would get (same filters as `git add`). Map file → oid. */
export async function worktreeBlobIds(files) {
  const map = new Map();
  if (!files.length) return map;
  // A file can vanish between `git status` and here; then just don't pair anything.
  const result = await git(["hash-object", "--", ...files]).catch(() => null);
  result?.stdout
    .split("\n")
    .filter(Boolean)
    .forEach((oid, index) => map.set(files[index], oid));
  return map;
}

/** Commits touching `file` (following renames), newest first: `[{ hash, shortHash, subject, author, email, date, file }]`. */
export async function fileHistory(file, { limit = 100 } = {}) {
  const info = await requireRepo();
  if (!(await headHash())) return [];
  const { stdout } = await git(["log", "--follow", `-n${limit}`, `--format=%x1e${COMMIT_FORMAT}`, "--name-only", "-z", "--", repoPath(info, file)]);
  const entries = [];
  for (const block of stdout.split("\x1e")) {
    if (!block.trim()) continue;
    const [header, ...rest] = block.split("\0");
    const names = rest.map((name) => name.replace(/^\n/, "")).filter(Boolean);
    const commit = parseCommit(header.replace(/\n$/, ""));
    entries.push({ ...commit, file: names.length ? (projectPath(info, names.at(-1)) ?? names.at(-1)) : file });
  }
  return entries;
}

/** Unified diff text (git's format) of `file` vs `base` (HEAD, or the empty tree before the first commit). */
export async function diffTracked(files, base) {
  const { stdout } = await git(["diff", "--no-color", "--no-ext-diff", "--find-renames", base, "--", ...files]);
  return stdout;
}

export async function diffUntracked(file) {
  const { stdout } = await git(["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", file], { ok: [0, 1] });
  return stdout;
}

/**
 * Diff of an uncommitted rename (old path deleted, new path untracked) with git's rename detection.
 * The new path is marked intent-to-add in a throwaway copy of the index; the real index is untouched.
 */
export async function diffRename(from, file, base) {
  await requireRepo();
  const { stdout: indexPath } = await git(["rev-parse", "--git-path", "index"]);
  await mkdir(TMP_DIR, { recursive: true });
  const temp = path.join(TMP_DIR, `index-${randomBytes(4).toString("hex")}`);
  try {
    await copyFile(path.resolve(ROOT, indexPath.trim()), temp).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    const env = { GIT_INDEX_FILE: temp };
    await git(["add", "--intent-to-add", "--", file], { env });
    const { stdout } = await git(["diff", "--no-color", "--no-ext-diff", "--find-renames", base, "--", from, file], { env });
    return stdout;
  } finally {
    await rm(temp, { force: true });
    await rm(`${temp}.lock`, { force: true });
  }
}

// ---------- Writes (callers hold the "git" lock) ----------

/** Restores `files` (tracked at HEAD) in both index and worktree. */
export async function restoreFromHead(files) {
  await git(["restore", "--source=HEAD", "--staged", "--worktree", "--", ...files]);
}

/** Drops `files` from the index only (used for added-but-uncommitted files that move to the trash). */
export async function unstage(files) {
  await git(["rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...files]);
}

export async function identity() {
  const { code, stdout } = await git(["var", "GIT_AUTHOR_IDENT"], { ok: [0, 128] });
  return code === 0 ? stdout.trim() : null;
}

/**
 * Commits exactly `files` (worktree contents), whatever else is staged or modified.
 * `untracked` must be the subset of files git does not know yet; they are added first.
 */
export async function commitOnly(files, untracked, message) {
  if (untracked.length) await git(["add", "--", ...untracked]);
  try {
    await git(["commit", "--only", "--quiet", "--no-edit", "--cleanup=whitespace", "-m", message, "--", ...files], { detached: true, timeout: 120000 });
  } catch (error) {
    // Leave the index as we found it.
    if (untracked.length) await unstage(untracked).catch(() => {});
    throw error;
  }
  return commitInfo("HEAD");
}

/** Files changed by commit `hash` (project-relative). */
export async function commitFiles(hash) {
  const info = await requireRepo();
  const { stdout } = await git(["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", "--no-renames", hash]);
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((name) => projectPath(info, name) ?? name);
}

/** Pushes HEAD to its push target. Never throws for push problems: `{ pushed, pushError }`. */
export async function pushHead() {
  const branch = await currentBranch();
  if (!branch) return { pushed: false, pushError: "当前不在任何分支上（detached HEAD），无法推送。切换到一个分支后再推送。" };
  let target;
  try {
    target = await pushTarget(branch);
  } catch (error) {
    return { pushed: false, pushError: `无法读取远端设置：${error.message}` };
  }
  if (!target) return { pushed: false, pushError: "没有配置远端仓库（git remote），提交只保存在本机。" };
  if (!target.name)
    return {
      pushed: false,
      pushError: `有多个远端（${target.ambiguous.join("、")}），而当前分支没有设置上游，不知道推送到哪里。先运行 git push -u <远端> ${branch}。`,
    };
  const args = ["push", "--porcelain"];
  if (!target.upstream) args.push("--set-upstream");
  args.push(target.name, `HEAD:refs/heads/${target.branch}`);
  try {
    await git(args, { detached: true, timeout: 90000 });
    return { pushed: true, pushError: null, remote: target.name };
  } catch (error) {
    const text = error.stderr || error.message;
    let hint = "";
    if (/rejected|non-fast-forward|fetch first/i.test(text)) hint = "远端有本机没有的提交，先在终端里 git pull（或 git pull --rebase）再推送。";
    else if (/could not resolve host|network|timed out|unable to access|connection/i.test(text))
      hint = "连不上远端，可能没有联网。提交已保存在本机，联网后再推送。";
    else if (/permission denied|authentication|could not read from remote/i.test(text)) hint = "远端拒绝了身份验证，检查 SSH key 或凭据。";
    else if (error.code === "git_timeout") hint = "推送超时。提交已保存在本机，稍后再试。";
    return { pushed: false, pushError: `${hint ? `${hint}\n` : ""}${text.split("\n").slice(-6).join("\n")}`.trim(), remote: target.name };
  }
}

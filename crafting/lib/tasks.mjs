// Task runner (previews / github / build). Children run in their own process group,
// so stopping the dev server can take down npx and everything under it.
import { execFile, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { ROOT } from "./paths.mjs";
import { HttpError, notFound } from "./http.mjs";
import { broadcast } from "./events.mjs";
import { state, saveState } from "./state.mjs";

const LOG_LIMIT = 400;
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const DEFINITIONS = {
  previews: { label: "抓取新链接的预览", command: [process.execPath, "scripts/fetch-link-previews.mjs"], token: true, writes: "previews" },
  previewsAll: { label: "重新抓取全部链接预览", command: [process.execPath, "scripts/fetch-link-previews.mjs", "--refresh"], token: true, writes: "previews" },
  github: { label: "刷新 GitHub 数据", command: [process.execPath, "scripts/fetch-github.mjs"], token: true, writes: "github" },
  build: { label: "试构建", command: [npx, "astro", "build"] },
};

const blank = (name) => ({ name, label: DEFINITIONS[name].label, state: "idle", startedAt: null, endedAt: null, exitCode: null, log: [] });

/** name → TaskState; survives restarts via .crafting/state.json. */
const tasks = new Map();
for (const name of Object.keys(DEFINITIONS)) {
  const saved = state.tasks[name];
  const task = { ...blank(name), ...(saved ?? {}), name, label: DEFINITIONS[name].label };
  if (!Array.isArray(task.log)) task.log = [];
  if (task.state === "running") {
    // The server stopped while this ran; the child went down with it.
    task.state = "failed";
    task.endedAt ??= new Date().toISOString();
    task.log.push("（开发服务器重启，上次运行被中断）");
  }
  tasks.set(name, task);
}

const children = new Map(); // name → ChildProcess
let shuttingDown = false;

const publicTask = ({ log, ...rest }) => rest;
export const taskState = (name) => ({ ...tasks.get(name), log: [...tasks.get(name).log] });
export const allTasks = () => [...tasks.keys()].map(taskState);
export const getTask = (name) => tasks.get(name);

function persist(name) {
  state.tasks[name] = taskState(name);
  saveState();
}

function update(name, changes) {
  Object.assign(tasks.get(name), changes);
  broadcast({ type: "task", task: publicTask(tasks.get(name)) });
  persist(name);
}

function log(name, line) {
  // Astro prints JSON log records when stdout is not a terminal; keep only the message text.
  if (line.startsWith("{") && line.includes('"message"')) {
    try {
      const record = JSON.parse(line);
      if (typeof record.message === "string") {
        for (const part of record.message.split("\n")) if (part.trim()) log(name, stripVTControlCharacters(part));
        return;
      }
    } catch {
      // Not JSON after all; log as is.
    }
  }
  const task = tasks.get(name);
  task.log.push(line);
  if (task.log.length > LOG_LIMIT) task.log.splice(0, task.log.length - LOG_LIMIT);
  broadcast({ type: "task", task: publicTask(task), line });
}

/** Splits a child's stdout/stderr into lines (also on bare \r, which spinners use). */
function pipeLines(name, stream) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += stripVTControlCharacters(chunk);
    const parts = buffer.split(/\r\n|\n|\r/);
    buffer = parts.pop();
    for (const part of parts) if (part.trim()) log(name, part);
  });
  stream.on("end", () => {
    if (buffer.trim()) log(name, buffer);
    buffer = "";
  });
}

/** GITHUB_TOKEN, else `gh auth token`, else none (scripts fall back to anonymous limits). */
function githubToken() {
  if (process.env.GITHUB_TOKEN) return Promise.resolve({ token: process.env.GITHUB_TOKEN, from: "环境变量 GITHUB_TOKEN" });
  return new Promise((resolve) => {
    execFile("gh", ["auth", "token"], { timeout: 5000 }, (error, stdout) => {
      const token = !error && stdout.trim();
      resolve(token ? { token, from: "gh auth token" } : { token: null, from: null });
    });
  });
}

function startChild(name, command, env) {
  const [file, ...args] = command;
  const child = spawn(file, args, {
    cwd: ROOT,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  children.set(name, child);
  pipeLines(name, child.stdout);
  pipeLines(name, child.stderr);
  return child;
}

export async function runTask(name) {
  const definition = DEFINITIONS[name];
  if (!definition) throw notFound(`没有名为 ${name} 的任务。`);
  const task = tasks.get(name);
  if (task.state === "running") throw new HttpError(409, "running", `“${task.label}”正在运行，等它结束再试。`);
  // Two tasks writing the same file would overwrite each other's results.
  const clash = definition.writes && [...tasks.values()].find((other) => other.state === "running" && DEFINITIONS[other.name].writes === definition.writes);
  if (clash) throw new HttpError(409, "running", `“${clash.label}”正在运行，等它结束再试。`);

  task.log = [];
  update(name, { state: "running", startedAt: new Date().toISOString(), endedAt: null, exitCode: null });
  const env = {};
  if (definition.token) {
    const { token, from } = await githubToken();
    if (token) {
      env.GITHUB_TOKEN = token;
      log(name, `使用 GitHub 令牌（来自 ${from}）。`);
    } else log(name, "没有找到 GitHub 令牌（未设置 GITHUB_TOKEN，也没有可用的 gh），按匿名限额运行，可能会被限流。");
  }
  log(name, `$ ${definition.command.map((part) => (part === process.execPath ? "node" : part)).join(" ")}`);

  let child;
  try {
    child = startChild(name, definition.command, env);
  } catch (error) {
    log(name, `无法启动：${error.message}`);
    update(name, { state: "failed", endedAt: new Date().toISOString(), exitCode: null });
    return taskState(name);
  }
  child.on("error", (error) => {
    log(name, `无法启动：${error.message}`);
    children.delete(name);
    if (tasks.get(name).state === "running") update(name, { state: "failed", endedAt: new Date().toISOString(), exitCode: null });
  });
  child.on("close", (code, signal) => {
    children.delete(name);
    if (tasks.get(name).state !== "running") return;
    if (shuttingDown) log(name, "开发服务器退出，任务被中止。");
    else if (signal) log(name, `被信号 ${signal} 终止。`);
    update(name, { state: code === 0 ? "ok" : "failed", endedAt: new Date().toISOString(), exitCode: code });
  });
  return taskState(name);
}

/** Kills every child we started (whole process group). Safe to call more than once. */
export function stopChildren(signal = "SIGTERM") {
  shuttingDown = true;
  for (const child of children.values()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch {
      // Already gone.
    }
  }
  return children.size;
}

/** Waits up to `ms` for children to exit after stopChildren(). */
export function waitForChildren(ms) {
  const pending = [...children.values()].filter((child) => child.exitCode === null && child.signalCode === null);
  if (!pending.length) return Promise.resolve();
  return Promise.race([
    Promise.all(pending.map((child) => new Promise((resolve) => child.once("close", resolve)))),
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
}

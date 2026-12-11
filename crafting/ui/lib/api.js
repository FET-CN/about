// API client and the live store (overview, git status, change list), kept fresh by server-sent events.

const BASE = "/_crafting/api";

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `请求失败（${status}）`);
    this.status = status;
    this.code = body?.error;
    this.fields = body?.fields ?? {};
    this.body = body;
  }
}

async function request(method, path, data, headers = {}) {
  const isBlob = data instanceof Blob;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: data === undefined ? headers : { ...(isBlob ? {} : { "content-type": "application/json" }), ...headers },
    body: data === undefined ? undefined : isBlob ? data : JSON.stringify(data),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { message: text };
  }
  if (!response.ok) throw new ApiError(response.status, body);
  return body;
}

export const api = {
  get: (path) => request("GET", path),
  put: (path, data) => request("PUT", path, data),
  post: (path, data = {}, headers) => request("POST", path, data, headers),
  del: (path) => request("DELETE", path),
};

/* ---------------- Store ---------------- */

const listeners = new Set();
export const store = {
  overview: null,
  git: null,
  changes: [],
  tasks: new Map(),
};

/** Subscribe to store updates and raw server events. Returns an unsubscribe function. */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const emit = (event) => listeners.forEach((listener) => listener(event));

export async function refreshOverview() {
  store.overview = await api.get("/overview");
  for (const task of store.overview.tasks ?? []) store.tasks.set(task.name, task);
  emit({ type: "store", part: "overview" });
  return store.overview;
}

export async function refreshGit() {
  const [git, changes] = await Promise.all([api.get("/git").catch(() => null), api.get("/changes").catch(() => [])]);
  store.git = git;
  store.changes = Array.isArray(changes) ? changes : changes?.changes ?? [];
  emit({ type: "store", part: "git" });
  return store.changes;
}

/** Change status for a file path ("modified", "added", …) or "clean". */
export const statusOf = (file) => store.changes.find((change) => change.file === file)?.status ?? "clean";

let refreshTimer = null;
const refreshSoon = () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshOverview().catch(() => {});
    refreshGit().catch(() => {});
  }, 250);
};

export function connectEvents() {
  const source = new EventSource(`${BASE}/events`);
  source.onmessage = (message) => {
    let event;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (event.type === "task" && event.task) {
      const known = store.tasks.get(event.task.name) ?? { log: [] };
      const log = event.line != null ? [...(known.log ?? []), event.line].slice(-400) : event.task.log ?? known.log;
      store.tasks.set(event.task.name, { ...known, ...event.task, log });
    }
    if (event.type === "changed" || event.type === "git") refreshSoon();
    emit(event);
  };
  source.addEventListener("open", refreshSoon);
}

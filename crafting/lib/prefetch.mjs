// Prefetched external content: what the site shows from elsewhere, cached in src/data so builds stay offline.
// - Link previews (src/data/link-previews.json): every external link in posts, spaces and pages.
// - GitHub data (src/data/github.json): members' profiles and contributions, project stats.
// GET /prefetch reports what's missing or old, so it can be fetched explicitly before publishing.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { linksIn } from "../../src/lib/link-keys.mjs";
import { BLOG_DIR, DATA_DIR, PAGES_DIR, SPACES_DIR, toFile } from "./paths.mjs";
import { readMembers, readPreviewCache, readProjects } from "./data.mjs";
import { taskState } from "./tasks.mjs";
import { changeIndex, kindOf } from "./review.mjs";
import * as Git from "./git.mjs";

const STALE_DAYS = 30;
const DAY_MS = 86400000;

async function contentFiles() {
  const files = [];
  for (const dir of [BLOG_DIR, SPACES_DIR, PAGES_DIR]) {
    const names = await readdir(dir, { recursive: true }).catch(() => []);
    files.push(...names.filter((name) => /\.mdx?$/.test(name)).map((name) => path.join(dir, name)));
  }
  return files;
}

async function readGithubData() {
  try {
    return JSON.parse(await readFile(path.join(DATA_DIR, "github.json"), "utf8"));
  } catch {
    return null;
  }
}

const pickTask = ({ name, label, state, startedAt, endedAt, exitCode }) => ({ name, label, state, startedAt, endedAt, exitCode });

/** GET /prefetch */
export async function prefetchStatus() {
  const changed = (await Git.repo()) ? new Set((await changeIndex()).entries.keys()) : new Set();
  const [files, cache, github, { members }, { projects }] = await Promise.all([contentFiles(), readPreviewCache(), readGithubData(), readMembers(), readProjects()]);

  // Link → the documents that use it.
  const links = new Map();
  for (const absolute of files) {
    const file = toFile(absolute);
    const { kind, id } = kindOf(file);
    for (const url of linksIn(await readFile(absolute, "utf8"))) {
      const entry = links.get(url) ?? { url, documents: [], changed: false };
      entry.documents.push({ file, kind, id });
      entry.changed ||= changed.has(file);
      links.set(url, entry);
    }
  }
  const now = Date.now();
  const missing = [...links.values()].filter((link) => !cache[link.url]).sort((a, b) => Number(b.changed) - Number(a.changed));
  const stale = [...links.keys()].filter((url) => cache[url]?.fetchedAt && now - Date.parse(cache[url].fetchedAt) > STALE_DAYS * DAY_MS);
  const unused = Object.keys(cache).filter((url) => !links.has(url));

  const githubMembers = new Set(Object.keys(github?.members ?? {}).map((login) => login.toLowerCase()));
  const githubProjects = new Set(Object.keys(github?.projects ?? {}).map((repo) => repo.toLowerCase()));

  return {
    previews: {
      total: links.size,
      cached: links.size - missing.length,
      missing,
      stale: stale.length,
      staleDays: STALE_DAYS,
      unused: unused.length,
      tasks: [pickTask(taskState("previews")), pickTask(taskState("previewsAll"))],
    },
    github: {
      fetchedAt: github?.fetchedAt ?? null,
      missingMembers: members.map((member) => member.github).filter((login) => login && !githubMembers.has(login.toLowerCase())),
      missingProjects: projects.map((project) => project.repo).filter((repo) => repo && !githubProjects.has(repo.toLowerCase())),
      tasks: [pickTask(taskState("github"))],
    },
  };
}

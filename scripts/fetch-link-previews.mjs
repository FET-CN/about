#!/usr/bin/env node
// Collects every external link in posts, personal spaces and pages and caches preview data for it in
// src/data/link-previews.json. The Markdown pipeline turns cached links into onebox cards
// (a link alone on its line) and hover previews (inline links).
//
// Usage:
//   GITHUB_TOKEN=$(gh auth token) node scripts/fetch-link-previews.mjs            # only new links
//   GITHUB_TOKEN=$(gh auth token) node scripts/fetch-link-previews.mjs --refresh  # refetch all
//
// Supported: GitHub repos, users, issues, pull requests and releases (GitHub API);
// X / Twitter posts (public oEmbed); any other page (Open Graph / <title> / meta description).

import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { linksIn } from "../src/lib/link-keys.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Every collection rendered with the Markdown pipeline: posts, personal spaces, static pages.
const contentDirs = ["blog", "spaces", "pages"].map((name) => path.join(root, "src", "content", name));
const outFile = path.join(root, "src", "data", "link-previews.json");
const refresh = process.argv.includes("--refresh");
const token = process.env.GITHUB_TOKEN;
const TIMEOUT_MS = 10000;
const USER_AGENT = "Mozilla/5.0 (compatible; flowecho-site-builder/1.0; +https://flowecho.org)";


async function request(url, { json = true, headers = {} } = {}) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, ...headers }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return json ? response.json() : response.text();
}

const github = (endpoint) =>
  request(`https://api.github.com/${endpoint}`, {
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });

async function previewGithub(url) {
  const [owner, repo, kind, ...rest] = url.pathname.split("/").filter(Boolean);
  const base = { kind: "github", site: "GitHub", url: url.toString() };
  if (!repo) {
    const user = await github(`users/${owner}`);
    return { ...base, type: "user", title: user.name || user.login, handle: user.login, description: user.bio, image: user.avatar_url, stats: { repos: user.public_repos, followers: user.followers } };
  }
  if ((kind === "issues" || kind === "pull") && rest[0]) {
    const number = rest[0];
    const issue = await github(`repos/${owner}/${repo}/issues/${number}`);
    const pull = issue.pull_request ? await github(`repos/${owner}/${repo}/pulls/${number}`) : null;
    const state = pull?.merged_at ? "merged" : issue.state;
    return {
      ...base,
      type: pull ? "pull" : "issue",
      title: issue.title,
      repo: `${owner}/${repo}`,
      number: issue.number,
      state,
      author: issue.user?.login,
      createdAt: issue.created_at,
      description: (issue.body ?? "").replace(/<[^>]+>|!\[[^\]]*\]\([^)]*\)|[#*`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 200) || null,
    };
  }
  if (kind === "releases" && rest[0] === "tag" && rest[1]) {
    const release = await github(`repos/${owner}/${repo}/releases/tags/${encodeURIComponent(rest[1])}`);
    return { ...base, type: "release", title: release.name || release.tag_name, repo: `${owner}/${repo}`, tag: release.tag_name, author: release.author?.login, createdAt: release.published_at };
  }
  const data = await github(`repos/${owner}/${repo}`);
  return {
    ...base,
    type: "repo",
    title: data.full_name,
    description: data.description,
    image: data.owner?.avatar_url,
    stats: { stars: data.stargazers_count, forks: data.forks_count, language: data.language },
  };
}

async function previewX(url) {
  const data = await request(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(url.toString())}`);
  // The oEmbed HTML is a blockquote: <p>text</p>&mdash; Name (@handle) <a>date</a>
  const text = decode((data.html.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")) ?? "";
  const date = data.html.match(/<a [^>]*>([^<]+)<\/a>\s*<\/blockquote>/)?.[1] ?? null;
  return { kind: "x", site: "X", url: url.toString(), title: data.author_name, handle: data.author_url?.split("/").pop(), description: text, date };
}

const NAMED_ENTITIES = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", middot: "·", laquo: "«", raquo: "»" };
const decode = (value) =>
  value
    ?.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (entity, name) => NAMED_ENTITIES[name.toLowerCase()] ?? entity)
    .trim() || null;

async function previewPage(url) {
  const html = await request(url.toString(), { json: false, headers: { Accept: "text/html" } });
  const head = html.slice(0, 200000);
  const meta = (name) =>
    decode(
      head.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i"))?.[1] ??
        head.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i"))?.[1],
    );
  const absolute = (value) => (value ? new URL(value, url).toString() : null);
  const icon = head.match(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)["']/i)?.[1] ?? head.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["'][^"']*icon[^"']*["']/i)?.[1] ?? "/favicon.ico";
  return {
    kind: "page",
    url: url.toString(),
    site: meta("og:site_name") ?? url.hostname.replace(/^www\./, ""),
    title: meta("og:title") ?? meta("twitter:title") ?? decode(head.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]) ?? url.hostname,
    description: meta("og:description") ?? meta("twitter:description") ?? meta("description"),
    image: absolute(meta("og:image") ?? meta("twitter:image")),
    favicon: absolute(icon),
  };
}

function previewFor(href) {
  const url = new URL(href);
  const host = url.hostname.replace(/^www\./, "");
  if (host === "github.com" && url.pathname.split("/").filter(Boolean).length >= 1) return previewGithub(url);
  if ((host === "x.com" || host === "twitter.com") && /\/status\/\d+/.test(url.pathname)) return previewX(url);
  return previewPage(url);
}

async function collectLinks() {
  const files = [];
  for (const dir of contentDirs) {
    const names = await readdir(dir, { recursive: true }).catch((error) => (error.code === "ENOENT" ? [] : Promise.reject(error)));
    files.push(...names.filter((file) => /\.mdx?$/.test(file)).map((file) => path.join(dir, file)));
  }
  const links = new Set();
  for (const file of files) for (const key of linksIn(await readFile(file, "utf8"))) links.add(key);
  return [...links];
}

let cache = { links: {} };
try {
  cache = JSON.parse(await readFile(outFile, "utf8"));
} catch {
  // First run.
}

const links = await collectLinks();
let fetched = 0;
let failed = 0;
for (const key of links) {
  if (!refresh && cache.links[key]) continue;
  try {
    cache.links[key] = { ...(await previewFor(key)), fetchedAt: new Date().toISOString() };
    fetched += 1;
  } catch (error) {
    failed += 1;
    console.warn(`skip ${key}: ${error.message}`);
  }
}
// Drop entries no post links to any more.
for (const key of Object.keys(cache.links)) if (!links.includes(key)) delete cache.links[key];

await writeFile(outFile, JSON.stringify({ links: cache.links }, null, 2) + "\n");
console.log(`${links.length} links, ${fetched} fetched, ${failed} failed → src/data/link-previews.json`);

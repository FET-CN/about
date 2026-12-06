#!/usr/bin/env node
// Pulls public GitHub data for every member and project into src/data/github.json (read by the Astro build).
// Usage: GITHUB_TOKEN=$(gh auth token) node scripts/fetch-github.mjs
// Without a token GitHub allows 60 requests/hour, which is enough for a handful of members.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir = path.join(root, "src", "data");
const token = process.env.GITHUB_TOKEN;
const ACTIVITY_LIMIT = 30;
const README_MAX_CHARS = 6000;

async function github(endpoint, { raw = false, optional = false } = {}) {
  const response = await fetch(`https://api.github.com/${endpoint}`, {
    headers: {
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "User-Agent": "flowecho-site-builder",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (response.status === 404 && optional) return null;
  // Contributor stats for an empty repo come back as 204.
  if (response.status === 204) return [];
  if (!response.ok) {
    throw new Error(`GitHub ${response.status} for ${endpoint}: ${await response.text()}`);
  }
  return raw ? response.text() : response.json();
}

const readJson = async (file) => JSON.parse(await readFile(path.join(dataDir, file), "utf8"));

const { members } = await readJson("members.json");
const { orgs, projects } = await readJson("projects.json");
const logins = members.map((member) => member.github);
const loginKey = (login) => login.toLowerCase();

// Every non-fork repo in the orgs counts as "the organization's work".
const orgRepos = (
  await Promise.all(orgs.map((org) => github(`orgs/${org}/repos?per_page=100&type=public`)))
)
  .flat()
  .filter((repo) => !repo.fork);
const orgRepoNames = new Set(orgRepos.map((repo) => repo.full_name.toLowerCase()));

const contributionsByLogin = new Map(logins.map((login) => [loginKey(login), []]));
for (const repo of orgRepos) {
  const contributors = (await github(`repos/${repo.full_name}/contributors?per_page=100`, { optional: true })) ?? [];
  for (const contributor of contributors) {
    const list = contributionsByLogin.get(loginKey(contributor.login ?? ""));
    if (list) list.push({ repo: repo.full_name, commits: contributor.contributions });
  }
}

const projectStats = {};
const releasesByLogin = new Map(logins.map((login) => [loginKey(login), []]));
for (const project of projects.filter((item) => item.repo)) {
  const repo = await github(`repos/${project.repo}`);
  const releases = (await github(`repos/${project.repo}/releases?per_page=20`, { optional: true })) ?? [];
  const published = releases.filter((release) => !release.draft);
  projectStats[project.repo] = {
    description: repo.description,
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    openIssues: repo.open_issues_count,
    language: repo.language,
    license: repo.license?.spdx_id ?? null,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
    latestRelease: published[0]
      ? { tag: published[0].tag_name, publishedAt: published[0].published_at, url: published[0].html_url }
      : null,
    releaseCount: published.length,
  };
  for (const release of published) {
    releasesByLogin.get(loginKey(release.author?.login ?? ""))?.push({
      repo: project.repo,
      tag: release.tag_name,
      publishedAt: release.published_at,
      url: release.html_url,
    });
  }
}

function describeEvent(event) {
  const payload = event.payload ?? {};
  switch (event.type) {
    case "PushEvent": {
      const branch = (payload.ref ?? "").replace("refs/heads/", "");
      const message = payload.commits?.at(-1)?.message?.split("\n")[0];
      return { kind: "push", text: message ?? `推送到 ${branch}`, count: payload.size ?? payload.commits?.length ?? null };
    }
    // Public events often omit titles and html URLs; `number` lets us look them up afterwards.
    case "PullRequestEvent":
      return { kind: "pr", action: payload.action, number: payload.number ?? payload.pull_request?.number, text: payload.pull_request?.title, url: payload.pull_request?.html_url };
    case "IssuesEvent":
      return { kind: "issue", action: payload.action, number: payload.issue?.number, text: payload.issue?.title, url: payload.issue?.html_url };
    case "IssueCommentEvent":
      return { kind: "comment", number: payload.issue?.number, text: payload.issue?.title, url: payload.comment?.html_url ?? payload.issue?.html_url };
    case "ReleaseEvent":
      return { kind: "release", text: payload.release?.tag_name, url: payload.release?.html_url };
    case "CreateEvent":
      return { kind: "create", text: `${payload.ref_type} ${payload.ref ?? ""}`.trim() };
    case "PullRequestReviewEvent":
      return { kind: "review", number: payload.pull_request?.number, text: payload.pull_request?.title, url: payload.review?.html_url };
    default:
      return null;
  }
}

// Fills missing titles/URLs of PR and issue events (one request per distinct issue, cached).
const issueCache = new Map();
async function completeIssueEvent(entry) {
  if (!entry.number || (entry.text && entry.url)) return entry;
  const key = `${entry.repo}#${entry.number}`;
  if (!issueCache.has(key)) issueCache.set(key, github(`repos/${entry.repo}/issues/${entry.number}`, { optional: true }));
  const issue = await issueCache.get(key);
  return issue ? { ...entry, text: entry.text ?? issue.title, url: entry.url ?? issue.html_url } : entry;
}

const orgQualifier = orgs.map((org) => `org:${org}`).join("+");
const memberData = {};
for (const login of logins) {
  const user = await github(`users/${login}`);
  const readme = await github(`repos/${login}/${login}/readme`, { raw: true, optional: true });
  const events = (await github(`users/${login}/events/public?per_page=100`, { optional: true })) ?? [];
  const authored = await github(`search/issues?q=author:${login}+${orgQualifier}&sort=created&order=desc&per_page=50`);

  const activity = events
    .filter((event) => orgRepoNames.has(event.repo.name.toLowerCase()))
    .map((event) => {
      const described = describeEvent(event);
      return described && { ...described, repo: event.repo.name, at: event.created_at };
    })
    .filter(Boolean)
    .slice(0, ACTIVITY_LIMIT);
  const completedActivity = await Promise.all(activity.map(completeIssueEvent));

  const toItem = (item) => ({
    title: item.title,
    url: item.html_url,
    repo: item.repository_url.split("/repos/")[1],
    state: item.pull_request?.merged_at ? "merged" : item.state,
    createdAt: item.created_at,
  });

  memberData[loginKey(login)] = {
    login: user.login,
    name: user.name,
    avatar: user.avatar_url,
    bio: user.bio,
    location: user.location,
    blog: user.blog || null,
    twitter: user.twitter_username,
    githubUrl: user.html_url,
    githubSince: user.created_at,
    publicRepos: user.public_repos,
    followers: user.followers,
    readme: readme ? readme.slice(0, README_MAX_CHARS) : null,
    contributions: contributionsByLogin.get(loginKey(login)).sort((a, b) => b.commits - a.commits),
    pullRequests: authored.items.filter((item) => item.pull_request).map(toItem),
    issues: authored.items.filter((item) => !item.pull_request).map(toItem),
    releases: releasesByLogin.get(loginKey(login)),
    activity: completedActivity,
  };
}

// Basic facts for every org repo, so pages can describe repos that are not listed in projects.json.
const repoFacts = Object.fromEntries(
  orgRepos.map((repo) => [repo.full_name, { description: repo.description, language: repo.language, stars: repo.stargazers_count, url: repo.html_url }]),
);

const output = { fetchedAt: new Date().toISOString(), orgs, projects: projectStats, repos: repoFacts, members: memberData };
await writeFile(path.join(dataDir, "github.json"), JSON.stringify(output, null, 2) + "\n");
console.log(`Wrote data for ${logins.length} members and ${Object.keys(projectStats).length} projects.`);

// Build-time data: merges hand-edited files (members.json, projects.json) with
// GitHub data fetched by scripts/fetch-github.mjs (github.json), plus blog posts.
import { getCollection, type CollectionEntry } from "astro:content";
import membersFile from "../data/members.json";
import projectsFile from "../data/projects.json";
import github from "../data/github.json";
import { describePgpKey, describeSshKey, sshKeyLines } from "./keys.mjs";

type Contribution = { repo: string; commits: number };
type Release = { repo: string; tag: string; publishedAt: string; url: string };
export type Fact = { label: string; value: string; url?: string };
type Authored = { title: string; url: string; repo: string; state: string; createdAt: string };

export type Work = { name: string; role?: string; detail?: string; repo?: string; url?: string };
export type Link = { label: string; url: string };
export type Stance = { id: string; question: string; options?: string[]; answer: string };

export interface Member {
  github: string;
  /** Chosen URL name (/~username/); the GitHub login when unset. */
  username?: string;
  slug: string;
  sample: boolean;
  displayName: string;
  fullName: string | null;
  tagline: string | null;
  /** The member's own fields, in order (身份, 所在地, anything else they add). */
  facts: Fact[];
  /** First fact's value, for short labels (cards, lists). */
  title: string | null;
  about: string | null;
  stances: Stance[];
  works: Work[];
  links: Link[];
  avatar: string;
  /** True when the member uploaded their own avatar (not GitHub's). */
  customAvatar: boolean;
  /** OpenPGP public key (served at /~slug.asc) and SSH keys (/~slug.keys), as described by src/lib/keys.mjs. */
  pgp: PgpKey | null;
  ssh: SshKey[];
  bio: string | null;
  blog: string | null;
  githubUrl: string;
  contributions: Contribution[];
  pullRequests: Authored[];
  issues: Authored[];
  releases: Release[];
  totalCommits: number;
}

export interface Project {
  name: string;
  summary: string;
  url: string;
  repo?: string;
  icon?: string;
  iconBg?: string;
  image?: string;
  accent: string;
  featured?: boolean;
  iconUrl: string | null;
  imageUrl: string | null;
  stats: (typeof github.projects)[keyof typeof github.projects] | null;
}

const asset = (file?: string) => (file ? `/assets/${file}` : null);
const githubMembers = github.members as Record<string, any>;
const githubProjects = github.projects as Record<string, Project["stats"]>;
export const repoFacts = (github as any).repos as Record<string, { description: string | null; language: string | null; stars: number; url: string }>;

export const memberSlug = (member: { username?: string | null; github: string }) => (member.username || member.github).toLowerCase();
export const memberHref = (member: { slug: string }) => `/~${member.slug}/`;

type PgpKey = { fingerprint: string; keyId: string; userIds: string[]; created: string; expires: string | null; revoked: boolean; algorithm: string; armored: string };
type SshKey = { type: string; fingerprint: string; comment: string | null; line: string };

// Keys are parsed once at build time; a broken key is left out (Crafting's checks catch it before publishing).
const describedKeys = new Map<string, { pgp: PgpKey | null; ssh: SshKey[] }>(
  await Promise.all(
    membersFile.members.map(async (custom: any) => {
      const pgp = custom.pgpKey ? await describePgpKey(custom.pgpKey) : null;
      const ssh = sshKeyLines(custom.sshKeys).map(describeSshKey).filter((key: any) => !key.error);
      return [custom.github, { pgp: pgp && !pgp.error ? (pgp as PgpKey) : null, ssh: ssh as SshKey[] }] as const;
    }),
  ),
);

export const members: Member[] = membersFile.members.map((custom: any) => {
  const gh = githubMembers[custom.github.toLowerCase()] ?? {};
  const stances: Stance[] = membersFile.stanceQuestions
    .filter((question) => custom.stances?.[question.id])
    .map((question: any) => ({ ...question, answer: custom.stances[question.id] }));
  const contributions: Contribution[] = gh.contributions ?? [];
  return {
    github: custom.github,
    username: custom.username,
    slug: memberSlug(custom),
    sample: Boolean(custom._sample),
    displayName: custom.name || custom.username || gh.name || custom.github,
    // GitHub's name only when it adds something beyond the nickname / username / login.
    fullName:
      gh.name && ![custom.name, custom.username, custom.github].some((value) => value && value.toLowerCase() === gh.name.toLowerCase()) ? gh.name : null,
    tagline: custom.tagline ?? null,
    facts: (custom.facts ?? []).filter((fact: Fact) => fact?.label && fact?.value),
    title: custom.facts?.[0]?.value ?? null,
    about: custom.about ?? null,
    stances,
    works: custom.works ?? [],
    links: custom.links ?? [],
    avatar: custom.avatar || gh.avatar || `https://github.com/${custom.github}.png`,
    customAvatar: Boolean(custom.avatar),
    ...describedKeys.get(custom.github)!,
    bio: gh.bio ?? null,
    blog: gh.blog ?? null,
    githubUrl: gh.githubUrl ?? `https://github.com/${custom.github}`,
    contributions,
    pullRequests: gh.pullRequests ?? [],
    issues: gh.issues ?? [],
    releases: gh.releases ?? [],
    totalCommits: contributions.reduce((sum, item) => sum + item.commits, 0),
  };
});

export const projects: Project[] = projectsFile.projects.map((project: any) => ({
  ...project,
  iconUrl: asset(project.icon),
  imageUrl: asset(project.image),
  stats: project.repo ? githubProjects[project.repo] ?? null : null,
}));

export const projectForRepo = (repo: string) => projects.find((project) => project.repo === repo);
export const repoShortName = (fullName: string) => fullName.split("/")[1];

/** GitHub avatars accept ?s= for a larger render; uploaded ones are used as they are. */
export const avatarAt = (url: string, size: number) => (/^https:\/\/(avatars\.githubusercontent\.com|github\.com)\//.test(url) ? `${url}${url.includes("?") ? "&" : "?"}s=${size}` : url);

export const starsLabel = (count: number) => `${count} ${count === 1 ? "star" : "stars"}`;
export const pad = (value: number) => String(value).padStart(2, "0");
export const dotDate = (date: Date | string) => (typeof date === "string" ? date : date.toISOString()).slice(0, 10).replaceAll("-", ".");

/* ---------------- Blog ---------------- */

export type Post = CollectionEntry<"blog"> & { author: Member | null; href: string; minutes: number };

/** Published posts, newest first, each joined to its author. */
export async function getPosts(): Promise<Post[]> {
  const entries = await getCollection("blog", (entry) => import.meta.env.DEV || !entry.data.draft);
  return entries
    .map((entry) => {
      // Rough CJK-aware reading time: ~400 characters a minute.
      const characters = (entry.body ?? "").replace(/<[^>]+>|[#*`>\-\[\]()!]/g, "").replace(/\s+/g, "").length;
      return {
        ...entry,
        author: members.find((member) => member.github.toLowerCase() === entry.data.author.toLowerCase()) ?? null,
        href: `/blog/${entry.id}/`,
        minutes: Math.max(1, Math.round(characters / 400)),
      };
    })
    .sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

/** Posts for the blog list and home page. */
export const listedPosts = (posts: Post[]) => posts.filter((post) => post.data.visibility === "public");
/** Posts shown on a member's own page: public ones plus those published to the profile only. */
export const profilePosts = (posts: Post[], member: Member) =>
  posts.filter((post) => post.author === member && post.data.visibility !== "unlisted");

/* ---------------- Member page helpers ---------------- */

export interface WorkCard {
  name: string;
  role?: string;
  detail?: string;
  url: string | null;
  accent?: string;
  icon?: string | null;
  iconBg?: string;
}

const MAX_WORKS = 6;

/** Hand-picked works first, then the repos the member committed to most. */
export function collectWorks(member: Member): WorkCard[] {
  const lookup = (repo?: string, name?: string) => projects.find((project) => (repo && project.repo === repo) || project.name === name);
  const picked = member.works.map((work) => {
    const project = lookup(work.repo, work.name);
    return {
      name: work.name,
      role: work.role,
      detail: work.detail,
      url: work.url ?? project?.url ?? (work.repo ? `https://github.com/${work.repo}` : null),
      accent: project?.accent,
      icon: project?.iconUrl,
      iconBg: project?.iconBg,
    };
  });
  const pickedRepos = new Set(member.works.map((work) => work.repo).filter(Boolean));
  const fromCommits = member.contributions
    .filter((item) => !pickedRepos.has(item.repo))
    .map((item) => {
      const project = lookup(item.repo);
      const facts = repoFacts[item.repo];
      return {
        name: project?.name ?? repoShortName(item.repo),
        role: `${item.commits} 次提交`,
        detail: project?.summary ?? facts?.description ?? undefined,
        url: project?.url ?? facts?.url ?? `https://github.com/${item.repo}`,
        accent: project?.accent,
        icon: project?.iconUrl,
        iconBg: project?.iconBg,
      };
    });
  return [...picked, ...fromCommits].slice(0, MAX_WORKS);
}

/** The member's record as numbers; zeros are left out. */
export function figures(member: Member): Array<[number, string]> {
  const list: Array<[number, string]> = [
    [member.totalCommits, "次提交"],
    [member.contributions.length, "个仓库"],
    [member.pullRequests.length, "个 PR"],
    [member.releases.length, "个版本"],
  ];
  return list.filter(([value]) => value > 0);
}

/* ---------------- Static pages ---------------- */

/** Slugs a static page may not take (they are real routes). */
export const RESERVED_PAGE_SLUGS = new Set(["blog", "assets", "404", "_crafting"]);

/** Static pages, drafts only in dev. */
export async function getPages() {
  const { getCollection } = await import("astro:content");
  return (await getCollection("pages", (entry) => import.meta.env.DEV || !entry.data.draft)).filter((entry) => !RESERVED_PAGE_SLUGS.has(entry.id) && !/^[~_]/.test(entry.id));
}

/** Pages linked from the footer, in their order. */
export async function footerPages() {
  return (await getPages()).filter((page) => page.data.footer).sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99) || a.data.title.localeCompare(b.data.title, "zh"));
}

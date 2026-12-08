import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// Blog posts: Markdown files in src/content/blog. The file name is the URL (/blog/<file-name>/).
const blog = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/blog" }),
  schema: z.object({
    title: z.string(),
    /** GitHub login of the member who wrote it (must exist in src/data/members.json). */
    author: z.string(),
    date: z.coerce.date(),
    summary: z.string().optional(),
    cover: z.string().optional(),
    /** Where it was first published, if anywhere. */
    source: z.string().url().optional(),
    tags: z.array(z.string()).default([]),
    /**
     * Who can find it: "public" — blog list, home page and the author's page;
     * "profile" — only on the author's page; "unlisted" — nowhere, reachable by URL only.
     */
    visibility: z.enum(["public", "profile", "unlisted"]).default("public"),
    draft: z.boolean().default(false),
  }),
});

// A member's personal space: optional longer content on their page (src/content/spaces/<github login>.md).
const spaces = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/spaces" }),
  schema: z.object({
    /** Heading of the section on the member page. */
    title: z.string().default("个人空间"),
  }),
});

// Static pages (Security, Copying, …): src/content/pages/<slug>.md, served at /<slug>/.
const pages = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/pages" }),
  schema: z.object({
    title: z.string(),
    /** One line under the title; also the page's meta description. */
    description: z.string().optional(),
    /** When the content last changed in substance (shown as "最后更新"). */
    updated: z.coerce.date().optional(),
    /** Link it from the site footer. */
    footer: z.boolean().default(false),
    /** Footer order, smallest first. */
    order: z.number().optional(),
    draft: z.boolean().default(false),
  }),
});

export const collections = { blog, spaces, pages };

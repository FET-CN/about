// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import { unified } from "@astrojs/markdown-remark";
import { markdownOptions, shikiConfig } from "./src/lib/markdown.mjs";
import crafting from "./crafting/integration.mjs";

export default defineConfig({
  site: "https://flowecho.org",
  trailingSlash: "ignore",
  // Members live at /~nickname; Astro builds them as /~nickname/index.html.
  build: { format: "directory" },
  devToolbar: { enabled: false },
  // ClientRouter navigations: every internal link is fetched as soon as it scrolls into view, so
  // navigating never waits on the network.
  prefetch: { prefetchAll: true, defaultStrategy: "viewport" },
  // Crafting (local CMS) is mounted by `astro dev` only, at /_crafting/.
  integrations: [mdx(), crafting()],
  markdown: {
    // remark/rehype pipeline so .md and .mdx share the same plugins (MDX inherits this processor).
    processor: unified(markdownOptions),
    shikiConfig,
  },
  server: { host: true, port: 4321 },
  // Let the dev server answer through a tunnel (e.g. trycloudflare) for remote previews.
  vite: { server: { allowedHosts: true } },
});

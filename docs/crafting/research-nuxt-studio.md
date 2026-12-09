# Nuxt Studio: why its UI, UX and DX work, and what "Crafting" should take from it

Research date: 2026-12-13. Sources: the `nuxt-content/nuxt-studio` repo (cloned at `c03cbd7`, v1.8.2 released 2026-11-13; local copy in `/tmp/flowecho-audit/src-nuxt-studio/repo`), its docs (nuxt.studio), NuxtLabs blog posts, frames taken from the official demo video, GitHub issues, and InfoQ's write-up of Reddit feedback. Frames and screenshots are in `/tmp/flowecho-audit/nuxt-studio-media/` (`frames/demo_0*.png`, `frames/t40.png`, `video-thumbnail.jpg`, `visual-markdown-editor.png`, `json-yml-forms.png`, `form-hints.png`).

---

## 0. Status: there are two Nuxt Studios

| | Hosted nuxt.studio (2023 to 2025) | Open-source `nuxt-studio` module (Nov 2025 onward) |
|---|---|---|
| Where it runs | A SaaS web app. You import a GitHub repo, then edit next to a preview of your **deployed** site | **Inside your own Nuxt app**, as an overlay on the real site, at `/_studio` or from a floating button |
| Preview | Nuxt Content's `preview.api: 'https://api.nuxt.studio'` plus a `/__preview.json` metadata endpoint. The site ran in preview mode and pulled draft content from Studio's API. A deployed URL was required ([Studio v2 post](https://content.nuxt.com/blog/studio-v2), [Content v3 tweet](https://x.com/nuxtstudio/status/1879952112874106886)) | No iframe. The editor is a shadow-DOM custom element on the live page, and the page body shifts right ([`host.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/module/src/runtime/host.ts)) |
| Publishing | Commit to GitHub. Paid team features. Google login for non-technical editors. "Notion-like editor with collaboration" | Commit to GitHub or GitLab through the API from the browser, then CI/CD deploys. No PR flow yet ([#366](https://github.com/nuxt-content/nuxt-studio/issues/366)) |
| Local | Did not work locally. You had to push before Studio could see changes ([MasteringNuxt](https://masteringnuxt.com/blog/whats-changing-in-nuxt-studio)) | **Dev mode edits local files directly**, with no auth and no git |
| Status | Shut down. nuxt.studio is now the module's docs, and subscriptions were cancelled ([studio-oss](https://content.nuxt.com/blog/studio-oss): "Nuxt Studio is dead, long live Nuxt Studio") | MIT, alpha on [2025-11-04](https://content.nuxt.com/blog/studio-module-alpha), stable at the end of 2025, v1.8.2 now. About 750 stars and about 72K downloads ([nuxt.com/modules/studio](https://nuxt.com/modules/studio)). One main maintainer (larbish, i.e. Baptiste Leproux) |

The hosted product failed as a business and was folded into Vercel's open-source strategy. The module is what "succeeded", and it succeeded through distribution: it ships with Docus and Nuxt UI templates, and it is free. It is not universally loved. Section 6 covers the complaints. Copy the *ideas* below, not the whole product.

---

## 1. The mental model: "the site is the CMS"

1. **No separate admin, no iframe.** Studio's Vue app is compiled as a custom element (`defineCustomElement(App, { shadowRoot: true })`, [`main.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/main.ts)) and injected into the page it edits. When it opens, it sets `body[data-expand-sidebar]` and injects `margin-left: <width>px; transition: margin .2s ease`. It also walks every `position: fixed` element and offsets its `left` so the site's own fixed nav is not covered ([`utils/sidebar.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/module/src/runtime/utils/sidebar.ts)). The real site stays fully interactive to the right. Clicking links navigates the real router.
2. **Files are the database.** You edit `content/**/*.md|yml|json`. Studio shows a file tree (directories, then files) mirroring `content/`, with a breadcrumb `Content › blog › ai-assistant`. The final output is always plain Markdown/MDC, YAML or JSON in git ([docs: content](https://nuxt.studio/content)).
3. **The page and the editor follow each other.** On every route change the editor selects the file behind the current route (`documentTree.selectByRoute(to)`, [`useStudio.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/composables/useStudio.ts)). A footer toggle (`i-lucide-arrow-left-right`, tooltips "Link editor and preview" / "Unlink editor and preview") turns this off. Selecting a file in the tree navigates the site the other way.
4. **"What is on this page?" detection.** Nuxt Content's renderer stamps `data-content-id` on its wrapper. Studio scans for it (`detectActives`). If exactly one document is on screen, the floating button grows an **"Edit this page"** pill. **Double-clicking anything inside a `[data-content-id]`** opens that file ([`host.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/module/src/runtime/host.ts), `dblclick` listener).
5. **Drafts (production only).** Each edit becomes a draft item `{fsPath, status: created|updated|deleted|pristine, original, modified, remoteFile, version, conflict}` in IndexedDB ([`types/draft.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/types/draft.ts)). Drafts are merged into the browser-side SQLite (WASM) copy of the content DB, so the whole site renders the draft state. "Drafts are stored only in your browser. They're not shared between editors or devices" ([alpha post](https://content.nuxt.com/blog/studio-module-alpha)).
6. **Review, then publish, as a tiny git client.** A "Review" button in the header shows a count badge and is solid when there are drafts, soft/disabled when there are none. Review lists changes grouped **Created / Updated / Deleted**, each a card that expands into a Monaco diff with `hideUnchangedRegions`. The header becomes `[←] [commit message……] [✓ Publish]`. Esc goes back. One commit is made through the GitHub/GitLab API. The success screen says *"Waiting for deployment…"* and polls the app manifest id, then switches to *"Deployment complete"* with a Reload button ([`HeaderReview.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/header/HeaderReview.vue), [`pages/success.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/pages/success.vue)).
7. **Dev mode has no drafts.** Every edit is PUT (debounced 100 ms) to `/__nuxt_studio/dev/content/<path>` and written to disk. Nuxt Content's HMR (`nuxt-content:update`) re-renders the page. External edits from your IDE flow back into the editor *unless the editor is focused on that file*, which avoids clobbering the cursor ([`host.dev.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/module/src/runtime/host.dev.ts)). The footer just says **"Using local filesystem"**. Publishing is "your usual tools (IDE, CLI, GitHub Desktop)". **This dev mode is the closest analogue to Crafting.**

---

## 2. The editors

### 2.1 Notion-like Markdown editor (TipTap/ProseMirror via Nuxt UI `UEditor`)
- **Stack:** TipTap 3 wrapped by Nuxt UI's `UEditor`, `UEditorToolbar` (layout `bubble`), `UEditorDragHandle`, `UEditorSuggestionMenu` and `UEditorEmojiMenu` ([`ContentEditorTipTap.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/content/editor/ContentEditorTipTap.vue)). The pipeline is Markdown → **comark** AST (`[tag, attrs, ...children]`) → TipTap JSON, and back on every `onUpdate` ([`comarkToTiptap.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/utils/tiptap/comarkToTiptap.ts) and `tiptapToComark.ts`, about 550 lines each).
- **Placeholder:** "Write, type '/' for commands..."
- **Slash menu** ([`utils/tiptap/editor.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/utils/tiptap/editor.ts)) has labelled groups:
  - **Style:** Paragraph, H1 to H4, bullet list, ordered list, blockquote, code block, bold, italic, strike, code
  - **Insert:** Image, Video, Horizontal Rule, Table
  - **Components:** every component in the project, auto-discovered via `nuxt-component-meta`, icon-mapped (`i-lucide-box` fallback), and optionally in custom groups
  - The menu can be filtered with `studio.editor.commands.exclude`, and the item limit is configurable.
- **Bubble toolbar** on selection: undo/redo | heading ▾, list ▾, quote, code block | B I S `<>` link, span-style, (AI ✨). It is a dark-on-light floating pill of icon-only buttons (visible in `visual-markdown-editor.png`).
- **Drag handle** (`i-lucide-grip-vertical`) left of every block, nested inside component slots too. Its menu: *Turn into ▸*, *Reset formatting*, *Duplicate*, *Copy to clipboard*, *Move up/down*, *Insert before/after*, *Delete*. Table grips handle rows and columns.
- **Other input:** `:` + name inserts emoji. Double-Enter escapes the current slot. Optional AI ghost-text completion (Tab to accept, Esc to dismiss, ⌘J to trigger) and selection transforms (Fix / Improve / Simplify / Translate) with accept/decline.

### 2.2 How MDC components look in the editor (important)
The editor **does not render components visually**. The live page next to it does that. A component is a quiet structural block ([`TiptapExtensionElement.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/tiptap/extension/TiptapExtensionElement.vue)):
- **Header row:** chevron, then the name in `text-xs font-mono` (e.g. `Page Hero`, `Callout`, `Button`), then a count badge `5 props`. On hover it gets a faint border and `bg-muted/50`, and three ghost icon buttons fade in: **+ add slot**, **sliders: edit props** (popover), **trash**.
- **Slots:** indented `ml-5` with a **2px dashed left border**. Each has a mono uppercase label `# DEFAULT ▾` / `# TITLE ▾` / `# DESCRIPTION ▾` / `# LINKS ▾`, which is a select to rename or switch slots, plus a trash icon. Slot content is ordinary rich text, so you type straight into a hero headline.
- **Props popover** (frame `t40.png`): a titled card **"Page Hero properties"** in mono, then a compact two-column grid of label and control: Headline, Title, Description (inputs with "Enter headline…" placeholders), Links "0 items · Edit array", Orientation (select: horizontal / vertical ✓), Reverse (switch), Class. In the demo, picking *vertical* re-lays the real hero on the right instantly. In the Callout popover, changing Color secondary → warning → success recolors the real callout live. Icon props open a searchable Iconify grid.
- **Component metadata:** `defineStudioMeta<Props>({ props: { cover: { label, description, input: 'media' }, internal: { hidden: true } }, slots: { title: { label: 'Author headline' } } })` inside the component (v1.8.2, [AuthorCard.vue](https://github.com/nuxt-content/nuxt-studio/blob/main/playground/docus/app/components/content/AuthorCard.vue)). **The component author ships its own editing UI hints.**

### 2.3 Frontmatter and data files: forms generated from the schema
- **Frontmatter is the first node of the document:** a collapsible "**Page Settings**" row (chevron, label, gear icon, 2px left rule). Expanded, it is a **resizable** panel (100 to 500 px, default 270) with a dashed left border and `bg-muted/30`, holding the schema form ([`TiptapExtensionFrontmatter.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/tiptap/extension/TiptapExtensionFrontmatter.vue)). It is collapsed by default, so writing comes first and metadata second.
- **The form is generated from the same Zod schema the site uses** (`content.config.ts`) via JSON Schema ([`utils/form.ts`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/utils/form.ts)). The mapping:

  | Schema type | Input |
  |---|---|
  | string | text |
  | date | date picker |
  | number | number |
  | boolean | switch |
  | enum | select |
  | string[] | badge list |
  | object[] | accordion of sub-forms |
  | nested object | collapsible section with an "N properties" badge |

  Internal keys (`id, stem, extension, path, meta, body`) are hidden.
- **`.editor()` Zod extension:** `{ input: 'media'|'icon'|'textarea', label, description, tooltip, iconLibraries, hidden }` ([docs](https://nuxt.studio/content)). Labels are `text-xs font-semibold tracking-tight`, the description is `text-[10px] text-muted` *between* label and input, and the tooltip is a `circle-help` icon. The media input shows a 40 px thumbnail and a path field with a search icon (`form-hints.png`).
- **Data files (YAML/JSON)** use the same form full-height. The weak spot is visible in `json-yml-forms.png`: arrays of objects show as "Items 1 / Items 2". Better labels arrived later ([#395](https://github.com/nuxt-content/nuxt-studio/issues/395)).

### 2.4 Code mode and debug
- Monaco with an MDC language, slash snippets and component docs on hover. The team itself calls it *"a debug editor we don't want to improve"* ([CLAUDE.md](https://github.com/nuxt-content/nuxt-studio/blob/main/CLAUDE.md)). You switch modes from the ⋮ menu by the breadcrumb ("Use code editor" / "Use visual editor"), and the choice persists globally.
- **Debug mode** (footer switch) shows TipTap JSON ↔ AST ↔ Markdown live. This is very useful for building trust in the round trip.

### 2.5 Media library
A "Media" tab sits next to "Content" (switching slides horizontally, 200 ms). It is a grid of `public/` assets with upload and folders. The picker modal (max-w-5xl) has a search box, a folder tree on the left (200 px), a thumbnail grid on the right (3 to 5 columns) and a count badge. Empty state: `image-off` icon in a dashed box plus "No images available in /folder" ([`ModalMediaPicker.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/shared/ModalMediaPicker.vue)). A service worker serves draft (not yet committed) uploads so they render on the live page before publish.

### 2.6 Round-trip to Markdown (the hardest part, and the main source of bugs)
- Studio serializes; it does not preserve source. The [visual-editor post](https://content.nuxt.com/blog/visual-editor) says the editor "applies predefined Markdown standards" and some constructs may be "approximate[d], simplif[ied], or even omit[ted]".
- The changelog for v1.5 to v1.8 is dominated by round-trip fixes: hard breaks turning into `:br`, code fences wrapped as `::pre`, YAML array props lost, bold-mark accumulation, prop order, slot order.
- In response they built **comark** (a spec'd MDC parser) and a "**Formatting applied to align with MDC syntax standard. [See what's changed]**" banner with a diff and an explicit **Apply formatting** button ([`ComarkFormattingBanner.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/shared/ComarkFormattingBanner.vue)).
- Their own CLAUDE.md has a "five representations of the same markdown" table (raw file / stored AST / TipTap JSON / edited AST / re-rendered string). It warns that TipTap fires `onUpdate` on mount with no edits, so you must compare rendered strings, not trees.

---

## 3. Live preview mechanics

- **Prod:** edit → draft in IndexedDB → `db.upsert` rewrites the row in the browser SQLite → `app:data:refresh` hook → Vue re-renders. No reload, no iframe, scroll is kept. That is why typing in a hero slot updates the headline character by character (demo frames 1 and 2: "Edit your Nuxt website in p." → "…in production.").
- **Dev:** 100 ms debounced PUT → file on disk → Nuxt Content HMR pushes a DB patch → re-render.
- **Known failure modes:** "editor scrolls to top and flickers on every input" ([#383](https://github.com/nuxt-content/nuxt-studio/issues/383)), "Studio breaks HMR" for components ([#288](https://github.com/nuxt-content/nuxt-studio/issues/288)), and Reddit's "sidebar does not always stay in sync with page and editor" ([InfoQ](https://www.infoq.com/news/2026/02/nuxt-studio-cms/)).
- **Visual editing on the page is minimal by design.** There are no click-to-edit outlines or hover overlays. Page → editor is route sync plus double-click on a content wrapper. Editor → page is the instant re-render.
- **Fullscreen editing is the top feature request** (15 👍, [#152](https://github.com/nuxt-content/nuxt-studio/issues/152)): the sidebar suits presentational pages but feels cramped for long docs.

---

## 4. DX: why developers adopt it

1. **One command:** `npx nuxt module add nuxt-studio`, then run `nuxt dev`. A floating button appears bottom-left. No config, no auth, no schema duplication in dev ([setup](https://nuxt.studio/setup)). The console prints a big ASCII "STUDIO DEV" banner.
2. **Zero new modelling.** The collection Zod schema that already types `queryCollection()` drives the forms. Existing Vue components *are* the block library, and `defineStudioMeta` adds labels in the component file itself.
3. **Git stays the source of truth.** Nothing is lost if Studio dies, which was proven when the hosted platform shut down and "deployed sites [were] unaffected".
4. **Production needs real setup:** an OAuth app, env vars, SSR or hybrid hosting (not GitHub Pages), and a repo config. CI env vars (Vercel/Netlify) are auto-detected for the repo fields. This is the main friction, along with a past secret-leak bug ([#139](https://github.com/nuxt-content/nuxt-studio/issues/139)).
5. **Escape hatches:** code mode, debug mode, "Open on GitHub" per file, and a link to the repo/branch in the user menu.

---

## 5. Visual design details (from source and video frames)

- **Component system:** Nuxt UI v4 (Reka UI + Tailwind 4) inside shadow DOM, so site CSS cannot leak in. Icons are **Lucide** throughout (`i-lucide-*`, about 14 px `size-3.5` in rows), plus Simple Icons for GitHub/GitLab.
- **Color:** **monochrome.** `--ui-primary: black` in light and `white` in dark ([`main.css`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/assets/css/main.css)). Color appears only as **status**:
  - created = success green, updated = warning amber, deleted = error red (plus strikethrough), renamed = info blue
  - shown as a tiny badge next to the file name (e.g. amber "Updated" next to `home` in the breadcrumb) and a **25 % opacity ring** on the file card
  - The "linked" sync toggle is the only info-blue icon. Disabled toggles sit at 50 % opacity.
  - The UI follows the host site's `html.dark` class via a MutationObserver.
- **Chrome:** header 45 px, `bg-muted/50`, **0.5 px** borders. Tabs `Content | Media` are link-variant text, and the active tab has an underline. Review is the only solid button, top-right (black pill, count badge inside). The footer has the avatar and name, then the sync toggle and the collapse-panel icon.
- **Density:** sidebar default **440 px**, resizable 440 to 800, persisted in localStorage. Text is mostly `text-xs`/`text-sm`. Section headings are `text-xs uppercase tracking-wider text-muted`, then an icon, then a count badge, then a 1 px rule filling the line ("DIRECTORIES 3 ———"). File cards are 48 px with a checkerboard thumbnail slot, `text-sm font-semibold` title (title-cased slug), `text-xs text-dimmed` route path, and a ⋮ menu.
- **Typography in the editor:** the prose looks close to the site (Tailwind Typography): large bold H2s, 15 to 16 px body, generous line-height. Structure is in mono (component names, slot labels, props popover title). **Mono = structure, sans = content.**
- **Motion:** the sidebar slides in from the left (`translateX(-100%) → 0`, 300 ms ease) while the body margin animates 200 ms. Tab changes slide horizontally (200 ms) in the order content → media → ai. Review slides **down from the top** (200 ms), so it feels like a separate layer. The floating button fades in with a 300 ms delay after the panel closes. Loading is a `bg-primary/3 animate-pulse` wash over the editor, not spinners.
- **Keyboard:** ⌘. toggles Studio everywhere. When logged out, ⌘. redirects to login with `?redirect=<current path>`. Other keys: Esc leaves review; `/` slash menu; `:` emoji; Tab/Esc/⌘J for AI ghost text; double-Enter exits a slot. The tooltip on the floating button shows the kbd chips `⌘ .`.
- **Microcopy is short and verb-first:** "Edit this page", "Review", "Publish", "Describe your changes", "See what's changed", "Apply formatting", "Using local filesystem", "Page Settings", "Waiting for deployment…", "Link editor and preview".
- **Destructive actions need no modal:** the menu item label changes to **"Click again to delete"** (two-step in place, reset on outside click) ([`ItemActionsDropdown.vue`](https://github.com/nuxt-content/nuxt-studio/blob/main/src/app/src/components/shared/item/ItemActionsDropdown.vue)).
- **Creation:** new files and folders are inline forms in the tree, not modals, with validation messages like "Name already exists".
- **Marketing frames** (`video-thumbnail.jpg`) show the overlay as a white panel docked left of a white docs site. Editor and site share the same typographic rhythm, so the two read as one document.

---

## 6. What users complain about (avoid these)

1. **Opening a file rewrites it.** False "modified" and false conflicts on untouched pages:
   - [#534](https://github.com/nuxt-content/nuxt-studio/issues/534): "every page flagged as modified… blocking revert/edit". One team said "our editors had to start using AI agents to edit content via the repo instead. Begs the question if we shouldn't just get rid of the CMS."
   - [#77](https://github.com/nuxt-content/nuxt-studio/issues/77): 19 comments
   - [#470](https://github.com/nuxt-content/nuxt-studio/issues/470): "MDC autoformatter constantly breaking links"
   - [#382](https://github.com/nuxt-content/nuxt-studio/issues/382): asks for source-preserving editing ("Opening a file must not rewrite it. Saving with no semantic change should be byte-stable.")
   - Reddit, via InfoQ: "the editor reformats or removes content on page load".
2. **Navigation does not scale.** It shows slugs instead of titles, has no search, and cannot sort by date: a 150-post blog lists the oldest posts first ([#250](https://github.com/nuxt-content/nuxt-studio/issues/250)).
3. **The sidebar is too narrow for long-form writing.** Users want a fullscreen mode ([#152](https://github.com/nuxt-content/nuxt-studio/issues/152)).
4. **Live sync flakiness:** scroll-to-top and flicker per keystroke ([#383](https://github.com/nuxt-content/nuxt-studio/issues/383)), broken HMR ([#288](https://github.com/nuxt-content/nuxt-studio/issues/288)), editor and page out of sync (Reddit).
5. **Components are hard to discover.** "Inserting components is not intuitive, props are hard to discover" (Reddit). Components only appear if globally registered, and raw prop names show without labels (until `defineStudioMeta`).
6. **No relationships.** There is no reference field (an author picked from members), only free strings ([#219](https://github.com/nuxt-content/nuxt-studio/issues/219)). This matters for Crafting, where `blog.author` must match a GitHub login in `members.json`.
7. **YAML/data editing is worse than Markdown.** Arrays of objects read as "Items 1, Items 2". There is no status workflow and no revision history (Reddit).
8. **No branches or PRs.** Everything goes straight to main ([#366](https://github.com/nuxt-content/nuxt-studio/issues/366), Reddit).
9. **Prod setup friction:** OAuth apps, the SSR requirement, env var naming inconsistencies ([#578](https://github.com/nuxt-content/nuxt-studio/issues/578)).
10. **AI clutter** shows in the UI even when unused (Reddit).

---

## 7. Patterns to adopt for Crafting (local, single site, Astro, MD/MDX plus `members.json` and `projects.json`)

1. **Run on top of the real site, not in an admin panel or iframe.** Ship Crafting as an Astro integration that, in `astro dev` only, injects a shadow-DOM custom element into every page (`injectScript('page', …)` or an **Astro Dev Toolbar app** via `addDevToolbarApp`, which is the native analogue of Nuxt's floating button). Push the page with `body { margin-left: var(--crafting-w) }` (animate 200 ms) and offset `position: fixed` elements as Nuxt does. The dark, design-heavy site stays visible and interactive, which is the whole point for designers.
2. **Map DOM to source with data attributes.** Stamp `data-crafting="blog/<slug>"`, `data-crafting="members/<github>"` and `data-crafting="projects/<name>"` (plus optional `data-crafting-field="tagline"`) in Astro components.
   - Detect what is on the current page and offer one **"Edit this page"** pill or a small list ("On this page: eliot · PyriteIDE").
   - Double-click or ⌥-click any stamped element to open that record and focus that field.
   - This is cheaper and more robust than Sanity-style stega encoding.
3. **Two-way route sync with a visible link toggle.** Navigating the site opens the matching post or member page. Opening a post in Crafting navigates the site to `/blog/<slug>/`. Opening a member navigates to `/~<nickname>`. Keep the "linked/unlinked" toggle.
4. **⌘. as the global toggle**, remembered panel width (default about 440 px, resizable) and last-opened file, a floating button with a kbd tooltip, and Esc to back out of layers.
5. **Make the panel width a mode, not just a number.** Have three states: closed / docked (about 440 px, best for members, projects and small fixes) / **focus** (about 60 to 70 % width or fullscreen writing, with the site shrunk to a live column or hidden). This fixes Nuxt's number-one request ([#152](https://github.com/nuxt-content/nuxt-studio/issues/152)) for blog posts.
6. **Content first, metadata folded.** Put frontmatter at the top of the document as a collapsed **"Post settings"** row with a one-line summary (`Eliot · 2026-11-02 · public · 3 tags`). It expands to the schema form. The body is a Notion-like editor with `/` commands, a bubble toolbar and drag handles.
7. **Generate forms from the existing `astro:content` Zod schema.** Use Zod 4 `z.toJSONSchema()` / `.meta({ label, description, input })`, the equivalent of Nuxt's `.editor()`.
   - Map `visibility` enum → segmented control with the explanatory sentence from the schema comment as the description.
   - `draft` → switch.
   - `date` → date picker defaulting to today.
   - `tags` → token input with autocomplete from existing tags.
   - `cover` → media input with thumbnail.
   - **`author` → a reference picker showing member avatars and nicknames from `members.json`.** This is the relationship field Nuxt lacks.
   - Write a small schema file for `members.json` and `projects.json` too, since they are hand-edited JSON with `_comment` docs today. Turn each `_comment` clause into field descriptions.
8. **Treat data files as collections of cards, never "Items 1/2".** `members.json` becomes a grid of avatar, nickname and tagline cards. `projects.json` becomes an **ordered, drag-to-reorder list** (order *is* homepage display order) showing the accent-color swatch, image thumbnail and a `featured` star. Each opens a form. Edits re-render the homepage live. Show `_sample: true` entries with a "placeholder: replace me" badge.
9. **Components as quiet structural blocks; let the real page do the rendering.** For MDX components (e.g. `<Callout>`, `<Figure>`), show a mono-name row, a prop-count badge, a props popover and slots with a dashed left rule. Do not try to WYSIWYG-render site components inside the editor. Let component authors export `crafting = { props: { … labels/inputs }, slots }` next to the component, as `defineStudioMeta` does.
10. **Source-preserving round-trip.** This is the most important lesson from Nuxt's failures.
    - Opening a file must never change it.
    - Parse with remark (`remark-parse` + `remark-frontmatter` + `remark-mdx` + `remark-gfm`). Keep every top-level block's `position.start/end.offset`.
    - On save, **re-serialize only the blocks the user changed and splice them into the original string**. Untouched blocks, frontmatter key order, comments and unknown JSX stay byte-identical.
    - Edit frontmatter with a CST-preserving YAML library (`yaml` package `Document` API) and JSON with a format-preserving approach (detect indentation and keep key order; `jsonc-parser` `modify` keeps formatting).
    - Anything the editor cannot model (raw JSX, `import`/`export`, HTML) becomes an opaque **"source island"** block, editable in a small inline code editor, never normalized.
    - Add a debug view (rich ↔ AST ↔ file) and a **"Saved bytes = original bytes"** invariant test over the existing posts (`markdown-guide.mdx` is a good torture test).
11. **Instant, flicker-free preview.** Astro dev normally reloads the page on content changes. Combine two things:
    - (a) **optimistic DOM patching:** for `data-crafting-field` text fields, update `textContent` on each keystroke;
    - (b) a debounced (about 150 to 300 ms) write to disk through a Vite `configureServer` middleware (`PUT /__crafting/file?path=…`, like Nuxt's `/__nuxt_studio/dev/content`), then let Astro reconcile. On reload, restore scroll position and editor focus; never steal focus or reset scroll.
    - Like Nuxt dev mode, ignore incoming file-watch updates for the file that is focused in the editor, and accept them for all others (IDE edits flow in).
    - *Not verified here: exact Astro 5/6 content-layer HMR granularity. Prototype this first.*
12. **Local git as the draft system.** Uncommitted changes are the drafts.
    - Badge files in the tree with Nuxt's semantics (new = green, modified = amber, deleted = red + strikethrough) as a 25 %-opacity ring and a tiny label. Everything else stays monochrome.
    - A **Review** layer slides down from the top: changes grouped Created / Updated / Deleted, each expanding into a diff that hides unchanged regions, plus per-file "Revert".
    - Finish with `[commit message] [Commit & push]` and a clear result ("3 changes pushed to main · Open on GitHub").
    - The footer states the mode: "Local files · main · 2 unpushed".
13. **Monochrome, quiet chrome that adapts to the site.**
    - Neutral UI with primary = white on the dark site, 0.5 px hairlines, a 45 px header, `text-xs` uppercase tracked section labels with count badges and hairline rules, one icon family (Lucide), and **mono for structure, the site's serif/sans for content**.
    - Status color only for status. The only solid button is the primary action (Review/Commit).
    - Match the host site's theme so editor and page read as one surface. For FlowEcho this means a dark, atmospheric panel (consistent with the stated cocotais/waterflames taste: assets and atmosphere, minimal text), not a white admin.
14. **Small motion vocabulary with meaning.** The panel slides from the edge (about 250 ms, ease-out) while the page margin animates in sync. Lateral slides between sibling tabs follow their order. Review drops from the top as a modal layer. Loading is a faint pulse wash rather than spinners, and the floating button returns with a short delay.
15. **Friction-free safety.** Use in-place two-click confirmation ("Click again to delete") instead of dialogs, and inline create/rename in the tree with immediate validation ("Name already exists", "must match an existing member"). Show the tree by **title and date, newest first, with search**, not slugs (Nuxt [#250](https://github.com/nuxt-content/nuxt-studio/issues/250)).

### Reusable implementation pieces
- **Editor:** TipTap 3 (ProseMirror) with custom node views for MDX components, frontmatter and source islands, plus `@tiptap/suggestion` (slash menu), `@tiptap/extension-drag-handle` and the BubbleMenu. Alternatives:
  - Milkdown: ProseMirror + remark-native, so mdast round-trip is easier, but it is less polished.
  - BlockNote: fast Notion feel, but a block-JSON model that is lossy for MDX.
  - Nuxt Studio's MDC TipTap extensions are Vue-specific, but `tiptapToComark.ts` and `comarkToTiptap.ts` are good references for node mapping and edge cases (hard breaks, code-fence attrs, slot order, prop order). Their changelog is effectively a test checklist.
- **Serialization:** unified/remark with `remark-mdx`, using `position` offsets for splice-on-save. Use `yaml` `Document` for frontmatter. Use `jsonc-parser` `modify`/`applyEdits` for `members.json`/`projects.json` so `_comment` and key order survive.
- **Forms:** JSON Schema from Zod, rendered with a small custom renderer (about 10 input types: text, textarea, select/segmented, switch, date, number, token list, media, color/accent, reference). Labels, description and tooltip come from `.meta()`.
- **Host bridge:** a shadow-DOM custom element plus a host API object exposing `getCurrentRoute`, `navigate`, `detectActives()` (via `[data-crafting]`), `onRouteChange` (Astro `astro:after-swap` / `astro:page-load` if view transitions are on) and `requestRerender`. Nuxt keeps this seam as `window.useStudioHost()`, which makes the editor app framework-agnostic and testable on its own Vite dev server.
- **Dev server:** a Vite plugin `configureServer` middleware for file GET/PUT/DELETE scoped to `src/content/**`, `src/data/*.json` and `public/**` (reject path traversal, as Nuxt fixed in [`#569`](https://github.com/nuxt-content/nuxt-studio/issues/569)), plus `simple-git` for status, diff, commit and push.

---

## 8. Why Nuxt Studio "works", in one paragraph
It never asks the user to leave the website. The panel sits on the real, running site. The real site renders every keystroke. The forms come from the schema the developer already wrote. The blocks are the components the developer already built. The output is the files and the git history the developer already owns. The UI around that is deliberately bland (monochrome, xs type, hairlines, mono for structure), so the site stays the star. Where it fails, it is because it secretly reformats files, hides data files behind generic forms, and squeezes long-form writing into a 440 px sidebar. Crafting can avoid all three on a single local site.

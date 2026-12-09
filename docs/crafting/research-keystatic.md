# Keystatic (Thinkmill): why its UI/UX/DX works, and what "Crafting" should take from it

Research date: 2026-12-13. Sources: the `Thinkmill/keystatic` repo cloned at HEAD (core 0.6.10, `@keystatic/astro` 6.0.0, `@keystar/ui` 0.10.1), keystatic.com docs (the `.mdoc` sources in `docs/src/content/pages`), official screenshots, GitHub issues and discussions, HN, and third-party reviews. Reddit could not be reached (the fetcher is blocked), so the user-sentiment section uses HN, GitHub and blogs instead.
Repo links below use `https://github.com/Thinkmill/keystatic/blob/main/...` (abbreviated as `gh:`).

---

## 0. TL;DR: what Keystatic actually is

- Keystatic is a **schema-in-code admin UI for files you already have**. It's not a content platform. Its pitch is "Content Management for your Codebase … makes Markdown, JSON and YAML content in your codebase editable by humans … Two-way editing" ([keystatic.com](https://keystatic.com/)). The hero places a `.mdoc` file open in a code editor next to the same post in the WYSIWYG editor. **The file is the product; the UI is a view of it.**
- Adoption numbers: 2,562 GitHub stars. Over 30 days to 2026-12-11, `@keystatic/core` had ~1.10M npm downloads and `@keystatic/astro` ~325k ([npm API](https://api.npmjs.org/downloads/point/last-month/@keystatic/core)). By downloads it is the most used git-based CMS, ahead of Tina and Decap, even though it has far fewer stars ([Decap's own comparison page](https://decapcms.org/compare/git-based-cms/)). The downloads come from DX and templates (Astro starters, the `npm create @keystatic` CLI), not from a striking UI.
- **Be honest about the visuals.** Keystatic's admin is a well-executed *generic* admin: left nav, table list, form or editor+sidebar, blue primary button, Inter at 14px, Radix-style grey and indigo. Our rejected "sidebar + table + form" prototype is, structurally, Keystatic. Keystatic gets away with it because of (a) near-zero setup, (b) a real WYSIWYG editor that writes clean Markdown, (c) a lot of invisible polish: a11y, keyboard, draft recovery, microcopy, status diffs. What the user calls "Rubbish" is therefore not the layout as such. It is a generic layout **without** the craft and **without** a better idea about the content. Take Keystatic's model and its editor craft. Take the look from elsewhere (FlowEcho's own site).

---

## 1. Mental model

| Concept | What it is | Source |
|---|---|---|
| **Content = files in the repo** | No database. Entries are `.yaml`/`.json`/`.mdoc`/`.mdx`/`.md` files at a glob `path` | [format-options](https://keystatic.com/docs/format-options), [collections](https://keystatic.com/docs/collections) |
| **Collection** | Many entries under one path pattern (`src/content/blog/*`), each identified by a **slug** taken from a `slugField` | gh:`docs/src/content/pages/collections.mdoc` |
| **Singleton** | Exactly one file (site settings, navigation). Our `members.json`/`projects.json` are closer to "a singleton holding an array" than to collections | [singletons](https://keystatic.com/docs/singletons) |
| **Schema in `keystatic.config.ts`** | `fields.text/slug/date/image/select/array/object/relationship/markdoc/mdx/…`, all typed. A `createReader()` Reader API gives typed reads of the same files | [configuration](https://keystatic.com/docs/configuration), [reader-api](https://keystatic.com/docs/reader-api) |
| **Storage `local`** | The dev server's API route reads and writes your working tree. Default for new projects; "this is what makes the most sense when starting a project" | [local-mode](https://keystatic.com/docs/local-mode) |
| **Storage `github`** | The browser talks to GitHub GraphQL as the logged-in user through a GitHub App that Keystatic creates for you (it writes `.env` itself). Every save is a commit. Branch picker, "create branch", "create pull request" | [github-mode](https://keystatic.com/docs/github-mode) |
| **Storage `cloud`** | Keystatic Cloud handles auth (editors without GitHub accounts), image CDN, experimental multiplayer (Yjs) | [cloud](https://keystatic.com/docs/cloud) |
| **Publishing workflow = git** | Branches stand in for drafts. **The PR button is only a link to `github.com/<repo>/pull/new/<branch>`** ([BranchSection.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/dashboard/BranchSection.tsx)). Keystatic adds no review or merge UI. If the default branch is protected, Save opens a "New branch" dialog ([ItemPage.tsx `CreateBranchDuringUpdateDialog`](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/ItemPage.tsx)); 0.6.6 added support for GitHub rulesets |

Why this mental model wins with developers:
- **Zero new concepts.** A post is a file, publishing is git, history is `git log`. Reviewers repeatedly say "Git handles the history: every post is a commit … review, rollback, blame come free" ([Lucky Media review](https://www.luckymedia.dev/insights/keystatic), [Griko Nibras](https://nibras.co/articles/keystatic-the-last-framework-hop): "I am not fully vendor locked cause my content lives in the repository").
- **The same UI works offline (local) and online (GitHub).** The local API deliberately copies git's object model: `GET /api/keystatic/tree` returns every file with its **git blob SHA**, `GET blob/<sha>/<path>` serves contents only if the SHA matches, and `POST update` takes `{additions[], deletions[]}` as a batch ([api-node.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/api/api-node.ts), [read-local.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/api/read-local.ts)). So the React client has a single code path, "tree + blobs + commit-like batch", for every backend. `.gitignore`, `.git`, `node_modules` and `.next` are skipped, and writes are restricted to directories the config declares (path-traversal guard: no `..`, no `\`).
  - Gap worth noting: local `update` does **not** check base SHAs, so writes are blind last-writer-wins. Our contract's `baseHash`/409 is already better than this.

## 2. Framework integration (the DX core)

- Astro setup is `npx astro add react markdoc` + `npm i @keystatic/core @keystatic/astro` + one integration line + `keystatic.config.ts`. Then `npm run dev` and open `http://127.0.0.1:4321/keystatic` ([installation-astro](https://keystatic.com/docs/installation-astro)).
- How it works ([packages/astro/src/index.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/astro/src/index.ts)):
  - `injectRoute('/keystatic/[...params]')` points to an `.astro` page that renders `<Keystatic client:only="react" />`. The admin is a client-side SPA inside your own dev server.
  - `injectRoute('/api/keystatic/[...params]')` is the file API (`prerender: false`).
  - A Vite plugin resolves `virtual:keystatic-config` to your `./keystatic.config`, so the admin hot-reloads when the schema changes.
  - It forces `server.host = 127.0.0.1` (the GitHub OAuth callback needs a stable host) and pre-bundles deps through `optimizeDeps.entries`.
- Why this matters: there is **no second process, port or login**, and the admin sits on the **same origin as the site**. Links between "edit" and "view page" are relative, and the content you save is picked up by Astro's watcher immediately. The flip side shows up in complaints: Astro does a full reload of the admin on every save because content collection data changed ([#643](https://github.com/Thinkmill/keystatic/issues/643), maintainer: "it may be difficult to prevent Astro from doing that"). Routes need an adapter/SSR, which bothers static-only users ([discussion #826](https://github.com/Thinkmill/keystatic/discussions/826): "could have been avoided if keystatic was provided as a separate process"). Disabling it in prod is a documented recipe (`SKIP_KEYSTATIC` env, [recipe](https://keystatic.com/docs/recipes/astro-disable-admin-ui-in-production)).
- **Implication for Crafting**: our separate `node crafting/server.mjs` on :4400 that spawns or reuses `astro dev` on :4321 avoids both problems (no adapter, no reload storm). We lose same-origin. If we want the preview inside the editor, the cleanest fix is to proxy :4321 through :4400 so the preview is same-origin (scroll sync, `postMessage`-free DOM access).

## 3. Navigation / IA

Observed in the official screenshots ([entry-layout screenshot](https://thinkmill-labs.keystatic.net/keystatic-site/images/lseg2m1wjh53/entry-layout), [better-dev admin screenshot](https://thinkmill-labs.keystatic.net/keystatic-site/images/vey9evf79e61/better-dev-admin-ui)) and in source:

- **Top bar** (~52px, hairline bottom border): lightning-bolt brand mark, `owner/repo`, then `/ ⑂ main ⌃` branch picker, then `…`. Theme toggle (sun) and avatar on the right. In local mode it shows just "Keystatic" or `ui.brand.name`. The brand `mark` is a React component that receives `colorScheme` ([user-interface](https://keystatic.com/docs/user-interface)).
- **Left nav** (~240px, light grey `surface`): "Dashboard", then uppercase small-caps group labels **COLLECTIONS / SINGLETONS** (configurable groups and `'---'` separators via `ui.navigation`), then plain-text items. Active item: pale grey pill plus a **2px indigo bar on the left edge**. On a non-default branch, items get a **badge with the number of changed entries** ([sidebar/index.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/shell/sidebar/index.tsx)). There are no icons in the nav, only words.
- **Dashboard** ([DashboardPage.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/dashboard/DashboardPage.tsx), [DashboardCards.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/dashboard/DashboardCards.tsx)): "Hello, {name}!" with avatar (GitHub/Cloud), a branch section (current branch, "New branch", "Create pull request" or "Pull request #N"), and one card per collection showing "N entries", a "3 changes" badge and a `+` button that jumps straight to create.
- **Collection list** ([CollectionPage.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/CollectionPage.tsx)): an h1 (small), search field (`⌘F` focuses it), "Add" button. Below it, a React Aria `TableView` with `density="spacious"`, `prominence="low"`, sortable columns and truncated overflow. Default column is the **slug**. Optional `columns: ['title','date']` read the data files. On a non-default branch an extra status column shows **diff icons: green ⊞ Added / indigo ⊡ Changed** relative to the default branch, by comparing tree keys.
  - Empty states: "Empty collection — There aren't any entries yet. *Create the first entry* to see it here."; "No results — No items matching "x" were found."; "Unable to load collection" with a Dashboard button.
  - Complaints: you can't hide the slug or show the title instead ([#1457](https://github.com/Thinkmill/keystatic/issues/1457)), there's no default sort (a blog team with 135 posts: "editors have to click 'Published date' on every page load", [#1250](https://github.com/Thinkmill/keystatic/issues/1250)), search only covers slugs, and there's no ordering ([#1282](https://github.com/Thinkmill/keystatic/issues/1282)).

## 4. Item editor

- **Header**: breadcrumb `Posts › best-transition-often-no-transition`. On the right: presence avatars (Cloud), an **"Unsaved" pending badge** (a dot below desktop width), an icon-only `ActionGroup` (Reset changes / Delete entry… / Copy entry / Paste entry / Duplicate entry… / Preview ↗ / View on GitHub) that collapses into a `…` menu when narrow, then **Save** (solid indigo, the only filled element on screen). `⌘S` saves. Reset is disabled while the form is clean ([ItemPage.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/ItemPage.tsx)). Icons are Lucide-style, 1.5px stroke, monochrome, each with a tooltip ([preview-button screenshot](https://thinkmill-labs.keystatic.net/keystatic-site/images/q1xcdf0hg7ph/preview-button)).
- **Two layouts** ([entry-layout docs](https://keystatic.com/docs/entry-layout), [entry-form.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/entry-form.tsx)):
  - `entryLayout: 'form'` (default): every field stacked in a `medium`-width centred column.
  - `entryLayout: 'content'`, the "focus copywriting mode": the body editor fills the main pane with the toolbar pinned at its top, and **all metadata moves to a right sidebar**. That sidebar is a resizable `SplitView` (default 320px, min 240, max 480, width persisted via `autoSaveId`). On mobile it falls back to the stacked form. In the screenshot the sidebar shows Title, Slug + "Regenerate", "Do not publish" checkbox + help text, date, Summary + description, cover image ("Choose file / Remove" + thumbnail card), Authors array ("Add" + "Empty list — Add the first item to see it here.").
- **Unsaved-changes safety net** ([persistence.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/persistence.tsx)): on every change, a dirty entry is **serialized to its would-be files and stored in IndexedDB** (`idb-keyval`), keyed by collection/slug and stamped with `beforeTreeKey`. When you reopen it, a toast says "**Restored draft from 5 minutes ago.**" If the file changed on disk or in the branch since then, it adds "Other changes have been made to this entry since the draft. You may want to discard the draft changes." There's no `beforeunload` prompt; the draft *is* the protection.
- **Copy / paste entry** puts the whole entry on the clipboard to move content between entries ("Entry pasted" toast with undo).
- **Validation** ([text field](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/text/index.tsx)): field-level `validation: {isRequired, length:{min,max}, pattern}`. Errors appear only after the field is blurred or Save is pressed: `forceValidation` turns on, Save is blocked, errors render inline under fields. It's client-side and schema-driven, with no separate "check" step.
- **Slug field**: Title + slug pair, auto-generated while creating, then "Regenerate" button; a duplicate slug produces an inline error ([slugs.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/slugs.tsx)).
- **Preview**: just a `previewUrl` template (`/preview/start?branch={branch}&to=/posts/{slug}`) opened in a new tab. Live, real-time preview means Next.js draft mode plus a branch cookie ([recipe](https://keystatic.com/docs/recipes/real-time-previews)). There is **no side-by-side preview**; it is the #1 functional gap reviewers name ("Keystatic doesn't provide an iframe preview or visual editing experience out of the box", [Lucky Media](https://www.luckymedia.dev/insights/keystatic); [#1071](https://github.com/Thinkmill/keystatic/issues/1071), [#1447](https://github.com/Thinkmill/keystatic/issues/1447)).

## 5. Rich-text editor (Markdoc / MDX fields)

Two generations: the legacy `fields.document` uses **Slate**. The current `fields.markdoc` / `fields.mdx` use **ProseMirror** (`prosemirror-model/state/view/commands/history/keymap/tables`), with `y-prosemirror` for Cloud multiplayer ([package.json](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/package.json), [editor/](https://github.com/Thinkmill/keystatic/tree/main/packages/keystatic/src/form/fields/markdoc/editor)).

**Toolbar** ([Toolbar.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/Toolbar.tsx)). In the screenshots it's a single row of ~32px icon buttons, light grey, with thin separators: `Paragraph ⌃` block-type picker | B I U S `<>` x² x₂ Tx (clear) | align | bullets / numbers | — link image ❝ ⫴(layout) `<>`(code block) ⊞(table) | far right `+ ⌄` insert menu, a bordered button. Buttons are disabled (lighter) when not applicable to the selection.
- Every **tooltip teaches the Markdown shortcut** as a `<Kbd>`: "Divider `---`", "Quote `>⎵`", "Link `⌘K`", "Insert `/`". The UI teaches the file format.

**Slash / insert menu** ([autocomplete/insert-menu.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/autocomplete/insert-menu.tsx), [schema.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/schema.tsx)):
- The empty-doc placeholder reads **`Start writing or press "/" for commands…`**. `/` is an input rule that opens a 320px popover listbox anchored at the caret, with fuzzy filtering (`match-sorter`).
- Each item has a **label + one-line description**: "Heading 2 — Use this for key sections", "Blockquote — Insert a quote or citation", "Divider — A horizontal line to separate content", "Code block — Display code with syntax highlighting", "Table — Insert a table", "Image — Insert an image". Custom components appear here with their own `label`/`description` and can be restricted with `forSpecificLocations`.

**Input rules** ([inputrules/rules.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/inputrules/rules.ts), [shortcuts.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/inputrules/shortcuts.ts)):
- Markdown-as-you-type: `# `…`###### `, `> `, `- `/`* `/`+ `, `1. `, `` ``` `` + lang, `---`, `[text](url)`, `**`/`__`, `*`/`_`, `~~`, `` ` ``.
- Pasting a URL over a selection makes a link ([links.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/links.tsx)).
- Keys: `Mod-b/i/e`, `Mod-z`, `Shift-Mod-z`, `Mod-Enter`/`Shift-Enter` to exit blocks.
- Caution: it also auto-replaces typographic sequences (`--`→`–`, `...`→`…`, `->`→`→`, `(c)`→`©`). That would silently rewrite text the user meant literally.

**Clipboard** ([markdoc/clipboard.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/markdoc/clipboard.tsx)): `clipboardTextSerializer` puts **Markdown source** on `text/plain`, and `clipboardTextParser` parses pasted plain text as Markdown. Copy from the editor into VS Code and you get Markdown; the reverse also works.

**Content components** ([content-components](https://keystatic.com/docs/content-components)):
- Five kinds: `wrapper` (children), `block` (props only), `inline`, `mark`, `repeating`. Each has a field schema, a form popover, and an optional `ContentView` React preview inside the editor.
- They serialize to `<Testimonial author="…">…</Testimonial>` in MDX or `{% tag %}` in Markdoc. In the better-dev screenshot, images inside the doc render as dashed-outline "IMAGE" cards with an Edit button and a trash icon.

**Round-trip** ([mdx/parse.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/mdx/parse.ts), [mdx/serialize.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/mdx/serialize.ts), [ui.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/ui.tsx)):
- MDX path: `mdast-util-from-markdown` + `micromark-extension-mdxjs` + GFM (table, strikethrough, autolink) → mdast → **custom mdast→ProseMirror converter**. Back out: ProseMirror → mdast → `mdast-util-to-markdown` (only `rule: '-'` set).
- Markdoc path: `@markdoc/markdoc` parse → PM → `Markdoc.format(parse(format(ast)))`.
- **The editor uses a closed schema; anything it doesn't model is a hard error**. `html` nodes, `mdxjsEsm` (`import`), unknown JSX components, unknown attributes and expressions all fail with "Unhandled type html", "Missing component definition for X", "X is not allowed". The docs state it outright: "No import statements", "HTML tags in MDX are not supported by Keystatic" ([fields/mdx](https://keystatic.com/docs/fields/mdx)). The result is an entry that won't open ([#1428](https://github.com/Thinkmill/keystatic/issues/1428): "makes the entry uneditable … I can only edit it in vscode"; [#752](https://github.com/Thinkmill/keystatic/issues/752)). Users keep asking for a raw-source toggle ([#1454](https://github.com/Thinkmill/keystatic/issues/1454): "edit the raw text, then flip back to the WYSIWYG editor").
- **Normalization on save**: the body is re-serialized from the AST every time. Reference-style links get inlined, bullet markers become `mdast-util-to-markdown`'s default `*` (our posts use `-`), spacing is normalized. Expect diff noise on the first save of any hand-written file.

## 6. Images

[fields/image docs](https://keystatic.com/docs/fields/image), [getSrcPrefix.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/image/getSrcPrefix.tsx), [astro-images recipe](https://keystatic.com/docs/recipes/astro-images)

- Default: images go **next to the entry**, `authors/john-doe/avatar.jpg`, and the stored value is the bare `avatar.jpg`. The file is renamed after the *field key*, not kept under its original name.
- With `directory: 'public/images/avatars'` + `publicPath: '/images/avatars/'` the value becomes `/images/avatars/john-doe/avatar.jpg` (the slug is always inserted as a folder).
- For Astro `<Image>`, files must live under `src/` and you need a tsconfig alias (`@assets/*`). Inside content components the `publicPath` must start with `/src/`.
- Editor images: drag-drop or paste into the doc (`imageDropPlugin`), using the same `directory`/`publicPath` options.
- This is the most confusing part of Keystatic. Issues [#560](https://github.com/Thinkmill/keystatic/issues/560), [#930](https://github.com/Thinkmill/keystatic/issues/930), [#1344](https://github.com/Thinkmill/keystatic/issues/1344), [#1380](https://github.com/Thinkmill/keystatic/issues/1380), [#1488](https://github.com/Thinkmill/keystatic/issues/1488) (filename sanitization), [#1116](https://github.com/Thinkmill/keystatic/issues/1116) (space in path breaks build), [#1395](https://github.com/Thinkmill/keystatic/issues/1395)/[#974](https://github.com/Thinkmill/keystatic/issues/974) (SVG preview). A user on #560: "This need to be set as default when creating new project via cli."

## 7. How Keystatic reads/writes files; Astro content-collection compatibility

- `serializeEntryToFiles` ([updating.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/updating.tsx)) builds the **whole file from the form state**:
  - Data goes through `js-yaml` `dump()` (or `JSON.stringify(_, null, 2) + '\n'`), **in schema key order**. With `format.contentField` it becomes `---\n<yaml>---\n<body>`.
  - Asset files are written alongside. Everything ships as one `{additions, deletions}` batch.
- **Unknown frontmatter keys**: the entry fails to open, or the keys are dropped, unless you declare them with `fields.ignored()` ([fields/ignored](https://keystatic.com/docs/fields/ignored), [#1109](https://github.com/Thinkmill/keystatic/issues/1109)). Third-party analysis: "Keystatic (0.5) will not open an entry whose file has a key the schema does not declare" ([pinakes PR #36](https://github.com/bbthorson/pinakes/pull/36)).
- Clever detail in the date field ([date/index.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/date/index.tsx)): `serialize` returns a `Date` whose `toISOString` is overridden to return `'2023-07-27'`. js-yaml then emits an **unquoted YAML date** that Astro's `z.date()`/`z.coerce.date()` accepts, instead of a quoted string.
- **Astro compatibility is by convention, not integration**: point `path` at `src/content/<collection>/*`, use `format: { contentField: 'body' }` for single-file frontmatter+body, and use `fields.mdx({ extension: 'md' })` for `.md`. You still keep a **separate Zod schema** in `content.config.ts`, so the schema is duplicated (a [video on this](https://www.youtube.com/watch?v=6l2YWCyPsWk) is linked from the docs).
- Keystatic defaults to `.mdoc` (Markdoc), so Astro sites need `@astrojs/markdoc`. Choose `fields.mdx` to stay on MD/MDX.

## 8. Visual design system ("Keystar UI", `@keystar/ui`)

Sources: [design-system/primitives/tokens](https://github.com/Thinkmill/keystatic/tree/main/design-system/primitives/tokens), [style/tokens.ts](https://github.com/Thinkmill/keystatic/blob/main/design-system/pkg/src/style/tokens.ts)

- **Built on React Aria** (Adobe). It is very close to Spectrum in API (`prominence`, `tone`, `density`, `ActionGroup overflowMode="collapse"`, `TableView`, `DialogContainer`, `toastQueue`). That gives full keyboard support, focus rings, screen-reader labels (e.g. the status column's visually hidden "Added/Changed"), RTL and i18n through `useLocalizedStringFormatter`, with ~20 community translations in the changelog.
- **Tokens**: W3C design-token JSON5 → Style Dictionary → CSS vars `--kui-*`, plus a Figma export. Text sizes are trimmed with **Capsize** (cap-height and baseline trim), which is why the vertical rhythm feels exact.
- **Type**: Inter (`var(--font-inter, Inter)`). Text sizes are 12 / **14 (regular)** / 16…; line-height 1.4 (1.6 for prose); weights 400/500/600/700. Headings are small (the page h1 is `size="small"`). Monospace is the system stack.
- **Colour** (Radix-style 1–11 scales):
  - Dark: canvas `slate1 #1f1f1f`, surface `#252525`, surfaceSecondary `#2f2f2f`, borders `#3e3e3e`/`#4a4a4a`, text `slate11 #e3e3e3`, secondary `#909090`/`#b9b9b9`.
  - Accent is indigo (`indigo9 #3e63dd` for emphasis, `indigo11 #849dff` for text on dark).
  - Semantic tones: positive / caution / critical / pending / accent. "Unsaved" uses the *pending* tone; "Changed" uses accent.
- **Density and spacing**: generous. Form column is `medium` container width, page padding steps `medium → xlarge → xxlarge` by breakpoint, tables are `spacious`, buttons ~32px high, radius 4–6px, 1px borders, essentially no shadows except on popovers.
- **Microcopy**: plain and humane. Examples:
  - "Hello, {name}!", "Restored draft from 5 minutes ago."
  - "Are you sure? This action cannot be undone." with **autoFocus on Cancel**, primary label "Yes, delete".
  - "You have unsaved changes. Save this entry to duplicate it."
  - Empty states always say *what to do next* and include the link that does it.
  - Ellipsis on menu items that open a dialog ("Delete entry…", "Duplicate entry…").
- **Net**: tasteful, neutral, accessible, and anonymous. A reviewer's line: "The admin UI is clean, opinionated, and generally intuitive" ([Lucky Media](https://www.luckymedia.dev/insights/keystatic)). Nobody calls it beautiful. It wins on being calm and correct, not on character.

## 9. What users praise vs. complain about

**Praise (why it's adopted)**
- DX: "developer experience genuinely excellent" ([Lucky Media](https://www.luckymedia.dev/insights/keystatic)). "Excellent" DX in comparisons where Tina gets "Very good" and Decap "Good" ([Kahuk](https://kahuk.com/tinacms-vs-keystatic-vs-decap-cms-which-git-based-cms-should-you-choose/)).
- Typed config and Reader API: "Getting a typesafe API right out of the box … registering and rendering custom components is easy and ergonomic … It is very fast" ([Justin Duke](https://jmduke.com/posts/microblog/keystatic)).
- Local-first, free, no server: "local-first by default and made for static site builds … used it alongside Astro for both my personal blog and two company sites. It's worked amazingly well each time" ([HN 45081752](https://news.ycombinator.com/item?id=45081752)). "configuration files for the cms data model, github based (no database) … simple and aesthetic" ([HN 39353916](https://news.ycombinator.com/item?id=39353916)).
- First-party Astro/Next integration, a strong DevRel video course (Simon Vrachliotis' mini-course on YouTube), and the `npm create @keystatic` templates.

**Complaints (avoid these)**
1. **Lossy/closed editor**: raw HTML, `import`, or an unknown component makes the entry uneditable. Users want a raw-source toggle ([#1428](https://github.com/Thinkmill/keystatic/issues/1428), [#1454](https://github.com/Thinkmill/keystatic/issues/1454), [obsidian-md evaluation](https://github.com/adrianoaraujods/obsidian-md/issues/63): "closed ProseMirror schema … Unknown mdast nodes error out").
2. **No in-context preview** ([#1071](https://github.com/Thinkmill/keystatic/issues/1071), reviews).
3. **Image path confusion** (§6).
4. **List view is too thin**: slug-only, no default sort, no title column, search only on slug ([#1457](https://github.com/Thinkmill/keystatic/issues/1457), [#1250](https://github.com/Thinkmill/keystatic/issues/1250), [#1282](https://github.com/Thinkmill/keystatic/issues/1282)).
5. **Publishing is hidden**: "Button 'Publish' for non-tech clients … without needed to click 3-dots, select pull request and redirection to github" ([#1381](https://github.com/Thinkmill/keystatic/issues/1381)). The opposite complaint also exists: "each record … instantly commit[s]. I wish there is a confirmation phase … review their change before making it to the repo" ([#1323](https://github.com/Thinkmill/keystatic/issues/1323)). Editors want an explicit **review → publish** step, separate from Save.
6. **Page flash or reload on save** under Astro ([#643](https://github.com/Thinkmill/keystatic/issues/643)).
7. **Schema-only frontmatter**: unknown keys break or get dropped; slug written into frontmatter; schema duplicated with Zod.
8. **Project health**: one maintainer for long stretches ([#1337](https://github.com/Thinkmill/keystatic/issues/1337)), "many seem to think this project is essentially abandoned" ([discussion #1442](https://github.com/Thinkmill/keystatic/discussions/1442); the maintainer replied it's not). The Astro 6 support delay is the top-voted issue ([#1515](https://github.com/Thinkmill/keystatic/issues/1515); an HN user: "not compatible with Astro 6 yet"). Pages CMS's author on why they built a rival: "I want it to run online, not as a local app" ([HN 39469847](https://news.ycombinator.com/item?id=39469847)).
9. Security footnote (GitHub mode only): an OAuth login-CSRF advisory for ≤0.6.9 ([VulnCheck](https://www.vulncheck.com/advisories/keystatic-through-0.6.9-github-oauth-login-csrf-via-missing-state-validation), issue #1669). Irrelevant for localhost-only Crafting.

## 10. FlowEcho reality check: Keystatic's approach applied to *our* files

From `src/content/blog/*` on disk:
- `pyrite-ide-v1-2-0.md` and `pyrite-ide-v1-3-0.md` contain **raw `<img width height alt src>` HTML** (7 tags, pasted from GitHub releases).
- `markdown-guide.mdx` has **`import Callout/Figure`**, `<mark>`, `<details><summary>`, and `<Callout>`/`<Figure>` components.
- Lists use `-` (12 occurrences).

**Keystatic's MDX field would refuse to open 3 of our 4 posts**, and it would rewrite `-` bullets to `*` on the first save of the fourth. Any rich editor in Crafting must therefore be **non-destructive**:
- preserve unknown nodes (raw HTML, `import`, unknown JSX) as opaque, still-editable source "islands" instead of throwing;
- keep the body byte-for-byte unless the user actually edits it (the contract already requires this);
- offer a source view as a first-class mode, not an escape hatch.

## 11. Patterns worth adopting in Crafting (small, single-site, local-only)

1. **The file is the truth; show it.** Each post view should make its path visible and copyable (`src/content/blog/pyrite-ide-v1-2-0.md`), and so should every save (`wrote 1 file · 2.1 KB`). Keystatic's homepage puts the file next to the UI. Ours should make "editing a file in our repo" feel deliberate and safe, not hide it behind admin abstractions.
2. **"Content" (focus) layout as the default for posts.** The body takes the stage and metadata goes in a narrow (~300px), resizable side rail with remembered width. Don't stack metadata cards above the body (our rejected prototype did that). Make the rail collapsible for true focus mode.
3. **Typed-as-you-go Markdown editor that teaches the syntax.** Use input rules (`## `, `> `, `- `, `` ``` ``), a `/` menu with label + one-line description per item, and tooltips that show the Markdown shortcut as a kbd chip. Placeholder: "Start writing, or press / for blocks". Copy puts Markdown on the clipboard; pasting Markdown parses it; pasting a URL over a selection makes a link. **Skip** Keystatic's auto `--`→`–`/`...`→`…` replacements (bad for code-adjacent Chinese/English text).
4. **Lossless round-trip, with raw-source islands.** Anything the editor doesn't model (HTML `<img>`, `<details>`, `<mark>`, `import`, unknown JSX) becomes an atomic node showing its source in mono, editable inline and re-emitted verbatim. Have a global `Source ⇄ Visual` toggle (`⌘/`). This fixes Keystatic's #1 complaint.
5. **Components as first-class blocks with real previews.** Our `Callout`/`Figure` should appear in the `/` menu with a schema-driven mini form (type, title / src, alt, caption) and a live visual preview inside the doc (Keystatic `ContentView`). Serialize to exactly the JSX we already write.
6. **Automatic draft recovery instead of nagging.** Persist dirty state on every keystroke (localStorage/IndexedDB or a `crafting/.drafts/` file) along with the base hash. On reopen, show a toast like "Restored unsaved edits from 5 min ago", adding "The file changed on disk since then" when the hash differs. Pair it with the contract's `baseHash`/409 conflict, which Keystatic's local mode lacks.
7. **One quiet status indicator plus ⌘S.** A small "Unsaved" pill (pending tone) next to the save action, a spinner while saving, nothing when clean. Save is the only filled/accent element on screen. Disable Reset while clean.
8. **Change badges against a baseline.** Keystatic marks entries Added/Changed against the default branch. We're not git, but we can diff against the last build or last "ready" hash: show a count badge on nav groups and a dot on changed items ("3 posts changed since last build"). That is the nearest local equivalent of Keystatic's branch diff and it feeds the publish checklist.
9. **An explicit, visible publish step** (what #1381 and #1323 ask for). Keystatic hides "Create pull request" in a `…` menu. Crafting's "发布准备" should be a single, always-visible destination that lists what changed, the check results, and the build result, with one primary action. Keep Save (write file) and Ready (flip `draft`) as different verbs.
10. **Empty states and dialogs that say what to do next.** "No posts yet — Write the first one" with the link; deletes go to `.trash`, so the copy can be honest ("Moved to crafting/.trash — restore any time") instead of "cannot be undone". Destructive dialogs autofocus Cancel. Use an ellipsis on actions that open a dialog.
11. **Images: one rule, shown in the UI.** Keystatic's directory/publicPath confusion is its most-filed problem. Pick one convention for us (e.g. `public/assets/blog/<post-id>/<sanitized-name>.<ext>` → `/assets/blog/<id>/…`). When an image is dropped or pasted, show the resulting path inline, sanitize filenames (#1488, #1116), and render thumbnails for remote GitHub-attachment images too.
12. **The list should be a better list than Keystatic's.** Show the title (never the bare slug) as the primary text, default sort by date descending, search across title + summary + tags, and a status column. For 4–40 posts, consider a single-column list with cover thumbnail, title, date and status rather than a spreadsheet; Keystatic's slug table is exactly what users complain about.
13. **Keyboard everywhere, focus visible.** `⌘S` save, `⌘F`/`/` search, `⌘K` link, `/` blocks, Esc closes popovers, a roving-focus toolbar. Use real `<button>`/`<label>` elements and `aria-live` for the save status (Keystatic gets this through React Aria; a vanilla build has to do it by hand).
14. **Write files the way a human would.** Use a stable key order, unquoted YAML dates (Keystatic's `Date#toISOString` override trick works with the `yaml` package too: emit a plain scalar), trailing newline, and never touch untouched keys or the body. Our contract already specifies this, and it is the property that earns developer trust.
15. **Preview is our differentiator.** Keystatic's most-requested missing feature is in-context preview. We already run the real Astro dev server; making the preview pane the *actual page* (proxied same-origin, scroll-synced to the caret's heading, refreshed on save) is the one thing Crafting can do clearly better than Keystatic, Sanity's Presentation tool aside.

## 12. Implementation pieces we could reuse

- **ProseMirror + mdast** (Keystatic's stack, all MIT):
  - Reading: `mdast-util-from-markdown` + `micromark-extension-mdxjs` + `mdast-util-mdx` + GFM extensions.
  - Writing: `mdast-util-to-markdown` with explicit options `{bullet:'-', emphasis:'*', strong:'*', rule:'-', fences:true}` to match our files.
  - Converter: a small mdast↔PM converter in the style of [mdx/parse.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/mdx/parse.ts) (~460 lines) / [serialize.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/mdx/serialize.ts) (~290 lines). **Change** the `notAllowed`/`error` branches to produce a `raw` atom node holding `source.slice(node.position.start.offset, node.position.end.offset)`, and serialize it verbatim.
  - Constraint: our contract says "no new deps". That rules out this stack unless the contract changes. The fallback is a CodeMirror-free, `contenteditable`-free approach: a source textarea with Markdown-aware decorations, or a block-level editor (split by blank lines, so each block is either rendered or source). Lighter options to raise with the team: ProseMirror is ~100 KB min+gz; `@milkdown/*` or `tiptap` wrap it.
- **Minimal-diff save**: only re-serialize the changed region. Map top-level PM blocks to mdast `position` offsets and splice the edited blocks back into the original source. Untouched paragraphs, tables and HTML stay byte-identical. Keystatic does **not** do this; it's the main thing to improve.
- **Git-blob SHA as identity** ([trees.ts `blobSha`](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/trees.ts)): `sha1("blob " + len + "\0" + bytes)`. It is cheap, matches `git hash-object`, and later lets "changed since last commit" be computed with `git ls-files -s` if the project becomes a git repo.
- **Draft persistence** ([persistence.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/app/persistence.tsx)): store `{baseHash, files, savedAt}` per entry and show a relative-time toast through `Intl.RelativeTimeFormat` (built in, so no deps).
- **Insert-menu pattern** ([insert-menu.tsx](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/autocomplete/insert-menu.tsx)): items come from schema node specs (`insertMenu: {label, description, icon, command}`), so adding a component automatically adds a menu entry.
- **Input-rule table** ([rules.ts](https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/form/fields/markdoc/editor/inputrules/rules.ts)): regexes like `/^(#{1,6})\s$/`, `/^\s*([-+*])\s$/`, `/^```(\w+)?\s$/`, `/(?:^|[^!])\[(.*)\]\((.*)\)$/` port directly to any editor.
- **Path guard** (api-node `getIsPathValid`): reject `\`, `.`/`..` segments, and anything outside the allowed directories.

## 13. Short comparison notes (for the Sanity / Nuxt Studio angle)

- **Keystatic** wins on *DX and file fidelity* (but has the lossy-editor caveat) and loses on *preview and visual character*.
- **Sanity Studio** wins on structured editing, a customizable desk structure, real-time presence and Presentation (click-to-edit on the live page). It pays for that with a hosted content lake: content isn't files.
- **Nuxt Studio** wins on "edit the real page, file-backed": a live preview of the actual site, Markdown/MDC files, git commits.
- The pattern common to all three that our rejected prototype lacked: **the content is the hero** (the doc or the real page fills the screen and chrome recedes), backed by a **trustworthy round-trip** to the underlying storage.

## Sources (primary)

- Repo: https://github.com/Thinkmill/keystatic (cloned 2026-12-13; core 0.6.10)
  - Astro integration: https://github.com/Thinkmill/keystatic/blob/main/packages/astro/src/index.ts
  - Local API: https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/api/api-node.ts , https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/src/api/read-local.ts
  - App: https://github.com/Thinkmill/keystatic/tree/main/packages/keystatic/src/app (ItemPage.tsx, CollectionPage.tsx, entry-form.tsx, persistence.tsx, updating.tsx, required-files.ts, dashboard/, shell/sidebar/)
  - Editor: https://github.com/Thinkmill/keystatic/tree/main/packages/keystatic/src/form/fields/markdoc/editor
  - Design tokens: https://github.com/Thinkmill/keystatic/tree/main/design-system/primitives/tokens
  - Changelog: https://github.com/Thinkmill/keystatic/blob/main/packages/keystatic/CHANGELOG.md
- Docs: https://keystatic.com/docs/introduction , /installation-astro , /local-mode , /github-mode , /format-options , /entry-layout , /user-interface , /content-components , /fields/mdx , /fields/image , /fields/ignored , /recipes/astro-images , /recipes/real-time-previews , /recipes/astro-disable-admin-ui-in-production
- Screenshots viewed: https://thinkmill-labs.keystatic.net/keystatic-site/images/lseg2m1wjh53/entry-layout , .../vey9evf79e61/better-dev-admin-ui , .../b1q36g2ftnju/hero-keystatic-editor , .../q1xcdf0hg7ph/preview-button
- Issues and discussions: #1428, #1454, #1381, #1323, #1250, #1457, #1282, #643, #1071, #1447, #560, #930, #1344, #1380, #1488, #1116, #1109, #1337, #1515, discussion #826, discussion #1442
- Sentiment: HN https://news.ycombinator.com/item?id=45081752 , https://news.ycombinator.com/item?id=39469847 , https://news.ycombinator.com/item?id=39353916 ; https://jmduke.com/posts/microblog/keystatic ; https://nibras.co/articles/keystatic-the-last-framework-hop ; https://www.luckymedia.dev/insights/keystatic ; https://kahuk.com/tinacms-vs-keystatic-vs-decap-cms-which-git-based-cms-should-you-choose/ ; https://decapcms.org/compare/git-based-cms/ ; https://github.com/bbthorson/pinakes/pull/36 ; https://github.com/adrianoaraujods/obsidian-md/issues/63

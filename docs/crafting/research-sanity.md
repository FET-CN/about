# Sanity Studio: why its UI, UX and DX work, and what "Crafting" should take from it

Research for **Crafting**: a small, local, file-based CMS for the FlowEcho Astro site. It edits Markdown/MDX posts plus two JSON files (members, projects), has a dark design-studio aesthetic, and serves fewer than 10 developer/designer editors.
Compiled 2026-12-13. Screenshots I looked at are saved in `/tmp/flowecho-audit/sanity-img/`, and the Sanity UI theme source I read is in `/tmp/flowecho-audit/sanity-src/`. Raw Hacker News comments are in `/tmp/flowecho-audit/hn-sanity.txt`.

---

## 0. The short answer to "why is it good?"

Sanity is **not** good because it's an admin panel with a nice skin. It is good because:

1. **The UI is derived from a content model the developer writes as code.** Forms, list rows, search results, reference pickers and the document title are all *generated* from `defineType`/`defineField` plus a `preview` config. A team of developers is never stuck with a generic form, because the model *is* the UI.
2. **It has one consistent object grammar.** Every document, everywhere, appears as the same "preview" (title / subtitle / media). Every document has the same status language (Published / Draft / Edited N ago). Every document has the same action bar (Publish is primary, the rest sit behind "…"). Once you learn one screen you know them all.
3. **The navigation is spatial, not page-based.** You drill down through panes that stack to the right (Content → Type → Document → Referenced doc). The URL encodes the stack (`book;game-of-thrones`), so context is never lost and every state can be linked.
4. **There is no Save button.** Every keystroke is a patch. "Publish" is the only deliberate act. That turns "did I save?" anxiety into "is this live?", which is a much better question for a content tool.
5. **Craft in the details.** It runs on a real design system (Sanity UI). Text boxes are trimmed by ascender/descender so type aligns optically. Icon sizes are paired to font sizes. The spacing scale is non-linear (4, 8, 12, 20, 32, 52…). Every color token comes as a light/dark pair. Transitions are 100 ms. Dates read "Edited 3 hr ago" with the exact timestamp on hover. Tool icons were removed from the nav to cut noise.
6. **Preview became editing.** The Presentation tool puts the *real site* in an iframe next to the form. Clicking any text on the site opens and focuses the field that produced it. The site is the navigation.

Sanity's failures are the inverse of those strengths. When the model or structure isn't configured, editors see raw machinery: duplicate draft/published entries, internal singletons, `drafts.` IDs. The rich text editor is the weakest link. Preview wiring is admitted, even by Sanity, to be "clunky".

---

## 1. Core mental model, and how the UI expresses it

### 1.1 Schema as code
- Content types are TypeScript (`defineType`, `defineField`). They live in the repo and are reviewed in PRs. The same files generate the editing UI. ([schema types](https://www.sanity.io/docs/studio/schema-types), [studio product page](https://www.sanity.io/studio): "Schemas in TypeScript reviewed through pull requests")
- Field metadata that directly shapes UX: `title`, `description` (help text under the label; "Short description for editors of how to use the field"), `validation`, `hidden` / `readOnly` (boolean or a callback over the document, used for conditional fields), `options` (for example slug `source: 'title'` gives a **Generate** button), `deprecated` (renders read-only with a message), `group` (tabs that filter the form), and `fieldset`.
- Sanity says the point of conditional fields and groups is cognitive load: "show or hide Sanity Studio fields depending on what your content teams are trying to accomplish" ([blog: delightful editorial experiences](https://www.sanity.io/blog/how-sanity-helps-you-build-delightful-editorial-experiences)).
- Users cite this as *the* differentiator: one team said schema-as-code "is the thing that sold us on Sanity over Contentful" ([headlesscms.guide](https://headlesscms.guide/guides/the-case-for-schema-as-code-in-a-headless-cms)).

### 1.2 Documents, drafts, published
- There are three states that share one logical ID: **published** (`movie_1`), **draft** (`drafts.movie_1`), and **version** (`versions.<release>.movie_1`). Creating a document, or editing a published one, creates a draft. Publishing copies the draft over the published document. ([drafts docs](https://www.sanity.io/docs/content-lake/drafts))
- Escape hatches: `liveEdit: true` on a type removes drafts (edits go straight to published). `document.drafts.enabled: false` turns drafts off globally.
- **The UI vocabulary** (from screenshots and docs):
  - The document header has status chips, `● Published` (green dot) and `● Draft` (amber dot), as segmented pills at top left. They also act as a *perspective switch*: click "Published" to see the read-only published version. (Screenshot `doc3.jpg`/`doc4.jpg`, [history experience](https://www.sanity.io/docs/user-guides/history-experience))
  - The document footer shows a status dot plus "**Published Aug 28** Edited Aug 28" on the left, and the primary **Publish** button (upload-arrow icon) plus a "…" menu on the right (`structure1.jpg`). When nothing has changed, Publish is greyed out ("Published 1 min. ago", `overlays.jpg`).
  - List rows carry a small status dot at the right edge. In Studio 6.x these were redesigned as status rings, and hovering shows a popover with every version: "Published 2 days ago", "Edited 3 hr ago" ([changelog 6.10](https://www.sanity.io/docs/changelog/studio-Ni4xMC4x), [6.22](https://www.sanity.io/docs/changelog/studio-Ni4yMi4w)).
  - Editors' cheat sheet: green = published, orange = draft, both = published with unpublished edits. "An orange border appears to right edge on fields that have unpublished edits" ([SanityPress guide](https://sanitypress.dev/docs/how-to-make-edits)). That is a **per-field dirty indicator relative to published**.
- **Autosave:** "Edits are automatically saved as a draft as you type; no need to manually save." Pressing ⌘S doesn't save. It shows an *autosave reminder* toast ([shortcuts](https://www.sanity.io/docs/studio/sanity-studio-keyboard-shortcuts)), so the habit is acknowledged without adding a fake action.

### 1.3 References
- A reference field is a search-as-you-type picker that renders the target as its preview row. **References in Place** (v2.23) adds a "Create new" button that makes the target inline (honouring initial-value templates), and a clickable preview that **opens the referenced document in a new pane to the right** without leaving the current one ([reference type](https://www.sanity.io/docs/studio/reference-type), [Obvious features aren't obviously made](https://www.sanity.io/blog/obvious-features-aren-t-obviously-made)).
- That blog post is a good lesson in craft. The feature took more than 3 years because referencing unpublished drafts broke referential integrity. The fix was weak references that are "strengthened at publish time". Validation now blocks publishing a document that references an unpublished one. The picker merges draft and published results and shows two icons for which variants exist.

### 1.4 Previews: one object grammar everywhere
- `preview: { select: {title, subtitle, media}, prepare() }` defines **one** compact representation per type. It is reused in document lists, arrays, reference inputs, global search results, and (since 3.24) the large title at the top of the form ([previews docs](https://www.sanity.io/docs/studio/previews-list-views)).
- In practice the list row in `structure1.jpg` is "Blade Runner (1982)" over "Harrison Ford, Rutger Hauer" with a poster thumbnail. In `doc2.jpg`, "Geodesic cabin" sits over "/2019/12/geodesic-cabin" with a DRAFT badge. A missing value is surfaced *in the subtitle*: "What you see is all you get / **Missing publishing date**". **Lists can carry validation and status.**

---

## 2. Navigation and information architecture

### 2.1 Studio chrome (`structure1.jpg`, `structure2.jpg`, `overlays.jpg`)
- There is one thin top bar. Left: workspace mark and name ("Sci-Fi Movies"), a **+ Create** button, and a search icon. Centre: tools as **text-only tabs** (Structure · Presentation · Vision · Schedules). Right: help, presence, Tasks, and avatar.
- The 3.23 refresh **removed tool icons** from the nav and reduced elements "to align it with what you expect for modern tooling". It also cleaned up list noise, made it easier to tell documents from folders, added a large document title "so editors can see where they are", showed human-readable dates with the exact time on hover, and added "simple animations" ([changelog 3.23](https://www.sanity.io/docs/changelog/f75445eb-3c3e-4d1e-986d-71a61223aa83)).

### 2.2 Structure tool: horizontally stacked panes
- Pane kinds: **list** (static menu such as Settings / Projects / People), **document list** (a live, GROQ-filtered list with infinite scroll), **document** (the form plus optional extra views), and **custom component** ([structure builder intro](https://www.sanity.io/docs/studio/structure-builder-introduction)).
- "Selecting an item opens a new pane to the right, and the previous pane moves left." Panes **collapse** to a thin vertical strip when space runs out, when more panes open, or when you click the title. The root pane is the "Content" list.
- **URL = stack of pane IDs** separated by `;` (`/structure/movie;blade-runner`). Every state is deep-linkable, and reload restores it.
- Layout seen in `structure1.jpg`: column 1 is about 290 px ("Content": Movie / Person / Screening, each with a small icon and a chevron). Column 2 is about 290 px ("Movie", with a + and a … in the header, then "Search list", then rows with a 28 px thumbnail, a bold title and a muted subtitle; the selected row is filled with the accent colour). Column 3 takes the rest of the width for the document. The **form column is centred with a max-width of about 500 px** inside the document pane, with lots of side whitespace. It reads like a document, not a spreadsheet.
- Document pane header: title on the left. On the right are a link icon, a comment icon, "…", and close. Below that sits a "Latest revision ▾" selector. **View tabs** (Editor / Web Preview / SEO Preview, or Editor / Feedback / Incoming references) let one document have several views ([doc2.jpg], [doc3.jpg]).
- `S.documentTypeListItems()` gives a sensible default with zero config. Customising means adding singletons ("Settings"), grouping, and filtered lists such as "Lessons (EN)".

### 2.3 Search, create, keyboard
- **⌘K / Ctrl+K** opens global search from anywhere. It is fully keyboard-navigable, filters by type, keeps recent searches, and supports field weights ([search config](https://www.sanity.io/docs/studio/studio-search-config), [shortcuts](https://www.sanity.io/docs/studio/sanity-studio-keyboard-shortcuts)). Inside the Portable Text editor, ⌘K becomes "add link".
- Document shortcuts: Ctrl+Alt+P publish, Ctrl+Alt+D delete, Ctrl+Alt+I inspect JSON, Ctrl+Alt+O open preview, ⌘+Enter fullscreen rich text. Shortcuts are **shown inline in menus** as `kbd` chips (`doc5.jpg`: "Inspect  Ctrl Option I").
- **+ Create** is global and type-aware, and it uses *initial value templates* (for example "New English lesson" pre-fills the language).

---

## 3. The editing experience

### 3.1 Form rendered from schema
- Each field is a label (medium weight, about 13 px), a muted description line, and the input. There is generous vertical rhythm between fields, about 40–50 px in `structure1.jpg`, versus label-to-input gaps of about 8 px. **Grouping comes from proximity, not boxes.**
- Field-level affordances appear in the label row at the right: "…" (field actions such as copy/paste) and a comment-add icon. In `overlays.jpg` a **presence avatar** sits beside the field another person is editing.
- Field groups appear as small tab chips ("All fields · Main · SEO", `doc3.jpg`). The slug field has an inline **Generate** button. Images have a hotspot and crop editor ("Crop with rectangle and adjust the circle to specify area always visible", `comments.jpg`).
- Arrays of objects render as preview rows you can drag. Block objects in rich text render as **preview cards** (icon tile, title, subtitle, "…"), as in `realtime.jpg` "Get up and running / Video playlist".

### 3.2 Portable Text editor
- It stores rich text as JSON blocks: spans, marks, annotations, and custom inline and block objects ([portabletext.org](https://www.portabletext.org/)). The toolbar is a style dropdown ("Normal/Body ▾"), icon decorators (B, I, `<>`, link), lists, an insert menu for custom blocks ("Code Block", "Image"), and a fullscreen/expand toggle ([PTE config](https://www.sanity.io/docs/studio/portable-text-editor-configuration)).
- Strength: structured content (you can query, render it differently per surface, and embed custom components).
- Weakness: it is the #1 complaint (§7). On HN: "Please for the love of god fix the rich text editor. It's a great CMS for everything but writing text." ([HN](https://news.ycombinator.com/item?id=46261020)). Also: "It's pretty easy for a paragraph of text to take 200 lines of Sanity JSON" ([HN, smoyer](https://news.ycombinator.com/item?id=30415265)). A data-loss regression forced npm deprecation of v6.9.2–6.14.0 in 2026 ([DXP Scorecard](https://www.dxpscorecard.com/platform/sanity)).

### 3.3 Validation
- Rules use chained `Rule.required().min().max()`, `warning()` vs error, `custom()` (it can be async, gets document/parent/path context, and can target child paths), plus document-level rules ([validation](https://www.sanity.io/docs/studio/validation)).
- **Errors block Publish. Warnings don't.** Messages show inline under the field, and array rows get a tone marker. List previews can surface "Missing publishing date".
- Complaint: errors on deeply nested things (annotations) are "nearly impossible to find" (GitHub, via [DXP Scorecard](https://www.dxpscorecard.com/platform/sanity)).

### 3.4 Presence and real-time
- Every edit is a patch broadcast over WebSocket. Avatars show in the nav, in list rows, and beside the field being edited. Remote cursors appear in rich text (the green caret flag in `realtime.jpg`).
- Users: "the first CMS that genuinely eliminates the 'who has this document open' problem". From HN: "best data structure flexibility by a mile, with the ability to have multiple user draft states… Once you're set up with your schema, the UI is easy enough for non-developers" ([HN, blakeburch](https://news.ycombinator.com/item?id=45118608)).

### 3.5 History and review changes (`doc3.jpg`, `doc4.jpg`, `doc5.jpg`)
- You open it from "…" → History, or by clicking the status in the footer. It is a right-hand **inspector panel** with tabs "History | Review changes" and an info note: "Showing the history for the **Draft** version of this document."
- Timeline rows show an avatar with a small badge icon (green upload arrow = Published, amber pencil = Edited), the verb, and relative time ("Edited · 5 days ago"). Selecting a row puts the form in read-only revision mode. The footer then reads "Revision from **Oct 30, 2025 @ 3:51:07 PM**" with an amber **Revert to revision** button, and a banner offers "Go back to published version".
- Review changes is an inline diff with deleted text struck through, inserted text highlighted yellow, and a hover card showing "CHANGED BY · Kim · 1h" (`realtime.jpg`). Reverts can be **per field**.
- The "…" menu holds Create new task · History · Inspect (with kbd) · Compare versions · Inline changes · Copy document · Paste document.

### 3.6 Document actions
- The defaults are **Publish, Unpublish, Delete, Duplicate, Discard changes, Restore**. The primary action is the footer button and the rest go in the footer "…" menu. Each action is a function that returns `{label, icon, tone, disabled, title(tooltip), shortcut, onHandle, dialog: confirm|popover|modal}` ([actions API](https://www.sanity.io/docs/studio/document-actions-api)). Unpublish only appears when a published version exists. The disabled Publish button carries a tooltip explaining why (validation errors, or no changes).
- Actions and badges can be replaced per type with `document.actions: (prev, ctx) => …`.

---

## 4. Preview, the Presentation tool and visual editing

- **Why it exists** (Sanity): structured content makes editors "understand the content model to find what they need". Presentation removes that by letting them start from the page ([Introducing Presentation](https://www.sanity.io/blog/introducing-presentation)). Even Westvang: the goal is "clear, easy-to-access understanding of how their changes appear everywhere".
- **UI** (`overlays.jpg`): on the left is an iframe of the real site. A toolbar above it holds an **Edit toggle** (switch), refresh, a URL field ("/"), open-in-new-tab, a perspective dropdown ("Drafts ▾"), a mobile-viewport toggle, and share. On the right is the normal document pane. Hovering an element on the site draws a 1 px accent outline with a **tab label** showing the document title ("⚙ Visual Editing"). Clicking it focuses the field in the form. A caution callout says "**This document is used on all pages**". A "**Used on one page**" disclosure in the form lists locations (`doc3.jpg`).
- **Wiring:**
  - The Studio hosts the site in an iframe. The two talk over postMessage ("Comlink").
  - The site runs `enableVisualEditing()` only in draft mode. It scans the DOM for `data-sanity="id=…;type=…;path=…;base=…"` attributes, or for **stega**: string values carrying about 800 zero-width Unicode chars that encode a Content Source Map entry (doc id, type, field path) ([stega](https://www.sanity.io/docs/visual-editing/stega), [overlays](https://www.sanity.io/docs/visual-editing/visual-editing-overlays)).
  - Overlays are transparent and flash for 1.5 s on load. Hover adds a coloured border plus a title tab. Hold Alt (or ⌘\) to hide them, and Esc to unfocus. Only elements at least 30% visible get handlers.
  - `resolve.mainDocuments` maps routes to documents, so navigating the iframe opens the matching document. `resolve.locations` maps documents to URLs for the "Used on" list ([configuring Presentation](https://www.sanity.io/docs/visual-editing/configuring-the-presentation-tool)).
- **Pitfalls Sanity documents:** stega in attributes, `<head>`, URLs or dates "always causes bugs". Non-strings can't be encoded. Sanity itself concedes "Preview workflows are clunky" and that adding data attributes everywhere "feels unnecessary" ([You should never build a CMS](https://www.sanity.io/blog/you-should-never-build-a-cms)). An HN reader agreed: "I hate this about headless CMSs" ([HN](https://news.ycombinator.com/item?id=46261020)).

---

## 5. DX

- **Minimum viable Studio** is 2 required keys plus one plugin ([configuration](https://www.sanity.io/docs/studio/configuration)):
  ```ts
  export default defineConfig({ projectId, dataset, plugins: [structureTool()], schema: { types } })
  ```
  With just that you get the structure panes, live lists, forms, validation, search, history, drafts/publish, dark mode and presence, all from the schema.
- **Progressive disclosure of customization**: schema options → `preview` → structure builder → document actions/badges → custom input components (`form.components`) → custom panes/views → full tools (`tools: [{name,title,component}]`). Every extension point receives `prev` so you *modify* the defaults rather than rebuild them.
- **Plugins are functions** (`structureTool()`, `presentationTool({...})`). Config is plain TS and can vary by env or user. The dev server is Vite with fast HMR ([v3 dev preview](https://www.sanity.io/blog/sanity-studio-v3-developer-preview)).
- **Embeddable**: Studio is a React component, so it can mount at `/studio` inside Next or Astro (`@sanity/astro` with `studioBasePath: '/studio'`). Caveats: CORS setup, hash routing on static output, HMR sometimes freezing it, and Vite/CSP conflicts ([embedding in Astro](https://www.sanity.io/docs/astro/embedding-studio-in-astro)).
- TypeGen generates types from schema and queries. A data-loss-free JSON "Inspect" view (Ctrl+Alt+I) is always one shortcut away, which builds developer trust.
- **Why it succeeded commercially:** the founders came from Bengler, a design agency (Oslo) that built sites for OMA and Diller Scofidio + Renfro. Westvang won Norway's top design prize ([ev3n.net](https://ev3n.net/about), [CMS-Connected](https://www.cms-connected.com/PromoNews/These-Norwegian-s-Out-to-Kill-%E2%80%98Monolithic%E2%80%99-CMS)). "We built Sanity as we needed a way to properly structure content beyond what any current system would let us." Other factors: an open-source Studio, a generous free tier (20 seats), real-time as a default rather than an add-on, and design quality as brand. On HN Westvang self-identifies as "designer / co-founder" ([HN](https://news.ycombinator.com/item?id=15697120)).

---

## 6. Visual design details that make it feel crafted

All values below come from the Sanity UI source, `packages/ui/src/theme/defaults/*.ts` (copies are in `/tmp/flowecho-audit/sanity-src/`).

- **Spacing scale:** `[0, 4, 8, 12, 20, 32, 52, 84, 136, 220]`. It is near-Fibonacci. Small steps are tight and big steps jump, which produces strong grouping-by-proximity.
- **Radius:** `[0, 1, 3, 6, 9, 12, 21]`. Inputs and buttons use small radii (3–6) and cards/popovers use larger ones.
- **Type:** Inter with a system fallback. Four roles each have their own scale:
  - text: 10/15, **13/19**, 15/23, 18/27, 21/31
  - heading: 13, 16, 21, 27, 33, 38, at weights 700–900
  - **label**: 8.1–15 px, weight 600+, letter-spacing 0.5, used for UPPERCASE micro-labels like "CHANGED BY"
  - code: ui-monospace
  - Every size defines `ascenderHeight`/`descenderHeight`. Sanity UI **trims the text box to the cap and baseline** (capsize-style), so padding is optically exact. Every size also defines a paired **iconSize** (e.g. 13 px text → 21 px icon, 15 → 25), so icons and text always match.
- **Borders:** 1 px everywhere, a 0.5 px outline on cards, and a 1 px focus ring at -1 offset (inset). Shadows have 5 levels, each built from umbra + penumbra + ambient layers.
- **Color:** every token is a `[light, dark]` pair (`bg: ['50','950']`, `fg: ['800','200']`, `border: ['200','800']`, `muted.fg: ['700 75%','300 75%']`), so dark mode is designed, not inverted. Semantic **tones** are `default, neutral, primary, positive, caution, critical, suggest` (purple), and they are used consistently: green = published, amber = draft/edited/revision, red = destructive/unpublish, purple = AI/suggest. Badges use tinted backgrounds with saturated text ("Add" green, "Change" amber, "Unpublish" red in `releases.jpg`).
- **Motion:** button colour transitions are 100 ms, the switch is 150 ms ease-out, and there are optional animations for popover, tooltip and menu. It is restrained.
- **Iconography:** `@sanity/icons` is a single-weight outline set sized to the 25 px grid (link, comment, sparkle, split-pane, close in the doc header). Icons are removed where labels suffice (nav tabs).
- **Density:** 13 px base text in chrome, 15 px in content inputs, and about 44 px list rows with a thumbnail and two lines. The form column is narrow (about 500–640 px) and centred.
- **Microcopy:** short, editor-language, and stated as facts. "Published Aug 28 · Edited Aug 28", "Missing publishing date", "This document is used on all pages", "Used on one page", "Showing the history for the Draft version of this document", "You are viewing a read-only document that was published as part of *docs: …*. It can't be edited", "Revert to revision", "Go back to published version", "Search list", and "+ Create".
- **Dark mode** (`doc3.jpg`): near-black background, panels one step lighter, borders barely visible, muted labels at about 75% opacity. Read-only state dims the whole form instead of greying each input.

---

## 7. What users complain about (avoid these)

| Complaint | Evidence | Lesson for Crafting |
|---|---|---|
| Rich text editor is bad for *writing* | HN "for the love of god fix the rich text editor" ([link](https://news.ycombinator.com/item?id=46261020)); 2026 data-loss regression ([DXP](https://www.dxpscorecard.com/platform/sanity)); "side panel takes HALF THE SCREEN… edit bar disappears" (Product Hunt) | Writing must be first-class: a focus/fullscreen mode, Markdown/MDX kept as text (no JSON AST round trip), and no lost keystrokes. |
| Portable Text is opaque JSON; Markdown migration pain | "200 lines of Sanity JSON" per paragraph ([HN](https://news.ycombinator.com/item?id=30415265)); "Why I ditched Sanity for MDX" ([Medium](https://medium.com/@akshaygupta.live/why-i-ditched-sanity-cms-for-mdx-and-never-looked-back-78b3174f6e56)) | Keep files human-readable and diffable. The file on disk is the source of truth. |
| Preview wiring is clunky | Sanity's own admission ([blog](https://www.sanity.io/blog/you-should-never-build-a-cms)) | Since we own the Astro site, preview should be zero-config. |
| Draft/published duplication confuses editors | Editors see `drafts.x` and `x` side by side: "Which one is published? Why are there two?" ([dev.to](https://dev.to/nayankyada/how-i-use-sanitys-structure-builder-to-hide-draft-noise-and-speed-up-editor-workflow-5624)); an onboarding plugin exists just to explain it ([plugin](https://www.sanity.io/plugins/sanity-plugin-editor-onboarding)) | One row per document, with state shown as a dot, never as two entries. |
| Autosave ambiguity in modals | "Necessary to click the 'x' button… to save" ([#2428](https://github.com/sanity-io/sanity/issues/2428)) | If you autosave, say so ("Saved"), and give a visible Done. |
| Default structure exposes internals | Redirects and settings singletons shown to editors ([dev.to](https://dev.to/nayankyada/sanity-studio-editor-experience-why-editors-avoid-it-and-the-fix-3d0n)) | Curate the root list. With only 3 collections, there is no excuse. |
| Performance on big docs/arrays, Safari jank | [#2445](https://github.com/sanity-io/sanity/issues/2445) (900+ refs), [#3185](https://github.com/sanity-io/sanity/issues/3185) (typing lag on autosave), [#15135](https://github.com/sanity-io/sanity/issues/15135) (nested CSS grid in Safari) | Keep the DOM shallow, debounce writes, virtualize long lists. |
| Learning curve and proprietary concepts (GROQ, perspectives, stega) | G2 "steep learning curve" is the top con ([DXP](https://www.dxpscorecard.com/platform/sanity)) | Use no new query language. Config is just a TS schema next to Astro's content collections. |
| Pricing cliffs and lock-in | "generous… then… essentially a trap" ([HN](https://news.ycombinator.com/item?id=42715341)) | N/A (local), but it reinforces the plain-files value. |
| Upgrade churn | "third major version in about a year" ([DXP](https://www.dxpscorecard.com/platform/sanity)) | Keep the surface small. |

---

## 8. Patterns for Crafting (local, file-based, single-site, under 10 devs/designers)

**Adopt:**

1. **Schema is the UI.** Derive everything from a single schema. Ideally reuse Astro content-collection Zod schemas, plus a thin `crafting.config.ts` for UI hints: `title`, `description`, `group`, `hidden(doc)`, `preview: {title, subtitle, media}`. There should be no hand-built forms per type. Field help text renders as a muted line under the label.
2. **One preview grammar.** Each type defines `preview` (title, subtitle, media). Use it in the list, in member/project reference pickers, in ⌘K results, in the editor title, and in the "Used on" list. Example for members: avatar, name, role. Projects: cover, title, year · client. Posts: cover, title, date, or "Missing cover" in caution tone.
3. **Panes, not pages.** Use 2–3 columns that slide (Collections → Items → Editor). The editor can push a 4th pane for a referenced member or project. Encode the stack in the URL (`/crafting/posts;hello-world`), so reload and links restore state. Collapse old panes to a slim vertical title strip.
4. **Draft vs published, file-native.** Autosave every keystroke to a shadow draft (for example `.crafting/drafts/<path>`, or an in-memory buffer persisted to localStorage). **Publish** writes the real `.md`/`.mdx`/JSON file (optionally `git add`). Show the status chips `● Published` / `● Draft` / both. Show "Edited 3 min ago" with the exact time on hover. Add a per-field right-edge amber bar where the draft differs from the file on disk. Use **Discard changes** instead of "Cancel". There is no Save button, and ⌘S shows a "Saved automatically" toast.
5. **Action bar with exactly one primary.** The footer shows the status on the left and **Publish** on the right (disabled, with a tooltip explaining why: "No changes" or "2 errors"). "…" holds Duplicate, Discard changes, Delete (with confirm), Reveal in Finder/editor, Copy path, and Inspect raw file. Shortcuts: ⌘⌥P publish, ⌘K search, Esc close, ⌘↵ focus mode. Show shortcuts as kbd chips inside menus.
6. **Validation that gates Publish.** Errors (from Zod) block, warnings advise ("Description over 155 chars"). Show them inline under the field, as a count on the Publish button tooltip, and as a caution dot plus subtitle on the list row ("Missing cover image").
7. **Live site as the editor's canvas (local Presentation).** Show the Astro dev server in an iframe beside the form. Keep it simple: no stega. In dev or `?crafting` mode, emit `data-crafting="posts/hello.md#title"` from the few components that render content. A small overlay script outlines on hover with a title tab and click → `postMessage` → focus the field. Map route ↔ document both ways (`/blog/[slug]` ↔ `posts/[slug].md`, `/~nickname` ↔ `members.json[nickname]`). Hold ⌥ to hide overlays. HMR gives live update almost for free. Add a "Used on N pages" disclosure for members and projects.
8. **Writing-first body editor.** Keep Markdown/MDX as text, with a polished editor (CodeMirror 6 with markdown decorations: headings sized, emphasis rendered, links collapsed) and a fullscreen focus mode (⌘↵). Use a slash or insert menu for MDX components, rendered as **preview cards** (icon tile, name, props summary, "…") rather than raw JSX blocks. Never round-trip through a lossy AST.
9. **References in place.** In a project, "team" picks members via a search popover showing preview rows. Each chosen member is a preview chip that opens in the next pane. Offer "+ Create new member" inline with initial values.
10. **History from git.** The inspector panel has "History | Changes". `git log --follow <file>` gives rows with avatar (git author), verb (Published/Edited) and relative time. `git diff` gives Review changes, with inline strike-through for deletions and a highlight for insertions. Offer **Revert to this version**, and a per-field revert for JSON items.
11. **⌘K that searches content, not just commands.** Fuzzy search across posts, members and projects, with preview rows, type filters, and recent items. The same palette also runs actions ("New post", "Publish", "Open on site").
12. **Design-system discipline, in the FlowEcho dark palette.**
    - Use a non-linear spacing scale (4/8/12/20/32/52/84).
    - Use cap-trimmed text (`text-box: trim-both cap alphabetic`) and icon sizes paired to text sizes.
    - Use 1 px hairlines and a 1 px inset focus ring, with tokens defined as light/dark pairs (design dark first).
    - Limit tones to default / positive (published) / caution (draft, edited) / critical (delete) / suggest.
    - Use 100–150 ms colour transitions and no decorative motion. Put the one expressive moment on publish (for example the dot morphing from amber to green).
    - Keep the form column centred at about 560–640 px, with a large document title in the site's display face so the editor feels like the site, not like WordPress.
    - Write microcopy as facts: "Published 2 days ago", "Used on 3 pages", "Missing cover image".
13. **Thin chrome.** One top bar: site mark, + Create, ⌘K, text-only tool tabs (**Content · Site**, i.e. Structure and Presentation), and the git branch/status at right. No icon-plus-label sidebars and no dashboard landing page. The root pane *is* the home.
14. **Empty and first-run states that teach the model.** "No posts yet. Create the first one (⌘N)". In an empty editor, a muted title placeholder in the display face. When no fields are invalid, show nothing (absence of chrome).

**Skip (these need a hosted backend or aren't worth it at this scale):**
- Real-time multiplayer patches, presence avatars, and remote cursors. Instead, watch files with chokidar and show a "Changed on disk, reload?" banner, plus an optional "Eliot is editing this" via a lockfile.
- Content Lake, GROQ and perspectives. Content Releases and scheduling (use git branches if needed).
- Stega and Content Source Maps (we control the components, so explicit `data-crafting` attributes are simpler and safer).
- Comments and Tasks (use GitHub PRs/issues). AI Assist and Canvas. Media Library service (use the `public/` or `src/assets` folder picker with a hotspot/crop UI if you want).
- Portable Text JSON (keep Markdown/MDX).
- Hosted Studio, roles, and SSO (it's local).

---

## 9. Screenshots referenced (local copies)
- `sanity-img/structure1.jpg`: light Studio, three panes (Content / Movie list / Blade Runner form), footer "Published Aug 28 · Edited Aug 28" and a black Publish button. Source: [structure tool docs](https://www.sanity.io/docs/studio/structure-tool).
- `sanity-img/structure2.jpg`: custom-themed (teal) nav with Structure · Presentation · Vision · Visualizer, nested lists Lessons → Lessons (EN) → document rows with amber/grey status dots.
- `sanity-img/overlays.jpg`: Presentation tool with the iframe, an Edit toggle, the outlined "Visual Editing" heading with a label tab, the form with a "used on all pages" callout, and a presence avatar on the field. Source: [overlays docs](https://www.sanity.io/docs/visual-editing/visual-editing-overlays).
- `sanity-img/doc3.jpg`, `doc4.jpg`, `doc5.jpg`: dark mode, the Published/Draft chips, the History panel with green/amber badges, "Revert to revision", and the "…" menu with kbd hints. Source: [history experience](https://www.sanity.io/docs/user-guides/history-experience).
- `sanity-img/doc2.jpg`: older v2 anatomy of a List, a Document list and a Document (with a DRAFT badge and "Missing publishing date" subtitle).
- `sanity-img/realtime.jpg`, `comments.jpg`, `releases.jpg`: marketing renders of the PTE toolbar, the review-changes diff, the hotspot/crop editor, comments, and release badges. Source: [sanity.io/studio](https://www.sanity.io/studio).

## 10. Key sources
- Docs: [configuration](https://www.sanity.io/docs/studio/configuration) · [schema types](https://www.sanity.io/docs/studio/schema-types) · [drafts](https://www.sanity.io/docs/content-lake/drafts) · [structure builder](https://www.sanity.io/docs/studio/structure-builder-introduction) · [previews](https://www.sanity.io/docs/studio/previews-list-views) · [validation](https://www.sanity.io/docs/studio/validation) · [document actions API](https://www.sanity.io/docs/studio/document-actions-api) · [shortcuts](https://www.sanity.io/docs/studio/sanity-studio-keyboard-shortcuts) · [search](https://www.sanity.io/docs/studio/studio-search-config) · [history](https://www.sanity.io/docs/user-guides/history-experience) · [PTE config](https://www.sanity.io/docs/studio/portable-text-editor-configuration) · [reference type](https://www.sanity.io/docs/studio/reference-type) · [visual editing](https://www.sanity.io/docs/visual-editing/introduction-to-visual-editing) · [Presentation config](https://www.sanity.io/docs/visual-editing/configuring-the-presentation-tool) · [overlays](https://www.sanity.io/docs/visual-editing/visual-editing-overlays) · [stega](https://www.sanity.io/docs/visual-editing/stega) · [Astro embed](https://www.sanity.io/docs/astro/embedding-studio-in-astro)
- Changelog: [3.23 UI refresh](https://www.sanity.io/docs/changelog/f75445eb-3c3e-4d1e-986d-71a61223aa83) · [6.10 status icons](https://www.sanity.io/docs/changelog/studio-Ni4xMC4x) · [6.22 version popovers](https://www.sanity.io/docs/changelog/studio-Ni4yMi4w)
- Blog: [Obvious features aren't obviously made](https://www.sanity.io/blog/obvious-features-aren-t-obviously-made) · [Introducing Presentation](https://www.sanity.io/blog/introducing-presentation) · [v3 developer preview](https://www.sanity.io/blog/sanity-studio-v3-developer-preview) · [delightful editorial experiences](https://www.sanity.io/blog/how-sanity-helps-you-build-delightful-editorial-experiences) · [You should never build a CMS](https://www.sanity.io/blog/you-should-never-build-a-cms)
- Design system: [Sanity UI](https://www.sanity.io/ui) · [sanity-io/ui theme defaults](https://github.com/sanity-io/ui/tree/main/packages/ui/src/theme/defaults)
- Sentiment: HN [46261020](https://news.ycombinator.com/item?id=46261020), [45118608](https://news.ycombinator.com/item?id=45118608), [30415265](https://news.ycombinator.com/item?id=30415265), [42715341](https://news.ycombinator.com/item?id=42715341), [15697120](https://news.ycombinator.com/item?id=15697120), [43027025](https://news.ycombinator.com/item?id=43027025) · GitHub [#2428](https://github.com/sanity-io/sanity/issues/2428), [#2445](https://github.com/sanity-io/sanity/issues/2445), [#3185](https://github.com/sanity-io/sanity/issues/3185), [#15135](https://github.com/sanity-io/sanity/issues/15135), [#1358](https://github.com/sanity-io/sanity/issues/1358) · [DXP Scorecard](https://www.dxpscorecard.com/platform/sanity) · [dev.to on draft noise](https://dev.to/nayankyada/how-i-use-sanitys-structure-builder-to-hide-draft-noise-and-speed-up-editor-workflow-5624) · [SanityPress editor guide](https://sanitypress.dev/docs/how-to-make-edits)

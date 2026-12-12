// Ties a block editor to the live preview through source lines.
// The site marks rendered blocks with data-crafting-line (src/lib/markdown.mjs); blockLines() gives the start line
// of each top-level editor block. Both count from the first body line, so one line number names one block on both sides.
import { debounce } from "../lib/dom.js";
import { blockLines } from "../../shared/markdown.mjs";

/** Distance from the top of each pane at which "the block being read" is measured. */
const READING_LINE = 90;
/** How long after a wheel / touch / key event a scroll counts as the reader's (and so drives the other side). */
const USER_SCROLL_MS = 400;

const normalise = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * linkEditorToPreview({ editor, preview, mdx }) → { reveal, followCursor, attach(scroller), detach }
 * - reveal({ line, text }): a click in the preview; selects the matching paragraph in the editor.
 * - followCursor(): the caret moved; shows its block in the preview.
 * - attach(scroller): scroll sync between the editor's scroll container and the preview (split view).
 */
export function linkEditorToPreview({ editor, preview, mdx }) {
  const lines = () => blockLines(editor.getJSON(), { mdx });
  /** The last top-level block starting at or before `line`; blocks sharing a start line keep the first. */
  const blockIndexFor = (line) => {
    const starts = lines();
    let index = 0;
    starts.forEach((start, i) => start != null && start <= line && start > (starts[index] ?? -Infinity) && (index = i));
    return index;
  };
  const posOfBlock = (index) => {
    let pos = 0;
    for (let i = 0; i < index && i < editor.state.doc.childCount; i++) pos += editor.state.doc.child(i).nodeSize;
    return pos;
  };

  const reveal = ({ line, text }) => {
    const pos = posOfBlock(blockIndexFor(line));
    const block = editor.state.doc.nodeAt(pos);
    if (!block) return;
    // Inside a list, quote, table or footnote, land on the paragraph whose text was clicked.
    const probe = normalise(text).slice(0, 24);
    let targetPos = pos;
    if (probe && !block.isTextblock) {
      block.descendants((node, offset) => {
        if (targetPos !== pos) return false;
        if (node.isTextblock && normalise(node.textContent).includes(probe)) {
          targetPos = pos + 1 + offset;
          return false;
        }
        return true;
      });
    }
    editor.chain().focus().setTextSelection(targetPos + 1).run();
    const dom = editor.view.nodeDOM(targetPos) ?? editor.view.nodeDOM(pos);
    dom?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    dom?.classList?.remove("flash");
    void dom?.offsetWidth;
    dom?.classList?.add("flash");
  };

  const followCursor = debounce(() => {
    const { $from } = editor.state.selection;
    const start = lines()[$from.index(0)];
    if (start != null) preview.reveal({ line: start, text: $from.parent.textContent });
  }, 400);

  /* Scroll sync: whoever the reader is scrolling drives the other side. */
  let scroller = null;
  let userScrollUntil = 0;
  const markScrolling = () => (userScrollUntil = Date.now() + USER_SCROLL_MS);
  const blocks = () => [...editor.view.dom.children];

  const syncPreview = () => {
    if (preview.element.hidden || Date.now() > userScrollUntil) return;
    const children = blocks();
    if (!children.length) return;
    const readingLine = scroller.getBoundingClientRect().top + READING_LINE;
    const firstTop = children[0].getBoundingClientRect().top;
    // Above the body (title, settings): move through the page's head proportionally.
    if (firstTop > readingLine) return preview.syncTo({ head: Math.min(1, scroller.scrollTop / Math.max(1, firstTop - readingLine + scroller.scrollTop)) });
    const index = children.findIndex((child) => child.getBoundingClientRect().bottom > readingLine);
    const start = lines()[index];
    if (index < 0 || start == null) return;
    const rect = children[index].getBoundingClientRect();
    preview.syncTo({ line: start, ratio: Math.min(1, Math.max(0, (readingLine - rect.top) / Math.max(1, rect.height))) });
  };

  const followPreview = ({ line, ratio = 0, head }) => {
    if (!scroller || Date.now() < userScrollUntil) return;
    const children = blocks();
    if (!children.length) return;
    const paneTop = scroller.getBoundingClientRect().top;
    const offsetOf = (element) => element.getBoundingClientRect().top - paneTop + scroller.scrollTop;
    if (head != null) return scroller.scrollTo({ top: head * Math.max(0, offsetOf(children[0]) - READING_LINE), behavior: "instant" });
    const child = children[blockIndexFor(line)];
    if (!child) return;
    scroller.scrollTo({ top: offsetOf(child) - READING_LINE + child.getBoundingClientRect().height * ratio, behavior: "instant" });
  };

  return {
    reveal,
    followCursor,
    attach(element) {
      scroller = element;
      for (const type of ["wheel", "touchmove", "keydown"]) scroller.addEventListener(type, markScrolling, { passive: true });
      scroller.addEventListener("scroll", syncPreview, { passive: true });
      preview.onScroll(followPreview);
    },
    detach() {
      followCursor.cancel?.();
      preview.onScroll(null);
    },
  };
}

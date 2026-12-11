// Floating elements (menus, popovers) positioned by Floating UI: flips and shifts to stay on screen and
// follows its anchor while scrolling or resizing.
import { computePosition, autoUpdate, offset, flip, shift, size } from "@floating-ui/dom";
import { h } from "./dom.js";

/**
 * floating(className) → { element, show(anchor, options), hide(), destroy(), isOpen() }
 * `anchor` is an element or a virtual element ({ getBoundingClientRect }).
 */
export function floating(className, { role = null } = {}) {
  const element = h("div", { class: `popover ${className}`, role, hidden: true });
  document.body.append(element);
  let stop = null;

  const hide = () => {
    stop?.();
    stop = null;
    element.hidden = true;
  };

  const show = (anchor, { placement = "bottom-start", gap = 6, matchWidth = false } = {}) => {
    stop?.();
    element.hidden = false;
    const update = () =>
      computePosition(anchor, element, {
        strategy: "fixed",
        placement,
        middleware: [
          offset(gap),
          flip({ padding: 8 }),
          shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ availableHeight, rects }) {
              element.style.maxHeight = `${Math.max(160, availableHeight)}px`;
              if (matchWidth) element.style.width = `${rects.reference.width}px`;
            },
          }),
        ],
      }).then(({ x, y }) => Object.assign(element.style, { left: `${x}px`, top: `${y}px` }));
    // Virtual anchors (text ranges) have no element to watch; re-measure on scroll instead.
    stop = anchor instanceof Element ? autoUpdate(anchor, element, update) : autoUpdate({ getBoundingClientRect: () => anchor.getBoundingClientRect(), contextElement: anchor.contextElement }, element, update);
  };

  return { element, show, hide, isOpen: () => !element.hidden, destroy: () => (hide(), element.remove()) };
}

/** Closes `pop` on a click outside it (and outside `keep` elements) or on Escape. */
export function dismissable(pop, ...keep) {
  const onDown = (event) => {
    if (!pop.isOpen()) return;
    if (pop.element.contains(event.target) || keep.some((node) => node?.contains?.(event.target))) return;
    pop.hide();
  };
  const onKey = (event) => event.key === "Escape" && pop.isOpen() && pop.hide();
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("keydown", onKey);
  return () => {
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("keydown", onKey);
  };
}

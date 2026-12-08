// Adds a copy button to every code block figure produced by the Markdown pipeline.
const COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
const DONE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const RESET_AFTER_MS = 1600;

export function initCodeCopy(root = document) {
  root.querySelectorAll("figure.code-block").forEach((figure) => {
    const pre = figure.querySelector("pre");
    if (!pre || figure.querySelector(".code-copy")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.setAttribute("aria-label", "复制代码");
    button.innerHTML = COPY_ICON;
    let timer;
    button.addEventListener("click", async () => {
      // Skip lines removed in diff notation so the copied code is the "after" version.
      const lines = [...pre.querySelectorAll(".line")].filter((line) => !line.classList.contains("remove"));
      const text = lines.length ? lines.map((line) => line.textContent).join("\n") : pre.textContent;
      try {
        await navigator.clipboard.writeText(text ?? "");
        button.innerHTML = DONE_ICON;
        button.setAttribute("aria-label", "已复制");
        button.dataset.state = "done";
      } catch {
        button.setAttribute("aria-label", "复制失败");
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.innerHTML = COPY_ICON;
        button.setAttribute("aria-label", "复制代码");
        delete button.dataset.state;
      }, RESET_AFTER_MS);
    });
    figure.append(button);
  });
}

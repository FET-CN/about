// Which links get a preview, and the key they are cached under in src/data/link-previews.json.
// Shared by the fetch script (scripts/fetch-link-previews.mjs), the Markdown pipeline and Crafting's prefetch check.

const OWN_HOSTS = new Set(["flowecho.org", "www.flowecho.org"]);
const SKIP_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|zip|bin|pdf)$/i;
const URL_IN_TEXT = /https?:\/\/[^\s)<>"'\]`]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？）]+$/;

/** Normalised key (no trailing slash, no hash). */
export const previewKey = (href) => {
  const url = new URL(href);
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

/** Whether a parsed URL gets a preview: not our own site, not a file download, not a GitHub upload. */
export const isPreviewable = (url) => !OWN_HOSTS.has(url.hostname) && !SKIP_EXTENSIONS.test(url.pathname) && !url.pathname.startsWith("/user-attachments/");
export const isOwnHost = (hostname) => OWN_HOSTS.has(hostname);

/** Keys of the previewable links in a Markdown/MDX source, in order of first appearance. */
export function linksIn(text) {
  const keys = new Set();
  for (const match of String(text).matchAll(URL_IN_TEXT)) {
    const href = match[0].replace(TRAILING_PUNCTUATION, "");
    try {
      const url = new URL(href);
      if (isPreviewable(url)) keys.add(previewKey(href));
    } catch {
      // Not a URL after all.
    }
  }
  return [...keys];
}

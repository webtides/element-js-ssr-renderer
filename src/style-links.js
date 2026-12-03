/**
 * Link mode (T-032): a shadow component's styles by reference instead of once per instance.
 *
 * With inline styles every instance of a shadow component carries the full text of its class's
 * styles in its Declarative Shadow DOM — a page with a hundred buttons carries the button's styles
 * a hundred times. In link mode each shadow root gets a `<link rel="stylesheet">` to one sheet per
 * class instead, and the `<head>` gets one `<style>` that imports every linked sheet with a media
 * condition that never matches:
 *
 * ```html
 * <style data-ejs-style-links>@import url("/_element-styles/el-button.0.1k2j3h4g5f6.css") not all;</style>
 * ```
 *
 * The condition keeps the rules away from the document, but the browser fetches the sheet and
 * holds the first paint for it like for any sheet in the `<head>` — the links in the shadow roots
 * then share that one request. This is what closes the gap in Firefox, which waits for a sheet in
 * the `<head>` but not for a `<link>` inside a declarative shadow root.
 *
 * This module holds the parts that need nothing from the renderer: the option, the URL scheme,
 * the content hash and the per-class sheet cache. It has no dependencies and no server state, so
 * the request that fetches a sheet can be answered by a process (or isolate) that never rendered
 * the page — see `styleSheetResponse` in `render-to-string.js`.
 */

/** The URL path the sheets are linked under when `styleLinks` names none. */
export const DEFAULT_STYLE_LINK_PATH = "/_element-styles/";

/**
 * Marks the `<style>` in the `<head>` that imports the linked sheets. The renderer skips an
 * element carrying it when it collects a document's global styles, so a second render over an
 * already rendered page does not copy the import lines into every shadow root.
 */
export const STYLE_LINK_LOADER_ATTRIBUTE = "data-ejs-style-links";

/** `cache-control` for a sheet whose URL carries the hash of the text that is served. */
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * `cache-control` for a sheet served under a hash it does not have — a page rendered by another
 * deployment than the one answering. The current text is better than a 404, but it must not be
 * stored under that URL.
 */
export const MISMATCH_CACHE_CONTROL = "no-cache";

/**
 * The `styleLinks` option: `true` links the sheets under {@link DEFAULT_STYLE_LINK_PATH}, an
 * object names the path. `false`, `null` and `undefined` leave link mode off.
 * @typedef {boolean | { path?: string }} StyleLinks
 */

/**
 * Validate the `styleLinks` option and bring it into one shape. Loud on a mistake: a typo'd key or
 * a path the renderer cannot write into markup would otherwise produce pages without styles.
 * @param {StyleLinks | null | undefined} styleLinks
 * @return {{ path: string } | undefined} `undefined` when link mode is off
 */
export function normalizeStyleLinks(styleLinks) {
  if (styleLinks == null || styleLinks === false) return undefined;
  if (styleLinks === true) return { path: DEFAULT_STYLE_LINK_PATH };
  if (typeof styleLinks !== "object" || Array.isArray(styleLinks))
    throw new TypeError(
      "[element-js-ssr-renderer] `styleLinks` must be `true` or an object (`{ path }`)",
    );
  const unknown = Object.keys(styleLinks).filter((key) => key !== "path");
  if (unknown.length > 0)
    throw new TypeError(
      `[element-js-ssr-renderer] unknown \`styleLinks\` key(s): ${unknown.join(", ")} — ` +
        `only \`path\` exists`,
    );
  const path = styleLinks.path ?? DEFAULT_STYLE_LINK_PATH;
  // The path is written into an `href` attribute and a CSS `url("…")` as it is, and matched
  // against the pathname of incoming requests — so it is a plain URL path and nothing else.
  if (typeof path !== "string" || !/^\/[A-Za-z0-9._~/-]*$/.test(path))
    throw new TypeError(
      `[element-js-ssr-renderer] \`styleLinks.path\` must be a URL path that starts with "/" ` +
        `and holds only letters, digits and "-", ".", "_", "~", "/" — got ${JSON.stringify(path)}`,
    );
  return { path: path.endsWith("/") ? path : `${path}/` };
}

/**
 * A short hash of a sheet's text for its URL, so the URL changes whenever the text does and the
 * response can be cached for good. Synchronous on purpose — the render passes are synchronous, and
 * Web Crypto's digest is not — and not cryptographic: the URL also names the tag, so two texts
 * only ever collide with an older version of the same sheet. This is cyrb53 (53 bits).
 * @param {string} text
 * @return {string} lower-case letters and digits
 */
export function hashStyleText(text) {
  let low = 0xdeadbeef;
  let high = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    low = Math.imul(low ^ code, 2654435761);
    high = Math.imul(high ^ code, 1597334677);
  }
  low =
    Math.imul(low ^ (low >>> 16), 2246822507) ^
    Math.imul(high ^ (high >>> 13), 3266489909);
  high =
    Math.imul(high ^ (high >>> 16), 2246822507) ^
    Math.imul(low ^ (low >>> 13), 3266489909);
  return (4294967296 * (2097151 & high) + (low >>> 0)).toString(36);
}

/**
 * One sheet that can be linked: its text and the hash of that text.
 * @typedef {{ css: string, hash: string }} LinkableSheet
 */

/**
 * Bring a list of style texts into the shape link mode works with: one {@link LinkableSheet} per
 * text, at the index the text has in the list. An entry that is no text (or an empty one) leaves a
 * hole, so the indices keep matching element-js' `TAGNAME{index}` ids.
 * @param {unknown[]} styles
 * @return {(LinkableSheet | undefined)[]}
 */
export function toLinkableSheets(styles) {
  return styles.map((css) =>
    typeof css === "string" && css
      ? { css, hash: hashStyleText(css) }
      : undefined,
  );
}

/** Class -> its sheets. Weak, so a class that is unloaded (a dev-server reload) takes its entry along. */
const classSheets = new WeakMap();

/**
 * The sheets of an element class — the styles every instance has unless it brings its own. They
 * are read once per class from a **reference instance** (`new Constructor()`, no attributes, no
 * properties) and cached for the life of the process.
 *
 * A reference instance and not the first instance that happens to render, because the render and
 * the request for the sheet can run in different processes: both must arrive at the same text
 * from the class alone. An instance whose styles differ from these keeps its inline `<style>`.
 *
 * Throws what the constructor throws; nothing is cached then.
 * @param {CustomElementConstructor} Constructor
 * @return {(LinkableSheet | undefined)[]} by style index
 */
export function classStyleSheets(Constructor) {
  let sheets = classSheets.get(Constructor);
  if (!sheets) {
    const reference = new Constructor();
    sheets = toLinkableSheets(reference._styles ?? []);
    classSheets.set(Constructor, sheets);
  }
  return sheets;
}

/**
 * The URL of one sheet: `<path><tag>.<index>.<hash>.css` for a style of the class, and
 * `<path><tag>.ssr<index>.<hash>.css` for a style injected through a `ComponentConfig`. The tag
 * and the index are what a server needs to build the sheet again; the hash is what makes the URL
 * safe to cache.
 * @param {string} path - the normalized `styleLinks.path`
 * @param {string} tag - the element's lower-case tag name
 * @param {boolean} injected - whether the sheet is a `ComponentConfig` style
 * @param {number} index - the style's index
 * @param {string} hash
 * @return {string}
 */
export function styleLinkUrl(path, tag, injected, index, hash) {
  return `${path}${encodeURIComponent(tag)}.${injected ? "ssr" : ""}${index}.${hash}.css`;
}

/** `<tag>.<index>.<hash>.css` / `<tag>.ssr<index>.<hash>.css` — see {@link styleLinkUrl}. */
const STYLE_LINK_FILE_PATTERN =
  /^(.+)\.(ssr)?(\d{1,4})\.([a-z0-9]{1,16})\.css$/;

/**
 * Read a request's pathname as a sheet URL. Strict: anything that is not exactly what
 * {@link styleLinkUrl} writes is not a sheet URL, so a request can never name more than a tag
 * that looks like a custom element and an index.
 * @param {string} pathname
 * @param {string} path - the normalized `styleLinks.path`
 * @return {{ tag: string, injected: boolean, index: number, hash: string } | undefined}
 */
export function parseStyleLinkPath(pathname, path) {
  if (!pathname.startsWith(path)) return undefined;
  const match = STYLE_LINK_FILE_PATTERN.exec(pathname.slice(path.length));
  if (!match) return undefined;
  let tag;
  try {
    tag = decodeURIComponent(match[1]);
  } catch {
    return undefined; // malformed percent-encoding
  }
  // A custom element's name is lower-case and has a hyphen; nothing else is ever linked.
  if (!tag.includes("-") || tag !== tag.toLowerCase() || /[\s/\\]/.test(tag))
    return undefined;
  return {
    tag,
    injected: match[2] !== undefined,
    index: Number(match[3]),
    hash: match[4],
  };
}

/**
 * The import line for one sheet. `not all` never matches, so none of the sheet's rules apply to
 * the document.
 * @param {string} url
 * @return {string}
 */
export function styleLinkImport(url) {
  return `@import url("${url}") not all;`;
}

/**
 * Whether a request can be one for a linked sheet — a `GET` or `HEAD` below the style link path.
 * The cheap, synchronous check an adapter makes for every request before it asks
 * `styleSheetResponse` for an answer; with link mode off it is always `false`.
 * @param {{ path: string } | undefined} styleLinks - the normalized `styleLinks` option
 * @param {string | undefined} method - the request method; a missing one counts as `GET`
 * @param {string | undefined} url - the request's pathname, with or without a query string
 * @return {boolean}
 */
export function isStyleLinkRequest(styleLinks, method, url) {
  if (!styleLinks || typeof url !== "string") return false;
  const verb = (method ?? "GET").toUpperCase();
  return (verb === "GET" || verb === "HEAD") && url.startsWith(styleLinks.path);
}

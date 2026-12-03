/**
 * The render cache (T-037, GH issue #17): what a component generates for one input, kept in the
 * process, so the second element with that input costs a lookup instead of a render. Off unless
 * the `cache` option turns it on.
 *
 * This module is the store and nothing else: one map for the process (a Node server, a Worker
 * isolate), bounded by the characters it holds, dropping what was used longest ago. What goes into
 * a key, and what may be stored at all, is decided where the components are rendered (see
 * `cacheKeys` and `writeCachedRender` in `render-to-string.js`).
 */

/** The characters the cache may hold when the `cache` option names no size. */
export const DEFAULT_MAXIMUM_CACHE_SIZE = 8_000_000;

/**
 * The `cache` option: `true` turns the render cache on with {@link DEFAULT_MAXIMUM_CACHE_SIZE},
 * an object names the size. `false`, `null` and `undefined` leave it off.
 * @typedef {boolean | { maximumSize?: number }} RenderCache
 */

/**
 * Validate the `cache` option and bring it into one shape. Loud on a mistake, like the other
 * options: a typo'd key would otherwise leave the cache at a size nobody chose.
 * @param {RenderCache | null | undefined} cache
 * @return {{ maximumSize: number } | undefined} `undefined` when the cache is off
 */
export function normalizeCache(cache) {
  if (cache == null || cache === false) return undefined;
  if (cache === true) return { maximumSize: DEFAULT_MAXIMUM_CACHE_SIZE };
  if (typeof cache !== "object" || Array.isArray(cache))
    throw new TypeError(
      "[element-js-ssr-renderer] `cache` must be `true` or an object (`{ maximumSize }`)",
    );
  const unknown = Object.keys(cache).filter((key) => key !== "maximumSize");
  if (unknown.length > 0)
    throw new TypeError(
      `[element-js-ssr-renderer] unknown \`cache\` key(s): ${unknown.join(", ")} — ` +
        `only \`maximumSize\` exists`,
    );
  const maximumSize = cache.maximumSize ?? DEFAULT_MAXIMUM_CACHE_SIZE;
  if (!Number.isFinite(maximumSize) || maximumSize <= 0)
    throw new TypeError(
      `[element-js-ssr-renderer] \`cache.maximumSize\` must be a number of characters above 0 — ` +
        `got ${JSON.stringify(maximumSize)}`,
    );
  return { maximumSize };
}

/**
 * What a component generated for one input.
 * @typedef {Object} CachedRender
 * @property {boolean} empty - the template is empty (a behavioral wrapper): the element stays as
 *   it is
 * @property {boolean} shadow - whether the component renders into a shadow root
 * @property {string} text - the markup of the template as the parser writes it back, with the
 *   custom elements in it not rendered yet
 * @property {import("./scan-document.js").DocumentScan | undefined} scan - the scan of `text`,
 *   when it has custom elements to render
 * @property {{ index: number, css: string }[]} styleEntries - the component's own styles
 * @property {boolean | string | string[]} adoptGlobalStyles - the instance's own option
 */

/** key -> what is stored under it, the least recently used first. */
const entries = new Map();
let size = 0;
let maximumSize = DEFAULT_MAXIMUM_CACHE_SIZE;

/**
 * Set how many characters the cache may hold, and drop what is over. The cache is one for the
 * process, so the size is the one the latest render asked for.
 * @param {number} characters
 */
export function setMaximumCacheSize(characters) {
  maximumSize = characters;
  evict();
}

function evict() {
  for (const [key, entry] of entries) {
    if (size <= maximumSize) return;
    entries.delete(key);
    size -= entry.size;
  }
}

/**
 * @param {string} key
 * @return {CachedRender | undefined}
 */
export function readCache(key) {
  const entry = entries.get(key);
  if (!entry) return undefined;
  // Used now: to the end of the order.
  entries.delete(key);
  entries.set(key, entry);
  return entry.value;
}

/**
 * Store a render. Something larger than the whole cache is not stored.
 * @param {string} key - built from the markup of a page; stored as a copy that does not hold on
 *   to that page (see {@link detach})
 * @param {CachedRender} value - its `text` must be such a copy already
 */
export function writeCache(key, value) {
  const entrySize = key.length + value.text.length;
  if (entrySize > maximumSize) return;
  key = detach(key);
  if (key === undefined) return;
  const previous = entries.get(key);
  if (previous) {
    entries.delete(key);
    size -= previous.size;
  }
  entries.set(key, { value, size: entrySize });
  size += entrySize;
  evict();
}

/** Empty the cache. */
export function clearCache() {
  entries.clear();
  size = 0;
}

/**
 * How much the cache holds right now.
 * @return {{ entries: number, size: number }}
 */
export function cacheUsage() {
  return { entries: entries.size, size };
}

/**
 * What the cache knows about a component class: the number that stands for the class in a key,
 * and whether one of its renders has read the children of its element (only then is a second key
 * with the children worth a lookup).
 * @typedef {{ id: number, readsChildren: boolean }} ClassRecord
 */

/** @type {WeakMap<CustomElementConstructor, ClassRecord>} */
const classRecords = new WeakMap();
let classCount = 0;

/**
 * The record of a component class. A class gets its number when it is first seen and keeps it
 * while it lives, so two classes under one tag name (two catalogs in one process, a module loaded
 * again by a development server) never share an entry.
 * @param {CustomElementConstructor} Constructor
 * @return {ClassRecord}
 */
export function classRecord(Constructor) {
  let record = classRecords.get(Constructor);
  if (!record) {
    record = { id: ++classCount, readsChildren: false };
    classRecords.set(Constructor, record);
  }
  return record;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * A copy of a string that holds on to nothing else. A piece cut out of a larger string can keep
 * the whole of it in memory for as long as the piece lives (the engines store such a piece as a
 * reference into the larger string), and what is stored here lives for many requests: without the
 * copy, an entry of a few characters could keep the page it came from. Returns `undefined` for a
 * string that does not survive the copy (one with half of a surrogate pair), which is then not
 * stored.
 * @param {string} text
 * @return {string | undefined}
 */
export function detach(text) {
  const copy = decoder.decode(encoder.encode(text));
  return copy === text ? copy : undefined;
}

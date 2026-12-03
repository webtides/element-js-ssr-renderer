import { parse, NodeType, TextNode } from "node-html-parser";
import {
  dashToCamel,
  parseAttribute,
} from "@webtides/element-js/src/util/AttributeParser";
import { Store } from "@webtides/element-js/src/util/Store";
import {
  IMMUTABLE_CACHE_CONTROL,
  MISMATCH_CACHE_CONTROL,
  STYLE_LINK_LOADER_ATTRIBUTE,
  classStyleSheets,
  hashStyleText,
  normalizeStyleLinks,
  parseStyleLinkPath,
  styleLinkImport,
  styleLinkUrl,
} from "./style-links.js";
import {
  findRegions,
  mayHaveCustomElements,
  scanDocument,
} from "./scan-document.js";
import {
  classRecord,
  detach,
  normalizeCache,
  readCache,
  setMaximumCacheSize,
  writeCache,
} from "./render-cache.js";

const PARSE_OPTIONS = { comment: true };

/** Document-level stylesheets a shadow component may adopt as "global" styles. */
const GLOBAL_STYLE_SELECTOR = 'style, link[rel~="stylesheet"]';

/**
 * The attribute carrying a component's loading declaration in the SSR output (T-029) — advisory
 * metadata for the client autoloader (`…/autoloader`), never a component property. Dash, not the
 * `ejs:key` colon: this is an author-facing attribute (hand-written overrides, CSS selectors —
 * colon attributes need escaping in every selector), where `ejs:key` is machine-written only.
 */
const LOADING_ATTRIBUTE = "ejs-loading";

/**
 * Coerce a raw attribute string into the value a property expects, mirroring element-js'
 * attribute parsing. A bare boolean attribute (`<el-button outline>`) becomes `true`.
 * @param {string | null} raw
 * @param {*} fallback - the property's default value, used to detect boolean properties
 * @return {*}
 */
function coerceAttribute(raw, fallback) {
  if ((raw === "" || raw === null) && typeof fallback === "boolean")
    return true;
  return parseAttribute(raw);
}

/**
 * Back the instance's DOM-introspection surface with the parsed node it is being rendered for, so
 * templates (and the `properties()` / `serializeState()` calls around them) that derive markup from
 * their authored light DOM — counting slides for pagination bullets, re-slotting `innerHTML`,
 * reading attributes — see the same values on the server as during the browser's first render.
 * Without this, the instance only has the dom-shim's empty defaults and the SSR output diverges.
 *
 * The children/query surface hands out node-html-parser nodes — a close but not identical Element
 * API, sufficient for the read-only introspection templates do.
 *
 * This surface is the only way a component reaches the children of its element on the server, so
 * it is also where the render cache (T-037) learns whether a render read them: every read of the
 * children sets `access.children`. The attributes are part of every cache key and need no note.
 * @param {HTMLElement} instance
 * @param {import('node-html-parser').HTMLElement} node
 * @param {{ children: boolean }} [access]
 */
function backWithNode(instance, node, access) {
  const children = () => {
    if (access) access.children = true;
    return node.childNodes;
  };
  const elementChildren = () =>
    children().filter((c) => c.nodeType === NodeType.ELEMENT_NODE);
  Object.defineProperties(instance, {
    childNodes: { get: children, configurable: true },
    children: { get: () => elementChildren(), configurable: true },
    childElementCount: {
      get: () => elementChildren().length,
      configurable: true,
    },
    firstElementChild: {
      get: () => elementChildren()[0] ?? null,
      configurable: true,
    },
    lastElementChild: {
      get: () => elementChildren().at(-1) ?? null,
      configurable: true,
    },
    innerHTML: { get: () => children() && node.innerHTML, configurable: true },
    textContent: {
      get: () => children() && node.textContent,
      configurable: true,
    },
  });
  instance.querySelector = (selector) =>
    children() && node.querySelector(selector);
  instance.querySelectorAll = (selector) =>
    children() && node.querySelectorAll(selector);
  // node-html-parser returns `undefined` for a missing attribute; the DOM contract is `null`.
  instance.getAttribute = (name) => node.getAttribute(name) ?? null;
  instance.hasAttribute = (name) => node.hasAttribute(name);
}

/**
 * Build an element-js instance from its class + parsed attributes and render its template to a
 * string. We bypass the element lifecycle entirely: construct, assign default properties merged
 * with provider-supplied properties and the attribute values, then call `template()` and stringify
 * the resulting `TemplateResult`.
 * @param {CustomElementConstructor} Constructor
 * @param {Object<string, string>} attributes
 * @param {boolean} [serialize] - when true, also capture the instance's `serializeState()` so the
 *   renderer can transport it to the client (T-007). Off by default so the value (and its DOM-touching
 *   side effects) are only computed when state transport is opted in.
 * @param {import('node-html-parser').HTMLElement} [node] - the parsed element this instance is
 *   rendered for; backs the instance's light-DOM introspection (see {@link backWithNode}).
 * @param {ResolvedEntry} [entry] - the resolved catalog entry; its `injected` styles and
 *   `adoptGlobalStyles` override come from a {@link ComponentConfig} (T-021).
 * @param {object} [providedProperties] - properties supplied by the `properties` provider for this
 *   instance (T-009); merged over the element's defaults and under its HTML attributes.
 * @param {{ children: boolean }} [access] - set to `children: true` when the render reads the
 *   children of its element (T-037, see {@link backWithNode})
 * @return {{ markup: string, shadow: boolean, styleEntries: {index: number, css: string}[], injectedEntries: {index: number, css: string}[], adoptGlobalStyles: boolean | string | string[], ownAdoptGlobalStyles: boolean | string | string[], holdsStore: boolean, serializedState: object | undefined }}
 */
function renderComponent(
  Constructor,
  attributes,
  serialize,
  node,
  entry,
  providedProperties,
  access,
) {
  const instance = new Constructor();

  // Wire the node in before `properties()` runs: in the browser, properties are collected at
  // upgrade time with the authored children and attributes already present.
  if (node) backWithNode(instance, node, access);

  const defaults =
    typeof instance.properties === "function" ? instance.properties() : {};
  // Merge order (T-009): element defaults < provider properties < HTML attributes — attributes win
  // because they are explicit in the source markup.
  const properties = { ...defaults, ...providedProperties };
  for (const [name, raw] of Object.entries(attributes)) {
    // Renderer/autoloader metadata, not a component property — without this it would land on the
    // instance as `ejsLoading` and leak into serialized state.
    if (name === LOADING_ATTRIBUTE) continue;
    const propertyName = dashToCamel(name);
    // The boolean-detection fallback reads the merged value, so a boolean property that only the
    // provider introduced still gets bare-attribute coercion (`<x-el open>` → `true`).
    properties[propertyName] = coerceAttribute(raw, properties[propertyName]);
  }
  Object.assign(instance, properties);

  const template =
    typeof instance.template === "function" ? instance.template() : undefined;
  const markup =
    template && typeof template.toString === "function"
      ? template.toString()
      : "";

  // Keep each style as its own entry with its original index — element-js identifies appended
  // style elements as `TAGNAME{index}`, and we reuse that id for de-duplication (T-006).
  const styleEntries = (instance._styles ?? [])
    .map((css, index) => ({ index, css }))
    .filter(({ css }) => Boolean(css));

  // Capture the component's state exactly as element-js would (`serializeState()` defaults to every
  // property value), so the client can restore it instead of re-deriving from property defaults.
  const serializedState =
    serialize && typeof instance.serializeState === "function"
      ? instance.serializeState()
      : undefined;

  return {
    markup,
    shadow: Boolean(instance._options?.shadowRender),
    styleEntries,
    // Renderer-injected per-component styles from a ComponentConfig (T-021) — emitted ahead of the
    // component's own styles, under a renderer-owned id-space so element-js' own `TAGNAME{index}`
    // hydration ids stay untouched.
    injectedEntries: entry?.injected ?? [],
    // A ComponentConfig override wins over the instance option; element-js default is `true`, so
    // plain components adopt global styles.
    adoptGlobalStyles:
      entry?.adoptGlobalStyles ?? instance._options?.adoptGlobalStyles ?? true,
    // The instance's option without the override, for the render cache (T-037): the override is
    // the entry's and is applied again wherever the cached render is used.
    ownAdoptGlobalStyles: instance._options?.adoptGlobalStyles ?? true,
    // Only looked for where the answer is used: for a render that may go into the cache.
    holdsStore: access ? holdsStore(properties) : false,
    serializedState,
  };
}

/**
 * Recursively register every {@link Store} reachable from `value` into `stateMap`, keyed by the
 * store's own `_serializationKey`. This mirrors element-js' deserialize reviver, which resolves a
 * `Store/<key>` reference by looking that key up in the same flat state map. De-duplicated via
 * `seen`, so a store shared across components is serialized exactly once (T-007.3).
 * @param {*} value - a serialized-state value tree (object/array/primitive, possibly holding Stores)
 * @param {Object<string, object>} stateMap - the flat map being assembled for the `ejs/json` script
 * @param {Set<string>} seen - store keys already registered
 */
function collectStores(value, stateMap, seen) {
  if (value instanceof Store) {
    if (!seen.has(value._serializationKey)) {
      seen.add(value._serializationKey);
      const state = value.serializeState();
      stateMap[value._serializationKey] = state;
      collectStores(state, stateMap, seen);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStores(item, stateMap, seen);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value))
      collectStores(item, stateMap, seen);
  }
}

/**
 * Whether a {@link Store} is among the properties of an instance, at any depth of plain objects
 * and arrays. A component with a store renders the state the store has right now, which is no
 * function of its markup, so its render never comes from the cache (T-037).
 * @param {*} value
 * @param {Set<object>} [seen] - objects already looked into, so a cycle ends
 * @return {boolean}
 */
function holdsStore(value, seen = new Set()) {
  if (value instanceof Store) return true;
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  const prototype = Array.isArray(value) ? null : Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return false;
  for (const item of Array.isArray(value) ? value : Object.values(value))
    if (holdsStore(item, seen)) return true;
  return false;
}

/**
 * JSON replacer mirroring element-js' `serializeState`: a {@link Store} value is emitted as the
 * reference string `Store/<key>` (its actual state lives under that key, via {@link collectStores}).
 * @param {string} _key
 * @param {*} value
 * @return {*}
 */
function storeReplacer(_key, value) {
  return value instanceof Store ? `Store/${value._serializationKey}` : value;
}

/**
 * The merged state map as a single `<script type="ejs/json">` — the exact shape element-js reads on
 * the client (`initGlobalStateObject` finds it by type, hydration restores each `ejs:key` from
 * it). `<` is escaped to `<` so embedded markup can't close the script early.
 * @param {Object<string, object>} stateMap
 * @return {string}
 */
function stateScript(stateMap) {
  const json = JSON.stringify(stateMap, storeReplacer).replace(/</g, "\\u003c");
  return `<script type="ejs/json">${json}</script>`;
}

/**
 * Append the state script to the document body, or to the end of an input without one.
 * @param {import('node-html-parser').HTMLElement} root
 * @param {Object<string, object>} stateMap
 */
function appendStateScript(root, stateMap) {
  const script = parse(stateScript(stateMap), PARSE_OPTIONS).childNodes[0];
  const body = root.querySelector("body") ?? root;
  body.appendChild(script);
}

/**
 * Render a component's own styles as id'd `<style>` tags, mirroring element-js' `TAGNAME{index}`
 * identifiers so the client de-dupes against them on hydration instead of appending copies.
 * @param {{index: number, css: string}[]} styleEntries
 * @param {string} idBase - the element's upper-case tag name, e.g. `EL-BUTTON`
 * @param {Set<string>} [skipIds] - ids already emitted; matching entries are dropped
 * @return {string}
 */
function ownStyleTags(styleEntries, idBase, skipIds) {
  return styleEntries
    .map(({ index, css }) => {
      const id = `${idBase}${index}`;
      if (skipIds) {
        if (skipIds.has(id)) return "";
        skipIds.add(id);
      }
      return `<style id="${id}">${css}</style>`;
    })
    .join("");
}

/**
 * Render a shadow component's styles in link mode (T-032): an entry whose text is the sheet its
 * class has at that index becomes a `<link rel="stylesheet">` to that sheet, under the same
 * `TAGNAME{index}` id the inline `<style>` would carry. Any other entry — an instance that brings
 * styles of its own, or a class without a readable sheet — stays an inline `<style>`, so link mode
 * never changes which rules an instance gets, only where their text lives. Every linked URL is
 * recorded in `context.linkedSheets` for the import lines in the `<head>`.
 * @param {{index: number, css: string}[]} styleEntries
 * @param {string} idBase - the element's upper-case tag name, plus `-SSR` for injected styles
 * @param {(import("./style-links.js").LinkableSheet | undefined)[] | undefined} sheets - the
 *   sheets these entries can be linked to, by index
 * @param {string} tag - the element's lower-case tag name
 * @param {boolean} injected - whether the entries are `ComponentConfig` styles
 * @param {TransformContext} context
 * @return {string}
 */
function linkedStyleTags(styleEntries, idBase, sheets, tag, injected, context) {
  return styleEntries
    .map(({ index, css }) => {
      const id = `${idBase}${index}`;
      const sheet = sheets?.[index];
      if (!sheet || sheet.css !== css)
        return `<style id="${id}">${css}</style>`;
      const url = styleLinkUrl(
        context.styleLinks.path,
        tag,
        injected,
        index,
        sheet.hash,
      );
      context.linkedSheets.add(url);
      return `<link id="${id}" rel="stylesheet" href="${url}">`;
    })
    .join("");
}

/**
 * The sheets of a resolved entry's injected `ComponentConfig` styles, by style index — built once
 * per entry (an entry lives for one render, or one sheet request).
 * @param {ResolvedEntry} entry
 * @return {(import("./style-links.js").LinkableSheet | undefined)[]}
 */
function injectedStyleSheets(entry) {
  if (!entry.injectedSheets) {
    entry.injectedSheets = [];
    for (const { index, css } of entry.injected ?? [])
      entry.injectedSheets[index] = { css, hash: hashStyleText(css) };
  }
  return entry.injectedSheets;
}

/**
 * The sheets of a component class for link mode, or `undefined` when its reference instance cannot
 * be built — the component then keeps its inline styles.
 * @param {CustomElementConstructor} Constructor
 * @return {(import("./style-links.js").LinkableSheet | undefined)[] | undefined}
 */
function linkableClassSheets(Constructor) {
  try {
    return classStyleSheets(Constructor);
  } catch {
    return undefined;
  }
}

/**
 * Add the import lines for the sheets a render linked to the document's `<head>` (T-032) — one
 * `<style>` with one `@import url("…") not all;` per sheet. The condition never matches, so the
 * rules stay out of the document; the browser loads the sheet all the same and holds the first
 * paint for it. All lines share one `<style>`: element-js copies every global `<style>` into a
 * constructed sheet on the client, and each copy of an import line costs a console warning there.
 * A page that already carries the `<style>` (a second render over rendered output) gets the new
 * lines added to it.
 * @param {import('node-html-parser').HTMLElement} head
 * @param {Iterable<string>} urls
 */
function appendStyleLinkLoader(head, urls) {
  const existing = head.querySelector(`style[${STYLE_LINK_LOADER_ATTRIBUTE}]`);
  const present = existing?.innerHTML ?? "";
  const lines = styleLinkLines(urls, present);
  if (!lines) return;
  if (existing) {
    existing.textContent = present + lines;
    return;
  }
  head.appendChild(parse(styleLinkLoader(lines), PARSE_OPTIONS).childNodes[0]);
}

/**
 * The import lines for the linked sheets that the page does not have yet.
 * @param {Iterable<string>} urls
 * @param {string} present - the lines the page already carries
 * @return {string}
 */
function styleLinkLines(urls, present) {
  return [...urls]
    .map(styleLinkImport)
    .filter((line) => !present.includes(line))
    .join("");
}

/**
 * The `<style>` that carries the import lines in the `<head>`.
 * @param {string} lines
 * @return {string}
 */
function styleLinkLoader(lines) {
  return `<style ${STYLE_LINK_LOADER_ATTRIBUTE}>${lines}</style>`;
}

/**
 * Whether `node` has an ancestor with the given lower-case tag name.
 * @param {import('node-html-parser').Node} node
 * @param {string} tag
 * @return {boolean}
 */
function hasAncestorTag(node, tag) {
  for (let p = node.parentNode; p; p = p.parentNode) {
    if (p.rawTagName?.toLowerCase() === tag) return true;
  }
  return false;
}

/**
 * Gather the document's global stylesheets — every `<style>` / `<link rel="stylesheet">`, wherever
 * it sits in the input (not just `<head>`). Sources already scoped inside a `<template>` (i.e. an
 * existing shadow root) are skipped, since those aren't global, and so is the `<style>` that imports
 * the linked sheets of an earlier render (T-032): its lines are for the document alone.
 * @param {import('node-html-parser').HTMLElement} root
 * @return {{ node: import('node-html-parser').HTMLElement, html: string }[]}
 */
function collectGlobalStyles(root) {
  return root
    .querySelectorAll(GLOBAL_STYLE_SELECTOR)
    .filter(
      (node) =>
        !node.hasAttribute(STYLE_LINK_LOADER_ATTRIBUTE) &&
        !hasAncestorTag(node, "template"),
    )
    .map((node) => ({ node, html: node.toString() }));
}

/**
 * Thrown inside a render over ranges (T-036) when something turns out to need the whole document
 * as a tree. Never leaves this module: {@link runTransform} catches it and parses the document.
 */
const DOCUMENT_NEEDED = Symbol("element-js-ssr-renderer:document-needed");

/**
 * Component classes that threw {@link DOCUMENT_NEEDED} once. A page with one of them is parsed as
 * a whole right away, instead of finding out again on every pass and every request.
 * @type {WeakSet<CustomElementConstructor>}
 */
const DOCUMENT_BOUND = new WeakSet();

/**
 * One or more compound selectors of a tag name, ids, classes and attributes, separated by commas:
 * what a selector may consist of to be answered by a source without the document around it.
 */
const SELECTOR_OF_SOURCE_ALONE =
  /^\s*(?:[a-zA-Z][\w-]*|\*)?(?:[.#][\w-]+|\[[^\][]+\])*\s*$/;

/**
 * Whether an `adoptGlobalStyles` selector asks only about the source itself, not about its place
 * in the document. Strict on purpose: a selector this does not recognise costs a parse of the
 * document, never a wrong answer.
 * @param {string} selector
 * @return {boolean}
 */
function asksAboutSourceAlone(selector) {
  return (
    typeof selector === "string" &&
    selector
      .split(",")
      .every(
        (part) => part.trim() !== "" && SELECTOR_OF_SOURCE_ALONE.test(part),
      )
  );
}

/**
 * Resolve which global stylesheets a shadow component adopts, mirroring element-js'
 * `adoptGlobalStyles` option: `false` → none; `true` → all; a selector / array of selectors → only
 * sources whose node matches. The special `'document'` token (runtime `adoptedStyleSheets`) has no
 * static-HTML representation and is ignored.
 *
 * A render that reads only the elements it changes (T-036) has every global source as a node of
 * its own, without the document around it. A selector that asks about a source alone (its tag, id,
 * classes, attributes) gives the same answer there; one that asks about where the source sits
 * (`head > style`) does not. For such a selector this throws {@link DOCUMENT_NEEDED}, and the
 * render parses the whole document instead.
 * @param {{ node: import('node-html-parser').HTMLElement, html: string }[]} globalStyles
 * @param {boolean | string | string[]} adoptGlobalStyles
 * @param {TransformContext} [context]
 * @param {CustomElementConstructor} [Constructor] - the component that adopts, remembered when its
 *   selector needs the document
 * @return {string[]} stylesheet HTML in document order
 */
function selectAdoptedStyles(
  globalStyles,
  adoptGlobalStyles,
  context,
  Constructor,
) {
  if (adoptGlobalStyles === false) return [];
  if (adoptGlobalStyles === true) return globalStyles.map(({ html }) => html);

  const selectors = (
    Array.isArray(adoptGlobalStyles) ? adoptGlobalStyles : [adoptGlobalStyles]
  ).filter((selector) => selector !== "document");
  if (selectors.length === 0) return [];

  if (
    context?.sourcesWithoutDocument &&
    !selectors.every(asksAboutSourceAlone)
  ) {
    if (Constructor) DOCUMENT_BOUND.add(Constructor);
    throw DOCUMENT_NEEDED;
  }

  return globalStyles
    .filter(({ node }) => selectors.some((selector) => node.matches(selector)))
    .map(({ html }) => html);
}

/**
 * A component renders nothing meaningful when its `template()` is the inherited empty `html``
 * (behavioral wrappers like `accordion-group` / `tab-group`). Such elements are left untouched so
 * their authored light-DOM children survive; the client simply attaches behavior on upgrade.
 * @param {string} markup
 * @return {boolean}
 */
function isEmptyTemplate(markup) {
  return markup.replace(/<!--[\s\S]*?-->/g, "").trim() === "";
}

/**
 * The global styles a shadow root adopts, as the tags that open it. De-duplicated within the
 * root (a source may match more than one selector); shadow roots are isolated from one another,
 * so repeats across instances are inherent and stay.
 * @param {boolean | string | string[]} adoptGlobalStyles
 * @param {CustomElementConstructor} Constructor
 * @param {TransformContext} context
 * @return {string}
 */
function adoptedStyleTags(adoptGlobalStyles, Constructor, context) {
  const seen = new Set();
  return selectAdoptedStyles(
    context.globalStyles,
    adoptGlobalStyles,
    context,
    Constructor,
  )
    .filter((html) => !seen.has(html) && seen.add(html))
    .join("");
}

/**
 * A shadow component's styles as the tags behind the adopted ones. Injected ComponentConfig
 * styles come first (more specific than globals, overridable by the component), under the
 * renderer-owned `TAGNAME-SSR{index}` id-space (T-021), then the component's own. In link mode
 * (T-032) a style that is the class's own becomes a `<link>` to one shared sheet instead of a
 * copy of its text; everything else about the root stays as it is.
 * @param {string} tag
 * @param {ResolvedEntry} entry
 * @param {{index: number, css: string}[]} injectedEntries
 * @param {{index: number, css: string}[]} styleEntries
 * @param {TransformContext} context
 * @return {string}
 */
function shadowStyleTags(tag, entry, injectedEntries, styleEntries, context) {
  const idBase = tag.toUpperCase();
  return context.styleLinks
    ? linkedStyleTags(
        injectedEntries,
        `${idBase}-SSR`,
        injectedStyleSheets(entry),
        tag,
        true,
        context,
      ) +
        linkedStyleTags(
          styleEntries,
          idBase,
          linkableClassSheets(entry.Constructor),
          tag,
          false,
          context,
        )
    : ownStyleTags(injectedEntries, `${idBase}-SSR`) +
        ownStyleTags(styleEntries, idBase);
}

/**
 * A light-DOM component's styles as the tags in front of its markup. They have no shadow root, so
 * they are inlined (id'd like element-js) — but only once per id across the document, since light
 * styles are global and element-js de-dupes them by id on hydration anyway.
 * @param {string} tag
 * @param {{index: number, css: string}[]} injectedEntries
 * @param {{index: number, css: string}[]} styleEntries
 * @param {TransformContext} context
 * @return {string}
 */
function lightStyleTags(tag, injectedEntries, styleEntries, context) {
  const idBase = tag.toUpperCase();
  return (
    ownStyleTags(injectedEntries, `${idBase}-SSR`, context.lightStyleIds) +
    ownStyleTags(styleEntries, idBase, context.lightStyleIds)
  );
}

/**
 * Whether a style's text comes back from the parser as it went in. The render cache (T-037)
 * writes style tags into the page as text, where a render without it parses them first; the two
 * agree unless the parser changes the tag: it drops a text of nothing but white space, and it
 * ends the style at the first `</style>` in its text.
 * @param {string} css
 * @return {boolean}
 */
function isStableStyle(css) {
  return /\S/.test(css) && !css.includes("</style>");
}

/**
 * Whether the renders of a resolved entry may be cached at all (T-037): not when the component
 * opted out (`static cache = false`, or `cache: false` on its {@link ComponentConfig}), and not
 * when one of its injected styles would come out differently as text (see {@link isStableStyle}).
 * @param {ResolvedEntry} entry
 * @return {boolean}
 */
function isCacheable(entry) {
  return (entry.cacheable ??=
    entry.cache !== false &&
    (entry.injected ?? []).every(({ css }) => isStableStyle(css)));
}

/**
 * The cache keys of one element (T-037). What a component generates is a function of its class,
 * its attributes, the language of the document and whether state is serialized (all in every
 * key) — and of the children of its element only if the render reads them. So there are two keys:
 * one without the children, under which a render that did not read them is stored, and one with
 * them. A card whose template only has a `<slot>` is found under the first, whatever is in it.
 *
 * Not in the key, because none of it is in what is stored: the tag name, the entry's injected
 * styles and `adoptGlobalStyles` override, the global styles of the document, link mode. They are
 * applied to the cached render each time it is used (see {@link insertCachedRender}).
 * @param {import('node-html-parser').HTMLElement} child
 * @param {CustomElementConstructor} Constructor
 * @param {TransformContext} context
 * @return {{ record: import("./render-cache.js").ClassRecord, base: string, withChildren: string | undefined }}
 */
function cacheKeys(child, Constructor, context) {
  const record = classRecord(Constructor);
  const attributes = child.rawAttrs;
  return {
    record,
    // The length in front of the attributes keeps the key with children from being read two
    // ways (where the attributes end and the children start).
    base: `${record.id}|${context.cache.prefix}${attributes.length}:${attributes}`,
    withChildren: undefined,
  };
}

/**
 * Look an element up in the render cache: first under the key without its children, then — only
 * for a class that has read children before — under the key with them.
 * @param {ReturnType<typeof cacheKeys>} keys
 * @param {import('node-html-parser').HTMLElement} child
 * @return {import("./render-cache.js").CachedRender | undefined}
 */
function readCachedRender(keys, child) {
  const cached = readCache(`a${keys.base}`);
  if (cached || !keys.record.readsChildren) return cached;
  keys.withChildren = `c${keys.base}${child.innerHTML}`;
  return readCache(keys.withChildren);
}

/**
 * Store what a component just rendered, and return it in the shape it is stored in — or
 * `undefined` for a render that must not come from the cache, which then goes the way of a render
 * without it:
 *   - one with serialized state: its element gets an `ejs:key` and an entry in the state script,
 *     which belong to one document;
 *   - one with a {@link Store} among its properties: it renders the state the store has now;
 *   - one whose output as text could differ from its output through the parser: a style the
 *     parser changes (see {@link isStableStyle}), a `</template>` in the markup of a shadow
 *     component, markup with custom elements that the parser does not read back as it wrote it.
 *
 * What is stored is the markup of the template as the parser writes it back, with the custom
 * elements in it not rendered: those are rendered each time the entry is used, each through the
 * cache itself. So nothing of a nested element is in an entry — not its state, not its styles,
 * not whether its tag was resolved yet.
 * @param {ReturnType<typeof cacheKeys>} keys
 * @param {import('node-html-parser').HTMLElement} child - with its children as authored
 * @param {ReturnType<typeof renderComponent>} rendered
 * @param {{ children: boolean }} access
 * @return {import("./render-cache.js").CachedRender | undefined}
 */
function writeCachedRender(keys, child, rendered, access) {
  const { markup, shadow, styleEntries, serializedState } = rendered;
  if (serializedState && Object.keys(serializedState).length > 0)
    return undefined;
  if (rendered.holdsStore) return undefined;
  if (!styleEntries.every(({ css }) => isStableStyle(css))) return undefined;

  /** @type {import("./render-cache.js").CachedRender} */
  let cached;
  if (isEmptyTemplate(markup)) {
    cached = {
      empty: true,
      shadow,
      text: "",
      scan: undefined,
      styleEntries: [],
      adoptGlobalStyles: true,
    };
  } else {
    // In a shadow root the markup is inside of a `<template>`; an end tag of that name in it
    // would end the root early.
    if (shadow && markup.includes("</template")) return undefined;
    const text = detach(parse(markup, PARSE_OPTIONS).toString());
    if (text === undefined) return undefined;
    let scan;
    if (mayHaveCustomElements(text)) {
      if (parse(text, PARSE_OPTIONS).toString() !== text) return undefined;
      scan = scanDocument(text);
    }
    cached = {
      empty: false,
      shadow,
      text,
      scan,
      // The style texts are the component's own strings, shared by its instances: they are held
      // here, not copied, and do not count into the size of the cache.
      styleEntries,
      adoptGlobalStyles: rendered.ownAdoptGlobalStyles,
    };
  }

  if (access.children) {
    keys.record.readsChildren = true;
    writeCache(keys.withChildren ?? `c${keys.base}${child.innerHTML}`, cached);
  } else {
    writeCache(`a${keys.base}`, cached);
  }
  return cached;
}

/**
 * The text of a cached render with the custom elements in it rendered: the nested ones, each
 * parsed and rendered on its own and put back into the text (as {@link transformRanges} does for
 * a document), so the text around them is not parsed again. A text without custom elements is
 * returned as it is.
 * @param {import("./render-cache.js").CachedRender} cached
 * @param {TransformContext} context
 * @return {string}
 */
function renderCachedText({ text, scan }, context) {
  if (!scan) return text;
  const found = findRegions(scan, (tag) =>
    Boolean(context.resolved[tag]?.Constructor),
  );
  const fragments = found && parseRegions(text, found.regions);
  if (!fragments) {
    // The parser reads an element differently than the scan: the whole text through the parser.
    const fragment = parse(text, PARSE_OPTIONS);
    transformNode(fragment, context);
    return fragment.toString();
  }
  return applyEdits(text, renderSteps(found.steps, fragments, context));
}

/**
 * Put a cached render into its element, as text (T-037): the shadow template in front of the
 * slotted children, or the light-DOM markup in place of the children. Everything a cached render
 * does not hold is worked out here as in a render without the cache, and in the same order: the
 * adopted global styles, the style tags (inline or linked, the light-DOM ones once per document),
 * then the elements nested in the markup, then the ones in the slotted children.
 * @param {import('node-html-parser').HTMLElement} child
 * @param {string} tag
 * @param {ResolvedEntry} entry
 * @param {import("./render-cache.js").CachedRender} cached
 * @param {TransformContext} context
 */
function insertCachedRender(child, tag, entry, cached, context) {
  const injectedEntries = entry.injected ?? [];
  if (cached.shadow) {
    const adopted = adoptedStyleTags(
      entry.adoptGlobalStyles ?? cached.adoptGlobalStyles,
      entry.Constructor,
      context,
    );
    const styleTags = shadowStyleTags(
      tag,
      entry,
      injectedEntries,
      cached.styleEntries,
      context,
    );
    const template = `<template shadowrootmode="open">${adopted}${styleTags}${renderCachedText(cached, context)}</template>`;
    transformNode(child, context);
    child.childNodes = [new TextNode(template, child), ...child.childNodes];
    return;
  }
  const styleTags = lightStyleTags(
    tag,
    injectedEntries,
    cached.styleEntries,
    context,
  );
  child.childNodes = [
    new TextNode(styleTags + renderCachedText(cached, context), child),
  ];
}

/**
 * @typedef {Object} TransformContext
 * @property {Object<string, ResolvedEntry>} resolved - tags resolved to their entries so far; the
 *   map this transform pass renders against (grows across the resolution fixpoint).
 * @property {{ node: import('node-html-parser').HTMLElement, html: string }[]} globalStyles
 * @property {boolean} [sourcesWithoutDocument] - true when the nodes in `globalStyles` were read
 *   one by one out of the text (T-036) and have no document around them; see
 *   {@link selectAdoptedStyles}.
 * @property {Set<string>} lightStyleIds - ids of light-DOM `<style>`s already emitted, document-wide
 * @property {(tag: string) => void} [onUnresolved] - called with each custom-element-looking tag
 *   (contains `-`) not yet in `resolved`. The async resolver uses this to discover which tags to
 *   load; it also backs the dev-mode "unresolved tag" warning (T-008.6).
 * @property {(tag: string, error: Error) => void} [onError] - called when rendering a resolved
 *   component throws; the element is left untouched (T-020). `renderToString` records these per
 *   pass and reports each distinct tag once after convergence.
 * @property {boolean} [serializeState] - when true, stamp each rendered component with a deterministic
 *   `ejs:key` and collect its state into `stateMap` for client hydration (T-007).
 * @property {Object<string, object>} stateMap - merged state, keyed by `ejs:key` (and store keys),
 *   emitted once as the `ejs/json` script.
 * @property {Set<string>} storeKeys - store keys already collected into `stateMap`, for de-duplication.
 * @property {{ n: number }} keyCounter - monotonic counter backing the deterministic `ejs:key`s; it
 *   advances in document order, so identical input yields identical keys across renders (T-007.1).
 * @property {Map<string, object | symbol> | undefined} providedProperties - property-provider results
 *   (T-009), keyed by instance (tag + parsed markup), persisted across passes by `renderToString`.
 *   `undefined` when no provider is configured — the provider path is skipped entirely. A value of
 *   {@link PROVIDER_FAILED} marks an instance whose provider threw: left untouched, never retried.
 * @property {(instanceKey: string, tag: string, node: import('node-html-parser').HTMLElement) => void} [onPendingProperties] -
 *   called for each instance whose provider result is not in `providedProperties` yet; the fixpoint
 *   fetches those (in parallel) between passes.
 * @property {{ path: string } | undefined} styleLinks - the normalized `styleLinks` option when
 *   link mode applies to this document (T-032); `undefined` renders every style inline.
 * @property {Set<string> | undefined} linkedSheets - the URLs of the sheets this pass linked, in
 *   document order, for the import lines in the `<head>`.
 * @property {{ prefix: string } | undefined} cache - set when the render cache is on for this
 *   pass (T-037): `prefix` is the part of every cache key that is the same for the whole pass (the
 *   language of the document, whether state is serialized).
 */

/**
 * Marks an instance whose property provider threw or rejected (T-009) in
 * `TransformContext.providedProperties`: the element stays untouched (rendering it with partial
 * data would bake broken output), and the fixpoint never re-calls the provider for it.
 */
const PROVIDER_FAILED = Symbol("element-js-ssr-renderer:provider-failed");

/**
 * Recursively walk a node-html-parser tree, pre-rendering every registered custom element in place.
 * @param {import('node-html-parser').Node} node
 * @param {TransformContext} context
 */
function transformNode(node, context) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== NodeType.ELEMENT_NODE) continue;

    const tag = child.rawTagName?.toLowerCase();
    const entry = tag ? context.resolved[tag] : undefined;
    const Constructor = entry?.Constructor;

    if (Constructor) {
      // Progressive hydration (T-029): stamp the component's declared loading strategy as the
      // advisory `ejs-loading` attribute for the client autoloader. An attribute already authored
      // in the source markup wins (override chain: HTML attribute > ComponentConfig > static
      // `loading` > default `client` = no attribute). Stamped before rendering, so empty-template
      // wrappers and provider/render-failed elements carry it too — their JS still loads per
      // declaration client-side — and stamped at the same point every pass, so provider instance
      // keys (which include the markup) stay stable across the fixpoint.
      if (entry.loading != null && !child.hasAttribute(LOADING_ATTRIBUTE))
        child.setAttribute(LOADING_ATTRIBUTE, entry.loading);

      // Property provider (T-009): with a provider configured, every instance needs its provider
      // result before it can render. The instance is identified by its parsed markup — each pass
      // re-parses the same input, so results fetched between passes are found again, and identical
      // instances share one provider call. An instance whose result isn't in yet is skipped like an
      // unresolved tag (children still walked, so nested instances are discovered in the same
      // pass) and reported via `onPendingProperties`; one whose provider failed stays untouched
      // for good.
      let providedProperties;
      if (context.providedProperties) {
        const instanceKey = `${tag} ${child.toString()}`;
        providedProperties = context.providedProperties.get(instanceKey);
        if (providedProperties === undefined) {
          context.onPendingProperties?.(instanceKey, tag, child);
          transformNode(child, context);
          continue;
        }
        if (providedProperties === PROVIDER_FAILED) {
          transformNode(child, context);
          continue;
        }
      }

      // The render cache (T-037): an element whose class, attributes and (where the render reads
      // them) children were rendered before is not rendered again. Never with a property
      // provider — `context.cache` is off then — and never for a component that opted out.
      const keys =
        context.cache && isCacheable(entry)
          ? cacheKeys(child, Constructor, context)
          : undefined;
      let cached = keys && readCachedRender(keys, child);

      // Per-component error isolation (T-020): a throwing constructor / `properties()` /
      // `template()` / `serializeState()` must not take down the whole-page transform. The failing
      // element is left untouched — like an unresolved tag, its authored markup survives and can
      // still hydrate client-side — and the error is reported per tag (see `onError`).
      let rendered;
      if (!cached) {
        const access = keys && { children: false };
        try {
          rendered = renderComponent(
            Constructor,
            child.attributes ?? {},
            context.serializeState,
            child,
            entry,
            providedProperties,
            access,
          );
        } catch (error) {
          context.onError?.(tag, error);
        }
        if (rendered && keys)
          cached = writeCachedRender(keys, child, rendered, access);
      }

      if (cached) {
        // From the cache, or just stored in it: the element gets the render as text. One with an
        // empty template falls through untouched, like below.
        if (!cached.empty) {
          insertCachedRender(child, tag, entry, cached, context);
          continue;
        }
      } else if (rendered && !isEmptyTemplate(rendered.markup)) {
        // Components with an empty template (behavioral wrappers) fall through untouched, exactly
        // like a failed render above.
        const {
          markup,
          shadow,
          styleEntries,
          injectedEntries,
          adoptGlobalStyles,
          serializedState,
        } = rendered;
        // State transport (T-007): give the host a deterministic `ejs:key` and record its
        // server-rendered state so the client restores it on hydration instead of falling back to
        // property defaults. Done for both render paths below (the attribute stays on `child`).
        // Only components with actual serializable state are stamped — keys stay in lockstep with
        // the state map, and components with nothing to restore add no noise.
        if (
          context.serializeState &&
          serializedState &&
          Object.keys(serializedState).length > 0
        ) {
          const key = `${tag}-${context.keyCounter.n++}`;
          child.setAttribute("ejs:key", key);
          context.stateMap[key] = serializedState;
          collectStores(serializedState, context.stateMap, context.storeKeys);
        }

        if (shadow) {
          // Declarative Shadow DOM: the component's chrome + inlined styles live inside a
          // <template shadowrootmode>, while the authored slot content stays in light DOM
          // after it. Adopted global styles come first (matching element-js' order), then the
          // component's own styles; CSS custom properties also inherit through the boundary.
          const adopted = adoptedStyleTags(
            adoptGlobalStyles,
            Constructor,
            context,
          );
          const styleTags = shadowStyleTags(
            tag,
            entry,
            injectedEntries,
            styleEntries,
            context,
          );
          const shadowFragment = parse(
            `<template shadowrootmode="open">${adopted}${styleTags}${markup}</template>`,
            PARSE_OPTIONS,
          );
          const templateNode = shadowFragment.childNodes[0];
          transformNode(templateNode, context);
          templateNode.parentNode = child;

          // Transform any custom elements in the authored slot content while it is still
          // `child`'s children, then move it after the shadow template.
          transformNode(child, context);
          const slotted = child.childNodes;
          child.childNodes = [templateNode, ...slotted];
          continue;
        }

        // Light DOM: replace children with the rendered template. The <!--template-part-->
        // markers it carries make the client hydrate (update in place) instead of re-rendering.
        const styleTags = lightStyleTags(
          tag,
          injectedEntries,
          styleEntries,
          context,
        );
        const fragment = parse(styleTags + markup, PARSE_OPTIONS);
        transformNode(fragment, context);
        for (const fragmentChild of fragment.childNodes)
          fragmentChild.parentNode = child;
        child.childNodes = fragment.childNodes;
        continue;
      }
    }

    // Reached for plain tags, registered wrappers with an empty template, components whose render
    // threw (isolated above), and unresolved custom elements. Only the last — a hyphenated tag
    // with no constructor — is reported as unresolved.
    if (!Constructor && tag?.includes("-")) context.onUnresolved?.(tag);
    transformNode(child, context);
  }
}

/**
 * Toggle element-js' own `serializeState` flag for this process so its serialize/deserialize helpers
 * are consistent with the renderer's opt-in (T-007.4). The renderer builds the `ejs/json` script
 * itself rather than going through those DOM-based helpers (see {@link appendStateScript}); the
 * accompanying `dom-shim` keeps the helpers a harmless no-op on the server if a component happens to
 * touch them during construction (e.g. a Store).
 * @param {boolean} enabled
 */
function setSerializeStateConfig(enabled) {
  globalThis.elementJsConfig = {
    ...globalThis.elementJsConfig,
    serializeState: Boolean(enabled),
  };
}

/** Whether we're in a production build, so the dev-only unresolved-tag warning stays quiet. */
function isProduction() {
  // `process` is absent on some edge runtimes; bundlers (Vite/Rollup) inline the value in prod.
  return (
    typeof process !== "undefined" && process.env?.NODE_ENV === "production"
  );
}

/**
 * The default `onUnresolved` handler: warn once per distinct tag, in non-production only. Catches the
 * "forgot to register / typo'd the tag" case that otherwise passes through silently (T-008.6).
 * Returns `undefined` in production so the hook is skipped entirely. Pass your own `onUnresolved`
 * (e.g. `() => {}`) to override or silence — useful for intentionally client-only / third-party tags.
 * @return {((tag: string) => void) | undefined}
 */
function defaultUnresolvedWarning() {
  if (isProduction()) return undefined;
  const warned = new Set();
  return (tag) => {
    if (warned.has(tag)) return;
    warned.add(tag);
    console.warn(
      `[element-js-ssr-renderer] No server component resolved for <${tag}> — left ` +
        `unrendered (it will still hydrate client-side if defined there). Add it to your ` +
        `registry / resolve sources, or pass onUnresolved to silence.`,
    );
  };
}

/**
 * Normalize the `exclude` option — a list of tags or a predicate — into a `(tag) => boolean`
 * filter (T-023). List entries are matched case-insensitively (the transform lower-cases tag
 * names); a predicate receives the lower-cased tag.
 * @param {string[] | ((tag: string) => boolean) | undefined} exclude
 * @return {(tag: string) => boolean}
 */
function toExcludeFilter(exclude) {
  if (exclude == null) return () => false;
  if (typeof exclude === "function") return (tag) => Boolean(exclude(tag));
  const tags = new Set(exclude.map((tag) => tag.toLowerCase()));
  return (tag) => tags.has(tag);
}

/**
 * The default `onError` handler: log each failing tag's error via `console.error`. Unlike the
 * unresolved-tag warning this is NOT dev-only — with the element silently left unrendered, a log
 * line is the only trace a production page has of the failure. Pass your own `onError` to route it
 * elsewhere (or silence it) — or rethrow inside it to fail the whole render instead (fail-fast).
 * @param {string} tag
 * @param {Error} error
 */
function defaultErrorReport(tag, error) {
  console.error(
    `[element-js-ssr-renderer] <${tag}> threw during SSR — left unrendered ` +
      `(it will still hydrate client-side if defined there).`,
    error,
  );
}

/**
 * The default report for a failed resolution (T-025): like {@link defaultErrorReport} it is NOT
 * dev-only — the element is silently left unrendered, so a log line is production's only trace.
 * Unlike a render error, a resolve failure (a rejected dynamic import, a broken catalog entry) is
 * not content-dependent: the same tag will fail on every page that contains it.
 * @param {string} tag
 * @param {Error} error
 */
function defaultResolveErrorReport(tag, error) {
  console.error(
    `[element-js-ssr-renderer] <${tag}> failed to resolve during SSR — left unrendered. ` +
      `Its module or catalog entry is broken (this hits every page with the tag, and likely ` +
      `the client too).`,
    error,
  );
}

/**
 * The default report for a throwing (or rejecting) property provider (T-009). Like the other
 * per-tag failure reports it is NOT dev-only — the affected elements are silently left unrendered,
 * so a log line is production's only trace. Pass your own `onError` to route it elsewhere, or
 * rethrow inside it to fail the whole render instead (fail-fast).
 * @param {string} tag
 * @param {Error} error
 */
function defaultProviderErrorReport(tag, error) {
  console.error(
    `[element-js-ssr-renderer] the property provider threw for <${tag}> during SSR — its ` +
      `element(s) are left unrendered (they will still hydrate client-side if defined there).`,
    error,
  );
}

/**
 * A **property provider** (T-009): called once per distinct component instance before its render,
 * to seed server-fetched properties — CMS content, database rows, API responses — that the source
 * markup only references (e.g. by a content-path attribute). Sync or async; returns an object of
 * properties merged **over** the element's `properties()` defaults and **under** its HTML
 * attributes (attributes win — they are explicit in the source), or `null`/`undefined` for none.
 *
 * `tag` is the element's lower-cased tag name; `node` is its parsed element (read its attributes
 * and light DOM to decide what to fetch — treat it as read-only); `context` is the value of
 * `renderToString`'s `context` option — the framework adapters set it to their native
 * per-request/per-page object.
 * @typedef {(input: { tag: string, node: import('node-html-parser').HTMLElement, context: * }) => object | null | undefined | Promise<object | null | undefined>} PropertyProvider
 */

/**
 * A **page-level transform** (T-028): `(html, context) => html`, sync or async. `pre` transforms run
 * once on the input before any component rendering; `post` transforms run once on the final
 * output after the resolution fixpoint converged. Each receives the previous transform's result
 * (array order) plus the shared per-render {@link PageTransformContext}. String in, string out —
 * no AST or DOM API is promised.
 * @typedef {(html: string, context: PageTransformContext) => string | Promise<string>} PageTransform
 */

/**
 * The shared per-render object handed to every page-level transform. A plain mutable object:
 * transforms stash values on it for one another (e.g. what a `pre` extracted, for a `post` to
 * re-insert). The renderer owns one key:
 * @typedef {Object} PageTransformContext
 * @property {{ resolved: string[], unresolved: string[], excluded: string[], failed: string[] }} [tags] -
 *   set by the renderer after rendering, before the first `post` transform runs (absent during
 *   `pre`): the tags that were rendered, the custom-element-looking tags no source resolved, the
 *   tags excluded as client-only, and the tags whose resolution or render failed (reported via
 *   `onError`).
 */

/**
 * Validate and normalize the `transforms` option into `{ pre: fn[], post: fn[] }`. Loud on
 * config mistakes — an unknown key (a typo'd `posts`) or a non-function entry would otherwise
 * silently transform nothing.
 * @param {{ pre?: PageTransform | PageTransform[], post?: PageTransform | PageTransform[] }} [transforms]
 * @return {{ pre: PageTransform[], post: PageTransform[] }}
 */
function normalizeTransforms(transforms) {
  if (transforms == null) return { pre: [], post: [] };
  const unknown = Object.keys(transforms).filter(
    (key) => key !== "pre" && key !== "post",
  );
  if (unknown.length > 0)
    throw new TypeError(
      `[element-js-ssr-renderer] unknown \`transforms\` key(s): ${unknown.join(", ")} — ` +
        `only \`pre\` and \`post\` exist`,
    );
  const toList = (value, phase) => {
    const list = value == null ? [] : Array.isArray(value) ? value : [value];
    for (const transform of list)
      if (typeof transform !== "function")
        throw new TypeError(
          `[element-js-ssr-renderer] \`transforms.${phase}\` must be a function or an array of functions`,
        );
    return list;
  };
  return {
    pre: toList(transforms.pre, "pre"),
    post: toList(transforms.post, "post"),
  };
}

/**
 * Run one transform phase in array order, awaiting each. Unlike per-component errors, a throwing
 * page-level transform fails the whole render loudly — broken page-level glue means broken
 * output, and callers have a fallback path for exactly that. A transform returning anything but
 * a string (usually a forgotten `return`) is caught with a clear error instead of poisoning the
 * pipeline.
 * @param {PageTransform[]} list
 * @param {"pre" | "post"} phase
 * @param {string} html
 * @param {PageTransformContext} context
 * @return {Promise<string>}
 */
async function applyTransforms(list, phase, html, context) {
  for (const transform of list) {
    const result = await transform(html, context);
    if (typeof result !== "string")
      throw new TypeError(
        `[element-js-ssr-renderer] \`transforms.${phase}\` transform ` +
          `"${transform.name || "(anonymous)"}" returned ${result === undefined ? "undefined" : typeof result} — ` +
          `a page-level transform must return the (possibly unchanged) HTML string`,
      );
    html = result;
  }
  return html;
}

/**
 * Hard cap on resolution/render fixpoint passes. Unreachable in normal operation — the pass count
 * is bounded by component nesting depth (each pass either resolves new tags, fetches provider
 * results for newly discovered instances, or converges) — it exists to turn a non-terminating
 * render into a clear error instead of a hang. The one known way to hit it: a non-deterministic
 * template (`Math.random()`, `Date.now()` in markup) combined with a property provider, which
 * mints new instance keys every pass.
 */
const MAXIMUM_PASSES = 50;

/** The dom-shim stamps its own `document` with this marker; a real DOM's document never has it. */
const SHIM_DOCUMENT = Symbol.for("element-js-ssr-renderer:dom-shim");

/** The shim document's `documentElement`, or `undefined` when a real/foreign DOM is present. */
function shimDocumentElement() {
  const doc = globalThis.document;
  return doc?.[SHIM_DOCUMENT] ? doc.documentElement : undefined;
}

/**
 * Adopt the input document's `<html lang>` onto the shim's `documentElement` for this transform
 * pass (T-026): components reading `document.documentElement.lang` during `template()` — `Intl`
 * formatting, i18n lookups — must see the page's language, not the shim's `'en'` default, or
 * every non-English page silently bakes the English variant into its output. Runs at the start of
 * each pass, which is synchronous end-to-end, so even interleaved concurrent renders of different
 * pages each see their own value while their components render. An input without an `<html lang>`
 * leaves the current value alone (pre-set it before rendering to define your own default);
 * `renderToString` restores the previous value after the render. Only the shim's own document is
 * ever touched — a real DOM (browser, happy-dom, jsdom) stays foreign.
 * @param {import('node-html-parser').HTMLElement} root - the parsed input document, or its
 *   `<html>` start tag parsed on its own
 */
function adoptDocumentLang(root) {
  const documentElement = shimDocumentElement();
  if (!documentElement) return;
  const lang = root.querySelector("html")?.getAttribute("lang");
  if (lang) documentElement.lang = lang;
}

/**
 * The options of one transform pass.
 * @typedef {{
 *   resolved: Object<string, ResolvedEntry>,
 *   onUnresolved?: (tag: string) => void,
 *   serializeState?: boolean,
 *   onError?: (tag: string, error: Error) => void,
 *   providedProperties?: Map<string, object | symbol>,
 *   onPendingProperties?: (instanceKey: string, tag: string, node: import('node-html-parser').HTMLElement) => void,
 *   styleLinks?: { path: string },
 *   memo?: RenderMemo,
 *   cache?: boolean,
 * }} TransformOptions - `resolved` maps tags to their entries; `onUnresolved` reports misses;
 *   `onError` records render errors (T-020); `providedProperties`/`onPendingProperties` carry the
 *   property-provider state across passes (T-009); `styleLinks` is the normalized link-mode
 *   option (T-032); `memo` is where the passes of one render keep what they read from the
 *   document (T-036); `cache` is whether the render cache is on for this render (T-037).
 */

/**
 * What the passes of one render read from the document and share (T-036): every pass renders the
 * same input, and none of this depends on which tags are resolved yet. `html` is the input it was
 * read from; `scan` is `null` for an input without a custom-element tag.
 * @typedef {{
 *   html?: string,
 *   scan?: import("./scan-document.js").DocumentScan | null,
 *   sources?: { globalStyles: { node: import('node-html-parser').HTMLElement, html: string }[], loader: import("./scan-document.js").ScannedStyleSource | undefined },
 *   htmlTag?: import('node-html-parser').HTMLElement,
 * }} RenderMemo
 */

/**
 * Switches for the tests of this package, not part of its API (the package entry does not export
 * them). `fullParse: true` makes every pass parse the whole document, which is what every pass did
 * before T-036 and what a pass still falls back to; a test sets it to hold the output of both ways
 * against each other.
 */
export const internals = { fullParse: false };

/**
 * The context one pass renders against.
 * @param {TransformOptions} options
 * @param {{ node: import('node-html-parser').HTMLElement, html: string }[]} globalStyles
 * @param {boolean} hasHead - whether the input has a `<head>` for the import lines of link mode
 *   (T-032). They are what makes every engine wait for the sheets before the first paint, so input
 *   without one (a fragment) keeps its styles inline.
 * @return {TransformContext}
 */
function createTransformContext(options, globalStyles, hasHead) {
  return {
    resolved: options.resolved,
    globalStyles,
    lightStyleIds: new Set(),
    onUnresolved: options.onUnresolved,
    onError: options.onError,
    serializeState: options.serializeState,
    stateMap: {},
    storeKeys: new Set(),
    keyCounter: { n: 0 },
    providedProperties: options.providedProperties,
    onPendingProperties: options.onPendingProperties,
    styleLinks: hasHead ? options.styleLinks : undefined,
    linkedSheets: hasHead && options.styleLinks ? new Set() : undefined,
    // The language is read here, after the pass has adopted the one of its document (T-026): a
    // component may render by it, so it is part of what a cached render was made for.
    cache: options.cache
      ? {
          prefix: JSON.stringify([
            globalThis.document?.documentElement?.lang ?? "",
            Boolean(options.serializeState),
          ]),
        }
      : undefined,
  };
}

/**
 * Pre-render every custom element of `html` that is in `resolved`, and return the document. Pure
 * over (`html`, `resolved`, `providedProperties`), so the resolution fixpoint can call it
 * repeatedly with a growing map of resolved tags and provider results (see {@link renderToString}).
 *
 * It reads only the elements it changes and leaves the text around them as it is (T-036, see
 * {@link transformRanges}). Where that is not possible it parses the whole document
 * ({@link transformDocument}), which costs more and gives the same elements.
 * @param {string} html
 * @param {TransformOptions} options
 * @return {string}
 */
function runTransform(html, options) {
  if (!internals.fullParse) {
    const out = transformRanges(html, options);
    if (out !== undefined) return out;
  }
  return transformDocument(html, options);
}

/**
 * One transform pass over the whole document as a tree: parse it, render every resolved element
 * in place, and write the tree back. Its cost follows the size of the document, and what the
 * parser makes of the markup around the elements is what comes out (an end tag it added, a stray
 * one it dropped).
 * @param {string} html
 * @param {TransformOptions} options
 * @return {string}
 */
function transformDocument(html, options) {
  const root = parse(html, PARSE_OPTIONS);
  adoptDocumentLang(root);
  const head = options.styleLinks ? root.querySelector("head") : null;
  // Collect global styles up front, before any generated shadow templates are spliced in, so we
  // only ever adopt the input document's own stylesheets.
  const context = createTransformContext(
    options,
    collectGlobalStyles(root),
    Boolean(head),
  );
  transformNode(root, context);
  if (options.serializeState && Object.keys(context.stateMap).length > 0) {
    appendStateScript(root, context.stateMap);
  }
  // Every pass renders from the original input, so the lines never reach a later pass — they
  // are only in what the converged pass returns.
  if (head && context.linkedSheets.size > 0)
    appendStyleLinkLoader(head, context.linkedSheets);
  return root.toString();
}

/**
 * Parse one region of the document, and check that the parser reads it as the scan did: one
 * element of that name, from the first character to the last. The parser sets the end of an
 * element's range only where it finds the end tag that closes it, so a region with an element
 * inside that never ends, or with an end tag written differently, does not pass. A region that
 * passes is read the same on its own as inside the document, because nothing the parser decides
 * inside an element depends on what is around it.
 * @param {string} html
 * @param {import("./scan-document.js").ScannedRegion} region
 * @return {import('node-html-parser').HTMLElement | undefined} the parsed region, its element the
 *   only child; `undefined` when the parser disagrees
 */
function parseRegion(html, { start, end, name }) {
  const fragment = parse(html.slice(start, end), PARSE_OPTIONS);
  const [element] = fragment.childNodes;
  return fragment.childNodes.length === 1 &&
    element.nodeType === NodeType.ELEMENT_NODE &&
    element.rawTagName === name &&
    element.range[0] === 0 &&
    element.range[1] === end - start
    ? fragment
    : undefined;
}

/**
 * Parse every region of a text, each checked by {@link parseRegion}.
 * @param {string} text
 * @param {import("./scan-document.js").ScannedRegion[]} regions
 * @return {Map<import("./scan-document.js").ScannedRegion, import('node-html-parser').HTMLElement> | undefined}
 *   `undefined` when the parser reads one of them differently than the scan
 */
function parseRegions(text, regions) {
  const fragments = new Map();
  for (const region of regions) {
    const fragment = parseRegion(text, region);
    if (!fragment) return undefined;
    fragments.set(region, fragment);
  }
  return fragments;
}

/**
 * Go through the steps of a pass in document order: report a tag no source resolves, render a
 * region. The order is the one a walk over the parsed text would have, so everything that counts
 * along the way (the `ejs:key`s, the light-DOM styles already written, the sheets linked) comes
 * out the same.
 * @param {(string | import("./scan-document.js").ScannedRegion)[]} steps
 * @param {Map<import("./scan-document.js").ScannedRegion, import('node-html-parser').HTMLElement>} fragments
 * @param {TransformContext} context
 * @return {{ start: number, end: number, text: string }[]} the rendered regions, as the text to
 *   put in their place
 */
function renderSteps(steps, fragments, context) {
  const edits = [];
  for (const step of steps) {
    if (typeof step === "string") {
      context.onUnresolved?.(step);
      continue;
    }
    const fragment = fragments.get(step);
    transformNode(fragment, context);
    edits.push({ start: step.start, end: step.end, text: fragment.toString() });
  }
  return edits;
}

/**
 * Replace ranges of a text. An edit with `start === end` adds text at that place.
 * @param {string} text
 * @param {{ start: number, end: number, text: string }[]} edits - ranges that do not overlap
 * @return {string}
 */
function applyEdits(text, edits) {
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let position = 0;
  for (const edit of edits) {
    out += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return out + text.slice(position);
}

/**
 * Read the global style sources the scan found, each as a node of its own, like
 * {@link collectGlobalStyles} reads them from the tree: every `<style>` and
 * `<link rel="stylesheet">` outside of a `<template>`. The `<style>` in the `<head>` that carries
 * the import lines of an earlier render (T-032) is no source; it is returned as `loader`.
 * @param {string} html
 * @param {import("./scan-document.js").DocumentScan} scan
 * @return {{ globalStyles: { node: import('node-html-parser').HTMLElement, html: string }[], loader: import("./scan-document.js").ScannedStyleSource | undefined }}
 */
function readStyleSources(html, scan) {
  const globalStyles = [];
  const { head } = scan;
  let loader;
  for (const source of scan.styleSources) {
    const [node] = parse(
      html.slice(source.start, source.end),
      PARSE_OPTIONS,
    ).querySelectorAll(GLOBAL_STYLE_SELECTOR);
    if (!node) continue;
    if (!node.hasAttribute(STYLE_LINK_LOADER_ATTRIBUTE)) {
      globalStyles.push({ node, html: node.toString() });
    } else if (
      !loader &&
      source.contentStart !== undefined &&
      head &&
      source.start > head.start &&
      source.end <= head.end
    ) {
      loader = source;
    }
  }
  return { globalStyles, loader };
}

/**
 * One transform pass that reads only what it changes (T-036, GH issue #16): a scan finds the
 * outermost elements the catalog resolves, each is parsed and rendered on its own, and its output
 * goes back into the text in place of the element. The text around the elements is never parsed,
 * so it comes out byte for byte as it went in, and the cost of a pass follows the elements on the
 * page instead of its size. A document without a custom-element tag is returned as it is.
 *
 * Everything inside an element works as in {@link transformDocument}, through the same
 * {@link transformNode}: nested elements, slotted children, light-DOM components. What a render
 * takes from the document around the elements comes from the scan: the global style sources, the
 * `<html lang>`, and the places where the state script and the import lines of link mode go.
 * The scan is made once for all passes of a render (`options.memo`).
 *
 * Returns `undefined` when the document cannot be rendered this way, and the caller parses it as
 * a whole: an element that never ends or that the parser reads differently than the scan, a
 * `<head>` or `<body>` inside of an element, or a component that adopts global styles by a
 * selector that asks where a source sits in the document. A pass that gives up after it has
 * reported tags or errors reports them again from the parsed document; every receiver in
 * {@link renderToString} keeps the first report of a tag, so that changes nothing.
 * @param {string} html
 * @param {TransformOptions} options
 * @return {string | undefined}
 */
function transformRanges(html, options) {
  const { resolved, memo = {} } = options;
  if (memo.html !== html) {
    memo.html = html;
    memo.scan = mayHaveCustomElements(html) ? scanDocument(html) : null;
    memo.sources = undefined;
    memo.htmlTag = undefined;
  }
  const { scan } = memo;
  if (!scan) return html;
  for (const tag in resolved)
    if (DOCUMENT_BOUND.has(resolved[tag].Constructor)) return undefined;

  const found = findRegions(scan, (tag) => Boolean(resolved[tag]?.Constructor));
  if (!found) return undefined;
  const { steps, regions } = found;
  if (regions.length === 0) {
    // Nothing to render (the first pass of every render, before any tag is resolved): the tags
    // are reported, the document stays as it is.
    for (const tag of steps) options.onUnresolved?.(tag);
    return html;
  }

  // Parse every region before the first one renders: a pass that cannot go on gives up here,
  // before any component has run.
  const fragments = parseRegions(html, regions);
  if (!fragments) return undefined;

  const { globalStyles, loader } = (memo.sources ??= readStyleSources(
    html,
    scan,
  ));
  // The state script goes in front of the end tag of the `<body>`, the import lines of link mode
  // in front of the end tag of the `<head>` (or into the `<style>` an earlier render left there).
  // Both need that end tag, in text this pass does not replace.
  const head =
    options.styleLinks && scan.head?.end >= 0 ? scan.head : undefined;
  const body = options.serializeState ? scan.body : undefined;
  const stateScriptPosition = body?.end >= 0 ? body.end : html.length;
  const loaderPosition = loader ? loader.contentEnd : head?.end;
  const insideRegion = (position) =>
    regions.some(({ start, end }) => start < position && position < end);
  if (
    (body && (insideRegion(body.start) || insideRegion(stateScriptPosition))) ||
    (head && (insideRegion(head.start) || insideRegion(loaderPosition)))
  )
    return undefined;

  if (scan.htmlTag)
    adoptDocumentLang((memo.htmlTag ??= parse(scan.htmlTag, PARSE_OPTIONS)));
  const context = createTransformContext(options, globalStyles, Boolean(head));
  context.sourcesWithoutDocument = true;

  let edits;
  try {
    edits = renderSteps(steps, fragments, context);
  } catch (error) {
    if (error === DOCUMENT_NEEDED) return undefined;
    throw error;
  }

  if (options.serializeState && Object.keys(context.stateMap).length > 0)
    edits.push({
      start: stateScriptPosition,
      end: stateScriptPosition,
      text: stateScript(context.stateMap),
    });
  if (head && context.linkedSheets.size > 0) {
    const present = loader
      ? html.slice(loader.contentStart, loader.contentEnd)
      : "";
    const lines = styleLinkLines(context.linkedSheets, present);
    if (lines)
      edits.push({
        start: loaderPosition,
        end: loaderPosition,
        text: loader ? lines : styleLinkLoader(lines),
      });
  }

  return applyEdits(html, edits);
}

/**
 * A **`Catalog`** maps custom-element tags to components — the one shape `resolve` understands. Each
 * value is either an **eager class** (a `CustomElementConstructor`) or a **lazy loader**
 * (`() => Promise<unknown>`, the exact shape Vite's `import.meta.glob('./x/*.js')` produces — plain
 * ESM that a bundler code-splits and bare Node runs). The renderer auto-detects which each entry is,
 * so a hand-written catalog **and** raw `import.meta.glob()` output both drop straight into `resolve`
 * with no wrapper:
 *   - **class vs loader** — an eager class extends `HTMLElement` (through the dom-shim), so its
 *     `prototype instanceof HTMLElement`; a `() => import()` loader thunk has no such prototype.
 *   - **tag key vs path key** — a custom-element tag can't contain `/`, but an `import.meta.glob` key
 *     always does, so a `/`-bearing key is read as a module path and mapped to a tag by basename
 *     (`./components/el-button.js` → `el-button`). A resolved loader module has its `default` picked.
 *   - a value may also be a **{@link ComponentConfig}** — an object wrapping the class or loader
 *     with per-component SSR overrides (injected styles, `adoptGlobalStyles`), detected by its
 *     `component` key.
 * @typedef {Record<string, CustomElementConstructor | (() => Promise<unknown>) | ComponentConfig>} Catalog
 */

/**
 * A **`ComponentConfig`** wraps a {@link Catalog} value with per-component SSR overrides (T-021) —
 * the supported alternative to subclassing and poking element-js internals (`_styles`/`_options`):
 *   - **`component`** — the eager class or lazy loader, exactly like a bare Catalog value.
 *   - **`styles`** — CSS injected ahead of the component's own styles: into the Declarative Shadow
 *     DOM template (after adopted globals) for shadow components, inlined before the markup for
 *     light-DOM ones. The build-time critical-CSS / per-component Tailwind-subset hook: DSD content
 *     is styled at first paint without copying the full global sheets into every template. Emitted
 *     under a renderer-owned `TAGNAME-SSR{index}` id-space so element-js' own `TAGNAME{index}`
 *     hydration ids (and their client-side de-dup) stay untouched.
 *   - **`adoptGlobalStyles`** — overrides the instance's element-js option at render time.
 *   - **`loading`** — the component's loading declaration for progressive hydration (T-029),
 *     stamped as `ejs-loading` on each host element; overrides the class's own `static loading`.
 *     See {@link https://webtides.github.io/element-js-ssr-renderer/progressive-hydration}.
 * The key is `component` — deliberately not `constructor`, which every plain object already
 * resolves through its prototype chain, making detection (and forgetting the key) ambiguous.
 *   - **`cache`** — `false` keeps the component out of the render cache (T-037); overrides the
 *     class's own `static cache`.
 * @typedef {{ component: CustomElementConstructor | (() => Promise<unknown>), styles?: string | string[], adoptGlobalStyles?: boolean | string | string[], loading?: string, cache?: boolean }} ComponentConfig
 */

/**
 * The uniform shape the transform renders against, normalized from whatever a source yielded.
 * `injectedSheets` is filled on first use in link mode (T-032): the injected styles as sheets.
 * `cache` is `false` for a component that opted out of the render cache (T-037); `cacheable` is
 * filled on first use with whether its renders may be cached at all.
 * @typedef {{ Constructor: CustomElementConstructor, injected?: {index: number, css: string}[], injectedSheets?: (import("./style-links.js").LinkableSheet | undefined)[], adoptGlobalStyles?: boolean | string | string[], loading?: string, cache?: boolean, cacheable?: boolean }} ResolvedEntry
 */

/**
 * Validate a component's loading declaration (T-029) — from a `static loading` field or a
 * {@link ComponentConfig} — against the coarse shape only: `server`, `client`, or `hydrate:` plus
 * any trigger. The trigger itself is deliberately NOT validated here — triggers are client
 * territory (the autoloader evaluates them, warns on unknown ones, and may grow new ones without
 * a renderer release). An invalid value throws, naming the tag; `renderToString` isolates it like
 * any other resolve failure (T-025), so it surfaces via `onError`, not as a page failure.
 * @param {*} loading
 * @param {string} tag
 * @return {string | undefined}
 */
function normalizeLoading(loading, tag) {
  if (loading == null) return undefined;
  if (
    typeof loading !== "string" ||
    (loading !== "server" &&
      loading !== "client" &&
      !loading.startsWith("hydrate:"))
  )
    throw new TypeError(
      `[element-js-ssr-renderer] <${tag}> declares an invalid \`loading\` value ` +
        `(${JSON.stringify(loading)}) — expected 'server', 'client' or 'hydrate:<trigger>'`,
    );
  return loading;
}

/** Default key→tag mapping: a path's basename without extension (`./x/el-button.js` → `el-button`). */
function defaultPathToTag(key) {
  const base = key.split("/").pop() ?? key;
  return base.replace(/\.[^.]+$/, "");
}

/** Default module→class pick: the `default` export, or the value itself if it's already a class. */
function defaultPick(module) {
  return module?.default ?? module;
}

/**
 * Whether a {@link Catalog} value is an **eager component class** (vs a lazy `() => import()` loader).
 * An element-js class extends `HTMLElement` (through the dom-shim), so it carries a
 * `prototype instanceof HTMLElement`; an arrow loader thunk has no such prototype. Guarded so it
 * stays `false` (rather than throwing) if the dom-shim hasn't installed `HTMLElement` yet.
 * @param {*} value
 * @return {boolean}
 */
function isElementClass(value) {
  return (
    typeof value === "function" &&
    typeof globalThis.HTMLElement === "function" &&
    value.prototype instanceof globalThis.HTMLElement
  );
}

/**
 * Whether a `resolve` value is a {@link ComponentConfig} — a plain object carrying the component
 * plus per-component SSR overrides — rather than a bare class or loader thunk. Keyed on `component`
 * being an OWN property: prototype-chain lookups would make `{}.constructor` (→ `Object`) a false
 * positive, which is exactly why the key isn't named `constructor`.
 * @param {*} value
 * @return {value is ComponentConfig}
 */
function isComponentConfig(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "component")
  );
}

/**
 * Normalize what a source yielded — a bare class or a {@link ComponentConfig} (whose `component`
 * may still be a lazy loader, e.g. when returned from a custom resolver function) — into the
 * uniform {@link ResolvedEntry} the transform renders against. A config whose `component` doesn't
 * resolve to an element class is a programming error and throws, naming the tag — `renderToString`
 * isolates it like any other resolve failure (T-025), so it surfaces via `onError`, not as a page
 * failure; any other unrecognized value resolves to `undefined` (→ the unresolved-tag path).
 * @param {*} value
 * @param {string} tag
 * @return {Promise<ResolvedEntry | undefined>}
 */
async function toResolvedEntry(value, tag) {
  if (value == null) return undefined;
  if (isElementClass(value))
    return {
      Constructor: value,
      loading: normalizeLoading(value.loading, tag),
      cache: value.cache,
    };
  if (isComponentConfig(value)) {
    let { component, styles, adoptGlobalStyles, loading, cache } = value;
    if (typeof component === "function" && !isElementClass(component))
      component = defaultPick(await component());
    if (!isElementClass(component))
      throw new TypeError(
        `[element-js-ssr-renderer] resolve entry for <${tag}> has a \`component\` ` +
          `that is not (and does not resolve to) a custom-element class`,
      );
    // Pre-shape injected CSS like style entries, so emission mirrors the component's own styles.
    const injected = (typeof styles === "string" ? [styles] : (styles ?? []))
      .map((css, index) => ({ index, css }))
      .filter(({ css }) => Boolean(css));
    return {
      Constructor: component,
      injected,
      adoptGlobalStyles,
      // A ComponentConfig `loading` wins over the class's own `static loading` (T-029) — same
      // outside-the-component override philosophy as `adoptGlobalStyles`.
      loading: normalizeLoading(loading ?? component.loading, tag),
      // The same for the opt-out of the render cache (T-037).
      cache: cache ?? component.cache,
    };
  }
  return undefined;
}

/**
 * Normalize one {@link Catalog} into a uniform `(tag) => class | Promise<class> | undefined` resolver,
 * auto-detecting each entry: class keys resolve to the class directly; loader keys import on demand
 * (each module at most once) and pick the module's `default`. Path keys (containing `/`) map to a tag
 * by basename. See {@link Catalog} for the detection rules.
 * @param {Catalog} catalog
 * @return {(tag: string) => CustomElementConstructor | Promise<CustomElementConstructor | undefined> | undefined}
 */
function catalogToResolver(catalog) {
  const entries = new Map(); // tag -> class | loader thunk
  for (const [key, value] of Object.entries(catalog))
    entries.set(key.includes("/") ? defaultPathToTag(key) : key, value);

  const cache = new Map(); // tag -> Promise<class | config>, so each lazy module imports once
  return (tag) => {
    const value = entries.get(tag);
    if (value === undefined) return undefined;
    if (isElementClass(value)) return value;
    // A ComponentConfig passes through with its `component` resolved (lazy loaders cached like
    // bare ones); normalization into a ResolvedEntry happens in renderToString (T-021).
    if (isComponentConfig(value)) {
      // Only a non-class function is a lazy loader; anything else (an eager class, or an invalid
      // value that toResolvedEntry rejects with a clear error) passes through as-is.
      if (
        typeof value.component !== "function" ||
        isElementClass(value.component)
      )
        return value;
      if (!cache.has(tag))
        cache.set(
          tag,
          Promise.resolve(value.component()).then((module) => ({
            ...value,
            component: defaultPick(module),
          })),
        );
      return cache.get(tag);
    }
    if (!cache.has(tag))
      cache.set(tag, Promise.resolve(value()).then(defaultPick));
    return cache.get(tag);
  };
}

/**
 * Escape hatch for the rare loader {@link Catalog} that auto-detection can't read: keys that don't map
 * to tags by basename, or modules that don't export the component as `default`. Re-keys the map by tag
 * and applies `pick` to each resolved module, returning a resolver function — itself a valid `resolve`
 * value. **Rarely needed**: a plain catalog or raw `import.meta.glob()` output goes straight into
 * `resolve` without it.
 *
 * @param {Object<string, () => Promise<unknown>>} map
 * @param {{ pathToTag?: (key: string) => string, pick?: (module: object, tag: string) => CustomElementConstructor }} [options]
 *   `pathToTag` derives a tag from each map key (default: basename without extension). `pick` selects
 *   the class from a resolved module (default: its `default` export).
 * @return {(tag: string) => Promise<CustomElementConstructor> | undefined}
 */
export function glob(
  map,
  { pathToTag = defaultPathToTag, pick = defaultPick } = {},
) {
  const importers = new Map();
  for (const [key, importer] of Object.entries(map))
    importers.set(pathToTag(key), importer);

  const cache = new Map(); // tag -> Promise<class>, so each module imports once
  return (tag) => {
    const importer = importers.get(tag);
    if (!importer) return undefined;
    if (!cache.has(tag))
      cache.set(
        tag,
        Promise.resolve(importer()).then((module) => pick(module, tag)),
      );
    return cache.get(tag);
  };
}

/**
 * Normalize one `resolve` source — a {@link Catalog} or a bare `(tag) => …` resolver function (what
 * {@link glob} returns, or any custom lookup) — into a uniform resolver.
 * @param {Catalog | ((tag: string) => *)} source
 * @return {(tag: string) => CustomElementConstructor | Promise<CustomElementConstructor | undefined> | undefined}
 */
function toResolver(source) {
  if (typeof source === "function") return source; // resolver fn (incl. glob() output)
  return catalogToResolver(source); // a Catalog
}

/**
 * Compose sources into one resolver. Later sources win (`{...a, ...b}` semantics), so a project's
 * own source listed after `@webtides/element-library` overrides it on a tag clash.
 * @param {Array<Catalog | ((tag: string) => *)>} sources
 * @return {(tag: string) => Promise<CustomElementConstructor | undefined>}
 */
function composeSources(sources) {
  const resolvers = sources.map(toResolver);
  return async (tag) => {
    for (let i = resolvers.length - 1; i >= 0; i--) {
      const hit = await resolvers[i](tag);
      if (hit) return hit;
    }
    return undefined;
  };
}

/**
 * Pre-render every custom element found in an HTML string, resolving each tag through the
 * {@link Catalog}(s) you pass as `resolve`.
 *
 * Shadow-DOM components are emitted as Declarative Shadow DOM (`<template shadowrootmode="open">`)
 * with the global styles they adopt (per element-js' `adoptGlobalStyles` option) plus their own
 * styles inlined; light-DOM components have their template (and styles) rendered into place. Both
 * carry element-js' `<!--template-part-->` hydration markers, so on the client the elements hydrate
 * rather than render from scratch. Components with an empty template (behavioral wrappers) and
 * unresolved tags are left untouched. Processing is recursive, covering nested custom elements in
 * both slotted content and generated shadow content.
 *
 * Resolution is lazy: only the components actually present on the page are ever loaded (the
 * cold-start / serverless / edge path), and the core never calls `import()` itself — the sources do.
 * Resolution and rendering interleave as a fixpoint over an internal synchronous transform: each
 * pass renders with the tags resolved so far and reports the ones it couldn't resolve; those are
 * resolved (in parallel, each module once) and the pass repeats until nothing new appears. Because
 * it re-renders, it also catches custom elements that appear only inside a component's *generated*
 * template, not just the input.
 *
 * When `serializeState` is enabled, each rendered component is also stamped with a deterministic
 * `ejs:key` and its state collected into a single `<script type="ejs/json">` appended to the body, so
 * the client restores server state on hydration instead of re-deriving from defaults (T-007). The
 * DOM shim must be imported before any component module for this (and SSR generally) to work.
 *
 * A component whose constructor, `properties()`, `template()` or `serializeState()` throws does
 * not fail the page: the element is left untouched — like an unresolved tag, its authored markup
 * survives and can still hydrate client-side — and `onError` is called once per failing tag
 * (default: a `console.error`). To fail fast instead, rethrow from your own `onError` (T-020).
 * The same isolation covers **resolution** failures (T-025): a lazy loader whose import rejects
 * (syntax error, missing dependency, bad path), a throwing resolver function, or an invalid
 * {@link ComponentConfig} leaves that tag's elements untouched and reports through `onError` too —
 * `onUnresolved` is not called for it (the tag is known, its module is just broken).
 *
 * `exclude` declares tags as **client-only** (T-023): overlays like modals or cookie-consent
 * banners that must stay inert until their JS runs. An excluded tag is unresolved-by-choice — the
 * element is left untouched, `onUnresolved` is not called, and, because exclusion is checked
 * before resolution, its module is never resolved or imported on the server (even when the tag is
 * present in `resolve`). Module-scope side effects of client-only components never run.
 *
 * `properties` seeds **server-fetched properties** into components before they render (T-009): a
 * {@link PropertyProvider} called once per distinct component instance — read the instance's
 * attributes/light DOM off `node`, fetch from your CMS/database/API, and return an object merged
 * over the element's defaults and under its HTML attributes. Instances are identified by their
 * parsed markup, so two identical instances share one provider call (and its result). Provider
 * calls run in parallel per fixpoint pass, interleaved with tag resolution. A throwing or
 * rejecting provider is isolated like a throwing `template()`: the instance's element is left
 * untouched and the failure reports through `onError` once per tag. `context` is an opaque value
 * handed to every provider call — the framework adapters set it to their native per-request
 * object (Astro's `APIContext`, SvelteKit's `RequestEvent`, Nitro's `H3Event`, …), so providers
 * can read the request; set it yourself when calling `renderToString` directly. Note that
 * provider-seeded properties on components that hydrate need `serializeState: true` — the client
 * cannot re-derive them from attributes.
 *
 * A component declaring a **loading strategy** — `static loading = 'server' | 'client' |
 * 'hydrate:<trigger>'` on the class, or a `loading` field on its {@link ComponentConfig} (which
 * wins) — is stamped with the advisory `ejs-loading` attribute on each host element (T-029),
 * unless the source markup already carries it (a hand-authored attribute always wins). The
 * companion client autoloader (`…/autoloader`) acts on it: skip `server`, define `client`
 * immediately, defer `hydrate:` tags until their trigger fires. No declaration → no attribute
 * (the client default is `client`). This adds no option — the declaration travels with the
 * component through `resolve`.
 *
 * The input's `<html lang>` is adopted onto the dom-shim's `document.documentElement.lang` for the
 * duration of the render (T-026), so components that read it — `Intl` formatting, i18n lookups —
 * render the page's language instead of the shim's `'en'` default; the previous value is restored
 * afterwards. An input without the attribute leaves the current value alone (pre-set it to define
 * your own default), and a real DOM's document (browser, happy-dom, jsdom) is never touched.
 *
 * `transforms` hangs **page-level** processing onto the render (T-028): `pre` transforms run once
 * on the input before any component rendering (strip a cloaking block, extract config), `post`
 * transforms once on the final output (inline sprite symbols, stamp a page marker) — each
 * `(html, context) => html`, sync or async, in array order, sharing one {@link PageTransformContext}
 * per render. The renderer sets `context.tags` (resolved/unresolved/excluded/failed) before the first
 * `post` transform. Unlike per-component errors, a throwing transform fails the render loudly —
 * broken page-level glue means broken output, and callers have a fallback path for exactly that.
 *
 * `styleLinks` turns on **link mode** (T-032): a shadow component's styles by reference instead
 * of once per instance. Each shadow root then carries `<link id="TAGNAME{index}" rel="stylesheet">`
 * to one sheet per class where it would carry the style text, and the `<head>` gets one `<style>`
 * with an `@import url("…") not all;` line per linked sheet — the condition never matches, so the
 * rules stay out of the document, but every engine loads the sheet before the first paint. The
 * URL is `<path><tag>.<index>.<hash>.css`; something has to answer it: the request-path adapters
 * do, and {@link styleSheetResponse} does for a caller of `renderToString`. An instance whose
 * styles differ from those of its class keeps its inline `<style>`, and so does everything in an
 * input without a `<head>` (a fragment). Light-DOM components are not affected — their styles
 * are in the page once already.
 *
 * Only the elements a render changes are parsed (T-036): the outermost elements a source resolves
 * are found in the text, each is rendered on its own, and its output goes back in its place. The
 * markup around them comes out byte for byte as it went in, and a document without a custom
 * element costs one look at its text. A document whose elements cannot be taken apart like this
 * (one that never ends) is parsed as a whole, as before; the markup around its elements is then
 * what the parser writes back.
 *
 * `cache` turns on the **render cache** (T-037): what a component generates for one input is
 * kept in the process, and the next element with that input — on the same page or in a later
 * request — gets it without a render. The input is the component's class, the attributes of its
 * element, the language of the document, and the children of the element where the render reads
 * them (a component that only slots them is found whatever they are). Stored is the component's
 * own markup; the elements nested in it and in its children are rendered every time, each through
 * the cache itself. Never from the cache: any element while a `properties` provider is set, an
 * element whose component has serialized state under `serializeState`, and a component that opts
 * out with `static cache = false` or `cache: false` on its {@link ComponentConfig} — the way out
 * for a component whose render reads anything else (the time, a value the app sets per request).
 * The cache is one for the process, holds `maximumSize` characters (default 8 000 000) and drops
 * what was used longest ago.
 *
 * @param {string} html - an HTML document or fragment (e.g. a framework's rendered response)
 * @param {{
 *   resolve?: Catalog | ((tag: string) => *) | Array<Catalog | ((tag: string) => *)>,
 *   exclude?: string[] | ((tag: string) => boolean),
 *   onUnresolved?: (tag: string) => void,
 *   onError?: (tag: string, error: Error) => void,
 *   serializeState?: boolean,
 *   transforms?: { pre?: PageTransform | PageTransform[], post?: PageTransform | PageTransform[] },
 *   properties?: PropertyProvider,
 *   context?: *,
 *   styleLinks?: import("./style-links.js").StyleLinks,
 *   cache?: import("./render-cache.js").RenderCache,
 * }} [options]
 *   `resolve` is a {@link Catalog} (a `{ tag: Class }` / `import.meta.glob()` map, eager classes,
 *   lazy loaders and {@link ComponentConfig} objects auto-detected) or a `(tag) => …` resolver
 *   function — or an array of either, composed
 *   later-wins on a tag clash. `exclude` is a list of tags (case-insensitive) or a
 *   `(tag) => boolean` predicate declaring tags client-only: left untouched, never resolved or
 *   imported, no unresolved warning. `onUnresolved` is called once per custom-element tag that no
 *   source could resolve; it defaults to a dev-only warning (pass `() => {}` to silence).
 *   `onError` is called once per tag whose component threw while rendering — or whose resolution
 *   failed (rejected import, throwing resolver, invalid config); it defaults to a
 *   `console.error` (not dev-only), and rethrowing from it fails the whole render.
 *   `serializeState` (default `false`) opts into client state transport. `transforms` is the
 *   page-level pre/post pipeline described above. `properties` is the per-instance
 *   {@link PropertyProvider} described above; `context` is the opaque per-render value handed to
 *   each of its calls. `styleLinks` (default off) is link mode as described above: `true` links
 *   the sheets under `/_element-styles/`, `{ path }` names another URL path. `cache` (default
 *   off) is the render cache as described above: `true` turns it on, `{ maximumSize }` names how
 *   many characters it may hold.
 * @return {Promise<string>} the HTML with custom elements pre-rendered
 */
export async function renderToString(
  html,
  {
    resolve,
    exclude,
    onUnresolved,
    onError,
    serializeState = false,
    transforms,
    properties,
    context,
    styleLinks,
    cache,
  } = {},
) {
  setSerializeStateConfig(serializeState);
  // Validated up front: a transforms/properties config mistake must fail immediately, not mid-render.
  const { pre, post } = normalizeTransforms(transforms);
  const styleLinkOptions = normalizeStyleLinks(styleLinks);
  const cacheOptions = normalizeCache(cache);
  if (cacheOptions) setMaximumCacheSize(cacheOptions.maximumSize);
  if (properties != null && typeof properties !== "function")
    throw new TypeError(
      "[element-js-ssr-renderer] `properties` must be a provider function " +
        "(({ tag, node, context }) => object | Promise<object>)",
    );
  const transformContext = {}; // the shared PageTransformContext, one per render
  const sources =
    resolve == null ? [] : Array.isArray(resolve) ? resolve : [resolve];
  const resolver = composeSources(sources);
  const excluded = toExcludeFilter(exclude);
  const warn = onUnresolved ?? defaultUnresolvedWarning();
  const reportError = onError ?? defaultErrorReport;
  // Resolve failures share the render-error channel (one hook to wire, existing `onError` logging
  // covers them for free); only the *default* report differs, flagging the every-page nature.
  const reportResolveError = onError ?? defaultResolveErrorReport;
  const reportProviderError = onError ?? defaultProviderErrorReport;

  const resolved = {}; // tag -> class; the map handed to each transform pass, growing each time
  const attempted = new Set(); // tags we've already tried, so genuine misses don't loop forever
  // Resolution failures (T-025): a rejected loader / resolver or an invalid ComponentConfig is as
  // per-component as a throwing template() — isolated, the tag left untouched like an unresolved
  // one. Each tag resolves at most once (see `attempted`), so this maps tag -> its one error.
  const resolveErrors = new Map();
  // Property-provider state (T-009), both persisted across passes: results keyed by instance
  // (tag + parsed markup — stable across passes, since every pass re-parses the same input and
  // renders deterministically from cached results), and the first provider error per tag. The
  // provider is called at most once per distinct instance; identical instances share the call.
  const providedProperties = properties ? new Map() : undefined;
  const providerErrors = properties ? new Map() : undefined;
  // What the passes read from the document once (T-036): every pass renders the same input.
  const memo = {};

  // The transform passes adopt the input's `<html lang>` onto the shim document (T-026); restore
  // the pre-render value afterwards so it never leaks into a later render of a different page (an
  // input without a lang attribute keeps whatever the consumer pre-set as their default).
  const documentElement = shimDocumentElement();
  const previousLang = documentElement?.lang;

  try {
    // Page-level `pre` transforms (T-028) run once, on the input — the fixpoint passes below
    // re-render from their result, so injected/stripped markup is what components see.
    html = await applyTransforms(pre, "pre", html, transformContext);

    let passes = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (++passes > MAXIMUM_PASSES)
        throw new Error(
          `[element-js-ssr-renderer] render did not converge after ${MAXIMUM_PASSES} passes — ` +
            `this usually means a component template is non-deterministic (Math.random(), ` +
            `Date.now() in markup) while a property provider is configured, so every pass mints ` +
            `new component instances.`,
        );
      const misses = new Set();
      const excludedTags = new Set();
      // Render errors are re-collected each pass (passes re-render from the original html); only the
      // converged pass's set is reported, so each failing tag surfaces exactly once (T-020).
      const errors = new Map(); // tag -> first error thrown rendering that tag this pass
      // Instances discovered this pass whose provider result is still missing (T-009):
      // instanceKey -> { tag, node }. Fetched in parallel below, then the pass repeats.
      const pendingProperties = new Map();
      const out = runTransform(html, {
        resolved,
        // Excluded tags (T-023) never enter the miss set: they are unresolved-by-choice, so they are
        // neither resolved/imported below nor warned about at convergence.
        onUnresolved: (tag) => {
          if (excluded(tag)) excludedTags.add(tag);
          else misses.add(tag);
        },
        serializeState,
        onError: (tag, error) => {
          if (!errors.has(tag)) errors.set(tag, error);
        },
        providedProperties,
        onPendingProperties: properties
          ? (instanceKey, tag, node) => {
              if (!pendingProperties.has(instanceKey))
                pendingProperties.set(instanceKey, { tag, node });
            }
          : undefined,
        styleLinks: styleLinkOptions,
        memo,
        // With a property provider nothing comes from the cache: what an element renders then
        // depends on what the provider returns for this request.
        cache: Boolean(cacheOptions) && !properties,
      });

      const fresh = [...misses].filter((tag) => !attempted.has(tag));
      if (fresh.length === 0 && pendingProperties.size === 0) {
        // Converged. Anything still missing is genuinely unresolvable — surface it (warn by default).
        // A resolve-failed tag is NOT among them: the consumer knows the tag, its module is just
        // broken — it gets the (louder) resolve-error report below instead of the unresolved warning.
        if (warn)
          for (const tag of misses)
            if (!resolved[tag] && !resolveErrors.has(tag)) warn(tag);
        for (const [tag, error] of resolveErrors)
          reportResolveError(tag, error);
        for (const [tag, error] of providerErrors ?? [])
          reportProviderError(tag, error);
        for (const [tag, error] of errors) reportError(tag, error);

        // What the render did, for the `post` transforms (renderer-owned context key, T-028) — e.g.
        // stamp a page marker only if something rendered, emit preloads for resolved tags.
        transformContext.tags = {
          resolved: Object.keys(resolved),
          unresolved: [...misses].filter((tag) => !resolveErrors.has(tag)),
          excluded: [...excludedTags],
          failed: [
            ...new Set([
              ...resolveErrors.keys(),
              ...(providerErrors?.keys() ?? []),
              ...errors.keys(),
            ]),
          ],
        };
        return await applyTransforms(post, "post", out, transformContext);
      }

      for (const tag of fresh) attempted.add(tag);
      await Promise.all([
        ...fresh.map(async (tag) => {
          // Isolate resolution failures (T-025): without the catch, one rejected import would fail
          // the whole page render. The tag stays out of `resolved` (and in `attempted`), so the
          // fixpoint neither retries nor loops on it.
          try {
            const entry = await toResolvedEntry(await resolver(tag), tag);
            if (entry) resolved[tag] = entry;
          } catch (error) {
            resolveErrors.set(tag, error);
          }
        }),
        // Provider calls for the instances this pass discovered (T-009) — in parallel with the
        // resolution above and with one another, so per-instance CMS/API fetches never serialize.
        // A failure is isolated like a throwing template(): the instance is marked failed (never
        // retried, its element left untouched) and the first error per tag is kept for reporting.
        ...[...pendingProperties].map(async ([instanceKey, { tag, node }]) => {
          try {
            const value = await properties({ tag, node, context });
            if (
              value != null &&
              (typeof value !== "object" || Array.isArray(value))
            )
              throw new TypeError(
                `[element-js-ssr-renderer] the property provider returned ` +
                  `${Array.isArray(value) ? "an array" : typeof value} for <${tag}> — it must ` +
                  `return an object of properties (or null/undefined for none)`,
              );
            providedProperties.set(instanceKey, value ?? {});
          } catch (error) {
            providedProperties.set(instanceKey, PROVIDER_FAILED);
            if (!providerErrors.has(tag)) providerErrors.set(tag, error);
          }
        }),
      ]);
    }
  } finally {
    // Runs whether the render returned or threw (a rethrowing onError): the shim must not keep
    // this page's language either way.
    if (documentElement) documentElement.lang = previousLang;
  }
}

/**
 * The default report when a sheet cannot be built for a request (T-032). Not dev-only, for the
 * reason the other failure reports are not: the request goes unanswered, and a log line is the
 * only trace of why.
 * @param {string} tag
 * @param {Error} error
 */
function defaultStyleSheetErrorReport(tag, error) {
  console.error(
    `[element-js-ssr-renderer] the style sheet of <${tag}> could not be built — the request ` +
      `for it is left unanswered, so the element stays without these styles.`,
    error,
  );
}

/**
 * Answer the request for a sheet that link mode put into a page (T-032): the other half of the
 * `styleLinks` option, for whoever serves the pages. Hand it the request's URL (or just its
 * pathname) and the options the pages are rendered with; it returns the `Response` for a sheet
 * URL and `undefined` for everything else, so it sits in front of whatever else answers requests:
 *
 * ```js
 * const options = { resolve: catalog, styleLinks: true };
 *
 * export default {
 *   async fetch(request) {
 *     const sheet = await styleSheetResponse(request.url, options);
 *     if (sheet) return sheet;
 *     return new Response(await renderToString(await page(request), options), {
 *       headers: { "content-type": "text/html; charset=utf-8" },
 *     });
 *   },
 * };
 * ```
 *
 * It keeps no state between a render and the request for its sheets: the URL names the tag and
 * the style's index, the tag is resolved through `resolve` like during a render, and the sheet is
 * built from the class. So the request can land on a process or isolate that never rendered the
 * page. The hash in the URL decides how the response may be cached — a year, immutable, when it
 * is the hash of the text that is served; `no-cache` when it is not (a page rendered by another
 * deployment), where the current text is still served instead of a 404.
 *
 * `undefined` is also the answer for a sheet URL nothing can be served for: a tag no source
 * resolves or that `exclude` names, an index the class has no style at, or a sheet that fails to
 * build (reported through `onError`, by default a `console.error`). The adapters for request-time
 * frameworks (`./node`, `./astro`, `./sveltekit`, `./nuxt`) call this for you.
 *
 * @param {string | URL} url - the request's URL, or its pathname
 * @param {{
 *   resolve?: Catalog | ((tag: string) => *) | Array<Catalog | ((tag: string) => *)>,
 *   exclude?: string[] | ((tag: string) => boolean),
 *   onError?: (tag: string, error: Error) => void,
 *   styleLinks?: import("./style-links.js").StyleLinks,
 *   [option: string]: unknown,
 * }} [options] - the options the pages are rendered with; everything but these four is ignored,
 *   so the same object can go to `renderToString` and here
 * @return {Promise<Response | undefined>}
 */
export async function styleSheetResponse(
  url,
  { resolve, exclude, onError, styleLinks } = {},
) {
  const styleLinkOptions = normalizeStyleLinks(styleLinks);
  if (!styleLinkOptions) return undefined;
  let pathname;
  try {
    pathname = new URL(String(url), "http://localhost").pathname;
  } catch {
    return undefined;
  }
  const request = parseStyleLinkPath(pathname, styleLinkOptions.path);
  if (!request) return undefined;
  const { tag, injected, index, hash } = request;
  // An excluded tag is never resolved or imported on the server (T-023) — not for a sheet either.
  if (toExcludeFilter(exclude)(tag)) return undefined;

  const sources =
    resolve == null ? [] : Array.isArray(resolve) ? resolve : [resolve];
  let sheet;
  try {
    const entry = await toResolvedEntry(
      await composeSources(sources)(tag),
      tag,
    );
    if (!entry) return undefined;
    sheet = (
      injected
        ? injectedStyleSheets(entry)
        : classStyleSheets(entry.Constructor)
    )[index];
  } catch (error) {
    (onError ?? defaultStyleSheetErrorReport)(tag, error);
    return undefined;
  }
  if (!sheet) return undefined;

  return new Response(sheet.css, {
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control":
        sheet.hash === hash ? IMMUTABLE_CACHE_CONTROL : MISMATCH_CACHE_CONTROL,
    },
  });
}

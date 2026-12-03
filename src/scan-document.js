/**
 * One pass over a document that finds what a render has to read — the custom-element tags, the
 * global style sources, the `<html lang>`, and where the `<head>` and the `<body>` end — without
 * building a tree of it (T-036, GH issue #16). A render then parses only the elements it changes
 * and puts their output back into the text around them.
 *
 * The scan has to agree with node-html-parser about what is a tag and what is text, because the
 * elements it finds are handed to that parser afterwards. So it reads the document with the
 * parser's own token pattern and skips what the parser skips: comments, and the content of
 * `<script>`, `<noscript>`, `<style>` and `<pre>`, which the parser keeps as text. It does not
 * repeat the parser's element stack. Where an element ends is found by counting the start and end
 * tags of its own name, and the render checks every range against the parser before it relies on
 * it (see `parseRegion` in `render-to-string.js`).
 */

/**
 * The token pattern of node-html-parser 7.1 (`kMarkupPattern` in its `nodes/html.js`), copied
 * character for character: a comment, or a start or end tag with its name, attributes and closing
 * slash. A test holds it against the installed parser, so an update that changes the pattern there
 * fails here first.
 */
// prettier-ignore
export const MARKUP_PATTERN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][-.:0-9_a-zA-Z@\xB7\xC0-\xD6\xD8-\xF6\u00F8-\u03A1\u03A3-\u03D9\u03DB-\u03EF\u03F7-\u03FF\u0400-\u04FF\u0500-\u052F\u1D00-\u1D2B\u1D6B-\u1D77\u1D79-\u1D9A\u1E00-\u1E9B\u1F00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2126\u212A-\u212B\u2132\u214E\u2160-\u2188\u2C60-\u2C7F\uA722-\uA787\uA78B-\uA78E\uA790-\uA7AD\uA7B0-\uA7B7\uA7F7-\uA7FF\uAB30-\uAB5A\uAB5C-\uAB5F\uAB64-\uAB65\uFB00-\uFB06\uFB13-\uFB17\uFF21-\uFF3A\uFF41-\uFF5A\x37F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]*)((?:\s+[^>]*?(?:(?:'[^']*')|(?:"[^"]*"))?)*)\s*(\/?)>/gu;

/** What a tag name means to the scan. Most tags of a document mean nothing to it. */
const PLAIN = 0;
const TEXT = 1;
const STYLE = 2;
const LINK = 3;
const TEMPLATE = 4;
const HTML = 5;
const HEAD = 6;
const BODY = 7;
const CUSTOM = 8;

/** The kind of a lower-case tag name, where it is not {@link PLAIN} or {@link CUSTOM}. */
const KINDS = new Map([
  // The elements whose content node-html-parser keeps as text instead of reading it for tags.
  ["script", TEXT],
  ["noscript", TEXT],
  ["pre", TEXT],
  ["style", STYLE],
  ["link", LINK],
  ["template", TEMPLATE],
  ["html", HTML],
  ["head", HEAD],
  ["body", BODY],
]);

/** A start tag with a hyphen in its name. Without one, a document has no custom element. */
const HYPHENATED_TAG = /<[a-zA-Z][^\s<>/]*-/;

/**
 * Whether a document can have a custom element at all: one test of the text, far cheaper than the
 * scan. It may say yes for a hyphen the scan then finds in a comment or a script, but it never
 * says no for a document that has such a tag.
 * @param {string} html
 * @return {boolean}
 */
export function mayHaveCustomElements(html) {
  return HYPHENATED_TAG.test(html);
}

/**
 * A start or end tag with a hyphen in its name, outside of the text the parser does not read.
 * `name` is the name as written (the parser matches an end tag to a start tag by exactly that),
 * `tag` the name in lower case (what the catalog is asked for). `close` is true for an end tag,
 * `selfClosing` for a start tag that ends in `/>`.
 * @typedef {{ start: number, end: number, name: string, tag: string, close: boolean, selfClosing: boolean }} ScannedTag
 */

/**
 * A `<style>` or `<link>` outside of any `<template>`: a candidate for a global style source.
 * `contentStart` and `contentEnd` are only there for a `<style>` (the range of its text).
 * @typedef {{ start: number, end: number, contentStart?: number, contentEnd?: number }} ScannedStyleSource
 */

/**
 * The first `<head>` or `<body>` of a document: where its start tag starts, and where its end tag
 * starts (`-1` when it has none, or when it closes itself).
 * @typedef {{ start: number, end: number }} ScannedContainer
 */

/**
 * What {@link scanDocument} found. Nothing in it depends on which tags the catalog resolves, so
 * one scan serves every pass of a render.
 * @typedef {Object} DocumentScan
 * @property {ScannedTag[]} tags - every custom-element tag, in document order
 * @property {ScannedStyleSource[]} styleSources - every `<style>` and `<link>` outside of a
 *   `<template>`, in document order
 * @property {string | undefined} htmlTag - the text of the first `<html>` start tag
 * @property {ScannedContainer | undefined} head
 * @property {ScannedContainer | undefined} body
 */

/**
 * Read a document once and return what a render needs from it.
 * @param {string} html
 * @return {DocumentScan}
 */
export function scanDocument(html) {
  /** @type {ScannedTag[]} */
  const tags = [];
  /** @type {ScannedStyleSource[]} */
  const styleSources = [];
  // The kind of every tag name of this document, as written. A document has a few dozen names
  // and thousands of tags, and nearly all of them are plain.
  const kinds = new Map();
  let htmlTag;
  // The first `<head>` and `<body>`: `depth` counts the start and end tags of the name as it is
  // written, to find the end tag that belongs to the first start tag.
  let head;
  let body;
  let templateDepth = 0;

  MARKUP_PATTERN.lastIndex = 0;
  let match;
  while ((match = MARKUP_PATTERN.exec(html))) {
    const name = match[2];
    if (name === undefined) continue; // a comment
    let kind = kinds.get(name);
    if (kind === undefined) {
      kind =
        KINDS.get(name.toLowerCase()) ?? (name.includes("-") ? CUSTOM : PLAIN);
      kinds.set(name, kind);
    }
    if (kind === PLAIN) continue;

    const tokenEnd = MARKUP_PATTERN.lastIndex;
    const tokenStart = tokenEnd - match[0].length;
    const close = match[1] === "/";
    const selfClosing = match[4] === "/";

    if (kind === CUSTOM) {
      tags.push({
        start: tokenStart,
        end: tokenEnd,
        name,
        tag: name.toLowerCase(),
        close,
        selfClosing,
      });
      continue;
    }

    if (close) {
      if (kind === TEMPLATE) {
        if (templateDepth > 0) templateDepth--;
      } else if (kind === HEAD || kind === BODY) {
        const container = kind === HEAD ? head : body;
        if (container?.depth > 0 && name === container.name)
          if (--container.depth === 0) container.end = tokenStart;
      }
      continue;
    }

    if (kind === TEXT || kind === STYLE) {
      // The parser does not read on behind this tag: it looks for the end tag, written exactly
      // like the start tag, and takes everything up to it as text. Without one, the rest of the
      // document is that text.
      const closeMarkup = `</${name}>`;
      const closeIndex = html.indexOf(closeMarkup, tokenEnd);
      const contentEnd = closeIndex === -1 ? html.length : closeIndex;
      const end =
        closeIndex === -1 ? html.length : closeIndex + closeMarkup.length;
      if (kind === STYLE && templateDepth === 0)
        styleSources.push({
          start: tokenStart,
          end,
          contentStart: tokenEnd,
          contentEnd,
        });
      if (closeIndex === -1) break;
      MARKUP_PATTERN.lastIndex = end;
    } else if (kind === LINK) {
      if (templateDepth === 0)
        styleSources.push({ start: tokenStart, end: tokenEnd });
    } else if (kind === TEMPLATE) {
      if (!selfClosing) templateDepth++;
    } else if (kind === HTML) {
      htmlTag ??= match[0];
    } else {
      const container = kind === HEAD ? head : body;
      if (container) {
        if (container.depth > 0 && name === container.name && !selfClosing)
          container.depth++;
      } else {
        const found = {
          name,
          depth: selfClosing ? 0 : 1,
          start: tokenStart,
          end: -1,
        };
        if (kind === HEAD) head = found;
        else body = found;
      }
    }
  }

  return {
    tags,
    styleSources,
    htmlTag,
    head: head && { start: head.start, end: head.end },
    body: body && { start: body.start, end: body.end },
  };
}

/**
 * A range of the document that is one element the catalog resolves, with everything inside it.
 * @typedef {{ start: number, end: number, name: string }} ScannedRegion
 */

/**
 * Find the outermost elements the catalog resolves among the tags of a scan. Where an element
 * ends is found by counting the start and end tags of its name; the render checks every region
 * against the parser before it relies on it.
 *
 * Returns the steps of a pass in document order: a region, or the lower-case name of a
 * custom-element tag outside of every region that the catalog does not resolve (each name once,
 * where it first appears). That is the order a walk over the parsed document would come across
 * them in. Returns `undefined` when a region never ends: what the parser makes of such an element
 * depends on the whole document.
 * @param {DocumentScan} scan
 * @param {(tag: string) => boolean} isRegion - whether the catalog resolves a lower-case tag name
 * @return {{ steps: (string | ScannedRegion)[], regions: ScannedRegion[] } | undefined}
 */
export function findRegions(scan, isRegion) {
  /** @type {(string | ScannedRegion)[]} */
  const steps = [];
  /** @type {ScannedRegion[]} */
  const regions = [];
  const reported = new Set();
  let name;
  let start = 0;
  let depth = 0;

  for (const tag of scan.tags) {
    if (depth > 0) {
      if (tag.name !== name) continue;
      if (!tag.close) {
        if (!tag.selfClosing) depth++;
      } else if (--depth === 0) {
        const region = { start, end: tag.end, name };
        steps.push(region);
        regions.push(region);
      }
    } else if (tag.close) {
      // An end tag without a start tag: text, to the parser too.
    } else if (isRegion(tag.tag)) {
      if (tag.selfClosing) {
        const region = { start: tag.start, end: tag.end, name: tag.name };
        steps.push(region);
        regions.push(region);
      } else {
        ({ name, start } = tag);
        depth = 1;
      }
    } else if (!reported.has(tag.tag)) {
      reported.add(tag.tag);
      steps.push(tag.tag);
    }
  }

  return depth > 0 ? undefined : { steps, regions };
}

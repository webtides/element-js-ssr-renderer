import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, it, expect } from "vitest";
import { parse, NodeType } from "node-html-parser";
import {
  MARKUP_PATTERN,
  findRegions,
  mayHaveCustomElements,
  scanDocument,
} from "../src/scan-document.js";

// The scan reads a document without building a tree of it (T-036, GH issue #16). It has to agree
// with node-html-parser about what is a tag, because the elements it finds go to that parser.

/** The custom-element start tags of a document, as the parser's tree has them, in document order. */
function customElementsOfTree(html) {
  const names = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== NodeType.ELEMENT_NODE) continue;
      if (child.rawTagName.includes("-")) names.push(child.rawTagName);
      walk(child);
    }
  };
  walk(parse(html, { comment: true }));
  return names;
}

/** The custom-element start tags of a document, as the scan has them. */
const customElementsOfScan = (html) =>
  scanDocument(html)
    .tags.filter((tag) => !tag.close)
    .map((tag) => tag.name);

describe("the token pattern", () => {
  it("is the one of the installed node-html-parser", () => {
    // A copy, because the parser does not export it. When this fails after an update of the
    // parser: copy the new pattern into src/scan-document.js and read `base_parse` in the parser's
    // nodes/html.js again for what the scan repeats of it (comments, the text elements).
    const require = createRequire(import.meta.url);
    const source = readFileSync(
      join(dirname(require.resolve("node-html-parser")), "nodes", "html.js"),
      "utf8",
    );
    const [, pattern, flags] = source.match(
      /const kMarkupPattern = \/(.*)\/([a-z]*);/,
    );
    expect(MARKUP_PATTERN.source).toBe(new RegExp(pattern, flags).source);
    expect(MARKUP_PATTERN.flags).toBe(flags);
  });
});

describe("mayHaveCustomElements", () => {
  it("says no for a document without a hyphen in a tag name", () => {
    expect(
      mayHaveCustomElements(
        '<html lang="en-GB"><body data-page="start-page"><p class="a-b">a - b</p></body></html>',
      ),
    ).toBe(false);
  });

  it("says yes for a document with a custom-element tag", () => {
    expect(mayHaveCustomElements("<p><x-a></x-a></p>")).toBe(true);
    expect(mayHaveCustomElements("<X-A/>")).toBe(true);
  });
});

describe("scanDocument", () => {
  it("finds every custom-element tag with its place in the text", () => {
    const html = '<p><x-a one="1">text<X-B/></x-a ></p>';
    const { tags } = scanDocument(html);
    expect(tags.map((tag) => html.slice(tag.start, tag.end))).toEqual([
      '<x-a one="1">',
      "<X-B/>",
      "</x-a >",
    ]);
    expect(
      tags.map(({ name, tag, close, selfClosing }) => [
        name,
        tag,
        close,
        selfClosing,
      ]),
    ).toEqual([
      ["x-a", "x-a", false, false],
      ["X-B", "x-b", false, true],
      ["x-a", "x-a", true, false],
    ]);
  });

  it("reads what the parser reads as tags, and nothing else", () => {
    const documents = [
      "<x-a><x-b></x-b></x-a>",
      "<!-- <x-a></x-a> --><x-b></x-b>",
      "<script>const markup = '<x-a></x-a>';</script><x-b></x-b>",
      "<style>x-a > x-b { color: red }</style><x-b></x-b>",
      "<pre><x-a></x-a></pre><x-b></x-b>",
      "<noscript><x-a></x-a></noscript><x-b></x-b>",
      "<div title=\"<x-a></x-a>\" data-x='<x-c>'><x-b></x-b></div>",
      "<textarea><x-a></x-a></textarea>",
      "<template><x-a></x-a></template>",
      "<p>1 < 2 and <x-a>3 > 2</x-a></p>",
      "<x-a\n  one\n  two='2'\n><x-b/></x-a>",
      "<!doctype html><html><body><x-a></x-a></body></html>",
      "<SCRIPT>'<x-a>'</SCRIPT><x-b></x-b>",
      "<script>'<x-a>'</SCRIPT><x-b></x-b>",
      "<!-- never closed <x-a></x-a>",
      "<ul><li><x-a></x-a><li><x-b></x-b></ul>",
    ];
    for (const html of documents)
      expect(customElementsOfScan(html), html).toEqual(
        customElementsOfTree(html),
      );
  });

  it("collects the style sources outside of a template", () => {
    const html =
      '<head><link rel="stylesheet" href="a.css"><style id="one">.a{}</style></head>' +
      "<x-a><style>.b{}</style><template><style>.c{}</style><link href='c.css'></template></x-a>" +
      "<link rel='icon' href='i.png'>";
    const { styleSources } = scanDocument(html);
    expect(
      styleSources.map((source) => html.slice(source.start, source.end)),
    ).toEqual([
      '<link rel="stylesheet" href="a.css">',
      '<style id="one">.a{}</style>',
      "<style>.b{}</style>",
      "<link rel='icon' href='i.png'>",
    ]);
    const [, style] = styleSources;
    expect(html.slice(style.contentStart, style.contentEnd)).toBe(".a{}");
  });

  it("finds the html tag and where the head and the body end", () => {
    const html =
      '<!doctype html><html lang="de"><head><title>t</title></head><body class="b"><main></main></body></html>';
    const { htmlTag, head, body } = scanDocument(html);
    expect(htmlTag).toBe('<html lang="de">');
    expect(html.slice(head.start, head.end)).toBe("<head><title>t</title>");
    expect(html.slice(body.start, body.end)).toBe(
      '<body class="b"><main></main>',
    );
  });

  it("has no end for a head or body without its end tag", () => {
    const { head, body } = scanDocument("<head><title>t</title><body><p>p");
    expect(head.end).toBe(-1);
    expect(body.end).toBe(-1);
    expect(scanDocument("<p></p>").head).toBeUndefined();
    expect(scanDocument("<p></p>").body).toBeUndefined();
  });

  it("stops reading at a script that never ends, like the parser", () => {
    const html = "<x-a></x-a><script>let a = 1; <x-b></x-b>";
    expect(customElementsOfScan(html)).toEqual(["x-a"]);
    expect(customElementsOfTree(html)).toEqual(["x-a"]);
  });
});

describe("findRegions", () => {
  const regionsOf = (html, resolved) => {
    const found = findRegions(scanDocument(html), (tag) =>
      resolved.includes(tag),
    );
    return (
      found && {
        regions: found.regions.map(({ start, end }) => html.slice(start, end)),
        steps: found.steps.map((step) =>
          typeof step === "string" ? step : html.slice(step.start, step.end),
        ),
      }
    );
  };

  it("finds the outermost elements the catalog resolves", () => {
    const html = "<p><x-a><x-b></x-b><x-a>in</x-a></x-a></p><x-b>two</x-b>";
    expect(regionsOf(html, ["x-a", "x-b"]).regions).toEqual([
      "<x-a><x-b></x-b><x-a>in</x-a></x-a>",
      "<x-b>two</x-b>",
    ]);
  });

  it("reads into an element the catalog does not resolve", () => {
    const html = "<x-unknown><x-a>in</x-a></x-unknown>";
    expect(regionsOf(html, ["x-a"])).toEqual({
      regions: ["<x-a>in</x-a>"],
      steps: ["x-unknown", "<x-a>in</x-a>"],
    });
  });

  it("names every other custom element once, where it first appears, outside of the regions", () => {
    const html =
      "<x-one></x-one><x-a><x-inside></x-inside></x-a><X-One></X-One><x-two/>";
    expect(regionsOf(html, ["x-a"]).steps).toEqual([
      "x-one",
      "<x-a><x-inside></x-inside></x-a>",
      "x-two",
    ]);
  });

  it("takes a tag that closes itself as a whole element", () => {
    const html = "<x-a/><x-a one='1' /><p></p>";
    expect(regionsOf(html, ["x-a"]).regions).toEqual([
      "<x-a/>",
      "<x-a one='1' />",
    ]);
  });

  it("matches an end tag to a start tag by the name as written, like the parser", () => {
    // To the parser `</X-A>` does not close `<x-a>`: the element never ends.
    expect(regionsOf("<x-a></X-A>", ["x-a"])).toBeUndefined();
    expect(regionsOf("<X-A></X-A>", ["x-a"]).regions).toEqual(["<X-A></X-A>"]);
  });

  it("gives up on an element that never ends", () => {
    expect(regionsOf("<p><x-a>open</p>", ["x-a"])).toBeUndefined();
    expect(regionsOf("<x-a><x-a></x-a>", ["x-a"])).toBeUndefined();
  });

  it("has nothing to give up on while no tag is resolved", () => {
    expect(regionsOf("<p><x-a>open</p>", [])).toEqual({
      regions: [],
      steps: ["x-a"],
    });
  });
});

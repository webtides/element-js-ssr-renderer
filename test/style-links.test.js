import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { renderToString, styleSheetResponse } from "../src/index.js";
import { hashStyleText } from "../src/style-links.js";

import Button from "@webtides/element-library/button";
import InputField from "@webtides/element-library/input-field";
import { TemplateElement, html } from "@webtides/element-js";

// Link mode (T-032, issue #15): a shadow component's styles by reference instead of once per
// instance.

class ShadowCard extends TemplateElement {
  constructor() {
    super({ shadowRender: true, styles: [".card { color: red; }"] });
  }
  template() {
    return html`<div class="card"><slot></slot></div>`;
  }
}

/** Two styles; the second differs for every instance — styles an instance brings itself. */
class OwnAccent extends TemplateElement {
  static instances = 0;
  constructor() {
    super({ shadowRender: true });
  }
  styles() {
    return [".shared { margin: 0; }", `.accent-${OwnAccent.instances++} {}`];
  }
  template() {
    return html`<span class="shared">accent</span>`;
  }
}

/** A shadow component whose template holds another custom element. */
class CardList extends TemplateElement {
  constructor() {
    super({ shadowRender: true, styles: [".list { display: grid; }"] });
  }
  template() {
    return html`<div class="list"><x-card>nested</x-card></div>`;
  }
}

const catalog = {
  "el-button": Button,
  "el-input-field": InputField,
  "x-card": ShadowCard,
  "x-own-accent": OwnAccent,
  "x-card-list": CardList,
};

/** Wrap body markup into a document — link mode needs a `<head>`. */
const page = (body, head = '<meta charset="utf-8"><title>t</title>') =>
  `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;

const render = (markup, options = {}) =>
  renderToString(markup, { resolve: catalog, styleLinks: true, ...options });

/** The `<style>` in the `<head>` that imports the linked sheets, or `undefined`. */
const loaderOf = (out) =>
  out.match(/<style data-ejs-style-links>([^<]*)<\/style>/)?.[1];

/** The `href` of the first `<link>` with the given id. */
const hrefOf = (out, id) =>
  out.match(
    new RegExp(`<link id="${id}" rel="stylesheet" href="([^"]+)">`),
  )?.[1];

describe("link mode (styleLinks)", () => {
  it("links a shadow component's styles instead of inlining them", async () => {
    const out = await render(page("<x-card>hi</x-card>"));
    const hash = hashStyleText(".card { color: red; }");
    const url = `/_element-styles/x-card.0.${hash}.css`;

    // same id as the inline `<style>` would carry — element-js knows a class's sheet by it
    expect(out).toContain(
      `<template shadowrootmode="open"><link id="X-CARD0" rel="stylesheet" href="${url}">`,
    );
    expect(out).not.toContain("<style id=");
    expect(out).not.toContain(".card { color: red; }");
  });

  it("adds one import line per sheet to the head, with a condition that never matches", async () => {
    const out = await render(page("<x-card>hi</x-card>"));
    const url = hrefOf(out, "X-CARD0");

    expect(loaderOf(out)).toBe(`@import url("${url}") not all;`);
    // at the end of the head: after the charset declaration, before the body
    expect(out).toContain(
      `<title>t</title><style data-ejs-style-links>@import url("${url}") not all;</style></head>`,
    );
  });

  it("carries the style text of a class zero times, however many instances the page has", async () => {
    const body = "<el-button>Save</el-button>".repeat(50);
    const linked = await render(page(body));
    const inline = await render(page(body), { styleLinks: false });

    expect(linked.match(/<link id="EL-BUTTON0"/g)).toHaveLength(50);
    expect(loaderOf(linked).match(/@import/g)).toHaveLength(1);
    expect(linked).not.toContain('<style id="EL-BUTTON0">');
    expect(inline.match(/<style id="EL-BUTTON0">/g)).toHaveLength(50);
    // the inline page pays the style text per instance, the linked one a reference
    expect(linked.length).toBeLessThan(inline.length / 5);
  });

  it("puts the imports of all linked sheets into a single style element", async () => {
    const out = await render(
      page("<x-card>a</x-card><el-button>b</el-button><x-card>c</x-card>"),
    );

    expect(out.match(/data-ejs-style-links/g)).toHaveLength(1);
    expect(loaderOf(out)).toBe(
      `@import url("${hrefOf(out, "X-CARD0")}") not all;` +
        `@import url("${hrefOf(out, "EL-BUTTON0")}") not all;`,
    );
  });

  it("links components that only appear in a generated template", async () => {
    const out = await render(page("<x-card-list></x-card-list>"));

    expect(hrefOf(out, "X-CARD-LIST0")).toBeTruthy();
    expect(hrefOf(out, "X-CARD0")).toBeTruthy();
    expect(loaderOf(out).match(/@import/g)).toHaveLength(2);
  });

  it("keeps an instance's own styles inline when they differ from those of its class", async () => {
    const out = await render(
      page("<x-own-accent></x-own-accent><x-own-accent></x-own-accent>"),
    );

    // index 0 is the same for every instance: linked
    expect(out.match(/<link id="X-OWN-ACCENT0"/g)).toHaveLength(2);
    // index 1 differs per instance: each keeps its own text
    expect(out).not.toContain('<link id="X-OWN-ACCENT1"');
    const own = out.match(
      /<style id="X-OWN-ACCENT1">\.accent-\d+ \{\}<\/style>/g,
    );
    expect(own).toHaveLength(2);
    expect(own[0]).not.toBe(own[1]);
    expect(loaderOf(out).match(/@import/g)).toHaveLength(1);
  });

  it("keeps styles inline for input without a head (a fragment)", async () => {
    const out = await render("<x-card>hi</x-card>");

    expect(out).toContain('<style id="X-CARD0">.card { color: red; }</style>');
    expect(out).not.toContain("<link");
    expect(out).not.toContain("data-ejs-style-links");
  });

  it("leaves light-DOM components alone and adds no import line for them", async () => {
    const out = await render(
      page('<el-input-field name="email" label="Email"></el-input-field>'),
    );

    expect(out).toContain('<style id="EL-INPUT-FIELD0">');
    expect(out).not.toContain("<link");
    expect(out).not.toContain("data-ejs-style-links");
  });

  it("links injected ComponentConfig styles too, between adopted globals and the class's own", async () => {
    const out = await renderToString(
      page("<x-card>hi</x-card>", "<style>.global {}</style>"),
      {
        resolve: {
          "x-card": { component: ShadowCard, styles: ".util { margin: 0; }" },
        },
        styleLinks: true,
      },
    );
    const injected = hrefOf(out, "X-CARD-SSR0");
    const own = hrefOf(out, "X-CARD0");

    expect(injected).toBe(
      `/_element-styles/x-card.ssr0.${hashStyleText(".util { margin: 0; }")}.css`,
    );
    expect(out).toContain(
      '<template shadowrootmode="open"><style>.global {}</style>' +
        `<link id="X-CARD-SSR0" rel="stylesheet" href="${injected}">` +
        `<link id="X-CARD0" rel="stylesheet" href="${own}">`,
    );
    expect(loaderOf(out)).toBe(
      `@import url("${injected}") not all;@import url("${own}") not all;`,
    );
  });

  it("links below a custom path and adds a missing trailing slash", async () => {
    const out = await render(page("<x-card>hi</x-card>"), {
      styleLinks: { path: "/assets/element-styles" },
    });

    expect(hrefOf(out, "X-CARD0")).toMatch(
      /^\/assets\/element-styles\/x-card\.0\.[a-z0-9]+\.css$/,
    );
  });

  it("is deterministic — identical input yields identical output", async () => {
    const markup = page("<x-card>a</x-card><el-button>b</el-button>");
    expect(await render(markup)).toBe(await render(markup));
  });

  it("does not copy the import lines of an earlier render into shadow roots", async () => {
    const markup = page("<x-card>a</x-card><el-button>b</el-button>");
    const first = await renderToString(markup, {
      resolve: { "x-card": ShadowCard },
      onUnresolved: () => {},
      styleLinks: true,
    });
    // a second render over the rendered page, now resolving the button as well
    const second = await renderToString(first, {
      resolve: { "el-button": Button },
      onUnresolved: () => {},
      styleLinks: true,
    });

    // still one loader, now with both sheets — and no import line inside any shadow root
    expect(second.match(/data-ejs-style-links/g)).toHaveLength(1);
    expect(second.match(/@import/g)).toHaveLength(2);
    expect(loaderOf(second)).toBe(
      `@import url("${hrefOf(second, "X-CARD0")}") not all;` +
        `@import url("${hrefOf(second, "EL-BUTTON0")}") not all;`,
    );
  });

  it("stays off for false, null and undefined", async () => {
    for (const styleLinks of [false, null, undefined]) {
      const out = await render(page("<x-card>hi</x-card>"), { styleLinks });
      expect(out).toContain('<style id="X-CARD0">');
      expect(out).not.toContain("<link");
    }
  });

  it("rejects a malformed option up front instead of rendering pages without styles", async () => {
    const attempt = (styleLinks) =>
      render(page("<x-card></x-card>"), { styleLinks });

    await expect(attempt("yes")).rejects.toThrow(/`styleLinks` must be/);
    await expect(attempt({ paht: "/styles/" })).rejects.toThrow(
      /unknown `styleLinks` key\(s\): paht/,
    );
    await expect(attempt({ path: "styles/" })).rejects.toThrow(
      /`styleLinks.path` must be a URL path/,
    );
    await expect(attempt({ path: '/styles/"><script>' })).rejects.toThrow(
      /`styleLinks.path` must be a URL path/,
    );
  });
});

describe("styleSheetResponse", () => {
  const options = { resolve: catalog, styleLinks: true };

  it("answers the URL a render linked with the class's style text, cacheable for good", async () => {
    const out = await render(page("<el-button>Save</el-button>"));
    const response = await styleSheetResponse(
      hrefOf(out, "EL-BUTTON0"),
      options,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(await response.text()).toBe(new Button()._styles[0]);
  });

  it("needs nothing from the render — a fresh module instance answers the same URL", async () => {
    const out = await render(page("<x-card>hi</x-card>"));
    const url = hrefOf(out, "X-CARD0");

    // another process or isolate: same code, same catalog, none of this one's module state
    vi.resetModules();
    const elsewhere = await import("../src/index.js");
    const response = await elsewhere.styleSheetResponse(url, options);

    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(await response.text()).toBe(".card { color: red; }");
  });

  it("serves the current text without long caching when the hash is not its own", async () => {
    const response = await styleSheetResponse(
      "/_element-styles/x-card.0.0ldhash.css",
      options,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(await response.text()).toBe(".card { color: red; }");
  });

  it("answers the URL of an injected ComponentConfig style", async () => {
    const configured = {
      resolve: {
        "x-card": { component: ShadowCard, styles: ".util { margin: 0; }" },
      },
      styleLinks: true,
    };
    const out = await renderToString(page("<x-card>hi</x-card>"), configured);
    const response = await styleSheetResponse(
      hrefOf(out, "X-CARD-SSR0"),
      configured,
    );

    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(await response.text()).toBe(".util { margin: 0; }");
  });

  it("resolves a lazy catalog entry on demand", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: ShadowCard }));
    const response = await styleSheetResponse(
      `/_element-styles/x-card.0.${hashStyleText(".card { color: red; }")}.css`,
      { resolve: { "x-card": importer }, styleLinks: true },
    );

    expect(importer).toHaveBeenCalledTimes(1);
    expect(await response.text()).toBe(".card { color: red; }");
  });

  it("takes a pathname, a full URL string or a URL object", async () => {
    const pathname = `/_element-styles/x-card.0.${hashStyleText(".card { color: red; }")}.css`;
    for (const url of [
      pathname,
      `${pathname}?v=1`,
      `https://example.com${pathname}`,
      new URL(`https://example.com${pathname}`),
    ]) {
      const response = await styleSheetResponse(url, options);
      expect(await response.text(), String(url)).toBe(".card { color: red; }");
    }
  });

  it("answers below a custom path only", async () => {
    const custom = {
      resolve: catalog,
      styleLinks: { path: "/assets/styles/" },
    };

    expect(
      await styleSheetResponse("/_element-styles/x-card.0.abc.css", custom),
    ).toBeUndefined();
    const response = await styleSheetResponse(
      "/assets/styles/x-card.0.abc.css",
      custom,
    );
    expect(await response.text()).toBe(".card { color: red; }");
  });

  it("returns undefined for everything that is not a sheet it can serve", async () => {
    const urls = [
      "/", // another page
      "/_element-styles/", // the bare path
      "/_element-styles/x-card.css", // no index, no hash
      "/_element-styles/x-card.0.ABC.css", // a hash is lower-case
      "/_element-styles/x-card.9.abc.css", // the class has no style at that index
      "/_element-styles/x-card.ssr0.abc.css", // no injected styles configured
      "/_element-styles/x-unknown.0.abc.css", // no source resolves the tag
      "/_element-styles/card.0.abc.css", // not a custom element's name
      "/_element-styles/nested/x-card.0.abc.css", // not directly below the path
      "/_element-styles/..%2Fx-card.0.abc.css", // nothing but a tag can be named
      "/_element-styles/x-card.0.abc.css.map",
    ];
    for (const url of urls)
      expect(await styleSheetResponse(url, options), url).toBeUndefined();
  });

  it("returns undefined while link mode is off", async () => {
    expect(
      await styleSheetResponse("/_element-styles/x-card.0.abc.css", {
        resolve: catalog,
      }),
    ).toBeUndefined();
  });

  it("never resolves or imports an excluded tag", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: ShadowCard }));
    const response = await styleSheetResponse(
      "/_element-styles/x-card.0.abc.css",
      {
        resolve: { "x-card": importer },
        exclude: ["x-card"],
        styleLinks: true,
      },
    );

    expect(response).toBeUndefined();
    expect(importer).not.toHaveBeenCalled();
  });

  it("reports a sheet that cannot be built through onError and leaves the request unanswered", async () => {
    const failure = new Error("module is broken");
    const onError = vi.fn();
    const response = await styleSheetResponse(
      "/_element-styles/x-card.0.abc.css",
      {
        resolve: { "x-card": () => Promise.reject(failure) },
        onError,
        styleLinks: true,
      },
    );

    expect(response).toBeUndefined();
    expect(onError).toHaveBeenCalledWith("x-card", failure);
  });

  it("logs via console.error by default when a sheet cannot be built", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await styleSheetResponse("/_element-styles/x-card.0.abc.css", {
        resolve: { "x-card": () => Promise.reject(new Error("broken")) },
        styleLinks: true,
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toContain("the style sheet of <x-card>");
    } finally {
      spy.mockRestore();
    }
  });
});

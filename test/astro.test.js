import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { elementSSR } from "../src/adapters/astro.js";

import Button from "@webtides/element-library/button";

/** A `next()` that yields an HTML Response, as Astro's middleware chain would. */
const htmlNext = (body) => () =>
  Promise.resolve(
    new Response(body, { headers: { "content-type": "text/html" } }),
  );

describe("elementSSR (astro middleware)", () => {
  it("pre-renders components from a static catalog", async () => {
    const onRequest = elementSSR({ resolve: { "el-button": Button } });
    const res = await onRequest({}, htmlNext("<el-button>Save</el-button>"));
    expect(await res.text()).toContain('<template shadowrootmode="open">');
  });

  it("pre-renders components resolved lazily, loading only what's present", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: Button }));
    const onRequest = elementSSR({ resolve: { "el-button": importer } });

    const res = await onRequest({}, htmlNext("<el-button>Save</el-button>"));
    expect(await res.text()).toContain("shadowrootmode");
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("preserves status and headers from the wrapped response", async () => {
    const onRequest = elementSSR({ resolve: { "el-button": Button } });
    const next = () =>
      Promise.resolve(
        new Response("<el-button>x</el-button>", {
          status: 201,
          statusText: "Created",
          headers: { "content-type": "text/html", "x-custom": "1" },
        }),
      );

    const res = await onRequest({}, next);
    expect(res.status).toBe(201);
    expect(res.statusText).toBe("Created");
    expect(res.headers.get("x-custom")).toBe("1");
  });

  it("passes non-HTML responses through untouched", async () => {
    const onRequest = elementSSR({ resolve: { "el-button": Button } });
    const json = '{"el-button":true}';
    const next = () =>
      Promise.resolve(
        new Response(json, { headers: { "content-type": "application/json" } }),
      );

    const res = await onRequest({}, next);
    expect(await res.text()).toBe(json);
  });
});

describe("property provider context (astro)", () => {
  it("hands Astro's APIContext to the property provider as `context`", async () => {
    const provider = vi.fn(() => null);
    const onRequest = elementSSR({
      resolve: { "el-button": Button },
      properties: provider,
    });
    const apiContext = { locals: { requestId: "r-1" } };
    await onRequest(apiContext, htmlNext("<el-button>x</el-button>"));
    expect(provider).toHaveBeenCalled();
    expect(provider.mock.calls[0][0].context).toBe(apiContext);
  });
});

/** A full document — link mode needs a `<head>` for its import lines. */
const documentWith = (body) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe("link mode (astro)", () => {
  const options = { resolve: { "el-button": Button }, styleLinks: true };
  /** An APIContext for a request to `pathname`, as far as the middleware reads it. */
  const contextFor = (pathname, extra = {}) => ({
    url: new URL(`https://example.com${pathname}`),
    request: new Request(`https://example.com${pathname}`),
    ...extra,
  });

  it("links the styles of a page and answers the request for the sheet itself", async () => {
    const onRequest = elementSSR(options);
    const page = await onRequest(
      contextFor("/"),
      htmlNext(documentWith("<el-button>Save</el-button>")),
    );
    const html = await page.text();
    const href = html.match(
      /<link id="EL-BUTTON0" rel="stylesheet" href="([^"]+)">/,
    )[1];
    expect(html).toContain(`@import url("${href}") not all;`);

    const next = vi.fn();
    const sheet = await onRequest(contextFor(href), next);
    expect(next).not.toHaveBeenCalled();
    expect(sheet.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(sheet.headers.get("cache-control")).toContain("immutable");
    expect(await sheet.text()).toBe(new Button()._styles[0]);
  });

  it("hands a sheet request it cannot answer on to the next handler", async () => {
    const onRequest = elementSSR(options);
    const notFound = new Response("not found", { status: 404 });
    const response = await onRequest(
      contextFor("/_element-styles/el-unknown.0.abc.css"),
      () => Promise.resolve(notFound),
    );
    expect(response.status).toBe(404);
  });

  it("does not answer sheet URLs while link mode is off", async () => {
    const onRequest = elementSSR({ resolve: { "el-button": Button } });
    const next = vi.fn(() =>
      Promise.resolve(new Response("", { status: 404 })),
    );
    await onRequest(contextFor("/_element-styles/el-button.0.abc.css"), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("keeps the styles of a prerendered page inline", async () => {
    const onRequest = elementSSR(options);
    const page = await onRequest(
      contextFor("/", { isPrerendered: true }),
      htmlNext(documentWith("<el-button>Save</el-button>")),
    );
    const html = await page.text();
    expect(html).toContain('<style id="EL-BUTTON0">');
    expect(html).not.toContain("<link");
  });

  it("rejects a malformed styleLinks option at setup", () => {
    expect(() => elementSSR({ styleLinks: { path: "no-slash" } })).toThrow(
      /`styleLinks.path` must be a URL path/,
    );
  });
});

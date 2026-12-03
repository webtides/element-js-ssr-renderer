import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { elementSSR, elementStyleSheets } from "../src/adapters/nuxt.js";

import Button from "@webtides/element-library/button";

/** A Nitro `render:response` payload, as the hook would hand it (body is the rendered HTML string). */
const htmlResponse = (body, headers = { "content-type": "text/html" }) => ({
  body,
  headers,
  statusCode: 200,
});

describe("elementSSR (nuxt render:response hook)", () => {
  it("pre-renders components from a static catalog, mutating response.body in place", async () => {
    const onResponse = elementSSR({ resolve: { "el-button": Button } });
    const response = htmlResponse("<el-button>Save</el-button>");

    await onResponse(response);
    expect(response.body).toContain('<template shadowrootmode="open">');
  });

  it("pre-renders components resolved lazily, loading only what's present", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: Button }));
    const onResponse = elementSSR({ resolve: { "el-button": importer } });
    const response = htmlResponse("<el-button>Save</el-button>");

    await onResponse(response);
    expect(response.body).toContain("shadowrootmode");
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("passes non-HTML responses through untouched", async () => {
    const onResponse = elementSSR({ resolve: { "el-button": Button } });
    const json = '{"el-button":true}';
    const response = htmlResponse(json, { "content-type": "application/json" });

    await onResponse(response);
    expect(response.body).toBe(json);
  });

  it("leaves non-string bodies (streams, buffers) untouched", async () => {
    const onResponse = elementSSR({ resolve: { "el-button": Button } });
    const body = Buffer.from("<el-button>x</el-button>");
    const response = { body, headers: { "content-type": "text/html" } };

    await onResponse(response);
    expect(response.body).toBe(body);
  });
});

describe("property provider context (nuxt)", () => {
  it("hands Nitro's H3Event to the property provider as `context`", async () => {
    const provider = vi.fn(() => null);
    const onResponse = elementSSR({
      resolve: { "el-button": Button },
      properties: provider,
    });
    const event = { path: "/" };
    await onResponse(htmlResponse("<el-button>x</el-button>"), { event });
    expect(provider).toHaveBeenCalled();
    expect(provider.mock.calls[0][0].context).toBe(event);
  });
});

/** A full document — link mode needs a `<head>` for its import lines. */
const documentWith = (body) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe("link mode (nuxt)", () => {
  const options = { resolve: { "el-button": Button }, styleLinks: true };
  /** An H3Event for a GET to `url`, as far as the route handler reads it. */
  const eventFor = (url, method = "GET") => ({
    method,
    path: url,
    node: { req: { originalUrl: url, method, headers: {} } },
  });

  it("links the styles of a page; the companion route answers the request for the sheet", async () => {
    const response = htmlResponse(documentWith("<el-button>Save</el-button>"));
    await elementSSR(options)(response, { event: eventFor("/") });
    const href = response.body.match(
      /<link id="EL-BUTTON0" rel="stylesheet" href="([^"]+)">/,
    )[1];
    expect(response.body).toContain(`@import url("${href}") not all;`);

    const sheet = await elementStyleSheets(options)(eventFor(href));
    expect(sheet.status).toBe(200);
    expect(sheet.headers.get("cache-control")).toContain("immutable");
    expect(await sheet.text()).toBe(new Button()._styles[0]);
  });

  it("answers a sheet URL it has nothing for with a 404, not an empty 204", async () => {
    const sheet = await elementStyleSheets(options)(
      eventFor("/_element-styles/el-unknown.0.abc.css"),
    );
    expect(sheet.status).toBe(404);
  });

  it("leaves every other request to the next handler", async () => {
    const handler = elementStyleSheets(options);
    expect(await handler(eventFor("/about"))).toBeUndefined();
    expect(
      await handler(eventFor("/_element-styles/el-button.0.abc.css", "POST")),
    ).toBeUndefined();
  });

  it("matches the path the browser requested, also below a base URL", async () => {
    const based = {
      resolve: { "el-button": Button },
      styleLinks: { path: "/shop/_element-styles/" },
    };
    // h3 strips the base URL off `event.path` for a route; the original URL keeps it
    const event = {
      method: "GET",
      path: "/_element-styles/el-button.0.abc.css",
      node: {
        req: {
          originalUrl: "/shop/_element-styles/el-button.0.abc.css",
          headers: {},
        },
      },
    };
    const sheet = await elementStyleSheets(based)(event);
    expect(sheet.status).toBe(200);
  });

  it("keeps the styles of a page Nitro prerenders inline", async () => {
    const response = htmlResponse(documentWith("<el-button>Save</el-button>"));
    const event = eventFor("/");
    event.node.req.headers["x-nitro-prerender"] = "/";
    await elementSSR(options)(response, { event });
    expect(response.body).toContain('<style id="EL-BUTTON0">');
    expect(response.body).not.toContain("<link");
  });
});

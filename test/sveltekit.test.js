import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { elementSSR } from "../src/adapters/sveltekit.js";

import Button from "@webtides/element-library/button";

/**
 * A SvelteKit `resolve` that streams the given HTML chunks through `transformPageChunk` (the last
 * one flagged `done`) and concatenates the results, as the kit runtime would. A chunk handler
 * returning `undefined` falls back to the original chunk — mirroring SvelteKit's own semantics.
 */
const resolveWithChunks =
  (...chunks) =>
  async (_event, { transformPageChunk }) => {
    let out = "";
    for (let i = 0; i < chunks.length; i++) {
      const done = i === chunks.length - 1;
      out += (await transformPageChunk({ html: chunks[i], done })) ?? chunks[i];
    }
    return out;
  };

describe("elementSSR (sveltekit handle)", () => {
  it("pre-renders components from a static catalog", async () => {
    const handle = elementSSR({ resolve: { "el-button": Button } });
    const out = await handle({
      event: {},
      resolve: resolveWithChunks("<el-button>Save</el-button>"),
    });
    expect(out).toContain('<template shadowrootmode="open">');
  });

  it("pre-renders components resolved lazily, loading only what's present", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: Button }));
    const handle = elementSSR({ resolve: { "el-button": importer } });

    const out = await handle({
      event: {},
      resolve: resolveWithChunks("<el-button>Save</el-button>"),
    });
    expect(out).toContain("shadowrootmode");
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("buffers chunks and transforms the whole document once, on the final chunk", async () => {
    const handle = elementSSR({ resolve: { "el-button": Button } });
    // The element is split across two chunks — only buffering the full document can render it.
    const out = await handle({
      event: {},
      resolve: resolveWithChunks("<el-button>Sa", "ve</el-button>"),
    });

    // Exactly one rendered element (not one per chunk), and no leftover empty chunk text.
    expect(out.match(/shadowrootmode/g)).toHaveLength(1);
    expect(out).toContain("Save");
  });
});

describe("property provider context (sveltekit)", () => {
  it("hands SvelteKit's RequestEvent to the property provider as `context`", async () => {
    const provider = vi.fn(() => null);
    const handle = elementSSR({
      resolve: { "el-button": Button },
      properties: provider,
    });
    const event = { route: { id: "/" } };
    await handle({
      event,
      resolve: resolveWithChunks("<el-button>x</el-button>"),
    });
    expect(provider).toHaveBeenCalled();
    expect(provider.mock.calls[0][0].context).toBe(event);
  });
});

/** A full document — link mode needs a `<head>` for its import lines. */
const documentWith = (body) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe("link mode (sveltekit)", () => {
  const options = { resolve: { "el-button": Button }, styleLinks: true };
  /** A RequestEvent for a request to `pathname`, as far as the hook reads it. */
  const eventFor = (pathname) => ({
    url: new URL(`https://example.com${pathname}`),
    request: new Request(`https://example.com${pathname}`),
  });

  it("links the styles of a page and answers the request for the sheet itself", async () => {
    const handle = elementSSR(options);
    const html = await handle({
      event: eventFor("/"),
      resolve: resolveWithChunks(documentWith("<el-button>Save</el-button>")),
    });
    const href = html.match(
      /<link id="EL-BUTTON0" rel="stylesheet" href="([^"]+)">/,
    )[1];
    expect(html).toContain(`@import url("${href}") not all;`);

    const resolveEvent = vi.fn();
    const sheet = await handle({
      event: eventFor(href),
      resolve: resolveEvent,
    });
    expect(resolveEvent).not.toHaveBeenCalled();
    expect(sheet.headers.get("cache-control")).toContain("immutable");
    expect(await sheet.text()).toBe(new Button()._styles[0]);
  });

  it("resolves the event for a sheet request it cannot answer", async () => {
    const handle = elementSSR(options);
    const notFound = new Response("not found", { status: 404 });
    const response = await handle({
      event: eventFor("/_element-styles/el-unknown.0.abc.css"),
      resolve: () => notFound,
    });
    expect(response).toBe(notFound);
  });

  it("only answers GET and HEAD", async () => {
    const handle = elementSSR(options);
    const resolveEvent = vi.fn(() => new Response("", { status: 405 }));
    const pathname = "/_element-styles/el-button.0.abc.css";
    await handle({
      event: {
        url: new URL(`https://example.com${pathname}`),
        request: new Request(`https://example.com${pathname}`, {
          method: "POST",
        }),
      },
      resolve: resolveEvent,
    });
    expect(resolveEvent).toHaveBeenCalledTimes(1);
  });
});

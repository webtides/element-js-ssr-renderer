import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { elementSSR } from "../src/adapters/node.js";

import Button from "@webtides/element-library/button";

/**
 * Minimal Connect-style `res` mock: buffers what the *real* (un-overridden) write/end emit, and
 * exposes a `done` promise that resolves when the response finishes — the adapter transforms
 * asynchronously inside its `end` override, so tests await this.
 */
function mockRes(headers = {}) {
  const store = {};
  for (const [k, v] of Object.entries(headers)) store[k.toLowerCase()] = v;
  const out = [];
  let resolveDone;
  const res = {
    headersSent: false,
    done: new Promise((r) => (resolveDone = r)),
    getHeader: (k) => store[k.toLowerCase()],
    setHeader: (k, v) => {
      store[k.toLowerCase()] = v;
    },
    write(chunk) {
      out.push(Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) out.push(Buffer.from(chunk));
      this.headersSent = true;
      resolveDone();
      return this;
    },
    body: () => Buffer.concat(out).toString("utf8"),
    header: (k) => store[k.toLowerCase()],
  };
  return res;
}

/** Run the middleware, drive the app handler, and await the finished response. */
async function run(options, handler, headers) {
  const res = mockRes(headers);
  elementSSR(options)({}, res, () => handler(res));
  await res.done;
  return res;
}

describe("elementSSR (node middleware)", () => {
  it("pre-renders components in an HTML response", async () => {
    const res = await run(
      { resolve: { "el-button": Button } },
      (res) => res.end("<el-button>Save</el-button>"),
      { "content-type": "text/html" },
    );
    expect(res.body()).toContain('<template shadowrootmode="open">');
  });

  it("resolves lazily, loading only what's present", async () => {
    const importer = vi.fn(() => Promise.resolve({ default: Button }));
    const res = await run(
      { resolve: { "el-button": importer } },
      (res) => res.end("<el-button>x</el-button>"),
      { "content-type": "text/html" },
    );
    expect(res.body()).toContain("shadowrootmode");
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("transforms a body assembled from multiple write() calls", async () => {
    const res = await run(
      { resolve: { "el-button": Button } },
      (res) => {
        res.write("<el-button>");
        res.write("Save");
        res.end("</el-button>");
      },
      { "content-type": "text/html" },
    );
    expect(res.body()).toContain("shadowrootmode");
    expect(res.body()).toContain("Save");
  });

  it("updates Content-Length to match the transformed body", async () => {
    const res = await run(
      { resolve: { "el-button": Button } },
      (res) => res.end("<el-button>Save</el-button>"),
      { "content-type": "text/html", "content-length": "29" },
    );
    expect(Number(res.header("content-length"))).toBe(
      Buffer.byteLength(res.body()),
    );
  });

  it("passes non-HTML responses through untouched", async () => {
    const json = '{"el-button":true}';
    const res = await run(
      { resolve: { "el-button": Button } },
      (res) => res.end(json),
      { "content-type": "application/json" },
    );
    expect(res.body()).toBe(json);
  });

  it("leaves the response untouched when headers were already flushed", async () => {
    const input = "<el-button>x</el-button>";
    const res = await run(
      { resolve: { "el-button": Button } },
      (res) => {
        res.headersSent = true; // simulate a raw res.writeHead(...) before the body
        res.end(input);
      },
      { "content-type": "text/html" },
    );
    expect(res.body()).toBe(input);
  });
});

describe("property provider context (node)", () => {
  it("hands { request, response } to the property provider as `context`", async () => {
    const provider = vi.fn(() => null);
    const res = mockRes({ "content-type": "text/html" });
    const req = { url: "/" };
    elementSSR({ resolve: { "el-button": Button }, properties: provider })(
      req,
      res,
      () => res.end("<el-button>x</el-button>"),
    );
    await res.done;
    expect(provider).toHaveBeenCalled();
    expect(provider.mock.calls[0][0].context.request).toBe(req);
    expect(provider.mock.calls[0][0].context.response).toBe(res);
  });
});

/** A full document — link mode needs a `<head>` for its import lines. */
const documentWith = (body) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe("link mode (node)", () => {
  const options = { resolve: { "el-button": Button }, styleLinks: true };

  /** Run the middleware for one request and await the finished response. */
  async function request(req, handler) {
    const res = mockRes({ "content-type": "text/html" });
    const next = vi.fn(() => handler?.(res));
    elementSSR(options)(req, res, next);
    await res.done;
    return { res, next };
  }

  it("links the styles of a page and answers the request for the sheet itself", async () => {
    const page = await request({ method: "GET", url: "/" }, (res) =>
      res.end(documentWith("<el-button>Save</el-button>")),
    );
    const href = page.res
      .body()
      .match(/<link id="EL-BUTTON0" rel="stylesheet" href="([^"]+)">/)[1];
    expect(page.res.body()).toContain(`@import url("${href}") not all;`);

    const sheet = await request({ method: "GET", url: href });
    expect(sheet.next).not.toHaveBeenCalled();
    expect(sheet.res.statusCode).toBe(200);
    expect(sheet.res.header("content-type")).toBe("text/css; charset=utf-8");
    expect(sheet.res.header("cache-control")).toContain("immutable");
    expect(Number(sheet.res.header("content-length"))).toBe(
      Buffer.byteLength(sheet.res.body()),
    );
    expect(sheet.res.body()).toBe(new Button()._styles[0]);
  });

  it("matches the path the browser requested when a framework mounts the app below one", async () => {
    // Express strips the mount point off `req.url` and keeps the full path on `originalUrl`
    const res = mockRes({ "content-type": "text/html" });
    elementSSR({
      resolve: { "el-button": Button },
      styleLinks: { path: "/shop/_element-styles/" },
    })(
      {
        method: "GET",
        url: "/_element-styles/el-button.0.abc.css",
        originalUrl: "/shop/_element-styles/el-button.0.abc.css",
      },
      res,
      () => {},
    );
    await res.done;
    expect(res.body()).toBe(new Button()._styles[0]);
  });

  it("hands a sheet request it cannot answer on to the app", async () => {
    const { res, next } = await request(
      { method: "GET", url: "/_element-styles/el-unknown.0.abc.css" },
      (res) => res.end("<el-button>fallback</el-button>"),
    );
    expect(next).toHaveBeenCalledTimes(1);
    // …where the response goes through the transform like any other
    expect(res.body()).toContain("shadowrootmode");
  });

  it("only answers GET and HEAD", async () => {
    const { next } = await request(
      { method: "POST", url: "/_element-styles/el-button.0.abc.css" },
      (res) => res.end("ok"),
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});

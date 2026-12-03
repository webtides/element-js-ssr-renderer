import "@webtides/element-js-ssr-renderer/dom-shim";

import {
  renderToString,
  glob,
  styleSheetResponse,
} from "@webtides/element-js-ssr-renderer";
import type {
  Catalog,
  ComponentConfig,
  PageTransform,
  PropertyProvider,
  RenderCache,
  StyleLinks,
} from "@webtides/element-js-ssr-renderer";
import { autoload } from "@webtides/element-js-ssr-renderer/autoloader";
import type { Loading } from "@webtides/element-js-ssr-renderer/autoloader";
import { lockdownFetch } from "@webtides/element-js-ssr-renderer/dom-shim";
import { elementSSR as astroElementSSR } from "@webtides/element-js-ssr-renderer/astro";
import { elementSSR as eleventyElementSSR } from "@webtides/element-js-ssr-renderer/eleventy";
import { elementSSR as nodeElementSSR } from "@webtides/element-js-ssr-renderer/node";
import {
  elementSSR as nuxtElementSSR,
  elementStyleSheets,
} from "@webtides/element-js-ssr-renderer/nuxt";
import { elementSSR as sveltekitElementSSR } from "@webtides/element-js-ssr-renderer/sveltekit";
import { elementSSR as viteElementSSR } from "@webtides/element-js-ssr-renderer/vite";
import { buildCatalog } from "@webtides/element-js-ssr-renderer/generate";

class ExampleElement extends HTMLElement {}

const componentConfig: ComponentConfig = {
  component: ExampleElement,
  styles: ":host { display: block; }",
  cache: false,
};
const catalog: Catalog = {
  "x-example": ExampleElement,
  "x-lazy": () => import("./consumer.js"),
  "x-configured": componentConfig,
};
const properties: PropertyProvider = async ({ tag }) => ({ tag });
const transform: PageTransform = (html) => html;
export const loading: Loading = "hydrate:onDelay(200)";
const options = {
  resolve: [
    catalog,
    glob({ "./components/x-example.js": () => import("./consumer.js") }),
  ],
  serializeState: true,
  transforms: { pre: transform, post: [transform] },
  properties,
};

export const html: string = await renderToString(
  "<x-example></x-example>",
  options,
);
export const handle = sveltekitElementSSR(options);
export const adapters = [
  astroElementSSR(options),
  eleventyElementSSR(options),
  nodeElementSSR(options),
  nuxtElementSSR(options),
  viteElementSSR(options),
];
const styleLinks: StyleLinks = { path: "/styles/" };
export const linked: string = await renderToString("<x-example></x-example>", {
  ...options,
  styleLinks,
});
export const sheet: Response | undefined = await styleSheetResponse(
  "/styles/x-example.0.abc.css",
  { resolve: catalog, serializeState: true, styleLinks: true },
);
export const requestTimeAdapters = [
  astroElementSSR({ ...options, styleLinks }),
  nodeElementSSR({ ...options, styleLinks }),
  nuxtElementSSR({ ...options, styleLinks }),
  sveltekitElementSSR({ ...options, styleLinks }),
];
export const sheetRoute: (event: unknown) => Promise<Response | undefined> =
  elementStyleSheets({ resolve: catalog, serializeState: true, styleLinks });
const cache: RenderCache = { maximumSize: 1_000_000 };
export const cached: string = await renderToString("<x-example></x-example>", {
  resolve: catalog,
  cache,
});
export const cachingAdapters = [
  astroElementSSR({ resolve: catalog, cache: true }),
  eleventyElementSSR({ resolve: catalog, cache }),
  nodeElementSSR({ resolve: catalog, cache }),
  nuxtElementSSR({ resolve: catalog, cache }),
  sveltekitElementSSR({ resolve: catalog, cache }),
  viteElementSSR({ resolve: catalog, cache }),
];
export const restoreFetch: () => void = lockdownFetch({
  allowOrigins: ["https://example.com"],
});
export const autoloader = autoload({ resolve: catalog, eager: false });
export const generated: string = buildCatalog({
  dir: "./components",
  out: "./catalog.js",
}).code;

// @ts-expect-error a number is not a catalog entry
export const brokenCatalog: Catalog = { "x-example": 42 };
// @ts-expect-error unknown option
sveltekitElementSSR({ unknownOption: true });
// @ts-expect-error renderToString resolves to a string
export const notANumber: number = await renderToString("");
// @ts-expect-error `paht` is not a style link option
export const brokenStyleLinks: StyleLinks = { paht: "/styles/" };
// @ts-expect-error styleLinks takes a boolean or an object, not a path string
await renderToString("", { styleLinks: "/styles/" });
// @ts-expect-error `size` is not a cache option
export const brokenCache: RenderCache = { size: 100 };
// @ts-expect-error cache takes a boolean or an object, not a number
await renderToString("", { cache: 100 });
// @ts-expect-error not a loading declaration
export const brokenLoading: Loading = "hydrate:whenever";

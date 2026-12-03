import { styleSheetResponse } from "../render-to-string.js";
import { isStyleLinkRequest, normalizeStyleLinks } from "../style-links.js";
import { transformHtmlResponse } from "./transform-response.js";

/**
 * Astro middleware that pre-renders @webtides/element-js custom elements in every HTML response.
 *
 * Use this from your `src/middleware.{js,ts}` so you control import order — the DOM shim must be
 * imported there first, before any component module is evaluated.
 *
 * Components are resolved through {@link import('../render-to-string.js').renderToString} via the
 * `resolve` option, which takes a {@link import('../render-to-string.js').Catalog} — a `{ tag: … }`
 * map whose values are eager classes and/or lazy `() => import()` loaders, auto-detected. A static
 * `{ tag: Class }` catalog loads everything up front:
 *
 * ```js
 * // src/middleware.js
 * import '@webtides/element-js-ssr-renderer/dom-shim';        // must come first: installs HTMLElement etc.
 * import { elementSSR } from '@webtides/element-js-ssr-renderer/astro';
 * import Button from '@webtides/element-library/button';
 * import InputField from '@webtides/element-library/input-field';
 *
 * export const onRequest = elementSSR({
 *     resolve: { 'el-button': Button, 'el-input-field': InputField },
 * });
 * ```
 *
 * Or resolve lazily so only the components on a given page are ever loaded — the cold-start / edge
 * path. `import.meta.glob` (Vite, which Astro uses) returns a lazy `Catalog` as-is, so it drops
 * straight into `resolve` (no wrapper), and an array of sources composes library + project
 * components (later wins on a tag clash):
 *
 * ```js
 * import '@webtides/element-js-ssr-renderer/dom-shim';
 * import { elementSSR } from '@webtides/element-js-ssr-renderer/astro';
 * import Button from '@webtides/element-library/button';
 *
 * export const onRequest = elementSSR({
 *     resolve: [
 *         { 'el-button': Button },                          // eager base components
 *         import.meta.glob('../components/*.js'),           // this project's — overrides the above
 *     ],
 * });
 * ```
 *
 * On the client, import the matching `…/define` (or `…/all`) so the elements upgrade and hydrate
 * from the Declarative Shadow DOM this emits.
 *
 * Pass `serializeState: true` to transport each component's server-rendered state to the client (an
 * `ejs/json` script + per-host `ejs:key`s) so it hydrates with that state instead of property
 * defaults; enable element-js' matching `serializeState` config on the client too.
 *
 * A `properties` provider (see {@link import('../render-to-string.js').PropertyProvider}) receives
 * Astro's `APIContext` as its `context`, so it can read the request while fetching per-instance
 * properties.
 *
 * Pass `styleLinks: true` for **link mode**: every shadow root links one sheet per component
 * class instead of carrying the style text (see
 * {@link import('../render-to-string.js').renderToString}). The middleware answers the requests
 * for those sheets itself, before `next()`. A **prerendered** page (`context.isPrerendered`)
 * keeps its inline styles: its HTML is written to a file, and nothing would answer the sheet
 * URLs where that file is served from.
 *
 * @param {{
 *   resolve?: import('../render-to-string.js').Catalog | ((tag: string) => *) | Array<import('../render-to-string.js').Catalog | ((tag: string) => *)>,
 *   onUnresolved?: (tag: string) => void,
 *   exclude?: string[] | ((tag: string) => boolean),
 *   onError?: (tag: string, error: Error) => void,
 *   serializeState?: boolean,
 *   transforms?: { pre?: import("../render-to-string.js").PageTransform | import("../render-to-string.js").PageTransform[], post?: import("../render-to-string.js").PageTransform | import("../render-to-string.js").PageTransform[] },
 *   properties?: import("../render-to-string.js").PropertyProvider,
 *   styleLinks?: import("../style-links.js").StyleLinks,
 *   cache?: import("../render-cache.js").RenderCache,
 * }} [options]
 * @return {(context: any, next: () => Promise<Response>) => Promise<Response>}
 */
export function elementSSR({
  resolve,
  onUnresolved,
  exclude,
  onError,
  serializeState = false,
  transforms,
  properties,
  styleLinks,
  cache,
} = {}) {
  // Normalized here so a mistake in the option fails at setup, not on the first request.
  const styleLinkOptions = normalizeStyleLinks(styleLinks);
  return async (context, next) => {
    // Link mode (T-032): a request for a linked sheet is answered here and never reaches a route.
    const pathname = context.url?.pathname;
    if (
      isStyleLinkRequest(styleLinkOptions, context.request?.method, pathname)
    ) {
      const sheet = await styleSheetResponse(pathname, {
        resolve,
        exclude,
        onError,
        styleLinks,
      });
      if (sheet) return sheet;
    }

    const response = await next();
    return transformHtmlResponse(response, {
      resolve,
      exclude,
      onUnresolved,
      onError,
      serializeState,
      transforms,
      properties,
      cache,
      // A prerendered page ends up as a file — no middleware answers for its sheets there.
      styleLinks: context.isPrerendered ? undefined : styleLinks,
      // The property provider's per-request `context` is Astro's APIContext (request, params,
      // locals, …) — the object this middleware itself receives.
      context,
    });
  };
}

import { renderToString, styleSheetResponse } from "../render-to-string.js";
import { isStyleLinkRequest, normalizeStyleLinks } from "../style-links.js";

/**
 * SvelteKit `handle` hook that pre-renders @webtides/element-js custom elements in every page's
 * HTML. Unlike the Response-based adapters (Astro, Nuxt), SvelteKit hands you the rendered HTML as
 * a **string** through `transformPageChunk`, so this calls {@link renderToString} directly and
 * needs no Response kernel.
 *
 * Use it from your `src/hooks.server.{js,ts}` so you control import order — the DOM shim must be
 * imported there first, before any component module is evaluated:
 *
 * ```js
 * // src/hooks.server.js
 * import '@webtides/element-js-ssr-renderer/dom-shim';        // must come first: installs HTMLElement etc.
 * import { elementSSR } from '@webtides/element-js-ssr-renderer/sveltekit';
 * import Button from '@webtides/element-library/button';
 *
 * export const handle = elementSSR({
 *     resolve: [
 *         { 'el-button': Button },                              // eager element-library components
 *         import.meta.glob('./components/*.js'),                // this project's — loaded on demand
 *     ],
 * });
 * ```
 *
 * `transformPageChunk` is invoked once per chunk of the rendered document (more than once only when
 * a page streams promises). The renderer parses the whole document tree, so this **buffers** every
 * chunk and transforms once, on the final (`done`) chunk — preserving output order: earlier chunks
 * return an empty string, the last returns the full pre-rendered document.
 *
 * On the client, load each component's `…/define` (or `…/all`) so the elements upgrade and hydrate
 * from the Declarative Shadow DOM this emits.
 *
 * Pass `serializeState: true` to transport each component's server-rendered state to the client (an
 * `ejs/json` script + per-host `ejs:key`s) so it hydrates with that state instead of property
 * defaults; enable element-js' matching `serializeState` config on the client too.
 *
 * A `properties` provider (see {@link import('../render-to-string.js').PropertyProvider}) receives
 * SvelteKit's `RequestEvent` as its `context`, so it can read the request while fetching
 * per-instance properties.
 *
 * Pass `styleLinks: true` for **link mode**: every shadow root links one sheet per component
 * class instead of carrying the style text (see {@link renderToString}). The hook answers the
 * requests for those sheets itself, before it resolves the event.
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
 * @return {(input: { event: any, resolve: (event: any, opts: { transformPageChunk: (chunk: { html: string, done: boolean }) => Promise<string> }) => any }) => any}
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
  const options = {
    resolve,
    exclude,
    onUnresolved,
    onError,
    serializeState,
    transforms,
    properties,
    styleLinks,
    cache,
  };
  // Normalized here so a mistake in the option fails at setup, not on the first request.
  const styleLinkOptions = normalizeStyleLinks(styleLinks);
  return async ({ event, resolve: resolveEvent }) => {
    // Link mode (T-032): a request for a linked sheet is answered here and never reaches a route.
    const pathname = event.url?.pathname;
    if (isStyleLinkRequest(styleLinkOptions, event.request?.method, pathname)) {
      const sheet = await styleSheetResponse(pathname, options);
      if (sheet) return sheet;
    }

    let buffer = "";
    return resolveEvent(event, {
      transformPageChunk: async ({ html, done }) => {
        buffer += html;
        if (!done) return "";
        // The property provider's per-request `context` is SvelteKit's RequestEvent.
        return renderToString(buffer, { ...options, context: event });
      },
    });
  };
}

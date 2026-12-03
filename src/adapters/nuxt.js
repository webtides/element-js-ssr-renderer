import { styleSheetResponse } from "../render-to-string.js";
import { isStyleLinkRequest, normalizeStyleLinks } from "../style-links.js";
import { transformHtmlResponse } from "./transform-response.js";

/**
 * Nitro `render:response` handler that pre-renders @webtides/element-js custom elements in every
 * page's HTML. Register it from a Nitro server plugin so you control import order — the DOM shim
 * must be imported there first, before any component module is evaluated:
 *
 * ```js
 * // server/plugins/element-ssr.js
 * import '@webtides/element-js-ssr-renderer/dom-shim';        // must come first: installs HTMLElement etc.
 * import { elementSSR } from '@webtides/element-js-ssr-renderer/nuxt';
 * import Button from '@webtides/element-library/button';
 *
 * export default defineNitroPlugin((nitroApp) => {
 *     nitroApp.hooks.hook('render:response', elementSSR({
 *         resolve: [
 *             { 'el-button': Button },                              // eager element-library components
 *             // Nitro is not Vite, so `import.meta.glob` is unavailable — a hand-written (or
 *             // generated) lazy Catalog goes straight into `resolve`, no wrapper:
 *             { 'x-counter': () => import('../../elements/x-counter.js') },
 *         ],
 *     }));
 * });
 * ```
 *
 * Nitro's `render:response` hook hands you a plain response object (`{ body, headers, statusCode }`)
 * rather than a web `Response`, and you mutate it in place. So this wraps `response.body` in a web
 * `Response` to run it through the shared {@link transformHtmlResponse} kernel — the same one Astro
 * uses — then writes the transformed HTML back onto `response.body`. Non-HTML responses (and ones
 * whose body isn't a string) are left untouched.
 *
 * On the client, load each component's `…/define` (or `…/all`) so the elements upgrade and hydrate
 * from the Declarative Shadow DOM this emits.
 *
 * Pass `serializeState: true` to transport each component's server-rendered state to the client (an
 * `ejs/json` script + per-host `ejs:key`s) so it hydrates with that state instead of property
 * defaults; enable element-js' matching `serializeState` config on the client too.
 *
 * A `properties` provider (see {@link import('../render-to-string.js').PropertyProvider}) receives
 * Nitro's `H3Event` as its `context` (the hook's second argument carries it), so it can read the
 * request while fetching per-instance properties.
 *
 * Pass `styleLinks: true` for **link mode**: every shadow root links one sheet per component
 * class instead of carrying the style text (see
 * {@link import('../render-to-string.js').renderToString}). `render:response` only ever sees
 * rendered pages, so the requests for the sheets need a route of their own — register
 * {@link elementStyleSheets} next to this hook, with the same options. A page Nitro
 * **prerenders** keeps its inline styles: its HTML is written to a file, and nothing would answer
 * the sheet URLs where that file is served from.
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
 * @return {(response: { body: unknown, headers?: Record<string, string>, statusCode?: number }, hookContext?: { event?: any }) => Promise<void>}
 *   a `render:response` hook handler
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
    cache,
  };
  // Normalized here so a mistake in the option fails at setup, not on the first request.
  normalizeStyleLinks(styleLinks);
  return async (response, hookContext) => {
    // Only HTML page bodies (a string) are renderable; skip streams, buffers, etc.
    if (typeof response?.body !== "string") return;

    const webResponse = new Response(response.body, {
      status: response.statusCode ?? 200,
      headers: response.headers ?? {},
    });
    // The property provider's per-request `context` is Nitro's H3Event, handed to the
    // `render:response` hook as its second argument.
    const transformed = await transformHtmlResponse(webResponse, {
      ...options,
      // Nitro marks the requests of its prerenderer with this header. Such a page ends up as a
      // file — no route answers for its sheets there — so it keeps its inline styles.
      styleLinks: hookContext?.event?.node?.req?.headers?.["x-nitro-prerender"]
        ? undefined
        : styleLinks,
      context: hookContext?.event,
    });

    // transformHtmlResponse returns the *same* object on a non-HTML content type — nothing to do.
    if (transformed === webResponse) return;
    response.body = await transformed.text();
  };
}

/**
 * The Nitro route that answers the requests for the sheets link mode puts into a page — the
 * companion of {@link elementSSR} when `styleLinks` is on. `render:response` is only called for
 * rendered pages, so register this as a route in the same server plugin, with the same options
 * and below the same path as `styleLinks` (default `/_element-styles/`):
 *
 * ```js
 * // server/plugins/element-ssr.js
 * const options = { resolve: [catalog, localComponents], styleLinks: true };
 *
 * nitroApp.hooks.hook('render:response', elementSSR(options));
 * nitroApp.router.get('/_element-styles/**', elementStyleSheets(options));
 * ```
 *
 * The route is relative to `app.baseURL`; `styleLinks.path` is what the browser requests, so
 * with a base URL of `/shop/` the option is `{ path: '/shop/_element-styles/' }` and the route
 * stays `/_element-styles/**`. A request below the path that it has no sheet for — an unknown
 * tag, a style index the class does not have — is answered with a 404; a request for anything
 * else is left to the next handler, so the function also works as a server middleware.
 *
 * @param {{
 *   resolve?: import('../render-to-string.js').Catalog | ((tag: string) => *) | Array<import('../render-to-string.js').Catalog | ((tag: string) => *)>,
 *   exclude?: string[] | ((tag: string) => boolean),
 *   onError?: (tag: string, error: Error) => void,
 *   styleLinks?: import("../style-links.js").StyleLinks,
 *   [option: string]: unknown,
 * }} [options] - the options handed to {@link elementSSR}; everything but these four is ignored
 * @return {(event: any) => Promise<Response | undefined>} an h3 event handler
 */
export function elementStyleSheets({
  resolve,
  exclude,
  onError,
  styleLinks,
} = {}) {
  const styleLinkOptions = normalizeStyleLinks(styleLinks);
  return async (event) => {
    // The path the browser asked for: h3 strips the base URL off `event.path` for a route, and
    // keeps the full one on the underlying request.
    const url = event.node?.req?.originalUrl ?? event.path;
    const method = event.method ?? event.node?.req?.method;
    if (!isStyleLinkRequest(styleLinkOptions, method, url)) return undefined;
    const sheet = await styleSheetResponse(url, {
      resolve,
      exclude,
      onError,
      styleLinks,
    });
    // A route that returns nothing ends as an empty 204 in h3 — for a style sheet URL that would
    // read as "an empty sheet". Say that there is none.
    return sheet ?? new Response(null, { status: 404 });
  };
}

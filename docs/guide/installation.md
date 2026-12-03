# Installation

```bash
npm install @webtides/element-js-ssr-renderer
```

Requires `@webtides/element-js >= 1.2.11` (peer dependency) and Node `>= 20.19`.

## Import order matters

Component classes are `class … extends HTMLElement`, evaluated at import time, so
`@webtides/element-js-ssr-renderer/dom-shim` **must be imported before any component module** — it installs
`HTMLElement` and friends into the Node global scope.

```js
import "@webtides/element-js-ssr-renderer/dom-shim"; // MUST be first
import { renderToString } from "@webtides/element-js-ssr-renderer";
import Button from "@webtides/element-library/button";
```

::: warning Bundled servers
When a meta-framework bundles the server (Astro / SvelteKit / Nuxt all can), a bundler may hoist element-js'
import above the inlined DOM-shim side effect. Fix it with `vite.ssr.noExternal` for the element-js packages
(as the [Astro](/frameworks/astro) and [SvelteKit](/frameworks/sveltekit) examples do), or preload the shim:
`node --import @webtides/element-js-ssr-renderer/dom-shim …`.
:::

### What the shim provides

Beyond the core (`HTMLElement`, `document`, `customElements`), the shim stubs the browser APIs real-world
component files and their vendor libraries commonly touch at module scope or in constructors: `window`,
`matchMedia`, `IntersectionObserver`/`ResizeObserver`/`MutationObserver`, `requestAnimationFrame`,
`CSSStyleSheet`, `localStorage`/`sessionStorage`, `navigator`, `location`, and global/document event and
query methods — so importing a real component library on the server works without a hand-rolled stub file.

All stubs are **inert** (queries return `null`/empty, storage reads return `null`, media queries never
match, `requestAnimationFrame` callbacks never fire) and installed only where the environment doesn't
already provide the API — a real DOM (browser, happy-dom, jsdom) is never touched. Code needing real
behavior from these APIs belongs behind `connected()` — it runs on the client only.

One value is page-aware rather than fixed: during a render, `renderToString` adopts the input document's
`<html lang>` onto the shim's `document.documentElement.lang` (and restores it afterwards), so components
reading it — `Intl` formatting, i18n lookups — render the page's language instead of the `'en'` default.
An input without the attribute keeps the current value; set `document.documentElement.lang` yourself before
rendering to define your own default.

The shim never touches `fetch` — it is a real, working Node global. To stop component code from reaching
the network during SSR (latency in the render path, SSRF), opt into
[`lockdownFetch`](/api/#lockdownfetch-options): typically one call in the server entry, right after the
shim import.

### The process looks like a browser

The shim installs its globals for the whole process, and they stay for as long as it lives. `window`,
`document` and `navigator` are defined, so a `typeof window !== "undefined"` check takes the browser path.
For component code that is the point: the browser path lands on the inert stubs instead of a
`ReferenceError`.

Every other library in the process sees the same globals, and some use that check for the opposite
purpose — to **refuse**. The SDKs of model providers do: `@anthropic-ai/sdk` and `openai` throw _"It looks
like you're running in a browser-like environment"_ when a client is constructed, to keep an API key out of
a browser. With the shim loaded they throw on the server.

Such a library has its own option that allows it to run. Both SDKs take `dangerouslyAllowBrowser: true`:

```js
// a module that only the server loads
const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
```

The option switches off the guard that keeps the key out of a browser, so it belongs in code that never
reaches a client bundle — in SvelteKit a module under `$lib/server/`. The failure is easy to miss: unit
tests rarely load the shim, and a fallback around the call swallows the exception. Check one real call in
the running server.

The same holds for any library that branches on `typeof window` or `typeof document`: in this process it
takes its browser branch. When a server-side library behaves differently only where the shim is loaded,
look at that check first.

## On the client

The renderer only produces markup. To make the pre-rendered elements upgrade and **hydrate**, import the
matching `…/define` (or `…/all`) on the client:

```js
import "@webtides/element-library/button/define";
```

Because the SSR output carries element-js' `<!--template-part-->` markers, the client updates the elements in
place rather than re-rendering them — no flash of empty/unstyled content.

## Subpath exports

| Import                                        | What it is                                    |
| --------------------------------------------- | --------------------------------------------- |
| `@webtides/element-js-ssr-renderer`           | `renderToString`, `glob`                      |
| `@webtides/element-js-ssr-renderer/dom-shim`  | DOM globals shim — import first               |
| `@webtides/element-js-ssr-renderer/astro`     | `elementSSR` Astro middleware                 |
| `@webtides/element-js-ssr-renderer/nuxt`      | `elementSSR` Nitro `render:response` handler  |
| `@webtides/element-js-ssr-renderer/sveltekit` | `elementSSR` SvelteKit `handle` hook          |
| `@webtides/element-js-ssr-renderer/generate`  | `buildCatalog` — build-time catalog generator |

The package also installs an `element-js-ssr-renderer` CLI (`element-js-ssr-renderer catalog`) for generating
a static catalog at build time. See the [API reference](/api/) for full signatures.

## TypeScript

The package is plain JavaScript, but every subpath ships type declarations generated from its JSDoc — strict
projects (`strict`, `moduleResolution: "bundler"` or `"nodenext"`) need no ambient `declare module`. The
option types are exported from the main entry:

```ts
import type {
  Catalog,
  ComponentConfig,
  PageTransform,
  PropertyProvider,
} from "@webtides/element-js-ssr-renderer";
```

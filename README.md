# @webtides/element-js-ssr-renderer

Server-side rendering for [`@webtides/element-js`](https://github.com/webtides/element-js) custom elements.

Give it an HTML string (typically the rendered output of Astro / SvelteKit / Nuxt) and it recursively
pre-renders every custom element it can resolve **in place** — emitting [Declarative Shadow
DOM](https://web.dev/articles/declarative-shadow-dom) for shadow components, rendering light-DOM components
into the element, and carrying element-js' `<!--template-part-->` markers so the elements **hydrate** on the
client instead of rendering from scratch. Components load eagerly from a static catalog, or lazily so only
the components actually on the page ever load.

## 📖 Documentation

Full documentation lives at **<https://webtides.github.io/element-js-ssr-renderer/>**:

- [Introduction & how it works](https://webtides.github.io/element-js-ssr-renderer/guide/introduction)
- [Resolving components](https://webtides.github.io/element-js-ssr-renderer/resolving-components) — eager vs. lazy, multiple sources
- [Progressive hydration](https://webtides.github.io/element-js-ssr-renderer/progressive-hydration) — per-component `loading` declarations + the client autoloader
- [Style handling](https://webtides.github.io/element-js-ssr-renderer/concepts/styles) — what a page pays per instance, and link mode
- [What a render costs](https://webtides.github.io/element-js-ssr-renderer/concepts/performance) — the numbers, and the render cache
- [Framework integrations](https://webtides.github.io/element-js-ssr-renderer/frameworks/) — Node/Express, Astro, SvelteKit, Nuxt, Vite, Eleventy
- [API reference](https://webtides.github.io/element-js-ssr-renderer/api/)

## Install

```bash
npm install @webtides/element-js-ssr-renderer
```

Requires `@webtides/element-js >= 1.2.11` (peer dependency) and Node `>= 20.19`.

## Quick start

```js
import "@webtides/element-js-ssr-renderer/dom-shim"; // MUST be first — installs HTMLElement etc. for Node
import { renderToString } from "@webtides/element-js-ssr-renderer";
import Button from "@webtides/element-library/button";
import InputField from "@webtides/element-library/input-field";

const html = await renderToString(
  '<el-button variant="primary">Save</el-button>',
  {
    resolve: { "el-button": Button, "el-input-field": InputField },
  },
);
```

> **Import order matters.** Component classes are `class … extends HTMLElement`, evaluated at import time,
> so `@webtides/element-js-ssr-renderer/dom-shim` must be imported before any component module.

> **A process with the shim looks like a browser.** `window`, `document` and `navigator` are defined for the
> whole process, so a library that checks for a browser finds one. A server-side SDK that refuses to run in
> a browser (`@anthropic-ai/sdk`, `openai`: _"It looks like you're running in a browser-like environment"_)
> then refuses on the server. Pass its own opt-in — `dangerouslyAllowBrowser: true` for both — in code that
> only the server loads. See
> [Installation → The process looks like a browser](https://webtides.github.io/element-js-ssr-renderer/guide/installation#the-process-looks-like-a-browser).

On the client, import the matching `…/define` (or `…/all`) so the elements upgrade and hydrate:

```js
import "@webtides/element-library/button/define";
```

That's the floor — every component imported and listed up front. To load components lazily (the cold-start /
serverless / edge win), compose multiple sources, or wire the renderer into a meta-framework, see the
[documentation](https://webtides.github.io/element-js-ssr-renderer/).

## Styles and page size

Every instance of a shadow component carries its styles inside its own shadow root — by default as text. A
page with fifty buttons carries the button's styles fifty times: compression takes most of that off the
wire, but not off the HTML the server builds and the browser parses. The opt-in **link mode**
(`styleLinks: true`) replaces the text with a `<link>` to one cacheable sheet per component class, served
by the request-time adapters. See
[Style handling](https://webtides.github.io/element-js-ssr-renderer/concepts/styles) for the numbers and
the details.

## What a render costs

The renderer reads only the custom elements of a page: the markup around them is not parsed and comes back
byte for byte, and a page without a custom element is returned as it is. A 338 kB page with twelve buttons
renders in about 3 ms — parsing that page alone would take 23 ms.

On a page of many elements the components are the cost. The opt-in **render cache** (`cache: true`) keeps
what a component generated for one input and uses it for every later element with that input, across
requests: two hundred buttons go from about 10 ms to about 1 ms. Components with serialized state, a
`Store` or a property provider are never cached; a component that reads the time or other outside state
opts out with `static cache = false`. See
[What a render costs](https://webtides.github.io/element-js-ssr-renderer/concepts/performance).

## Examples

Runnable, self-contained apps per framework live under [`examples/`](./examples) (plain Node/Express,
Astro, Nuxt, SvelteKit, Vite, and Eleventy). Each SSRs the same components to Declarative Shadow DOM and hydrates them in the browser,
doubling as a copy-pasteable blueprint.

## License

MIT

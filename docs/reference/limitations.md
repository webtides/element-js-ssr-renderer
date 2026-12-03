# Limitations & roadmap

## Limitations & notes

- **Declarative Shadow DOM support.** All current evergreen browsers parse `<template shadowrootmode>`. For
  legacy browsers, ship a small DSD polyfill.
- **No lifecycle on the server.** Only `template()` runs (from properties and the element's authored light
  DOM — `this.children`, `this.innerHTML`, `this.querySelector(…)`, `this.getAttribute(…)` etc. are backed by
  the parsed node); `connected()`, watchers, effects and DOM measurement do not. Components whose initial
  markup depends on runtime state beyond that will render that state's default until the client hydrates. See
  [Rendering & hydration](/concepts/).
- **Per-component error isolation.** A component whose constructor, `properties()`, `template()` or
  `serializeState()` throws during SSR does not fail the page: the element is left untouched (its authored
  markup survives and hydrates client-side), and the error surfaces via the `onError` hook — by default a
  `console.error`, also in production. The same holds when a tag's **resolution** fails — a lazy loader whose
  dynamic import rejects, a throwing resolver function, a broken catalog entry — and when a
  [property provider](/api/#properties) call throws or rejects (that instance stays untouched; rendering
  with partial data would bake broken output). Rethrow from your own `onError` to fail fast instead. See
  [API → onError](/api/#onerror).
- **Templates must be deterministic when a property provider is configured.** The provider fixpoint
  identifies component instances by their markup across render passes; a template that mints different
  markup every call (`Math.random()`, `Date.now()` in generated custom-element children) never converges,
  and the render fails with a clear error instead of hanging. Randomness belongs client-side (or in a
  provider, which runs once per instance).
- **The dom-shim is inert.** Browser APIs the shim provides (`matchMedia`, observers, storage, `location`,
  `requestAnimationFrame`, …) exist so real-world component modules import and construct cleanly — but they
  return neutral values: media queries never match, storage reads yield `null`, observers observe nothing
  and `requestAnimationFrame` callbacks never fire. Server output reflects those defaults; branch on real
  values in `connected()`, which runs on the client only. The one page-aware value:
  `document.documentElement.lang` follows the input's `<html lang>` during a render. See
  [Installation → What the shim provides](/guide/installation#what-the-shim-provides).
- **A process with the dom-shim looks like a browser.** `window`, `document` and `navigator` are defined
  for the whole process, not only during a render — component modules read them when they are imported. A
  server-side library that checks for a browser in order to refuse (the SDKs of model providers) refuses
  on the server until it gets its own opt-in. See
  [Installation → The process looks like a browser](/guide/installation#the-process-looks-like-a-browser).
- **Light-DOM introspection is read-only.** The children/query surface hands the template parsed-HTML nodes —
  a close but not identical Element API, sufficient for the read-only introspection templates do, not for
  mutation or layout measurement.
- **Shadow styles are per instance.** Every instance of a shadow component carries its styles in its own
  shadow root — by default as text. [Link mode](/concepts/styles#link-mode) replaces the text with a `<link>`
  to one sheet per class; [Style handling](/concepts/styles#what-a-page-pays-per-instance) has the numbers.
  Link mode has caveats of its own:
  - **It needs a server that answers the sheet URLs.** Prerendered pages keep inline styles in Astro and
    Nuxt, SvelteKit's prerender writes the sheets as files, and the build-time adapters (Vite, Eleventy)
    reject the option until they write the files too.
  - **The first paint relies on behaviour browsers show, not on a specification.** Chrome and Safari hold
    the first paint for a `<link>` inside a declarative shadow root; Firefox does not, and is covered by the
    import line in the `<head>` — browsers fetch an `@import` whose media condition never matches and hold
    the paint for it. Checked in Chrome 157, Safari 27 and Firefox 162: no unstyled frame, one request per
    sheet.
  - **element-js 1.3.x adopts a component's sheets on the first render as well**, also into a declarative
    shadow root. The rules of a hydrated instance then exist twice — from the markup and from the adopted
    sheets. The result is the same, and it holds for inline styles too
    ([element-js#205](https://github.com/webtides/element-js/issues/205)). In link mode element-js also
    copies the import `<style>` into a constructed sheet, where `@import` is not allowed: the copy stays
    empty and Chrome logs one console warning per page.
  - **Only component styles are linked.** A global inline `<style>` that shadow components adopt is still
    copied into every shadow root as text.
  - **Relative `url(…)` in a component's CSS** resolves against the sheet's URL in link mode and against the
    page's URL inline. Absolute paths behave the same in both.
  - **No nonce option.** Under a `style-src` policy with nonces, add the nonce to
    `<style data-ejs-style-links>` in a [`post` transform](/api/#transforms).
- **Progressive-hydration triggers, v1 scope.** The [autoloader](/progressive-hydration) evaluates the four
  base triggers (`onIdle`, `onVisible`, `onDelay(ms)`, `onMedia(query)`); `&&` / `||` combinators and
  `hydrate:onInteraction` with event replay are deliberately out of scope for now. Unknown trigger values
  fail open (warn + load immediately).
- **An element the client inserts shows its children until its tag is defined.** The autoloader loads a
  tag's module when it first sees an element of it. An element a framework inserts after a client-side
  navigation has no server-rendered shadow root, so what is in it is ordinary page content for that long —
  also what a closed dialog or drawer is meant to hide. The page closes that time with `load(tag)` ahead of
  the insert or a `:not(:defined)` rule; see
  [Progressive hydration → Elements the client inserts](/progressive-hydration#elements-the-client-inserts).

## Roadmap

Open work is tracked in the repo's
[`TASKS.md`](https://github.com/webtides/element-js-ssr-renderer/blob/main/TASKS.md) and the
[issue tracker](https://github.com/webtides/element-js-ssr-renderer/issues).

# Style handling

The renderer reproduces element-js' SSR style behavior: each component's own styles are inlined, shadow
components adopt the document's global stylesheets, and emitted `<style>` blocks are de-duplicated the way
element-js de-dupes them on hydration. A shadow component's styles are part of every instance — see
[what a page pays per instance](#what-a-page-pays-per-instance) and the opt-in [link mode](#link-mode) that
moves them into one cacheable sheet per class.

## Component-own styles

A component's styles are emitted as id'd `<style>` tags, mirroring element-js' `TAGNAME{index}` identifiers
(e.g. `<style id="EL-BUTTON0">`). Reusing those exact ids means the client de-dupes against them on
hydration instead of appending duplicate copies.

- **Shadow components** — own styles go inside the shadow `<template>`, after any adopted global styles.
- **Light-DOM components** — own styles are inlined ahead of the markup, but only **once per id across the
  whole document**, since light-DOM styles are global and element-js de-dupes them by id on hydration anyway.

## Adopting global styles

Shadow components adopt the document's global stylesheets into their shadow root, mirroring element-js'
`adoptGlobalStyles` option. "Global stylesheets" means every `<style>` and `<link rel="stylesheet">` in the
**input** document, wherever it sits — not just `<head>`. Sources already scoped inside a `<template>` (an
existing shadow root) are skipped, since those aren't global.

The component's `adoptGlobalStyles` option decides which of them it adopts:

| `adoptGlobalStyles`         | Adopts                                                 |
| --------------------------- | ------------------------------------------------------ |
| `true` (element-js default) | all global stylesheets                                 |
| `false`                     | none                                                   |
| a selector string           | only global sources whose node matches that selector   |
| an array of selectors       | only global sources matching any selector in the array |

The special `'document'` token (element-js' runtime `adoptedStyleSheets`) has no static-HTML representation
and is ignored.

Global styles are collected **up front**, before any generated shadow templates are spliced in, so only the
input document's own stylesheets are ever adopted — never markup the renderer itself produced.

## De-duplication

| Scope                                 | Behavior                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Light-DOM component styles            | emitted once per `TAGNAME{index}` id across the document                                            |
| Adopted global styles                 | de-duped **within** each shadow root (a global may match more than once)                            |
| Same shadow component, many instances | each instance carries its own copy — or, in [link mode](#link-mode), a `<link>` to one shared sheet |

Every shadow root is isolated, so every instance needs its styles inside its own root; within a single shadow
root the renderer drops repeats.

## What a page pays per instance

By default a shadow component's styles are written into every instance as text. What one instance adds to the
page:

| Part of a shadow root                                                | Inline (default)       | [Link mode](#link-mode)                 |
| -------------------------------------------------------------------- | ---------------------- | --------------------------------------- |
| The component's own styles                                           | the full text          | one `<link>` per style, about 100 bytes |
| Styles injected through a [`ComponentConfig`](/api/#componentconfig) | the full text          | one `<link>` per style                  |
| Adopted global `<style>` blocks                                      | a copy of the text     | unchanged — a copy of the text          |
| Adopted global `<link rel="stylesheet">`                             | a copy of the `<link>` | unchanged — a copy of the `<link>`      |

How much that is depends on where you measure it. Fifty `<el-button>`s from element-library (one sheet of
8.9 kB) in an otherwise empty document:

|                  | HTML, uncompressed | HTML, gzip | Sheet, fetched once  |
| ---------------- | ------------------ | ---------- | -------------------- |
| Inline (default) | 499 kB             | 7.2 kB     | —                    |
| Link mode        | 59 kB              | 1.2 kB     | 8.9 kB (2.0 kB gzip) |

- **Over the wire**, compression takes most of the repetition away — the same text fifty times compresses
  well. A single page rarely gets much smaller to download.
- **Uncompressed** is what the server builds for every request, what an HTML cache stores and what the
  browser's parser reads: there every instance pays the full text (about 10 kB per button inline, about
  1.2 kB linked — most of that is the button's markup).
- **Across pages**, inline styles travel with every page again. A linked sheet is fetched once and cached for
  good; its URL changes when its text does.

Global CSS that many shadow components adopt is cheapest as a `<link rel="stylesheet">` in the document — the
renderer copies the source as it is, so an inline `<style>` is copied as text into every shadow root in both
modes.

## Link mode

Opt in with [`styleLinks`](/api/#stylelinks). Each shadow root then carries a `<link>` to one sheet per class
instead of the text, under the same `TAGNAME{index}` id:

```html
<el-button variant="primary">
  <template shadowrootmode="open">
    <link
      id="EL-BUTTON0"
      rel="stylesheet"
      href="/_element-styles/el-button.0.1oq1w5688ul.css"
    />
    <!-- … the button's rendered template … -->
  </template>
  Save
</el-button>
```

and the `<head>` gets one `<style>` that imports every linked sheet with a media condition that never matches:

```html
<style data-ejs-style-links>
  @import url("/_element-styles/el-button.0.1oq1w5688ul.css") not all;
</style>
```

The URL is `<path><tag>.<index>.<hash>.css` — the hash is one of the sheet's text, so the URL changes exactly
when the styles do.

None of the sheet's rules apply to the document, but the browser fetches the sheet and holds the first paint
for it like for any stylesheet in the `<head>`. The links in the shadow roots share that one request. Without
the line, Firefox would paint the page before the sheets of its shadow roots arrive — a flash of unstyled
components. With it, the page paints styled in Chrome, Safari and Firefox.

Something has to answer the sheet URLs. The request-time adapters ([Node](/frameworks/node),
[Astro](/frameworks/astro), [SvelteKit](/frameworks/sveltekit), [Nuxt](/frameworks/nuxt)) do, and
[`styleSheetResponse()`](/api/#stylesheetresponse-url-options) does it for a server of your own. Serving is
stateless: the URL names the tag and the style's index, and the sheet is built from the component's class —
by any process that has the same `resolve`, whether or not it rendered the page.

What stays inline, also in link mode:

- **An instance with styles of its own.** A sheet is the styles a class has without attributes or properties.
  An instance whose styles differ from that (a `styles()` that reads a property) keeps its `<style>`.
- **A fragment.** Without a `<head>` in the input there is no place for the import line, so nothing is linked.
- **Light-DOM components.** Their styles are already emitted once per document.
- **Prerendered pages** in Astro and Nuxt, where no server will answer the sheet URL later.
- **Adopted global styles** — see the table above.

Link mode never changes which rules an instance gets or in which order — only where their text lives. Its
caveats are listed under [Limitations](/reference/limitations).

## Theme tokens cross the boundary

CSS custom properties inherit through the shadow boundary, so theme tokens (`--el-*` custom properties on
`:root`) defined as global styles still apply inside every shadow component — even when a component adopts no
other global styles.

# What a render costs

Two things decide how long `renderToString` takes: how the renderer gets to the custom elements of a page,
and how often it runs a component's `template()`. The first follows the elements, not the size of the page.
The second can be taken off repeated elements with the opt-in [render cache](#the-render-cache).

## The numbers

`<el-button>` and `<el-input-field>` from element-library, median of 30 runs on one machine (Node 26). The
first column is what parsing the page and writing it back costs alone, without rendering anything — the
least a renderer pays that parses the whole page. The last column is a render that finds its elements in
the cache: the page was rendered before.

| Page                                   | Parse + serialise alone | Render  | Render with cache |
| -------------------------------------- | ----------------------- | ------- | ----------------- |
| 338 kB of markup, 12 buttons           | 23.1 ms                 | 2.9 ms  | 2.3 ms            |
| 338 kB of markup, no custom element    | 22.3 ms                 | 0.2 ms  | 0.2 ms            |
| 1 kB, 12 buttons                       | 0.04 ms                 | 0.7 ms  | 0.1 ms            |
| 12 kB, 200 buttons, all the same       | 0.2 ms                  | 10.4 ms | 1.2 ms            |
| 13 kB, 200 buttons with 200 labels     | 0.2 ms                  | 10.3 ms | 1.3 ms            |
| 5 kB, 60 input fields, no two the same | 0.05 ms                 | 3.7 ms  | 0.3 ms            |

Read it in two halves. On a large page with few elements the markup around them used to be the cost; it is
not any more. On a page of many elements the components are the cost, and the cache takes most of it.

The benchmark is in the repository — run it against your own components by editing its catalog:

```bash
npm run benchmark
```

## The cost follows the elements

The renderer does not parse the page. It reads through the text once, finds the custom elements, and parses
and renders each of them on its own — the outermost element a source resolves, with everything in it. What
it renders goes back into the text at the same place.

- **A page without a custom element is returned as it is**, after one test for a tag with a hyphen.
- **Everything outside of the rendered elements stays as you wrote it**, byte for byte: white space, the
  case of tag names, attribute quoting, markup a parser would repair. Only what the renderer adds comes on
  top — the state script before `</body>`, the import line of [link mode](/concepts/styles#link-mode) in the
  `<head>`.
- **The global styles a shadow component adopts** are read out of the same pass over the text.

The pass over the text follows the same rules as the parser that reads the elements, so both find the same
elements. Where they would not agree, or where a question needs the whole document, the renderer parses the
whole page for that render, as it did before — the output is right, only the cost is the old one:

| The page has…                                                                                    | Why the whole page is parsed                                 |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| a resolved custom element without an end tag                                                     | where it ends is the parser's call                           |
| a resolved custom element the parser reads differently than the text says (misnested tags in it) | the same                                                     |
| a `<head>` or `<body>` inside of a custom element                                                | the places the renderer writes to are inside of a render     |
| an `adoptGlobalStyles` selector that asks where a style is (`head > style`, `.theme style`)      | the answer needs the ancestors of the style, so the document |

A selector that only asks about the style itself (`style`, `link[rel~="stylesheet"]`, `[data-theme]`,
`#tokens`) needs no document and costs nothing extra.

## The render cache

A page of two hundred buttons runs the button's `template()` two hundred times, and the next request runs
it two hundred times again. With the render cache the renderer keeps what a component generated for one
input and uses it for every later element with the same input — in this render and in the ones after it.

```js
await renderToString(html, { resolve: catalog, cache: true });
```

It is **off by default**, and every [adapter](/api/#elementssr-options) takes the same option. The output
with the cache is the same as without it, byte for byte.

### What is kept

One entry holds what one component generates itself: the markup of its template. Nothing else of the page
is in it:

- **The elements nested in that markup are rendered every time the entry is used** — each through the cache
  on its own. So an entry never holds the state, the styles or the missing module of another component.
- **Styles are written every time**: the global styles a document has, inline or linked, a light-DOM style
  once per document, the overrides of a [`ComponentConfig`](/api/#componentconfig).
- **Slotted children are not part of it.** They stay where they are and are rendered as on any page.

An entry is found by:

| Part of the key                         | Note                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| the component class                     | not the tag name: two classes under one name never share an entry, one class under two names does                                       |
| the attributes, as written              | `<x-a b="1" c="2">` and `<x-a c="2" b="1">` are two entries                                                                             |
| the language of the document            | `<html lang>`, which components read as `document.documentElement.lang`                                                                 |
| whether `serializeState` is on          |                                                                                                                                         |
| the children of the element, as written | only for a component whose render reads them (`this.children`, `this.innerHTML`, `this.querySelector(…)` …) — the renderer notices that |

A component that only has a `<slot>` for its children is found whatever is in it: a card is rendered once
per set of attributes, not once per content.

### What never comes from the cache

| Never cached                                                                     | Why                                                                                            |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| any element, while a [`properties`](/api/#properties) provider is set            | its properties come from outside of the markup                                                 |
| a component with serialized state (`serializeState: true` and a non-empty state) | its `ejs:key` and its entry in the state script belong to one document                         |
| a component with a `Store` among its properties                                  | it renders what the store holds right now                                                      |
| a component that opted out                                                       | see [below](#opting-a-component-out)                                                           |
| a component that threw                                                           | it is reported in every render                                                                 |
| a render the renderer cannot write back as text unchanged                        | a `</template>` in the markup of a shadow component, a style of nothing but white space — rare |

All of these are rendered as without the cache. Nothing has to be configured for them.

### The one thing it assumes

A cached component must generate the same markup for the same class, attributes, children and document
language. That is how components are written anyway — and it is what hydration needs, since the browser
renders the same template again. A component that reads something else while it renders is the exception:
the time, a random number, a module-level counter, a global the server sets per request.

### Opting a component out

```js
class LiveClock extends TemplateElement {
  static cache = false;
}
```

Or, for a component you do not own, in its catalog entry — this wins over the class:

```js
resolve: {
  "x-live-clock": { component: LiveClock, cache: false },
}
```

### How much it holds

There is one cache per process (per isolate on a Worker runtime). It is bounded by the number of characters
it holds and drops what was used longest ago:

```js
cache: {
  maximumSize: 2_000_000;
}
```

The default is 8 000 000 characters — 8 to 16 MB of memory, depending on the characters. The cache is
shared by every render of the process, so the size is the one the latest render asked for; set the same
value everywhere.

### When it pays

- **Pages that repeat elements** — lists, grids, forms, navigation. Also across requests: the second request
  for a page finds what the first one rendered.
- **Templates with elements of their own.** Without the cache a render with nested tags that are not in the
  page itself takes more than one pass, and every pass renders again; with it the later passes are lookups.
- **Not** where the input of every element differs from request to request — an attribute with a
  timestamp or a user's name on every element. Nothing is found then, and every render pays for a key and
  an entry on top.

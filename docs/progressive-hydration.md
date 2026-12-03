# Progressive hydration

With SSR in place, most components are visually and functionally **complete** after the server render —
their JS never needs to load. Only the genuinely interactive ones (accordions, sliders, modals, forms) need
client code, and few of those need it _immediately_. Progressive hydration is the package's answer, in two
halves:

1. **A per-component `loading` declaration**, stamped by the renderer as an `ejs-loading` attribute on each
   host element in the SSR output.
2. **A client autoloader** (`…/autoloader`) that discovers undefined custom elements and acts on the
   attribute — never loading `server` components, loading `client` ones immediately, and deferring
   `hydrate:` ones until their trigger fires.

The vocabulary follows the community
[Progressive Hydration Protocol proposal](https://github.com/webcomponents-cg/community-protocols/issues/30)
(`server` | `client` | `hydrate:<trigger>`), so the declarations stay compatible if it ever standardizes.

## Loading states

| Value                    | Meaning                                                                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client` (default)       | Load and define immediately — today's behavior for every component.                                                                                                         |
| `server`                 | The SSR output **is** the output: ship no JS for this tag. For purely presentational components.                                                                            |
| `hydrate:onIdle`         | Load when the main thread is idle (`requestIdleCallback`; timeout fallback where unsupported).                                                                              |
| `hydrate:onVisible`      | Load when an instance scrolls into view (one shared `IntersectionObserver`).                                                                                                |
| `hydrate:onDelay(ms)`    | Load after a timeout, e.g. `hydrate:onDelay(2000)`.                                                                                                                         |
| `hydrate:onMedia(query)` | Load when the media query matches (now or later), e.g. `hydrate:onMedia((min-width: 1024px))`. Pass a full, valid media query — an invalid one warns and loads immediately. |

Deliberately out of scope for now: `&&` / `||` trigger combinators and `hydrate:onInteraction` with event
replay (capture/redispatch is the hairy part; the four base triggers cover the practical cases).

## Declaring a loading strategy

Three places, most specific wins — **HTML attribute > `ComponentConfig` > `static loading`** (no
declaration = `client`):

**On the component class** — readable without instantiation:

```js
import { TemplateElement, html } from "@webtides/element-js";

export default class ImageGallery extends TemplateElement {
  static loading = "hydrate:onVisible";
  // …
}
```

**From outside, per catalog entry** — a [`ComponentConfig`](/api/#componentconfig)'s `loading` field, for
components you don't own (the same philosophy as `exclude` and `adoptGlobalStyles`):

```js
const catalog = {
  "el-accordion-group": {
    component: () => import("./el-accordion-group.js"),
    loading: "hydrate:onVisible",
  },
  "el-footer-nav": { component: ElFooterNav, loading: "server" },
};
```

**Per element, in the authored HTML** — an `ejs-loading` attribute in the source markup always wins, so one
above-the-fold instance can opt out of its class's deferral:

```html
<image-gallery ejs-loading="client">…</image-gallery>
```

### What the renderer does

Exactly one thing: when a rendered component carries a declaration, the host element is stamped with
`ejs-loading="<value>"` — unless the source markup already has the attribute. That's it. The attribute is
**advisory**: triggers are client territory, and consumers with fallback modes may override or ignore it
(see the `eager` gate below). No declaration → no attribute. This adds no render option — the declaration
travels with the component through `resolve`.

An invalid declared value (not `server` / `client` / `hydrate:<anything>`) is isolated like a
[resolve failure](/api/#onerror): the tag's elements are left untouched and the error reports through
`onError`. The trigger itself is _not_ validated server-side — the autoloader owns trigger vocabulary and
fails open on unknown ones.

## The autoloader

The client mirror of `resolve`: [`autoload`](/api/#autoload-options) takes the **same catalog** the server
uses — the generated catalog file, raw `import.meta.glob()` output, a hand-written map — so the tag→module
knowledge lives once.

```js
// client entry
import { autoload } from "@webtides/element-js-ssr-renderer/autoloader";

autoload({
  resolve: import.meta.glob("./components/*.js"),
  // Fallback gate: a page rendered WITHOUT SSR carries no ejs-loading attributes
  // and nothing is pre-rendered — everything must load immediately.
  eager: !document.documentElement.hasAttribute("data-ssr"),
});
```

It discovers the catalog's tags on the page (initial scan + `MutationObserver` for later-inserted markup),
reads each element's `ejs-loading` (missing = `client`), and loads each tag at most once — the first trigger
of any instance wins, and `customElements.define` upgrades all instances at once. Loading is all it does:
the elements already stand fully rendered as Declarative Shadow DOM, so element-js hydrates them on upgrade
by itself.

### The `eager` gate

`ejs-loading` describes what a **server-rendered** page needs. A page rendered client-side — your CMS's
fallback mode when the SSR service is down, a static preview — needs _everything_, immediately, including
`server`-declared components. The autoloader can't know which case it's in, so the signal stays yours:
stamp a page-level marker when SSR actually ran, and pass its absence as `eager`.

The marker is one [`post` transform](/api/#transforms) away on the server:

```js
transforms: {
  post: (html, context) =>
    context.tags.resolved.length > 0 ? html.replace("<html", "<html data-ssr") : html,
},
```

Neither the marker's name (`data-ssr` is a recipe, on a standard element where `data-*` is the correct
convention) nor the gate logic is baked into the autoloader — `eager` is just a boolean you compute.

### Elements the client inserts

Everything above is about server-rendered markup: the element stands rendered as Declarative Shadow DOM,
and its definition only makes it work. An element the **client** creates is different — a framework
inserts it after a client-side navigation, or a script calls `document.createElement()`. It has no shadow
root, and the autoloader starts loading its module only when it sees the element. Until
`customElements.define()` has run, the browser treats it as an unknown element, and its children are
ordinary content of the page: they have a box, take a click and the focus, and a test tool finds them.

That time is as long as loading the module takes — a network round trip at best, more on a slow connection
or on a development server that serves every module by itself. For most components it is a moment of
unstyled content. For a component that **hides** what is in it — a closed dialog, a drawer with a menu —
it is content that should not be in the page at all: a second "Log out" next to the one in the sidebar.

The autoloader cannot know which tags hide their content, so closing that time is up to the page (or to
the library the components come from). There are two ways, and they combine.

**Load the definition ahead.** `autoload()` returns `load(tag)`, which loads and defines a tag without an
element of it in the page. Call it for the tags a later navigation brings — right away, or when that
navigation becomes likely:

```js
const { load } = autoload({ resolve: catalog });

// The dialog and the drawer only arrive with a navigation on the client.
load("el-dialog");
load("el-drawer");
```

`load()` loads each tag at most once, does not look at `ejs-loading`, and resolves when the tag is defined
— `await` it before the insert where the insert is yours.

**Hide the element until it is defined.** A rule in the page's stylesheet, for the tags that hide their
content and for no others:

```css
el-dialog:not(:defined),
el-drawer:not(:defined) {
  display: none;
}
```

The rule matches a **server-rendered** element too, until its definition has loaded, and hides what the
server rendered for that long. For a closed dialog that changes nothing. Keep it away from two kinds of
tags: one declared `server` is never defined and would stay hidden, and one declared `hydrate:onVisible`
has no box while hidden, never comes into view and so never loads.

Neither way covers the last frame. element-js attaches the shadow root of an element the client created in
the animation frame after it has connected, so a _defined_ element still shows its children until then
([element-js#203](https://github.com/webtides/element-js/issues/203)). A component that shows nothing
while it is closed can close that frame itself, by attaching an empty shadow root when it connects —
the dialog and the drawer of `@webtides/element-library` do
([element-library#216](https://github.com/webtides/element-library/issues/216)).

## Typed declarations

The autoloader subpath exports a `Loading` type (template-literal typed), so `static loading` gets code
completion and typo checking in JS via JSDoc:

```js
export default class ImageGallery extends TemplateElement {
  /** @type {import("@webtides/element-js-ssr-renderer/autoloader").Loading} */
  static loading = "hydrate:onVisible";
}
```

The fixed values complete; the parameterized ones (`hydrate:onDelay(…)`, `hydrate:onMedia(…)`) validate
their shape.

## Interplay with other features

- **`serializeState`** — a `hydrate:` component upgrades late but hydrates from the DSD markup and its
  `ejs:key` state like any other; provider-seeded properties on hydrating components still need
  [`serializeState: true`](/api/#properties).
- **`exclude`** — `exclude` is the _server-side_ opt-out (never import/render on the server);
  `loading: 'server'` is the _client-side_ opt-out (never load in the browser). A purely decorative
  component wants `loading: 'server'`; a client-only overlay wants `exclude`.
- **Errors** — a component whose SSR render failed still gets its declared attribute stamped: its JS loads
  per declaration and the element client-renders on upgrade, which is exactly the fallback story.

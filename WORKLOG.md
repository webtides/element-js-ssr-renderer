# Worklog

Append-only log of significant project changes. **Newest entries at the top.**

## Conventions

- **One entry per significant change.** Skip trivia (typos, formatting, no-op refactors, routine dependency bumps).
- **Format:**

  ```
  ## YYYY-MM-DD — <short title>
  **Tasks:** T-001, T-002.1   <!-- or "—" if no task ref -->

  - one-line summary of what changed and why
  - one-line summary
  ```

- Reference task IDs from `TASKS.md` so each change traces back to its task.
- **Never edit past entries.** If something needs correction, append a follow-up entry referencing the original date.
- Keep entries terse — this is a log, not a narrative.

---

## 2026-12-03 — node-html-parser from 7.1.0

**Tasks:** T-038

- The dependency range goes from `^7.0.1` to `^7.1.0`. The styles for an `adoptGlobalStyles` selector are picked with `HTMLElement.matches()` (since T-005), and the parser has that method since 7.1.0 only — checked in the packages of 7.0.1, 7.0.2 and 7.1.0. A consumer whose lockfile held 7.0.x got `node.matches is not a function` for such a selector. Found while reading the three versions for T-036.
- `package-lock.json`: the range in the root entry is edited by hand, the resolved version was 7.1.0 already (the trap in the 2026-11-17 entry). `npm ci`, `npm test` and `npm run docs:build` replayed in a `node:22` linux/amd64 container.
- The range now holds one released version, 7.1.0 — the one the scan's tokenizer pattern (T-036) is tested against.

## 2026-12-03 — Render cost follows the elements; opt-in render cache (issues #16, #17)

**Tasks:** T-035, T-036, T-037

- Maintainer decision on 2026-12-03: both issues go into 0.5.0, in the order benchmark → #16 → #17, and the cache is off by default.
- T-035: `npm run benchmark` (`benchmark/render.js`), six cases with element-library's button and input field, median of 30 runs. It showed two separate costs: the page (parse + serialise of 338 kB is 23 ms, and a render did it twice) and the components (about 50 µs per button, most of it parsing the generated template).
- T-036 (GH issue #16): a pass no longer parses the document. One scan per render with the parser's own tokenizer pattern (`src/scan-document.js`) finds the custom-element tags, the global style sources and where `<head>` and `<body>` end; per pass the outermost resolved elements are parsed one by one, rendered with the unchanged `transformNode`, and put back into the text. A page without a hyphenated tag is returned after one regular-expression test.
- Safety net instead of a second parser: every region is checked against node-html-parser (exactly one element of that name, from the first character to the last — the parser sets the end of a range only where it finds the closing tag). Anything else falls back to the previous code, a parse of the whole document: an element without an end tag or with misnested tags in it, a `<head>`/`<body>` or an insert position inside of a rendered element, an `adoptGlobalStyles` selector that asks where a source sits (a selector of tag, id, classes and attributes is answered without the document). A class that needed the document once is remembered, so its pages are parsed as a whole right away.
- Behaviour that changed with T-036: markup outside of the rendered elements comes back byte for byte (before: as the parser wrote it, with what it repaired); a property provider's `node` has no ancestors outside of the outermost resolved element; with `styleLinks`, a `<head>` without an end tag keeps the styles inline. `adoptGlobalStyles` selectors with ancestors keep working, through the fallback.
- The scan's pattern is a copy of the parser's. A test holds it against the installed parser, and it is the same in 7.0.1, 7.0.2 and 7.1.0 — the whole `^7.0.1` range today.
- T-037 (GH issue #17): opt-in render cache, `cache: true | { maximumSize }` on `renderToString` and all six adapters. An entry holds only what a component generates itself — the markup of its template as the parser writes it back, nested custom elements not rendered. Nested elements, slotted children and all style tags are worked out each time an entry is used, so nothing of another component, of the document's styles, of link mode or of state is in an entry, and the output is byte for byte the output without the cache.
- Key: class (a number per class, not the tag name), attributes as written, `<html lang>`, the `serializeState` flag — and the children only for a component whose render reads them, which the node-backed getters report. A component that only slots its children is found whatever is in it.
- Never cached, without configuration: any element while a `properties` provider is set, a component with serialized state, a component with a `Store` among its properties, a component that threw, a render that would differ as text. Opt-out for a component that reads outside state: `static cache = false`, or `cache: false` on its `ComponentConfig` (wins over the class).
- Store (`src/render-cache.js`): one map per process, least recently used out first, bounded by characters (default 8 000 000). Keys and markup are copied before they are stored — a piece cut out of a page would keep the whole page in memory.
- Measured on one machine (Node 26), before → after → after with a warm cache: 338 kB page with 12 buttons 52.9 → 2.9 → 2.3 ms; 338 kB without elements 25.1 → 0.2 → 0.2 ms; small page with 12 buttons 0.78 → 0.70 → 0.11 ms; 200 equal buttons 10.8 → 10.4 → 1.2 ms; 200 buttons with 200 labels 11.8 → 10.3 → 1.3 ms; 60 input fields 3.8 → 3.7 → 0.3 ms.
- Noted, not changed: every pass of the fixpoint renders from the input again, so a component whose template has tags that are not in the page is rendered once per pass. The cache turns the later passes into lookups.
- +80 tests (suite at 316): `test/scan-document.test.js` (16), `test/render-ranges.test.js` (27), `test/render-cache.test.js` (37); the TypeScript consumer fixture covers `RenderCache`, `cache` on every adapter and on `ComponentConfig`.
- Verified beyond the suite: the whole suite once with the parse of the whole document forced (only the five tests that pin byte identity differ) and once with the cache forced on (only the three tests that need a render without the cache and one fixture component that counts its instances on purpose differ); `npm run docs:build` clean.
- Docs: new page `docs/concepts/performance.md` ("What a render costs", in the sidebar), `cache` and `ComponentConfig.cache` in the API reference, the provider's `node` under `properties`, two bullets under Limitations, a section in `README.md`.

## 2026-12-03 — Docs: client-inserted elements and the autoloader, the shim as a browser (issues #18, #14)

**Tasks:** T-033, T-034

- GH issue #18: an element the client inserts has no server-rendered shadow root and shows its children until the autoloader has loaded and defined its tag. New section "Elements the client inserts" in `docs/progressive-hydration.md`: `load(tag)` ahead of the first element, or a `:not(:defined)` rule for the tags that hide their content. The rule also matches server-rendered elements until they are defined, so it is wrong for `server` tags (never defined) and for `hydrate:onVisible` (checked in Chromium 156: an element with `display: none` reports `isIntersecting: false`, so it never loads). The frame between definition and first render stays with element-js (webtides/element-js#203).
- No `preload` option: `load()` already defines a tag without an element of it in the page. Two tests pin that, and that `load()` does not look at `ejs-loading`.
- GH issue #14: with the shim loaded, `window`, `window.document` and `navigator` are defined for the whole process, and a server-side SDK that refuses to run in a browser refuses on the server. Documented in `README.md`, `docs/guide/installation.md` ("The process looks like a browser") and `docs/reference/limitations.md`, with the remedy: the SDK's own `dangerouslyAllowBrowser: true` (same name in `@anthropic-ai/sdk` and `openai`, read from their sources), in code only the server loads. A test pins the effect.
- Decision: the globals are not limited to a render. Component modules evaluate `extends HTMLElement` and `window` checks when they are imported, so the issue is closed through its documentation criterion.

## 2026-12-03 — Link mode: shadow styles by reference (T-032, issue #15)

**Tasks:** T-031, T-032.1, T-032.2, T-032.3

- GH issue #15: a server-rendered page carried a shadow component's styles once per instance. New opt-in `styleLinks` option (`true` | `{ path }`, default path `/_element-styles/`): every shadow root gets `<link id="TAGNAME{index}" rel="stylesheet">` to one sheet per class, and the `<head>` one `<style data-ejs-style-links>` with an `@import url("…") not all;` line per sheet. The condition never matches, so the sheets do not style the document, but every engine loads them before the first paint — that covers Firefox, which does not wait for a `<link>` in a declarative shadow root. Inline stays the default.
- Renderer-only: no change in element-js, no new dependency, no minifier (maintainer decisions on 2026-12-03: the CSS is served as the component wrote it; core plus the request-time adapters first).
- Sheets are stateless: URL `<path><tag>.<index>.<hash>.css` (`.ssr<index>.` for injected `ComponentConfig` styles), text read once per class from a reference instance (`new Constructor()`), hash = cyrb53 of the text (synchronous, because the render passes are). `styleSheetResponse(url, options)` answers from `resolve` alone — `immutable` on a matching hash, the current text with `no-cache` on a mismatch (deployment skew), `undefined` for everything else.
- Conservative fallbacks, all to inline: an instance whose styles differ from its class, input without a `<head>`, a class whose reference instance cannot be built, prerendered pages in Astro and Nuxt. Light-DOM components and adopted global styles are untouched.
- Adapters: `./node`, `./astro` and `./sveltekit` answer the sheet requests themselves; `./nuxt` got a second export `elementStyleSheets` for a Nitro route (`render:response` never sees those requests; a route handler returning `undefined` ends as a 204, so it answers an unknown sheet with a 404). `./vite` and `./eleventy` throw at setup when `styleLinks` is set — writing the sheets as files is T-032.4.
- T-031: the suite now runs against element-js 1.3.1 (devDependency `^1.3.1`; lockfile entry edited by hand, peer range unchanged). 1.3.x adopts a component's sheets on the first render also into a declarative shadow root, so a hydrated instance has its rules twice — in both modes, tracked upstream as webtides/element-js#205. In link mode element-js' copy of the import `<style>` stays empty and costs one Chrome console warning per page.
- Lockfile check (see the trap in the 2026-11-17 entry): `npm ci`, `npm test` and `npm run docs:build` replayed in a `node:22` linux/amd64 container (npm 10.9.9) — lockfile in sync, 233 green, docs build clean.
- +47 tests (suite at 233): `test/style-links.test.js` (26) and a "link mode" block per adapter; the TypeScript consumer fixture covers `styleSheetResponse`, `elementStyleSheets` and `StyleLinks`.
- Verified beyond the suite: the four example apps with link mode switched on (Express; Astro 5 with `@astrojs/node`; SvelteKit 2 with adapter-node; Nuxt 3 / Nitro — the last three also with a prerendered page), and real browsers — Chrome 157, Firefox 162 and Safari 27 (iOS simulator), each with element-js 1.3.1 and 1.2.11: no unstyled frame with the sheet delayed by 300 ms, one request per sheet, identical computed styles before and after hydration, the same inner nodes afterwards (hydrated, not re-rendered).
- Measured for the docs: fifty element-library buttons are 499 kB of HTML inline and 59 kB linked; gzipped 7.2 kB and 1.2 kB, plus the 8.9 kB sheet (2.0 kB gzipped) once. The transfer saving on a single page is small — the gain is the uncompressed HTML (server, caches, parser) and a sheet that is cached across pages.
- Leftovers, documented under Limitations: the first paint relies on observed, unspecified browser behaviour; no nonce option for the import `<style>`; a relative `url(…)` resolves against the sheet's URL; global inline `<style>` blocks are still copied into every shadow root.

## 2026-11-17 — Release 0.4.1

**Tasks:** T-030

- Released 0.4.1: TypeScript declarations for every subpath export (#13). Patch release — no runtime change.
- Same flow as 0.4.0: version bump on `main`, tag `v0.4.1` — `npm-publish.yml` tests, publishes via OIDC trusted publishing, creates the GitHub Release. First release whose tarball contains build output (`types/`, generated by `prepack`).

## 2026-11-17 — TypeScript declarations for every subpath export (T-030, issue #13)

**Tasks:** T-030

- Fixed GH issue #13: the package shipped no `.d.ts`, so strict TypeScript consumers got `TS7016` (implicit `any`) on every subpath. Declarations are now generated from the JSDoc (`tsc --allowJs --emitDeclarationOnly`, `tsconfig.json` → `types/`), built on `prepack`, shipped via `files`, gitignored (`/types/`, root-anchored — an unanchored `types/` would also swallow `test/fixtures/types/`) — the same mechanics as `@webtides/element-library`. Every `exports` entry is now `{ types, default }`.
- `src/index.js` re-exports the public option types (`Catalog`, `ComponentConfig`, `PropertyProvider`, `PageTransform`, `PageTransformContext`) via `@typedef`. `Catalog` switched from `Object<string, …>` to `Record<string, …>`: TypeScript 6 still resolves the legacy form, TypeScript 7 emits it verbatim (`TS2315`, silently `any` under `skipLibCheck`).
- `typescript@^6.0.3` devDependency (parity with element-library; pure JavaScript, no per-platform binaries in the lockfile). Deliberately not done: tightening the SvelteKit adapter's return type to `import('@sveltejs/kit').Handle` — the structural type is assignable to `Handle` in SvelteKit 2 and 3 without a type dependency.
- +2 tests (`test/types.test.js`, suite at 186): every export pairs with an existing declaration, and a strict consumer fixture (`moduleResolution: bundler`, `skipLibCheck: false`) imports all ten subpaths by package name, with `@ts-expect-error` cases guarding against a silent degrade to `any`. Also verified against the packed tarball in a fresh project (0.4.0 reproduces `TS7016`, the new tarball is clean) and against the `Handle` type of SvelteKit 2.70 and 3.3.
- Lockfile trap, again (see 2026-09-01): a local `npm install` with npm 11 prunes Vite 8's optional peer `esbuild@0.28.2` from `package-lock.json`, which `npm ci` under npm 10 (Node 22, the CI test job) rejects as out of sync. The `typescript` entry was therefore added to the existing lockfile without re-resolving; both CI jobs were replayed in a `node:22` linux/amd64 container before release.

## 2026-09-01 — Release 0.4.0

**Tasks:** T-009, T-029

- Released 0.4.0: the last two production-integration issues (#7, #8) — async property provider + progressive hydration (loading declarations, `ejs-loading`, the `./autoloader` subpath).
- Same flow as 0.3.0: version bump on `main`, tag `v0.4.0` — `npm-publish.yml` tests, publishes via OIDC trusted publishing, creates the GitHub Release.

## 2026-09-01 — Progressive hydration: loading declaration + autoloader (T-029, issue #8)

**Tasks:** T-029

- Fixed GH issue #8: components declare `static loading = 'server' | 'client' | 'hydrate:<trigger>'` (or a `loading` field on `ComponentConfig`, which wins); the renderer stamps it as the advisory `ejs-loading` attribute on each host element — a hand-authored attribute in the source markup always wins. No declaration → no attribute. Invalid values isolated via the resolve-error channel; the attribute is kept out of the property merge/serialized state.
- New `./autoloader` subpath (client code, zero dependencies): `autoload({ resolve, eager?, root? })` — the client mirror of `resolve`, same Catalog shapes. Discovers catalog tags (scan + MutationObserver), loads each tag at most once, skips `server`, defines `client` immediately, defers `hydrate:onIdle | onVisible | onDelay(ms) | onMedia(query)`; unknown values and invalid media queries fail open (warn + load). `eager: true` = non-SSR fallback (loads everything, `server` included); the `data-ssr` gate stays a consumer recipe. Exports a template-literal `Loading` typedef for typed declarations.
- Deliberately deferred: `&&`/`||` trigger combinators and `onInteraction` with event replay.
- +29 tests (9 renderer, 20 autoloader — new happy-dom test environment for client code; happy-dom devDep), suite at 184. Docs: new "Progressive hydration" page, API `autoload` section + ComponentConfig `loading` + completed subpath table, limitations (v1 trigger scope, stale roadmap entries removed), README.

## 2026-09-01 — Async property provider (T-009, issue #7)

**Tasks:** T-009

- Fixed GH issue #7: `properties: ({ tag, node, context }) => object | Promise<object>` on `renderToString` + all six adapters — seed server-fetched properties before render, merged `defaults < provider < attributes`. Single-object argument so the shape grows without signature breaks.
- New opaque `context` option, set by every adapter to its native per-request object (`APIContext` / `RequestEvent` / `H3Event` / `{ request, response }` / `this.page` / Vite's `transformIndexHtml` context) — deliberately no `context` option on the adapters themselves.
- Render passes stay synchronous (preserves the T-026 lang guarantee): instances keyed by tag + parsed markup, provider calls run in parallel between passes interleaved with resolution; identical instances share one call; components in generated templates get provided via the fixpoint. New `MAXIMUM_PASSES` guard fails non-deterministic templates loudly instead of hanging.
- Failures isolated like a throwing `template()` (element untouched, `onError` once per tag, own default report); non-object returns throw loudly. Sidecar `<tag>.properties.js` documented as a provider recipe (Node + `import.meta.glob` variants). +20 tests (suite at 155); docs API (`properties` section) + limitations.
- Also: new project-wide naming convention (no abbreviated identifiers) — renamed `ctx`/`mod`/`props` across source, tests, docs; recorded in `CLAUDE.md`.

## 2026-09-01 — Release 0.3.0

**Tasks:** T-025, T-026, T-027, T-028

- Released 0.3.0: the second wave of production-integration issues (#9–#12) — resolver failure isolation, `<html lang>` adoption, `lockdownFetch`, page-level transform pipeline.
- Same flow as 0.2.0: version bump on `main`, tag `v0.3.0` — `npm-publish.yml` tests, publishes via OIDC trusted publishing, creates the GitHub Release.

## 2026-09-01 — Page-level transform pipeline (T-028, issue #12)

**Tasks:** T-028

- Fixed GH issue #12: `transforms: { pre?, post? }` on `renderToString` and all six adapters — the canonical shape for the page-level HTML glue every integration wraps around the render (strip cloaking, extract config, inline sprites, stamp markers). Transform = `(html, ctx) => string | Promise<string>`, array order, single function also accepted; `pre` once before the fixpoint, `post` once on the converged output.
- `ctx` shared per render; the renderer sets `ctx.tags = { resolved, unresolved, excluded, failed }` before the first `post` transform — the issue's "renderer could expose its own info", shipped directly.
- Loud by design: throwing transform fails the render; non-string return throws naming the transform; unknown keys (typo'd `posts`) throw. String in/string out, no AST promise.
- Adapter forwarding is the real payoff — consumers don't control the render call site there. +8 tests (suite at 135); docs: API `transforms` section + options/adapter signatures.

## 2026-09-01 — `lockdownFetch`: opt-in network egress lockdown (T-027, issue #11)

**Tasks:** T-027

- Fixed GH issue #11: `lockdownFetch({ allowOrigins?, onBlocked? })`, exported from `…/dom-shim`, locks global `fetch` to an origin allowlist (no-arg = block everything) before any request leaves the process — SSRF surface and render-path latency from browser-minded component fetches.
- Beyond the issue: blocked calls reject on a pre-handled promise (`code: "SSR_FETCH_BLOCKED"`), so fire-and-forget fetches never become unhandled rejections while awaiting callers still fail fast; relative URLs blocked; invalid allowlist entries throw at setup; repeated calls replace (never stack); `restore()` returned.
- Deliberately opt-in (importing the shim alone changes nothing); the issue's "block by default?" question left open for a later, possibly-breaking revisit.
- +9 tests (suite at 127); docs: API `lockdownFetch` section + subpath table, installation shim section.

## 2026-09-01 — Adopt `<html lang>` during render (T-026, issue #10)

**Tasks:** T-026

- Fixed GH issue #10: each transform pass sets the input's `<html lang>` on the shim's `documentElement` (read from the parsed tree, not the issue's regex), so lang-dependent components (`Intl`, i18n) render the page's language instead of the `'en'` default; `renderToString` restores the previous value in a `finally`.
- Per-pass (synchronous) placement means interleaved concurrent renders each see their own value; inputs without the attribute keep the current value, so pre-setting the shim value stays the consumer default mechanism — no new option.
- Shim document now carries a `Symbol.for("element-js-ssr-renderer:dom-shim")` marker; only a marked (own) document is ever mutated — real DOMs stay untouched.
- +4 tests (suite at 118); docs: installation shim section, limitations bullet.

## 2026-09-01 — Resolver failure isolation (T-025, issue #9)

**Tasks:** T-025

- Fixed GH issue #9: a rejected `resolve()` — a lazy loader whose dynamic import fails, a throwing resolver function, an invalid `ComponentConfig` — no longer fails whole-page `renderToString`. The tag's elements are left untouched (like unresolved), siblings render; the fixpoint loop's per-tag resolution is try/caught and failed tags stay in `attempted`, so no retry/loop.
- Deviation from the issue's `onResolveError` alternative: resolve failures report through the existing `onError(tag, error)` channel (existing consumer logging covers them automatically); only the default report differs, noting a resolve failure hits every page with the tag. `onUnresolved` is not called for such tags; fail-fast remains rethrow-from-`onError`.
- The invalid-ComponentConfig `TypeError` is now isolated too (same "resolution broken" class) — its test flipped from expects-reject to expects-isolated.
- +6 tests (suite at 114); docs: API `onError` section, limitations bullet.

## 2026-08-28 — Release 0.2.0

**Tasks:** T-019, T-020, T-021, T-022, T-023, T-024

- Released 0.2.0: all six issues from the first production integrations (#1–#6) in one minor release; added `CHANGELOG.md` (also back-filling 0.1.0).
- Release flow: version bump on `main`, tag `v0.2.0` — the `npm-publish.yml` workflow tests, publishes to npm via OIDC trusted publishing, and creates the GitHub Release with generated notes.

## 2026-08-28 — Catalog generator: recursive mode + `tag` hook (T-024, issue #5)

**Tasks:** T-024

- Fixed GH issue #5's two gaps in directory mode: `recursive: true` (CLI `-r`/`--recursive`) walks nested layouts (`components/<name>/<name>.js`; sorted deterministic, dot-dirs and `node_modules` skipped), and a programmatic `tag(entry)` hook overrides the basename→tag convention per file — for projects registering via `defineElement('mb-icon', Icon)` in `icon.js`.
- The hook receives `{ path, relativePath, basename, source }` (`source` is a lazy read) and returns a tag, `string[]`, `[]` to skip the file, or `null` to fall back to the convention. Returned tags are validated (lower-case, hyphenated); invalid ones are skipped with a warning — loud, never silent.
- Deliberate deviation from the issue: no built-in `defineElement()` regex scan — the heuristic stays out of the core and becomes a documented one-line userland hook over `entry.source`, keeping the generator deterministic.
- +7 tests (suite at 108); docs: resolving-components "Nested folders and tags that don't match the filename" section, API CLI flag table.

## 2026-08-28 — `exclude` option: client-only tags declared from outside (T-023, issue #2)

**Tasks:** T-023

- Fixed GH issue #2, but not with the proposed `static ssrDisabled` class flag: where a component renders is its environment's decision, not the component's — so the declaration lives in the render options instead. `renderToString` and all six adapters accept `exclude: string[] | ((tag) => boolean)`.
- Excluded tags are unresolved-by-choice: element untouched, no `onUnresolved`, and — the advantage the class flag could never have — the filter runs **before** resolution, so the module is never imported on the server (a flag is only readable after the import; module-scope side effects of client-only components never run).
- Lists match case-insensitively; predicates receive the lower-cased tag. +5 tests (suite at 101); docs: API `exclude` section, `onUnresolved` now points client-only cases at it.

## 2026-08-28 — Broader dom-shim browser-API coverage (T-022, issue #6)

**Tasks:** T-022

- Fixed GH issue #6: importing real-world component libraries on the server no longer requires a hand-rolled stub file — the dom-shim now covers the browser APIs component/vendor modules commonly touch at module scope or in constructors: `window` alias, `matchMedia`, the three observers, `requestAnimationFrame`/`cancelAnimationFrame`, `CSSStyleSheet`, `localStorage`/`sessionStorage`, `navigator`, `location`, global event methods, and a wider `document` surface (queries, `createTextNode`, `documentElement`, `head`, `adoptedStyleSheets`, events).
- Everything is inert and `??=`-guarded: real DOM environments (browser, happy-dom, jsdom) and newer Node globals (`navigator`) are never overridden; `window ??= globalThis` is installed last so `typeof window` browser-detection paths land on the stubs instead of ReferenceErrors.
- Deliberate deviation from the issue: `requestAnimationFrame` is a **no-op**, not `setTimeout(cb, 0)` — element-js batches `update()` behind rAF, so an executing stub would run deferred updates against the shim after the response, surfacing errors as uncaught exceptions outside T-020's per-component isolation. SSR reads `template()` synchronously and never awaits a frame.
- New `test/dom-shim.test.js` (+9 tests, suite at 96), including a render test proving rAF callbacks never fire during SSR; docs: installation (shim coverage note) + limitations.

## 2026-08-28 — ComponentConfig resolve values (T-021, issue #4)

**Tasks:** T-021

- Fixed GH issue #4: consumers no longer need to subclass components and poke element-js internals (`_styles`/`_options`) to bake build-time per-component CSS into DSD templates or override `adoptGlobalStyles` at render time. A Catalog value (or resolver-fn return) may now be a **`ComponentConfig`**: `{ component, styles?, adoptGlobalStyles? }` — the issue's preferred variant 1 (declarative) over the `prepareInstance` hook, which would still leak the internals contract.
- Key is `component`, deliberately not the issue's proposed `constructor`: every plain object resolves `constructor` through its prototype chain (→ `Object`), so detection — and a forgotten key — would be ambiguous. Detection uses `Object.hasOwn`.
- Injected `styles` are emitted ahead of the component's own styles (shadow: after adopted globals inside the DSD template; light DOM: inlined, de-duped document-wide) under a **renderer-owned `TAGNAME-SSR{index}` id-space** — a naive prepend into `_styles` (the issue's workaround) would shift element-js' `TAGNAME{index}` hydration ids and break client-side style de-dup.
- Lazy `component` loaders are cached per tag like bare loader values; a `component` that doesn't resolve to an element class throws a `TypeError` naming the tag (a programming error, not isolated by T-020's render-error handling).
- +7 tests (`ComponentConfig resolve values`); suite green at **87**. Docs: API reference `ComponentConfig` type section + Catalog updates, resolving-components "Per-component SSR overrides" section.

## 2026-08-28 — Per-component error isolation (T-020, issue #3)

**Tasks:** T-020

- Fixed GH issue #3: one component throwing in its constructor / `properties()` / `template()` / `serializeState()` no longer fails (or corrupts) the whole `renderToString` — the failing element is left **untouched**, exactly like an unresolved tag: authored markup survives, siblings and nested custom elements still pre-render, and the element can still hydrate client-side. (Strictly better than the issue's production workaround, which rendered the failing component empty.)
- New `onError(tag, error)` option mirroring `onUnresolved`, threaded through all six adapters (astro/nuxt/sveltekit/node/vite/eleventy + transform-response JSDoc). Errors are collected per transform pass and reported once per distinct tag after the resolution fixpoint converges.
- Deviations from the issue's proposal, on purpose: no `isolateErrors` opt-in flag — isolation is always on, and fail-fast is a rethrow from your own `onError`; and the default reporter is `console.error` **not** dev-gated (unlike the unresolved warning) — with the element silently unrendered, a log line is a production page's only trace.
- +6 tests (`per-component error isolation`: untouched element + healthy siblings, properties/constructor variants, nested elements inside a failing one, once-per-tag hook, prod-visible default logging, rethrow fail-fast); suite green at **80**. Docs: API reference `onError` section + option rows, limitations note.

## 2026-08-28 — Light-DOM introspection during SSR (T-019, issue #1)

**Tasks:** T-019

- Fixed GH issue #1: `renderComponent` constructed the instance with no connection to the parsed node, so any `template()` deriving markup from its authored light DOM (`this.children`, `this.innerHTML`, `this.querySelector(…)`, `this.getAttribute(…)`) rendered differently on the server than in the browser.
- `transformNode` now passes the node-html-parser element into `renderComponent`, and a new `backWithNode()` backs the instance's DOM-introspection surface with it: `children`/`childNodes`/`childElementCount`/`firstElementChild`/`lastElementChild`, `innerHTML`/`textContent` (getters), `querySelector(All)`, `getAttribute` (normalized to `null`)/`hasAttribute`.
- Adapted, not copied, from the issue's production patch: the backing installs **before** `properties()` runs (in the browser, properties are collected at upgrade time with children/attributes present), `hasAttribute` delegates directly instead of via `getAttribute != null`, and `childNodes`/`lastElementChild` round out the surface.
- +5 tests (`light-DOM introspection during SSR`: slider bullet counting, textContent re-slot, query/attribute reads, browser-like fallbacks, attribute-reading `properties()`); suite green at **74**. Docs: concepts info box + limitations updated (introspection is read-only, parsed-HTML nodes not live Elements).

## 2026-06-11 — Pinned the Remix v3 boundary (T-015.3; closes T-015.10)

**Tasks:** T-015, T-015.3, T-015.10

- Researched the Remix v3 SSR boundary against primary sources (api.remix.run, remix.run/blog/remix-3-beta-preview). Findings: Remix v3 is the **Preact-based ground-up rewrite** (not React Router 7), still in **beta/pre-release**, built entirely on Web Standards — routes are **Fetch controllers returning a `Response`**, and `remix/ui/server` exposes `renderToString()` (→ HTML string) + `renderToStream()` (streaming).
- Pinned it as **primary shape 2** (render to string with Remix's `renderToString`, run through our `renderToString` — aliased to avoid the name clash — then `createHtmlResponse`), with **shape 1** as an alternative (wrap the `Response` in the Astro/Nuxt kernel). The streaming `renderToStream` path defers to the parked T-015.0 concern (buffer-to-done).
- Documented in `docs/frameworks/index.md` as a **provisional** section + matrix row (shape 2/1): a snippet plus a prominent beta caveat (API names from the current beta docs may change; no example app for that reason) and the note that Remix's Preact fork passes hyphenated tags through to HTML so authored custom elements still appear in the rendered string. Did **not** fabricate certainty — flagged provisional rather than ✅.
- This was the matrix's last open row, so **T-015.10 is now done**. Docs build green.

## 2026-06-11 — Vite `components` auto-resolution + dev-watch (T-015.9 done)

**Tasks:** T-015, T-015.9

- Added a `components` option to the `./vite` `elementSSR` plugin (folded into the existing plugin, not a separate one — Option 1). Point it at a directory and the plugin discovers this project's components (reusing `catalogEntriesFromDirectory`), builds `{ tag: () => import(fileURL) }` in memory, and merges it into `resolve` — **own components last, so they win** a tag clash. No `element-js-ssr-renderer catalog` run, no committed catalog file.
- **Reframed the task's premise.** It asked to "auto-discover from the Vite module graph," but the module graph only holds modules app JS imports — it would miss components referenced **only as authored tags** in HTML (never imported), which is the exact lazy case the catalog is for. So discovery is **filesystem-sourced** on purpose; documented that reasoning in the adapter + Vite docs.
- **Dev-watch / "HMR":** `configureServer` watches the components dir; on add/unlink/change of a `*.js` inside it, the plugin rebuilds the catalog and sends a full reload, with a per-change `?v=` cache-buster on the loader's `import()` so Node re-evaluates the edited module. It's a full re-render (not in-place HMR) since the SSR output is regenerated wholesale.
- `src/adapters/vite.js` grew `configResolved`/`configureServer` + a `resolveSources()` composition; `test/vite.test.js` +3 (discovery render, composes with `resolve`, watcher fires `full-reload` and ignores files outside the dir). Suite green at **69**.
- Migrated `examples/vite` to `components: "./src/components"` — dropped the `gen:catalog`/`predev`/`prebuild` scripts and the committed `src/catalog.js`. **Verified:** `npm run build` → 9 DSD templates; `vite dev` serves the same 9 live (x-counter via `components`, el-button via the library catalog). Updated `docs/frameworks/vite.md` (new "Resolving your own components" + dev-watch + when-to-use-the-CLI) and the example README. The standalone CLI generator (T-013) remains the path for non-Vite targets / committed catalogs.

## 2026-06-11 — Eleventy (11ty) SSG adapter + example (T-015.7 done)

**Tasks:** T-015, T-015.7, T-015.7.1, T-015.7.2, T-015.7.3, T-015.7.4

- Shipped `src/adapters/eleventy.js` (`./eleventy` export) — `elementSSR(opts)` returns an Eleventy `addTransform` function. It's a **non-arrow** function on purpose (reads `this.page.outputPath`) and gates on `(this.page?.outputPath || "").endsWith(".html")` so it only transforms HTML output (feeds/JSON/`permalink:false` pass through); on `.html` it calls the shared `renderToString`. Shape-4 framing, shape-2 mechanics — verified against 11ty 3.x docs. `test/eleventy.test.js` (4): DSD render, non-HTML + `false`-outputPath passthrough, lazy resolve loads only what's present, `serializeState` script. **Suite green at 66.**
- Added `examples/eleventy/` — a **content-driven** Eleventy 3.x site (ESM config): Markdown content (`src/index.md`) through a Nunjucks layout (`src/_includes/base.njk`), reusing the Astro `x-counter`/`x-greeting` components + element-library's `./catalog`. SSR-only (mirrors `examples/node`) to isolate the build-time adapter. Resolution = `[catalog, ./_catalog.js]` where `_catalog.js` is generated by `element-js-ssr-renderer catalog` (Eleventy is Node, no `import.meta.glob`), wired to `prebuild`/`predev`. **Verified** `npm install && npm run build`: `_site/index.html` has 8 DSD templates, the `<x-greeting>` authored in the **Markdown content** pre-rendered (Eleventy's default `html: true`), attribute-seeded `Apples: 3`, `el-button` from the catalog, and the nested button inside `el-notification`. Static top-level import order sufficed (no rollup-hoist gotcha, unlike Nitro).
- Docs: new `docs/frameworks/eleventy.md` (incl. transform-order + minifier caveat, and client-hydration pointing at the Node guide); flipped the support-matrix row to ✅ shape 4; sidebar entry; `examples/README.md` + root README updated; README "Framework integrations" link repointed to `/frameworks/`. Docs build green. Per the reframe, documented honestly as a _second_ shape-4 example justified on the **authoring-model** axis (content-SSG vs Vite's static-HTML app).

## 2026-06-11 — Framework support matrix page (T-015.10; closes T-015.2/.4/.5)

**Tasks:** T-015, T-015.10, T-015.2, T-015.4, T-015.5

- Added `docs/frameworks/index.md` — a Frameworks landing page with the **four-shapes** explainer table + a **support matrix** mapping each framework → shape → adapter/hook → status. Cashes in the [reframe](#2026-06-11-reframe-t-015-around-four-integration-shapes): same-shape frameworks are now documented instead of getting an example app each.
- Documented the **Nitro family** (TanStack Start, SolidStart, Analog) off one shared `render:response` snippet, with the key insight called out: the `./nuxt` adapter is **Nitro-generic** (it only knows the hook + response shape, not Nuxt), so it works on any Nitro framework unchanged. Closes T-015.2/.4/.5. Remix v3 + Eleventy + Next listed honestly as planned/deferred with their blockers.
- Wired into VitePress: nav "Frameworks" now points at `/frameworks/`, new "Overview & support matrix" sidebar item. `npm run docs:build` green — no dead links.

## 2026-06-11 — Reframe T-015 around four integration shapes

**Tasks:** T-015

- Rewrote the framework epic around **integration shapes, not frameworks**. Adapters are ~10-line shims over the string→string `renderToString` engine and nearly free; **examples are the real cost** (full apps that rot), so coverage is now one canonical adapter + example per shape, with same-shape frameworks demoted to a docs matrix — the model already proven by `./node` covering the whole `(req,res,next)` server family from one adapter + docs. The four shapes: (1) Response in/out (Astro, Nuxt/Nitro), (2) HTML string in/out (SvelteKit), (3) Node `res` buffering (`./node`), (4) build-time/SSG (Vite, Eleventy).
- **Parked T-015.0 (streaming)** indefinitely: narrow gain (only preserves streaming for streaming-first frameworks) vs highest cost; whole-document parse5 fights chunking, and the authored custom-element markup we transform lives in the static shell that flushes first — largely orthogonal to what streams. If ever needed, ship a documented "buffer-to-done" mode, not a chunk-safe transform. **Parked T-015.6 (Next.js)** — worst shape-fit (RSC, no document hook, edge middleware).
- **Demoted T-015.2/.3/.4/.5** (TanStack/Remix v3/SolidStart/Analog) from "adapter+example+test each" to rows in a new **T-015.10 framework support matrix** (docs only). Kept T-015.7 (Eleventy/SSG — net-new shape 4) and T-015.9 (Vite resolution plugin — off the render-shape axis) as real work.

## 2026-06-10 — `./node` adapter lands with example + docs (T-015.1 done)

**Tasks:** T-015, T-015.1

- Closed T-015.1 — the Connect-style `(req, res, next)` middleware (`./node`, `src/adapters/node.js`) and its 6 tests already existed; the remaining checklist work was the **example + docs**. The adapter buffers `res.write`/`res.end` and transforms the collected `text/html` body once on `end` (fixing `Content-Length`); non-HTML, already-flushed, and failed-transform responses pass through untouched. It does **not** reuse the `transformHtmlResponse` kernel as the task originally guessed — a plain Node server hands neither a `Response` nor an HTML string, so res buffering is the right primitive.
- Added `examples/node/` — a plain **Express** app, deliberately **SSR-only** (per decision) to isolate the HTTP-middleware concern; client hydration is identical to the other examples and not the new thing here. Composes element-library's shipped `./catalog` with a **hand-written lazy local Catalog** (`{ tag: () => import(…) }`) since plain Node has no Vite `import.meta.glob`. Reuses the Astro `x-counter`/`x-greeting` components for parity. **Verified** with `npm install && npm start` + curl: 8 DSD templates, `el-button` (catalog) + light-DOM `x-greeting` + attribute-seeded `x-counter` (Apples: 3 / Pears: 0), nested `el-button` inside `el-notification`.
- Docs: `docs/frameworks/node.md` documents Express **plus** mounting the same middleware on raw `http`, Connect, Fastify (`@fastify/middie`), Koa (`koa-connect`), and Hono-node, the mount-before-routes rule, the buffer-vs-streaming note, and the two no-bundler client-hydration options — so the whole `(req,res,next)` server range is covered without an example dir each. Added the Node row to both `examples/README.md` tables + the VitePress sidebar; refreshed the root README framework lists (which were also missing Vite). Suite green at 62.

## 2026-06-10 — Examples consume element-library's `./catalog` (T-003.2.2 → T-003 done)

**Tasks:** T-003, T-003.2, T-003.2.2

- Converted **all four** examples' SSR resolution to the wrapper-free, library-ships-its-own-catalog pattern: deleted the eager `import Button/Notification` + `{ "el-button": Button, … }` blocks and replaced them with `import catalog from "@webtides/element-library/catalog"` → `resolve: [catalog, <own components>]`. Astro/SvelteKit/Vite use the static `import` (Vite preserves order); Nuxt uses a dynamic `import()` inside the Nitro plugin (eval-order), keeping its generated local catalog. The plain-Vite example (T-015.8) was included — it had the same eager block. Bumped each example's `@webtides/element-library` to `^0.2.0`.
- **Verified end-to-end** — installed 0.2.0, built, and SSR-served each example: Astro 9 / SvelteKit 9 / Nuxt 8 (curled) and Vite 9 (built `dist/index.html`) DSD templates, with `el-button` (from the library catalog) and `x-counter` (local) both rendering. The Nuxt/Nitro pass confirms rollup traces the catalog's package-internal `() => import("./src/components/…")` specifiers.
- Docs: new "A library can ship its own catalog" section + "Who owns which source" responsibility-split table in `docs/resolving-components.md`; reframed the generator's `--manifest` example as the path for libraries that _don't_ ship a catalog; updated `examples/README.md`. Closes **T-003** (consume element-library under SSR with no hand-built registry / no codegen).

## 2026-06-10 — element-library `0.2.0` ships `./catalog` (T-003.2.1 done; T-003.2.2 unblocked)

**Tasks:** T-003.2, T-003.2.1

- Completed T-003.2.1 in the **element-library** repo (commit `cddffe1`): `prepack` now runs `analyze → build:types → gen:catalog` so `catalog.js` regenerates on every release; added `test/catalog.smoke.mjs` — a plain-Node SSR smoke test (kept out of the browser-mode Playwright suite) that imports the renderer's `dom-shim` + `renderToString`, passes the imported catalog straight to `resolve`, and asserts `el-button` → DSD; exposed as `test:catalog` and wired into both CI workflows. Added `@webtides/element-js-ssr-renderer ^0.1.0` devDep.
- **Released `@webtides/element-library@0.2.0`** (minor — new `./catalog` public export): merged `feat/ssr-catalog-export` → `main` (fast-forward), bumped version, finalized CHANGELOG (`## [0.2.0]`), tagged `v0.2.0`, pushed → OIDC publish workflow. First run red on a **flaky** `scroll-to-top` browser test (`expected 661 to be 0`, unrelated to the catalog); a `--failed` re-run went green → published tokenless + GitHub Release created. Verified the published tarball ships `catalog.js` and `exports["./catalog"]` resolves.
- **Unblocks T-003.2.2** (this repo): the examples can now consume `import catalog from "@webtides/element-library/catalog"` and drop their eager element-library import blocks.

## 2026-06-10 — Published `@webtides/element-js-ssr-renderer@0.1.0` to npm (follow-up)

**Tasks:** T-003.2.1

- First release is **live on npm** (`0.1.0`, public). Done as a **manual bootstrap publish** (`npm login` + `npm publish --otp`), because npm trusted publishing can't attach to a package that doesn't exist yet — the package had to exist before the OIDC trusted-publisher could be configured. Corrects the prior entry's assumption that the first release would go via tag push.
- Benign publish-time warnings (`bin … removed`, `repository` string→object) confirmed cosmetic: the tarball's `package.json` retains the correct `bin`, and the CLI runs — so `npx @webtides/element-js-ssr-renderer catalog …` (element-library's `gen:catalog`) works.
- **Next:** configure the npmjs.com trusted publisher now that the package exists → all future releases are tokenless OIDC via `v*` tag push. **Do not** push a `v0.1.0` tag (the workflow would try to republish 0.1.0 and fail on the duplicate version) — the first tag-driven release should be the next version bump. Unblocks T-003.2.1 (element-library `./catalog` `prepack` + smoke-test).

## 2026-06-10 — npm publish setup: OIDC trusted publishing (unblocks T-003.2.1)

**Tasks:** T-003.2.1

- Prepared the package for its first npm release (`0.0.1` → `0.1.0`): added `publishConfig.access: "public"` (the `@webtides` scope defaults to restricted), `prepublishOnly: "npm test"` as a red-suite guard, and an MIT `LICENSE` file (now shipped in the tarball — 14 files). `npm pack --dry-run` clean.
- Added `.github/workflows/npm-publish.yml` — tag-triggered (`v*`) **OIDC trusted publishing** (no token, no 2FA), mirroring element-library's workflow: `test` job (`npm ci` + `npm test`, no Playwright since this suite is plain vitest) → `publish` job (`id-token: write`, `npm install -g npm@latest` for npm ≥ 11.5.1, `npm publish --access public`) → `github-release` job (`--generate-notes`, so no CHANGELOG dependency). Added `.nvmrc` (`22`) to match the org.
- **Still manual:** configure the trusted publisher on npmjs.com (repo `webtides/element-js-ssr-renderer`, workflow `npm-publish.yml`), then push tag `v0.1.0`. Publishing unblocks element-library's `./catalog` `prepack` + smoke-test (T-003.2.1) and the example conversions (T-003.2.2).

## 2026-06-08 — Plain Vite adapter `./vite` + example (T-015.8)

**Tasks:** T-015.8

- Added `src/adapters/vite.js` (`./vite` export): a Vite plugin that hooks the **stable `transformIndexHtml`** hook to pre-render element-js custom elements **at build (and dev) time** — the server-less, static-HTML/MPA bucket (vs. the per-request meta-framework adapters). `elementSSR(options)` returns `{ name, transformIndexHtml: { order: "pre", handler } }`; the handler runs the HTML through `renderToString`. Same `resolve`/`onUnresolved`/`serializeState` options as every other adapter. Deliberately **not** built on Vite's experimental Environment API. `order: "pre"` so we only ever parse/serialize the authored document and Vite layers its injected tags on top of our output.
- `examples/vite/` (new): a plain-Vite MPA. Elements authored as markup in `index.html`; client hydration via `src/client.js` (`<script type="module">`); local components resolved through a **generated** static Catalog (`src/catalog.js` via `gen:catalog` + `predev`/`prebuild`), element-library via an eager `{ tag: Class }` map. Reuses the shared `x-counter`/`x-greeting` components for parity with the other examples. The generated catalog is committed (mirrors the Nuxt example).
- **Two documented caveats** (the whole reason this adapter is its own thing): (1) only **authored markup** is pre-rendered — a JS-mounted SPA has nothing in the document to transform, so the example is MPA-style; (2) **no `import.meta.glob` in `vite.config.js`** (esbuild loads the config, doesn't transform the sugar) → use the generated Catalog, which pairs with the plugin precisely for this.
- `test/vite.test.js` (4): plugin shape, static-catalog render → DSD, lazy load-only-what's-present, no-custom-elements document left structurally intact. Verified the example catalog renders end-to-end through the plugin (DSD counter, light-DOM greeting, attribute-seeded props). Suite green at 62.
- Docs: `docs/frameworks/vite.md` + sidebar entry; `examples/README.md` framework/adapter tables + a note that this one is build-time, not request-time. Added `./vite` to package `exports`.

## 2026-06-05 — Node/Connect adapter `./node` (T-015.1, partial — adapter + test)

**Tasks:** T-015.1

- Added `src/adapters/node.js` (`./node` export): a Connect-style `(req, res, next)` middleware for plain Node servers (Express/Connect/raw `http`) — the widest-reach adapter, no streaming concern. Buffers the response (overriding `res.write`/`res.end`), transforms `text/html` once via `renderToString`, and fixes `Content-Length`. Non-HTML passes through; if headers were already flushed or the transform throws, the original body is sent unchanged (graceful degradation). Takes the same `resolve`/`onUnresolved`/`serializeState` options as the other adapters. Unrelated to the removed `./resolve/node` filesystem resolver (T-017) — this is HTTP plumbing, not tag resolution; the name collision is only the word "node".
- `test/node.test.js` (6): HTML render, lazy load-only-what's-present, multi-`write()` assembly, Content-Length update, non-HTML pass-through, headers-already-flushed pass-through. Suite green at 58.
- **Still open for T-015.1:** the runnable Express example (`examples/express/`) + docs (`frameworks/node.md`, README/API tables), per the "adapter lands with its example" rule. Deferred.

## 2026-06-05 — element-library `./catalog` scaffolding (T-003.2, cross-repo, parked)

**Tasks:** T-003.2, T-003.2.1

- **Cross-repo:** prepared in the sibling `@webtides/element-library` checkout, on branch `feat/ssr-catalog-export` (commit `cfec47e`) — **parked, not merged/published**. Logged here because the parent T-003 lives in this repo.
- Prepared the **`@webtides/element-library/catalog`** export: `exports` + `files` add `./catalog` → `catalog.js`; a `gen:catalog` script generates it (`element-js-ssr-renderer catalog --manifest custom-elements.json` via `npx`, then `prettier --write` so output matches element-library's 4-space/single-quote house style). Documented `./catalog` vs `./all` (server/lazy/value vs client/eager/side-effect) in element-library's CLAUDE.md + CHANGELOG. The recipe was **verified against the real CEM** — a generated catalog resolves `el-button` → DSD through `renderToString`.
- **`catalog.js` is gitignored, not committed** — matching how element-library already handles `custom-elements.json`/`web-types.json` (generated by `analyze`/`prepack`, shipped via `files`, never in git). _(An earlier commit in this session wrongly committed the generated file; corrected here.)_
- **Why it's parked (T-003.2.1):** the `prepack` regen hook + an automated smoke test are **blocked on publishing this renderer to npm**. element-library's release/test workflow runs `npm ci` in an isolated checkout, so a `file:../element-js-ssr-renderer` devDep — or an `npx` fetch of an unpublished package — breaks the pipeline; and its `npm test` is browser-mode (Playwright/Chromium), so a Node SSR smoke test can't join that suite. With `catalog.js` gitignored and prepack unwired, a clean checkout has no `catalog.js`, so the export can't fully land until the renderer is on npm.
- **Next:** publish the renderer → wire `prepack` + smoke test in element-library → then T-003.2.2 here (convert examples to `resolve: [catalog, import.meta.glob(...)]` once a published element-library exposes `./catalog`).

## 2026-06-05 — Resolution-surface redesign shipped: one `Catalog` type, no wrapper (T-018)

**Tasks:** T-018, T-018.1, T-018.2, T-018.3, T-018.4, T-018.5

- **Collapsed the resolution vocabulary to a single named type, `Catalog`** = `Record<string, CustomElementConstructor | (() => Promise<unknown>)>`. Retired `Source` / `ImporterMap` / `ResolveFn` (the type) / `Registry` from the JSDoc surface; the eager value is the platform's `CustomElementConstructor`, the lazy value is Vite's exact `() => Promise<unknown>` thunk, and the `(tag) => …` resolver-function form stays accepted by `resolve` but is described inline, not named. (T-018.1)
- **Auto-detecting normalization (`catalogToResolver` + `isElementClass`)** — the renderer now inspects each `Catalog` entry instead of demanding a wrapper: **class vs loader** via `value.prototype instanceof HTMLElement` (eager class extends HTMLElement through the dom-shim; a `() => import()` loader has no such prototype, guarded so it stays `false` if the shim isn't installed), **tag-key vs path-key** via `/` presence (path keys → tag by basename; loader modules get `.default` picked). Net: a hand-written `Catalog` **and** raw `import.meta.glob("./x/*.js")` both drop straight into `resolve`. (T-018.2)
- **Deleted `lazy()`** (no alias; pre-release) and replaced it with `glob(map, { pathToTag, pick })` — a thin **optional** escape hatch for only what auto-detection can't infer (filename ≠ tag, non-`default` export). It returns a resolver function, itself a valid `resolve` value. `index.js` now exports `{ renderToString, glob }`. (T-018.3)
- **Renamed the CLI + generator to match the package.** Bin `element-ssr` → `element-js-ssr-renderer` with a `catalog` subcommand (was `gen`), emitting `catalog.js`. `src/generate-lazy-map.js` → `src/generate-catalog.js`; `generateLazyMap` → `buildCatalog`, `entriesFrom{Directory,Manifest}` → `catalogEntriesFrom{Directory,Manifest}`, `renderLazyMapModule` → `renderCatalogModule`. The generated module is now a `Catalog` consumed with no wrapper; `package.json` `bin`/`exports` updated (`./generate` → `generate-catalog.js`). (T-018.4)
- **Propagated everywhere:** all three adapters' JSDoc, the astro/nuxt/sveltekit examples (dropped every `lazy()`; Nuxt regen'd `server/components.generated.js` → `server/catalog.js`, `gen:components` → `gen:catalog`), the test suite (`test/generate-lazy-map.test.js` → `test/generate-catalog.test.js`; added an "auto-detects eager + lazy in one catalog" test), and all docs (resolving-components rewritten around the single type, API reference, framework pages, installation, README, example READMEs). Breaking; pre-release (0.0.1). Suite green at 52; docs build clean. **Unblocks T-003.2** (element-library can now ship `./catalog`). (T-018.5)

## 2026-06-05 — Follow-up: resolution-surface redesign supersedes the naming tweak (T-018)

**Tasks:** T-018, T-003.2, T-003.3

- Refines the entry below. The `ImporterMap`→`LazyElementMap` rename (old T-003.3) grew, through design discussion, into a full resolution-surface redesign promoted to top-level **T-018**; T-003.3 retired as superseded.
- **Vocabulary collapsed to one named type.** Vite names none of this data (`import.meta.glob` returns an anonymous `Record<string, () => Promise<unknown>>`), so we align by not over-naming: a single **`Catalog`** = `Record<string, CustomElementConstructor | (() => Promise<unknown>)>`. The eager class reuses the platform's `CustomElementConstructor` (not a coined `Definition`); the lazy value is Vite's inline thunk (so `import.meta.glob()` output is directly assignable); the `(tag) => …` function form stays accepted but unnamed. Retires `Source` / `ImporterMap` / `ResolveFn` / `Registry`.
  - Name path: rejected `registry` (like `CustomElementRegistry`, it implies elements _already defined_ — ours is a list still to be defined), `./elements`/`loaders`/`modules` (collide with element-library's `./all`, or read as a list when the value is an object, or mis-describe eager classes). **`catalog`** — singular collective, neutral about eager-vs-lazy, honest that nothing's registered yet.
- **`lazy()` is being removed**, not renamed. The renderer will **auto-detect** each `Catalog` entry: class-vs-loader by `prototype instanceof HTMLElement`, tag-key-vs-path-key by `/` presence (→ basename). So a plain `Catalog` and raw `import.meta.glob()` both go straight into `resolve` with no wrapper. A thin optional `glob(map, { pathToTag, pick })` remains only for filename≠tag / non-default exports.
- **Library export** is `@webtides/element-library/catalog` (was `./ssr`), **CLI** is `element-js-ssr-renderer catalog` — bin named for the package (not a truncation like `element-ssr`/`element-registry` that matches nothing), with `catalog` as the subcommand. T-003.2 rewritten to this vocabulary and marked `blocked by: T-018`.

## 2026-06-05 — Decided the canonical third-party-library SSR path: the library ships its own map (T-003.2, T-003.3)

**Tasks:** T-003.2, T-003.3

- **Decision:** the recommended way to consume a CEM-shipping component library (element-library) under SSR is for **the library to ship its own lazy element map** (`./ssr`), not for the consumer to codegen or hand-import. Rationale: a map that ships _inside_ the package uses package-internal relative specifiers (`() => import("./src/components/button/button.js")`) that resolve in any consumer's bundle regardless of node_modules layout — bundler-traceable on every target (Node/Nitro/edge/webpack/Vite), zero consumer codegen, one-line consume (`lazy(elements)`). The renderer can't produce this itself (no module graph or public-export knowledge at runtime); only the package can. The renderer's contribution is already shipped — `element-ssr gen --manifest` (T-013) generates exactly this when run at the package root. Settles the "this feels manual" thread on the examples' eager `import Button/Notification` blocks: they're manual only because element-library hasn't run the generator on itself yet.
- Rewrote **T-003.2** from "optional bundled/edge fallback" → the canonical path, with a concrete element-library recipe (`gen:ssr` + `prepack`, `./ssr` export) and two sub-tasks (T-003.2.1 release wiring; T-003.2.2 convert examples + document the responsibility split once published).
- Added **T-003.3** (renderer-side naming precursor): rename `ImporterMap` → `LazyElementMap` (the old name collides with the browser **import map** standard, an unrelated specifier→URL mechanism) and name the thunk type `ElementLoader`. Pre-release, no deprecation alias. Note: the `tag → () => import()` shape is not invented here — it's the standard dynamic-import thunk idiom (same shape as `import.meta.glob`), over CEM data, with a thin tag-keyed convention.

## 2026-06-04 — Collapse resolution API: delete runtime resolvers, single async `renderToString` (T-017)

**Tasks:** T-017

- **Deleted the runtime Node resolvers** `fromDirectory` / `fromManifest` and the entire `./resolve/node` entry point (`src/resolve/node.js`, `test/resolve-node.test.js`, the package export). Rationale: in the bundled-JS-SSR world this package targets, runtime filesystem resolution is almost never the right tool — bundler users get `lazy(import.meta.glob(...))` for free, edge/bundled targets need the static `element-ssr gen` map anyway, and `fromManifest` was strictly dominated by `gen --manifest` (a CEM is a build artifact, so "runtime" bought nothing). The genuine niche (bundler-less Node server discovering components at runtime) didn't justify a maintained entry point carrying a path-traversal guard, `file:`-URL handling, and "never bundle for the edge" caveats. Producers drop from ~7 to 2: `lazy(import.meta.glob())` and `lazy(generatedMap)`.
- **Collapsed `renderToString` + `renderToStringAsync` into one async `renderToString`**, and **dropped the separate `registry` option** — a `{ tag: Class }` map is already a valid `Source`, so it's passed via `resolve` like everything else. The whole surface is now: one `await renderToString(html, { resolve, onUnresolved, serializeState })`, where `resolve` is a `Source | Source[]` (static map · `lazy()` · `ResolveFn` · array, later-wins). All four adapters already ran on the async path; their option bags lose `registry` in lockstep. Breaking, done now while pre-release (0.0.1) keeps it cheap.
- Updated all three example apps (`registry: {...}, resolve: lazy(...)` → `resolve: [{...}, lazy(...)]`), the test suite (sync `render` helper → async + `resolve`; merged the two render describes), and all docs (resolving-components, API reference, quick-start, installation, concepts, the three framework pages, README, example READMEs). Suite green at 51 (was 59 — the 8 resolve-node tests removed).

## 2026-06-04 — T-014 fixed upstream in element-library 0.1.2; full Nuxt build green

**Tasks:** T-014

- `@webtides/element-library@0.1.2` ships the previously-missing runtime `src/utils/` (`npm pack` confirms `package/src/utils/transitions.js` + `body-scroll.js`), closing the packaging omission that blocked `el-notification`. Bumped the dependency to `^0.1.2` in the root and `examples/nuxt` `package.json`s and reinstalled.
- **Unblocked the full Nuxt build:** `npm run build` in `examples/nuxt` now succeeds, and the built server (`node .output/server/index.mjs`) SSRs the whole page — 9 DSD `<template shadowrootmode>` blocks, and all components render incl. the previously-failing `el-notification` (plus 5×`el-button`, 2×`x-counter`, light-DOM `x-greeting`). T-014 done.

## 2026-06-04 — Verified T-014 still unfixed in element-library 0.1.1

**Tasks:** T-014

- `@webtides/element-library@0.1.1` released (fixes the patch-package postinstall gotcha) but does **not** fix the Nuxt blocker. Inspected the 0.1.1 tarball (`npm pack @webtides/element-library@0.1.1`): `src/utils/` appears only as TypeScript declarations under `types/` (`types/src/utils/transitions.d.ts`, `body-scroll.d.ts`) — no runtime `.js` anywhere under `utils/`. So `notification.js`'s `import '../../utils/transitions.js'` still fails to resolve, and `el-notification` still can't build/import from the published package.
- Two distinct bugs: 0.1.1 closed the patch-package one; the missing-runtime-`src/utils` one (T-014) is untouched. The `.d.ts` files being emitted for those modules confirms the source exists in the repo — this is a pure `files`/packaging omission dropping the `.js`, fixable by adding `src/utils/*.js` to the published allowlist. Fix still belongs upstream.

## 2026-06-04 — Static lazy-map generator + Nuxt example conversion (T-013)

**Tasks:** T-013, T-014

- Added a build-time generator (`src/generate-lazy-map.js`, exported as `./generate`) and an `element-ssr gen` CLI (`bin/element-ssr.js`) that emit a **static, bundler-traceable** lazy importer map — the no-hand-writing answer for targets where the runtime resolvers can't reach files: bundled servers (Nuxt/Nitro, webpack) and the edge. Two input modes mirror the runtime resolvers: **directory** (flat scan, `x-counter.js` → `x-counter`, hyphen-required so helper files are skipped) and **manifest** (a CEM, handles nested layouts like element-library). Output is a default-exported `{ tag: () => import("./rel.js") }` module with specifiers relative to the output file, tags sorted, duplicate-tag guarded; `generateLazyMap` also `mkdir -p`s the output dir. Added `bin` + `./generate` to package.json and `bin/` to `files`. 8 tests (`test/generate-lazy-map.test.js`), incl. a generate→import→`lazy()`→render round-trip for both modes. Suite green at 66 (was 58).
- **Converted the Nuxt example** off its hand-written `lazy({...})` map: the plugin now imports a generated `server/components.generated.js`, produced by `npm run gen:components` (wired as `predev`/`prebuild`). This kills the last hand-written registry across all three examples (Astro/SvelteKit already use `import.meta.glob`). Verified the generated map renders both local components in isolation (`x-counter` shadow DSD seeded from attributes, `x-greeting` light-DOM `Hello, <strong>Nuxt</strong>`).
- **Reframed T-003.2:** the element-library `./ssr` map isn't ergonomic sugar — it's the _bundled/edge_ answer for element-library (static map = bundler-traceable; `fromManifest` = Node-server-only), and it's generatable with this same engine (`element-ssr gen --manifest`).
- **Found an upstream blocker (T-014):** a full `nuxt build` fails because `@webtides/element-library@0.1.0`'s npm tarball is missing `src/utils/` — `notification.js` imports `../../utils/transitions.js`, which isn't shipped, so the eagerly-registered `el-notification` can't build. Independent of this work (it's in code the example didn't change); distinct from the known `patch-package` postinstall gotcha. Fix belongs in the element-library repo.

## 2026-06-04 — `fromManifest` CEM resolver (T-003)

**Tasks:** T-003.1

- Added `fromManifest(manifest, { base, pick })` to `src/resolve/node.js`: turns a parsed `custom-elements.json` (Custom Elements Manifest) into a lazy `ResolveFn`, importing each tag's class module on demand and caching per tag. Any CEM-shipping package — notably `@webtides/element-library`, which exports its own `./custom-elements.json` — becomes an SSR source with no hand-built `{ tag: Class }` registry. Node-only (builds runtime import specifiers), so it lives beside `fromDirectory` behind `…/resolve/node`. 6 new tests (`resolve-node.test.js`), suite green at 58.
- **Reframed T-003.** The original task ("ship `all.server.js` in element-library — an eager `{ tag: Class }` map") had the wrong shape: `.server` conflates server/client with value-vs-side-effect (cf. the existing side-effecting `all.js`), and an eager "all" map loads every component up front, fighting the renderer's lazy design. Solving it renderer-side via the CEM is lazy by construction, generalizes to any manifest-shipping package, and needs no change/release in element-library. An optional library-side `./ssr` lazy map remains as T-003.2 if shorter ergonomics are wanted later.
- **`base` gotcha (documented):** the manifest's module paths are package-relative, so `base` must be the package root — but `import.meta.resolve('<pkg>/')` throws `ERR_PACKAGE_PATH_NOT_EXPORTED` unless the package declares a `"./"` export (element-library doesn't). Anchor to an exported subpath and strip the filename instead: `new URL('.', import.meta.resolve('<pkg>/package.json'))`. `fromManifest` imports by direct file URL, bypassing the exports map, so internal `src/...` paths resolve fine. Verified end-to-end: `<el-button>` SSR'd to DSD against the real element-library manifest.

## 2026-06-04 — Consume `@webtides/element-library` from npm

**Tasks:** —

- Switched `@webtides/element-library` from a `file:` sibling link to the published `^0.1.0` (now on npm) in the root `devDependencies` and all three example `package.json`s (astro/sveltekit/nuxt); regenerated lockfiles so they resolve the registry tarball instead of the local symlink. Root test suite green at 52. Updated `examples/README.md` + each example README to drop the "sibling element-library must be present" note (renderer itself stays `file:../..`).
- **Consumer-install gotcha:** `@webtides/element-library@0.1.0` ships `"postinstall": "patch-package"` without depending on `patch-package`, so a plain `npm install` fails with `patch-package: command not found`. Installed with `--ignore-scripts` here — the only patch it carries is for `@glidejs/glide` (carousel), which SSR never touches. Upstream fix needed: add `patch-package` as a dependency (or gate the script).

## 2026-06-04 — Nuxt example + `./nuxt` adapter (T-010)

**Tasks:** T-010

- Added the `./nuxt` adapter (`src/adapters/nuxt.js`, new package export): `elementSSR(options)` returns a Nitro `render:response` handler. Nitro's hook hands a plain `{ body, headers, statusCode }` object (not a web `Response`) that you mutate in place, so the adapter wraps `response.body` in a `Response`, runs it through the shared `transformHtmlResponse` kernel (same one Astro uses), and writes the transformed HTML back — non-HTML and non-string bodies pass through untouched. `test/nuxt.test.js` mirrors `test/astro.test.js` over the Nitro response shape (registry, lazy-only-loads-what's-present, non-HTML passthrough, non-string body). Suite green at 52 (was 48).
- Added the runnable example under `examples/nuxt/` (Nuxt 3 + Nitro): a server plugin registers the hook; `app.vue` authors the same `x-counter`/`x-greeting` + `el-button`/`el-notification` markup as Astro/SvelteKit; a `.client.js` plugin loads each `define`; global tokens are injected inline via `useHead` so the renderer can adopt them into shadow roots. `nuxt.config.ts` sets `vue.compilerOptions.isCustomElement` (so Vue passes the tags through) and `nitro.externals.inline` (self-contained bundle of the `file:`-linked packages).
- **Two Nitro-specific gotchas, documented in the example + docs:** (1) Nitro reorders top-level module evaluation, so a static `import '…/dom-shim'` is _not_ guaranteed to run before element-js' `extends HTMLElement` (it didn't — `ReferenceError: HTMLElement is not defined` at startup). Fixed by loading the shim and all element-js imports via _ordered dynamic `import()`_ inside the plugin, which evaluates in call order. (2) `import.meta.glob` is Vite-only and Nuxt's server is Nitro/rollup, so the lazy source is a hand-written `lazy({ 'x-counter': () => import(...) })` map.
- Verified end-to-end: `nuxt build` + `node .output/server/index.mjs`, then curl'd the page — 8 `shadowrootmode="open"` DSD templates, 34 `template-part` hydration markers, light-DOM greeting rendered in place (`Hello, <strong>Nuxt</strong>`), adopted `--el-*` global tokens inside shadow roots, attribute-seeded counters (`Apples: 3`, `Pears: 0`). Updated `examples/README.md` (3 tables), `docs/frameworks/nuxt.md` (planned → shipped), the API reference (third `elementSSR` variant + subpath row), `docs/index.md`, `docs/reference/limitations.md` (dropped the Nuxt roadmap item), `docs/resolving-components.md` (moved Nuxt out of the Vite-glob row), and the top-level `README.md`. `docs:build` clean.

## 2026-06-04 — Server→client state transport (T-007)

**Tasks:** T-007

- Added an opt-in `serializeState` option to `renderToString` / `renderToStringAsync` (and threaded it through the Astro + SvelteKit `elementSSR` adapters via `transformHtmlResponse`). When off (default), output is byte-for-byte unchanged — the existing 41 tests stay green.
- When on, every rendered component (non-empty template, non-empty state) is stamped with a **deterministic** `ejs:key` (`<tag>-<n>`, `n` advancing in document order via a per-pass counter — no `randomUUID`, so identical input yields identical output) and its `serializeState()` output is collected into a single `<script type="ejs/json">` appended to `<body>` (falls back to the root for fragments). Built directly with `JSON.stringify` + a Store replacer — never routed through element-js' `SerializeStateHelper`, which needs `document.scripts`/`createElement`/`body`. `<` is escaped to `<` so embedded markup can't close the script early.
- `Store` handling mirrors element-js' replacer/reviver: a store value serializes to a `Store/<key>` reference, with the store's own `serializeState()` stored once under that key; `collectStores` walks state trees recursively and de-dupes via a key set, so a store shared across components is emitted a single time and every host points at it.
- `serializeState: true` also flips `globalThis.elementJsConfig.serializeState` for the process (per element-js' own config). Hardened `dom-shim` with no-op `document.createElement`/`document.body.appendChild` so a `Store` touching `SerializeStateHelper` during server construction stays inert instead of throwing. Import path quirk: element-js' `exports` map turns `src/util/*` into `*.js`, so the Store import is extension-less (`…/util/Store`).
- Tests: 7 new cases in `render-to-string.test.js` (default-off guard, deterministic per-host `ejs:key`s, identical-output determinism, `ejs/json` shape + server values, `Object.assign` round-trip, shared-`Store` single emission, async path). Suite green at 48. Documented the format + import-order/SSR caveats in `docs/concepts/` and the `serializeState` option in `docs/api/`; `docs:build` clean (no dead links).

## 2026-06-04 — VitePress docs site + GitHub Pages prep (T-012)

**Tasks:** T-012

- Stood up a VitePress docs site under `docs/` as the **single source of truth** for the deep docs: `.vitepress/config.mjs` (nav + grouped sidebar, local search, `base: '/element-js-ssr-renderer/'` for the Pages project site, `cleanUrls`, editLink). Added `vitepress` devDep and `docs:dev`/`docs:build`/`docs:preview` scripts; gitignored `docs/.vitepress/{dist,cache}`. `files` stays `["src"]` so docs aren't published to npm.
- Migrated the monolithic `README.md` into structured pages: guide (introduction/how-it-works, installation, quick-start), core concepts (NEW rendering & hydration page synthesized from `render-to-string.js`; style handling), resolving-components (the eager-vs-lazy / multi-source section), framework integrations (Astro, SvelteKit, Nuxt-planned), and limitations & roadmap. Added a NEW API reference page (`api/index.md`) with verified signatures for `renderToString`/`renderToStringAsync`/`lazy`/`fromDirectory`/`elementSSR`, the type defs (`Registry`/`ImporterMap`/`ResolveFn`/`Source`/`onUnresolved`), and the subpath-export table.
- Slimmed `README.md` to overview + install + quickstart + a prominent docs link (`https://webtides.github.io/element-js-ssr-renderer/`) + examples pointer; the npm landing page no longer duplicates the deep content.
- Added `.github/workflows/deploy-docs.yml` — builds + deploys to Pages on push to `main` (path-filtered) and `workflow_dispatch`; inert until the user enables **Settings → Pages → Source = GitHub Actions** (documented in a header comment).
- Verified: `npm run docs:build` clean (VitePress fails on dead links, so all internal links resolve); 41/41 Vitest still green; `dist/` emitted under the configured base.

## 2026-06-03 — SvelteKit example + `./sveltekit` adapter (T-011)

**Tasks:** T-011

- Added `src/adapters/sveltekit.js` (`elementSSR(options)` → a SvelteKit `handle` hook), exported as `./sveltekit`. SvelteKit's `transformPageChunk` hands over the rendered HTML **string** (not a `Response`), so the adapter skips the `transformHtmlResponse` kernel and calls `renderToStringAsync` directly — buffering every chunk and transforming the whole document once on the final (`done`) chunk, returning `""` for earlier chunks to preserve order. Covered by `test/sveltekit.test.js` (static registry, lazy resolve loads once, and a split-across-chunks buffering case); full suite green at 41 tests.
- Added the runnable example under `examples/sveltekit/` (`@sveltejs/adapter-node`): `hooks.server.js` imports the DOM shim first then composes an eager element-library `registry` with `lazy(import.meta.glob("./components/*.js"))`; reuses the Astro `x-counter`/`x-greeting` components verbatim for parity. Global styles/tokens live in `app.html` (plain CSS the renderer can adopt into shadow roots, since Svelte component `<style>` is scoped); client hydration loads each `define` from `+layout.svelte`'s `onMount`. `vite.config.js` sets `ssr.noExternal` for the element-js packages — the same import-order fix as the Astro example.
- Verified end-to-end: `npm run build && node build`, fetched `/` → 9 `<template shadowrootmode="open">` blocks, seeded `count="3"` rendered (`Apples: 3`), light-DOM greeting in place, both component-own and adopted global styles inlined per shadow root, hydration markers present.
- Flipped the `examples/README.md` + package README adapter/status tables to "available" and added a `## SvelteKit` README section mirroring `## Astro`. `vite-plugin-svelte` does not export `sveltekit`; the Vite plugin comes from `@sveltejs/kit/vite`.

## 2026-06-03 — Group framework adapters under src/adapters

**Tasks:** — (prep for T-010 / T-011)

- Moved `src/astro.js` → `src/adapters/astro.js` and pointed the `./astro` export at it — the public subpath is unchanged, so consumers and the example are unaffected (verified: 38 tests green, example still emits 9 DSD templates). Updated `test/astro.test.js`'s internal import.
- Extracted the repeated "transform an HTML `Response`" logic into `src/adapters/transform-response.js` (`transformHtmlResponse`: content-type gate → `renderToStringAsync` → re-wrap preserving status/headers). `elementSSR` is now a one-liner over it; future `Response`-based adapters (Nuxt) reuse it, while string-based ones (SvelteKit's `transformPageChunk`) call `renderToStringAsync` directly.
- Established the adapter convention so frameworks can be added in parallel: one `src/adapters/<framework>.js`, published as `./<framework>`, landing together with its example + a test. Documented in `examples/README.md` (adapter table + checklist). No `nuxt`/`sveltekit` stubs added — adapters ship with working examples (T-010/T-011), not as empty exports.

## 2026-06-03 — Restructure examples for multiple frameworks (T-002.1)

**Tasks:** T-002.1

- Moved `example/` → `examples/astro/` and bumped its relative `file:` deps (`file:../..` for the renderer, `file:../../../element-library`); reinstalled + rebuilt to confirm byte-identical SSR output after the move.
- Added `examples/README.md` as the index: a framework status table (Astro available; Nuxt + SvelteKit planned), the three framework-agnostic integration moves (shim-first → wrap the HTML response through `renderToStringAsync` → load `define` on the client), a hook-mapping table across Astro/Nuxt/SvelteKit, and an "adding a new example" checklist (incl. the bundler import-order gotcha).
- Filed the next frameworks as open tasks T-010 (Nuxt, Nitro `render:response`) and T-011 (SvelteKit, `handle`/`transformPageChunk`), both set to reuse the Astro example's `x-counter` / `x-greeting` for parity. Updated the package README link to `examples/astro/`.

## 2026-06-03 — Runnable Astro example (T-002)

**Tasks:** T-002

- Added `example/` — a `@astrojs/node` (`output: "server"`) Astro app that wires the `elementSSR` middleware and SSRs custom elements end-to-end. The middleware composes two sources to exercise T-008: element-library components (`el-button`, `el-notification`) via an eager static `registry`, and the project's own components (`x-counter`, `x-greeting`) via `lazy(import.meta.glob("./components/*.js"))`.
- New local components cover both render paths and reactivity: `x-counter` (shadow → DSD, interactive — buttons mutate a reactive `count`, seedable from a `count` attribute) and `x-greeting` (light DOM). The page also nests `el-button` inside `el-notification` to show recursive/slotted resolution. A global `<style is:global>` (with `--el-*` tokens) demonstrates `adoptGlobalStyles` into shadow roots.
- Verified both paths: `astro dev` and the production build both emit 9 DSD templates, the light-DOM template, 5 SSR'd `el-button`s (incl. the nested one), 34 `<!--template-part-->` hydration markers, and the seeded `count="3"` rendered as `3`. Client `<script>` loads each component's `define` so the elements hydrate in place.
- Build gotcha fixed via `vite.ssr.noExternal` for the three `@webtides/*` packages: by default Rollup hoisted element-js' `import` above the inlined DOM-shim side effect, so `HTMLElement` was undefined when component classes evaluated; bundling them keeps the shim ordered first. (`astro dev`, being unbundled, was already fine.) Documented in `astro.config.mjs` and `example/README.md`.

## 2026-06-03 — Document component resolution; close out T-008

**Tasks:** T-008.8, T-008.3, T-008.4

- Added a "Loading & resolving components" section to the README: the three source kinds (static registry, `lazy()` importer map, resolver function incl. `fromDirectory`), multiple-source composition with later-wins precedence, an environment matrix (zero-config / Node / Vite / webpack / edge), a sync-vs-async note, and the dev unresolved-tag warning. Refreshed the intro and Astro section with the lazy `import.meta.glob` + library-composition variant.
- Closed T-008.3 (precedence) and T-008.4 (`lazy` `pathToTag`/`pick`) — both implemented earlier in T-008.1/.2 and now documented; added a test for the `pathToTag`/`pick` override path. Suite: 38 tests. T-008 complete.

## 2026-06-03 — Node-only convention resolver (`resolve/node`)

**Tasks:** T-008.5

- Added `fromDirectory(dir, { tagToPath, pick })` behind a new `@webtides/element-js-ssr-renderer/resolve/node` export — a `ResolveFn` that maps a tag to a file on disk (`<el-button>` → `<dir>/el-button.js`) and imports it on demand, so a project's components resolve by filename with no registry and no bundler. Usable as a `resolve` source alone or in an array.
- Quarantined in its own module on purpose: it constructs a _runtime_ import specifier, which a bundler can't analyze — fine in a long-running Node server, but it must never enter an edge bundle, so edge builds that don't import this path never see the dynamic import. Docs point bundled/edge targets to `lazy(import.meta.glob(...))`.
- Accepts a path or `file:` URL base (URL recommended for ESM, since relative paths resolve from `cwd`); caches each found module's import; guards against path traversal in attacker-influenced tags; treats a missing file as a pass-through miss but lets errors _inside_ a found module propagate (a broken component fails loudly instead of looking unregistered).
- Added `test/resolve-node.test.js` (6 tests) + an `el-fixture` component fixture: convention render, `file:` URL base, missing-file pass-through, per-module-once import, traversal refusal, and the missing-arg guard. Suite: 37 tests across 3 files.

## 2026-06-03 — Dev-mode warning for unresolved custom-element tags

**Tasks:** T-008.6

- `onUnresolved` now defaults to a dev-only `console.warn` (once per distinct tag, naming it) when a hyphenated tag matches no component — surfacing the "forgot to register / typo'd the tag" mistake the static registry used to swallow silently. Wired into both `renderToString` (which gained the `onUnresolved` option) and `renderToStringAsync`, so the Astro middleware gets it for free.
- Gated to non-production via `NODE_ENV` and `typeof process` (edge-safe; bundlers inline the value). Suppressible by passing a custom `onUnresolved` (e.g. `() => {}`) for intentionally client-only / third-party tags. Output is otherwise unchanged — unresolved tags still pass through untouched.
- Added 6 tests: warns + names the tag, per-tag dedup across instances, no warning for resolved/plain tags, custom-handler silencing, production silence, and the async path. Suite: 31 tests.

## 2026-06-03 — Astro middleware on the async resolution path

**Tasks:** T-008.7

- `elementSSR` now pre-renders via `renderToStringAsync` and accepts `resolve` / `onUnresolved` alongside the existing `registry`, so the middleware can load components lazily (only those on a page) instead of enumerating them all up front. Output is unchanged for the static-registry case (sync/async parity).
- JSDoc documents both styles: a static registry, and a lazy `[lazy(libraryComponents), lazy(import.meta.glob('../components/*.js'))]` composition where the project source overrides the library on a tag clash.
- Added `test/astro.test.js`: static-registry render, lazy render that loads only the present component, and pass-through of status/headers and non-HTML responses. Suite: 25 tests across 2 files.

## 2026-06-03 — Lazy, multi-source component resolution (`renderToStringAsync`)

**Tasks:** T-008.1, T-008.2

- Added `renderToStringAsync(html, { registry, resolve, onUnresolved })` plus a `lazy()` helper, so components can be resolved on demand from one or more sources instead of a fully-enumerated static `registry`. Only the components actually present on a page are ever loaded — the cold-start / serverless / edge path. The core never calls `import()` itself; sources do.
- A `Source` is a static `{ tag: Class }` registry, a `lazy()`-wrapped importer map (`{ key: () => import() }`, the `import.meta.glob` shape; keys may be tags or module paths via `pathToTag`, class picked via `pick`/`.default`), or a bare `(tag) => Class|Promise` resolver. `resolve` accepts one or an array; later sources win (`{...a,...b}`), so a project source overrides `@webtides/element-library`.
- Implemented as a resolve→render fixpoint over the **unchanged** sync `transformNode` (no async fork of the transform): each pass renders with the registry resolved so far and reports custom-element tags it couldn't resolve through a new `onUnresolved` context hook; the wrapper resolves those in parallel and re-runs until stable. Side benefit: catches custom elements that appear only inside a component's generated template, not just the input HTML.
- `renderToString` stays synchronous and registry-only (extracted a shared `runTransform`); existing behaviour/tests untouched. Added 8 tests covering sync/async parity, bare-fn resolver, present-only loading, glob-path keys, source precedence, generated-template nesting, and `onUnresolved`.

## 2026-06-03 — De-duplicate emitted `<style>` blocks

**Tasks:** T-006

- Light-DOM component styles are now emitted as id'd `<style id="TAGNAME{index}">` tags (matching element-js' `appendStyleSheets` identifiers) and only once per id across the whole document, so N instances of a component no longer repeat the same CSS. The id also lets the client de-dupe against the SSR output on hydration instead of appending a copy.
- Adopted global styles are de-duped within each shadow root (a selector can match the same source more than once). Cross-instance shadow duplication is inherent to shadow-root isolation and intentionally kept.
- `renderComponent` now returns per-style entries; `transformNode` takes a context object (`registry`, `globalStyles`, `lightStyleIds`). Added tests for light dedup and shadow within-root dedup; updated the T-004 light-styles test for the new id'd output.

## 2026-06-03 — Honor `adoptGlobalStyles` for shadow components

**Tasks:** T-005

- `renderToString` now collects the input document's global stylesheets (`<style>` / `<link rel="stylesheet">`, anywhere in the input, excluding sources scoped inside an existing `<template>`) and inlines the ones each shadow component adopts into its declarative shadow root, ahead of the component's own styles.
- Adoption mirrors element-js' option: `false` → none, `true` (default) → all, selector / selector array → only matching sources (`node.matches`); the runtime-only `'document'` token is ignored (no static-HTML equivalent).
- Added tests for all three modes plus template-scoped exclusion; updated README/JSDoc (previously claimed only custom-property inheritance).

## 2026-06-03 — Fix dropped light-DOM component styles

**Tasks:** T-004

- `renderComponent` produced `_styles` but `transformNode`'s light-DOM branch never emitted them, so light-DOM components lost their CSS in SSR output. Now inlined as a `<style>` ahead of the rendered markup.
- Added a test asserting a light-DOM component (`el-input-field`) emits its styles.
- Surfaced two follow-ups from reviewing `example-from-the-past/`: T-005 (`adoptGlobalStyles`) and T-006 (style de-dup).

## 2026-06-03 — Initialized agent workflow

**Tasks:** —

- Scaffolded `TASKS.md` and `WORKLOG.md` via `/my-init`.
- Documented workflow conventions in agent rule files.

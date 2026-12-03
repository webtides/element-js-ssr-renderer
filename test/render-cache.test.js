import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TemplateElement, html, Store } from "@webtides/element-js";
import { renderToString } from "../src/index.js";
import { elementSSR } from "../src/adapters/sveltekit.js";
import {
  DEFAULT_MAXIMUM_CACHE_SIZE,
  cacheUsage,
  clearCache,
} from "../src/render-cache.js";

// The render cache (T-037, GH issue #17): what a component generates for one input is kept in the
// process, and the next element with that input gets it without a render. Off unless the `cache`
// option turns it on. Every component here counts its renders, which is what the tests read.

/** A component class that counts how often its template runs, in `renders`. */
const counting = (Base) =>
  class extends Base {
    static renders = 0;
    template() {
      this.constructor.renders++;
      return super.template();
    }
  };

/** A shadow component that only slots its children. */
const Chip = counting(
  class extends TemplateElement {
    constructor() {
      super({ shadowRender: true, styles: [".chip{color:red}"] });
    }
    properties() {
      return { tone: "neutral" };
    }
    template() {
      return html`<span class="chip ${this.tone}"><slot></slot></span>`;
    }
  },
);

/** A light-DOM component that reads its children. */
const List = counting(
  class extends TemplateElement {
    constructor() {
      super({ styles: [".list{margin:0}"] });
    }
    template() {
      return html`<ul class="list" data-count="${this.children.length}">
        ${this.innerHTML}
      </ul>`;
    }
  },
);

/** A shadow component with elements of its own in its template. */
const Card = counting(
  class extends TemplateElement {
    constructor() {
      super({ shadowRender: true, styles: [".card{display:block}"] });
    }
    properties() {
      return { heading: "" };
    }
    template() {
      return html`<section class="card">
        <h2>${this.heading}</h2>
        <x-chip tone="info">new</x-chip>
        <x-counter count="1"></x-counter>
        <y-unknown></y-unknown>
        <slot></slot>
      </section>`;
    }
  },
);

/** A light-DOM component with state. */
const Counter = counting(
  class extends TemplateElement {
    properties() {
      return { count: 0 };
    }
    template() {
      return html`<output>${this.count}</output>`;
    }
  },
);

/** A component without properties: nothing to serialize. */
const Rule = counting(
  class extends TemplateElement {
    template() {
      return html`<hr class="rule" />`;
    }
  },
);

const Group = counting(class extends TemplateElement {});

const Localized = counting(
  class extends TemplateElement {
    template() {
      return html`<span>${document.documentElement.lang}</span>`;
    }
  },
);

const catalog = {
  "x-chip": Chip,
  "x-list": List,
  "x-card": Card,
  "x-counter": Counter,
  "x-rule": Rule,
  "x-group": Group,
  "x-localized": Localized,
};

const quiet = { onUnresolved: () => {}, onError: () => {} };
const render = (input, options) =>
  renderToString(input, { resolve: catalog, ...quiet, ...options });
const renderCached = (input, options) =>
  render(input, { cache: true, ...options });

const page = (body, head = "") =>
  `<!doctype html><html lang="en"><head><title>Page</title>${head}</head><body>${body}</body></html>`;

beforeEach(() => {
  clearCache();
  for (const Class of Object.values(catalog)) Class.renders = 0;
});

describe("the render cache", () => {
  it("is off by default", async () => {
    await render("<x-chip>a</x-chip><x-chip>a</x-chip>");
    expect(Chip.renders).toBe(2);
    expect(cacheUsage().entries).toBe(0);
  });

  it("renders an element that appears again with the same input once", async () => {
    const input = page(
      '<x-chip tone="info">a</x-chip><x-chip tone="info">a</x-chip><x-chip tone="info">a</x-chip>',
    );
    const out = await renderCached(input);
    expect(Chip.renders).toBe(1);
    expect(out).toBe(await render(input));
  });

  it("holds across renders", async () => {
    const input = page('<x-chip tone="info">a</x-chip><x-rule></x-rule>');
    const first = await renderCached(input);
    const second = await renderCached(input);
    expect(Chip.renders).toBe(1);
    expect(Rule.renders).toBe(1);
    expect(second).toBe(first);
  });

  it("renders once per set of attributes", async () => {
    await renderCached(
      '<x-chip tone="info">a</x-chip><x-chip tone="warn">a</x-chip><x-chip tone="info">a</x-chip>',
    );
    expect(Chip.renders).toBe(2);
  });

  it("finds a component that only slots its children, whatever they are", async () => {
    const input = "<x-chip>one</x-chip><x-chip><b>two</b></x-chip>";
    const out = await renderCached(input);
    expect(Chip.renders).toBe(1);
    expect(out).toBe(await render(input));
    expect(out).toContain("</template>one</x-chip>");
    expect(out).toContain("</template><b>two</b></x-chip>");
  });

  it("renders a component that reads its children once per children", async () => {
    const input =
      "<x-list><li>a</li></x-list><x-list><li>a</li><li>b</li></x-list><x-list><li>a</li></x-list>";
    const out = await renderCached(input);
    expect(List.renders).toBe(2);
    expect(out).toBe(await render(input));
    expect(out.match(/data-count="1"/g)).toHaveLength(2);
    expect(out.match(/data-count="2"/g)).toHaveLength(1);
  });

  it("looks at the children only where a render reads them", async () => {
    // Reads its children with `open`, and not without.
    const Details = counting(
      class extends TemplateElement {
        properties() {
          return { open: false };
        }
        template() {
          return html`<div>${this.open ? this.innerHTML : "closed"}</div>`;
        }
      },
    );
    const input =
      "<x-details>one</x-details><x-details>two</x-details>" +
      "<x-details open>one</x-details><x-details open>two</x-details><x-details open>one</x-details>";
    const options = { resolve: { "x-details": Details } };
    const out = await renderCached(input, options);
    // Closed: once for both. Open: once per children.
    expect(Details.renders).toBe(3);
    Details.renders = 0;
    expect(out).toBe(await render(input, options));
  });

  it("leaves a wrapper with an empty template as it is, without a second render", async () => {
    const input =
      "<x-group><x-chip>a</x-chip></x-group><x-group><p>b</p></x-group>";
    const out = await renderCached(input);
    expect(Group.renders).toBe(1);
    expect(out).toBe(await render(input));
    expect(out).toContain("<x-group><x-chip><template");
    expect(out).toContain("<x-group><p>b</p></x-group>");
  });
});

describe("a page with the cache on", () => {
  const corpus = [
    page(
      '<main><x-card heading="One"><p>slotted</p><x-chip tone="warn">in slot</x-chip></x-card>' +
        '<x-card heading="One"><x-list><li>a</li></x-list></x-card></main>',
      '<link rel="stylesheet" href="/app.css"><style>.global{}</style>',
    ),
    page(
      "<x-list><li><x-list><li>in</li></x-list></li></x-list><x-list><li>b</li></x-list><x-rule></x-rule><x-rule></x-rule>",
    ),
    "<x-group><x-chip>a</x-chip><y-unknown><x-chip>a</x-chip></y-unknown></x-group>",
    '<p><x-chip tone="a"/><x-chip tone="a"></x-chip></p>',
  ];

  for (const options of [
    {},
    { styleLinks: true },
    { serializeState: true },
    { exclude: ["x-chip"] },
  ])
    it(`reads exactly as without it (${JSON.stringify(options)})`, async () => {
      for (const input of corpus) {
        const expected = await render(input, options);
        // Cold, and then from the cache.
        expect(await renderCached(input, options)).toBe(expected);
        expect(await renderCached(input, options)).toBe(expected);
      }
    });

  it("reports the same tags, in the same order", async () => {
    const input = corpus[0] + corpus[2];
    const reports = [];
    for (const cache of [false, true, true]) {
      const order = [];
      let tags;
      await renderToString(input, {
        resolve: catalog,
        cache,
        onUnresolved: (tag) => order.push(tag),
        transforms: {
          post: (output, context) => {
            ({ tags } = context);
            return output;
          },
        },
      });
      reports.push({ order, tags });
    }
    expect(reports[1]).toEqual(reports[0]);
    expect(reports[2]).toEqual(reports[0]);
    expect(reports[0].order).toEqual(["y-unknown"]);
  });

  it("resolves the elements of a cached render when a later render needs them", async () => {
    // The first render has no source for the chip in the card's template, the second has.
    const input = '<x-card heading="c"></x-card>';
    const without = await renderCached(input, { resolve: { "x-card": Card } });
    expect(without).toContain('<x-chip tone="info">new</x-chip>');
    const loader = vi.fn(async () => ({ default: Chip }));
    const withChip = await renderCached(input, {
      resolve: { "x-card": Card, "x-chip": loader },
    });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(withChip).toContain('<x-chip tone="info"><template');
    // One render of the card for both.
    expect(Card.renders).toBe(1);
  });
});

describe("the elements nested in a cached render", () => {
  it("are rendered every time, with their state", async () => {
    // No properties, so no state of its own: the panel may be cached with state transport on.
    const Panel = counting(
      class extends TemplateElement {
        constructor() {
          super({ shadowRender: true });
        }
        template() {
          return html`<section>
            <x-counter count="1"></x-counter>
            <slot></slot>
          </section>`;
        }
      },
    );
    const input = page(
      '<x-panel></x-panel><x-panel><x-counter count="5"></x-counter></x-panel>',
    );
    const options = {
      resolve: { "x-panel": Panel, "x-counter": Counter },
      serializeState: true,
    };
    const expected = await render(input, options);
    Counter.renders = 0;
    Panel.renders = 0;

    const out = await renderCached(input, options);
    expect(out).toBe(expected);
    // The panel is rendered once, the counters in it and in its slot each time: they have state.
    expect(Panel.renders).toBe(1);
    expect(Counter.renders).toBe(3);
    expect(out).toContain(
      '{"x-counter-0":{"count":1},"x-counter-1":{"count":1},"x-counter-2":{"count":5}}',
    );

    expect(await renderCached(input, options)).toBe(expected);
    expect(Panel.renders).toBe(1);
    expect(Counter.renders).toBe(6);
  });

  it("report a tag no source resolves in every render", async () => {
    const onUnresolved = vi.fn();
    for (let attempt = 0; attempt < 2; attempt++)
      await renderCached('<x-card heading="c"></x-card>', { onUnresolved });
    expect(onUnresolved.mock.calls).toEqual([["y-unknown"], ["y-unknown"]]);
  });

  it("write a light-DOM style once per document", async () => {
    const input = page(
      "<x-list><li>a</li></x-list><x-list><li>a</li></x-list>",
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await renderCached(input);
      expect(out.match(/<style id="X-LIST0">/g)).toHaveLength(1);
      expect(out.indexOf('<style id="X-LIST0">')).toBeLessThan(
        out.indexOf("<ul"),
      );
    }
    expect(List.renders).toBe(1);
  });
});

describe("what a cached render is made for", () => {
  it("the language of the document", async () => {
    const german = await renderCached(
      '<html lang="de"><body><x-localized></x-localized></body></html>',
    );
    const english = await renderCached(
      '<html lang="en"><body><x-localized></x-localized></body></html>',
    );
    expect(german).toContain("<!--dom-part-0-->de<!--/dom-part-0-->");
    expect(english).toContain("<!--dom-part-0-->en<!--/dom-part-0-->");
    expect(Localized.renders).toBe(2);
  });

  it("the class, not the tag name: two classes under one name do not meet", async () => {
    const Other = class extends TemplateElement {
      template() {
        return html`<i>other</i>`;
      }
    };
    await renderCached("<x-rule></x-rule>");
    const out = await renderCached("<x-rule></x-rule>", {
      resolve: { "x-rule": Other },
    });
    expect(out).toContain("<i>other</i>");
  });

  it("one class under two names is rendered once, with the style ids of each name", async () => {
    const out = await renderCached("<x-chip>a</x-chip><x-pill>a</x-pill>", {
      resolve: { "x-chip": Chip, "x-pill": Chip },
    });
    expect(Chip.renders).toBe(1);
    expect(out).toContain('<style id="X-CHIP0">');
    expect(out).toContain('<style id="X-PILL0">');
  });

  it("not the styles of the document: each document adopts its own", async () => {
    const first = await renderCached(
      page("<x-chip>a</x-chip>", "<style>.first{}</style>"),
    );
    const second = await renderCached(
      page("<x-chip>a</x-chip>", "<style>.second{}</style>"),
    );
    expect(Chip.renders).toBe(1);
    expect(first).toContain(
      '<template shadowrootmode="open"><style>.first{}</style>',
    );
    expect(second).toContain(
      '<template shadowrootmode="open"><style>.second{}</style>',
    );
  });

  it("not the overrides of a ComponentConfig: each entry applies its own", async () => {
    const plain = await renderCached(page("<x-chip>a</x-chip>"));
    const configured = await renderCached(
      page("<x-chip>a</x-chip>", "<style>.global{}</style>"),
      {
        resolve: {
          "x-chip": {
            component: Chip,
            styles: ".injected{}",
            adoptGlobalStyles: false,
          },
        },
      },
    );
    expect(Chip.renders).toBe(1);
    expect(plain).not.toContain(".injected{}");
    expect(configured).toContain(
      '<template shadowrootmode="open"><style id="X-CHIP-SSR0">.injected{}</style><style id="X-CHIP0">',
    );
  });

  it("not link mode: a cached render is linked or inline as the render asks", async () => {
    const inline = await renderCached(page("<x-chip>a</x-chip>"));
    const linked = await renderCached(page("<x-chip>a</x-chip>"), {
      styleLinks: true,
    });
    expect(Chip.renders).toBe(1);
    expect(inline).toContain('<style id="X-CHIP0">');
    expect(linked).toContain('<link id="X-CHIP0" rel="stylesheet"');
    expect(linked).toContain("<style data-ejs-style-links>@import");
  });
});

describe("what never comes from the cache", () => {
  it("any element while a property provider is set", async () => {
    const input = "<x-chip>a</x-chip><x-chip>b</x-chip>";
    for (let attempt = 0; attempt < 2; attempt++)
      await renderCached(input, { properties: () => ({ tone: "provided" }) });
    expect(Chip.renders).toBe(4);
    expect(cacheUsage().entries).toBe(0);
  });

  it("an element whose component has serialized state", async () => {
    const input = page(
      '<x-counter count="2"></x-counter><x-counter count="2"></x-counter>',
    );
    const options = { serializeState: true };
    const out = await renderCached(input, options);
    expect(Counter.renders).toBe(2);
    expect(cacheUsage().entries).toBe(0);
    expect(out).toContain('<x-counter count="2" ejs:key="x-counter-1">');
    expect(out).toBe(await render(input, options));
  });

  it("but an element without state does, with state transport on", async () => {
    await renderCached("<x-rule></x-rule><x-rule></x-rule>", {
      serializeState: true,
    });
    expect(Rule.renders).toBe(1);
  });

  it("an element whose component holds a store", async () => {
    const store = new Store({ label: "one" });
    const Labelled = counting(
      class extends TemplateElement {
        properties() {
          return { store };
        }
        template() {
          return html`<span>${this.store.label}</span>`;
        }
      },
    );
    const options = { resolve: { "x-labelled": Labelled } };
    expect(await renderCached("<x-labelled></x-labelled>", options)).toContain(
      "one",
    );
    store.label = "two";
    expect(await renderCached("<x-labelled></x-labelled>", options)).toContain(
      "two",
    );
    expect(Labelled.renders).toBe(2);
  });

  it("a component that opts out with a static field", async () => {
    let now = 0;
    const Clock = counting(
      class extends TemplateElement {
        static cache = false;
        template() {
          return html`<time>${++now}</time>`;
        }
      },
    );
    const out = await renderCached("<x-clock></x-clock><x-clock></x-clock>", {
      resolve: { "x-clock": Clock },
    });
    expect(Clock.renders).toBe(2);
    expect(out).toContain("-->1<!--");
    expect(out).toContain("-->2<!--");
  });

  it("a component its ComponentConfig keeps out, and that wins over the class", async () => {
    await renderCached("<x-chip>a</x-chip><x-chip>a</x-chip>", {
      resolve: { "x-chip": { component: Chip, cache: false } },
    });
    expect(Chip.renders).toBe(2);

    const OptedOut = counting(
      class extends TemplateElement {
        static cache = false;
        template() {
          return html`<span>in again</span>`;
        }
      },
    );
    await renderCached("<x-in></x-in><x-in></x-in>", {
      resolve: { "x-in": { component: OptedOut, cache: true } },
    });
    expect(OptedOut.renders).toBe(1);
  });

  it("a component that throws: it is reported in every render", async () => {
    const Broken = class extends TemplateElement {
      template() {
        throw new Error("broken on purpose");
      }
    };
    const onError = vi.fn();
    for (let attempt = 0; attempt < 2; attempt++)
      await renderCached("<x-broken></x-broken>", {
        resolve: { "x-broken": Broken },
        onError,
      });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("a render the parser would write differently than the cache", async () => {
    // A style of nothing but white space (the parser drops the text), and a shadow template
    // with a `</template>` of its own.
    const Blank = counting(
      class extends TemplateElement {
        constructor() {
          super({ shadowRender: true, styles: [" "] });
        }
        template() {
          return html`<span>blank</span>`;
        }
      },
    );
    const Templated = counting(
      class extends TemplateElement {
        constructor() {
          super({ shadowRender: true });
        }
        template() {
          return html`<template><p>inert</p></template><span>after</span>`;
        }
      },
    );
    const options = { resolve: { "x-blank": Blank, "x-templated": Templated } };
    const input =
      "<x-blank></x-blank><x-blank></x-blank><x-templated></x-templated><x-templated></x-templated>";
    const out = await renderCached(input, options);
    expect(Blank.renders).toBe(2);
    expect(Templated.renders).toBe(2);
    expect(cacheUsage().entries).toBe(0);
    expect(out).toBe(await render(input, options));
  });
});

describe("the size of the cache", () => {
  it("counts the characters of what it holds", async () => {
    await renderCached('<x-chip tone="a">a</x-chip>');
    const { entries, size } = cacheUsage();
    expect(entries).toBe(1);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(DEFAULT_MAXIMUM_CACHE_SIZE);
  });

  it("stays below its maximum and drops what was used longest ago", async () => {
    await renderCached('<x-chip tone="a">a</x-chip>');
    const { size: one } = cacheUsage();
    // Room for two entries of this size, not for three.
    const cache = { maximumSize: one * 2 + 10 };
    await renderCached('<x-chip tone="b">a</x-chip>', { cache });
    await renderCached('<x-chip tone="a">a</x-chip>', { cache }); // "a" is used again
    await renderCached('<x-chip tone="c">a</x-chip>', { cache }); // "b" has to go
    expect(cacheUsage().entries).toBe(2);
    expect(cacheUsage().size).toBeLessThanOrEqual(cache.maximumSize);
    expect(Chip.renders).toBe(3);

    await renderCached('<x-chip tone="a">a</x-chip>', { cache });
    expect(Chip.renders).toBe(3);
    await renderCached('<x-chip tone="b">a</x-chip>', { cache });
    expect(Chip.renders).toBe(4);
  });

  it("does not store what is larger than the cache", async () => {
    await renderCached('<x-chip tone="a">a</x-chip>', {
      cache: { maximumSize: 10 },
    });
    expect(cacheUsage()).toEqual({ entries: 0, size: 0 });
  });
});

describe("the cache option", () => {
  it("is loud on a mistake", async () => {
    await expect(render("", { cache: 100 })).rejects.toThrow(/`cache` must be/);
    await expect(render("", { cache: { size: 100 } })).rejects.toThrow(
      /unknown `cache` key\(s\): size/,
    );
    await expect(render("", { cache: { maximumSize: 0 } })).rejects.toThrow(
      /`cache.maximumSize` must be/,
    );
  });

  it("stays off for false, null and undefined", async () => {
    for (const cache of [false, null, undefined])
      await render("<x-rule></x-rule><x-rule></x-rule>", { cache });
    expect(Rule.renders).toBe(6);
  });

  it("reaches the render through an adapter", async () => {
    const handle = elementSSR({ resolve: catalog, cache: true });
    for (let attempt = 0; attempt < 2; attempt++)
      await handle({
        event: {},
        resolve: (_event, { transformPageChunk }) =>
          transformPageChunk({ html: "<x-rule></x-rule>", done: true }),
      });
    expect(Rule.renders).toBe(1);
  });
});

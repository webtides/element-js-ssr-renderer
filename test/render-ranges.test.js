import "../src/dom-shim.js"; // must precede any component import
import { describe, it, expect, vi } from "vitest";
import { TemplateElement, html } from "@webtides/element-js";
import { renderToString } from "../src/index.js";
import { internals } from "../src/render-to-string.js";

// A render reads only the elements it changes and leaves the text around them as it is (T-036,
// GH issue #16). Where it cannot, it parses the whole document, as every render did before. The
// tests here hold the two ways against each other and pin what differs: the markup around the
// elements.

class Card extends TemplateElement {
  constructor() {
    super({ shadowRender: true, styles: [".card{display:block}"] });
  }
  properties() {
    return { heading: "" };
  }
  template() {
    return html`<section class="card">
      <h2>${this.heading}</h2>
      <x-badge tone="info">new</x-badge>
      <slot></slot>
    </section>`;
  }
}

class Badge extends TemplateElement {
  constructor() {
    super({
      shadowRender: true,
      styles: [".badge{color:red}"],
      adoptGlobalStyles: false,
    });
  }
  properties() {
    return { tone: "neutral" };
  }
  template() {
    return html`<span class="badge ${this.tone}"><slot></slot></span>`;
  }
}

class List extends TemplateElement {
  constructor() {
    super({ styles: [".list{margin:0}"] });
  }
  template() {
    return html`<ul class="list" data-count="${this.children.length}">
      ${this.innerHTML}
    </ul>`;
  }
}

class Group extends TemplateElement {}

class Counter extends TemplateElement {
  properties() {
    return { count: 0 };
  }
  template() {
    return html`<output>${this.count}</output>`;
  }
}

class Themed extends TemplateElement {
  constructor() {
    super({ shadowRender: true, adoptGlobalStyles: ".theme" });
  }
  template() {
    return html`<span>themed</span>`;
  }
}

class Placed extends TemplateElement {
  constructor() {
    super({ shadowRender: true, adoptGlobalStyles: "head > style" });
  }
  template() {
    return html`<span>placed</span>`;
  }
}

class Localized extends TemplateElement {
  template() {
    return html`<span>${document.documentElement.lang}</span>`;
  }
}

class Broken extends TemplateElement {
  template() {
    throw new Error("broken on purpose");
  }
}

const catalog = {
  "x-card": Card,
  "x-badge": Badge,
  "x-list": List,
  "x-group": Group,
  "x-counter": Counter,
  "x-themed": Themed,
  "x-placed": Placed,
  "x-localized": Localized,
  "x-broken": Broken,
};

const quiet = { onUnresolved: () => {}, onError: () => {} };

/** Render with a parse of the whole document, the way every pass worked before T-036. */
async function renderDocument(input, options) {
  internals.fullParse = true;
  try {
    return await renderToString(input, options);
  } finally {
    internals.fullParse = false;
  }
}

const render = (input, options) =>
  renderToString(input, { resolve: catalog, ...quiet, ...options });

/** Render both ways and expect the same output. Returns it. */
async function renderBoth(input, options) {
  const ranges = await render(input, options);
  const document = await renderDocument(input, {
    resolve: catalog,
    ...quiet,
    ...options,
  });
  expect(ranges).toBe(document);
  return ranges;
}

const page = (body, head = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Page</title>${head}</head><body>${body}</body></html>`;

describe("a document without elements to render", () => {
  it("comes back as it went in, without a custom-element tag", async () => {
    // Markup a parser would rewrite: a slash in a void tag, an end tag with nothing to end.
    const input = page('<p>one<br/>two</span></p><img src="a.png" />');
    expect(await render(input)).toBe(input);
  });

  it("comes back as it went in, with tags no source resolves", async () => {
    const onUnresolved = vi.fn();
    const input = page("<y-one/><p><y-two></y-two><y-one></y-one></p>");
    expect(await render(input, { onUnresolved })).toBe(input);
    expect(onUnresolved.mock.calls).toEqual([["y-one"], ["y-two"]]);
  });
});

describe("the markup around the elements", () => {
  it("comes out byte for byte as it went in", async () => {
    const before =
      "<!DOCTYPE html>\n<HTML lang=en><head><meta charset=utf-8 /><title>Page</title></head>\n" +
      '<body   class="a  b" ><p>one<br/>two<p>three</span><input disabled /><y-unknown/>' +
      "<!-- a comment --><table><tr><td>a<tr><td>b</table><main>";
    const after =
      '</main><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><script>if (a < b) {}</script>\n</body></HTML>\n';
    const out = await render(`${before}<x-badge>new</x-badge>${after}`);
    expect(out.startsWith(`${before}<x-badge>`)).toBe(true);
    expect(out.endsWith(`</x-badge>${after}`)).toBe(true);
    expect(out).toContain('<template shadowrootmode="open">');
  });

  it("stays as it is between two elements too", async () => {
    const between = "<p>between<br/></p></i>";
    const out = await render(
      `<x-badge>one</x-badge>${between}<x-badge>two</x-badge>`,
    );
    expect(out.split(between)).toHaveLength(2);
    expect(out.match(/shadowrootmode/g)).toHaveLength(2);
  });

  it("is what the parser makes of it when the whole document is parsed", async () => {
    // The difference between the two ways, and the only one.
    const input = "<p>one<br/>two</span></p><x-badge>new</x-badge>";
    expect(await render(input)).toContain("<p>one<br/>two</span></p>");
    expect(await renderDocument(input, { resolve: catalog })).toContain(
      "<p>one<br>two</p>",
    );
  });
});

describe("the elements, both ways", () => {
  it("renders shadow and light-DOM components, nested and slotted", async () => {
    const out = await renderBoth(
      page(
        '<main><x-card heading="One"><p>slotted</p><x-badge tone="warn">in slot</x-badge></x-card>' +
          "<x-list><li>a</li><li>b</li></x-list><x-list><li>c</li></x-list></main>",
      ),
    );
    // The badge of the card's template and the one in its slot.
    expect(out.match(/class="badge/g)).toHaveLength(2);
    expect(out).toContain('data-count="2"');
    // The style of a light-DOM component once for the document.
    expect(out.match(/<style id="X-LIST0">/g)).toHaveLength(1);
  });

  it("renders an element inside one of its own name, and a tag that closes itself", async () => {
    const input = page(
      "<x-list><li><x-list><li>in</li></x-list></li></x-list><x-badge></x-badge>",
    );
    await renderBoth(input);
    expect(await render("<p><x-badge/></p>")).toMatch(
      /^<p><x-badge><template shadowrootmode="open">.*<\/template><\/x-badge><\/p>$/s,
    );
  });

  it("leaves a wrapper with an empty template and a failing component as they are", async () => {
    const onError = vi.fn();
    const out = await renderBoth(
      page(
        "<x-group><x-badge>in group</x-badge></x-group><x-broken><p>kept</p></x-broken>",
      ),
      { onError },
    );
    expect(out).toContain("<x-broken><p>kept</p></x-broken>");
    expect(out).toContain("<x-group><x-badge><template");
  });

  it("renders an element inside one no source resolves", async () => {
    const onUnresolved = vi.fn();
    const out = await renderBoth(
      page("<y-shell><x-badge>in shell</x-badge></y-shell>"),
      { onUnresolved },
    );
    expect(out).toContain("<y-shell><x-badge><template");
  });

  it("does not render what is text to the parser", async () => {
    const input = page(
      "<!-- <x-badge>comment</x-badge> -->" +
        "<script>const markup = '<x-badge>script</x-badge>';</script>" +
        "<pre><x-badge>pre</x-badge></pre>" +
        '<div title="<x-badge>attribute</x-badge>"></div>' +
        "<x-badge>real</x-badge>",
    );
    const out = await renderBoth(input);
    expect(out.match(/shadowrootmode/g)).toHaveLength(1);
  });

  it("reports unresolved tags in the same order", async () => {
    const input = page(
      "<y-first></y-first><x-card><y-in-slot></y-in-slot></x-card><y-last></y-last><y-first></y-first>",
    );
    const orders = [];
    for (const way of [render, renderDocument]) {
      const order = [];
      let tags;
      await way(input, {
        // Without `x-badge`, the card's template has an unresolved tag of its own.
        resolve: { "x-card": Card },
        onUnresolved: (tag) => order.push(tag),
        transforms: {
          post: (output, context) => {
            ({ tags } = context);
            return output;
          },
        },
      });
      orders.push({ order, tags });
    }
    expect(orders[0]).toEqual(orders[1]);
    expect(orders[0].order).toEqual([
      "y-first",
      "x-badge",
      "y-in-slot",
      "y-last",
    ]);
  });

  it("gives a property provider the element with its attributes and children", async () => {
    const seen = [];
    const properties = ({ tag, node }) => {
      seen.push([tag, node.getAttribute("heading"), node.innerHTML]);
      return { heading: "provided" };
    };
    const out = await renderBoth(
      page('<x-card><p>slotted</p></x-card><x-card heading="own"></x-card>'),
      { properties, resolve: { "x-card": Card } },
    );
    expect(out).toContain("provided<!--/dom-part-0--></h2>");
    expect(seen.slice(0, 2)).toEqual([
      ["x-card", undefined, "<p>slotted</p>"],
      ["x-card", "own", ""],
    ]);
  });

  it("gives a property provider no ancestors outside of the outermost element", async () => {
    let inMain;
    await render(page("<main><x-counter></x-counter></main>"), {
      properties: ({ node }) => {
        inMain = Boolean(node.closest("main"));
        return {};
      },
    });
    expect(inMain).toBe(false);
  });
});

describe("what a render takes from the document", () => {
  it("adopts every global style source, wherever it is", async () => {
    const out = await renderBoth(
      page(
        '<x-themed></x-themed><x-card heading="c"></x-card>' +
          '<style class="theme">.late{}</style>' +
          "<template><style>.in-template{}</style></template>",
        '<link rel="stylesheet" href="/app.css"><link rel="icon" href="/i.png"><style class="theme">.early{}</style>',
      ),
    );
    const themed = out.slice(
      out.indexOf("<x-themed>"),
      out.indexOf("</x-themed>"),
    );
    expect(themed).toContain(".early{}");
    expect(themed).toContain(".late{}");
    expect(themed).not.toContain("/app.css");
    const card = out.slice(out.indexOf("<x-card"), out.indexOf("<h2>"));
    expect(card).toContain('<link rel="stylesheet" href="/app.css">');
    expect(card).not.toContain("/i.png");
    expect(card).not.toContain(".in-template{}");
  });

  it("parses the document for a selector that asks where a source sits", async () => {
    const input = page(
      "<br/><x-placed></x-placed><style>.in-body{}</style>",
      "<style>.in-head{}</style>",
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await renderBoth(input);
      const placed = out.slice(
        out.indexOf("<x-placed>"),
        out.indexOf("</x-placed>"),
      );
      expect(placed).toContain(".in-head{}");
      expect(placed).not.toContain(".in-body{}");
      // The parser's `<br>`: the whole document went through it.
      expect(out).toContain("<br><x-placed>");
    }
  });

  it("keeps to the ranges for a selector that asks about the source alone", async () => {
    const out = await render(
      page(
        "<br/><x-themed></x-themed>",
        '<style class="theme">.theme-rule{}</style>',
      ),
    );
    expect(out).toContain("<br/><x-themed>");
    expect(out).toContain(
      '<template shadowrootmode="open"><style class="theme">',
    );
  });

  it("renders with the language of the document", async () => {
    const input =
      '<html lang="de"><body><x-localized></x-localized></body></html>';
    const out = await renderBoth(input);
    expect(out).toContain("<span><!--dom-part-0-->de<!--/dom-part-0--></span>");
    expect(document.documentElement.lang).toBe("en");
  });

  it("puts the state script in front of the end of the body", async () => {
    const out = await renderBoth(
      page('<main><x-counter count="3"></x-counter></main>'),
      {
        serializeState: true,
      },
    );
    expect(out).toMatch(
      /<\/main><script type="ejs\/json">\{"x-counter-0":\{"count":3\}\}<\/script><\/body><\/html>$/,
    );
  });

  it("puts the state script at the end of an input without a body", async () => {
    const out = await renderBoth(
      '<x-counter count="1"></x-counter><x-counter count="2"></x-counter><p>end</p>',
      { serializeState: true },
    );
    expect(out).toMatch(
      /<p>end<\/p><script type="ejs\/json">\{"x-counter-0":\{"count":1\},"x-counter-1":\{"count":2\}\}<\/script>$/,
    );
  });

  it("puts the state script at the end of a document whose body has no end tag", async () => {
    const out = await render(
      '<html><body><x-counter count="1"></x-counter><p>end</p>',
      {
        serializeState: true,
      },
    );
    expect(out).toMatch(/<p>end<\/p><script type="ejs\/json">.*<\/script>$/);
  });

  it("puts the import lines of link mode at the end of the head", async () => {
    const out = await renderBoth(page("<x-badge>a</x-badge>"), {
      styleLinks: true,
    });
    expect(out).toMatch(
      /<title>Page<\/title><style data-ejs-style-links>@import url\("\/_element-styles\/x-badge\.0\.[^"]+\.css"\) not all;<\/style><\/head>/,
    );
    expect(out).toMatch(
      /<x-badge><template shadowrootmode="open"><link id="X-BADGE0" rel="stylesheet"/,
    );
  });

  it("adds the import lines to the ones an earlier render left", async () => {
    const first = await render(page("<x-badge>a</x-badge>"), {
      styleLinks: true,
    });
    const second = await renderBoth(
      first.replace("</body>", '<x-card heading="c"></x-card></body>'),
      { styleLinks: true },
    );
    expect(second.match(/<style data-ejs-style-links>/g)).toHaveLength(1);
    const [, lines] = second.match(
      /<style data-ejs-style-links>(.*?)<\/style>/,
    );
    expect(lines.match(/@import/g)).toHaveLength(2);
    expect(lines).toContain("x-card.0.");
  });

  it("keeps the styles inline without a head, or with one that has no end tag", async () => {
    for (const input of [
      "<x-badge>a</x-badge>",
      "<html><head><title>t</title><body><x-badge>a</x-badge></body></html>",
    ]) {
      const out = await render(input, { styleLinks: true });
      expect(out).toContain('<style id="X-BADGE0">');
      expect(out).not.toContain("data-ejs-style-links");
    }
  });
});

describe("a document the render cannot take apart", () => {
  it("is parsed as a whole when an element never ends", async () => {
    // What the parser makes of an element without its end tag: it takes the element out and
    // keeps its children. Not what a browser does, but what a render gave before, and gives.
    const out = await renderBoth("<main><x-badge>open<p>after</p></main>");
    expect(out).toBe("<main>open<p>after</p></main>");
  });

  it("is parsed as a whole when an element inside an element never ends", async () => {
    // To the parser the `</x-list>` does not end the list while the `<span>` is open.
    await renderBoth("<x-list><li><span>open</li></x-list><p>after</p>");
  });

  it("is parsed as a whole when an end tag is written differently", async () => {
    await renderBoth("<x-badge>a</X-BADGE><p>after</p>");
  });

  it("is parsed as a whole when the body is inside of an element", async () => {
    const out = await renderBoth(
      '<html><x-group><body><x-counter count="1"></x-counter></body></x-group></html>',
      { serializeState: true },
    );
    expect(out).toContain('<script type="ejs/json">');
  });
});

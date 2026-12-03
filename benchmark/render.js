// What a render costs, and what it follows: the size of the page or the elements on it (T-035,
// GH issues #16 and #17). Run with `npm run benchmark`.
//
// The pages are built here, so the numbers do not move with a fixture: a list page of a few
// hundred kB with a dozen elements in its toolbar, the same page without any element, and small
// pages where the elements are nearly all there is. The components are the ones of
// `@webtides/element-library` (a shadow button with 9 kB of styles, a light-DOM input field), so
// an instance costs what it costs in an app.
import "../src/dom-shim.js"; // must precede any component import
import { parse } from "node-html-parser";
import Button from "@webtides/element-library/button";
import InputField from "@webtides/element-library/input-field";
import { renderToString } from "../src/index.js";

const catalog = { "el-button": Button, "el-input-field": InputField };

const row = (index) =>
  `<tr class="row"><td>${index}</td><td><a href="/items/${index}">Item number ${index}</a></td>` +
  `<td><span class="badge badge-neutral">open</span></td><td>2026-12-03</td>` +
  `<td class="text-right">1.234,56</td></tr>\n`;

const buttons = (count, label) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<el-button variant="primary" size="small">${label(index)}</el-button>`,
  ).join("");

const fields = (count) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<el-input-field name="field-${index}" label="Field ${index}" value="Value ${index}"></el-input-field>`,
  ).join("");

/** A document: `rows` table rows and what a framework inlines for them, around `content`. */
const page = (rows, content) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Benchmark</title>` +
  `<link rel="stylesheet" href="/assets/app.css"></head><body><nav>${content}</nav><table>` +
  Array.from({ length: rows }, (_, index) => row(index)).join("") +
  `</table><script type="application/json">${JSON.stringify(
    Array.from({ length: rows }, (_, index) => ({
      id: index,
      title: `Item number ${index}`,
    })),
  )}</script></body></html>`;

const cases = [
  {
    name: "large page, 12 buttons",
    html: page(
      1500,
      buttons(12, (index) => `Action ${index}`),
    ),
  },
  { name: "large page, no element", html: page(1500, "") },
  {
    name: "small page, 12 buttons",
    html: page(
      0,
      buttons(12, (index) => `Action ${index}`),
    ),
  },
  {
    name: "small page, 200 buttons, all the same",
    html: page(
      0,
      buttons(200, () => "Edit"),
    ),
  },
  {
    name: "small page, 200 buttons, 200 labels",
    html: page(
      0,
      buttons(200, (index) => `Action ${index}`),
    ),
  },
  { name: "small page, 60 input fields", html: page(0, fields(60)) },
];

/** The options a case is rendered with, by column. A column the renderer does not know is left out. */
const columns = [
  { name: "render", options: {} },
  { name: "cache", options: { cache: true } },
];

const REPETITIONS = 30;
const WARM_UP = 5;

async function median(run) {
  for (let index = 0; index < WARM_UP; index++) await run();
  const times = [];
  for (let index = 0; index < REPETITIONS; index++) {
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

const milliseconds = (value) => `${value.toFixed(2)} ms`;
const kilobytes = (text) => `${(text.length / 1024).toFixed(0)} kB`;

const header = [
  "case",
  "input",
  "output",
  "parse + serialise",
  ...columns.map((column) => column.name),
];
const table = [header];

for (const { name, html } of cases) {
  const output = await renderToString(html, {
    resolve: catalog,
    onUnresolved: () => {},
  });
  const line = [
    name,
    kilobytes(html),
    kilobytes(output),
    // What reading the input into a tree and writing it back costs on its own: the part of a
    // render that follows the size of the page.
    milliseconds(
      await median(async () => parse(html, { comment: true }).toString()),
    ),
  ];
  for (const column of columns) {
    line.push(
      milliseconds(
        await median(() =>
          renderToString(html, {
            resolve: catalog,
            onUnresolved: () => {},
            ...column.options,
          }),
        ),
      ),
    );
  }
  table.push(line);
}

const widths = header.map((_, index) =>
  Math.max(...table.map((line) => line[index].length)),
);
console.log(
  `node ${process.version}, median of ${REPETITIONS} runs after ${WARM_UP} warm-up runs\n`,
);
for (const line of table)
  console.log(
    line
      .map((cell, index) =>
        index === 0 ? cell.padEnd(widths[index]) : cell.padStart(widths[index]),
      )
      .join("  "),
  );

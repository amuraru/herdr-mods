import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runtime, cx, nodes } from "./runtime.mjs";

const modNames = [
  "git-graph", "annotator", "redline", "gitview", "gitview-tab", "gitview-diff",
  "gitview-agents", "gitview-ask", "gitview-keys", "gitview-mark", "gitview-sidebar", "gitview-tracing",
];
const installed = Object.fromEntries(modNames.map(name => [`/app/mods/${name}/mod.json`, "{}"]));
const find = (root, id) => nodes(root).find(node => node.id === id);
const plain = value => JSON.parse(JSON.stringify(value));

async function menu(files = installed) {
  const rt = await runtime({ files, props: { view: "tools", overlay: "tools-popup" } });
  const { default: Nav } = await rt.import("sidebar-nav/main.js");
  const nav = new Nav(), context = cx();
  nav.init({}, context);
  await Promise.all(context.tasks);
  return { rt, nav, context };
}

test("the sidebar opens one Tools popup and keeps its existing navigation", async () => {
  const rt = await runtime();
  const { default: Nav } = await rt.import("sidebar-nav/main.js");
  const nav = new Nav(), context = cx();
  nav.init({}, context);
  const rendered = nav.render(context);
  find(rendered, "nav-tools").handlers.on_click[0]({}, context);
  assert.equal(rt.state.overlays.at(-1).mod, "sidebar-nav");
  assert.deepEqual(plain(rt.state.overlays.at(-1).props), { view: "tools" });
  find(rendered, "nav-issues").handlers.on_click[0]({}, context);
  assert.deepEqual(plain(rt.state.commands.at(-1)), ["mod.open", { name: "issues" }]);
});

for (const id of ["git-graph", "annotator"]) {
  test(`Tools opens ${id} without replacing the Changes panel`, async () => {
    const { rt, nav, context } = await menu();
    find(nav.render(context), `tool-${id}`).handlers.on_click[0]({}, context);
    assert.deepEqual(plain(rt.state.commands), [
      ["layout.show", { id }],
      ["layout.select", { stack: "panel-body", child: id }],
      ["layout.show", { id: "panel" }],
    ]);
    assert.deepEqual(rt.state.closed, ["tools-popup"]);
  });
}

for (const [id, launcher] of [["gitview", "gitview-tab"], ["redline", "redline"]]) {
  test(`Tools uses the existing ${id} launcher and closes only its own popup`, async () => {
    const { rt, nav, context } = await menu();
    find(nav.render(context), `tool-${id}`).handlers.on_click[0]({}, context);
    assert.deepEqual(plain(rt.state.commands), [["mod.open", { name: launcher }]]);
    assert.deepEqual(rt.state.closed, ["tools-popup"]);
  });
}

test("a missing Gitview helper disables its entry without affecting other tools", async () => {
  const files = { ...installed };
  delete files["/app/mods/gitview-diff/mod.json"];
  const { rt, nav, context } = await menu(files);
  const row = find(nav.render(context), "tool-gitview");
  assert.match(row.attrs.tooltip, /gitview-diff/);
  row.handlers.on_click[0]({}, context);
  assert.deepEqual(rt.state.commands, []);
  assert.deepEqual(rt.state.closed, []);
  find(nav.render(context), "tool-redline").handlers.on_click[0]({}, context);
  assert.deepEqual(plain(rt.state.commands), [["mod.open", { name: "redline" }]]);
});

test("Tools supports keyboard selection and Escape without launching a tool", async () => {
  const { rt, nav, context } = await menu();
  nav.render(context).handlers.on_key_down[0]({ key: "down" }, context);
  nav.render(context).handlers.on_key_down[0]({ key: "enter" }, context);
  assert.deepEqual(plain(rt.state.commands)[0], ["mod.open", { name: "gitview-tab" }]);
  const second = await menu();
  second.nav.render(second.context).handlers.on_key_down[0]({ key: "escape" }, second.context);
  assert.deepEqual(second.rt.state.commands, []);
  assert.deepEqual(second.rt.state.closed, ["tools-popup"]);
});

test("extra side panels are optional and cannot displace Files or Better Changes by default", async () => {
  const layout = JSON.parse(await readFile(new URL("../layouts/orca.json", import.meta.url), "utf8"));
  const all = node => [node, ...(node.children ?? []).flatMap(all)];
  const body = all(layout).find(node => node.id === "panel-body");
  assert.equal(body.active, "files");
  assert.equal(body.children.find(node => node.id === "changes").content.mod, "better-changes");
  for (const id of ["git-graph", "gitview", "annotator"]) {
    const block = body.children.find(node => node.id === id);
    assert.equal(block?.content.mod, id);
    assert.equal(block.hidden, true);
  }
});

test("Orca remembers an opened tool panel per space without adding toolbar buttons", async () => {
  const rt = await runtime({
    spaces: [{ id: "s1", active: true, tabs: [] }],
    layout: {
      id: "panel", hidden: true, children: [{
        id: "panel-body", active: "files", children: [
          { id: "files", content: { mod: "files-open-with" } },
          { id: "changes", content: { mod: "better-changes" } },
          { id: "git-graph", hidden: false, content: { mod: "git-graph" } },
        ],
      }],
    },
  });
  const { default: Tabs } = await rt.import("my-tabs/main.js");
  const tabs = new Tabs();
  tabs.panels = { s1: "git-graph" };
  const rendered = tabs.render(cx());
  assert.deepEqual(plain(rt.state.commands), [
    ["layout.select", { stack: "panel-body", child: "git-graph" }],
    ["layout.show", { id: "panel" }],
  ]);
  assert.equal(find(rendered, "panel-git-graph"), undefined);
});

test("the Gitview panel shortcut reveals its optional slot before invoking the native helper", async () => {
  const keys = JSON.parse(await readFile(new URL("../keys.json", import.meta.url), "utf8"));
  const action = keys["layout:orca"]["cmd-shift-g"];
  assert.ok(action.startsWith("sidebar-nav."));
  const queue = [action.slice("sidebar-nav.".length)];
  const rt = await runtime({ nextCommand: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {}) });
  const { default: Nav } = await rt.import("sidebar-nav/main.js");
  const nav = new Nav();
  nav.init({}, cx());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(rt.state.commands), [
    ["layout.show", { id: "gitview" }],
    ["mod.open", { name: "gitview-sidebar" }],
  ]);
});

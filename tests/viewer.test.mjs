import assert from "node:assert/strict";
import test from "node:test";
import { runtime, cx, nodes } from "./runtime.mjs";

const KEY = "files-open-with.soft-wrap";
const FILE = "/one/main.js";
const TEXT = "const longLine = '" + "text ".repeat(100) + "';";
const find = (view, id) => nodes(view.render(cx())).find(node => node.id === id);
const click = button => {
  assert.ok(button, "Expected toolbar control");
  button.handlers.on_click[0]({}, cx());
};

async function viewer(rt, file = FILE, on = null) {
  const { default: Viewer } = await rt.import("files-open-with/viewer.js");
  rt.state.props = { file, on };
  const view = new Viewer(), context = cx();
  view.init({}, context);
  await Promise.all(context.tasks);
  return view;
}

test("wrap toggles both ways without replacing the readonly editor", async () => {
  const rt = await runtime({ files: { [FILE]: TEXT } });
  const view = await viewer(rt), code = view.code;
  assert.ok(code, view.error);
  assert.equal(code.options.soft_wrap, false);
  assert.equal(code.options.readonly, true);
  assert.equal(code.options.value, TEXT);
  click(find(view, "fow-wrap"));
  assert.equal(rt.state.shared[KEY], true);
  assert.equal(code.wrapChanges.at(-1), true);
  const calls = code.wrapChanges.length;
  find(view, "fow-wrap");
  find(view, "fow-wrap");
  assert.equal(code.wrapChanges.length, calls, "Rendering an unchanged preference does not reconfigure the editor");
  click(find(view, "fow-wrap"));
  assert.equal(rt.state.shared[KEY], false);
  assert.equal(code.wrapChanges.at(-1), false);
  assert.equal(view.code, code);
  assert.equal(rt.state.editors.length, 1);
  assert.equal(code.released, false);
  assert.equal(view.text, TEXT);
  view.close();
});

test("wrap preference propagates to open files and survives a new mod runtime", async () => {
  const rt = await runtime({ files: { [FILE]: TEXT, "/one/second.txt": "another file" } });
  const first = await viewer(rt), second = await viewer(rt, "/one/second.txt");
  find(second, "fow-wrap");
  click(find(first, "fow-wrap"));
  find(second, "fow-wrap");
  assert.equal(second.code.wrapChanges.at(-1), true);
  const reopened = await runtime({ shared: rt.state.shared, files: { [FILE]: TEXT } });
  const next = await viewer(reopened);
  assert.equal(next.code.options.soft_wrap, true);
  click(find(next, "fow-wrap"));
  find(first, "fow-wrap");
  assert.equal(first.code.wrapChanges.at(-1), false);
  first.close(); second.close(); next.close();
});

test("file reload retains wrapping and remote text receives the same preference", async () => {
  const rt = await runtime({ shared: { [KEY]: true }, files: { [FILE]: TEXT } });
  const view = await viewer(rt, FILE, "server"), old = view.code, context = cx();
  assert.equal(old.options.soft_wrap, true);
  assert.equal(rt.state.fileReads.find(read => read.path === FILE).options.on, "server");
  rt.state.files[FILE] = "changed file contents";
  view.load(context);
  await Promise.all(context.tasks);
  assert.notEqual(view.code, old);
  assert.equal(old.released, true);
  assert.equal(view.code.options.soft_wrap, true);
  assert.equal(view.code.options.value, "changed file contents");
  view.close();
});

test("an in-flight file read uses the latest preference when creating the editor", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const rt = await runtime({ props: { file: FILE }, files: { [FILE]: pending } });
  const { default: Viewer } = await rt.import("files-open-with/viewer.js");
  const view = new Viewer(), context = cx();
  view.init({}, context);
  assert.equal(find(view, "fow-wrap"), undefined);
  rt.state.shared[KEY] = true;
  finish(TEXT);
  await Promise.all(context.tasks);
  assert.equal(view.code.options.soft_wrap, true);
  view.close();
});

test("Markdown exposes wrap only in source and preserves it when switching modes", async () => {
  const file = "/one/README.md";
  const rt = await runtime({ shared: { [KEY]: true }, files: { [file]: "# Long heading\n" + TEXT } });
  const view = await viewer(rt, file), code = view.code;
  assert.equal(find(view, "fow-wrap"), undefined);
  click(find(view, "fow-mode"));
  click(find(view, "fow-wrap"));
  assert.equal(rt.state.shared[KEY], false);
  assert.equal(code.wrapChanges.at(-1), false);
  click(find(view, "fow-mode"));
  assert.equal(find(view, "fow-wrap"), undefined);
  click(find(view, "fow-mode"));
  assert.ok(find(view, "fow-wrap"));
  assert.equal(view.code, code);
  assert.equal(code.released, false);
  view.close();
});

test("panel previews share the toggle with viewer tabs", async () => {
  const rt = await runtime({ files: { [FILE]: TEXT } });
  rt.state.spaces[0].active = true;
  const { default: Panel } = await rt.import("files-open-with/panel.js");
  const panel = new Panel(), context = cx();
  panel.init({}, context);
  await Promise.all(context.tasks);
  assert.equal(find(panel, "fow-wrap"), undefined);
  panel.show("main.js", context);
  await Promise.all(context.tasks);
  assert.ok(panel.code, panel.fileError);
  assert.equal(panel.code.options.soft_wrap, false);
  const tab = await viewer(rt);
  click(find(panel, "fow-wrap"));
  assert.equal(panel.code.wrapChanges.at(-1), true);
  find(tab, "fow-wrap");
  assert.equal(tab.code.wrapChanges.at(-1), true);
  const count = panel.code.wrapChanges.length;
  panel.render(cx());
  assert.equal(panel.code.wrapChanges.length, count);
  panel.show(null);
  panel.show("main.js", context);
  await Promise.all(context.tasks);
  assert.equal(panel.code.options.soft_wrap, true);
  panel.show(null); tab.close();
});

test("unavailable and binary files have no wrap control", async () => {
  for (const text of [null, "\0binary"]) {
    const rt = await runtime({ files: { [FILE]: text } });
    const view = await viewer(rt);
    assert.equal(view.code, undefined);
    assert.ok(view.error);
    assert.equal(find(view, "fow-wrap"), undefined);
    view.close();
  }
});

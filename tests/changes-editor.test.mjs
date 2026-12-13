import assert from "node:assert/strict";
import test from "node:test";
import { runtime, cx, nodes } from "./runtime.mjs";

const FILE = "/one/main.js", ORIGINAL = "const value = 1;\r\n";
const WRAP = "files-open-with.soft-wrap";
const DRAFTS = "better-changes.edit-drafts";
const drafts = rt => Object.fromEntries(Object.entries(rt.state.shared[DRAFTS] ?? {})
  .map(([file, entries]) => [file, Array.isArray(entries) ? entries.at(-1) : entries]));
const find = (view, id) => nodes(view.renderDiff()).find(node => node.id === id);
const type = (view, text) => {
  view.edit.code.set_value(text);
  view.edit.code.handlers.change({}, cx());
};
async function setup(overrides = {}) {
  const rt = await runtime({ files: { [FILE]: ORIGINAL }, ...overrides });
  const { default: Changes } = await rt.import("better-changes/main.js");
  const view = new Changes();
  Object.assign(view, {
    mode: "diff", root: "/one", on: null, path: "main.js", scope: "unstaged",
    context: '{"cwd":"/one","on":null}', diffSpace: "s1", diffToken: 0,
    files: [{ path: "main.js", unstaged: true }], rows: [], pairedRows: [],
    diffLayout: "split", settings: { limits: { diff_lines: 1500 } },
    refresh() { rt.state.refreshed = (rt.state.refreshed ?? 0) + 1; },
    loadDiff() {},
  });
  return { rt, view };
}
async function open(view) {
  const context = cx();
  view.openEditor(context);
  await Promise.all(context.tasks);
  return context;
}

test("Changes Edit mode uses a writable native editor and the shared wrap preference", async () => {
  const { rt, view } = await setup({ shared: { [WRAP]: true } });
  assert.ok(find(view, "changes-edit"));
  await open(view);
  const code = view.edit.code;
  assert.equal(code.options.readonly, false);
  assert.equal(code.options.value, ORIGINAL);
  assert.equal(code.options.soft_wrap, true);
  find(view, "fow-wrap").handlers.on_click[0]({}, cx());
  assert.equal(rt.state.shared[WRAP], false);
  assert.equal(code.wrapChanges.at(-1), false);
  assert.equal(view.edit.code, code);
  assert.equal(rt.state.writes.length, 0);
  view.close();
});

test("Save writes complete working-file contents atomically without staging", async () => {
  const { rt, view } = await setup();
  await open(view);
  const changed = "// " + "x".repeat(410000) + "\r\n";
  type(view, changed);
  assert.equal(rt.state.writes.length, 0);
  const context = cx();
  view.saveEdit(context);
  await Promise.all(context.tasks);
  assert.deepEqual(rt.state.writes, [{ path: FILE, text: changed, expected: ORIGINAL }]);
  assert.equal(rt.state.files[FILE], changed);
  assert.equal(view.edit.base, changed);
  assert.equal(Object.keys(drafts(rt)).length, 0);
  assert.equal(rt.state.commands.length, 0);
  assert.equal(rt.state.refreshed, 1);
  view.close();
});

test("a stale Save keeps the draft instead of overwriting an external change", async () => {
  const { rt, view } = await setup();
  await open(view);
  type(view, "my unsaved changes\n");
  rt.state.files[FILE] = "changed by another editor\n";
  const context = cx();
  view.saveEdit(context);
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], "changed by another editor\n");
  assert.equal(view.edit.text, "my unsaved changes\n");
  assert.match(view.edit.error, /changed/i);
  assert.equal(drafts(rt)[FILE].text, "my unsaved changes\n");
  view.close();
  const reopened = await setup({ files: rt.state.files, shared: rt.state.shared });
  await open(reopened.view);
  assert.equal(reopened.view.edit.code.value(), "my unsaved changes\n");
  assert.equal(reopened.view.edit.base, ORIGINAL);
  reopened.view.discardEdit(cx());
  assert.equal(Object.keys(drafts(reopened.rt)).length, 0);
  assert.equal(reopened.rt.state.files[FILE], "changed by another editor\n");
});

test("edits made during Save remain dirty and save against the newly written snapshot", async () => {
  let finish;
  const { rt, view } = await setup({ beforeWrite: () => new Promise(resolve => { finish = resolve; }) });
  await open(view);
  type(view, "first edit");
  const context = cx();
  view.saveEdit(context);
  await Promise.resolve();
  type(view, "newer edit");
  finish();
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], "first edit");
  assert.equal(view.edit.base, "first edit");
  assert.equal(view.edit.text, "newer edit");
  assert.equal(drafts(rt)[FILE].text, "newer edit");
  rt.state.beforeWrite = null;
  view.saveEdit(context);
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], "newer edit");
  assert.equal(rt.state.writes.at(-1).expected, "first edit");
  assert.equal(Object.keys(drafts(rt)).length, 0);
  view.close();
});

test("navigation preserves drafts and releases the previous editor", async () => {
  const { rt, view } = await setup({ files: { [FILE]: ORIGINAL, "/one/second.txt": "second file" } });
  await open(view);
  type(view, "draft for first file");
  const first = view.edit.code;
  rt.state.shared["better-changes.diff-tabs"] = { s1: {
    selection: { context: view.context, path: "second.txt", scope: "unstaged" },
  } };
  const context = cx();
  view.syncSelection(context);
  await Promise.all(context.tasks);
  assert.equal(first.released, true);
  assert.equal(view.edit.code.value(), "second file");
  assert.equal(drafts(rt)[FILE].text, "draft for first file");
  view.closeEditor();
  view.path = "main.js";
  await open(view);
  assert.equal(view.edit.code.value(), "draft for first file");
  const code = view.edit.code;
  view.startNewContext("different repository");
  assert.equal(code.released, true);
  assert.equal(view.edit, null);
});

test("a Save completing after reopening cannot erase a newer draft", async () => {
  let finish;
  const { rt, view } = await setup({ beforeWrite: () => new Promise(resolve => { finish = resolve; }) });
  await open(view);
  type(view, "first edit");
  const context = cx();
  view.saveEdit(context);
  await Promise.resolve();
  view.closeEditor();
  await open(view);
  type(view, "newer draft");
  finish();
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], "first edit");
  assert.equal(drafts(rt)[FILE].text, "newer draft");
  rt.state.beforeWrite = null;
  const retry = cx();
  view.saveEdit(retry);
  await Promise.all(retry.tasks);
  assert.equal(rt.state.files[FILE], "newer draft");
  view.close();
});

for (const text of ["newer post-save edit", ORIGINAL]) {
  test(`closing during Save preserves a saveable draft ${text === ORIGINAL ? "reverted to the original text" : "with newer text"}`, async () => {
    let finish;
    const { rt, view } = await setup({ beforeWrite: () => new Promise(resolve => { finish = resolve; }) });
    await open(view);
    type(view, "first saved version");
    const context = cx();
    view.saveEdit(context);
    await Promise.resolve();
    type(view, text);
    view.closeEditor();
    finish();
    await Promise.all(context.tasks);
    await open(view);
    assert.equal(view.edit.code.value(), text);
    assert.equal(view.edit.base, "first saved version");
    rt.state.beforeWrite = null;
    view.saveEdit(context);
    await Promise.all(context.tasks);
    assert.equal(rt.state.files[FILE], text);
    view.close();
  });
}

test("closing a clean second editor cannot delete another editor's draft", async () => {
  const { rt, view } = await setup();
  const second = Object.assign(new view.constructor(), view);
  await open(view); await open(second);
  type(view, "important draft");
  view.close();
  second.close();
  await open(view);
  assert.equal(view.edit.code.value(), "important draft");
  assert.equal(rt.state.files[FILE], ORIGINAL);
  view.close();
});

test("different edits from two copies remain separately recoverable", async () => {
  const { view } = await setup();
  const second = Object.assign(new view.constructor(), view);
  await open(view); await open(second);
  type(view, "first independent draft");
  type(second, "second independent draft");
  view.close(); second.close();
  await open(view);
  assert.equal(view.edit.code.value(), "second independent draft");
  const context = cx(), other = find(view, "changes-other-draft");
  assert.ok(other, "A second preserved draft must be accessible");
  other.handlers.on_click[0]({}, context);
  await Promise.all(context.tasks);
  assert.equal(view.edit.code.value(), "first independent draft");
  view.close();
});

test("a pending Save follows its draft across file navigation", async () => {
  let finish;
  const { rt, view } = await setup({
    files: { [FILE]: ORIGINAL, "/one/second.txt": "second file" },
    beforeWrite: () => new Promise(resolve => { finish = resolve; }),
  });
  await open(view);
  type(view, "saved before switching files");
  const context = cx();
  view.saveEdit(context);
  await Promise.resolve();
  type(view, ORIGINAL);
  rt.state.shared["better-changes.diff-tabs"] = { s1: {
    selection: { context: view.context, path: "second.txt", scope: "unstaged" },
  } };
  const navigation = cx();
  view.syncSelection(navigation);
  await Promise.all(navigation.tasks);
  finish();
  await Promise.all(context.tasks);
  assert.equal(view.edit.code.value(), "second file");
  view.closeEditor();
  view.path = "main.js";
  await open(view);
  assert.equal(view.edit.code.value(), ORIGINAL);
  rt.state.beforeWrite = null;
  view.saveEdit(context);
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], ORIGINAL);
  view.close();
});

test("saving one copy does not rebase another copy's independent edits", async () => {
  const { rt, view } = await setup();
  const second = Object.assign(new view.constructor(), view);
  await open(view); await open(second);
  type(view, "first independent save");
  type(second, "second independent draft");
  const context = cx();
  view.saveEdit(context);
  await Promise.all(context.tasks);
  second.saveEdit(context);
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], "first independent save");
  assert.equal(second.edit.base, ORIGINAL);
  assert.match(second.edit.error, /changed/i);
  assert.equal(second.edit.code.value(), "second independent draft");
  view.close(); second.close();
});

test("a reload recovers when the file write finished before its draft callback", async () => {
  let finish;
  const { rt, view } = await setup({ beforeWrite: () => new Promise(resolve => { finish = resolve; }) });
  await open(view);
  type(view, "saved snapshot");
  const context = cx();
  view.saveEdit(context);
  await Promise.resolve();
  type(view, "draft after the pending snapshot");
  view.close();
  const pendingState = JSON.parse(JSON.stringify(rt.state.shared));
  finish();
  await Promise.all(context.tasks);
  const reopened = await setup({ files: rt.state.files, shared: pendingState });
  await open(reopened.view);
  assert.equal(reopened.view.edit.code.value(), "draft after the pending snapshot");
  assert.equal(reopened.view.edit.base, "saved snapshot");
  const save = cx();
  reopened.view.saveEdit(save);
  await Promise.all(save.tasks);
  assert.equal(reopened.rt.state.files[FILE], "draft after the pending snapshot");
  reopened.view.close();
});

test("malformed draft storage does not prevent editing the working file", async () => {
  const { view } = await setup({ shared: { [DRAFTS]: { [FILE]: "{invalid" } } });
  await open(view);
  assert.ok(view.edit.code, view.edit.error);
  assert.equal(view.edit.code.value(), ORIGINAL);
  assert.match(view.edit.error, /draft/i);
  view.close();
});

test("late file reads cannot replace the selected editor or escape a closed view", async () => {
  let finish;
  const { rt, view } = await setup({ files: { [FILE]: new Promise(resolve => { finish = resolve; }) } });
  const context = cx();
  view.openEditor(context);
  assert.equal(find(view, "fow-wrap"), undefined);
  view.closeEditor();
  finish(ORIGINAL);
  await Promise.all(context.tasks);
  assert.equal(rt.state.editors.length, 0);
  assert.equal(view.edit, null);
});

test("drafts survive reopening a tab with a different props-local storage namespace", async () => {
  const { rt, view } = await setup();
  await open(view);
  type(view, "draft survives tab closure");
  view.close();
  const next = await setup({ files: rt.state.files, shared: rt.state.shared, storage: new Map() });
  await open(next.view);
  assert.equal(next.view.edit.code.value(), "draft survives tab closure");
  next.view.close();
});

test("Changes editing refuses remote, missing and binary files", async () => {
  const { rt, view } = await setup();
  view.on = "server";
  assert.equal(find(view, "changes-edit"), undefined);
  await open(view);
  assert.equal(view.edit, undefined);
  assert.equal(rt.state.fileReads.length, 0);
  for (const text of [null, "\0binary"]) {
    const next = await setup({ files: { [FILE]: text } });
    await open(next.view);
    assert.ok(next.view.edit.error);
    assert.equal(next.view.edit.code, undefined);
    assert.equal(find(next.view, "fow-wrap"), undefined);
    assert.equal(find(next.view, "changes-save"), undefined);
    assert.equal(next.rt.state.writes.length, 0);
    next.view.close();
  }
});

test("a draft stays recoverable if its working file is deleted", async () => {
  const { rt, view } = await setup({
    files: { [FILE]: null },
    shared: { [DRAFTS]: { [FILE]: { base: ORIGINAL, text: "recover this draft" } } },
  });
  await open(view);
  assert.ok(view.edit.code, view.edit.error);
  assert.equal(view.edit.code.value(), "recover this draft");
  assert.match(view.edit.error, /missing|changed/i);
  const context = cx();
  view.saveEdit(context);
  await Promise.all(context.tasks);
  assert.equal(rt.state.files[FILE], null, "Save must not recreate a deleted working file");
  assert.equal(drafts(rt)[FILE].text, "recover this draft");
  view.discardEdit(cx());
  assert.equal(Object.keys(drafts(rt)).length, 0);
});

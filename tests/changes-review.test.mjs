import assert from "node:assert/strict";
import test from "node:test";
import { runtime, cx, nodes } from "./runtime.mjs";

const FILE = "/one/main.js", REVIEW = "/one/.herdr-review.json";
const PATCH = "@@ -1,2 +1,2 @@\n-const value = 1;\n+const value = 2;\n use(value);\n";
const text = root => nodes(root).flatMap(node => node.kids.filter(child => typeof child === "string")).join("\n");
const find = (view, id) => nodes(view.renderDiff()).find(node => node.id === id);
async function settle(context) {
  for (let i = 0; i < context.tasks.length; i++) await context.tasks[i];
}
async function click(view, id) {
  const root = view.renderDiff();
  const control = nodes(root).find(node => node.id === id);
  assert.ok(control, `Missing ${id}`);
  const context = cx();
  if (id.startsWith("review-line-")) {
    const list = nodes(root).find(node => node.handlers.on_item_click);
    const index = list.kids.findIndex(row => nodes(row).includes(control));
    const area = nodes(root).find(node => node.id === "diff-review-pointer");
    const x = id.includes("-old-") ? 10 : view.diffLayout === "split" ? 310 : 80;
    area.handlers.on_mouse_down[1]({ local_position: { x, y: 10 }, bounds: { width: 600, height: 400 } }, context);
    list.handlers.on_item_click[0](list.itemKeys[index], context);
  } else control.handlers.on_click[0]({}, context);
  await settle(context);
  return context;
}
async function setup(overrides = {}, viewOptions = {}) {
  const rt = await runtime({ files: { [FILE]: "const value = 2;\nuse(value);\n" }, ...overrides });
  const { default: Changes } = await rt.import("better-changes/main.js");
  const view = new Changes();
  Object.assign(view, {
    mode: "diff", root: "/one", on: null, path: "main.js", scope: "unstaged",
    context: '{"cwd":"/one","on":null}', diffSpace: "s1", diffToken: 0,
    files: [{ path: "main.js", unstaged: true, staged: true }], rows: [], pairedRows: [],
    diffLayout: "inline", settings: { limits: { diff_lines: 1500, line_length: 4000 } },
    isCurrent: () => true,
    git: async () => ({ code: 0, stdout: rt.state.patch ?? PATCH }),
    ...viewOptions,
  });
  view.initReview?.(cx());
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  return { rt, view };
}

test("a diff gutter note persists in the worktree without changing or staging source", async () => {
  const { rt, view } = await setup();
  await click(view, "review-line-new-1");
  assert.ok(find(view, "review-note-input"));
  view.review.input.set_value("Handle timeouts separately.");
  await click(view, "review-note-save");
  const saved = JSON.parse(rt.state.files[REVIEW]);
  assert.equal(saved.notes.length, 1);
  const note = saved.notes[0];
  assert.equal(note.path, "main.js");
  assert.equal(note.side, "new");
  assert.equal(note.line, 1);
  assert.equal(note.quote, "const value = 2;");
  assert.equal(note.text, "Handle timeouts separately.");
  assert.equal(note.resolved, false);
  assert.ok(note.snapshot);
  assert.equal(rt.state.files[FILE], "const value = 2;\nuse(value);\n");
  assert.ok(rt.state.writes.every(write => write.path === REVIEW));
  assert.equal(rt.state.commands.length, 0);
  const reopened = await setup({ files: rt.state.files });
  await click(reopened.view, "changes-review");
  assert.match(text(reopened.view.renderDiff()), /Handle timeouts separately/);
});

async function addNote(view, comment = "Handle timeouts separately.", side = "new") {
  await click(view, `review-line-${side}-1`);
  view.review.input.set_value(comment);
  await click(view, "review-note-save");
}

test("Copy review includes open feedback and warns about changed snapshots", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  rt.state.files[FILE] = "// moved\nconst value = 2;\nuse(value);\n";
  const context = await click(view, "review-copy");
  const prompt = context.clipboard.at(-1);
  assert.match(prompt, /\.herdr-review\.json/);
  assert.match(prompt, /main\.js:1/);
  assert.match(prompt, /const value = 2;/);
  assert.match(prompt, /Handle timeouts separately/);
  assert.match(prompt, /Needs recheck/);
  assert.match(prompt, /human/i);
});

test("human resolution persists and resolved feedback is omitted from the handoff", async () => {
  const { rt, view } = await setup();
  await addNote(view, "Already fixed.");
  const id = JSON.parse(rt.state.files[REVIEW]).notes[0].id;
  await addNote(view, "Still needs a test.", "old");
  await click(view, `review-resolve-${id}`);
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].resolved, true);
  const reopened = await setup({ files: rt.state.files });
  await click(reopened.view, "changes-review");
  assert.match(text(reopened.view.renderDiff()), /Resolved/);
  const context = await click(reopened.view, "review-copy");
  assert.doesNotMatch(context.clipboard.at(-1), /Already fixed/);
  assert.match(context.clipboard.at(-1), /Still needs a test/);
  await click(reopened.view, `review-resolve-${id}`);
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].resolved, false);
});

test("concurrent saves preserve the other review and keep the rejected note available for retry", async () => {
  const first = await setup();
  const second = await setup({ files: first.rt.state.files });
  let finish, started;
  const writing = new Promise(resolve => { started = resolve; });
  first.rt.state.beforeWrite = () => new Promise(resolve => { finish = resolve; started(); });
  await click(first.view, "review-line-new-1");
  first.view.review.input.set_value("First reviewer.");
  const pending = cx();
  first.view.saveReview(pending);
  await writing;
  await addNote(second.view, "Second reviewer.", "old");
  finish();
  await settle(pending);
  assert.equal(JSON.parse(first.rt.state.files[REVIEW]).notes.length, 1);
  assert.match(text(first.view.renderDiff()), /Not saved:.*changed/i);
  assert.equal(first.view.review.input.value(), "First reviewer.");
  first.rt.state.beforeWrite = null;
  await click(first.view, "review-note-save");
  assert.deepEqual(JSON.parse(first.rt.state.files[REVIEW]).notes.map(note => note.text),
    ["Second reviewer.", "First reviewer."]);
});

test("split and commit diffs attach notes to the correct old-side location", async () => {
  const { rt, view } = await setup({}, {
    diffLayout: "split", scope: "commit", commitRef: { hash: "abc123", short: "abc123" },
    commitFile: { path: "main.js" },
  });
  await addNote(view, "Why was this removed?", "old");
  const [note] = JSON.parse(rt.state.files[REVIEW]).notes;
  assert.equal(note.side, "old");
  assert.equal(note.quote, "const value = 1;");
  assert.equal(JSON.parse(note.source).commit, "abc123");
});

test("file changes remove gutter markers without silently moving review notes", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  assert.match(text(find(view, "review-line-new-1")), /1\*/);
  rt.state.files[FILE] = "\nconst value = 2;\nuse(value);\n";
  rt.state.patch = "@@ -1,2 +1,3 @@\n-const value = 1;\n+\n+const value = 2;\n use(value);\n";
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.match(text(view.renderDiff()), /Needs recheck/);
  assert.doesNotMatch(text(find(view, "review-line-new-2")), /\*/);
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].line, 1);
});

test("changing diff context preserves markers but changing the index invalidates them", async () => {
  const { rt, view } = await setup({}, { scope: "staged" });
  await addNote(view);
  rt.state.patch = PATCH.replace("-1,2 +1,2", "-1,3 +1,3") + " footer();\n";
  let context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.match(text(find(view, "review-line-new-1")), /1\*/);
  rt.state.patch = PATCH.replace("value = 2", "value = 3");
  context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.match(text(view.renderDiff()), /Needs recheck/);
});

test("invalid review files are never overwritten or copied", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  const bad = JSON.parse(rt.state.files[REVIEW]);
  bad.notes[0].path = "../outside.js";
  rt.state.files[REVIEW] = JSON.stringify(bad);
  rt.state.writes.length = 0;
  await click(view, "review-line-old-1");
  view.review.input.set_value("Keep my new feedback.");
  await click(view, "review-note-save");
  assert.equal(rt.state.writes.length, 0);
  assert.equal(rt.state.files[REVIEW], JSON.stringify(bad));
  assert.equal(view.review.input.value(), "Keep my new feedback.");
  const context = await click(view, "review-copy");
  assert.equal(context.clipboard.length, 0);
  assert.ok(!rt.state.fileReads.some(read => read.path.includes("../")));
  assert.match(text(view.renderDiff()), /Invalid/);
});

test("review storage is per worktree and unavailable for remote diffs", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  rt.state.files["/two/main.js"] = rt.state.files[FILE];
  view.root = "/two";
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.equal(view.review.notes.length, 0);
  await addNote(view, "Only the second worktree.");
  assert.equal(JSON.parse(rt.state.files["/two/.herdr-review.json"]).notes[0].text, "Only the second worktree.");
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].text, "Handle timeouts separately.");
  const remote = await setup({}, { on: "remote" });
  assert.equal(find(remote.view, "changes-review"), undefined);
  assert.equal(find(remote.view, "review-line-new-1"), undefined);
  assert.equal(remote.rt.state.writes.length, 0);
  assert.ok(!remote.rt.state.fileReads.some(read => read.path.endsWith(".herdr-review.json")));
});

test("a pending save stays in its original worktree and cannot expose its notes in the next one", async () => {
  const { rt, view } = await setup();
  await addNote(view, "Only in the original worktree.");
  await click(view, "review-line-old-1");
  view.review.input.set_value("Pending original feedback.");
  let finish, started;
  const writing = new Promise(resolve => { started = resolve; });
  rt.state.beforeWrite = () => new Promise(resolve => { finish = resolve; started(); });
  const pending = cx();
  view.saveReview(pending);
  await writing;
  rt.state.files["/two/main.js"] = rt.state.files[FILE];
  view.root = "/two";
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.doesNotMatch(text(view.renderDiff()), /Only in the original worktree/);
  finish();
  await settle(pending);
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes.length, 2);
  assert.equal(rt.state.files["/two/.herdr-review.json"], undefined);
  assert.equal(view.review.notes.length, 0);
});

test("notes remain accessible and become stale when a file has no diff left", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  rt.state.files[FILE] = "const value = 1;\nuse(value);\n";
  view.files = [];
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  assert.match(text(view.renderDiff()), /Needs recheck/);
  assert.equal(find(view, "review-line-new-1"), undefined);
  const id = JSON.parse(rt.state.files[REVIEW]).notes[0].id;
  await click(view, `review-resolve-${id}`);
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].resolved, true);
});

test("native item clicks can arrive before wrapper mouse events, including at nondefault zoom", async () => {
  for (const [layout, zoom, x] of [["inline", 1, 80], ["inline", 2, 134], ["split", 2, 320]]) {
    const { view } = await setup({ settings: { font_size: 14, zoom } }, { diffLayout: layout });
    const root = view.renderDiff();
    const list = nodes(root).find(node => node.handlers.on_item_click);
    const area = nodes(root).find(node => node.id === "diff-review-pointer");
    const index = list.kids.findIndex(row => nodes(row).some(node => node.id === "review-line-new-1"));
    const context = cx();
    list.handlers.on_item_click[0](list.itemKeys[index], context);
    area.handlers.on_mouse_down[1]({ local_position: { x, y: 10 }, bounds: { width: 600, height: 400 } }, context);
    await settle(context);
    assert.equal(view.review.draft?.side, "new", `${layout} at zoom ${zoom}`);
    assert.equal(view.review.draft?.line, 1);
  }
});

test("deleted-file feedback survives but cannot claim the working file is unchanged", async () => {
  const { rt, view } = await setup({
    files: {}, patch: "@@ -1 +0,0 @@\n-const value = 1;\n",
  });
  await addNote(view, "Keep this behavior in the replacement.", "old");
  assert.equal(JSON.parse(rt.state.files[REVIEW]).notes[0].quote, "const value = 1;");
  assert.match(text(view.renderDiff()), /Needs recheck/);
});

test("an unsupported filename cannot poison existing review storage", async () => {
  const { rt, view } = await setup();
  await addNote(view);
  const original = rt.state.files[REVIEW];
  view.path = "odd\\name.js";
  view.files = [{ path: view.path, unstaged: true }];
  const context = cx();
  view.loadDiff(context);
  await settle(context);
  await addNote(view, "Keep this feedback available.");
  assert.equal(rt.state.files[REVIEW], original);
  assert.equal(view.review.input.value(), "Keep this feedback available.");
  assert.match(text(view.renderDiff()), /Not saved/);
});

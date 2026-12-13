import assert from "node:assert/strict";
import test from "node:test";
import { runtime, cx, nodes } from "./runtime.mjs";

const agent = { address: "t9", pane: "p9", status: "idle", focused: false, program: null };
const sub = { t: { address: "t8", state: "live", status: "idle" }, lines: [] };

function rightClick(row, rt, terminal) {
  assert.ok(row.handlers.on_mouse_down, "Row has no right-click handler");
  assert.equal(row.handlers.on_mouse_down[0], "right");
  row.handlers.on_mouse_down[1]({}, cx());
  assert.equal(rt.state.overlays.at(-1).mod, "my-new-menu");
  assert.equal(rt.state.overlays.at(-1).props.target.terminal, terminal);
  assert.equal(rt.state.overlays.at(-1).props.view, "context-menu");
}

test("inline agent and child rows open the clicked terminal's context menu", async () => {
  const rt = await runtime();
  const { SpaceAgents } = await rt.import("better-sidebar/views/space-agents.js");
  const view = new SpaceAgents();
  view.label = () => "Agent";
  view.view = { status: new Map() };
  view.now = 0;
  rightClick(view.agentRow(agent, [], {}, 8), rt, "t9");
  rightClick(view.subRow(sub, {}, 8), rt, "t8");
});

test("separate agent, rail and child rows support the same right-click menu", async () => {
  const rt = await runtime();
  const { Agents } = await rt.import("better-sidebar/views/agents.js");
  const view = new Agents();
  view.changed = {};
  view.pins = [];
  view.listed = new Map();
  const info = { now: 0, byPriority: false, details: new Map(), label: () => "Agent", sort: { id: "priority" } };
  rightClick(view.agentRow(agent, [], info, {}), rt, "t9");
  rightClick(view.railRow(agent, 0, {}), rt, "t9");
  rightClick(view.subRow({}, sub, null, false), rt, "t8");
});

test("space menus route to the child-capable context menu", async () => {
  const rt = await runtime();
  const { Spaces } = await rt.import("better-sidebar/views/spaces.js");
  new Spaces().menu({ id: "s1" });
  assert.equal(rt.state.overlays[0].mod, "my-new-menu");
  assert.equal(rt.state.overlays[0].props.view, "context-menu");
  assert.equal(rt.state.overlays[0].props.target.id, "s1");
});

const GROUPS = "better-sidebar.groups";
const plain = value => JSON.parse(JSON.stringify(value));
const folders = () => ({
  groups: [
    { id: "a", name: "Work", home: null },
    { id: "other", name: "Personal", home: null },
    { id: "b", name: "Backend", parent: "a", home: null },
    { id: "c", name: "API", parent: "b", home: null },
    { id: "d", name: "Tasks", parent: "c", home: null },
    { id: "same", name: "API", parent: "other", home: null },
  ],
  projects: { "space:s1": "c", "space:s2": "d" },
  folds: { "|a": true, "|b": true, "|c": true, "|d": true },
});
const click = (root, id) => {
  const node = nodes(root).find(n => n.id === id);
  assert.ok(node, `Missing ${id}`);
  node.handlers.on_click[0]({}, cx());
};
const text = root => nodes(root).flatMap(n => n.kids ?? []).filter(v => typeof v === "string");

test("folder traversal preserves legacy roots and visits arbitrary-depth children before siblings", async () => {
  const rt = await runtime();
  const { folderTree, folderAncestors } = await rt.import("better-sidebar/views/groups.js");
  assert.equal(typeof folderTree, "function", "Nested folder traversal is missing");
  assert.deepEqual(plain(folderTree(folders()).map(({ group, depth, path }) => [group.id, depth, path])), [
    ["a", 0, "Work"], ["b", 1, "Work / Backend"], ["c", 2, "Work / Backend / API"],
    ["d", 3, "Work / Backend / API / Tasks"], ["other", 0, "Personal"], ["same", 1, "Personal / API"],
  ]);
  assert.deepEqual(plain(folderAncestors(folders(), "d")), ["d", "c", "b", "a"]);
});

test("folder traversal keeps orphaned and cyclic saved folders reachable exactly once", async () => {
  const rt = await runtime();
  const { folderTree, folderAncestors } = await rt.import("better-sidebar/views/groups.js");
  assert.equal(typeof folderTree, "function", "Cycle-safe folder traversal is missing");
  const state = { groups: [
    { id: "orphan", name: "Orphan", parent: "missing" },
    { id: "x", name: "X", parent: "y" }, { id: "y", name: "Y", parent: "x" },
  ] };
  assert.deepEqual(plain(folderTree(state).map(x => x.group.id)), ["orphan", "x", "y"]);
  assert.deepEqual(plain(folderAncestors(state, "x")), ["x", "y"]);
});

test("folder moves reject cycles and unknown destinations without changing saved assignments", async () => {
  const rt = await runtime({ shared: { [GROUPS]: folders() } });
  const { moveGroup, readGroups } = await rt.import("better-sidebar/views/groups.js");
  assert.equal(typeof moveGroup, "function", "Folder reparenting is missing");
  for (const [id, parent] of [["a", "a"], ["a", "d"], ["b", "missing"], ["missing", "a"]]) {
    assert.equal(moveGroup(id, parent), false);
    assert.deepEqual(plain(readGroups()), folders());
  }
  assert.equal(moveGroup("b", "other"), true);
  assert.equal(readGroups().groups.find(g => g.id === "b").parent, "other");
  assert.equal(moveGroup("b", null), true);
  assert.equal(readGroups().groups.find(g => g.id === "b").parent ?? null, null);
});

test("deleting a nested folder promotes its projects and children without losing descendants", async () => {
  const rt = await runtime({ shared: { [GROUPS]: folders() } });
  const { deleteGroup, readGroups } = await rt.import("better-sidebar/views/groups.js");
  deleteGroup("c");
  let state = readGroups();
  assert.equal(state.projects["space:s1"], "b");
  assert.equal(state.groups.find(g => g.id === "d").parent, "b");
  assert.equal(state.projects["space:s2"], "d");
  assert.equal(state.folds["|d"], true);
  assert.equal("|c" in state.folds, false);
  deleteGroup("a");
  state = readGroups();
  assert.equal(state.groups.find(g => g.id === "b").parent ?? null, null);
  deleteGroup("b");
  assert.equal(readGroups().projects["space:s1"], undefined);
  assert.equal(readGroups().groups.find(g => g.id === "d").parent ?? null, null);
});

test("folder menus create subfolders, move folders, and file projects using full destination paths", async () => {
  const rt = await runtime({ shared: { [GROUPS]: folders() }, props: { group: "b", mode: "menu", projects: [], machine: null } });
  const { Groups, readGroups } = await rt.import("better-sidebar/views/groups.js");
  const view = new Groups();
  click(view.render(), "group-new-child");
  assert.equal(rt.state.overlays.at(-1).props.parent, "b");
  rt.state.props = { ...rt.state.overlays.at(-1).props };
  view.input = { value: () => "Services" };
  view.saveName();
  assert.equal(readGroups().groups.at(-1).parent, "b");
  assert.equal(readGroups().folds["|a"], false);
  assert.equal(readGroups().folds["|b"], false);
  rt.state.props = { group: "b", mode: "menu", projects: [], machine: null };
  click(view.render(), "group-move");
  rt.state.props = { ...rt.state.overlays.at(-1).props };
  let rendered = view.render();
  assert.ok(!nodes(rendered).some(n => n.id === "folder-move-c"));
  click(rendered, "folder-move-other");
  assert.equal(readGroups().groups.find(g => g.id === "b").parent, "other");
  rt.state.props = { mode: "move", key: "space:s3", name: "Project", machine: null };
  rendered = view.render();
  assert.ok(text(rendered).includes("Personal / Backend / API"));
  assert.ok(text(rendered).includes("Personal / API"));
  click(rendered, "move-c");
  assert.equal(readGroups().projects["space:s3"], "c");
});

test("folding other folders preserves every ancestor of the selected folder", async () => {
  const rt = await runtime({ shared: { [GROUPS]: folders() } });
  const { foldOthers, readGroups } = await rt.import("better-sidebar/views/groups.js");
  foldOthers("c", null, ["a", "b", "c", "d", "other", "same"]);
  assert.deepEqual(plain(readGroups().folds), {
    "|a": false, "|b": false, "|c": false, "|d": true, "|other": true, "|same": true,
  });
});

async function sidebar(state = folders(), spaces) {
  const opened = spaces ?? [
    { id: "s1", name: "API", folder: "/api", machine: null, tabs: [] },
    { id: "s2", name: "Tasks", folder: "/tasks", machine: null, tabs: [] },
    { id: "s3", name: "Personal", folder: "/personal", machine: null, tabs: [] },
    { id: "s4", name: "Work", folder: "/work", machine: null, tabs: [] },
  ];
  const rt = await runtime({ spaces: opened, panes: [], shared: { [GROUPS]: state } });
  const { Spaces } = await rt.import("better-sidebar/views/spaces.js");
  const { SpaceAgents } = await rt.import("better-sidebar/views/space-agents.js");
  const view = new Spaces();
  Object.assign(view, {
    git: {}, prObserver: { entries: new Map() }, agents: new SpaceAgents(),
    shown: new Set(opened.map(s => s.id)), born: {}, folded: new Set(),
    reposFolded: new Set(), agentsFolded: new Set(), worktreeIds: {}, worktreeCount: {},
    repoIcons: {}, owners: [], sizes: {}, pressed: null, over: null,
    machines: [], rowBounds: {}, offset: 0, contentH: 1000, viewH: 50,
  });
  view.agents.view = { bySpace: new Map(), all: [], status: new Map() };
  view.agents.label = a => a.address;
  view.agents.now = 0;
  view.ordered();
  return { rt, view };
}

function leftEdge(root, id, offset = 0) {
  if (!root || typeof root !== "object") return;
  const at = offset + (root.attrs?.ml ?? root.attrs?.mx ?? 0);
  if (root.id === id) return at;
  const content = at + (root.attrs?.pl ?? root.attrs?.px ?? 0);
  for (const child of root.kids ?? []) {
    const found = leftEdge(child, id, content);
    if (found !== undefined) return found;
  }
}

test("project icons are indented beyond their folder icons at every nesting level", async () => {
  const { view } = await sidebar({
    groups: [{ id: "a", name: "Work" }, { id: "b", name: "Project", parent: "a" }],
    projects: { "space:s1": "a", "space:s2": "b" }, folds: {},
  });
  const root = { kids: view.grouped({}, false) };
  for (const [folder, space] of [["a", "s1"], ["b", "s2"]]) {
    // Folder icons follow a 6px inset, 12px chevron and 7px gap; avatars follow 8px padding.
    const folderIcon = leftEdge(root, `group-${folder}@local`) + 25;
    const projectIcon = leftEdge(root, `space-${space}`) + 8;
    assert.ok(projectIcon > folderIcon, `Project ${space} must sit inside folder ${folder}`);
  }
  assert.equal(leftEdge(root, "space-s3"), 0, "Unfiled spaces keep their original position");
});

test("worktree and agent row highlights are indented beneath their parents", async () => {
  const repo = JSON.stringify([null, "/repo/.git"]);
  const { view } = await sidebar({
    groups: [{ id: "a", name: "Work" }], projects: { [repo]: "a" }, folds: {},
  }, [
    { id: "s1", name: "Project", folder: "/repo", machine: null, tabs: [] },
    { id: "s2", name: "Branch", folder: "/branch", machine: null, tabs: [] },
  ]);
  view.git = {
    [JSON.stringify([null, "/repo"])]: { repo, linked: false },
    [JSON.stringify([null, "/branch"])]: { repo, linked: true },
  };
  view.agents.view = {
    bySpace: new Map([
      ["s1", [{ ...agent, address: "t-main" }]],
      ["s2", [{ ...agent, address: "t-branch" }]],
    ]),
    all: [{ address: "t-child", parent: "t-branch", state: "live" }],
    status: new Map(),
  };
  const root = { kids: view.grouped({}, false) };
  assert.ok(leftEdge(root, "space-s2") > leftEdge(root, "space-s1"), "A worktree must sit inside its project");
  assert.ok(leftEdge(root, "sa-t-main") > leftEdge(root, "space-s1"), "An agent must sit inside its project");
  assert.ok(leftEdge(root, "sa-t-branch") > leftEdge(root, "space-s2"), "A worktree agent must sit inside its worktree");
  assert.ok(leftEdge(root, "sa-sub-t-child") > leftEdge(root, "sa-t-branch"), "A child agent must sit inside its parent");
});

test("nested folder rendering preserves ancestry, indentation and depth-first navigation", async () => {
  const state = folders();
  state.folds = {};
  state.projects["space:s3"] = "other";
  state.projects["space:s4"] = "a";
  const { view } = await sidebar(state);
  const root = { kids: view.grouped({}, false) };
  const work = nodes(root).find(n => n.id === "group-block-a@local");
  const backend = nodes(work).find(n => n.id === "group-block-b@local");
  assert.ok(backend, "Subfolder must render inside its parent");
  assert.ok(nodes(backend).some(n => n.id === "group-block-c@local"));
  const depth = (node, id, indent = 0) => {
    const here = indent + (node.attrs?.pl ?? 0);
    if (node.id === id) return here;
    for (const child of node.kids ?? []) {
      if (child && typeof child === "object") {
        const found = depth(child, id, here);
        if (found !== undefined) return found;
      }
    }
  };
  assert.ok(depth(root, "group-d@local") > depth(root, "group-c@local"));
  assert.deepEqual(nodes(root).filter(n => typeof n.id === "string" && n.id.startsWith("space-wrap-")).map(n => n.id), [
    "space-wrap-s4", "space-wrap-s1", "space-wrap-s2", "space-wrap-s3",
  ]);
  assert.deepEqual(plain(view.navOrder()), ["s4", "s1", "s2", "s3"]);
});

test("a collapsed parent hides all descendants and summarizes their spaces and agents", async () => {
  const state = folders();
  state.folds = { "|a": true };
  const { view } = await sidebar(state);
  view.agents.view.bySpace = new Map([
    ["s1", [{ address: "t1", status: "blocked" }]],
    ["s2", [{ address: "t2", status: "working" }]],
  ]);
  const root = { kids: view.grouped({}, false) };
  assert.ok(!nodes(root).some(n => n.id === "group-b@local"), "Collapsed parent leaked its child");
  const header = nodes(root).find(n => n.id === "group-a@local");
  assert.ok(text(header).includes("2"));
  assert.ok(text(header).includes("1 needs you"));
  assert.ok(text(header).includes("1 working"));
  assert.ok(view.owners.find(o => o.ids.includes("s1"))?.ids.includes("s2"));
  assert.deepEqual(plain(view.navOrder()).slice(0, 2), ["s1", "s2"]);
});

test("ancestor folders follow descendant machines while empty subfolders stay on their home machine", async () => {
  const state = folders();
  state.groups.push({ id: "remote-empty", name: "Empty", parent: "d", home: "server" });
  state.projects = { "space:s1": "d", "space:s2": "d" };
  const { view } = await sidebar(state, [
    { id: "s1", name: "Local", folder: "/local", machine: null, tabs: [] },
    { id: "s2", name: "Remote", folder: "/remote", machine: "server", tabs: [] },
  ]);
  assert.deepEqual(plain(view.shownGroups(null).map(g => g.id)), ["a", "b", "c", "d", "other", "same"]);
  assert.deepEqual(plain(view.shownGroups("server").map(g => g.id)), ["a", "b", "c", "d", "remote-empty"]);
  assert.deepEqual(plain(view.groupMachines("a")).sort(), [null, "server"].sort());
  const root = { kids: view.grouped({}, false) };
  assert.ok(!nodes(root).some(n => n.id === "group-b@local"));
  // The local parent starts folded; the same remote parent starts open.
  assert.ok(nodes(root).some(n => n.id === "group-b@server"));
});

test("empty remote subfolders remain accessible when their machine has no open spaces", async () => {
  const state = {
    groups: [{ id: "a", name: "Work", home: null }, { id: "b", name: "Backend", parent: "a", home: "server" }],
    projects: {}, folds: {},
  };
  const { view } = await sidebar(state, []);
  view.machines = [{ name: "server", state: "disconnected" }];
  const root = { kids: view.grouped({}, false) };
  assert.ok(nodes(root).some(n => n.id === "group-b@server"), "Empty subfolder vanished with its last space");
});

test("revealing a nested worktree unfolds every ancestor and its repository", async () => {
  const state = folders();
  const repo = JSON.stringify([null, "/repo/.git"]);
  state.projects = { [repo]: "d" };
  const { view, rt } = await sidebar(state, [
    { id: "s1", name: "main", folder: "/repo", machine: null, tabs: [] },
    { id: "s2", name: "feature", folder: "/feature", machine: null, tabs: [] },
  ]);
  view.git = {
    [JSON.stringify([null, "/repo"])]: { repo, linked: false },
    [JSON.stringify([null, "/feature"])]: { repo, linked: true },
  };
  view.ordered();
  view.reposFolded.add(repo);
  view.folded.add(null);
  view.reveal("s2", cx());
  assert.deepEqual(plain(rt.state.shared[GROUPS].folds), { "|a": false, "|b": false, "|c": false, "|d": false });
  assert.equal(view.reposFolded.has(repo), false);
  assert.equal(view.folded.has(null), false);
});

test("scrolling to a deeply nested active space targets its row, not its outer folder", async () => {
  const state = folders();
  state.folds = {};
  state.projects = { "space:s1": "d" };
  const { view } = await sidebar(state, [
    { id: "s1", name: "Active", active: true, folder: "/active", machine: null, tabs: [] },
  ]);
  const root = { kids: view.grouped({}, false) };
  function measure(node) {
    if (!node || typeof node !== "object") return 0;
    const children = (node.kids ?? []).reduce((n, child) => n + measure(child), 0);
    const height = node.attrs?.h ?? children + (node.attrs?.pt ?? 0) + (node.attrs?.pb ?? 0);
    node.handlers?.on_size_change?.[0]({ height });
    return height + (node.attrs?.mt ?? 0);
  }
  measure(root);
  view.scrollToActive();
  assert.equal(view.offset, 124);
});

test("project drops into nested folders carry worktrees and refuse cross-machine drops", async () => {
  const state = folders();
  state.folds = {};
  const repo = JSON.stringify([null, "/repo/.git"]);
  const { view, rt } = await sidebar(state, [
    { id: "s1", name: "main", folder: "/repo", machine: null, tabs: [] },
    { id: "s2", name: "feature", folder: "/feature", machine: null, tabs: [] },
  ]);
  view.git = {
    [JSON.stringify([null, "/repo"])]: { repo, linked: false },
    [JSON.stringify([null, "/feature"])]: { repo, linked: true },
  };
  view.ordered();
  view.pressed = 1;
  const root = { kids: view.grouped({}, false) };
  const header = nodes(root).find(n => n.id === "group-d@local");
  header.handlers.on_mouse_move[0]({}, cx());
  header.handlers.on_mouse_up[1]({}, cx());
  assert.equal(rt.state.shared[GROUPS].projects[repo], "d");
  assert.deepEqual(plain(view.navOrder()).slice(0, 2), ["s1", "s2"]);
  view.pressed = 0;
  view.dragOver({ group: "other", m: "server" }, "server", cx());
  view.dropOn({ group: "other", m: "server" }, cx());
  assert.equal(rt.state.shared[GROUPS].projects[repo], "d");
});

test("rendering many legacy root folders avoids superquadratic folder scans", async t => {
  const count = 200;
  let reads = 0;
  const state = { groups: [], projects: {}, folds: {} };
  const opened = [];
  for (let i = 0; i < count; i++) {
    state.groups.push({ get id() { reads++; return `g${i}`; }, name: `Folder ${i}`, home: null });
    state.projects[`space:s${i}`] = `g${i}`;
    opened.push({ id: `s${i}`, name: `Space ${i}`, folder: `/space-${i}`, machine: null, tabs: [] });
  }
  const { view } = await sidebar(state, opened);
  reads = 0;
  const start = performance.now();
  const root = { kids: view.grouped({}, false) };
  const order = view.navOrder();
  t.diagnostic(`200-folder render and navigation: ${(performance.now() - start).toFixed(1)} ms, ${reads} folder ID reads`);
  assert.equal(nodes(root).filter(n => typeof n.id === "string" && n.id.startsWith("space-wrap-")).length, count);
  assert.equal(order.length, count);
  assert.ok(reads < count * count * 20, `Repeated ancestry scans read folder IDs ${reads} times`);
});

test("folder machine membership refreshes after reparenting and closing spaces", async () => {
  const state = folders();
  state.projects = { "space:s1": "d" };
  const { view, rt } = await sidebar(state, [
    { id: "s1", name: "Remote", folder: "/remote", machine: "server", tabs: [] },
  ]);
  const { moveGroup } = await rt.import("better-sidebar/views/groups.js");
  assert.deepEqual(plain(view.groupMachines("a")), ["server"]);
  moveGroup("c", "other");
  assert.deepEqual(plain(view.groupMachines("a")), []);
  assert.deepEqual(plain(view.groupMachines("other")), ["server"]);
  rt.state.spaces = [];
  view.ordered();
  assert.deepEqual(plain(view.groupMachines("other")), []);
});

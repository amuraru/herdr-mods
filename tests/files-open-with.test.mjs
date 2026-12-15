import assert from "node:assert/strict";
import test from "node:test";
import { runtime, cx, nodes } from "./runtime.mjs";

const ok = { code: 0, stdout: "", stderr: "" };
const find = (rendered, id) => nodes(rendered).find(node => node.id === id);

async function files({ cwd, gitRoot, machine = null }) {
  const launches = [];
  const rt = await runtime({
    spaces: [{ id: "s1", active: true, machine, folder: cwd }],
    focused: { space: "s1", cwd },
    window: { platform: "macos" },
    reply: { ...ok, stdout: JSON.stringify({ machines: [{ name: "dev", target: "devbox" }] }) },
    exec: (program, args, options) => {
      if (program === "git" && args[0] === "rev-parse") {
        assert.equal(options.cwd, cwd);
        assert.equal(options.on, machine);
        return gitRoot ? { ...ok, stdout: `${gitRoot}\n` } : { ...ok, code: 128 };
      }
      if (program === "sh" && args[2] === "files") return { ...ok, stdout: "f\0main.js\0" };
      if (program === "sh" && args[2] === "find-apps") return { ...ok, stdout: "Visual Studio Code\n" };
      if (program === "code" || program === "open") launches.push([program, ...args]);
      return ok;
    },
  });
  const { default: Panel } = await rt.import("files-open-with/panel.js");
  const panel = new Panel(), context = cx();
  panel.init({}, context);
  await Promise.all(context.tasks);
  return { rt, panel, launches };
}

for (const [label, gitRoot, machine, uri] of [
  ["opens the whole worktree when browsing a subfolder", "/Project worktree", null, "file:///Project%20worktree"],
  ["opens the displayed folder when outside Git", null, null, "file:///Project%20worktree/src"],
  ["opens the remote worktree on the Files panel's machine", "/Project worktree", "dev", "vscode-remote://ssh-remote+devbox/Project%20worktree"],
]) {
  test(label, async () => {
    const { rt, panel, launches } = await files({ cwd: "/Project worktree/src", gitRoot, machine });
    const button = find(panel.render(cx()), "files-open-project");
    button.handlers.on_click[0]({}, cx());
    const overlay = rt.state.overlays.at(-1);
    rt.state.props = { ...overlay.props, overlay: "project" };
    // Opening the overlay must not retarget the launch if focus moved to another terminal.
    rt.state.focused = { cwd: "/other" };
    rt.state.spaces = [{ active: true, machine: "other" }];
    const { default: Launcher } = await rt.import(`${overlay.mod}/main.js`);
    const launcher = new Launcher(), context = cx();
    launcher.init({}, context);
    await Promise.all(context.tasks);
    assert.deepEqual(launches, [["code", "--folder-uri", uri]]);
    assert.deepEqual(rt.state.closed, ["project"]);
  });
}

test("the file context menu still opens the clicked file in VS Code", async () => {
  const { rt, panel, launches } = await files({ cwd: "/Project worktree/src", gitRoot: "/Project worktree" });
  const context = cx();
  find(panel.render(context), "file-main.js").handlers.on_mouse_down[1]({}, context);
  await Promise.all(context.tasks);
  const overlay = rt.state.overlays.at(-1);
  rt.state.props = { ...overlay.props, overlay: "file" };
  const { default: Menu } = await rt.import("files-open-with/menu.js");
  const menu = new Menu();
  menu.init({}, context);
  const item = nodes(menu.render(context)).find(node => node.handlers.on_click && nodes(node).some(child => child.kids.includes("Open in VS Code")));
  item.handlers.on_click[0]({}, context);
  assert.deepEqual(launches, [["open", "-a", "Visual Studio Code", "/Project worktree/src/main.js"]]);
});

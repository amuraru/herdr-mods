import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import vm from "node:vm";

let virtualRenderDepth = 0;

function uiElement() {
  const state = { kids: [], handlers: {}, attrs: {} };
  const proxy = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "child") target.kids.push(args[0]);
        else if (key === "children") target.kids.push(...args[0]);
        else if (key === "when" && args[0]) args[1](proxy);
        else if (key.startsWith("on_")) {
          if (virtualRenderDepth) throw new Error("Handlers cannot be registered inside a virtual list renderer");
          target.handlers[key] = args;
        }
        else if (key === "id") target.id = args[0];
        else if (!["hover", "when"].includes(key)) target.attrs[key] = args[0];
        return proxy;
      };
    },
  });
  return proxy;
}

export async function runtime(overrides = {}) {
  const state = {
    spaces: [{ id: "s1", machine: null, folder: "/one", tabs: [{ id: "tab1" }] }],
    panes: [{ terminal: "t1", tab: "tab1", cwd: "/one", focused: true }],
    machines: [],
    terminals: [{ address: "t1", state: "live", cwd: "/one", parent: null, labels: { "herdr.space": "s1" } }],
    focused: { terminal: "t1", space: "s1", cwd: "/one" },
    props: {},
    launches: [],
    overlays: [],
    closed: [],
    commands: [],
    shared: {},
    notifications: [],
    files: {},
    fileReads: [],
    editors: [],
    writes: [],
    storage: new Map(),
    settings: { font_family: "monospace", dark: true },
    agents: [{ key: "copilot", name: "Copilot", icon: "copilot.svg", tint: true, installed: true, run: ["copilot"] }],
    reply: { code: 0, stdout: '{"address":"t2"}', stderr: "" },
    ...overrides,
  };
  const context = vm.createContext({
    console, Date, JSON, Set, Map,
    localStorage: {
      getItem: key => state.storage.get(key) ?? null,
      setItem: (key, value) => state.storage.set(key, String(value)),
      removeItem: key => state.storage.delete(key),
    },
  });
  const host = {
    spaces: () => state.spaces,
    panes: () => state.panes,
    machines: () => state.machines,
    terminals: () => state.terminals,
    agents: () => [],
    focused: () => state.focused,
    layout: () => state.layout ?? null,
    props: () => state.props,
    nextCommand: () => state.nextCommand?.() ?? new Promise(() => {}),
    settings: () => state.settings,
    appHome: () => "/app",
    readTextFile: async (path, options) => { state.fileReads.push({ path, options }); return state.files[path] ?? null; },
    watchFolder: async () => { throw new Error("No filesystem watcher in tests"); },
    writeTextFile: async (path, text, expected) => {
      state.writes.push({ path, text, expected });
      if (state.beforeWrite) await state.beforeWrite();
      if ((state.files[path] ?? null) !== expected) throw new Error("File changed on disk");
      state.files[path] = text;
      return null;
    },
    knownAgents: async () => state.agentPromise ? await state.agentPromise : state.agents,
    hc: async args => { state.launches.push(Array.from(args)); return state.reply; },
    checking: () => false,
    theme: () => ({}),
    keys: () => [],
    window: () => state.window ?? null,
    home: () => "/home",
    shared: key => state.shared[key] ?? null,
    setShared: (key, value) => { state.shared[key] = value; },
    notify: value => state.notifications.push(value),
    run: (...args) => state.commands.push(args),
    exec: async (...args) => state.exec?.(...args) ?? { code: 1, stdout: "", stderr: "" },
    openOverlay: options => state.overlays.push(options),
    closeOverlay: id => state.closed.push(id),
  };
  const widgets = {
    v_virtual_list: (id, length, _height, key, render) => {
      const element = uiElement().id(id);
      element.itemKeys = Array.from({ length }, (_, index) => key(index));
      virtualRenderDepth++;
      try { element.children(render({ start: 0, end: length })); }
      finally { virtualRenderDepth--; }
      return element;
    },
    TextareaState: {
      new(options) {
        return {
          text: options.value ?? "", handlers: {},
          value() { return this.text; },
          set_value(text) { this.text = text; },
          on(event, handler) { this.handlers[event] = handler; },
          focus() {},
        };
      },
    },
    Textarea: { new: state => { const element = uiElement(); element.input = state; return element; } },
    EditorState: {
      new(options) {
        const editor = {
          options, wrapChanges: [], released: false, text: options.value, handlers: {},
          value() { return this.text; },
          set_value(text) { this.text = text; },
          on(event, handler) { this.handlers[event] = handler; },
          set_soft_wrap(value) { this.wrapChanges.push(value); },
          release() { this.released = true; },
        };
        state.editors.push(editor);
        return editor;
      },
    },
    Editor: { new: editor => { const element = uiElement(); element.editor = editor; return element; } },
    TextView: { markdown: () => uiElement() },
    Scrollbar: { vertical: () => uiElement() },
  };
  const cache = new Map();
  async function load(file) {
    const path = resolve(file);
    if (cache.has(path)) return cache.get(path);
    const pending = loadModule(path);
    cache.set(path, pending);
    return pending;
  }
  async function loadModule(path) {
    const source = await readFile(path, "utf8");
    const module = new vm.SourceTextModule(source, { context, identifier: path });
    await module.link(async (specifier, parent) => {
      if (specifier.startsWith(".")) return load(resolve(dirname(parent.identifier), specifier));
      const imports = source.match(new RegExp(`import\\s*\\{([^}]+)\\}\\s*from\\s*["']${specifier}["']`))?.[1] ?? "";
      const names = imports.split(",").map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      return new vm.SyntheticModule(names, function () {
        for (const name of names) this.setExport(name, specifier === "herdr" ? host[name] ?? (() => null) : name === "View" ? class {} : widgets[name] ?? uiElement);
      }, { context });
    });
    return module;
  }
  return {
    state,
    async import(relative) {
      const module = await load(new URL(`../mods/${relative}`, import.meta.url).pathname);
      await module.evaluate();
      return module.namespace;
    },
  };
}

export function nodes(root) {
  return root && typeof root === "object" ? [root, ...(root.kids ?? []).flatMap(nodes)] : [];
}

export function cx() {
  const tasks = [];
  const context = {
    tasks,
    clipboard: [],
    write_to_clipboard(text) { this.clipboard.push(text); },
    notify() {},
    timer: {
      every() {},
      after(_ms, fn) { tasks.push(Promise.resolve().then(() => fn(context))); },
    },
    stop_propagation() {},
    spawn(fn) { tasks.push(Promise.resolve().then(() => fn(context))); },
    focus_handle() { return { focus() {} }; },
  };
  return context;
}

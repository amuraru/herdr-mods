import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, readTextFile, props, closeOverlay, theme, run } from "herdr";

const TOOLS = [
  { id: "git-graph", name: "Git Graph", detail: "Commit history and branches", icon: "git-branch", panel: true, mods: ["git-graph"] },
  { id: "gitview", name: "Gitview", detail: "Changes, diffs and review notes in a tab", icon: "git-compare", launcher: "gitview-tab",
    mods: ["gitview", "gitview-tab", "gitview-diff", "gitview-agents", "gitview-ask", "gitview-keys", "gitview-mark", "gitview-sidebar", "gitview-tracing"] },
  { id: "annotator", name: "Annotator", detail: "Review annotations and agent handoff", icon: "file-text", panel: true, mods: ["annotator"] },
  { id: "redline", name: "Redline", detail: "Pull request and branch reviews", icon: "git-compare", launcher: "redline", mods: ["redline"] },
];

export class Tools {
  init(cx) {
    this.overlay = props()?.overlay;
    this.ready = false;
    this.at = 0;
    this.missing = [];
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async cx => {
      this.missing = await Promise.all(TOOLS.map(async tool => {
        const missing = await Promise.all(tool.mods.map(async name => {
          try {
            const raw = await readTextFile(`${appHome()}/mods/${name}/mod.json`);
            if (raw !== null && JSON.parse(raw)) return null;
          } catch {}
          return name;
        }));
        return missing.filter(Boolean);
      }));
      this.ready = true;
      this.at = this.missing.findIndex(names => !names.length);
      cx.notify();
    });
  }

  enabled(index) {
    return this.ready && Boolean(TOOLS[index]) && this.missing[index].length === 0;
  }

  choose(index) {
    if (!this.enabled(index)) return;
    const tool = TOOLS[index];
    closeOverlay(this.overlay);
    if (tool.panel) {
      run("layout.show", { id: tool.id });
      run("layout.select", { stack: "panel-body", child: tool.id });
      run("layout.show", { id: "panel" });
    } else {
      run("mod.open", { name: tool.launcher });
    }
  }

  move(step) {
    for (let n = 1; n <= TOOLS.length; n++) {
      const index = (this.at + n * step + TOOLS.length * 2) % TOOLS.length;
      if (this.enabled(index)) { this.at = index; return; }
    }
  }

  render(cx) {
    const t = theme();
    return v_flex().id("tools-menu").track_focus(this.handle).w_full().min_h(0).p(5).gap(2).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(this.overlay);
        else if (e.key === "down") this.move(1);
        else if (e.key === "up") this.move(-1);
        else if (e.key === "enter") this.choose(this.at);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().h(24).px(9).text_size(11).text_color(t.muted).child("Tools"))
      .children(TOOLS.map((tool, index) => {
        const enabled = this.enabled(index);
        const detail = !this.ready ? "Checking installed mods..." : enabled ? tool.detail : `Install: ${this.missing[index].join(", ")}`;
        return h_flex().id(`tool-${tool.id}`).h(44).flex_none().px(9).gap(10).rounded(7).items_center()
          .text_color(enabled ? t.foreground : t.dim)
          .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
          .when(enabled && this.at === index, el => el.bg(t.selected))
          .role("button").accessibility_label(`${tool.name}. ${detail}`).tooltip(detail)
          .on_click(() => this.choose(index))
          .child(svg(`mods/workspace-chrome/${tool.icon}.svg`).size(16).flex_none())
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().child(tool.name))
            .child(div().text_size(11).text_color(t.muted).truncate().child(detail)));
      }));
  }
}

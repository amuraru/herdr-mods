# Orca for Herdr

A Herdr Desktop layout after the Orca app: projects with nested worktrees and their issue/PR
badges, each one's agents and sub-agents right under it, spaces you can put to sleep (and agents
resumed after a restart), a resource meter, a hover card per worktree, in-app GitHub issues and pull requests, a Create worktree dialog
(from a branch, an issue, a PR or a new name), Files and Git changes panels, run actions, usage
limits and live ports.

![Orca](preview.png)

See [RECIPE.md](RECIPE.md) for what it does and how it's built, and
[THIRD_PARTY.md](THIRD_PARTY.md) for credits and licenses. The issues, live ports, usage limits and
actions mods are also published on their own in
[VladTemp27/herdr-mods](https://github.com/VladTemp27/herdr-mods).

## Install

Ask your Herdr agent:

> Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/amuraru/herdr-orca/tree/main

Then add Better Config by [munza](https://github.com/munza/herdr-mods), which this repo does not include:
>
> Add this mod: https://github.com/munza/herdr-mods/tree/main/better-config

By hand:

1. Copy `layouts/orca.json` into `~/.config/herdr-app/layouts/` and each folder in `mods/` into
   `~/.config/herdr-app/mods/`. Rename anything whose name you already use.
2. Install Better Config from munza/herdr-mods. Better Changes is included with `"place": "none"` for the layout's Changes slot.
3. Merge `keys.json` into `~/.config/herdr-app/keys.json` (its `layout:orca` section applies only
   while this layout shows).
4. Run `herdr-app check ~/.config/herdr-app/mods/<name>` for each mod, then
   `herdr-app do layout.switch '{"name":"orca"}'`. `ctrl-shift-l` switches back.

Needs `git` and a logged-in `gh`. Usage limits read the `claude` and `codex` CLIs; Automations uses
the `herdr-automations` CLI; desktop notifications use `terminal-notifier` when installed. Built and
tested on macOS with Herdr 0.1.13.

## Tools menu

Choose Tools in the left sidebar to open installed review tools.
Git Graph shows commit history in the side panel.
Gitview opens its own tab with a diff pane and file list.
Annotator opens its review panel, which also offers a full review tab.
Redline opens its pull request and branch review dialog.
Files and Better Changes stay available in the tab bar.
Orca remembers the selected side panel for each space.

These tools are optional and are not bundled in this repository.
The menu disables a tool when its mod or a required helper mod is missing.
Gitview needs `gitview`, `gitview-tab`, `gitview-diff`, `gitview-agents`, `gitview-ask`,
`gitview-keys`, `gitview-mark`, `gitview-sidebar`, and `gitview-tracing`, plus its installed engine.
Annotator needs its installed `herdr-annotator` helper.
The menu uses the tools' existing controls for notes, agent handoff, keys, and diagnostics.
It does not replace Orca's tab bar with the alternative `annotator-tabs` mod.

Press `cmd-shift-g` to toggle the separate Gitview panel without replacing Better Changes.
Existing shortcuts stay unchanged, including `cmd-g` for VS Code.
Installing a tool does not send notes to an agent or run a review.
Use that tool's controls when you want those actions.

## File wrapping and editing

Use **Wrap: On / Off** in a file tab or Markdown source view. The choice also applies to the Changes editor and persists across app restarts.

In Changes, open a local file and choose **Edit working file**. **Save** writes the complete working file without staging or committing it. **Discard** removes your draft. Unsaved drafts survive file switches and tab closure. If two editors hold different drafts, **Other draft** switches between them. If another program changes the file, Save refuses to overwrite it. Remote files remain read-only. The diff comparison is unchanged.

## Human review notes

In a local Changes or Commits diff, click an old or new line number to add a review note.
Choose Save note to store it in `.herdr-review.json` at the worktree root.
A star beside a line number marks an open note.
The Review button opens the notes panel.

Choose Copy review and paste the prompt into your agent.
The prompt includes open notes, code quotes, and file locations.
After you inspect the fix, choose Resolve. Reopen restores a resolved note.
If the file or the displayed comparison changes, the note shows Needs recheck instead of moving to another line.

Notes do not change source files. Saving a note does not stage or commit it.
The review file appears as a normal Git change, so Stage all can include it.
Remote files, merge conflicts, and imported PR patches do not support new annotations.
Save each note before closing its tab or restarting the app.

## Updating this repo

`./sync.sh` copies the layout and these mods from your Herdr home into the repo.
`previews/render.sh` redraws `preview.png` from `previews/preview.html` with headless Chrome:
the preview is an HTML mockup with demo data, so no screenshot of your own work is published.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).

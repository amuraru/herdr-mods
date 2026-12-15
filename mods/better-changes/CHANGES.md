# Changes from Better Changes 2.7.0

- Add a native working-file editor with explicit Save and Discard.
- Share the remembered text-wrap preference with Files.
- Preserve unsaved drafts across file navigation, tab closure and mod reload.
- Keep independent drafts for concurrent editors. Use Other draft to switch between them.
- Preserve newer edits when a pending Save finishes after navigation or tab closure.
- Use atomic expected-content writes to reject stale saves. Do not stage or commit.
- Keep remote files read-only because the safe-write API supports local files only.
- Add line review notes for local Changes and Commits diffs, stored in `.herdr-review.json` per worktree.
- Copy open notes as an agent prompt. Keep resolution under human control.
- Mark changed snapshots as Needs recheck without relocating notes.

Original: [munza/herdr-mods](https://github.com/munza/herdr-mods), Copyright 2026 Tawsif Aqib.
The original license and notice remain in the repository's `licenses/` directory.

import { div } from "gpui-kit";
import { Editor, EditorState } from "gpui-base";
import { readTextFile, writeTextFile, shared, setShared, theme } from "herdr";
import { languageOf, syntaxColors } from "../syntax.js";
import { softWrap, wrapButton } from "../wrap.js";
import { Panel, PaneBar, TextButton, Message, codeFont, codeSize } from "./ui.js";

const DRAFTS = "better-changes.edit-drafts";
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const validDraft = draft => typeof draft?.base === "string" && typeof draft?.text === "string";
const needsDraft = edit => edit.text !== edit.base || edit.pending.length > 0 || edit.failed;

function versions(file) {
  const saved = shared(DRAFTS)?.[file];
  return (Array.isArray(saved) ? saved : saved === undefined ? [] : [saved]).map((draft, index) => ({
    ...draft, id: draft?.id ?? `legacy-${index}`, revision: draft?.revision ?? 0,
    pending: Array.isArray(draft?.pending) ? draft.pending : [],
  }));
}

function storeVersions(file, entries) {
  const drafts = { ...(shared(DRAFTS) ?? {}) };
  if (entries.length) drafts[file] = entries;
  else delete drafts[file];
  setShared(DRAFTS, drafts);
}

export const editorMethods = {
  EditButton() {
    if (!this.root || !this.path || this.on) return div();
    return TextButton({ id: "changes-edit", label: "Edit working file", onClick: cx => this.openEditor(cx) });
  },

  openEditor(cx, draftId) {
    if (!this.root || !this.path || this.on) return;
    this.closeEditor();
    const edit = this.edit = {
      file: `${this.root}/${this.path}`, root: this.root,
      loading: true, id: newId(), revision: 0, pending: [],
    };
    const path = this.path;
    cx.spawn(async cx => {
      try {
        const raw = await readTextFile(edit.file);
        if (this.edit !== edit) return;
        const saved = versions(edit.file), usable = saved.filter(validDraft);
        const draft = usable.find(draft => draft.id === draftId)
          ?? usable.filter(draft => draft.text !== raw || draft.pending.length).at(-1)
          ?? usable.at(-1);
        if (raw === null && !draft) throw Error("File unavailable: missing, too large, or unreadable.");
        if (raw?.includes("\0") && !draft) throw Error("Binary files cannot be edited.");
        edit.base = raw; edit.text = raw;
        if (draft) {
          edit.claim = { id: draft.id, revision: draft.revision };
          if (draft.text !== raw || draft.pending.length) {
            edit.base = draft.base; edit.text = draft.text;
            edit.pending = draft.pending; edit.failed = draft.failed;
            // A reload can interrupt the callback after the native write commits.
            if (draft.pending.some(pending => pending?.expected === draft.base
              && pending.text !== pending.expected && pending.text === raw)) {
              edit.base = raw; edit.pending = []; edit.failed = false;
            }
            if (edit.base !== raw) edit.error = "File changed on disk. Your draft is preserved; Save will not overwrite the external change.";
          }
        } else if (saved.length) {
          edit.error = "Could not restore the saved draft; showing the file on disk.";
        }
        const language = languageOf(path);
        edit.code = EditorState.new({
          language: ({ ts: "js", tsx: "js", jsx: "js", md: "markdown", mdx: "markdown", env: "sh", jsonc: "json" })[language] ?? language,
          value: edit.text, readonly: false, soft_wrap: softWrap(),
          font_family: codeFont(), font_size: codeSize(), syntax: syntaxColors(theme()),
        });
        edit.code.on("change", (_e, cx) => {
          edit.text = edit.code.value();
          if (!edit.draftPending) {
            edit.draftPending = true;
            cx.timer.after(250, cx => {
              edit.draftPending = false;
              if (this.edit === edit) { this.persistEdit(edit); cx.notify(); }
            });
          }
          cx.notify();
        });
        if (edit.claim) this.persistEdit(edit);
      } catch (error) {
        if (this.edit === edit) edit.error = error.message;
      } finally {
        edit.loading = false;
        if (this.edit === edit) cx.notify();
      }
    });
    cx.notify();
  },

  syncEdit(edit) {
    const saved = versions(edit.file).find(draft => draft.id === edit.id);
    if (saved && saved.revision > edit.revision) {
      if (saved.base !== edit.base && !saved.failed) edit.error = null;
      edit.base = saved.base; edit.pending = saved.pending;
      edit.failed = saved.failed; edit.revision = saved.revision;
    }
  },

  persistEdit(edit) {
    try {
      this.syncEdit(edit);
      const saved = versions(edit.file);
      const remaining = saved.filter(draft => draft.id !== edit.id
        && !(draft.id === edit.claim?.id && draft.revision === edit.claim.revision));
      if (needsDraft(edit)) remaining.push({
        id: edit.id, revision: ++edit.revision, base: edit.base, text: edit.text,
        pending: edit.pending, failed: Boolean(edit.failed),
      });
      if (needsDraft(edit) || remaining.length !== saved.length) storeVersions(edit.file, remaining);
      edit.claim = null;
      edit.draftError = null;
    } catch (error) {
      edit.draftError = `Could not preserve draft. Keep this tab open and Save: ${error.message}`;
    }
  },

  saveEdit(cx) {
    const edit = this.edit;
    if (!edit?.code || edit.saving) return;
    this.syncEdit(edit);
    if (!needsDraft(edit)) return;
    const text = edit.code.value(), expected = edit.base;
    const operation = { id: newId(), text, expected };
    edit.pending = [...edit.pending, operation];
    edit.text = text; edit.saving = true; edit.error = null;
    this.persistEdit(edit);
    cx.spawn(async cx => {
      let failure = null;
      try {
        await writeTextFile(edit.file, text, expected);
      } catch (error) { failure = error; }
      // Reconcile descendants of this Save without rebasing independent editors.
      const saved = versions(edit.file).map(draft => {
        if (!draft.pending.some(pending => pending?.id === operation.id)) return draft;
        return {
          ...draft, revision: draft.revision + 1,
          base: !failure && draft.base === expected ? text : draft.base,
          pending: failure ? draft.pending.filter(pending => pending?.id !== operation.id) : [],
          failed: Boolean(failure && draft.base === expected),
        };
      });
      try { storeVersions(edit.file, saved); }
      catch (error) { edit.draftError = `Could not preserve draft: ${error.message}`; }
      if (!failure && edit.base === expected) edit.base = text;
      edit.pending = failure ? edit.pending.filter(pending => pending.id !== operation.id) : [];
      edit.failed = Boolean(failure);
      edit.error = failure ? `Not saved: ${failure.message}` : null;
      edit.saving = false;
      if (this.edit === edit) {
        this.persistEdit(edit);
        if (!failure) this.refresh(cx);
        cx.notify();
      }
      if (!failure) setShared("better-changes.reload", { root: edit.root, on: null, at: Date.now() });
    });
    cx.notify();
  },

  discardEdit(cx) {
    const edit = this.edit;
    if (!edit || edit.saving) return;
    this.syncEdit(edit);
    // Reset before closing so closeEditor cannot write the discarded draft back.
    if (edit.code) { edit.code.set_value(edit.base); edit.text = edit.base; }
    edit.pending = []; edit.failed = false;
    this.closeEditor();
    cx.notify();
  },

  closeEditor() {
    const edit = this.edit;
    if (edit?.code) {
      edit.text = edit.code.value();
      this.persistEdit(edit);
      edit.code.release();
      edit.code = null;
    }
    this.edit = null;
  },

  renderEditor() {
    const edit = this.edit, t = theme();
    this.syncEdit(edit);
    const dirty = Boolean(edit.code && needsDraft(edit));
    const other = versions(edit.file).find(draft => validDraft(draft) && draft.id !== edit.id
      && (draft.text !== edit.text || draft.base !== edit.base));
    return Panel({ id: "changes-editor", framed: false })
      .child(PaneBar()
        .child(TextButton({ id: "changes-diff", label: "Diff", onClick: cx => { this.closeEditor(); cx.notify(); } }))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`Working file: ${edit.file}`))
        .when(Boolean(other), el => el.child(TextButton({
          id: "changes-other-draft", label: "Other draft", onClick: cx => this.openEditor(cx, other.id),
        })))
        .when(dirty, el => el.child(div().flex_none().text_color(t.blocked).child("Unsaved draft")))
        .when(Boolean(edit.code), el => el.child(wrapButton(edit.code, t)))
        .when(dirty, el => el
          .child(TextButton({ id: "changes-save", label: edit.saving ? "Saving..." : "Save", onClick: cx => this.saveEdit(cx) }))
          .when(!edit.saving, el => el.child(TextButton({ id: "changes-discard", label: "Discard", onClick: cx => this.discardEdit(cx) })))))
      .when(Boolean(edit.error || edit.draftError), el => el.child(Message(edit.error || edit.draftError, true)))
      .when(Boolean(edit.code), el => el.child(Editor.new(edit.code).flex_1().min_h(0)))
      .when(edit.loading, el => el.child(Message("Loading working file...")));
  },
};

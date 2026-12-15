import { div } from "gpui-kit";
import { h_flex, v_flex, TextareaState } from "gpui-base";
import { readTextFile, writeTextFile, theme, settings } from "herdr";
import { diffRows } from "./git/model.js";
import { PaneBar, TextButton, TextBox, Message, codeFont, codeSize } from "./views/ui.js";

const FILE = ".herdr-review.json";
const sourceOf = view => JSON.stringify({ scope: view.scope, commit: view.commitRef?.hash ?? view.commitRef?.base ?? null });
const relativePath = path => typeof path === "string" && path.length > 0
  && !/^[\\/]|^[a-z]:|[\0\\]/i.test(path) && !path.split("/").some(part => !part || part === "." || part === "..");

// Content fingerprints detect stale snapshots; these are not security checksums.
function fingerprint(text) {
  if (text === null) return "missing";
  let a = 2166136261, b = 2654435769;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822507);
  }
  return `${text.length}:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`;
}

function parseReview(raw) {
  const data = raw === null ? { version: 1, notes: [] } : JSON.parse(raw);
  const ids = new Set();
  if (data?.version !== 1 || !Array.isArray(data.notes) || data.notes.some(note => {
    const valid = note && typeof note.id === "string" && note.id && !ids.has(note.id)
      && relativePath(note.path) && ["old", "new"].includes(note.side)
      && Number.isInteger(note.line) && note.line > 0 && typeof note.quote === "string"
      && typeof note.text === "string" && note.text.trim() && typeof note.resolved === "boolean"
      && typeof note.source === "string" && typeof note.snapshot?.file === "string"
      && typeof note.snapshot?.diff === "string";
    if (valid) ids.add(note.id);
    return !valid;
  })) throw Error(`Invalid ${FILE} data; no review changes were saved.`);
  return data;
}

async function readReview(root) {
  const raw = await readTextFile(`${root}/${FILE}`);
  return { raw, data: parseReview(raw) };
}

async function writeReview(root, update) {
  const { raw, data } = await readReview(root);
  const notes = update(data.notes);
  const text = JSON.stringify({ ...data, notes }, null, 2) + "\n";
  parseReview(text);
  await writeTextFile(`${root}/${FILE}`, text, raw);
}

async function notesFor(view, root) {
  const { data } = await readReview(root), snapshots = new Map();
  for (const note of data.notes)
    if (!snapshots.has(note.path))
      snapshots.set(note.path, fingerprint(await readTextFile(`${root}/${note.path}`)));
  return data.notes.map(note => ({
    ...note,
    stale: snapshots.get(note.path) === "missing" || snapshots.get(note.path) !== note.snapshot.file
      || (view.root === root && note.path === view.path && note.source === sourceOf(view)
        && note.snapshot.diff !== view.reviewSnapshot?.diff),
  }));
}

export const reviewMethods = {
  initReview(cx) {
    this.review = {
      notes: [], open: false, token: 0,
      input: TextareaState.new({ placeholder: "What should the agent change?", rows: 3 }),
    };
    this.review.input.on("change", (_event, cx) => cx.notify());
  },

  async readReviewedDiff(file, path, root, on) {
    const enabled = this.review && !on && this.scope !== "patch" && !file.conflict;
    const before = enabled ? await readTextFile(`${root}/${path}`) : null;
    const content = await this.readDiffContent(file, path, root, on);
    const after = enabled ? await readTextFile(`${root}/${path}`) : null;
    // Context length must not invalidate notes when Full file is toggled.
    const changes = enabled ? diffRows(content.lines ?? []).filter(row => row.kind === "+" || row.kind === "-") : [];
    return {
      ...content,
      reviewSnapshot: enabled && before === after
        ? { file: fingerprint(before), diff: fingerprint(JSON.stringify(changes)) } : null,
    };
  },

  loadReview(cx) {
    const review = this.review;
    if (!review || review.busy) return;
    const root = this.root, token = ++review.token;
    if (review.root !== root) {
      review.root = root; review.notes = []; review.error = null; review.loadError = null; review.copied = false;
    }
    if (!root || this.on) return;
    review.loading = true;
    cx.spawn(async cx => {
      try {
        const notes = await notesFor(this, root);
        if (token !== review.token || this.root !== root) return;
        review.notes = notes;
        review.loadError = null;
      } catch (error) {
        if (token === review.token) review.loadError = error.message;
      } finally {
        if (token === review.token) { review.loading = false; cx.notify(); }
      }
    });
  },

  reviewGutter(row, side) {
    const line = side === "old" ? row?.old : row?.next;
    const t = theme();
    const enabled = Boolean(line && this.review && this.reviewSnapshot && !this.on && this.path !== FILE);
    const marked = enabled && this.review.root === this.root && this.review.notes.some(note => !note.resolved && !note.stale
      && note.path === this.path && note.source === sourceOf(this) && note.side === side && note.line === line
      && note.quote === row.text);
    return div().w(codeSize() * 3.5).flex_none().text_right().text_color(marked ? t.accent : t.dim)
      .when(enabled, el => el.id(`review-line-${side}-${line}`).cursor_pointer()
        .accessibility_label(`Review ${side} line ${line}`).tooltip(marked ? "Review note" : "Add review note")
        .hover(style => style.bg(t.hover).text_color(t.foreground)))
      .child(line === undefined ? "" : `${line}${marked ? "*" : ""}`);
  },

  reviewPointerArea(element, split) {
    // Virtual rows cannot register handlers. The wrapper captures which gutter was pressed.
    return element.id("diff-review-pointer").on_mouse_down("left", event => {
      this.reviewPointer = { event, split, snapshot: this.reviewSnapshot, root: this.root };
    });
  },

  reviewLineClick(row, split, cx) {
    const pointer = this.reviewPointer;
    this.reviewPointer = null;
    if (!pointer || pointer.split !== split || pointer.snapshot !== this.reviewSnapshot || pointer.root !== this.root) return;
    const zoom = settings().zoom ?? 1, width = codeSize() * 3.5;
    let x = pointer.event.local_position?.x, side = "old";
    if (!Number.isFinite(x) || x < 0) return;
    if (split) {
      const half = pointer.event.bounds?.width / 2;
      if (!Number.isFinite(half) || half <= 0) return;
      if (x >= half) { side = "new"; x -= half; }
      x /= zoom;
    } else {
      x /= zoom;
      if (x >= width + 8) { side = "new"; x -= width + 8; }
    }
    if (x > width) return;
    const entry = split ? row?.[side === "old" ? "left" : "right"] : row;
    this.beginReview(entry, side, cx);
  },

  beginReview(row, side, cx) {
    const review = this.review, line = side === "old" ? row?.old : row?.next;
    if (!review || !line || !this.reviewSnapshot || this.on || this.path === FILE || review.busy) return;
    review.open = true;
    if (review.draft && review.input.value().trim()) {
      review.error = "Save or cancel your current note before adding another.";
      cx.notify();
      return;
    }
    review.draft = {
      root: this.root, path: this.path, source: sourceOf(this), side, line,
      quote: row.text, snapshot: this.reviewSnapshot,
    };
    review.error = null;
    review.input.set_value("");
    review.input.focus();
    cx.notify();
  },

  saveReview(cx) {
    const review = this.review, draft = review?.draft, text = review?.input.value().trim();
    if (!draft || !text || review.busy) return;
    const note = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      path: draft.path, source: draft.source, side: draft.side, line: draft.line,
      quote: draft.quote, snapshot: draft.snapshot, text, resolved: false,
    };
    review.busy = true;
    review.error = null;
    review.copied = false;
    cx.spawn(async cx => {
      try {
        await writeReview(draft.root, notes => [...notes, note]);
        if (review.draft === draft && review.input.value().trim() === text) {
          review.draft = null;
          review.input.set_value("");
        }
      } catch (error) { review.error = `Not saved: ${error.message}`; }
      finally {
        review.busy = false;
        this.loadReview(cx);
        cx.notify();
      }
    });
  },

  resolveReview(note, cx) {
    const review = this.review, root = review?.root;
    if (!root || review.busy || this.on) return;
    review.busy = true;
    review.error = null;
    review.copied = false;
    cx.spawn(async cx => {
      try {
        await writeReview(root, notes => {
          if (!notes.some(saved => saved.id === note.id)) throw Error("Note was removed; refresh the review.");
          return notes.map(saved => saved.id === note.id ? { ...saved, resolved: !note.resolved } : saved);
        });
      } catch (error) { review.error = `Not saved: ${error.message}`; }
      finally {
        review.busy = false;
        this.loadReview(cx);
        cx.notify();
      }
    });
  },

  copyReview(cx) {
    const review = this.review, root = this.root;
    if (!review || !root || this.on || review.busy) return;
    review.busy = true;
    review.error = null;
    review.copied = false;
    cx.spawn(async cx => {
      try {
        const notes = (await notesFor(this, root)).filter(note => !note.resolved);
        const prompt = [
          `Address the open human review notes in ${root}/${FILE}.`,
          "Verify each quoted location against the current code. Explain fixes and run relevant tests.",
          "Do not mark notes resolved; leave resolution to the human reviewer.",
          ...notes.map(note => [
            `\n${note.path}:${note.line} (${note.side} side; ${note.stale ? "Needs recheck" : "snapshot unchanged"})`,
            `Source: ${note.source}`, `Code: ${note.quote}`, `Review: ${note.text}`,
          ].join("\n")),
        ].join("\n");
        cx.write_to_clipboard(prompt);
        review.copied = true;
      } catch (error) { review.error = `Not copied: ${error.message}`; }
      finally { review.busy = false; cx.notify(); }
    });
  },

  ReviewButton() {
    if (!this.review || !this.root || this.on) return div();
    const count = this.review.root === this.root ? this.review.notes.filter(note => !note.resolved).length : 0;
    return TextButton({
      id: "changes-review", label: `Review (${count})`, active: this.review.open,
      onClick: cx => { this.review.open = !this.review.open; cx.notify(); },
    });
  },

  renderReview() {
    const review = this.review;
    if (!review?.open || !this.root || this.on || review.root !== this.root) return div();
    const t = theme();
    return v_flex().id("changes-review-panel").h(300).flex_none().min_h(0)
      .border_t(1).border_color(t.border)
      .child(PaneBar()
        .child(div().flex_1().child(`Review notes: ${FILE}`))
        .when(!review.busy, el => el.child(TextButton({
          id: "review-copy", label: review.copied ? "Copied review" : "Copy review", onClick: cx => this.copyReview(cx),
        })))
        .child(TextButton({ id: "review-close", label: "Close", onClick: cx => { review.open = false; cx.notify(); } })))
      .when(Boolean(review.error || review.loadError), el => el.child(Message(review.error || review.loadError, true)))
      .when(Boolean(review.draft), el => el.child(v_flex().flex_none().p(8).gap(6)
        .child(div().truncate().text_size(12).child(`${review.draft.root}/${review.draft.path} - ${review.draft.side} line ${review.draft.line}`))
        .child(TextBox({ id: "review-note-input", state: review.input, label: "Review note", height: 66 }))
        .child(h_flex().gap(8)
          .child(TextButton({ id: "review-note-save", label: review.busy ? "Saving..." : "Save note", onClick: cx => this.saveReview(cx) }))
          .when(!review.busy, el => el.child(TextButton({
            id: "review-note-cancel", label: "Cancel",
            onClick: cx => { review.draft = null; review.input.set_value(""); cx.notify(); },
          }))))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(8)
        .when(!review.notes.length, el => el.child(Message(review.loading ? "Loading review..." : "Click a diff line number to add a note.")))
        .children(review.notes.map(note => v_flex().id(`review-note-${note.id}`).flex_none().p(8).gap(4)
          .rounded(6).border_1().border_color(t.border)
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().text_size(12).child(`${note.path}:${note.line} (${note.side})${note.resolved ? " - Resolved" : note.stale ? " - Needs recheck" : ""}`))
            .when(!review.busy, el => el.child(TextButton({
              id: `review-resolve-${note.id}`, label: note.resolved ? "Reopen" : "Resolve", onClick: cx => this.resolveReview(note, cx),
            }))))
          .child(div().font_family(codeFont()).text_size(12).truncate().tooltip(note.quote).child(note.quote))
          .child(div().whitespace_normal().child(note.text)))));
  },
};

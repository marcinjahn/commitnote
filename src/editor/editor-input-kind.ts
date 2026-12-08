import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { inputKindAttributes, type InputKind } from "../input-kind/input-kind";
import { isVerbatimPosition } from "./verbatim-syntax";
import { editingModeOf } from "./vim/vim-status";

export const CARET_REST_MS = 500;

export function editorInputKind(state: EditorState): InputKind {
  if (state.readOnly || !state.facet(EditorView.editable)) return "verbatim";
  const mode = editingModeOf(state);
  if (mode !== null && mode !== "insert") return "verbatim";
  return isVerbatimPosition(state, state.selection.main.head)
    ? "verbatim"
    : "prose";
}

// With no pointer behind it, a caret move may be one step of a longer trip,
// such as dragging the caret from the iOS space bar. iOS ends that drag when
// the keyboard attributes of the field change.
function isCaretTravel(update: ViewUpdate): boolean {
  return (
    update.selectionSet &&
    !update.docChanged &&
    update.transactions.every(
      (tr) =>
        tr.selection === undefined ||
        (tr.isUserEvent("select") && !tr.isUserEvent("select.pointer")),
    )
  );
}

class AppliedInputKind {
  kind: InputKind;
  private rest: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly view: EditorView) {
    this.kind = editorInputKind(view.state);
  }

  // Keyboards restart or drop the word being composed when these
  // attributes change under them, so the kind holds until composition ends.
  update(update: ViewUpdate): void {
    if (update.view.composing) return;
    const kind = editorInputKind(update.state);
    if (kind === this.kind) {
      this.cancelRest();
    } else if (isCaretTravel(update)) {
      this.cancelRest();
      this.rest = setTimeout(() => this.catchUp(), CARET_REST_MS);
    } else if (
      update.docChanged ||
      update.selectionSet ||
      this.rest === undefined
    ) {
      this.cancelRest();
      this.kind = kind;
    }
  }

  catchUp(): void {
    this.cancelRest();
    if (!this.view.composing && this.kind !== editorInputKind(this.view.state))
      this.view.dispatch({});
  }

  destroy(): void {
    this.cancelRest();
  }

  private cancelRest(): void {
    clearTimeout(this.rest);
    this.rest = undefined;
  }
}

export function editorInputKindAttributes(): Extension {
  const plugin = ViewPlugin.fromClass(AppliedInputKind, {
    eventHandlers: {
      compositionend(_event, view) {
        setTimeout(() => {
          if (view.plugin(plugin) === this) this.catchUp();
        });
      },
    },
  });

  return [
    plugin,
    EditorView.contentAttributes.of((view) => ({
      ...inputKindAttributes(
        view.plugin(plugin)?.kind ?? editorInputKind(view.state),
      ),
      writingsuggestions: "false",
      translate: "no",
    })),
  ];
}

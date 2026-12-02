import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, effect, inject, signal, untracked, viewChild, type OnDestroy } from '@angular/core';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, foldState, indentOnInput, indentUnit, syntaxHighlighting, unfoldAll } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';

import { lineOfPath } from '../../../lib/doc';
import { EditorStore } from '../../services/editor-store';
import { host } from '../../services/host';
import type { MetadataDocument } from '../../services/metadata-document';
import { type Shown, foldEverything, foldedPaths, fromStore, refoldEffects, jsonHighlight, jsonTheme, languageFor, minimalChange, readOnlyExtensions } from './json-view-codemirror';

/**
 * The selected document's JSON, kept in step with the forms in both directions. For a map in a TS or C# file it shows
 * that file instead, as saving would write it now (imports and the rest of the file included), with a switch to the
 * JSON, which can be edited. A code editor (CodeMirror, with its
 * JSON support): Enter indents to the level the line is at, and a `{` or `[` it splits goes on a line of its own;
 * closing brackets and quotes are added, matching brackets shown, objects and arrays fold, Ctrl+F searches, and a
 * syntax error is underlined where the parser stops. Text that doesn't parse isn't applied; the forms keep the last
 * valid state. Collapse all folds every object and array (but the outermost), Expand all opens them again. What's
 * folded is remembered per document and view in the user's settings (window-state.json) and folded again when it shows.
 *
 * Shown in the side pane, beside the forms. Edits to the JSON go to the active document through
 * `EditorStore.setJsonText`; clicking an issue (`EditorStore.focusPath`) scrolls to and selects its line.
 */
@Component({
  selector: 'app-json-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './json-view.html',
  styleUrl: './json-view.css',
})
export class JsonView implements OnDestroy {
  readonly store = inject(EditorStore);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  /** For TS and C# documents: their file (the default) or their JSON. */
  readonly mode = signal<'file' | 'json'>('file');
  /** What the editor shows now: JSON documents always show JSON; TS and C# maps show their file or their JSON. */
  readonly shown = computed<Shown>(() => {
    const format = this.store.active()?.format();
    return format === 'ts' || format === 'cs' ? (this.mode() === 'file' ? format : 'json') : 'json';
  });
  /** The TS or C# file as saving writes it, worked out a moment after each change (TS is written in the main process). */
  private readonly fileText = signal<{ docId: string; text: string } | undefined>(undefined);
  /** The text to show: the JSON (or the text that didn't parse, so it isn't lost while being fixed), or the file. */
  readonly text = computed(() => {
    if (this.shown() === 'json') return this.store.invalidText()?.text ?? this.store.jsonText();
    const file = this.fileText();
    return file && file.docId === this.store.active()?.id ? file.text : '';
  });
  /** The CodeMirror editor, once created: a signal, so the effects below run again when it appears. */
  private readonly view = signal<EditorView | undefined>(undefined);
  private readonly readOnly = new Compartment();
  /** What the editor shows (document and view): another gets a fresh editor state, so undo doesn't cross them. */
  private shownKey?: string;
  /** The issue last scrolled to, so switching views doesn't scroll to it again. */
  private handledFocus?: unknown;

  /**
   * Where the folds of what's shown are saved: the view and the document ('json|c:\x\server.json#',
   * 'ts|c:\x\client.ts#adminMetadata', as the sidebar's map keys). None for a document that hasn't been saved yet.
   */
  private readonly foldsKey = computed(() => {
    const doc = this.store.active();
    const path = doc?.path();
    return doc && path ? `${this.shown()}|${path.toLowerCase()}#${doc.name() ?? ''}` : undefined;
  });
  /**
   * The folds saved for what's shown (by `shownKey`), loaded and waiting for its text: a TS file's text comes a moment
   * later. Saving waits until they're in place (`foldsRestored`), so it doesn't overwrite them with none.
   */
  private foldsToRestore?: { shownKey: string; paths: readonly string[] };
  private foldsRestored?: string;
  /** A save waiting a moment for more changes: the document and view, and the state to save the folds of. */
  private foldsSave?: { key: string; state: EditorState; timer: ReturnType<typeof setTimeout> };

  constructor() {
    // CodeMirror needs the host element, so it's created once the template has rendered.
    afterNextRender(() => {
      this.shownKey = untracked(this.key);
      this.view.set(
        new EditorView({ parent: this.host().nativeElement, state: this.createState(untracked(this.text), untracked(this.isReadOnly), untracked(this.shown)) }),
      );
      void this.loadFolds();
    });
    // The store's text (another document, an edit in the forms, a reload) replaces what differs; our own edits come back equal.
    effect(() => {
      const view = this.view();
      if (view) this.sync(view, this.text(), this.isReadOnly());
    });
    // The file of a TS or C# document, again a moment after each change to it or to another map in the same file.
    effect((onCleanup) => {
      const doc = this.store.active();
      if (!doc || this.shown() === 'json') return;
      const siblings = this.store.documents().filter((d) => d.path() === doc.path());
      for (const d of siblings) d.doc(); // what the file depends on: its maps, and the ones removed from it
      this.store.removedMaps();
      const timer = setTimeout(() => void this.refreshFile(doc), 150);
      onCleanup(() => clearTimeout(timer));
    });
    // Scroll to, and select the line of, what the clicked issue is about, in the JSON. Only a new focus path does this,
    // not every edit or switch.
    effect(() => {
      const path = this.store.focusPath();
      const view = this.view();
      if (!path || !view || path === this.handledFocus) return;
      if (this.shown() !== 'json') {
        this.mode.set('json'); // issue paths are JSON paths; this runs again once the JSON shows
        return;
      }
      this.handledFocus = path;
      untracked(() => this.sync(view, this.text(), this.isReadOnly()));
      const doc = view.state.doc;
      const line = doc.line(Math.min(lineOfPath(doc.toString(), path) ?? 1, doc.lines));
      view.dispatch({ selection: { anchor: line.from, head: line.to }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
    });
  }

  /** Collapse all: folds every object and array, nested ones too, leaving the outermost open (see foldEverything). */
  collapseAll(): void {
    const view = this.view();
    if (!view) return;
    const effects = foldEverything(view.state);
    if (effects.length) view.dispatch({ effects });
  }

  /** Expand all: unfolds everything. */
  expandAll(): void {
    const view = this.view();
    if (view) unfoldAll(view);
  }

  /** Read-only when the document is (see MetadataDocument.readOnly) or when a TS or C# file is shown. */
  private readonly isReadOnly = computed(() => !!this.store.active()?.readOnly() || this.shown() !== 'json');
  private readonly key = computed(() => `${this.store.active()?.id}:${this.shown()}`);

  /** Asks the store for the TS or C# file as saving would write it; an error is shown as a comment in its place. */
  private async refreshFile(doc: MetadataDocument): Promise<void> {
    try {
      const text = await this.store.fileText(doc);
      if (text !== undefined) this.fileText.set({ docId: doc.id, text });
    } catch (e) {
      this.fileText.set({ docId: doc.id, text: `// ${(e as Error).message}` });
    }
  }

  /**
   * Brings the editor in line with the text: a fresh state for something else shown, else just the changed part
   * (marked fromStore and kept out of undo), and the read-only switch.
   */
  private sync(view: EditorView, text: string, readOnly: boolean): void {
    const key = this.key();
    if (key !== this.shownKey) {
      this.shownKey = key;
      view.setState(this.createState(text, readOnly, this.shown()));
      void this.loadFolds();
      return;
    }
    const current = view.state.doc.toString();
    if (current !== text) {
      view.dispatch({ changes: minimalChange(current, text), annotations: [fromStore.of(true), Transaction.addToHistory.of(false)] });
      this.restoreFolds(view);
    }
    if (view.state.readOnly !== readOnly) {
      view.dispatch({ effects: this.readOnly.reconfigure(readOnlyExtensions(readOnly)) });
    }
  }

  /** Loads the folds saved for what's shown now, and folds them once its text is there. */
  private async loadFolds(): Promise<void> {
    this.saveFoldsNow(); // the previous document's, if waiting
    const shownKey = this.shownKey;
    const key = untracked(this.foldsKey);
    this.foldsToRestore = undefined;
    this.foldsRestored = undefined;
    const paths = key ? await host.getCodeFolds(key) : undefined;
    if (this.shownKey !== shownKey || !shownKey) return; // something else shows meanwhile; its own load is under way
    this.foldsToRestore = { shownKey, paths: paths ?? [] };
    const view = this.view();
    if (view) this.restoreFolds(view);
  }

  /** Folds what was saved, once the text is there (a TS file's comes later); from then on changes are saved. */
  private restoreFolds(view: EditorView): void {
    const pending = this.foldsToRestore;
    if (!pending || pending.shownKey !== this.shownKey || !view.state.doc.length) return;
    this.foldsToRestore = undefined;
    const effects = pending.paths.length ? refoldEffects(view.state, pending.paths) : [];
    if (effects.length) view.dispatch({ effects });
    this.foldsRestored = pending.shownKey;
  }

  /** Saves what's folded (a moment after the last change), for the document and view it was folded in. */
  private scheduleFoldsSave(state: EditorState): void {
    const key = untracked(this.foldsKey);
    if (!key || this.foldsRestored !== this.shownKey) return;
    clearTimeout(this.foldsSave?.timer);
    this.foldsSave = { key, state, timer: setTimeout(() => this.saveFoldsNow(), 400) };
  }

  /** Saves the folds waiting to be saved, if any: now, before another document shows or the view goes. */
  private saveFoldsNow(): void {
    const save = this.foldsSave;
    if (!save) return;
    clearTimeout(save.timer);
    this.foldsSave = undefined;
    host.saveCodeFolds(save.key, foldedPaths(save.state));
  }

  /** A new editor state with the text: line numbers, folding, search, the language of what's shown and so on. */
  private createState(text: string, readOnly: boolean, shown: Shown): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        ...languageFor(shown),
        syntaxHighlighting(jsonHighlight),
        EditorState.tabSize.of(2),
        indentUnit.of('  '),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
        this.readOnly.of(readOnlyExtensions(readOnly)),
        jsonTheme,
        // Edits typed here (not the store's own text coming in) go to the store, for JSON only: files are read-only.
        EditorView.updateListener.of((update) => {
          // Folded or unfolded (by a click, a key, Collapse all, or a click inside a fold): saved for next time.
          if (update.startState.field(foldState, false) !== update.state.field(foldState, false)) this.scheduleFoldsSave(update.state);
          if (shown === 'json' && update.docChanged && !update.transactions.some((t) => t.annotation(fromStore))) {
            this.store.setJsonText(update.state.doc.toString());
          }
        }),
      ],
    });
  }

  ngOnDestroy(): void {
    this.saveFoldsNow();
    this.view()?.destroy();
  }
}

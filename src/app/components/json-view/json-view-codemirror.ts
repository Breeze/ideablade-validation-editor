// The CodeMirror side of the JSON view: syntax colours, its look, the language per view, and the helpers it uses to
// keep the editor in step with the store.

import { javascript } from '@codemirror/lang-javascript';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { HighlightStyle, StreamLanguage, ensureSyntaxTree, foldEffect, foldNodeProp, foldedRanges, type syntaxTree } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { linter } from '@codemirror/lint';
import { Annotation, EditorState, type ChangeSpec, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/**
 * VS Code's colours, from the theme (styles.css: --syn-*): for JSON keys, strings, numbers, true/false/null; for TS and
 * C# also keywords, types and comments.
 */
export const jsonHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.definitionKeyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--syn-keyword)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syn-type)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--syn-comment)' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: 'var(--syn-variable)' },
  { tag: tags.propertyName, color: 'var(--syn-property)' },
  { tag: tags.string, color: 'var(--syn-string)' },
  { tag: tags.number, color: 'var(--syn-number)' },
  { tag: [tags.bool, tags.null], color: 'var(--syn-keyword)' },
  { tag: [tags.brace, tags.squareBracket, tags.separator, tags.punctuation], color: 'var(--syn-operator)' },
]);

/**
 * The editor's look: it fills the pane (flex: 1), in the app's theme colours. CodeMirror builds its own DOM, which
 * the component's (scoped) CSS can't reach, so its styles are here.
 */
export const jsonTheme = EditorView.theme({
  '&': { flex: '1', minHeight: '0', background: 'var(--bg)', color: 'var(--text)', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '19px', fontVariantLigatures: 'none' },
  '.cm-content': { caretColor: 'var(--text)', padding: '6px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { background: 'var(--selection) !important' },
  '.cm-gutters': { background: 'var(--bg)', color: 'var(--muted)', border: 'none' },
  '.cm-activeLine': { background: 'var(--line)' },
  '.cm-activeLineGutter': { background: 'var(--line)', color: 'var(--text)' },
  '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer', padding: '0 4px' },
  '.cm-foldPlaceholder': { background: 'var(--line-strong)', border: 'none', color: 'var(--muted)' },
  '&.cm-focused .cm-matchingBracket': { background: 'var(--line-strong)', outline: '1px solid var(--muted)' },
  '.cm-selectionMatch': { background: 'var(--line-strong)' },
  '.cm-searchMatch': { background: 'var(--warning-soft)', outline: '1px solid var(--warning)' },
  '.cm-searchMatch.cm-searchMatch-selected': { background: 'var(--accent-soft)' },
  // The search panel (Ctrl+F), in the app's colours. The app's own styles make inputs 100% wide and labels columns,
  // so the panel's fields, buttons and checkboxes get their sizes back here.
  '.cm-panels': { background: 'var(--panel)', color: 'var(--text)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': { fontSize: '13px', padding: '6px 28px 6px 8px', lineHeight: '28px' },
  '.cm-panel.cm-search .cm-textfield': {
    width: '15em', fontSize: '13px', padding: '2px 6px', margin: '0 6px 0 0', verticalAlign: 'middle',
    background: 'var(--input-bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '4px',
  },
  '.cm-panel.cm-search .cm-textfield:focus': { outline: '2px solid var(--accent-soft)', borderColor: 'var(--accent)' },
  '.cm-panel.cm-search .cm-button': {
    backgroundImage: 'none', background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: '4px',
    color: 'var(--text)', fontSize: '13px', padding: '1px 8px', margin: '0 4px 0 0', verticalAlign: 'middle', textTransform: 'none',
  },
  '.cm-panel.cm-search .cm-button:hover': { borderColor: 'var(--accent)' },
  '.cm-panel.cm-search label': { display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: '4px', margin: '0 10px 0 4px', fontSize: '13px', color: 'var(--text)', verticalAlign: 'middle' },
  '.cm-panel.cm-search input[type=checkbox]': { width: 'auto', margin: '0' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--muted)', fontSize: '18px', top: '4px', right: '8px' },
  '.cm-tooltip': { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--border)' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--error)' },
});

/** What the view shows: the document as JSON (editable), or its TS or C# file as saving writes it (read-only). */
export type Shown = 'json' | 'ts' | 'cs';

/** The language extensions for what's shown: JSON also gets a linter that underlines where the parser stops. */
export function languageFor(shown: Shown) {
  if (shown === 'ts') return [javascript({ typescript: true })];
  if (shown === 'cs') return [StreamLanguage.define(csharp)];
  return [json(), linter(jsonParseLinter(), { delay: 300 })];
}

/** Marks the transactions that bring the store's text in, so they aren't sent back to it as edits. */
export const fromStore = Annotation.define<boolean>();

/** The change from `before` to `after` without what they share at the start and end, so the view keeps its place. */
export function minimalChange(before: string, after: string): ChangeSpec {
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/** The extensions in the view's read-only compartment, switched without recreating the editor. */
export function readOnlyExtensions(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly)];
}

/** A node of the syntax tree (@lezer/common's, which this project doesn't depend on directly). */
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** A foldable object or array: its range, and where it is (see foldPath). */
export interface FoldTarget {
  from: number;
  to: number;
  path: string;
}

/**
 * Every foldable range in the text, with its path. Folding comes from the syntax tree, which the editor parses only as
 * far as it has needed to (about the part shown), so the whole text is parsed here first and that tree is walked.
 * (CodeMirror's `foldable` reads the editor's stored tree, which that parse doesn't update: in a long file everything
 * below the first screens stayed open.) Like `foldable`, one range per line, the outermost one starting there. C# (a
 * legacy mode) has no folding, so it has none.
 */
export function foldTargets(state: EditorState): FoldTarget[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  if (!tree) return [];
  const { doc } = state;
  const targets: FoldTarget[] = [];
  const foldedLines = new Set<number>();
  tree.iterate({
    enter: (node) => {
      const range = node.type.prop(foldNodeProp)?.(node.node, state);
      if (!range || range.to <= range.from) return;
      const line = doc.lineAt(range.from);
      if (range.to <= line.to || foldedLines.has(line.number)) return; // on one line, or a range already starts there
      foldedLines.add(line.number);
      targets.push({ from: range.from, to: range.to, path: foldPath(state, node.node) });
    },
  });
  return targets;
}

/** Punctuation and comments between an array's items, which don't count as items. */
const NOT_ITEMS = new Set(['[', ']', ',', 'LineComment', 'BlockComment']);

/**
 * Where an object or array is, as JSON: its keys and array positions from the outside in (`["Customer","properties"]`,
 * `["Customer","rules",0]`), and in a TS file the constant it's in first (`["adminMetadata","Customer"]`). Unlike a
 * position, edits elsewhere don't change it, so it finds the same object when the document opens again. Works on the
 * JSON and the JavaScript/TypeScript syntax trees.
 */
export function foldPath(state: EditorState, node: SyntaxNode): string {
  const path: (string | number)[] = [];
  for (let n = node; n.parent; n = n.parent) {
    const parent = n.parent;
    if (parent.name === 'Property') {
      const key = parent.firstChild;
      if (key && key.from !== n.from) path.unshift(keyName(state.sliceDoc(key.from, key.to)));
    } else if (parent.name === 'Array' || parent.name === 'ArrayExpression') {
      let index = 0;
      for (let s = n.prevSibling; s; s = s.prevSibling) if (!NOT_ITEMS.has(s.name)) index++;
      path.unshift(index);
    } else if (parent.name === 'VariableDeclaration') {
      const name = parent.getChild('VariableDefinition');
      if (name) path.unshift(state.sliceDoc(name.from, name.to));
    }
  }
  return JSON.stringify(path);
}

/** A key as written ("a", 'a' or a), without its quotes; JSON's escapes are read. */
function keyName(text: string): string {
  if (/^".*"$/s.test(text)) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  return /^'.*'$/s.test(text) ? text.slice(1, -1) : text;
}

/**
 * Collapse all: the effects that fold every foldable range, nested ones too, so unfolding an object shows its own
 * objects and arrays folded. The JSON's outermost object stays open, so its keys show rather than a single `{…}`.
 * CodeMirror's own foldAll folds only the outermost ranges.
 */
export function foldEverything(state: EditorState): StateEffect<unknown>[] {
  const { doc } = state;
  const outermost = (t: FoldTarget) => doc.sliceString(0, t.from).trim().length === 1 && doc.sliceString(t.to).trim().length === 1;
  return foldTargets(state)
    .filter((t) => !outermost(t))
    .map((t) => foldEffect.of({ from: t.from, to: t.to }));
}

/** The paths of what's folded now, to save; sorted, so the same folds save the same. */
export function foldedPaths(state: EditorState): string[] {
  const folded = new Set<string>();
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    folded.add(`${from}:${to}`);
  });
  if (!folded.size) return [];
  return [...new Set(foldTargets(state).filter((t) => folded.has(`${t.from}:${t.to}`)).map((t) => t.path))].sort();
}

/** The effects that fold again what was saved (by path); what's no longer there is left out. */
export function refoldEffects(state: EditorState, paths: readonly string[]): StateEffect<unknown>[] {
  const wanted = new Set(paths);
  return foldTargets(state)
    .filter((t) => wanted.has(t.path))
    .map((t) => foldEffect.of({ from: t.from, to: t.to }));
}

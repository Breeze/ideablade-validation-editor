import { codeFolding, foldedRanges } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { foldEverything, languageFor } from './json-view-codemirror';

/** The text of each folded range after Collapse all, sorted. */
function collapsed(text: string, shown: 'json' | 'ts' | 'cs' = 'json'): string[] {
  let state = EditorState.create({ doc: text, extensions: [codeFolding(), ...languageFor(shown)] });
  state = state.update({ effects: foldEverything(state) }).state;
  const folded: string[] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => { folded.push(state.doc.sliceString(from, to).replace(/\s+/g, '')); });
  return folded.sort();
}

const json = JSON.stringify({ $schema: 'x', Customer: { properties: { name: { required: true, rules: [{ validator: 'email' }] } } }, Order: { properties: {} } }, null, 2);

describe('foldEverything (Collapse all)', () => {
  it('folds every object and array, nested ones too, but not the outermost', () => {
    expect(collapsed(json)).toEqual([
      '"properties":{"name":{"required":true,"rules":[{"validator":"email"}]}}',
      '"name":{"required":true,"rules":[{"validator":"email"}]}',
      '"required":true,"rules":[{"validator":"email"}]',
      '{"validator":"email"}',
      '"validator":"email"',
      '"properties":{}',
    ].sort());
  });

  it('folds a long JSON to the end, not only the part parsed so far', () => {
    // About 150 KB, as a large customer's metadata: the editor's own tree covers only the start of it.
    const models = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`Model${i}`, { properties: { name: { required: true, rules: [{ validator: 'email' }] } } }]));
    const folded = collapsed(JSON.stringify(models, null, 2));
    expect(folded).toHaveLength(400 * 5); // per model: its object, properties, name, rules and the rule
  });

  it('folds TypeScript, and nothing in C#, which has no folding', () => {
    expect(collapsed('export const m = {\n  A: {\n    b: 1,\n  },\n};\n', 'ts')).toEqual(['A:{b:1,},', 'b:1,']) // the map's object, and A's;
    expect(collapsed('class C {\n  void M() {\n  }\n}\n', 'cs')).toEqual([]);
  });
});

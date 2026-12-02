import { codeFolding, foldedRanges } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { foldEverything, foldTargets, foldedPaths, languageFor, refoldEffects } from './json-view-codemirror';

const create = (text: string, shown: 'json' | 'ts' | 'cs' = 'json') => EditorState.create({ doc: text, extensions: [codeFolding(), ...languageFor(shown)] });

/** The text of each folded range after Collapse all, sorted. */
function collapsed(text: string, shown: 'json' | 'ts' | 'cs' = 'json'): string[] {
  let state = create(text, shown);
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

describe('remembering folds by path', () => {
  it('names each object and array by its keys and array positions', () => {
    expect(foldTargets(create(json)).map((t) => t.path)).toEqual([
      '[]',
      '["Customer"]',
      '["Customer","properties"]',
      '["Customer","properties","name"]',
      '["Customer","properties","name","rules"]',
      '["Customer","properties","name","rules",0]',
      '["Order"]', // its "properties": {} is on one line: nothing to fold
    ]);
  });

  it('names them in a TS file after the constant they are in, with quoted and bare keys', () => {
    const ts = "import type { M } from 'x';\n\nexport const adminMetadata: M = {\n  'A-b': {\n    rules: [\n      1,\n      {\n        c: 2,\n      },\n    ],\n  },\n};\n";
    expect(foldTargets(create(ts, 'ts')).map((t) => t.path)).toEqual([
      '["adminMetadata"]',
      '["adminMetadata","A-b"]',
      '["adminMetadata","A-b","rules"]',
      '["adminMetadata","A-b","rules",1]',
    ]);
  });

  it('folds the same objects again after the text above them changed', () => {
    let state = create(json);
    const customer = foldTargets(state).find((t) => t.path === '["Customer","properties"]')!;
    const rule = foldTargets(state).find((t) => t.path === '["Customer","properties","name","rules",0]')!;
    state = state.update({ effects: refoldEffects(state, [customer.path, rule.path]) }).state;
    const saved = foldedPaths(state);
    expect(saved).toEqual(['["Customer","properties","name","rules",0]', '["Customer","properties"]']);

    // Opened again, with a model added before them: the same objects fold, at their new places.
    const edited = create(JSON.stringify({ Added: { properties: { x: {} } }, ...JSON.parse(json) }, null, 2));
    const refolded = edited.update({ effects: refoldEffects(edited, [...saved, '["Gone"]']) }).state;
    expect(foldedPaths(refolded)).toEqual(saved);
  });

  it('saves nothing when nothing is folded', () => {
    expect(foldedPaths(create(json))).toEqual([]);
  });
});

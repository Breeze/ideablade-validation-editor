import { javascriptLanguage } from '@codemirror/lang-javascript';
import { LanguageSupport, ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { durationRanges } from './expression-input-codemirror';

/** The durations the highlighter colours, as text. */
function durations(text: string): string[] {
  const state = EditorState.create({ doc: text, extensions: [new LanguageSupport(javascriptLanguage)] });
  ensureSyntaxTree(state, state.doc.length);
  return durationRanges(state).map(({ from, to }) => text.slice(from, to));
}

describe('durationHighlight', () => {
  it('finds each duration, a number and its unit together', () => {
    expect(durations('model.dateOfBirth + 18y <= model.hireDate')).toEqual(['18y']);
    expect(durations('model.a - 30d < model.b + 2M && model.c > new Date() - 90s')).toEqual(['30d', '2M', '90s']);
    expect(durations('model.a + 1_000d')).toEqual(['1_000d']);
  });

  it('leaves numbers, variables and strings alone', () => {
    expect(durations('model.a + 18 * y')).toEqual([]);
    expect(durations("model.a === '18y'")).toEqual([]);
    expect(durations('model.a + 18x')).toEqual([]);
    expect(durations('0x1d + 5')).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import tempHireMetadata from '../../samples/temphire.validation.metadata.json';
import type { JsonObject } from './doc';
import { isOldFormat, listNames, migrateMetadata, migrationMessage } from './migrate';

// Metadata in the format before IdeaBlade Validation 0.4.0 (`validators`, a rule's `name`), converted to the current
// one (`rules`, `validator`) when the editor opens it.

const migrate = (doc: unknown) => migrateMetadata(doc as JsonObject);

describe('converting metadata from the format before 0.4.0', () => {
  it('renames validators to rules in the global rules, a model type, a property and a group', () => {
    const old = {
      global: { validators: ['breeze'] },
      Order: {
        validators: [{ group: 'submit', validators: ['required'] }],
        properties: { number: { required: true, validators: ['integer'] } },
      },
    };
    const { doc, migrated, changes } = migrate(old);
    expect(migrated).toBe(true);
    expect(doc).toEqual({
      global: { rules: ['breeze'] },
      Order: {
        rules: [{ group: 'submit', rules: ['required'] }],
        properties: { number: { required: true, rules: ['integer'] } },
      },
    });
    expect(changes).toEqual([
      { path: ['global'], from: 'validators', to: 'rules' },
      { path: ['Order'], from: 'validators', to: 'rules' },
      { path: ['Order', 'rules', 0], from: 'validators', to: 'rules' },
      { path: ['Order', 'properties', 'number'], from: 'validators', to: 'rules' },
    ]);
  });

  it("renames a rule object's name to validator, and leaves bare validator names as they are", () => {
    const { doc, changes } = migrate({
      Person: { properties: { email: { validators: ['required', { name: 'email', id: 'EMAIL' }] } } },
    });
    expect(doc).toEqual({ Person: { properties: { email: { rules: ['required', { validator: 'email', id: 'EMAIL' }] } } } });
    expect(changes).toContainEqual({ path: ['Person', 'properties', 'email', 'rules', 1], from: 'name', to: 'validator' });
  });

  it('converts the rules of groups in global, model and property lists', () => {
    const { doc } = migrate({
      global: { validators: [{ group: 'audit', validators: [{ name: 'expression', context: { expression: 'true' } }] }] },
      A: { properties: { a: { validators: [{ group: 'submit', $comment: 'On submit', validators: [{ name: 'required' }] }] } } },
    });
    expect(doc).toEqual({
      global: { rules: [{ group: 'audit', rules: [{ validator: 'expression', context: { expression: 'true' } }] }] },
      A: { properties: { a: { rules: [{ group: 'submit', $comment: 'On submit', rules: [{ validator: 'required' }] }] } } },
    });
  });

  it('keeps the order of the keys, with each renamed key where it was', () => {
    const { doc } = migrate({
      $schema: 'x',
      Order: { $comment: 'c', validators: [{ id: 'A', name: 'expression', context: {} }], extends: 'Base', properties: {} },
    });
    const order = doc['Order'] as JsonObject;
    expect(Object.keys(doc)).toEqual(['$schema', 'Order']);
    expect(Object.keys(order)).toEqual(['$comment', 'rules', 'extends', 'properties']);
    expect(Object.keys((order['rules'] as JsonObject[])[0])).toEqual(['id', 'validator', 'context']);
  });

  it("leaves name inside context alone, and every key that isn't a rule list or a rule's validator", () => {
    const old = {
      $comment: ['validators', 'name'],
      Customer: {
        $comment: 'Has a property called name and one called validators',
        validators: [{ name: 'unique', context: { name: 'kept', validators: ['kept'], messageTemplate: '%name%' } }],
        properties: {
          name: { displayName: 'name', validators: [{ name: 'required', $comment: 'name' }] },
          validators: { required: true },
        },
      },
    };
    const { doc } = migrate(old);
    expect(doc).toEqual({
      $comment: ['validators', 'name'],
      Customer: {
        $comment: 'Has a property called name and one called validators',
        rules: [{ validator: 'unique', context: { name: 'kept', validators: ['kept'], messageTemplate: '%name%' } }],
        properties: {
          name: { displayName: 'name', rules: [{ validator: 'required', $comment: 'name' }] },
          validators: { required: true },
        },
      },
    });
  });

  it("doesn't take a model type called validators for a rule list", () => {
    const old = { validators: { properties: { a: { required: true } } } };
    expect(migrate(old)).toEqual({ doc: old, migrated: false, changes: [] });
  });

  it('converts metadata that mixes the old and the new format', () => {
    const { doc, migrated, changes } = migrate({
      global: { rules: ['breeze'] },
      A: { rules: [{ name: 'expression', context: { expression: 'true' } }, { validator: 'required' }] },
      B: { properties: { b: { validators: ['email'] } } },
    });
    expect(migrated).toBe(true);
    expect(doc).toEqual({
      global: { rules: ['breeze'] },
      A: { rules: [{ validator: 'expression', context: { expression: 'true' } }, { validator: 'required' }] },
      B: { properties: { b: { rules: ['email'] } } },
    });
    expect(changes.map((c) => c.from)).toEqual(['name', 'validators']);
  });

  it('joins a validators list into rules when an entry has both, in the order of the keys', () => {
    const { doc } = migrate({ A: { rules: ['required'], displayName: 'A', validators: [{ name: 'email' }] } });
    expect(doc).toEqual({ A: { rules: ['required', { validator: 'email' }], displayName: 'A' } });
  });

  it("leaves a rule that has validator alone, even with a name (the schema check reports the name)", () => {
    const old = { A: { rules: [{ validator: 'email', name: 'x' }] } };
    expect(migrate(old).migrated).toBe(false);
  });

  it('returns metadata in the current format unchanged, as the same object', () => {
    const current = tempHireMetadata as unknown as JsonObject;
    const result = migrateMetadata(current);
    expect(result.migrated).toBe(false);
    expect(result.doc).toBe(current);
    expect(result.changes).toEqual([]);
    expect(isOldFormat(current)).toBe(false);
  });

  it('is idempotent, and leaves the object it was given unchanged', () => {
    const old = { global: { validators: ['breeze'] }, A: { properties: { a: { validators: [{ name: 'email' }] } } }, B: { properties: {} } };
    const copy = structuredClone(old);
    const once = migrate(old);
    expect(old).toEqual(copy);
    expect(isOldFormat(old as unknown as JsonObject)).toBe(true);
    const twice = migrateMetadata(once.doc);
    expect(twice.migrated).toBe(false);
    expect(twice.doc).toBe(once.doc);
    // What needed no change is shared, not copied.
    expect(once.doc['B']).toBe(old.B);
  });

  it('converts TempHire metadata as it was before 0.4.0 back into the sample', () => {
    // The sample as it was: every rules a validators, every validator a name.
    const old = JSON.parse(JSON.stringify(tempHireMetadata).replace(/"rules":/g, '"validators":').replace(/"validator":/g, '"name":'));
    expect(migrate(old).doc).toEqual(tempHireMetadata);
  });
});

describe('the message about converted files', () => {
  it('lists the files', () => {
    expect(listNames(['a.json'])).toBe('a.json');
    expect(listNames(['a.json', 'b.ts'])).toBe('a.json and b.ts');
    expect(listNames(['a.json', 'b.ts', 'C.cs'])).toBe('a.json, b.ts and C.cs');
  });

  it('says what changed and that they need saving', () => {
    expect(migrationMessage(['a.json'])).toBe(
      "a.json was in the metadata format before IdeaBlade Validation 0.4.0 and has been converted. 'validators' is now 'rules', " +
        "and in each rule 'name' is now 'validator'. It's not saved yet: save it to keep the new format, which the library needs from 0.4.0 on.",
    );
    expect(migrationMessage(['a.json', 'b.ts'])).toBe(
      '2 files were in the metadata format before IdeaBlade Validation 0.4.0 and have been converted: a.json and b.ts. ' +
        "'validators' is now 'rules', and in each rule 'name' is now 'validator'. They're not saved yet: save them to keep the new format, which the library needs from 0.4.0 on.",
    );
  });
});

import { describe, expect, it } from 'vitest';

import breezeMetadata from '../../samples/temphire.breeze-metadata.json';
import tempHireMetadata from '../../samples/temphire.validation.metadata.json';
import { checkDocument, checkRegexFlags, serverUnsupported } from './check';
import { type CompletionEnv, type ExpressionSite, complete, typeFromText } from './completion';
import { insertCsMetadata, newCsMetadataFile, pascalCaseFromFile, readCsMetadata, removeCsMetadata, writeCsMetadata } from './cs-metadata';
import { type Json, type MetadataDoc, type RuleEntry, groupNames, lineOfPath, mergeDocs, moveRuleTo, setIn, stringify } from './doc';
import { checkExpressionTypes } from './expression-types';
import { mergeMaps, mergeModel } from './merge';
import { COMMON_PATTERNS, analyzeRegex, regexTestKey, regexTestsMove, splitPattern, testSamples } from './regex';
import { matchesWords, propertyText, ruleText, searchWords } from './rule-search';
import { type SourceFunction, appFunctions, buildCatalog, camelCase, parseBreeze, parseCSharp, parseCSharpApp, parseSource, valueKind } from './sources';
import { runTest } from './tester';

const options = { camelCase: true };
const breezeSource = parseSource('temphire.breeze-metadata.json', JSON.stringify(breezeMetadata), options);
const catalog = buildCatalog([breezeSource]);
const doc = tempHireMetadata as unknown as MetadataDoc;
const errors = (d: MetadataDoc, custom: string[] = []) =>
  checkDocument(d, { customValidators: custom, catalog }).filter((i) => i.severity === 'error');

describe('expression types', () => {
  const env: CompletionEnv = { doc, catalog, functions: [{ name: 'today', params: [], returns: 'Date' }] };
  const onProperty = (propertyName: string, kind: ExpressionSite['kind'] = 'expression'): ExpressionSite => ({ kind, modelType: 'StaffingResource', propertyName });
  const check = (expression: string, site: ExpressionSite = onProperty('lastName')) => checkExpressionTypes(expression, site, env);
  const severities = (expression: string, site?: ExpressionSite) => check(expression, site).map((i) => i.severity);

  it('reports a duration with anything but a date as an error', () => {
    const issues = check('value + 18y < today()');
    expect(issues).toEqual([{ severity: 'error', message: expect.stringContaining("Can't add a duration (18y) to value (StaffingResource.lastName), which is text") }]);
    expect(severities('value - 1d', onProperty('rowVersion'))).toEqual(['error']);
    expect(severities('18y + 2d')).toEqual(['error']);
    expect(severities('model.dateOfBirth < 18y')).toEqual(['error']);
    expect(severities('-18y')).toEqual(['error']);
    expect(severities('18y - model.dateOfBirth')).toEqual(['error']);
  });

  it('accepts dates with durations, and values it knows nothing about', () => {
    expect(check('value + 18y <= model.hireDate', onProperty('dateOfBirth'))).toEqual([]);
    expect(check('18y + model.dateOfBirth <= today() && new Date() - 30d < model.hireDate')).toEqual([]);
    expect(check('model.dateOfBirth < Date.now()')).toEqual([]);
    expect(check('context.minValue + 1d < value', onProperty('hireDate'))).toEqual([]); // a rule setting: any
    expect(check('value + 18y < today()', { kind: 'expression' })).toEqual([]); // a global rule: value is any
  });

  it('warns about comparing different kinds of values', () => {
    expect(check("value == 'Hello World'", onProperty('rowVersion'))).toEqual([{ severity: 'warning', message: expect.stringContaining('value (StaffingResource.rowVersion) is a number') }]);
    expect(check("value === 'Hello'", onProperty('rowVersion'))[0].message).toContain('always false');
    expect(severities('model.lastName < model.rowVersion')).toEqual(['warning']);
    expect(severities('model.hireDate === model.dateOfBirth')).toEqual(['warning']);
    expect(severities('model.hireDate + 1')).toEqual(['warning']);
    expect(severities('value * 2')).toEqual(['warning']);
    expect(check("value === null || value.length > 2 && value !== 'x'")).toEqual([]);
    expect(check('model.hireDate - model.dateOfBirth > 1000')).toEqual([]);
  });

  it('knows the methods each type may call', () => {
    expect(severities('value.toUpperCase()', onProperty('rowVersion'))).toEqual(['error']);
    expect(severities('Math.random() > 0.5')).toEqual(['error']);
    expect(severities('Date() > 0')).toEqual(['error']);
    expect(severities('value.lenght > 2')).toEqual(['warning']);
    expect(severities('model.lastNmae.length > 2')).toEqual(['warning']);
    expect(check("value.trim().toLowerCase().startsWith('a') && model.firstName.length < 30 && Number(value) > 0")).toEqual([]);
    expect(check('model.addresses.some(a => a.city.length > 0)', onProperty('lastName', 'ruleCondition'))).toEqual([]);
    expect(severities('model.addresses.some(a => a.city + 1d)')).toEqual(['error']);
  });

  it("warns about names that aren't in scope", () => {
    const withoutFunctions = checkExpressionTypes('value + 18y < today', onProperty('dateOfBirth'), { ...env, functions: [] });
    expect(withoutFunctions).toEqual([{ severity: 'warning', message: expect.stringContaining("'today' is not in scope") }]);
    expect(check('value + 18y < today', onProperty('dateOfBirth'))).toEqual([{ severity: 'warning', message: expect.stringContaining("'today' is a function") }]);
    expect(check("typeof today === 'undefined' && isClient")).toEqual([]);
    expect(severities('entityInfos.length > 0', { kind: 'modelCondition', modelType: 'StaffingResource' })).toEqual([]);
  });

  it('finds the error in the rule from the report, with its place in the document', () => {
    const changed = setIn(doc, ['StaffingResource', 'properties', 'lastName', 'rules'], [{ validator: 'expression', context: { expression: 'value + 18y < today' } }]) as MetadataDoc;
    const issues = checkDocument(changed, { customValidators: [], catalog }).filter((i) => i.path.join('/') === 'StaffingResource/properties/lastName/rules/0/context/expression');
    expect(issues.map((i) => i.severity).sort()).toEqual(['error', 'warning']);
    expect(issues.find((i) => i.severity === 'error')?.message).toMatch(/^The expression: Can't add a duration \(18y\) to value/);
  });

  it('finds nothing wrong in the TempHire sample', () => {
    expect(checkDocument(doc, { customValidators: [], catalog }).filter((i) => /^The (expression|condition):/.test(i.message))).toEqual([]);
  });
});

describe('model sources', () => {
  it('reads Breeze metadata, with camelCase client names', () => {
    expect(breezeSource.error).toBeUndefined();
    const resource = catalog.get('StaffingResource')!;
    expect(resource.kinds).toEqual(['entity']);
    expect(resource.properties.map((p) => p.name)).toEqual(expect.arrayContaining(['id', 'firstName', 'lastName']));
    expect(resource.properties.find((p) => p.name === 'addresses')?.navigation).toBe(true);
  });

  it('reads Breeze metadata delivered as a JSON string', () => {
    expect(parseBreeze(JSON.stringify(JSON.stringify(breezeMetadata)), options).length).toBe(breezeSource.models.length);
  });

  it('camel-cases like Breeze', () => {
    expect(camelCase('FirstName')).toBe('firstName');
    expect(camelCase('ID')).toBe('id');
    expect(camelCase('URLPath')).toBe('urlPath');
  });

  it('reads C# classes and records', () => {
    const models = parseCSharp(
      `namespace X;
      public class SignInModel : BaseModel
      {
          [Required, StringLength(100)]
          public string UserName { get; set; }
          public string? ReturnUrl { get; init; } // "{ not a brace"
          public List<SampleUser> SampleUsers { get; } = [];
          private string Secret { get; set; }
          public static int Count { get; set; }
          public string Shout() => UserName.ToUpper();
          private sealed class Nested { public int Hidden { get; set; } }
      }
      public record SampleUser(string UserName, string Role, int? Age = null);
      public abstract class BaseModel { public Guid Id { get; set; } }`,
      options,
    );
    const signIn = models.find((m) => m.name === 'SignInModel')!;
    expect(signIn.properties.map((p) => p.name)).toEqual(['userName', 'returnUrl', 'sampleUsers']);
    expect(signIn.properties[0].maxLength).toBe(100);
    expect(signIn.base).toBe('BaseModel');
    expect(models.find((m) => m.name === 'SampleUser')!.properties.map((p) => `${p.name}:${p.type}`)).toEqual([
      'userName:string',
      'role:string',
      'age:int?',
    ]);
    const merged = buildCatalog([{ path: 'a.cs', kind: 'cs', models, loadedAt: 0 }]);
    expect(merged.get('SignInModel')!.properties.map((p) => p.name)).toContain('id');
  });
});

describe('checks', () => {
  it("accepts TempHire's metadata", () => {
    expect(errors(doc)).toEqual([]);
  });

  it('reports schema errors with their location', () => {
    const issues = errors(setIn(doc, ['Address', 'properties', 'city', 'maxLength'], 'ten') as MetadataDoc);
    expect(issues).toContainEqual(expect.objectContaining({ origin: 'schema', path: ['Address', 'properties', 'city', 'maxLength'] }));
  });

  it('reports a group without a name, as a new group starts', () => {
    const changed = setIn(doc, ['Address', 'rules'], [{ group: '', rules: [] }]) as MetadataDoc;
    expect(errors(changed)).toContainEqual(expect.objectContaining({ path: ['Address', 'rules', 0, 'group'], message: 'A group needs a name.' }));
  });

  it('reports unknown validators, unless they are registered as custom ones', () => {
    const changed = setIn(doc, ['Address', 'rules'], ['loginAvailable']) as MetadataDoc;
    expect(errors(changed).map((i) => i.message)).toContainEqual(expect.stringContaining("Unknown validator 'loginAvailable'"));
    expect(errors(changed, ['loginAvailable'])).toEqual([]);
  });

  it("reports expressions that don't parse", () => {
    const changed = setIn(doc, ['StaffingResource', 'rules', 0, 'context', 'expression'], 'model.x = 1') as MetadataDoc;
    expect(errors(changed)).toContainEqual(
      expect.objectContaining({ path: ['StaffingResource', 'rules', 0, 'context', 'expression'], origin: 'library' }),
    );
  });

  it('reports duplicate error keys, as the library does', () => {
    const changed = setIn(doc, ['StaffingResource', 'rules', 1, 'id'], 'ADDRESS_REQUIRED') as MetadataDoc;
    const messages = errors(changed).map((i) => i.message);
    expect(messages).toContainEqual(expect.stringContaining("'expression_ADDRESS_REQUIRED'"));
  });

  it("reports a 'from' that neither the metadata nor the sources know", () => {
    const view = { ...doc, ResourceName: { properties: { firstName: { from: 'StaffingResource' }, nickname: { from: 'Nobody' } } } };
    const issues = checkDocument(view, { customValidators: [], catalog });
    expect(issues.filter((i) => i.severity === 'error').map((i) => i.path)).toEqual([['ResourceName', 'properties', 'nickname', 'from']]);
  });

  it("explains a bare type in 'from' whose type has no property of that name", () => {
    const view = { ...doc, ResourceName: { properties: { nickname: { from: 'StaffingResource' }, alias: { from: 'StaffingResource.firstName' } } } };
    const errors = checkDocument(view, { customValidators: [], catalog }).filter((i) => i.severity === 'error');
    expect(errors.map((i) => i.path)).toEqual([['ResourceName', 'properties', 'nickname', 'from']]);
    expect(errors[0].message).toContain("'StaffingResource' has no property 'nickname': 'from' with only a type takes that type's property of the same name");
  });

  it("warns about a 'from' whose property holds another kind of value", () => {
    const view = setIn(
      setIn(setIn(doc, ['StaffingResource', 'properties', 'firstName', 'from'], 'Address.primary'), ['StaffingResource', 'properties', 'middleName'], { from: 'Address.city' }),
      ['StaffingResource', 'properties', 'hireDate'],
      { from: 'Address.created' },
    ) as MetadataDoc;
    const warnings = checkDocument(view, { customValidators: [], catalog }).filter((i) => i.path.at(-1) === 'from');
    expect(warnings.map((i) => [i.severity, i.path.join('.')])).toEqual([['warning', 'StaffingResource.properties.firstName.from']]);
    expect(warnings[0].message).toBe(
      "'StaffingResource.firstName' is text (String), but 'Address.primary' is true/false (Boolean): its rules are most likely meant for something else.",
    );
  });

  it('tells the kind of value from Breeze, TypeScript and C# types', () => {
    expect(['String', 'string', 'string | null', 'Guid', 'string?'].map(valueKind)).toEqual(['text', 'text', 'text', 'text', 'text']);
    expect(['Int32', 'number', 'int?', 'decimal', 'System.Double'].map(valueKind)).toEqual(['number', 'number', 'number', 'number', 'number']);
    expect(['Boolean', 'bool', 'boolean | undefined'].map(valueKind)).toEqual(['true/false', 'true/false', 'true/false']);
    expect(['DateTime', 'Date', 'DateTimeOffset?'].map(valueKind)).toEqual(['date', 'date', 'date']);
    // Not compared: models, arrays, unions of kinds, enums.
    expect(['Address', 'string[]', 'string | number', 'Status', undefined].map(valueKind)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('warns about properties the model sources do not have', () => {
    const changed = setIn(doc, ['Address', 'properties', 'zip'], { required: true }) as MetadataDoc;
    const warnings = checkDocument(changed, { customValidators: [], catalog }).filter((i) => i.severity === 'warning');
    expect(warnings.map((i) => i.path)).toContainEqual(['Address', 'properties', 'zip']);
  });
});

describe('tester', () => {
  it('validates a sample with the real service', () => {
    const result = runTest([doc], 'Address', '{ "zipcode": "ABC", "city": "x" }', '', [], catalog);
    expect(result.failure).toBeUndefined();
    expect(result.errors!.map((e) => e.key)).toContain('zipCode_zipcode');
  });

  it('runs store() expressions against the given store', () => {
    const sample = '{ "id": 1 }';
    const withoutAddress = runTest([doc], 'StaffingResource', sample, '{}', [], catalog);
    const withAddress = runTest([doc], 'StaffingResource', sample, '{ "Address": [{ "staffingResourceId": 1 }] }', [], catalog);
    expect(withoutAddress.errors!.map((e) => e.id)).toContain('ADDRESS_REQUIRED');
    expect(withAddress.errors!.map((e) => e.id)).not.toContain('ADDRESS_REQUIRED');
  });

  describe("with the application's expression functions", () => {
    // isUnique as TempHire has it, the way electron/typescript/app-validators.ts passes it on.
    const isUnique: SourceFunction = {
      name: 'isUnique',
      code: '((source, selector) => (source.map(selector || ((item) => item)).every((value, index, array) => array.indexOf(value) === index)))',
    };
    const rule = (expression: string, more = {}) => ({ validator: 'expression', id: 'RULE', ...more, context: { expression, messageTemplate: 'x' } });
    const run = (rules: unknown[], functions: SourceFunction[], store = '') => {
      const result = runTest([{ Person: { rules } } as unknown as MetadataDoc], 'Person', '{ "id": 1 }', store, [], catalog, functions);
      expect(result.failure).toBeUndefined();
      return { ids: result.errors!.map((e) => e.id), notRun: result.notRun!.map((f) => f.name) };
    };
    const typesDiffer = rule("isUnique(store('Address').filter(a => a.personId === model.id), a => a.type)");

    it('runs them: no error without entities or with different ones, an error for two that are the same', () => {
      expect(run([typesDiffer], [isUnique])).toEqual({ ids: [], notRun: [] });
      const store = (...types: number[]) => JSON.stringify({ Address: types.map((type) => ({ personId: 1, type })) });
      expect(run([typesDiffer], [isUnique], store(1, 2))).toEqual({ ids: [], notRun: [] });
      expect(run([typesDiffer], [isUnique], store(1, 1))).toEqual({ ids: ['RULE'], notRun: [] });
    });

    it("leaves out rules and conditions that use one it can't run, and says which", () => {
      const notRunnable: SourceFunction[] = [
        { name: 'isUnique' }, // C#, or with statements
        { name: 'isUnique', code: '((items) => (helper(items)))' },
        { name: 'isUnique', code: '((items) => (items.sort()))' },
        { name: 'isUnique', code: '((...items) => (true))' },
      ];
      for (const f of notRunnable) {
        expect(run([typesDiffer], [f]), f.code).toEqual({ ids: [], notRun: ['isUnique'] });
        expect(run([rule('false', { condition: 'isUnique([1])' })], [f]), f.code).toEqual({ ids: [], notRun: ['isUnique'] });
        expect(run([rule('false')], [f]), f.code).toEqual({ ids: ['RULE'], notRun: [] });
      }
    });

    it('reports a rule that fails in the application too', () => {
      expect(run([rule('isUnique(null)')], [isUnique])).toEqual({ ids: ['RULE'], notRun: [] });
      expect(run([rule('isUnique([1], a => a.b.c)')], [isUnique])).toEqual({ ids: ['RULE'], notRun: [] });
      expect(run([rule('isUnknown([])')], [isUnique])).toEqual({ ids: ['RULE'], notRun: [] });
    });

    it('takes the code from the client when the server has the function too', () => {
      const source = { kind: 'ts' as const, models: [], loadedAt: 0 };
      const functions = appFunctions([
        { ...source, path: 'a.cs', functions: [{ name: 'isUnique' }] },
        { ...source, path: 'b.ts', functions: [isUnique] },
      ]);
      expect(functions).toEqual([expect.objectContaining({ sourceFile: 'a.cs', code: isUnique.code })]);
    });
  });
});

describe('doc helpers', () => {
  it('finds the line of a path in the formatted JSON', () => {
    const text = stringify({ A: { rules: ['x', { validator: 'y' }] } });
    expect(text.split('\n')[lineOfPath(text, ['A', 'rules', 1])! - 1].trim()).toBe('{');
  });
});

describe('moving rules into and out of groups', () => {
  const rules: RuleEntry[] = ['a', { group: 'g1', rules: ['x', 'y'] }, 'b', { group: 'g2', rules: [] }];

  it('moves a rule into a group, before an entry or at its end', () => {
    expect(moveRuleTo(rules, { index: 0 }, { group: 1, index: 1 })).toEqual([{ group: 'g1', rules: ['x', 'a', 'y'] }, 'b', { group: 'g2', rules: [] }]);
    expect(moveRuleTo(rules, { index: 2 }, { group: 3, index: 0 })).toEqual(['a', { group: 'g1', rules: ['x', 'y'] }, { group: 'g2', rules: ['b'] }]);
    // A rule after the group: the group's index doesn't change.
    expect(moveRuleTo(rules, { index: 2 }, { group: 1, index: 2 })).toEqual(['a', { group: 'g1', rules: ['x', 'y', 'b'] }, { group: 'g2', rules: [] }]);
  });

  it('moves a rule out of a group, and from one group to another', () => {
    expect(moveRuleTo(rules, { group: 1, index: 0 }, { index: 2 })).toEqual(['a', { group: 'g1', rules: ['y'] }, 'x', 'b', { group: 'g2', rules: [] }]);
    expect(moveRuleTo(rules, { group: 1, index: 1 }, { index: 0 })).toEqual(['y', 'a', { group: 'g1', rules: ['x'] }, 'b', { group: 'g2', rules: [] }]);
    expect(moveRuleTo(rules, { group: 1, index: 1 }, { group: 3, index: 0 })).toEqual(['a', { group: 'g1', rules: ['x'] }, 'b', { group: 'g2', rules: ['y'] }]);
  });

  it('moves a rule within a list, counting the position as it was before the move', () => {
    expect(moveRuleTo(rules, { index: 0 }, { index: 3 })).toEqual([{ group: 'g1', rules: ['x', 'y'] }, 'b', 'a', { group: 'g2', rules: [] }]);
    expect(moveRuleTo(rules, { group: 1, index: 0 }, { group: 1, index: 2 })).toEqual(['a', { group: 'g1', rules: ['y', 'x'] }, 'b', { group: 'g2', rules: [] }]);
  });

  it('leaves the list alone for a group, a missing rule or a target that is no group, and never changes the original', () => {
    const before = structuredClone(rules);
    expect(moveRuleTo(rules, { index: 1 }, { group: 3, index: 0 })).toEqual(rules);
    expect(moveRuleTo(rules, { index: 9 }, { index: 0 })).toEqual(rules);
    expect(moveRuleTo(rules, { index: 0 }, { group: 2, index: 0 })).toEqual(rules);
    moveRuleTo(rules, { group: 1, index: 0 }, { group: 3, index: 0 });
    expect(rules).toEqual(before);
  });

  it("takes a pattern rule's values to try along to its new group, copying them while another rule shares the key", () => {
    const pattern = { validator: 'pattern', context: { expression: '^a' } };
    const property: RuleEntry[] = [pattern, { group: 'submit', rules: [] }];
    expect(regexTestsMove(property, { index: 0 }, { group: 1, index: 0 }, 'Order', 'code')).toEqual({ from: 'Order.code', to: 'Order.code@submit', copy: false });
    const shared: RuleEntry[] = [pattern, { ...pattern }, { group: 'submit', rules: [] }];
    expect(regexTestsMove(shared, { index: 0 }, { group: 2, index: 0 }, 'Order', 'code')?.copy).toBe(true);
    const model: RuleEntry[] = [{ group: 'a', rules: [{ ...pattern, id: 'P' }] }, { group: 'b', rules: [] }];
    expect(regexTestsMove(model, { group: 0, index: 0 }, { group: 1, index: 0 }, 'Order', undefined)).toEqual({ from: 'Order@a#P', to: 'Order@b#P', copy: false });
    expect(regexTestsMove(property, { index: 0 }, { index: 2 }, 'Order', 'code')).toBeUndefined();
  });

  it('lists the group names of all maps, with the model types that use them, for the group name field', () => {
    const a = {
      global: { rules: [{ group: 'submit', rules: [] }] },
      Order: { rules: [{ group: 'submit', rules: [] }], properties: { code: { rules: ['required', { group: 'hire', rules: [] }] } } },
    } as unknown as MetadataDoc;
    const b = { Customer: { properties: { email: { rules: [{ group: 'submit', rules: [] }, { group: '', rules: [] }] } } } } as unknown as MetadataDoc;
    expect(groupNames([a, b])).toEqual([
      { name: 'hire', usedIn: ['Order'], count: 1 },
      { name: 'submit', usedIn: ['global', 'Customer', 'Order'], count: 3 },
    ]);
  });

  it('reports the duplicate key a move causes', () => {
    const rules: RuleEntry[] = ['required', { group: 'submit', rules: ['required'] }];
    const grouped = { A: { properties: { a: { rules } } } } as unknown as MetadataDoc;
    expect(errors(grouped)).toEqual([]);
    const moved = setIn(grouped, ['A', 'properties', 'a', 'rules'], moveRuleTo(rules, { group: 1, index: 0 }, { index: 1 }) as Json) as MetadataDoc;
    expect(errors(moved).map((i) => i.message)).toContainEqual(expect.stringMatching(/required_a/));
  });
});

describe('expression completion', () => {
  const env = { doc, catalog, functions: [{ name: 'isWeekend', params: ['d: Date'], returns: 'boolean', sourceFile: 'scope.ts' }] };
  const names = (text: string, site: Parameters<typeof complete>[2], pos = text.length) =>
    complete(text, pos, site, env)?.options.map((o) => o.name) ?? [];
  const property = { kind: 'ruleCondition' as const, modelType: 'StaffingResource', propertyName: 'hireDate' };

  it('offers the variables of each kind of expression', () => {
    expect(names('', property)).toEqual(expect.arrayContaining(['model', 'value', 'context', 'isClient', 'store', 'isWeekend', 'Math']));
    const model = names('', { kind: 'modelCondition', modelType: 'StaffingResource' });
    expect(model).toEqual(expect.arrayContaining(['entityInfos', 'findEntity']));
    expect(model).not.toContain('value');
  });

  it("offers the model's properties, and members of their types", () => {
    expect(names('model.', property)).toEqual(expect.arrayContaining(['firstName', 'hireDate', 'addresses']));
    expect(names('model.firstName.', property)).toEqual(expect.arrayContaining(['length', 'trim', 'startsWith']));
    expect(names('value.', property)).toContain('getFullYear');
    expect(names('model.addresses.', property)).toEqual(expect.arrayContaining(['some', 'filter', 'length']));
  });

  it("knows store('Type') and callback parameters", () => {
    expect(names("store('Add", property)).toContain('Address');
    expect(names("store('Address').some(a => a.", property)).toEqual(expect.arrayContaining(['staffingResourceId', 'city']));
    expect(names('model.addresses.filter(x => x.city.', property)).toContain('toUpperCase');
  });

  describe("callbacks of the application's functions", () => {
    // As read from: isUnique: <T>(source: T[], selector?: (item: T, index: number) => unknown) => ...
    const isUnique = {
      name: 'isUnique',
      params: ['source: T[]', 'selector: (item: T, index: number) => unknown'],
      typeParams: ['T'],
      paramTypes: [{ type: 'T[]' }, { callback: ['T', 'number'] }],
    };
    const anyCity = { name: 'anyCity', params: ['test: (a: Address) => boolean'], paramTypes: [{ callback: ['Address'] }] };
    const same = { name: 'same', params: [], typeParams: ['T'], paramTypes: [{ type: 'T' }, { type: 'T' }, { callback: ['T'] }] };
    const untyped = { name: 'untyped', params: [], paramTypes: [{ type: 'unknown[]' }, { callback: ['unknown'] }] };
    const appEnv = { doc, catalog, functions: [isUnique, anyCity, same, untyped] };
    const offered = (text: string) => complete(text, text.length, property, appEnv)?.options.map((o) => o.name) ?? [];
    const issues = (text: string) => checkExpressionTypes(text, property, appEnv).map((i) => i.message);
    const addresses = "store('Address').filter(a => a.staffingResourceId === model.id && [1, 2].includes(3))";

    it('get their types from the declaration and the other arguments', () => {
      expect(offered(`isUnique(${addresses}, a => a.`)).toEqual(expect.arrayContaining(['addressTypeId', 'city']));
      expect(offered('!isUnique(model.addresses, (a, i) => a.city.')).toContain('toUpperCase');
      expect(offered('isUnique(model.addresses, (a, i) => i.')).toContain('toFixed');
      expect(offered('isUnique(model.addresses, a => ')).toContain('a');
      expect(offered('anyCity(a => a.')).toContain('city');
      expect(offered('model.addresses.some(a => isUnique(store("PhoneNumber"), p => p.')).toContain('phoneNumberTypeId');
    });

    it("get none where the declaration or the arguments don't say", () => {
      expect(offered('untyped(model.addresses, a => a.')).toEqual([]);
      expect(offered('untyped(model.addresses, a => ')).toContain('a');
      expect(offered('isUnique(context.other, a => a.')).toEqual([]);
      expect(offered('same(model.firstName, model.hireDate, x => x.')).toEqual([]);
      expect(offered('same(model.firstName, model.lastName, x => x.')).toContain('trim');
    });

    it('are checked against them', () => {
      expect(issues(`isUnique(${addresses}, a => a.addressTypeId)`)).toEqual([]);
      expect(issues(`isUnique(${addresses}, a => a.adressTypeId)`)).toEqual([expect.stringContaining("'Address' has no property 'adressTypeId'")]);
      expect(issues("store('Address').some(a => a.adressTypeId)")).toEqual([expect.stringContaining("'Address' has no property 'adressTypeId'")]);
      expect(issues("store('NotInTheSources').some(a => a.adressTypeId)")).toEqual([]);
      expect(issues('untyped(model.addresses, a => a.adressTypeId)')).toEqual([]);
    });
  });

  it('offers what the context always has, plus the rule settings', () => {
    const context = names('context.', { ...property, contextKeys: ['minValue'] });
    expect(context).toEqual(expect.arrayContaining(['model', 'modelType', 'propertyName', 'displayName', 'isServer', 'minValue']));
    expect(names('context.', { kind: 'ruleCondition', modelType: 'StaffingResource' })).toContain('propertyNames');
  });

  it('offers durations after a date and + or -', () => {
    expect(names('model.hireDate + 18', property)).toEqual(['18y', '18M', '18w', '18d', '18h', '18m', '18s']);
    expect(names('model.hireDate - 1d', property)).toContain('1d');
    expect(names('value -2', property)).toContain('2w');
    expect(names('new Date() + 3', property)).toContain('3M');
    expect(complete('model.hireDate + 18', 19, property, env)?.from).toBe(17);
    expect(names('model.firstName + 1', property)).not.toContain('1y');
    expect(names('model.hireDate * 1', property)).not.toContain('1y');
  });

  it('offers the globals, and nothing where an operator comes next', () => {
    expect(names('Math.', property)).toEqual(expect.arrayContaining(['max', 'round', 'PI']));
    expect(names('Date.', property)).toEqual(['now', 'parse', 'UTC']);
    expect(names('new Date().', property)).toContain('getTime');
    expect(complete('model ', 6, property, env)).toBeNull();
    expect(complete("'abc", 4, property, env)).toBeNull();
  });

  it('reads TypeScript and C# property types', () => {
    expect(typeFromText('string | null', catalog)).toEqual({ k: 'string' });
    expect(typeFromText('DateTime?', catalog)).toEqual({ k: 'date' });
    expect(typeFromText('List<Address>', catalog)).toEqual({ k: 'array', of: { k: 'model', name: 'Address' } });
    expect(typeFromText('Int32', catalog)).toEqual({ k: 'number' });
  });
});

describe("the app's validators and functions", () => {
  it('reads C# validators, the settings they read, and expression functions', () => {
    const { validators, functions } = parseCSharpApp(`
      /// <summary>A multiple of factor.</summary>
      public sealed class MultipleOfValidator : Validator
      {
          public MultipleOfValidator(string? group, ValidationContextBase? context)
              : base("multipleOf", group, WithMessage(context, "%displayName% must be a multiple of %factor%")) { }
          protected override bool ValidateCore(object? value, ValidatorFunctionContext context) =>
              value is null || Convert.ToDecimal(value) % context.GetValue<decimal>("factor") == 0
                  && !context.GetValue<bool>("strict") && context.GetValues<string>("excluded").Any() && context.GetValue<string>("displayName") != null;
      }
      public class LoginAvailable : AsyncValidator { public LoginAvailable(string? g, ValidationContextBase? c) : base("loginAvailable", g, c) { } }
      services.AddIdeaBladeValidation(v => v
          .AddValidators(new ValidatorFactory("multipleOf", (g, c) => new MultipleOfValidator(g, c)))
          .AddExpressionFunction("isWeekend", (Func<DateTime, bool>)(d => d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)));
    `);
    const multipleOf = validators.find((v) => v.name === 'multipleOf')!;
    expect(multipleOf).toMatchObject({ sync: true, async: false, defaultMessage: '%displayName% must be a multiple of %factor%', description: 'A multiple of factor.' });
    expect(multipleOf.settings).toEqual(['factor', 'strict', 'excluded']);
    expect(multipleOf.settingKinds).toEqual({ factor: 'number', strict: 'boolean', excluded: 'values' });
    expect(validators.find((v) => v.name === 'loginAvailable')).toMatchObject({ async: true, sync: false });
    expect(functions).toEqual([{ name: 'isWeekend', params: ['d: DateTime'], returns: 'bool', description: 'AddExpressionFunction' }]);
    // A validator class is not a model.
    expect(parseCSharp('public sealed class EvenValidator : Validator { public int Factor { get; set; } }', options)).toEqual([]);
  });

  it('counts them as known, and checks async against how they are registered', () => {
    const app = [{ name: 'loginAvailable', async: true, sync: false, settings: [], sourceFile: 'Login.cs' }];
    const changed = setIn(doc, ['Address', 'properties', 'city', 'rules'], ['loginAvailable']) as MetadataDoc;
    const issues = checkDocument(changed, { customValidators: ['loginAvailable'], catalog, appValidators: app }).filter((i) => i.severity === 'error');
    expect(issues.map((i) => i.message)).toEqual([expect.stringContaining('registered as an asynchronous validator')]);
  });

  it('know the type of value a C# validator works with, from what ValidateCore does with it', () => {
    const cls = (name: string, body: string) =>
      `public sealed class ${name}Validator : Validator { public ${name}Validator(string? g, ValidationContextBase? c) : base("${name}", g, c) { }
         protected override bool ValidateCore(object? value, ValidatorFunctionContext context) => ${body}; }`;
    const { validators } = parseCSharpApp(
      [
        cls('multipleOf', 'value is null || Convert.ToDecimal(value) % 2 == 0'),
        cls('shortText', 'value is not string s || s.Length < 5'),
        cls('weekday', 'value is null || ((DateTime)value).DayOfWeek != DayOfWeek.Sunday'),
        cls('words', "value?.ToString()?.Split(' ').Length < 10"),
        cls('present', 'value != null'),
      ].join('\n'),
    );
    expect(Object.fromEntries(validators.map((v) => [v.name, v.valueType]))).toEqual({
      multipleOf: 'number',
      shortText: 'string',
      weekday: 'DateTime',
      words: undefined,
      present: undefined,
    });
  });

  it("warns about a validator meant for another kind of value than the property's", () => {
    // Address.primary is a Boolean in TempHire's Breeze metadata, Address.city a String.
    const rules = (property: string, list: unknown[]) => setIn(doc, ['Address', 'properties', property, 'rules'], list as Json) as MetadataDoc;
    const app = [
      { name: 'multipleOf', async: false, sync: true, settings: [], sourceFile: 'app.ts', valueType: 'number' },
      { name: 'maxWords', async: false, sync: true, settings: [], sourceFile: 'app.ts' },
    ];
    const warnings = (changed: MetadataDoc) =>
      checkDocument(changed, { customValidators: ['multipleOf', 'maxWords'], catalog, appValidators: app })
        .filter((i) => i.severity === 'warning' && i.path[1] === 'properties')
        .map((i) => i.message);
    expect(warnings(rules('primary', ['pattern', 'required', 'compare']))).toEqual([
      "'pattern' is for text or numbers, but 'Address.primary' is true/false (Boolean): it most likely doesn't apply to it.",
    ]);
    expect(warnings(rules('primary', [{ validator: 'maxLength', context: { maxLength: 5 } }]))[0]).toContain("'maxLength' is for text");
    expect(warnings(rules('city', ['multipleOf', 'maxWords']))).toEqual([
      "'multipleOf' is for numbers, but 'Address.city' is text (String): it most likely doesn't apply to it.",
    ]);
    expect(warnings(rules('city', ['date']))).toEqual([expect.stringContaining("'date' accepts text only with allowString")]);
    expect(warnings(rules('city', [{ validator: 'date', context: { allowString: true } }, 'email', 'range']))).toEqual([]);
  });

  it("warns that 'required' ignores trim with allowEmptyString", () => {
    const required = (context: Json) => setIn(doc, ['Address', 'properties', 'city', 'rules'], [{ validator: 'required', context }]) as MetadataDoc;
    const warnings = (changed: MetadataDoc) => checkDocument(changed, { customValidators: [], catalog }).filter((i) => i.severity === 'warning' && i.path.includes('trim'));
    expect(warnings(required({ allowEmptyString: true, trim: true }))).toEqual([
      expect.objectContaining({ path: ['Address', 'properties', 'city', 'rules', 0, 'context', 'trim'], message: expect.stringContaining('trim has no effect') }),
    ]);
    expect(warnings(required({ allowEmptyString: true }))).toEqual([]);
    expect(warnings(required({ trim: true }))).toEqual([]);
    expect(errors(required({ allowEmptyString: true }))).toEqual([]);
  });

  it("warns that 'required' ignores trim and allowEmptyString on a property that isn't text", () => {
    // Address.primary is a Boolean in TempHire's Breeze metadata, Address.city a String.
    const required = (property: string, context: Json) =>
      setIn(doc, ['Address', 'properties', property, 'rules'], [{ validator: 'required', context }]) as MetadataDoc;
    const warnings = (changed: MetadataDoc) =>
      checkDocument(changed, { customValidators: [], catalog })
        .filter((i) => i.severity === 'warning' && i.path[1] === 'properties')
        .map((i) => ({ key: i.path.at(-1), message: i.message }));
    expect(warnings(required('primary', { trim: true }))).toEqual([
      { key: 'trim', message: "trim only applies to text, but 'Address.primary' is true/false (Boolean): it has no effect." },
    ]);
    expect(warnings(required('primary', { allowEmptyString: true }))).toEqual([
      { key: 'allowEmptyString', message: "allowEmptyString only applies to text, but 'Address.primary' is true/false (Boolean): it has no effect." },
    ]);
    expect(warnings(required('primary', { trim: false }))).toEqual([]);
    expect(warnings(required('city', { trim: true }))).toEqual([]);
    expect(errors(required('primary', { trim: true, allowEmptyString: true }))).toEqual([]);
  });

  it('checks regular expression flags', () => {
    expect(checkRegexFlags('im')).toEqual([]);
    expect(checkRegexFlags('ix').map((p) => p.severity)).toEqual(['error']);
    expect(checkRegexFlags('gi').map((p) => p.severity)).toEqual(['info']);
    expect(checkRegexFlags('yi').map((p) => p.severity)).toEqual(['warning']);
    const changed = setIn(doc, ['Address', 'properties', 'city', 'rules'], [{ validator: 'pattern', context: { expression: '/^[a-z]+$/q' } }]) as MetadataDoc;
    expect(errors(changed)[0]).toMatchObject({ path: ['Address', 'properties', 'city', 'rules', 0, 'context', 'expression'] });
  });
});

describe('several metadata documents', () => {
  // TempHire's client metadata: ResourceName's names follow StaffingResource's, which the server metadata and Breeze know.
  const client: MetadataDoc = { ResourceName: { properties: { firstName: { from: 'StaffingResource' }, nickname: { from: 'StaffingResource' } } } };

  it("resolves 'from' and properties across documents", () => {
    const view = mergeDocs([doc, client]);
    expect(Object.keys(view)).toEqual(expect.arrayContaining(['StaffingResource', 'ResourceName']));
    // nickname is in neither the metadata nor Breeze: an error, found with the server metadata open as well.
    const issues = checkDocument(client, { customValidators: [], catalog, workspace: [doc, client] }).filter((i) => i.severity === 'error');
    expect(issues.map((i) => i.path)).toEqual([['ResourceName', 'properties', 'nickname', 'from']]);
  });

  it('merges like the library: rules are added together', () => {
    const extra: MetadataDoc = { Address: { properties: { city: { rules: ['email'] } } } };
    const merged = mergeDocs([doc, extra]) as { Address: { properties: { city: { rules: unknown[] } } } };
    expect(merged.Address.properties.city.rules).toContain('email');
    // A rule in another document that repeats a key: the library's duplicate key check sees both.
    const clash: MetadataDoc = { StaffingResource: { rules: [{ validator: 'expression', id: 'ADDRESS_REQUIRED', context: { expression: 'true' } }] } };
    const issues = checkDocument(clash, { customValidators: [], catalog, workspace: [doc, clash] }).filter((i) => i.severity === 'error');
    expect(issues.map((i) => i.message)).toEqual([expect.stringContaining("'expression_ADDRESS_REQUIRED'")]);
  });

  it('tests a model with the rules of every document', () => {
    const result = runTest([doc, { Address: { properties: { city: { required: true } } } }], 'Address', '{ "city": "" }', '', [], catalog);
    expect(result.errors!.map((e) => e.key)).toContain('required_city');
  });
});

describe('metadata in C#', () => {
  const file = [
    'namespace TempHire.Server.Validation;',
    '',
    'public static class ClientValidationMetadata',
    '{',
    '    // Served to the client with the server metadata.',
    '    public const string Json = """',
    '        {',
    '          // the name editor',
    '          "ResourceName": { "properties": { "firstName": { "from": "StaffingResource" }, } }',
    '        }',
    '        """;',
    '',
    '    public const string NotMetadata = """',
    '        { "hello": 1 }',
    '        """;',
    '    public static string Other = "{ \\"x\\": {} }";',
    '}',
    '',
  ].join('\r\n');

  it('finds the metadata strings, with comments and trailing commas as .NET allows', () => {
    expect(readCsMetadata(file)).toEqual([
      { name: 'Json', json: { ResourceName: { properties: { firstName: { from: 'StaffingResource' } } } }, hasComments: true },
    ]);
  });

  it('rewrites only the string, keeping the indentation and line endings', () => {
    const json = { ResourceName: { properties: { firstName: { from: 'StaffingResource' }, lastName: { from: 'StaffingResource' } } } };
    const written = writeCsMetadata(file, 'Json', json);
    expect(written.startsWith(file.slice(0, file.indexOf('"""')))).toBe(true);
    expect(written.endsWith(file.slice(file.indexOf('\r\n\r\n    public const string NotMetadata')))).toBe(true);
    expect(written).toContain('Json = """\r\n        {\r\n          "ResourceName": {');
    expect(written).toContain('        }\r\n        """;');
    expect(written).not.toContain('\n\n        {');
    expect(readCsMetadata(written)).toEqual([{ name: 'Json', json, hasComments: false }]);
  });

  it('adds another map next to the last one, in the same class, typed when the file is', () => {
    const typed = newCsMetadataFile('ClientMetadata', { A: {} });
    const added = insertCsMetadata(typed, 'AdminJson', { B: { properties: {} } });
    expect(readCsMetadata(added).map((m) => m.name)).toEqual(['Json', 'AdminJson']);
    expect(readCsMetadata(added)[1].json).toEqual({ B: { properties: {} } });
    // after the first map's typed member, inside the class, with its own typed member
    const lines = added.split('\n');
    expect(lines.findIndex((l) => l.includes('public const string AdminJson'))).toBeGreaterThan(lines.findIndex((l) => l.includes('Metadata = ModelValidationMetadataMap.Parse(Json)')));
    expect(added).toContain('    public static readonly ModelValidationMetadataMap AdminMetadata = ModelValidationMetadataMap.Parse(AdminJson);');
    expect(added.trimEnd().endsWith('}')).toBe(true);
    // a plain file (no typed members) gets just the string
    const plain = ['public static class M', '{', '    public const string Json = """', '        {"A": {}}', '        """;', '}', ''].join('\n');
    const plainAdded = insertCsMetadata(plain, 'Other', { C: {} });
    expect(plainAdded).not.toContain('ModelValidationMetadataMap');
    expect(readCsMetadata(plainAdded).map((m) => m.name)).toEqual(['Json', 'Other']);
    expect(() => insertCsMetadata(plain, 'Json', {})).toThrow(/already uses the name 'Json'/);
  });

  it('removes a map with its comment and its typed member; adding then removing one gives the file back', () => {
    const typed = newCsMetadataFile('ServerMetadata', { A: {} });
    const two = insertCsMetadata(typed, 'AdminJson', { B: {} });
    expect(removeCsMetadata(two, 'AdminJson')).toBe(typed);
    const withoutFirst = removeCsMetadata(two, 'Json');
    expect(readCsMetadata(withoutFirst).map((m) => m.name)).toEqual(['AdminJson']);
    expect(withoutFirst).not.toContain('ModelValidationMetadataMap.Parse(Json)');
    expect(withoutFirst).not.toContain('The metadata as JSON');
    expect(withoutFirst).toContain('ModelValidationMetadataMap.Parse(AdminJson)');
    expect(() => removeCsMetadata(typed, 'Nothing')).toThrow(/no metadata string 'Nothing'/);
  });

  it('writes a new file, and reads verbatim strings', () => {
    expect(pascalCaseFromFile('C:/x/client-validation.metadata.cs')).toBe('ClientValidationMetadata');
    const created = newCsMetadataFile('ClientValidationMetadata', { A: {} });
    // one map (the JSON constant), typed as the library's ModelValidationMetadataMap next to it, with its using
    expect(readCsMetadata(created)).toEqual([{ name: 'Json', json: { A: {} }, hasComments: false }]);
    expect(created.startsWith('using IdeaBlade.Validation.Metadata;\n')).toBe(true);
    expect(created).toContain('public static readonly ModelValidationMetadataMap Metadata = ModelValidationMetadataMap.Parse(Json);');
    expect(readCsMetadata(writeCsMetadata(created, 'Json', { B: {} }))[0].json).toEqual({ B: {} });
    const verbatim = 'var json = @"{ ""A"": { ""properties"": {} } }";';
    expect(readCsMetadata(verbatim)[0]).toMatchObject({ name: 'json', json: { A: { properties: {} } } });
    expect(readCsMetadata(writeCsMetadata(verbatim, 'json', { B: {} }))[0].json).toEqual({ B: {} });
  });
});

describe('moving model types and maps (merging)', () => {
  const required = { validator: 'required' };
  const maxLength = { validator: 'maxLength', context: { maxLength: 30 } };

  it('merges a model type: rules combined without exact duplicates, properties merged, the target keeps its settings', () => {
    const into = {
      extends: 'Person',
      rules: [{ validator: 'expression', id: 'A', context: { expression: 'true' } }],
      properties: { firstName: { displayName: 'First name', rules: [required] } },
    };
    const from = {
      extends: 'Entity',
      condition: '!model.isDeleted',
      rules: [{ id: 'A', validator: 'expression', context: { expression: 'true' } }, { validator: 'expression', id: 'B', context: { expression: '1' } }],
      properties: { firstName: { displayName: 'Given name', rules: [required, maxLength] }, lastName: { required: true } },
    };
    const { model, kept } = mergeModel(into, from);
    expect(model.extends).toBe('Person');
    expect(model.condition).toBe('!model.isDeleted');
    expect((model.rules as unknown[]).length).toBe(2); // A once (key order doesn't matter), and B
    expect(model.properties).toEqual({
      firstName: { displayName: 'First name', rules: [required, maxLength] },
      lastName: { required: true },
    });
    expect(kept).toEqual(['extends', 'properties.firstName.displayName']);
  });

  it('merges a whole map: new model types added, shared ones merged, global rules combined, the target\'s $schema kept', () => {
    const into = { $schema: 'x', global: { rules: ['breeze'] }, A: { properties: { a: { required: true } } } };
    const from = { $comment: 'other', global: { rules: ['breeze', 'audit'] }, A: { properties: { b: { required: true } } }, B: {} };
    const { map, merged, kept } = mergeMaps(into, from);
    expect(map).toEqual({
      $schema: 'x',
      global: { rules: ['breeze', 'audit'] },
      A: { properties: { a: { required: true }, b: { required: true } } },
      B: {},
    });
    expect(merged).toEqual(['A']);
    expect(kept).toEqual([]);
  });
});

describe('the regular expression panel', () => {
  it('explains a pattern step by step, and each piece', () => {
    const a = analyzeRegex('^\\d{5}(?:-\\d{4})?$');
    expect(a.error).toBeUndefined();
    expect(a.steps.map((s) => s.explanation)).toEqual([
      'the start of the value',
      'a digit (0–9), exactly 5 times',
      "('-', then a digit (0–9), exactly 4 times), optionally",
      'the end of the value',
    ]);
    const quantifier = a.tokens.find((t) => t.raw === '{5}' || t.raw === '\\d{5}');
    expect(quantifier?.explanation).toBe('Repeats what comes before it exactly 5 times.');
    expect(a.tokens.find((t) => t.raw === '[A-Z]')).toBeUndefined();
    expect(analyzeRegex('[^A-Z0-9]').tokens[0].explanation).toBe('Any character except A–Z, 0–9.');
    expect(analyzeRegex('(?<code>[A-Z]+)').tokens[0].explanation).toBe("Group 'code': one of: A–Z, one or more times.");
  });

  it('reads /source/flags, and reports where a pattern breaks', () => {
    expect(splitPattern('/^a$/i', 'm')).toEqual({ source: '^a$', flags: 'i', literal: true });
    expect(splitPattern('^a$', 'm')).toEqual({ source: '^a$', flags: 'm', literal: false });
    const broken = analyzeRegex('^[A-Z');
    expect(broken.error).toMatchObject({ index: 5 });
    expect(broken.error!.message).toMatch(/Unterminated character class/);
  });

  it('warns about partial matches, and offers anchors', () => {
    const [hint] = analyzeRegex('\\d{5}').hints;
    expect(hint).toMatchObject({ severity: 'warning', fix: { pattern: '^\\d{5}$' } });
    expect(hint.message).toContain("'x11111x'");
    expect(analyzeRegex('a|b').hints[0].fix!.pattern).toBe('^(?:a|b)$');
    expect(analyzeRegex('^a$').hints).toEqual([]);
    expect(analyzeRegex('^\\d+$', 's').hints.map((h) => h.message)).toEqual([expect.stringContaining('non-ASCII digits')]);
  });

  it('tests values as the validator does, with the matched parts', () => {
    const results = testSamples('\\d{5}', '', ['12345', 'abc12345xyz', 'abc', ''])!;
    expect(results.map((r) => r.passes)).toEqual([true, true, false, true]);
    expect(results[1].matches).toEqual([{ start: 3, end: 8 }]);
    // 'g' changes nothing, as the validator starts each test from the start.
    expect(testSamples('^a', 'g', ['a', 'a', 'a'])!.map((r) => r.passes)).toEqual([true, true, true]);
    expect(testSamples('[', '', ['x'])).toBeUndefined();
  });

  it('points out where the .NET server, which ignores u, differs or fails', () => {
    const messages = (pattern: string, flags = '') => analyzeRegex(pattern, flags).hints.map((h) => h.message);
    // \p{…} without u: the text 'p{L}' in the browser, a category on the server.
    expect(messages(String.raw`^\p{L}+$`)).toEqual([expect.stringContaining('needs the u flag')]);
    expect(messages(String.raw`^\p{L}+$`, 'u')).toEqual([]);
    // Syntax the server can't parse.
    expect(messages(String.raw`^\u{1F600}$`, 'u')).toEqual([expect.stringContaining("can't parse")]);
    expect(messages(String.raw`^\p{Script=Greek}+$`, 'u')).toEqual([expect.stringContaining("can't parse")]);
    // \p{…} puts the server in its standard mode, where \d is Unicode-aware.
    expect(messages(String.raw`^\p{L}\d$`, 'u')).toEqual([expect.stringContaining('Because of \\p{…}')]);
    // An emoji is one character in the browser with u, two on the server.
    expect(messages('^😀$', 'u')).toEqual([expect.stringContaining('beyond U+FFFF')]);
    expect(messages('^😀$')).toEqual([]);
  });

  it('reports patterns the server cannot parse as errors, and \\p without u as a warning', () => {
    const rule = (expression: string, flags?: string) =>
      checkDocument(setIn(doc, ['Address', 'properties', 'city', 'rules'], [{ validator: 'pattern', context: { expression, ...(flags ? { flags } : {}) } }]) as MetadataDoc, {
        customValidators: [],
        catalog,
      }).filter((i) => i.path[1] === 'properties' && i.path[2] === 'city');
    expect(rule(String.raw`^\p{Script=Greek}+$`, 'u').map((i) => i.severity)).toEqual(['error']);
    expect(rule(String.raw`^\p{L}+$`).map((i) => i.severity)).toEqual(['warning']);
    expect(rule(String.raw`^\p{L}+$`, 'u')).toEqual([]);
    expect(serverUnsupported(String.raw`\u{1F600}\p{sc=Grek}`)).toEqual(['\\u{…}', '\\p{…=…}']);
  });

  it('keys test values like the rule error key, so an id on a property rule changes nothing', () => {
    expect(regexTestKey('Address', 'city', undefined, undefined)).toBe('Address.city');
    expect(regexTestKey('Address', 'city', undefined, 'CITY')).toBe('Address.city');
    expect(regexTestKey('Address', 'city', 'submit', undefined)).toBe('Address.city@submit');
    expect(regexTestKey('Order', undefined, undefined, 'DATES')).toBe('Order#DATES');
    expect(regexTestKey('Order', undefined, 'submit', 'DATES')).toBe('Order@submit#DATES');
    expect(regexTestKey(undefined, undefined, undefined, undefined)).toBe('global#');
  });

  it('offers common patterns that compile and match what they say', () => {
    for (const p of COMMON_PATTERNS) expect(analyzeRegex(p.pattern).error, p.label).toBeUndefined();
    const zip = COMMON_PATTERNS.find((p) => p.builtIn === 'zipCode')!;
    expect(testSamples(zip.pattern, '', ['98101', '98101-1234', '9810'])!.map((r) => r.passes)).toEqual([true, true, false]);
  });
});

describe('searching properties and rules', () => {
  const rule = {
    validator: 'expression',
    id: 'GT_REQUIRES_PRENEED',
    propertyNames: ['gt'],
    condition: '!model.pntrust',
    context: { expression: '!model.gt', messageTemplate: 'Guaranteed Trust applies only to a preneed contract.' },
  };
  const finds = (text: string, query: string) => matchesWords(text, searchWords(query));

  it('matches every word typed, in any order, ignoring case', () => {
    expect(searchWords('  GT  prene ')).toEqual(['gt', 'prene']);
    expect(finds(ruleText(rule), 'prene gt')).toBe(true);
    expect(finds(ruleText(rule), 'guaranteed contract')).toBe(true);
    expect(finds(ruleText(rule), 'pntrust')).toBe(true);
    expect(finds(ruleText(rule), 'gt range')).toBe(false);
    expect(finds(ruleText(rule), '')).toBe(true);
  });

  it("searches a rule's values, not its keys", () => {
    expect(finds(ruleText(rule), 'context')).toBe(false);
    expect(finds(ruleText('required'), 'required')).toBe(true);
    expect(finds(ruleText({ validator: 'range', context: { minValue: -999999.99, maxValue: 999999.99 } }), 'range 999999.99')).toBe(true);
  });

  it("searches a group by its name and $comment, not its rules", () => {
    const group = { group: 'submit', $comment: 'Checked on save', rules: [rule] };
    expect(finds(ruleText(group), 'submit save')).toBe(true);
    expect(finds(ruleText(group), 'preneed')).toBe(false);
  });

  it('searches a property by its name, shorthands, display name and rules', () => {
    const entry = { displayName: 'Balance Due', required: true, maxLength: 12, rules: [{ group: 'submit', rules: [rule] }] };
    const text = propertyText('upkbal', entry);
    expect(finds(text, 'upk')).toBe(true);
    expect(finds(text, 'balance due')).toBe(true);
    expect(finds(text, 'required maxlength 12')).toBe(true);
    expect(finds(text, 'submit preneed')).toBe(true);
    expect(finds(propertyText('upkbal', { required: false }), 'required')).toBe(false);
    expect(finds(propertyText('upkbal', undefined), 'upkbal')).toBe(true);
  });
});

// Tests for app-validators.ts (node --test, compiled to dist-electron/typescript/app-validators.test.js; see
// scripts/test-main.mjs): the application's validators as read from TypeScript, here what kind of value each works with.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTypeScriptApp } from './app-validators';

const valueTypes = (text: string): Record<string, string | undefined> =>
  Object.fromEntries(parseTypeScriptApp(text).validators.map((v) => [v.name, v.valueType]));

describe("the application's validators", () => {
  it('know the type of value they work with, from the parameter type or what the code does with the value', () => {
    const types = valueTypes(`
      import { SyncValidator, asyncValidator, syncValidator, withMessage } from 'ideablade-validation';
      export class MultipleOfValidator extends SyncValidator {
        constructor(group?: string, context?: Record<string, unknown>) {
          super('multipleOf', group, (v, ctx) => v == null || v % ctx.factor === 0, withMessage(context, 'x'));
        }
      }
      export const multipleOf = { name: 'multipleOf', fn: (g: string, c: Record<string, unknown>) => new MultipleOfValidator(g, c) };
      export const weekday = syncValidator('weekday', (d) => d == null || d.getDay() > 0);
      export const short = syncValidator('short', (s) => s == null || s.trim().length < 5);
      export const whole = syncValidator('whole', (n) => Number.isInteger(n));
      export const login = asyncValidator('loginAvailable', (login: string) => Promise.resolve(true));
    `);
    assert.deepEqual(types, { multipleOf: 'number', weekday: 'Date', short: 'string', whole: 'number', loginAvailable: 'string' });
  });

  it("take any value when the code makes text of it, shows more than one kind, or doesn't say", () => {
    const types = valueTypes(`
      import { syncValidator } from 'ideablade-validation';
      export const words = syncValidator('maxWords', (v, { maxWords }) => v == null || String(v).split(' ').length <= maxWords);
      export const label = syncValidator('label', (v) => \`\${v}\`.length < 10);
      export const mixed = syncValidator('mixed', (v) => v.trim() !== '' && v.getDay() > 0);
      export const any = syncValidator('present', (v) => v != null);
    `);
    assert.deepEqual(types, { maxWords: undefined, label: undefined, mixed: undefined, present: undefined });
  });
});

describe("the application's expression functions", () => {
  it('have their type parameters and what their callbacks get', () => {
    const { functions } = parseTypeScriptApp(`
      export const expressionFunctions = {
        expressionScope: {
          isUnique: <T>(source: T[], selector?: (item: T) => unknown) => true,
          either(test: ((a: Address, rest) => boolean) | undefined, ...others: string[]) { return true; },
          today: () => new Date(),
        },
      };
    `);
    assert.deepEqual(
      functions.map(({ name, typeParams, paramTypes }) => ({ name, typeParams, paramTypes })),
      [
        { name: 'isUnique', typeParams: ['T'], paramTypes: [{ type: 'T[]' }, { callback: ['T'] }] },
        { name: 'either', typeParams: undefined, paramTypes: [{ callback: ['Address', null] }, {}] },
        { name: 'today', typeParams: undefined, paramTypes: undefined },
      ],
    );
  });

  it('have their code as one JavaScript expression without types, where they are one', () => {
    const { functions } = parseTypeScriptApp(`
      const helper = (n: number) => n;
      export const expressionFunctions = {
        expressionScope: {
          first: <T>(items: T[], pick?: (item: T) => unknown) => items.map(pick || ((item) => item))[0], // the first
          double(n: number): number { return n * 2; },
          triple: function (n: number) { return (n as number) * 3; },
          limit: 10 as const,
          helper,
          steps(n: number) { const m = n + 1; return m; },
          later: async () => 1,
        },
      };
    `);
    assert.deepEqual(Object.fromEntries(functions.map((f) => [f.name, f.code?.replace(/\s+/g, ' ')])), {
      first: '((items, pick) => (items.map(pick || ((item) => item))[0]))',
      double: '((n) => (n * 2))',
      triple: '((n) => (n * 3))',
      limit: '10',
      helper: undefined,
      steps: undefined,
      later: undefined,
    });
  });
});

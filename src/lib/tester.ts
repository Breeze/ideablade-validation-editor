// "Try it": validates a sample object against the metadata being edited, with the library's real service.

import {
  ExpressionEvaluationError,
  type ExpressionEvaluator,
  ExpressionSyntaxError,
  SafeExpressionEvaluator,
  createValidationService,
} from 'ideablade-validation';

import type { MetadataDoc } from './doc';
import { type Catalog, type CatalogModel, type SourceFunction } from './sources';
import { catalogRuleSource, stubValidators } from './check';

export interface TestError {
  key: string;
  id: string;
  message: string;
  propertyNames: readonly string[];
}

export interface TestResult {
  errors?: TestError[];
  /** The application's functions that rules called but the editor can't run: those rules weren't checked. */
  notRun?: { name: string; reason: string }[];
  failure?: string;
}

/** Thrown in an expression that uses one of the application's functions the editor can't run. */
class CannotRun extends Error {
  constructor(
    readonly functionName: string,
    readonly reason: string,
  ) {
    super(`The editor can't run '${functionName}': ${reason}`);
  }
}

/**
 * The library's expression evaluator, with the application's expression functions in scope (`isUnique(...)`). No code
 * of the application is executed: a function's own code is an expression too, and the same evaluator interprets it.
 * That works for what expressions may contain. A rule or condition that needs any other function (one written in C#,
 * one with statements, one that calls a helper of its file) is left out, as rules with the application's validators
 * are, and the function is added to `notRun`: failing would report an error the application doesn't have.
 */
function evaluatorWith(functions: readonly SourceFunction[], notRun: Map<string, string>): ExpressionEvaluator {
  const evaluator = new SafeExpressionEvaluator();
  /** Runs what is part of a function's own code, and tells what the evaluator doesn't support from a real failure. */
  const running = <T>(f: SourceFunction, action: () => T): T => {
    try {
      return action();
    } catch (e) {
      if (e instanceof ExpressionSyntaxError) throw new CannotRun(f.name, e.reason);
      // An error in a callback comes from the rule's expression, and the two kinds below would happen in the
      // application too: the rule fails there as well.
      const unsupported =
        e instanceof ExpressionEvaluationError && e.expression === f.code && !/^Cannot read propert|is not a function$/.test(e.reason);
      throw unsupported ? new CannotRun(f.name, e.reason) : e;
    }
  };
  const valueOf = (f: SourceFunction): unknown => {
    if (f.code === undefined) throw new CannotRun(f.name, "it isn't a single expression in a TypeScript source");
    const code = f.code;
    const value = running(f, () => evaluator.evaluate(code, {}));
    if (typeof value !== 'function') return value;
    // Evaluated again for each call, so the evaluator's limit on steps is per call.
    return (...args: unknown[]) => running(f, () => (evaluator.evaluate(code, {}) as (...a: unknown[]) => unknown)(...args));
  };
  return {
    evaluate: (expression, scope) => {
      const withFunctions: Record<string, unknown> = { ...scope };
      for (const f of functions) {
        // A getter: a function that can't run only matters to an expression that uses it.
        if (!(f.name in withFunctions)) Object.defineProperty(withFunctions, f.name, { enumerable: true, get: () => valueOf(f) });
      }
      try {
        return evaluator.evaluate(expression, withFunctions);
      } catch (e) {
        if (!(e instanceof CannotRun)) throw e;
        notRun.set(e.functionName, e.reason);
        // An 'expression' rule passes; a condition is false, so what depends on it doesn't run.
        return (scope['context'] as { expression?: unknown } | undefined)?.expression === expression;
      }
    },
  };
}

export function runTest(
  docs: readonly MetadataDoc[],
  modelType: string,
  sampleText: string,
  storeText: string,
  customValidators: readonly string[],
  catalog: Catalog,
  functions: readonly SourceFunction[] = [],
): TestResult {
  let sample: unknown;
  let store: Record<string, unknown[]>;
  try {
    sample = JSON.parse(sampleText);
  } catch (e) {
    return { failure: `The sample isn't valid JSON: ${(e as Error).message}` };
  }
  try {
    store = storeText.trim() ? JSON.parse(storeText) : {};
  } catch (e) {
    return { failure: `The store isn't valid JSON: ${(e as Error).message}` };
  }
  const notRun = new Map<string, string>();
  try {
    const service = createValidationService({
      metadata: docs as never,
      validators: stubValidators(customValidators),
      ruleSources: [catalogRuleSource(catalog)],
      expressionEvaluator: evaluatorWith(functions, notRun),
      onDuplicateErrorKey: () => {},
    });
    const errors = service.validateModelSync(sample, modelType, {
      store: (type: string) => store[type] ?? [],
    });
    return {
      errors: errors.map((e) => ({ key: e.key, id: e.id, message: e.errorMessage, propertyNames: e.propertyNames })),
      notRun: [...notRun].map(([name, reason]) => ({ name, reason })),
    };
  } catch (e) {
    return { failure: (e as Error).message };
  }
}

/** A starting sample: the properties the model sources and the metadata know, with empty values. */
export function sampleFor(modelType: string, doc: MetadataDoc, catalogModel: CatalogModel | undefined): string {
  const sample: Record<string, unknown> = {};
  for (const p of catalogModel?.properties ?? []) {
    if (p.navigation) continue;
    sample[p.name] = /^(Int|Decimal|Double|Single|Byte|number|int|long|decimal|double|float)/i.test(p.type) ? 0 : null;
  }
  const entry = doc[modelType] as { properties?: Record<string, unknown> } | undefined;
  for (const name of Object.keys(entry?.properties ?? {})) {
    if (!(name in sample)) sample[name] = null;
  }
  return JSON.stringify(sample, null, 2);
}

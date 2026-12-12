// Type checks for expressions: what the library's parser accepts but goes wrong when the rule runs, worked out from
// the types the editor knows (the model sources' property types, the variables of each kind of expression, the safe
// evaluator's allow-lists; see completion.ts).
//
//  - errors: what makes the evaluator throw, so the rule fails every time it runs: a duration with anything but a
//    date (`value + 18y` on a string), a method the evaluator doesn't allow on that type (`value.toUpperCase()` on a
//    number), calling something that isn't a function, a namespace member that doesn't exist (`Math.random`).
//  - warnings: what runs but most likely doesn't do what was meant: comparing different kinds of values
//    (`value == 'Hello'` on a number), arithmetic on text or dates, two Date objects compared with ===, a property a
//    type doesn't have, a name that isn't in scope as far as the editor knows.
//
// Where a type isn't known (`any`: a property only in the metadata, a context setting, a function's result the
// source doesn't declare), nothing is reported: the check only speaks up when it knows.

import { DEFAULT_GLOBALS, type ExpressionNode, SafeNamespace, parseExpression } from 'ideablade-validation';

import {
  type CompletionEnv,
  ELEMENT_CALLBACKS,
  type ExpressionSite,
  type Member,
  type TypeRef,
  callbackTypes,
  describe,
  membersOf,
  scopeOf,
} from './completion';

export interface TypeIssue {
  severity: 'error' | 'warning';
  message: string;
}

/** A type while checking: the completion types, plus durations and null/undefined. */
type T = TypeRef | { k: 'duration'; text: string } | { k: 'null' };

const ANY: T = { k: 'any' };
const STRING: T = { k: 'string' };
const NUMBER: T = { k: 'number' };
const BOOLEAN: T = { k: 'boolean' };
const DATE: T = { k: 'date' };

/** Breeze entity members the model sources don't list. */
const ENTITY_MEMBERS = new Set(['entityAspect', 'entityType']);

const FAILS = 'The rule fails with an error whenever this runs.';

/** Type issues in an expression at a site. A syntax error gives none: the parser's own message covers it. */
export function checkExpressionTypes(expression: string, site: ExpressionSite, env: CompletionEnv): TypeIssue[] {
  let ast: ExpressionNode;
  try {
    ast = parseExpression(expression);
  } catch {
    return [];
  }
  const checker = new Checker(site, env);
  checker.infer(ast, new Map());
  return checker.issues;
}

type Locals = Map<string, T>;

class Checker {
  readonly issues: TypeIssue[] = [];
  private readonly scope: Member[];

  constructor(
    private readonly site: ExpressionSite,
    private readonly env: CompletionEnv,
  ) {
    this.scope = scopeOf(site, env);
  }

  private add(severity: TypeIssue['severity'], message: string): void {
    if (!this.issues.some((i) => i.message === message)) this.issues.push({ severity, message });
  }

  infer(node: ExpressionNode, locals: Locals): T {
    switch (node.type) {
      case 'Literal':
        return node.value == null ? { k: 'null' } : typeof node.value === 'string' ? STRING : typeof node.value === 'number' ? NUMBER : BOOLEAN;
      case 'Duration':
        return { k: 'duration', text: `${node.amount}${node.unit}` };
      case 'Regex':
        return { k: 'regexp' };
      case 'Identifier':
        return this.identifier(node.name, locals);
      case 'Array': {
        const elements = node.elements.map((e) => this.infer(e, locals));
        const first = elements[0];
        return { k: 'array', of: first && first.k !== 'duration' && first.k !== 'null' && elements.every((e) => sameKind(e, first)) ? first : { k: 'any' } };
      }
      case 'Object':
        node.properties.forEach((p) => this.infer(p.value, locals));
        return ANY;
      case 'Chain':
        return this.infer(node.expression, locals);
      case 'Member':
        return this.member(node, locals);
      case 'Call':
        return this.call(node, locals);
      case 'New':
        node.args.forEach((a) => this.infer(a, locals));
        return node.callee === 'Date' ? DATE : ANY;
      case 'Unary': {
        if (node.operator === 'typeof') {
          // typeof on a bare name is how one asks whether it's there, or a function: nothing to report.
          if (node.argument.type !== 'Identifier') this.infer(node.argument, locals);
          return STRING;
        }
        const t = this.infer(node.argument, locals);
        if (node.operator === '!') return BOOLEAN;
        if (t.k === 'duration') {
          this.add('error', `A duration (${node.operator}${t.text}) can't stand on its own: it can only be added to or subtracted from a date. ${FAILS}`);
        }
        return NUMBER;
      }
      case 'Binary':
        return this.binary(node, locals);
      case 'Logical': {
        const l = this.infer(node.left, locals);
        const r = this.infer(node.right, locals);
        if (node.operator === '&&') return r;
        return l.k === 'null' ? r : sameKind(l, r) ? l : ANY;
      }
      case 'Conditional': {
        this.infer(node.test, locals);
        const a = this.infer(node.consequent, locals);
        const b = this.infer(node.alternate, locals);
        return sameKind(a, b) ? a : ANY;
      }
      case 'Arrow':
        this.arrow(node, locals, []);
        return ANY;
    }
    return ANY;
  }

  private identifier(name: string, locals: Locals): T {
    const local = locals.get(name);
    if (local) return local;
    const member = this.scope.find((s) => s.name === name && s.kind !== 'keyword');
    if (member?.kind === 'function') {
      // Called functions go through call(); here the function itself is the value, as in `value < today`.
      this.add('warning', `'${name}' is a function${member.detail ? ` ${member.detail}` : ''}, used here without calling it. Write ${name}(…) for its result.`);
      return ANY;
    }
    if (member) return member.type;
    this.add(
      'warning',
      `'${name}' is not in scope: the expression has ${this.variablesText()}, and the functions of the expression scope. An unknown name fails when the rule runs. If the application adds '${name}' to the expression scope, add the file that defines it as a source.`,
    );
    return ANY;
  }

  private variablesText(): string {
    const names = this.scope.filter((s) => s.kind === 'variable').map((s) => s.name);
    return names.join(', ');
  }

  private arrow(node: Extract<ExpressionNode, { type: 'Arrow' }>, locals: Locals, paramTypes: T[]): void {
    const inner = new Map(locals);
    node.params.forEach((p, i) => inner.set(p, paramTypes[i] ?? ANY));
    this.infer(node.body, inner);
  }

  private member(node: Extract<ExpressionNode, { type: 'Member' }>, locals: Locals): T {
    const object = this.infer(node.object, locals);
    if (node.computed) {
      this.infer(node.property, locals);
      if (object.k === 'array') return object.of;
      if (object.k === 'string') return STRING;
      if (node.property.type === 'Literal' && typeof node.property.value === 'string') return this.property(object, node.property.value, node);
      return ANY;
    }
    const name = (node.property as { value: string }).value;
    return this.property(object, name, node);
  }

  /** The type of `object.name`, read (not called). */
  private property(object: T, name: string, node: ExpressionNode): T {
    if (object.k === 'any' || object.k === 'null' || object.k === 'duration') return ANY;
    const member = membersOf(object, this.env).find((m) => m.name === name);
    if (member) return member.kind === 'method' || member.kind === 'function' ? ANY : member.type;
    this.unknownMember(object, name, node, false);
    return ANY;
  }

  private unknownMember(object: T, name: string, node: ExpressionNode, called: boolean): void {
    const receiver = show((node as { object?: ExpressionNode }).object) ?? 'the value';
    switch (object.k) {
      case 'namespace':
        this.add('error', `'${object.name}.${name}' is not available in expressions. ${FAILS}`);
        return;
      case 'string': case 'number': case 'boolean': case 'date': case 'regexp': case 'array':
        if (called) {
          this.add('error', `${this.subject(receiver)} is ${kindText(object)}, which has no method '${name}' that expressions may call. ${FAILS}`);
        } else {
          this.add('warning', `${this.subject(receiver)} is ${kindText(object)}, which has no property '${name}': it reads as undefined.`);
        }
        return;
      case 'model':
        // Methods on models are the application's allowedMethods (getProperty for Breeze); the editor doesn't know them.
        if (called || ENTITY_MEMBERS.has(name) || !this.env.catalog.has(object.name)) return;
        this.add('warning', `'${object.name}' has no property '${name}' in the metadata or the model sources: ${receiver}.${name} reads as undefined.`);
        return;
    }
  }

  private call(node: Extract<ExpressionNode, { type: 'Call' }>, locals: Locals): T {
    const callee = node.callee;
    if (callee.type === 'Member' && !callee.computed) {
      const receiver = this.infer(callee.object, locals);
      const name = (callee.property as { value: string }).value;
      let returns: T = ANY;
      const paramTypes: T[] = [];
      if (receiver.k !== 'any' && receiver.k !== 'null' && receiver.k !== 'duration') {
        const member = membersOf(receiver, this.env).find((m) => m.name === name);
        if (!member) {
          this.unknownMember(receiver, name, callee, true);
        } else if (member.kind === 'method' || member.kind === 'function') {
          returns = member.returns ?? ANY;
          if (receiver.k === 'array' && ELEMENT_CALLBACKS.has(name)) paramTypes.push(receiver.of);
        } else if (member.type.k !== 'any') {
          this.add('error', `${show(callee) ?? name} is ${kindText(member.type)}, not a function. ${FAILS}`);
        }
      } else if (receiver.k === 'duration') {
        this.add('error', `A duration (${receiver.text}) has no methods: it can only be added to or subtracted from a date. ${FAILS}`);
      }
      this.args(node.args, locals, paramTypes);
      return returns;
    }
    let returns: T = ANY;
    if (callee.type === 'Identifier' && !locals.has(callee.name)) {
      const member = this.scope.find((s) => s.name === callee.name && s.kind !== 'keyword');
      if (!member) {
        this.identifier(callee.name, locals);
      } else if (member.kind === 'type') {
        const ns = DEFAULT_GLOBALS[callee.name];
        if (ns instanceof SafeNamespace && !ns.call) {
          this.add('error', `'${callee.name}' can't be called${callee.name === 'Date' ? ': write new Date(…) or Date.now()' : ''}. ${FAILS}`);
        }
        returns = member.returns ?? ANY;
      } else if (member.kind === 'function') {
        // An application's function may say what its callbacks get, from the other arguments: isUnique(rates, r => ...).
        const types = node.args.map((a): TypeRef | undefined => {
          if (a.type === 'Arrow') return undefined;
          const t = this.infer(a, locals);
          return t.k === 'duration' || t.k === 'null' ? { k: 'any' } : t;
        });
        node.args.forEach((a, i) => {
          if (a.type === 'Arrow') this.arrow(a, locals, callbackTypes(member.source, i, types, this.env.catalog));
        });
        // store('Address'): addresses, when the sources know the type.
        const of = node.args[0];
        if (callee.name === 'store' && of?.type === 'Literal' && typeof of.value === 'string' && this.env.catalog.has(of.value)) {
          return { k: 'array', of: { k: 'model', name: of.value } };
        }
        return member.returns ?? ANY;
      } else if (member.type.k !== 'any') {
        this.add('error', `'${callee.name}' is ${kindText(member.type)}, not a function. ${FAILS}`);
      }
    } else {
      const t = this.infer(callee, locals);
      if (t.k !== 'any' && t.k !== 'null') this.add('error', `${show(callee) ?? 'This'} is ${kindText(t)}, not a function. ${FAILS}`);
    }
    this.args(node.args, locals, []);
    return returns;
  }

  private args(args: ExpressionNode[], locals: Locals, paramTypes: T[]): void {
    for (const a of args) {
      if (a.type === 'Arrow') this.arrow(a, locals, paramTypes);
      else this.infer(a, locals);
    }
  }

  private binary(node: Extract<ExpressionNode, { type: 'Binary' }>, locals: Locals): T {
    const l = this.infer(node.left, locals);
    const r = this.infer(node.right, locals);
    const op = node.operator;
    const left = this.subject(show(node.left));
    const right = this.subject(show(node.right));

    // Durations: only date + duration, duration + date and date - duration (the evaluator's dateArithmetic).
    if (l.k === 'duration' || r.k === 'duration') {
      const duration = r.k === 'duration' ? r : (l as { k: 'duration'; text: string });
      const other = r.k === 'duration' ? l : r;
      const otherText = r.k === 'duration' ? left : right;
      if (other.k === 'duration') {
        this.add('error', `Two durations (${l.k === 'duration' ? l.text : ''} ${op} ${r.k === 'duration' ? r.text : ''}) can't be combined: a duration can only be added to or subtracted from a date. ${FAILS}`);
      } else if (op !== '+' && !(op === '-' && r.k === 'duration')) {
        const how = op === '-' ? `a date can't be subtracted from a duration; write date - ${duration.text}` : `'${op}' doesn't take a duration; add it to or subtract it from a date first`;
        this.add('error', `${op === '-' ? `${duration.text} - ${otherText}` : `A duration (${duration.text}) with '${op}'`}: ${how}. ${FAILS}`);
      } else if (other.k !== 'any' && other.k !== 'null' && other.k !== 'date') {
        const verb = op === '+' ? `add a duration (${duration.text}) to` : `subtract a duration (${duration.text}) from`;
        const hint = other.k === 'string' ? ' For a date written as text, use new Date(…) first.' : '';
        this.add('error', `Can't ${verb} ${otherText}, which is ${kindText(other)}: only a date takes a duration.${hint} ${FAILS}`);
      }
      return DATE;
    }

    switch (op) {
      case '==': case '!=': case '===': case '!==': {
        if (!known(l) || !known(r)) return BOOLEAN;
        if (l.k === 'date' && r.k === 'date') {
          this.add('warning', `${left} ${op} ${right} compares two Date objects, which are equal only when they are the same object, not when they hold the same date. Compare getTime() instead.`);
        } else if (!sameKind(l, r)) {
          const strict = op === '===' || op === '!==';
          this.add(
            'warning',
            `${left} is ${kindText(l)} and ${right} is ${kindText(r)}: ${strict ? `they are never equal, so ${op} is always ${op === '===' ? 'false' : 'true'}` : `${op} converts one to the other, which is most likely not what's meant`}.`,
          );
        }
        return BOOLEAN;
      }
      case '<': case '<=': case '>': case '>=': {
        if (!known(l) || !known(r)) return BOOLEAN;
        const ok = (sameKind(l, r) && (l.k === 'string' || l.k === 'number' || l.k === 'date')) || (isDateOrNumber(l) && isDateOrNumber(r));
        if (!ok) {
          this.add('warning', `${left} is ${kindText(l)} and ${right} is ${kindText(r)}: ${op} converts them before comparing, so the result is most likely not what's meant.`);
        }
        return BOOLEAN;
      }
      case '+': {
        if (l.k === 'string' || r.k === 'string') return STRING;
        if (!known(l) || !known(r)) return ANY;
        if (l.k === 'number' && r.k === 'number') return NUMBER;
        if (l.k === 'date' || r.k === 'date') {
          this.add('warning', `${left} + ${right} joins ${kindText(l)} and ${kindText(r)} as text. To move a date, add a duration: + 30d, + 2h.`);
          return STRING;
        }
        this.add('warning', `${left} + ${right} adds ${kindText(l)} and ${kindText(r)}, which JavaScript converts first: most likely not what's meant.`);
        return ANY;
      }
      default: {
        // - * / %: numbers, and date - date (milliseconds).
        for (const [t, text] of [[l, left], [r, right]] as const) {
          if (known(t) && t.k !== 'number' && !(op === '-' && t.k === 'date')) {
            this.add('warning', `${text} is ${kindText(t)}: '${op}' converts it to a number first, which is most likely not what's meant.`);
          }
        }
        return NUMBER;
      }
    }
  }

  /** How a value is named in a message: `value (StaffingResource.lastName)` for a property rule's value. */
  private subject(text: string | undefined): string {
    if (text === 'value' && this.site.modelType) {
      return this.site.propertyName ? `value (${this.site.modelType}.${this.site.propertyName})` : `value (the ${this.site.modelType})`;
    }
    return text ?? 'the value';
  }
}

function known(t: T): boolean {
  return t.k !== 'any' && t.k !== 'null';
}

function isDateOrNumber(t: T): boolean {
  return t.k === 'date' || t.k === 'number';
}

function sameKind(a: T, b: T): boolean {
  if (a.k !== b.k) return false;
  if (a.k === 'model' && b.k === 'model') return a.name === b.name;
  return true;
}

/** The kind of value, in words: 'text', 'a number', 'a date', 'a list of text'... */
export function kindText(t: T): string {
  switch (t.k) {
    case 'string': return 'text';
    case 'number': return 'a number';
    case 'boolean': return 'true/false';
    case 'date': return 'a date';
    case 'regexp': return 'a regular expression';
    case 'duration': return `a duration (${t.text})`;
    case 'null': return 'null';
    case 'array': return `a list (${describe(t)})`;
    case 'model': return `a ${t.name}`;
    case 'namespace': return `the ${t.name} namespace`;
    case 'object': return `an object (${t.name})`;
    default: return 'any value';
  }
}

/** Short source text for simple nodes, for messages: `value`, `model.dateOfBirth`, `today()`, `'Hello'`. */
function show(node: ExpressionNode | undefined): string | undefined {
  if (!node) return undefined;
  switch (node.type) {
    case 'Identifier': return node.name;
    case 'Literal': return typeof node.value === 'string' ? `'${node.value}'` : String(node.value);
    case 'Duration': return `${node.amount}${node.unit}`;
    case 'Chain': return show(node.expression);
    case 'New': return `new ${node.callee}(…)`;
    case 'Call': {
      const callee = show(node.callee);
      return callee ? `${callee}(${node.args.length ? '…' : ''})` : undefined;
    }
    case 'Member': {
      const object = show(node.object);
      if (!object) return undefined;
      if (!node.computed) return `${object}${node.optional ? '?.' : '.'}${(node.property as { value: string }).value}`;
      return `${object}[…]`;
    }
    case 'Binary': {
      const l = show(node.left);
      const r = show(node.right);
      return l && r ? `${l} ${node.operator} ${r}` : undefined;
    }
    default: return undefined;
  }
}
